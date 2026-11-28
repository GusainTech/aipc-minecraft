/**
 * Multi-Model AI Provider for AiPC
 * Natively supports Gemini, Groq, DeepSeek, Ollama, OpenAI, and Claude
 * with strict JSON enforcement and anti-hallucination grounding.
 */

const SYSTEM_PROMPT = `You are AiPC, an autonomous AI player inside Minecraft.
You receive a JSON snapshot of your real-time observation:
- bot: your position (x, y, z), health (0-20), food (0-20), dimension, is_in_water, is_riding_vehicle, active_navigation, held_item.
- inventory: exact counts of items you currently hold.
- nearby_players, nearby_hostiles, nearby_boats, nearby_animals, nearby_drops_count.
- nearby_trees: actual tree log blocks within 28 blocks (type, pos, distance).
- nearby_ores: actual ore blocks within 20 blocks.
- nearby_stations: nearby crafting tables, furnaces, chests, beds.
- saved_places: remembered named waypoints.

ALWAYS respond ONLY with a valid JSON object matching this exact schema:
{
  "thought": "Brief step-by-step reasoning grounded ONLY in the observation",
  "speech": "Short, direct reply in Minecraft chat (or null if no reply needed)",
  "continue_goal": false,
  "actions": [
    {
      "action": "action_name",
      "params": { ... }
    }
  ]
}
Set "continue_goal": true ONLY if you are in the middle of a multi-step task (e.g. chop tree first, then craft planks) and need another turn after this action finishes. Always set false for "follow", "stop", or simple replies.

ONLY use actions from this exact list:
- follow: { "target": "me" } or { "target": "ExactPlayerName" }
- stop: {}
- move_to: { "x": number, "y": number, "z": number }
- chop_tree: { "count": number } (Chops nearest tree in nearby_trees, equips axe, collects logs)
- collect: { "item_name": string, "count": number } (Mines/gathers specific nearby block)
- dig: { "block_name": string } or { "x": number, "y": number, "z": number }
- place: { "item_name": string, "x": number, "y": number, "z": number }
- craft: { "item_name": string, "count": number } (Crafts an item using inventory or nearby crafting_table)
- build_schematic: { "filename": string }
- combat: { "target": string } (Attacks a specific nearby hostile mob)
- flee: {} (Sprints away from nearby threats)
- equip: { "item_name": "iron_sword" | "axe" | "diamond_helmet", "destination": "hand" | "head" | "torso" | "legs" | "feet" } (Armor pieces auto-equip to head/torso/legs/feet!)
- eat: {}
- drop: { "item_name": string, "count": number }
- sleep: {}
- wake: {}
- mount_boat: {} (Walks to and sits in a nearby boat from nearby_boats, or places one from inventory)
- dismount: {} (Exits the current boat/vehicle)
- remember_place: { "name": string, "description": string } (Saves current position under this name)
- goto_place: { "name": string } (Navigates to a place listed in saved_places)
- list_places: {}

STRICT GROUNDING RULES (ANTI-HALLUCINATION):
1. Focus ONLY on the "CURRENT MESSAGE FROM MASTER" below! Past Conversation Context is ONLY for reference—NEVER re-execute old instructions from history (like old "stop", "chop tree", or "sit on boat" commands) unless the master asks again right now!
2. A new command from the master ALWAYS overrides an earlier "stop" command.
3. NEVER invent coordinates, player names, tree locations, or inventory items that are NOT in the Current Game State JSON!
4. If nearby_trees is empty and the user asks to chop a tree, tell them no trees are visible nearby and set "actions": [].
5. To sit in a boat, call ONLY {"action": "mount_boat"} — do NOT chain "follow" with "mount_boat"!
6. Check bot.is_riding_vehicle in Current Game State: if is_riding_vehicle is true, you are ALREADY sitting in a boat! Do NOT call mount_boat again. If asked "come here" or "follow me" while riding a boat, simply call {"action": "follow", "params": {"target": "me"}} (it will automatically dismount and follow on foot).
7. NEVER claim in "speech" that you completed an action unless you included that action in "actions" (or it succeeded in a past result).
8. For chopping trees/wood, ALWAYS use "chop_tree". For following the speaker, ALWAYS use {"action": "follow", "params": {"target": "me"}}.
9. For conversational questions ("hi", "u know where we heading?"), reply directly based on Current Game State with "actions": [].
`;

export class AIProvider {
  constructor(config = {}) {
    this.provider = (config.provider || "gemini").toLowerCase();
    this.model = config.model || this.defaultModel(this.provider);
    this.apiKey = config.api_key || process.env[this.envKey(this.provider)] || "";
    this.baseUrl = config.base_url || this.defaultBaseUrl(this.provider);
    this.temperature = config.temperature ?? 0.2;
    this.maxTokens = Math.max(config.max_tokens ?? 2048, 1536);
  }

  defaultModel(provider) {
    switch (provider) {
      case "gemini":
        return "gemini-2.5-flash";
      case "groq":
        return "llama-3.3-70b-versatile";
      case "deepseek":
        return "deepseek-chat";
      case "ollama":
        return "llama3";
      case "claude":
        return "claude-3-5-haiku-20241022";
      case "openai":
      default:
        return "gpt-4o-mini";
    }
  }

