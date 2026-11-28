/**
 * AiPC Web UI Client Application
 * Handles tab navigation, real-time SSE stream, forms, and bot orchestration.
 */

const state = {
  activeTab: "dashboard",
  botRunning: false,
  botConnected: false,
  status: null,
  config: null
};

// --- DOM Elements ---
const navItems = document.querySelectorAll(".nav-item");
const tabViews = document.querySelectorAll(".tab-view");
const pageTitle = document.getElementById("pageTitle");
const toggleBotBtn = document.getElementById("toggleBotBtn");
const sidebarStatusDot = document.getElementById("sidebarStatusDot");
const sidebarStatusLabel = document.getElementById("sidebarStatusLabel");
const sidebarTargetServer = document.getElementById("sidebarTargetServer");
const botNamePill = document.getElementById("botNamePill");
const botVitalsPill = document.getElementById("botVitalsPill");

// Dashboard Elements
const dashStatus = document.getElementById("dashStatus");
const dashServerInfo = document.getElementById("dashServerInfo");
const dashHealth = document.getElementById("dashHealth");
const dashFood = document.getElementById("dashFood");
const dashCoords = document.getElementById("dashCoords");
const dashDimension = document.getElementById("dashDimension");
const dashAiModel = document.getElementById("dashAiModel");
const dashAiProvider = document.getElementById("dashAiProvider");
const inventoryGrid = document.getElementById("inventoryGrid");

// Console & Chat Elements
const consoleOutput = document.getElementById("consoleOutput");
const clearConsoleBtn = document.getElementById("clearConsoleBtn");
const chatInput = document.getElementById("chatInput");
const sendChatBtn = document.getElementById("sendChatBtn");

// Config Elements
const configForm = document.getElementById("configForm");
const cfgHost = document.getElementById("cfgHost");
const cfgPort = document.getElementById("cfgPort");
const cfgVersion = document.getElementById("cfgVersion");
const cfgUsername = document.getElementById("cfgUsername");
const cfgAuth = document.getElementById("cfgAuth");
const cfgIdleMode = document.getElementById("cfgIdleMode");
const cfgWhitelist = document.getElementById("cfgWhitelist");
const cfgAiProvider = document.getElementById("cfgAiProvider");
const cfgAiModel = document.getElementById("cfgAiModel");
const cfgApiKey = document.getElementById("cfgApiKey");
const toggleApiKeyBtn = document.getElementById("toggleApiKeyBtn");
const saveStatusMsg = document.getElementById("saveStatusMsg");

// Schematics Elements
const schematicDropzone = document.getElementById("schematicDropzone");
const schematicFileInput = document.getElementById("schematicFileInput");
const schematicsTableBody = document.getElementById("schematicsTableBody");

// Places Elements
const placesTableBody = document.getElementById("placesTableBody");
const manualPlaceForm = document.getElementById("manualPlaceForm");
const autofillCoordsBtn = document.getElementById("autofillCoordsBtn");

// --- Initialization ---
document.addEventListener("DOMContentLoaded", () => {
  setupNavigation();
  setupBotControls();
  setupChat();
  setupConfigForm();
  setupSchematics();
  setupPlaces();
  setupSSE();
  fetchConfig();
  fetchPlaces();
  fetchSchematics();
});

// --- Navigation Tabs ---
function setupNavigation() {
  const titles = {
    dashboard: "Dashboard",
    console: "Live Console & Chat",
    config: "Configuration",
    schematics: "Schematics Manager",
    places: "Memory & Places"
  };

  navItems.forEach(btn => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-tab");
      state.activeTab = tab;

      navItems.forEach(b => b.classList.remove("active"));
      tabViews.forEach(v => v.classList.remove("active"));

      btn.classList.add("active");
      const targetView = document.getElementById(`view-${tab}`);
      if (targetView) targetView.classList.add("active");

      pageTitle.textContent = titles[tab] || "Dashboard";

      if (tab === "schematics") fetchSchematics();
      if (tab === "places") fetchPlaces();
    });
  });
}

