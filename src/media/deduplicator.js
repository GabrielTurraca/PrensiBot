import crypto from "crypto";
import fsPromises from "fs/promises";
import { createReadStream, existsSync } from "fs";

const DEFAULT_INDEX_PATH = "./temp/media_hashes.json";
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 días
const MAX_ENTRIES = 5000;

/**
 * Calcula el hash SHA-256 de un archivo local por streaming (bajo consumo de RAM).
 */
export function calcularSha256Archivo(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/**
 * Índice persistente en disco para evitar subir archivos multimedia idénticos a Google Drive.
 */
export class MediaDeduplicator {
  constructor(indexPath = DEFAULT_INDEX_PATH, ttlMs = DEFAULT_TTL_MS) {
    this.indexPath = indexPath;
    this.ttlMs = ttlMs;
    this.entries = new Map(); // hash -> { timestamp, name, folder }
    this.loaded = false;
  }

  async load() {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.indexPath)) return;
    try {
      const raw = await fsPromises.readFile(this.indexPath, "utf8");
      const parsed = JSON.parse(raw);
      const now = Date.now();
      for (const [hash, meta] of Object.entries(parsed)) {
        if (meta && typeof meta.timestamp === "number" && (now - meta.timestamp) <= this.ttlMs) {
          this.entries.set(hash, meta);
        }
      }
    } catch (err) {
      console.warn("[deduplicator] No se pudo cargar índice de hashes:", err.message);
    }
  }

  prune(now = Date.now()) {
    for (const [hash, meta] of this.entries.entries()) {
      if ((now - meta.timestamp) > this.ttlMs) {
        this.entries.delete(hash);
      }
    }
    while (this.entries.size > MAX_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
  }

  has(hash) {
    if (!hash) return false;
    const meta = this.entries.get(hash);
    if (!meta) return false;
    if ((Date.now() - meta.timestamp) > this.ttlMs) {
      this.entries.delete(hash);
      return false;
    }
    return true;
  }

  get(hash) {
    return this.has(hash) ? this.entries.get(hash) : null;
  }

  async add(hash, meta = {}) {
    if (!hash) return;
    await this.load();
    this.entries.set(hash, {
      timestamp: Date.now(),
      name: meta.name || "",
      folder: meta.folder || ""
    });
    this.prune();
    await this.save();
  }

  async save() {
    try {
      const obj = Object.fromEntries(this.entries.entries());
      const tmpPath = `${this.indexPath}.tmp`;
      await fsPromises.writeFile(tmpPath, JSON.stringify(obj), "utf8");
      await fsPromises.rename(tmpPath, this.indexPath);
    } catch (err) {
      console.warn("[deduplicator] Error guardando índice de hashes:", err.message);
    }
  }
}