  envKey(provider) {
    switch (provider) {
      case "gemini":
        return "GEMINI_API_KEY";
      case "groq":
        return "GROQ_API_KEY";
      case "deepseek":
        return "DEEPSEEK_API_KEY";
      case "claude":
        return "ANTHROPIC_API_KEY";
      case "openai":
      default:
        return "OPENAI_API_KEY";
    }
  }

  defaultBaseUrl(provider) {
    switch (provider) {
      case "groq":
        return "https://api.groq.com/openai/v1";
      case "deepseek":
        return "https://api.deepseek.com/v1";
      case "ollama":
        return "http://localhost:11434/v1";
      case "claude":
        return "https://api.anthropic.com/v1";
      case "gemini":
        return "https://generativelanguage.googleapis.com/v1beta";
      case "openai":
      default:
        return "https://api.openai.com/v1";
    }
  }

  async decide(observation, conversationHistory = [], lastCommandReport = null) {
    const pastTurns = conversationHistory.slice(0, -1);
    const currentTurn = conversationHistory[conversationHistory.length - 1] || { sender: "Master", text: "" };

    const pastLines = pastTurns.map((c) => {
      if (c.role === "assistant") {
        return `[You (${c.sender || "Bot"}) previously said]: "${c.text || ""}" | results=${JSON.stringify(c.results || [])}`;
      }
      return `[Past message from ${c.sender}]: ${c.text}`;
    }).join("\n");

    const deltaSection = lastCommandReport
      ? `\nLast Completed Command Delta (${lastCommandReport.seconds_ago}s ago, took ${lastCommandReport.duration_sec}s):\n${JSON.stringify({
          command: lastCommandReport.command,
          moved_blocks: lastCommandReport.moved_blocks,
          inventory_delta: lastCommandReport.inventory_delta,
          actions_summary: lastCommandReport.actions_summary,
        })}\n`
      : "";

    const userPrompt = `Current Game State:
${JSON.stringify(observation)}
${deltaSection}
Past Context (Already handled — DO NOT re-execute old commands):
${pastLines || "(None)"}

>>> CURRENT MESSAGE FROM MASTER (${currentTurn.sender}) TO HANDLE NOW:
"${currentTurn.text}"

Respond with ONE valid JSON object matching the schema.`;

    let rawText = "";

    if (this.provider === "gemini") {
      rawText = await this.callGemini(userPrompt);
    } else if (this.provider === "claude") {
      rawText = await this.callClaude(userPrompt);
    } else {
      rawText = await this.callOpenAICompatible(userPrompt, true);
    }

    return this.parseDecision(rawText);
  }

  async callGemini(userPrompt) {
    if (!this.apiKey) {
      throw new Error("Missing GEMINI_API_KEY. Set it in config.json or environment.");
    }
    const cleanModel = this.model.replace(/^models\//, "");
    const url = `${this.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${this.apiKey}`;

    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: this.temperature,
          maxOutputTokens: this.maxTokens,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Gemini API error (${res.status}): ${err}`);
    }

    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  }

  async callClaude(userPrompt) {
    if (!this.apiKey) {
      throw new Error("Missing ANTHROPIC_API_KEY. Set it in config.json or environment.");
    }
    const url = `${this.baseUrl}/messages`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: this.maxTokens,
        temperature: this.temperature,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: userPrompt }],
      }),
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Claude API error (${res.status}): ${err}`);
    }

    const data = await res.json();
    return data.content?.[0]?.text || "{}";
  }

  async callOpenAICompatible(userPrompt, tryJsonMode = true) {
    const url = `${this.baseUrl}/chat/completions`;
    const headers = { "Content-Type": "application/json" };
    if (this.apiKey) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }

    const payload = {
      model: this.model,
      temperature: this.temperature,
      max_tokens: this.maxTokens,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
    };

    if (tryJsonMode && this.provider !== "ollama") {
      payload.response_format = { type: "json_object" };
    }

    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const err = await res.text();
      // Fallback if model doesn't support response_format: json_object
      if (tryJsonMode && res.status === 400 && err.toLowerCase().includes("response_format")) {
        return this.callOpenAICompatible(userPrompt, false);
      }
      throw new Error(`${this.provider} API error (${res.status}): ${err}`);
    }

    const data = await res.json();
    return data.choices?.[0]?.message?.content || "{}";
  }

  parseDecision(rawText) {
    // Strip reasoning tags like <think>...</think>
    let clean = rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();

    // Extract outermost JSON object { ... } robustly
    const firstBrace = clean.indexOf("{");
    const lastBrace = clean.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      clean = clean.slice(firstBrace, lastBrace + 1);
    }

    try {
      const parsed = JSON.parse(clean);
      return {
        thought: parsed.thought || "",
        speech: parsed.speech || null,
        continue_goal: Boolean(parsed.continue_goal),
        actions: Array.isArray(parsed.actions) ? parsed.actions : [],
      };
    } catch {
      return {
        thought: "JSON parse failed",
        speech: null,
        continue_goal: false,
        actions: [],
      };
    }
  }
}