// --- Bot Start/Stop Controls ---
function setupBotControls() {
  toggleBotBtn.addEventListener("click", async () => {
    toggleBotBtn.disabled = true;
    try {
      const endpoint = state.botRunning ? "/api/bot/stop" : "/api/bot/start";
      const res = await fetch(endpoint, { method: "POST" });
      const data = await res.json();
      if (data.status) {
        updateStatus(data.status);
      }
    } catch (err) {
      showToast(`Error: ${err.message}`);
    } finally {
      toggleBotBtn.disabled = false;
    }
  });

  // Quick Action Buttons
  document.getElementById("actFollowMaster")?.addEventListener("click", () => {
    sendInGameCommand("follow me");
  });
  document.getElementById("actChop")?.addEventListener("click", () => {
    sendInGameCommand("chop tree");
  });
  document.getElementById("actBoat")?.addEventListener("click", () => {
    sendInGameCommand("sit in boat");
  });
  document.getElementById("actDismount")?.addEventListener("click", () => {
    sendInGameCommand("dismount");
  });
  document.getElementById("actFlee")?.addEventListener("click", () => {
    sendInGameCommand("flee");
  });
  document.getElementById("actEat")?.addEventListener("click", () => {
    sendInGameCommand("eat");
  });
  document.getElementById("actStop")?.addEventListener("click", () => {
    sendInGameCommand("stop");
  });
  document.getElementById("actSleep")?.addEventListener("click", () => {
    sendInGameCommand("sleep");
  });
}

// --- Live Console & Chat ---
function setupChat() {
  sendChatBtn.addEventListener("click", submitChat);
  chatInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitChat();
  });

  clearConsoleBtn.addEventListener("click", () => {
    consoleOutput.innerHTML = "";
  });
}

async function submitChat() {
  const msg = chatInput.value.trim();
  if (!msg) return;

  chatInput.value = "";
  appendLog("info", `[User Web Command] ${msg}`);

  try {
    const res = await fetch("/api/bot/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: msg, sender: "WebMaster" })
    });
    const data = await res.json();
    if (data.result && data.result.text) {
      appendLog("info", `[AiPC Response] ${data.result.text}`);
    }
  } catch (err) {
    appendLog("error", `[Error] ${err.message}`);
  }
}

function sendInGameCommand(cmd) {
  chatInput.value = cmd;
  submitChat();
}

function appendLog(level, message, timeStr = null) {
  const time = timeStr || new Date().toLocaleTimeString();
  const entry = document.createElement("div");
  entry.className = `log-entry ${level}`;
  entry.innerHTML = `<span class="log-time">[${time}]</span><span class="log-msg">${escapeHtml(message)}</span>`;
  consoleOutput.appendChild(entry);

  // Auto-scroll if near bottom
  consoleOutput.scrollTop = consoleOutput.scrollHeight;
}

// --- SSE Realtime Stream ---
function setupSSE() {
  const evtSource = new EventSource("/api/events");

  evtSource.addEventListener("init", (e) => {
    const data = JSON.parse(e.data);
    if (data.logs) {
      data.logs.forEach(l => appendLog(l.level, l.message, l.time));
    }
    if (data.status) {
      updateStatus(data.status);
    }
  });

  evtSource.addEventListener("log", (e) => {
    const log = JSON.parse(e.data);
    appendLog(log.level, log.message, log.time);
  });

  evtSource.addEventListener("status", (e) => {
    const status = JSON.parse(e.data);
    updateStatus(status);
  });

  evtSource.addEventListener("places_updated", (e) => {
    const places = JSON.parse(e.data);
    renderPlacesTable(places);
  });

  evtSource.onerror = () => {
    // Attempt auto-reconnect silently handled by EventSource
  };
}

