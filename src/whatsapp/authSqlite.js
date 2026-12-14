import initSqlJs from "sql.js";
import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";
import fsPromises from "fs/promises";
import { existsSync } from "fs";
import path from "path";

const DEFAULT_PRUNE_AGE_MS = 60 * 24 * 60 * 60 * 1000; // 60 días

function fixLegacyFileName(file) {
  return file.replace(/\.json$/i, "");
}

/**
 * Adaptador de estado de autenticación de Baileys respaldado por SQLite (sql.js / WASM)
 * con mutex secuencial y escritura atómica (archivo temporal + rename).
 * Funciona de forma idéntica en Node 20+ y Windows/Linux sin compilación nativa,
 * evitando corrupción de claves Signal ("Bad MAC") y migrando ./auth_info/ automáticamente.
 */
export async function useSqliteAuthState(dbPath = "./auth_info.db", legacyAuthDir = "./auth_info") {
  const SQL = await initSqlJs();
  let db;
  if (existsSync(dbPath)) {
    const fileBuf = await fsPromises.readFile(dbPath);
    db = new SQL.Database(fileBuf);
  } else {
    db = new SQL.Database();
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS auth_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  let writeChain = Promise.resolve();
  let closed = false;

  const persistToDisk = async () => {
    if (closed) return;
    const data = Buffer.from(db.export());
    const tmpPath = `${dbPath}.tmp`;
    await fsPromises.writeFile(tmpPath, data);
    await fsPromises.rename(tmpPath, dbPath);
  };

  const enqueueWrite = (fn) => {
    const next = writeChain.then(fn, fn);
    writeChain = next.catch(() => {});
    return next;
  };

  const readData = (key) => {
    const stmt = db.prepare("SELECT value FROM auth_state WHERE key = ?");
    stmt.bind([key]);
    let raw = null;
    if (stmt.step()) {
      raw = stmt.get()[0];
    }
    stmt.free();
    if (!raw) return null;
    try {
      return JSON.parse(raw, BufferJSON.reviver);
    } catch (err) {
      console.error(`[authSqlite] Error deserializando clave ${key}:`, err.message);
      return null;
    }
  };

  const applyEntries = (entries) => {
    const now = Date.now();
    db.run("BEGIN TRANSACTION;");
    try {
      const stmtSet = db.prepare(`
        INSERT INTO auth_state (key, value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `);
      const stmtDel = db.prepare("DELETE FROM auth_state WHERE key = ?");
      for (const [key, value] of entries) {
        if (value === null || value === undefined) {
          stmtDel.run([key]);
        } else {
          stmtSet.run([key, JSON.stringify(value, BufferJSON.replacer), now]);
        }
      }
      stmtSet.free();
      stmtDel.free();
      db.run("COMMIT;");
    } catch (err) {
      db.run("ROLLBACK;");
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
          await persistToDisk();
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
    await persistToDisk();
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
        return enqueueWrite(async () => {
          const entries = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              entries.push([`${category}-${id}`, value ?? null]);
            }
          }
          if (entries.length > 0) {
            applyEntries(entries);
            await persistToDisk();
          }
        });
      }
    }
  };

  const saveCreds = async () => {
    return enqueueWrite(async () => {
      applyEntries([["creds", state.creds]]);
      await persistToDisk();
    });
  };

  const pruneOldKeys = (maxAgeMs = DEFAULT_PRUNE_AGE_MS) => {
    const cutoff = Date.now() - maxAgeMs;
    db.run(
      "DELETE FROM auth_state WHERE updated_at < ? AND (key LIKE 'pre-key-%' OR key LIKE 'session-%')",
      [cutoff]
    );
    return db.getRowsModified();
  };

  const clearSessionKeys = async (prefix = "session-") => {
    return enqueueWrite(async () => {
      db.run("DELETE FROM auth_state WHERE key LIKE ?", [`${prefix}%`]);
      const modified = db.getRowsModified();
      await persistToDisk();
      return modified;
    });
  };

  const close = async () => {
    await writeChain;
    if (!closed) {
      await persistToDisk();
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
