import fs from "node:fs/promises";
import path from "node:path";
import { readLitematic } from "../action/player-app/litematic.js";

/**
 * Schematic Manager
 * Loads .litematic and .schematic files from the schematics directory.
 */
export class SchematicManager {
  constructor(schematicsDir) {
    this.schematicsDir = schematicsDir || path.resolve(process.cwd(), "schematics");
  }

  async listSchematics() {
    try {
      await fs.mkdir(this.schematicsDir, { recursive: true });
      const files = await fs.readdir(this.schematicsDir);
      return files.filter(f => f.endsWith(".litematic") || f.endsWith(".schematic"));
    } catch {
      return [];
    }
  }

  async loadSchematic(filename) {
    const filePath = path.isAbsolute(filename) ? filename : path.join(this.schematicsDir, filename);
    const fileBytes = await fs.readFile(filePath);
    
    if (filePath.endsWith(".litematic")) {
      const parsed = readLitematic(fileBytes);
      return {
        filename: path.basename(filePath),
        format: "litematic",
        blocks: Array.from(parsed.blocks.values())
      };
    }

    throw new Error(`Unsupported schematic format: ${filename}. Supported format: .litematic`);
  }
}