// --- Update UI with Bot Status ---
function updateStatus(status) {
  state.status = status;
  state.botRunning = !!status.running;
  state.botConnected = !!status.connected;

  // Toggle button styling
  if (state.botRunning) {
    toggleBotBtn.textContent = "Stop Bot";
    toggleBotBtn.className = "btn btn-danger";
  } else {
    toggleBotBtn.textContent = "Start Bot";
    toggleBotBtn.className = "btn btn-primary";
  }

  // Sidebar indicators
  if (state.botConnected) {
    sidebarStatusDot.className = "status-dot online";
    sidebarStatusLabel.textContent = "Connected";
    dashStatus.textContent = "Connected & Active";
    dashStatus.style.color = "var(--accent-green)";
  } else if (state.botRunning) {
    sidebarStatusDot.className = "status-dot";
    sidebarStatusDot.style.backgroundColor = "#f7ba3e";
    sidebarStatusLabel.textContent = "Connecting...";
    dashStatus.textContent = "Connecting to server...";
    dashStatus.style.color = "#f7ba3e";
  } else {
    sidebarStatusDot.className = "status-dot";
    sidebarStatusDot.style.backgroundColor = "var(--accent-red)";
    sidebarStatusLabel.textContent = "Offline";
    dashStatus.textContent = "Disconnected / Stopped";
    dashStatus.style.color = "var(--text-primary)";
  }

  const srv = status.server || {};
  sidebarTargetServer.textContent = `${srv.host || "127.0.0.1"}:${srv.port || 25565}`;
  dashServerInfo.textContent = `Target: ${srv.host || "127.0.0.1"}:${srv.port || 25565}`;

  // Pills
  botNamePill.textContent = `Bot: ${status.username || "AroPlayer"}`;
  botVitalsPill.textContent = `HP: ${status.health ?? "--"} | Food: ${status.food ?? "--"}`;

  // Dashboard Vitals (Real-Time Animation)
  const healthVal = status.health != null ? Math.max(0, Math.min(20, status.health)) : 0;
  const foodVal = status.food != null ? Math.max(0, Math.min(20, status.food)) : 0;

  dashHealth.textContent = `${Math.round(healthVal)} / 20 HP`;
  dashFood.textContent = `${Math.round(foodVal)} / 20`;

  const healthBarFill = document.getElementById("healthBarFill");
  const foodBarFill = document.getElementById("foodBarFill");
  if (healthBarFill) healthBarFill.style.width = `${(healthVal / 20) * 100}%`;
  if (foodBarFill) foodBarFill.style.width = `${(foodVal / 20) * 100}%`;

  const pos = status.position || { x: 0, y: 0, z: 0 };
  const valX = document.getElementById("valCoordX");
  const valY = document.getElementById("valCoordY");
  const valZ = document.getElementById("valCoordZ");
  if (valX) valX.textContent = Math.round(pos.x);
  if (valY) valY.textContent = Math.round(pos.y);
  if (valZ) valZ.textContent = Math.round(pos.z);

  dashDimension.textContent = `Dimension: ${status.dimension || "overworld"}`;
  state.currentPosition = {
    x: Math.round(pos.x),
    y: Math.round(pos.y),
    z: Math.round(pos.z),
    dimension: status.dimension || "overworld"
  };

  if (status.activeModel) {
    dashAiModel.textContent = status.activeModel.model || "gemini-2.5-flash";
    dashAiProvider.textContent = `Provider: ${status.activeModel.provider || "gemini"}`;
  }

  // Render inventory
  renderInventory(status.inventory || []);
}

function renderInventory(items) {
  if (!items || items.length === 0) {
    inventoryGrid.innerHTML = `<div class="inventory-empty">No items in inventory.</div>`;
    return;
  }

  inventoryGrid.innerHTML = items.map(item => `
    <div class="inventory-slot">
      <span class="slot-count">x${item.count}</span>
      <span class="slot-name">${escapeHtml(item.displayName || item.name)}</span>
    </div>
  `).join("");
}

// --- Configuration ---
async function fetchConfig() {
  try {
    const res = await fetch("/api/config");
    const cfg = await res.json();
    state.config = cfg;

    cfgHost.value = cfg.server?.host || "127.0.0.1";
    cfgPort.value = cfg.server?.port || 25565;
    cfgVersion.value = cfg.server?.version || "";
    cfgUsername.value = cfg.bot?.username || "AroPlayer";
    cfgAuth.value = cfg.bot?.auth || "offline";
    cfgIdleMode.value = cfg.bot?.idle_mode || "follow_master";
    cfgWhitelist.value = (cfg.bot?.allowed_players || []).join(", ");
    cfgAiProvider.value = cfg.ai?.provider || "gemini";
    cfgAiModel.value = cfg.ai?.model || "gemini-2.5-flash";
    cfgApiKey.value = cfg.ai?.api_key || "";
  } catch (err) {
    console.error("Failed to load config:", err);
  }
}

