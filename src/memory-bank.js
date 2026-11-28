import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, "..", "data");
const PLACES_FILE = path.join(DATA_DIR, "places.json");

/**
 * Memory Bank for AiPC
 * Persists landmarks, bases, mines, and user-defined points of interest.
 * Inspired by Mindcraft's memory bank with persistent JSON storage.
 */
export class MemoryBank {
  constructor() {
    this.places = {};
    this.init();
  }

  init() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(PLACES_FILE)) {
        const raw = fs.readFileSync(PLACES_FILE, "utf-8");
        this.places = JSON.parse(raw);
      } else {
        this.places = {};
        this.save();
      }
    } catch (err) {
      console.warn(`[MemoryBank] Failed to load places: ${err.message}`);
      this.places = {};
    }
  }

  save() {
    try {
      fs.writeFileSync(PLACES_FILE, JSON.stringify(this.places, null, 2), "utf-8");
    } catch (err) {
      console.error(`[MemoryBank] Failed to save places: ${err.message}`);
    }
  }

  rememberPlace(name, x, y, z, dimension = "overworld", description = "") {
    const key = name.toLowerCase().trim();
    this.places[key] = {
      name,
      x: Math.round(x),
      y: Math.round(y),
      z: Math.round(z),
      dimension,
      description: description || `Saved location '${name}'`,
      updatedAt: new Date().toISOString()
    };
    this.save();
    return this.places[key];
  }

  recallPlace(name) {
    if (!name) return null;
    return this.places[name.toLowerCase().trim()] || null;
  }

  deletePlace(name) {
    if (!name) return false;
    const key = name.toLowerCase().trim();
    if (this.places[key]) {
      delete this.places[key];
      this.save();
      return true;
    }
    return false;
  }

  getAllPlaces() {
    return Object.values(this.places);
  }

  getPlaceSummary() {
    const keys = Object.keys(this.places);
    if (keys.length === 0) return "No saved places yet.";
    return keys.map(k => {
      const p = this.places[k];
      return `${p.name}: (${p.x}, ${p.y}, ${p.z})`;
    }).join(", ");
  }
}
