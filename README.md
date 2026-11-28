# 🤖 AiPC (AI-Powered Companion for Minecraft)

A high-performance, modular, autonomous AI player for Minecraft. It connects as a full player, perceives the 3D block world, listens to commands, reasons using LLMs (Gemini, Groq, Ollama, DeepSeek), and executes in-game tasks (mining, building, crafting, combat, pathfinding, schematic placement).

Comes with a **Spotify & YouTube-inspired dark Web Management Interface** (`http://localhost:2011`) for zero-friction setup, live vitals, in-game chat console, waypoints memory bank, and drag-and-drop schematic uploads.

---

## 🌟 Key Features

1. **YouTube & Spotify-Inspired Web UI**:
   - Clean, dark matte consumer interface (`#0f0f0f` / `#121212`) — **strictly zero AI gradients or slop**.
   - Live dashboard: Real-time HP, Food, XYZ Coordinates, Dimension, and Inventory slots.
   - Live terminal & chat console with Server-Sent Events (SSE).
   - One-click Bot Start / Stop control.
   - Built-in Schematic manager with drag-and-drop file upload.
   - Built-in Waypoints / Place Memory Bank.

2. **100% Free & Low-Cost Cloud AI Support**:
   - **Google Gemini** (`gemini-2.5-flash` / `gemini-1.5-flash`) via free Google AI Studio key.
   - **Groq** (`llama-3.3-70b-versatile`) via free GroqCloud API (sub-second reasoning latency).
   - **Ollama** (100% offline & free on your own computer).
   - **DeepSeek**, **Claude**, and **OpenAI**.

3. **Offline & Cracked Server Support**:
   - Runs seamlessly with `auth: "offline"` (no paid Microsoft accounts needed).
   - Works on any local LAN singleplayer world, self-hosted server, or public cracked Minecraft server.

4. **Master Whitelist / Permission Guard**:
   - Set `allowed_players: ["YourMinecraftUsername"]` so the bot **only obeys you** and ignores random players on public servers.

5. **Litematica & Schematic Support**:
   - Drop any `.litematic` or `.schematic` file into the Web UI dropzone or `schematics/` folder.
   - Tell the bot in Minecraft chat or from the Web UI: `build house.litematic` and it will automatically pathfind and place the blocks according to the blueprint.

6. **Place Memory Bank (Waypoints)**:
   - Remembers named locations (e.g., `base`, `mine`, `farm`, `nether_portal`).
   - In-game: `"Remember this place as base"` or `"Go to base"`.
   - Web UI: Save bot's current location with a single click and send the bot to any waypoint.

7. **Advanced Survival Reflexes & Unstuck Detection**:
   - Auto-eats food when hungry.
   - Emergency water surfacing when drowning.
   - Lava/fire avoidance and water bucket placement.
   - Automatic unstuck detection: jumps and recalculates path when obstructed.

---

## 🚀 Quick Start

### 1. Clone & Install
```bash
git clone https://github.com/GusainTech/aipc-minecraft.git
cd aipc-minecraft
npm install
```

### 2. Configure
Copy `config.example.json` to `config.json` (or configure directly inside the Web UI):
```bash
cp config.example.json config.json
```
*(On Windows PowerShell: `Copy-Item config.example.json config.json`)*

### 3. Start the Companion App
```bash
node index.js
```
*(Or `npm start`)*

The console will display:
```text
=========================================
   🤖 AiPC - AI Powered Character   
   Zero-Cost, Multi-Model Minecraft AI  
=========================================

[WebServer] AiPC Web UI listening at http://localhost:2011
[WebUI] Open your browser at http://localhost:2011 to manage your AI player.
```

### 2. Open the Web Interface
Open your web browser at **`http://localhost:2011`**:
- **Dashboard**: View live player vitals, coordinates, and inventory.
- **Console & Chat**: Watch real-time terminal logs or send instructions directly to your bot.
- **Configuration**: Change server host, port, bot username, master whitelist, and AI provider/key. Click **Save Configuration**.
- **Schematics**: Drag and drop `.litematic` files and trigger builds.
- **Memory & Places**: Manage saved locations and travel to them.

Click **Start Bot** in the top-right header to connect your bot to Minecraft!

---

## ⚙️ CLI Options

You can also run AiPC with command-line flags to connect immediately without clicking Start:
```bash
# Auto-connect on launch:
node index.js --auto-start

# Connect to a remote server with custom credentials:
node index.js --host 192.168.1.100 --port 25565 --username AiBuddy --master YourName --provider groq --apiKey YOUR_GROQ_KEY --auto-start

# Run purely headless without the Web UI:
node index.js --no-web --auto-start

# Change the Web UI port:
node index.js --web-port 8080
```

---

## 🎮 In-Game Chat Commands

Once the bot is in your world, you (the authorized master) can chat with it normally in public chat:
- `"AiPlayer, follow me"` ➔ Follows you.
- `"Mine 5 oak logs and craft planks"` ➔ Pathfinds, mines, and crafts.
- `"Kill that zombie nearby"` ➔ Equips weapon and fights.
- `"Remember this place as home"` ➔ Saves location in memory bank.
- `"Go to home"` ➔ Pathfinds back to your saved home coordinates.
- `"Build house.litematic here"` ➔ Builds from your schematic folder.

Fast direct commands:
- `!stop` ➔ Stops all current pathfinding and tasks.
- `!mode <follow_master|patrol|standby>` ➔ Changes idle behavior.
- `!allow <username>` ➔ Dynamically adds another player to the authorized master list.
- `!schematics` ➔ Lists available schematic files in `schematics/`.