function setupConfigForm() {
  toggleApiKeyBtn.addEventListener("click", () => {
    if (cfgApiKey.type === "password") {
      cfgApiKey.type = "text";
      toggleApiKeyBtn.textContent = "Hide";
    } else {
      cfgApiKey.type = "password";
      toggleApiKeyBtn.textContent = "Show";
    }
  });

  // Auto-fill default model on provider change
  cfgAiProvider.addEventListener("change", () => {
    const defaults = {
      gemini: "gemini-2.5-flash",
      groq: "llama-3.3-70b-versatile",
      ollama: "llama3",
      deepseek: "deepseek-chat",
      claude: "claude-3-5-haiku-20241022",
      openai: "gpt-4o-mini"
    };
    if (defaults[cfgAiProvider.value]) {
      cfgAiModel.value = defaults[cfgAiProvider.value];
    }
  });

  configForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    const allowed = cfgWhitelist.value
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);

    const payload = {
      server: {
        host: cfgHost.value.trim(),
        port: parseInt(cfgPort.value, 10) || 25565,
        version: cfgVersion.value.trim() || undefined
      },
      bot: {
        username: cfgUsername.value.trim() || "AroPlayer",
        auth: cfgAuth.value,
        allowed_players: allowed,
        idle_mode: cfgIdleMode.value
      },
      ai: {
        provider: cfgAiProvider.value,
        model: cfgAiModel.value.trim(),
        api_key: cfgApiKey.value.trim()
      }
    };

    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (data.success) {
        saveStatusMsg.textContent = "✓ Settings saved!";
        showToast("Configuration successfully updated");
        setTimeout(() => { saveStatusMsg.textContent = ""; }, 3000);
      }
    } catch (err) {
      showToast(`Save error: ${err.message}`);
    }
  });
}

// --- Schematics Manager ---
function setupSchematics() {
  schematicDropzone.addEventListener("click", () => {
    schematicFileInput.click();
  });

  schematicDropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    schematicDropzone.classList.add("dragover");
  });

  schematicDropzone.addEventListener("dragleave", () => {
    schematicDropzone.classList.remove("dragover");
  });

  schematicDropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    schematicDropzone.classList.remove("dragover");
    if (e.dataTransfer.files.length > 0) {
      uploadSchematic(e.dataTransfer.files[0]);
    }
  });

  schematicFileInput.addEventListener("change", () => {
    if (schematicFileInput.files.length > 0) {
      uploadSchematic(schematicFileInput.files[0]);
    }
  });
}

async function uploadSchematic(file) {
  if (!file.name.endsWith(".litematic") && !file.name.endsWith(".schematic")) {
    showToast("Please upload a .litematic or .schematic file");
    return;
  }

  showToast(`Uploading ${file.name}...`);
  try {
    const res = await fetch("/api/schematics/upload", {
      method: "POST",
      headers: {
        "X-Filename": file.name,
        "Content-Type": "application/octet-stream"
      },
      body: file
    });
    const data = await res.json();
    if (data.success) {
      showToast(`Uploaded ${data.filename}`);
      fetchSchematics();
    } else {
      showToast(`Upload failed: ${data.error}`);
    }
  } catch (err) {
    showToast(`Upload error: ${err.message}`);
  }
}

async function fetchSchematics() {
  try {
    const res = await fetch("/api/schematics");
    const data = await res.json();
    renderSchematicsTable(data.files || []);
  } catch (err) {
    console.error("Failed to fetch schematics:", err);
  }
}

function renderSchematicsTable(files) {
  if (files.length === 0) {
    schematicsTableBody.innerHTML = `<tr><td colspan="4" class="table-empty">No schematic files uploaded yet. Drop a file above!</td></tr>`;
    return;
  }

  schematicsTableBody.innerHTML = files.map(f => {
    const sizeKb = (f.size / 1024).toFixed(1) + " KB";
    const dateStr = new Date(f.mtime).toLocaleString();
    return `
      <tr>
        <td><strong>${escapeHtml(f.name)}</strong></td>
        <td>${sizeKb}</td>
        <td>${dateStr}</td>
        <td>
          <button class="btn btn-small" onclick="buildSchematic('${escapeHtml(f.name)}')">Build in Game</button>
        </td>
      </tr>
    `;
  }).join("");
}

window.buildSchematic = (filename) => {
  sendInGameCommand(`build ${filename}`);
  showToast(`Sent instruction to build ${filename}`);
};

