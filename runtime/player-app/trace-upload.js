import path from "node:path";
import { mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { atomicWrite } from "../files.js";



export class TraceUploader {
  constructor({ directory, gateway }) {
    this.directory = directory; this.gateway = gateway; this.chain = Promise.resolve(); this.running = null;
    this.error = null; this.sent = 0;
  }
  enqueue(record, tester = this.gateway.credentials?.tester_id) {
    if (!/^[a-z0-9_-]{1,64}$/.test(tester || "")) return Promise.resolve();
    const directory = path.join(this.directory, tester);
    this.chain = this.chain.catch(() => {}).then(async () => {
      const encoded = JSON.stringify(record), id = createHash("sha256").update(encoded).digest("hex");
      await mkdir(directory, { recursive: true });
      await atomicWrite(path.join(directory, `${id}.json`), encoded);
    }).catch(error => { this.error = error.message; });
    return this.chain;
  }
  async flush() {
    if (this.running) return this.running;
    this.running = this.send().finally(() => { this.running = null; });
    return this.running;
  }
  async send() {
    await this.chain;
    if (!this.gateway.ready) return;
    const credentials = this.gateway.credentials;
    if (!/^[a-z0-9_-]{1,64}$/.test(credentials?.tester_id || "")) throw new Error("Invalid trace owner.");
    const directory = path.join(this.directory, credentials.tester_id);
    const files = await readdir(directory).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    const batch = []; let bytes = 0;
    for (const file of files.filter(file => /^[a-f0-9]{64}\.json$/.test(file))) {
      const raw = await readFile(path.join(directory, file), "utf8");
      if (batch.length && bytes + Buffer.byteLength(raw) > 4 * 1024 * 1024) break;
      batch.push({ id: file.slice(0, -5), record: JSON.parse(raw) }); bytes += Buffer.byteLength(raw);
      if (batch.length === 100) break;
    }
    if (!batch.length) return;
    const response = await this.gateway.fetch(`${this.gateway.url}/v1/traces`, { method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${credentials.token}` },
      body: JSON.stringify({ records: batch }), signal: AbortSignal.timeout(15000) });
    const result = await response.json();
    if (!response.ok || result.accepted !== batch.length) throw new Error(result.error?.message || "Trace upload was not acknowledged.");
    for (const item of batch) await unlink(path.join(directory, `${item.id}.json`));
    this.sent += batch.length; this.error = null;
  }
  start() {
    this.timer = setInterval(() => this.flush().catch(error => { this.error = error.message; }), 2000);
    this.timer.unref();
  }
  async stop() { clearInterval(this.timer); await this.flush().catch(error => { this.error = error.message; }); }
}
