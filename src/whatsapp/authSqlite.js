import { DatabaseSync } from "node:sqlite";
import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";
import fsPromises from "fs/promises";
import { existsSync } from "fs";
import path from "path";

const DEFAULT_PRUNE_AGE_MS = 60 * 24 * 60 * 60 * 1000; // 60 días

function fixLegacyFileName(file) {
  return file.replace(/\.json$/i, "");
}

/**
 * Adaptador de estado de autenticación de Baileys respaldado por SQLite nativo (node:sqlite)
 * en modo WAL con mutex secuencial y transacciones atómicas.
 * Evita corrupción de claves Signal ("Bad MAC") por escrituras concurrentes y migra
 * automáticamente archivos existentes desde `legacyAuthDir` si la base aún no tiene credenciales.
 */
export async function useSqliteAuthState(dbPath = "./auth_info.db", legacyAuthDir = "./auth_info") {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const stmtGet = db.prepare("SELECT value FROM auth_state WHERE key = ?");
  const stmtSet = db.prepare(`
    INSERT INTO auth_state (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  const stmtDel = db.prepare("DELETE FROM auth_state WHERE key = ?");

  let writeChain = Promise.resolve();
  let closed = false;

  const enqueueWrite = (fn) => {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  };

  const readData = (key) => {
    const row = stmtGet.get(key);
    if (!row) return null;
    try {
      return JSON.parse(row.value, BufferJSON.reviver);
    } catch (err) {
      console.error(`[authSqlite] Error deserializando clave ${key}:`, err.message);
      return null;
    }
  };

  const applyEntries = (entries) => {
    if (closed) return;
    const now = Date.now();
    db.exec("BEGIN TRANSACTION;");
    try {
      for (const [key, value] of entries) {
        if (value === null || value === undefined) {
          stmtDel.run(key);
        } else {
          stmtSet.run(key, JSON.stringify(value, BufferJSON.replacer), now);
        }
      }
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  };

  // Migración única desde ./auth_info/ si aún no existe creds en SQLite
  if (!readData("creds") && legacyAuthDir && existsSync(legacyAuthDir)) {
    try {
      const files = await fsPromises.readdir(legacyAuthDir);
      const jsonFiles = files.filter((f) => f.endsWith(".json"));
      if (jsonFiles.length > 0) {
        const entries = [];
        for (const file of jsonFiles) {
          try {
            const raw = await fsPromises.readFile(path.join(legacyAuthDir, file), "utf8");
            const parsed = JSON.parse(raw, BufferJSON.reviver);
            entries.push([fixLegacyFileName(file), parsed]);
          } catch (fileErr) {
            console.warn(`[authSqlite] Omitiendo archivo legado corrupto ${file}:`, fileErr.message);
          }
        }
        if (entries.length > 0) {
          applyEntries(entries);
          console.log(`💾 [authSqlite] Migradas ${entries.length} claves desde ${legacyAuthDir} hacia ${dbPath}`);
        }
      }
    } catch (migErr) {
      console.warn(`[authSqlite] No se pudo migrar ${legacyAuthDir}:`, migErr.message);
    }
  }

  let creds = readData("creds");
  if (!creds) {
    creds = initAuthCreds();
    applyEntries([["creds", creds]]);
  }

  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        const data = {};
        for (const id of ids) {
          let value = readData(`${type}-${id}`);
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }
          data[id] = value;
        }
        return data;
      },
      set: async (data) => {
        return enqueueWrite(() => {
          const entries = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              entries.push([`${category}-${id}`, value ?? null]);
            }
          }
          if (entries.length > 0) {
            applyEntries(entries);
          }
        });
      }
    }
  };

  const saveCreds = async () => {
    return enqueueWrite(() => {
      applyEntries([["creds", state.creds]]);
    });
  };

  const pruneOldKeys = (maxAgeMs = DEFAULT_PRUNE_AGE_MS) => {
    const cutoff = Date.now() - maxAgeMs;
    const res = db.prepare(`
      DELETE FROM auth_state
      WHERE updated_at < ?
        AND (key LIKE 'pre-key-%' OR key LIKE 'session-%')
    `).run(cutoff);
    return res.changes;
  };

  const clearSessionKeys = async (prefix = "session-") => {
    return enqueueWrite(() => {
      const res = db.prepare("DELETE FROM auth_state WHERE key LIKE ?").run(`${prefix}%`);
      return res.changes;
    });
  };

  const close = async () => {
    await writeChain;
    if (!closed) {
      closed = true;
      try {
        db.close();
      } catch (e) {
        // Ignorar si ya estaba cerrada
      }
    }
  };

  return { state, saveCreds, pruneOldKeys, clearSessionKeys, close };
}