// --- Memory & Places ---
function setupPlaces() {
  const manualForm = document.getElementById("manualPlaceForm");
  const autofillBtn = document.getElementById("autofillCoordsBtn");
  const nameInput = document.getElementById("manualPlaceName");
  const xInput = document.getElementById("manualPlaceX");
  const yInput = document.getElementById("manualPlaceY");
  const zInput = document.getElementById("manualPlaceZ");
  const dimSelect = document.getElementById("manualPlaceDim");
  const descInput = document.getElementById("manualPlaceDesc");

  if (autofillBtn) {
    autofillBtn.addEventListener("click", () => {
      const pos = state.currentPosition || state.status?.position || { x: 0, y: 0, z: 0 };
      xInput.value = Math.round(pos.x);
      yInput.value = Math.round(pos.y);
      zInput.value = Math.round(pos.z);
      if (dimSelect) dimSelect.value = pos.dimension || "overworld";
      showToast(`Autofilled: (${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})`);
    });
  }

  if (manualForm) {
    manualForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      const x = parseFloat(xInput.value);
      const y = parseFloat(yInput.value);
      const z = parseFloat(zInput.value);
      const dimension = dimSelect.value;
      const description = descInput.value.trim() || `Saved manually by User at ${new Date().toLocaleTimeString()}`;

      if (!name) {
        showToast("Please enter a waypoint name");
        return;
      }

      try {
        const res = await fetch("/api/places", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, x, y, z, dimension, description })
        });
        const data = await res.json();
        if (data.success) {
          showToast(`✓ Waypoint '${name}' saved!`);
          nameInput.value = "";
          descInput.value = "";
          fetchPlaces();
        } else {
          showToast(`Error: ${data.error}`);
        }
      } catch (err) {
        showToast(`Save error: ${err.message}`);
      }
    });
  }
}

async function fetchPlaces() {
  try {
    const res = await fetch("/api/places");
    const data = await res.json();
    renderPlacesTable(data.places || []);
  } catch (err) {
    console.error("Failed to fetch places:", err);
  }
}

function renderPlacesTable(places) {
  if (places.length === 0) {
    placesTableBody.innerHTML = `<tr><td colspan="5" class="table-empty">No places saved yet. Enter coordinates above or ask the AI to remember a place!</td></tr>`;
    return;
  }

  placesTableBody.innerHTML = places.map(p => {
    const isAiSaved = (p.description || "").toLowerCase().includes("autonomous") || p.name.startsWith("waypoint_");
    const badge = isAiSaved
      ? `<span class="vital-badge" style="background:rgba(139,92,246,0.15);color:#a78bfa;border:1px solid rgba(139,92,246,0.3);margin-left:6px;">AI</span>`
      : `<span class="vital-badge" style="background:rgba(16,185,129,0.15);color:#34d399;border:1px solid rgba(16,185,129,0.3);margin-left:6px;">Manual</span>`;

    return `
      <tr>
        <td><strong>${escapeHtml(p.name)}</strong>${badge}</td>
        <td><span class="coord-pill">X: <b>${p.x}</b> Y: <b>${p.y}</b> Z: <b>${p.z}</b></span></td>
        <td><span style="color:var(--accent-amber);">${escapeHtml(p.dimension || "overworld")}</span></td>
        <td>${escapeHtml(p.description || "")}</td>
        <td>
          <button class="btn btn-small btn-action" onclick="gotoPlace('${escapeHtml(p.name)}')">🚀 Go Here</button>
          <button class="btn btn-small btn-danger" onclick="deletePlace('${escapeHtml(p.name)}')">Delete</button>
        </td>
      </tr>
    `;
  }).join("");
}

window.gotoPlace = (name) => {
  sendInGameCommand(`go to ${name}`);
  showToast(`Sent instruction to travel to ${name}`);
};

window.deletePlace = async (name) => {
  if (!confirm(`Are you sure you want to delete place '${name}'?`)) return;
  try {
    const res = await fetch(`/api/places/${encodeURIComponent(name)}`, { method: "DELETE" });
    const data = await res.json();
    if (data.success) {
      showToast(`Deleted ${name}`);
      fetchPlaces();
    }
  } catch (err) {
    showToast(`Error: ${err.message}`);
  }
};

// --- Utilities ---
function showToast(message) {
  const container = document.getElementById("toastContainer");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3500);
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
