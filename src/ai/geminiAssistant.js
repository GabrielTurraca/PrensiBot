import fsPromises from "fs/promises";

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";
const GEMINI_TIMEOUT_MS = 25000;

function getApiKey() {
  return (process.env.GEMINI_API_KEY || "").trim();
}

export function isGeminiEnabled() {
  return getApiKey().length > 0;
}

async function callGemini(parts) {
  const apiKey = getApiKey();
  if (!apiKey) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { temperature: 0.3, maxOutputTokens: 700 }
      })
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160)}`);
    }
    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("").trim();
    return text || null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Transcribe una nota de voz/audio usando Gemini Flash (solo si GEMINI_API_KEY está configurada).
 */
export async function transcribirAudioGemini(filePath, mimeType = "audio/ogg") {
  if (!isGeminiEnabled()) return null;
  try {
    const stat = await fsPromises.stat(filePath);
    if (stat.size > 15 * 1024 * 1024) return null; // Evitar audios > 15 MB
    const b64 = (await fsPromises.readFile(filePath)).toString("base64");
    const cleanMime = String(mimeType).split(";")[0].trim() || "audio/ogg";
    return await callGemini([
      { text: "Transcribe fielmente al español rioplatense/argentino el siguiente audio enviado por una escuela o docente al área de Prensa educativa. Devuelve únicamente la transcripción." },
      { inline_data: { mime_type: cleanMime, data: b64 } }
    ]);
  } catch (err) {
    console.warn("[gemini] Error transcribiendo audio:", err.message);
    return null;
  }
}

/**
 * Genera un borrador de copete/posteo para redes institucionales a partir del texto y transcripciones.
 */
export async function generarBorradorPrensaGemini({ textos = [], transcripciones = [], escuela = null }) {
  if (!isGeminiEnabled()) return null;
  const contexto = [
    escuela ? `Institución: ${escuela.institucion}${escuela.localidad ? ` (${escuela.localidad})` : ""}` : "",
    ...textos.map((t) => `Mensaje: ${t.texto}`),
    ...transcripciones.map((tr) => `Audio transcripto: ${tr}`)
  ].filter(Boolean).join("\n");

  if (!contexto) return null;

  try {
    return await callGemini([
      {
        text: `Eres redactor institucional de Prensa de la Dirección Regional Educativa (DRE Regiones X-A y X-B, Chaco). Con base en esta información enviada por una escuela, redacta un borrador breve para redes sociales (máx. 3-4 líneas + 3 hashtags institucionales). No inventes datos que no estén en el texto.\n\n${contexto}`
      }
    ]);
  } catch (err) {
    console.warn("[gemini] Error generando borrador:", err.message);
    return null;
  }
}
