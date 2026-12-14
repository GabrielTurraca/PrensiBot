import fsPromises from "fs/promises";
import { existsSync } from "fs";

const CACHE_FILE = "./cache_contactos.json";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas

let cacheContactos = { map: new Map(), expira: 0, total: 0 };

/**
 * Normaliza un número telefónico argentino a sus últimos 10 dígitos (sin 54 / 9 / 0 / 15)
 * para comparar teléfonos de WhatsApp contra planillas institucionales.
 */
export function normalizarTelefonoClave(raw = "") {
  const digits = String(raw).split("@")[0].replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("549") && digits.length >= 13) return digits.slice(3);
  if (digits.startsWith("54") && digits.length >= 12) return digits.slice(2);
  if (digits.startsWith("0") && digits.length >= 11) return digits.slice(1);
  return digits.length > 10 ? digits.slice(-10) : digits;
}

export function sanitizarNombreCarpeta(str = "") {
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

async function cargarCacheDisco() {
  if (!existsSync(CACHE_FILE)) return null;
  try {
    const raw = await fsPromises.readFile(CACHE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.items)) {
      const map = new Map(parsed.items);
      cacheContactos = { map, expira: Date.now() + CACHE_TTL_MS, total: map.size };
      return cacheContactos;
    }
  } catch (e) {
    console.warn("[contactos] Error leyendo cache_contactos.json:", e.message);
  }
  return null;
}

async function guardarCacheDisco(map) {
  try {
    await fsPromises.writeFile(
      CACHE_FILE,
      JSON.stringify({ updatedAt: Date.now(), items: Array.from(map.entries()) }),
      "utf8"
    );
  } catch (e) {
    console.warn("[contactos] Error guardando cache_contactos.json:", e.message);
  }
}

/**
 * Carga el directorio de contactos/escuelas desde la pestaña "Contactos" de SPREADSHEET_ID.
 * Si la pestaña no existe todavía, devuelve un mapa vacío sin interrumpir el flujo del bot.
 */
export async function cargarContactosEscuelas(sheetsClient, spreadsheetId, { forzar = false } = {}) {
  const ahora = Date.now();
  if (!forzar && cacheContactos.expira > ahora) {
    return cacheContactos.map;
  }

  if (!forzar && cacheContactos.map.size === 0) {
    await cargarCacheDisco();
    if (cacheContactos.map.size > 0) return cacheContactos.map;
  }

  if (!sheetsClient || !spreadsheetId) return cacheContactos.map;

  const tabName = process.env.CONTACTOS_SHEET_TAB || "Contactos";
  try {
    const res = await sheetsClient.spreadsheets.values.get({
      spreadsheetId,
      range: `${tabName}!A:E`
    });
    const rows = res.data.values || [];
    if (rows.length <= 1) {
      cacheContactos = { map: new Map(), expira: ahora + CACHE_TTL_MS, total: 0 };
      return cacheContactos.map;
    }

    const headers = rows[0].map((h) => String(h || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
    const idxTel = headers.findIndex((h) => h.includes("tel") || h.includes("cel") || h.includes("whats"));
    const idxInst = headers.findIndex((h) => h.includes("inst") || h.includes("escuela") || h.includes("nombre"));
    const idxLoc = headers.findIndex((h) => h.includes("loc") || h.includes("ciudad"));
    const idxReg = headers.findIndex((h) => h.includes("reg"));

    const colTel = idxTel >= 0 ? idxTel : 0;
    const colInst = idxInst >= 0 ? idxInst : 1;

    const nuevoMapa = new Map();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      const clave = normalizarTelefonoClave(r[colTel] || "");
      const institucion = String(r[colInst] || "").trim();
      if (!clave || !institucion) continue;

      nuevoMapa.set(clave, {
        institucion,
        localidad: idxLoc >= 0 ? String(r[idxLoc] || "").trim() : "",
        region: idxReg >= 0 ? String(r[idxReg] || "").trim() : "",
        nombreFolder: sanitizarNombreCarpeta(institucion)
      });
    }

    cacheContactos = { map: nuevoMapa, expira: ahora + CACHE_TTL_MS, total: nuevoMapa.size };
    await guardarCacheDisco(nuevoMapa);
    console.log(`🏫 [contactos] Directorio cargado (${nuevoMapa.size} escuelas/contactos).`);
  } catch (err) {
    // Es normal si la pestaña "Contactos" aún no fue creada en la planilla
    cacheContactos.expira = ahora + 30 * 60 * 1000;
    console.log(`ℹ️ [contactos] Pestaña "${tabName}" no disponible aún (${err.message}).`);
  }

  return cacheContactos.map;
}

export async function buscarContactoPorTelefono(numero, sheetsClient, spreadsheetId) {
  const clave = normalizarTelefonoClave(numero);
  if (!clave) return null;
  const mapa = await cargarContactosEscuelas(sheetsClient, spreadsheetId);
  return mapa.get(clave) || null;
}

export function getContactosCacheInfo() {
  return {
    total: cacheContactos.total,
    expiraEnMin: cacheContactos.expira > Date.now() ? Math.round((cacheContactos.expira - Date.now()) / 60000) : 0
  };
}
