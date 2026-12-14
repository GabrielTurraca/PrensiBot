import test from "node:test";
import assert from "node:assert/strict";
import fsPromises from "fs/promises";
import os from "os";
import path from "path";

import { useSqliteAuthState } from "../src/whatsapp/authSqlite.js";
import { calcularSha256Archivo, MediaDeduplicator } from "../src/media/deduplicator.js";
import { normalizarTelefonoClave, sanitizarNombreCarpeta } from "../src/agenda/contactos.js";

test("normalizarTelefonoClave normaliza variantes argentinas", () => {
  assert.equal(normalizarTelefonoClave("5493624408292@s.whatsapp.net"), "3624408292");
  assert.equal(normalizarTelefonoClave("+54 9 362 440-8292"), "3624408292");
  assert.equal(normalizarTelefonoClave("03624408292"), "3624408292");
  assert.equal(normalizarTelefonoClave("3624408292"), "3624408292");
});

test("sanitizarNombreCarpeta remueve acentos y caracteres especiales", () => {
  assert.equal(sanitizarNombreCarpeta("E.E.P. N° 123 - Sáenz Peña!"), "E_E_P_N_123_-_Saenz_Pena");
});

test("MediaDeduplicator detecta archivos idénticos por SHA-256", async () => {
  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "prensi-dedup-"));
  const fileA = path.join(tmpDir, "a.bin");
  const fileB = path.join(tmpDir, "b.bin");
  const idxPath = path.join(tmpDir, "hashes.json");

  await fsPromises.writeFile(fileA, "contenido-identico-prensa");
  await fsPromises.writeFile(fileB, "contenido-identico-prensa");

  const hashA = await calcularSha256Archivo(fileA);
  const hashB = await calcularSha256Archivo(fileB);
  assert.equal(hashA, hashB);

  const dedup = new MediaDeduplicator(idxPath);
  await dedup.load();
  assert.equal(dedup.has(hashA), false);

  await dedup.add(hashA, { name: "a.bin", folder: "20261214_test" });
  assert.equal(dedup.has(hashB), true);

  // Recarga desde disco
  const dedup2 = new MediaDeduplicator(idxPath);
  await dedup2.load();
  assert.equal(dedup2.has(hashB), true);

  await fsPromises.rm(tmpDir, { recursive: true, force: true });
});

test("useSqliteAuthState persiste creds, soporta BufferJSON y escrituras concurrentes", async () => {
  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "prensi-auth-"));
  const dbPath = path.join(tmpDir, "auth.db");

  const auth1 = await useSqliteAuthState(dbPath, path.join(tmpDir, "no_legacy"));
  assert.ok(auth1.state.creds.noiseKey);

  // Escrituras concurrentes de claves con Buffer (simula Signal ratchet)
  await Promise.all([
    auth1.state.keys.set({ session: { "5493624000001@s.whatsapp.net": { key: Buffer.from("abc123") } } }),
    auth1.state.keys.set({ "pre-key": { "1": { keyPair: Buffer.from("xyz789") } } })
  ]);
  await auth1.saveCreds();
  await auth1.close();

  // Reabrir y verificar persistencia + BufferJSON reviver
  const auth2 = await useSqliteAuthState(dbPath, path.join(tmpDir, "no_legacy"));
  const loaded = await auth2.state.keys.get("session", ["5493624000001@s.whatsapp.net"]);
  assert.ok(Buffer.isBuffer(loaded["5493624000001@s.whatsapp.net"].key));
  assert.equal(loaded["5493624000001@s.whatsapp.net"].key.toString(), "abc123");

  const cleared = await auth2.clearSessionKeys("session-");
  assert.equal(cleared, 1);
  await auth2.close();

  await fsPromises.rm(tmpDir, { recursive: true, force: true });
});
