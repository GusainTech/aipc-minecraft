import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const SCHEMATICS_DIR = path.join(__dirname, "..", "schematics");
const CONFIG_FILE = path.join(__dirname, "..", "config.json");

/**
 * Native Zero-Dependency Web Server for AiPC
 * Provides REST APIs, SSE real-time stream, and static web UI hosting.
 */
export class WebServer {
  constructor(runner) {
    this.runner = runner; // Reference to AiPC runtime controller
    this.server = null;
    this.sseClients = new Set();
    this.recentLogs = [];
    this.maxLogs = 200;

    this.interceptConsole();
  }

  interceptConsole() {
    const originalLog = console.log;
    const originalWarn = console.warn;
    const originalError = console.error;

    const pushLog = (level, args) => {
      const msg = args.map(a => (typeof a === "object" ? JSON.stringify(a) : String(a))).join(" ");
      const logEntry = {
        id: Date.now() + Math.random(),
        time: new Date().toLocaleTimeString(),
        level,
        message: msg
      };
      this.recentLogs.push(logEntry);
      if (this.recentLogs.length > this.maxLogs) {
        this.recentLogs.shift();
      }
      this.broadcast("log", logEntry);
    };

    console.log = (...args) => {
      originalLog.apply(console, args);
      pushLog("info", args);
    };

    console.warn = (...args) => {
      originalWarn.apply(console, args);
      pushLog("warn", args);
    };

    console.error = (...args) => {
      originalError.apply(console, args);
      pushLog("error", args);
    };
  }

  broadcast(eventType, data) {
    const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.sseClients) {
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }

  start(port = 2011) {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handleRequest(req, res));
      this.server.listen(port, () => {
        console.log(`[WebServer] AiPC Web UI listening at http://localhost:${port}`);
        resolve(port);
      });
      this.server.on("error", reject);
    });
  }

  stop() {
    if (this.server) {
      for (const client of this.sseClients) {
        client.end();
      }
      this.sseClients.clear();
      this.server.close();
    }
  }

  async handleRequest(req, res) {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const pathname = parsedUrl.pathname;
    const method = req.method;

    // CORS headers for local dev convenience
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Filename");

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // SSE Endpoint
    if (pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      });
      res.write("retry: 5000\n\n");

      // Send initial snapshot
      res.write(`event: init\ndata: ${JSON.stringify({ logs: this.recentLogs, status: this.runner.getStatus() })}\n\n`);

      this.sseClients.add(res);
      req.on("close", () => {
        this.sseClients.delete(res);
      });
      return;
    }

    // REST API routes
    if (pathname.startsWith("/api/")) {
      return this.handleApi(req, res, pathname, method);
    }

    // Static file serving
    return this.handleStatic(req, res, pathname);
  }

  async handleApi(req, res, pathname, method) {
    const jsonResponse = (data, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };

    try {
      // 1. GET /api/status
      if (pathname === "/api/status" && method === "GET") {
        return jsonResponse(this.runner.getStatus());
      }

      // 2. GET /api/config & POST /api/config
      if (pathname === "/api/config") {
        if (method === "GET") {
          const fallbackFile = path.join(__dirname, "..", "config.example.json");
          const target = fs.existsSync(CONFIG_FILE) ? CONFIG_FILE : fallbackFile;
          const config = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, "utf-8")) : {};
          return jsonResponse(config);
        } else if (method === "POST") {
          const body = await this.readBody(req);
          const newConfig = JSON.parse(body);
          fs.writeFileSync(CONFIG_FILE, JSON.stringify(newConfig, null, 2), "utf-8");
          this.runner.updateConfig(newConfig);
          this.broadcast("status", this.runner.getStatus());
          return jsonResponse({ success: true, config: newConfig });
        }
      }

      // 3. POST /api/bot/start
      if (pathname === "/api/bot/start" && method === "POST") {
        const ok = await this.runner.startBot();
        this.broadcast("status", this.runner.getStatus());
        return jsonResponse({ success: ok, status: this.runner.getStatus() });
      }

      // 4. POST /api/bot/stop
      if (pathname === "/api/bot/stop" && method === "POST") {
        await this.runner.stopBot();
        this.broadcast("status", this.runner.getStatus());
        return jsonResponse({ success: true, status: this.runner.getStatus() });
      }

      // 5. POST /api/bot/chat
      if (pathname === "/api/bot/chat" && method === "POST") {
        const body = JSON.parse(await this.readBody(req));
        const { message, sender = "WebMaster" } = body;
        if (!message) return jsonResponse({ error: "Empty message" }, 400);

        const result = await this.runner.handleIncomingChat(sender, message, true);
        return jsonResponse({ success: true, result });
      }

      // 6. GET /api/schematics
      if (pathname === "/api/schematics" && method === "GET") {
        if (!fs.existsSync(SCHEMATICS_DIR)) {
          fs.mkdirSync(SCHEMATICS_DIR, { recursive: true });
        }
        const files = fs.readdirSync(SCHEMATICS_DIR).map(name => {
          const stats = fs.statSync(path.join(SCHEMATICS_DIR, name));
          return {
            name,
            size: stats.size,
            mtime: stats.mtime
          };
        });
        return jsonResponse({ files });
      }

      // 7. POST /api/schematics/upload
      if (pathname === "/api/schematics/upload" && method === "POST") {
        let filename = req.headers["x-filename"];
        if (!filename) {
          filename = `upload_${Date.now()}.schematic`;
        }
        // Sanitize filename
        filename = path.basename(filename);
        if (!fs.existsSync(SCHEMATICS_DIR)) {
          fs.mkdirSync(SCHEMATICS_DIR, { recursive: true });
        }
        const dest = path.join(SCHEMATICS_DIR, filename);
        const fileStream = fs.createWriteStream(dest);

        req.pipe(fileStream);

        fileStream.on("finish", () => {
          console.log(`[WebServer] Schematic uploaded: ${filename}`);
          jsonResponse({ success: true, filename });
        });
        fileStream.on("error", (err) => {
          jsonResponse({ error: err.message }, 500);
        });
        return;
      }

      // 8. Places Memory API
      if (pathname === "/api/places") {
        if (method === "GET") {
          return jsonResponse({ places: this.runner.memoryBank?.getAllPlaces() || [] });
        } else if (method === "POST") {
          const body = JSON.parse(await this.readBody(req));
          const { name, x, y, z, dimension, description } = body;
          if (!name) return jsonResponse({ error: "Missing name" }, 400);
          const saved = this.runner.memoryBank?.rememberPlace(name, x, y, z, dimension, description);
          this.broadcast("places_updated", this.runner.memoryBank?.getAllPlaces() || []);
          return jsonResponse({ success: true, place: saved });
        }
      }

      if (pathname.startsWith("/api/places/") && method === "DELETE") {
        const placeName = decodeURIComponent(pathname.substring("/api/places/".length));
        const ok = this.runner.memoryBank?.deletePlace(placeName);
        this.broadcast("places_updated", this.runner.memoryBank?.getAllPlaces() || []);
        return jsonResponse({ success: ok });
      }

      return jsonResponse({ error: "Not Found" }, 404);
    } catch (err) {
      console.error(`[WebServer] API Error on ${pathname}:`, err);
      return jsonResponse({ error: err.message }, 500);
    }
  }

  handleStatic(req, res, pathname) {
    let filePath = pathname === "/" ? "/index.html" : pathname;
    const safePath = path.normalize(path.join(PUBLIC_DIR, filePath));

    if (!safePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
      filePath = "/index.html";
    }

    const targetFile = path.join(PUBLIC_DIR, filePath);
    if (!fs.existsSync(targetFile)) {
      res.writeHead(404);
      res.end("File Not Found");
      return;
    }

    const ext = path.extname(targetFile).toLowerCase();
    const mimeTypes = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".json": "application/json",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon"
    };

    const contentType = mimeTypes[ext] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType });
    fs.createReadStream(targetFile).pipe(res);
  }

  readBody(req) {
    return new Promise((resolve, reject) => {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => resolve(body));
      req.on("error", reject);
    });
  }
}
