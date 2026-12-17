import makeWASocket, { 
    downloadMediaMessage, 
    DisconnectReason,
    fetchLatestBaileysVersion,
    Browsers
} from "@whiskeysockets/baileys";
import crypto from "crypto";
import { google } from "googleapis";
import fsPromises from "fs/promises";
import { existsSync, createReadStream, createWriteStream } from "fs";
import cron from "node-cron";
import QRCode from "qrcode-terminal";
import { Readable } from "stream";
import http from "http";
import { iniciarRefrescoPeriodico, buscarCertificados, responderCertificadosWhatsApp } from "./certificados-optimizado.js";
import { servirArchivoEstatico } from "./static-assets.js";
import { obtenerSupervisores, filtrarSupervisores, precalentarSupervisores, responderSupervisoresWhatsApp } from "./supervisores-optimizado.js";
import { useSqliteAuthState } from "./src/whatsapp/authSqlite.js";
import { calcularSha256Archivo, MediaDeduplicator } from "./src/media/deduplicator.js";
import { buscarContactoPorTelefono, cargarContactosEscuelas, getContactosCacheInfo } from "./src/agenda/contactos.js";
import { isGeminiEnabled, transcribirAudioGemini, generarBorradorPrensaGemini } from "./src/ai/geminiAssistant.js";

// Cargar variables de entorno desde .env si están presentes
if (!process.env.PARENT_FOLDER_ID) {
    try {
        const { default: dotenv } = await import("dotenv");
        dotenv.config();
    } catch (e) {
        // dotenv no está instalado y no se inició con --env-file, se usarán fallbacks
    }
}

const SECRET_PATH = "./client_secret.json";
const TOKEN_PATH = "./token.json";
const DOMAIN_NAME = process.env.DOMAIN_NAME || "prensi.macrointell.com.ar";
const INTERNAL_API_TOKEN = process.env.INTERNAL_API_TOKEN || "";
const PRENSA_WEBHOOK_TOKEN = (process.env.PRENSA_WEBHOOK_TOKEN || "").trim();
const PARENT_FOLDER_ID = process.env.PARENT_FOLDER_ID || "1Q9Oi0PNtdMugEfYyB7Bn3m5poD0orB9e";
const CERTIFICADOS_FOLDER_ID = process.env.CERTIFICADOS_FOLDER_ID || "1MGMFlTgHZS9ES3M3xS-o5G3XO_PxwyXG";
const SPREADSHEET_ID = process.env.SPREADSHEET_ID || "1oClGXPhsNW3y2y7UxLs80V5abTd-WgaAoGEwqNT9S5k";
const REPORTE_GROUP_JID = process.env.REPORTE_GROUP_JID || "120363250224178634@g.us"; // Grupo oficial de Prensa

const ADMIN_NUMBER_JID = process.env.ADMIN_NUMBER_JID || "5493624408292@s.whatsapp.net"; // Número personal del administrador
const PORT = process.env.PORT || 3000;
const MAX_FILE_SIZE_MB = parseInt(process.env.MAX_FILE_SIZE_MB || "300", 10);
const DOWNLOAD_TIMEOUT_MS = parseInt(process.env.DOWNLOAD_TIMEOUT_MS || "300000", 10);
const MAX_SESSION_MB = parseInt(process.env.MAX_SESSION_MB || "500", 10);
const MAX_RECONNECTS_PER_10MIN = parseInt(process.env.MAX_RECONNECTS_PER_10MIN || "5", 10);
const CONNECTION_GAP_ALERT_SECONDS = parseInt(process.env.CONNECTION_GAP_ALERT_SECONDS || "20", 10);
const CONNECTION_LOG_PATH = "./connection_events.log";
const STRUCTURED_LOG_PATH = "./structured.log";

const LOG_LEVEL = (process.env.LOG_LEVEL || "info").toLowerCase();
const LOG_LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const CURRENT_LOG_LEVEL_NUM = LOG_LEVELS[LOG_LEVEL] !== undefined ? LOG_LEVELS[LOG_LEVEL] : LOG_LEVELS.info;

async function registrarLogEstructurado(level, evento, numero = null, sessionId = null, detalle = "") {
    const timestamp = new Date().toISOString();
    const entry = {
        timestamp,
        level,
        evento,
        numero: numero ? numero.split('@')[0] : null,
        sessionId: sessionId || null,
        detalle: typeof detalle === "object" ? JSON.stringify(detalle) : String(detalle)
    };
    try {
        await fsPromises.appendFile(STRUCTURED_LOG_PATH, JSON.stringify(entry) + "\n", "utf8");
    } catch (e) {
        // Silencioso para no interferir con la ejecución
    }
}

function logMessage(level, msg, metadata = {}) {
    const levelNum = LOG_LEVELS[level] !== undefined ? LOG_LEVELS[level] : LOG_LEVELS.info;
    if (levelNum <= CURRENT_LOG_LEVEL_NUM) {
        if (level === "error") console.error(msg);
        else if (level === "warn") console.warn(msg);
        else console.log(msg);
    }
    registrarLogEstructurado(level, metadata.evento || "general", metadata.numero, metadata.sessionId, msg);
}

function generarSessionId(numero) {
    const numClean = numero ? numero.split('@')[0] : "user";
    const prefix = numClean.slice(0, 6);
    const suffix = Math.random().toString(36).substring(2, 6);
    return `${prefix}_${suffix}`;
}

async function registrarEventoConexion(texto) {
    const timestamp = new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
    const linea = `[${timestamp}] ${texto}\n`;
    console.log(`[CONEXION] ${texto}`);
    try {
        await fsPromises.appendFile(CONNECTION_LOG_PATH, linea, "utf8");
    } catch (e) {
        console.error("❌ Error escribiendo en connection_events.log:", e);
    }
}

const WELCOME_MESSAGE = `¡Hola! Te damos la bienvenida a la línea de Prensa y Comunicación de la DRE X-A y X-B. 📸

Te recordamos que este número solo recibe y almacena material fotográfico o audiovisual para las redes sociales institucionales. No procesamos consultas administrativas, reclamos ni trámites generales.

Si vas a enviarnos las fotos de tu escuela, ¡aguardamos el envío! Cuando termines podés escribir *#listo* para subirlo de inmediato (o esperar 3 minutos). Escribí *#ayuda* para ver los atajos disponibles. ¡Muchas gracias!`;

const mediaDeduplicator = new MediaDeduplicator();
let authControl = null;
let whatsappConnected = false;
let lastConnectedAt = 0;

function generarMenuAyuda(esGrupo = false) {
    const lineas = [
        "🤖 *Atajos disponibles — Prensi Bot 2026*\n",
        "• *#agenda* / *#efemerides* — Muestra efemérides y aniversarios institucionales de los próximos 15 días.",
        "• *#supervisores* _[región/nivel]_ — Busca supervisores (ej: `#supervisores xa pri`, `#supervisora inicial`).",
        "• *#certificado <DNI>* / *#constancia <DNI>* — Busca certificados y constancias emitidas por DNI."
    ];
    if (!esGrupo) {
        lineas.push("• *#listo* / *#enviar* — Sube de inmediato a Drive los archivos ya enviados sin esperar los 3 minutos.");
        lineas.push("• *#recap* — Marca el envío actual como material para carpeta Recap.");
    } else {
        lineas.push("• *#estado* — Muestra el estado del servidor, RAM y cachés activas.");
    }
    lineas.push("• *#ayuda* / *#menu* — Muestra esta lista de comandos.");
    return lineas.join("\n");
}

function generarReporteEstado() {
    const mem = process.memoryUsage();
    const uptimeMin = Math.floor(process.uptime() / 60);
    const contactosInfo = getContactosCacheInfo();
    return [
        "📊 *Estado en vivo — Prensi Bot 2026*\n",
        `• *WhatsApp:* ${whatsappConnected ? "🟢 Conectado" : "🔴 Desconectado"}`,
        `• *Uptime:* ${uptimeMin} min`,
        `• *RAM (RSS / Heap):* ${(mem.rss / 1048576).toFixed(1)} MB / ${(mem.heapUsed / 1048576).toFixed(1)} MB`,
        `• *Sesiones activas:* ${sesiones.size}`,
        `• *Envíos pendientes de reporte:* ${enviosNuevos}`,
        `• *Directorio Escuelas:* ${contactosInfo.total} registros`,
        `• *IA Gemini:* ${isGeminiEnabled() ? "✅ Activa" : "⚪ Inactiva (sin GEMINI_API_KEY)"}`
    ].join("\n");
}

const bienvenidaEnviada = new Map(); // JID -> timestamp de último envío de bienvenida
const processedMessageIds = new Map(); // msgId -> timestamp (TTL 1 hora)
const sentMessagesCache = new Map(); // msgId -> { message, timestamp } (TTL 30 min para retries de Baileys)
const SENT_MSG_CACHE_TTL_MS = 30 * 60 * 1000;
const SENT_MSG_CACHE_MAX = 300;

function limpiarSentMessagesCache(ahora = Date.now()) {
    for (const [id, entry] of sentMessagesCache.entries()) {
        if (ahora - entry.timestamp > SENT_MSG_CACHE_TTL_MS) {
            sentMessagesCache.delete(id);
        }
    }
    while (sentMessagesCache.size > SENT_MSG_CACHE_MAX) {
        const oldestKey = sentMessagesCache.keys().next().value;
        if (!oldestKey) break;
        sentMessagesCache.delete(oldestKey);
    }
}

function registrarMensajeEnviado(sentMsg) {
    const id = sentMsg?.key?.id;
    const message = sentMsg?.message;
    if (!id || !message) return;
    const ahora = Date.now();
    sentMessagesCache.set(id, { message, timestamp: ahora });
    if (sentMessagesCache.size > SENT_MSG_CACHE_MAX) {
        limpiarSentMessagesCache(ahora);
    }
}

function esMensajeDuplicado(msgId) {
    if (!msgId) return false;
    const ahora = Date.now();
    
    // Mantenimiento de memoria: limpiar IDs con más de 1 hora (3600000 ms)
    if (processedMessageIds.size > 500) {
        for (const [id, time] of processedMessageIds.entries()) {
            if (ahora - time > 3600000) {
                processedMessageIds.delete(id);
            }
        }
    }

    if (processedMessageIds.has(msgId)) {
        return true;
    }

    processedMessageIds.set(msgId, ahora);
    return false;
}

let drive;
let sheets;
let enviosNuevos = 0;
const COUNTER_PATH = "./counter.json";

async function cargarContador() {
    if (existsSync(COUNTER_PATH)) {
        try {
            const raw = await fsPromises.readFile(COUNTER_PATH, "utf8");
            const data = JSON.parse(raw);
            enviosNuevos = data.count || 0;
            console.log(`💾 Contador de envíos cargado: ${enviosNuevos}`);
        } catch (e) {
            console.error("❌ Error al cargar counter.json:", e);
        }
    }
}

async function guardarContador() {
    try {
        await fsPromises.writeFile(COUNTER_PATH, JSON.stringify({ count: enviosNuevos }), "utf8");
    } catch (e) {
        console.error("❌ Error al guardar counter.json:", e);
    }
}

// Cargar el contador al iniciar
await cargarContador();

let sockGlobal = null;
const sesiones = new Map();
const TEMP_DIR = "./temp";
const SESIONES_ACTIVAS_PATH = `${TEMP_DIR}/sesiones_activas.json`;

async function guardarSesionesActivas() {
    try {
        if (!existsSync(TEMP_DIR)) {
            await fsPromises.mkdir(TEMP_DIR, { recursive: true });
        }
        const lista = [];
        for (const [numero, sesion] of sesiones.entries()) {
            if ((sesion.archivosLocales && sesion.archivosLocales.length > 0) || (sesion.textosEnviados && sesion.textosEnviados.length > 0)) {
                lista.push({
                    numero,
                    sessionId: sesion.sessionId,
                    archivosLocales: sesion.archivosLocales || [],
                    textosEnviados: sesion.textosEnviados || [],
                    esRecap: Boolean(sesion.esRecap),
                    bytesDescargados: sesion.bytesDescargados || 0,
                    updatedAt: Date.now()
                });
            }
        }
        await fsPromises.writeFile(SESIONES_ACTIVAS_PATH, JSON.stringify(lista, null, 2), "utf8");
    } catch (e) {
        console.error("❌ Error al guardar sesiones_activas.json:", e.message);
    }
}

async function rehidratarSesionesActivas() {
    if (!existsSync(SESIONES_ACTIVAS_PATH)) return 0;
    try {
        const raw = await fsPromises.readFile(SESIONES_ACTIVAS_PATH, "utf8");
        const lista = JSON.parse(raw);
        if (!Array.isArray(lista) || lista.length === 0) return 0;

        let recuperadas = 0;
        for (const item of lista) {
            if (!item || !item.numero || sesiones.has(item.numero)) continue;
            const archivosValidos = (item.archivosLocales || []).filter(a => a && a.path && existsSync(a.path));
            if (archivosValidos.length === 0) continue;

            sesiones.set(item.numero, {
                sessionId: item.sessionId || generarSessionId(item.numero),
                archivosLocales: archivosValidos,
                textosEnviados: Array.isArray(item.textosEnviados) ? item.textosEnviados : [],
                timeoutId: null,
                esRecap: Boolean(item.esRecap),
                activeDownloads: 0,
                downloadQueue: [],
                isProcessingQueue: false,
                bytesDescargados: item.bytesDescargados || 0,
                rehidratada: true
            });
            recuperadas++;
            logMessage("info", `♻️ [SESION ${item.sessionId}] Sesión recuperada de disco para ${item.numero.split('@')[0]} (${archivosValidos.length} archivo(s) pendientes)`, { evento: "sesion_rehidratada", numero: item.numero, sessionId: item.sessionId });
        }
        await guardarSesionesActivas();
        return recuperadas;
    } catch (e) {
        console.error("❌ Error al rehidratar sesiones_activas.json:", e.message);
        return 0;
    }
}

async function limpiarArchivosHuerfanos(maxEdadMs = 24 * 60 * 60 * 1000) {
    if (!existsSync(TEMP_DIR)) return;
    try {
        const archivosEnSesion = new Set(["sesiones_activas.json"]);
        for (const sesion of sesiones.values()) {
            for (const a of (sesion.archivosLocales || [])) {
                if (a.name) archivosEnSesion.add(a.name);
            }
        }

        const archivos = await fsPromises.readdir(TEMP_DIR);
        const ahora = Date.now();
        let borrados = 0;

        for (const archivo of archivos) {
            if (archivosEnSesion.has(archivo)) continue;
            const pathArchivo = `${TEMP_DIR}/${archivo}`;
            try {
                const stat = await fsPromises.stat(pathArchivo);
                if (stat.isFile() && (ahora - stat.mtimeMs > maxEdadMs)) {
                    await fsPromises.unlink(pathArchivo);
                    borrados++;
                }
            } catch (e) {
                console.error(`❌ Error al procesar archivo temporal ${archivo}:`, e);
            }
        }
        const horasLimite = (maxEdadMs / (60 * 60 * 1000)).toFixed(0);
        if (borrados > 0) {
            console.log(`🧹 Limpieza de archivos temporales: Se eliminaron ${borrados} archivo(s) huérfano(s) de ./temp/ (> ${horasLimite}h)`);
        } else {
            console.log(`🧹 Limpieza de archivos temporales: No se encontraron archivos huérfanos en ./temp/ (> ${horasLimite}h)`);
        }
    } catch (e) {
        console.error("❌ Error al ejecutar limpieza de archivos huérfanos:", e);
    }
}

async function initGoogleDrive() {
    if (!existsSync(SECRET_PATH) || !existsSync(TOKEN_PATH)) {
        console.error("❌ Faltan client_secret.json o token.json.");
        return false;
    }
    try {
        const credentialsRaw = await fsPromises.readFile(SECRET_PATH, "utf8");
        const credentials = JSON.parse(credentialsRaw);
        const { client_secret, client_id, redirect_uris } = credentials.installed;
        const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, redirect_uris[0]);
        const tokenRaw = await fsPromises.readFile(TOKEN_PATH, "utf8");
        const token = JSON.parse(tokenRaw);
        oAuth2Client.setCredentials(token);
        drive = google.drive({ version: "v3", auth: oAuth2Client });
        sheets = google.sheets({ version: "v4", auth: oAuth2Client });
        console.log("✅ Google Drive y Google Sheets (OAuth2) conectados");
        iniciarRefrescoPeriodico(drive, CERTIFICADOS_FOLDER_ID);
        precalentarSupervisores(sheets);
        return true;
    } catch (e) {
        console.error("❌ Error conectando a Drive/Sheets:", e.message);
        return false;
    }
}

async function buscarCarpeta(nombreCarpeta) {
    const nombreSafe = String(nombreCarpeta || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const parentSafe = String(PARENT_FOLDER_ID || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const response = await drive.files.list({
        q: `mimeType='application/vnd.google-apps.folder' and name='${nombreSafe}' and '${parentSafe}' in parents and trashed=false`,
        fields: "files(id, webViewLink)",
        spaces: "drive"
    });
    if (response.data.files && response.data.files.length > 0) {
        return { id: response.data.files[0].id, link: response.data.files[0].webViewLink };
    }
    return null;
}

async function crearCarpeta(nombreCarpeta) {
    const response = await drive.files.create({
        requestBody: { name: nombreCarpeta, mimeType: "application/vnd.google-apps.folder", parents: [PARENT_FOLDER_ID] },
        fields: "id, webViewLink",
    });
    return { id: response.data.id, link: `https://drive.google.com/drive/folders/${response.data.id}` };
}

function limpiarMapaBienvenida(maxEdadMs = 24 * 60 * 60 * 1000) {
    const ahora = Date.now();
    for (const [jid, time] of bienvenidaEnviada.entries()) {
        if (ahora - time > maxEdadMs) {
            bienvenidaEnviada.delete(jid);
        }
    }
    for (const [id, time] of processedMessageIds.entries()) {
        if (ahora - time > 3600000) {
            processedMessageIds.delete(id);
        }
    }
    if (typeof apiRateLimitMap !== "undefined") {
        for (const [ip, entry] of apiRateLimitMap.entries()) {
            if (ahora >= entry.resetAt) {
                apiRateLimitMap.delete(ip);
            }
        }
    }
    limpiarSentMessagesCache(ahora);
}

async function rotarLogsGrandes(maxBytes = 10 * 1024 * 1024) {
    for (const logPath of [STRUCTURED_LOG_PATH, CONNECTION_LOG_PATH]) {
        if (!existsSync(logPath)) continue;
        try {
            const stat = await fsPromises.stat(logPath);
            if (stat.size > maxBytes) {
                const backupPath = `${logPath}.1`;
                if (existsSync(backupPath)) {
                    await fsPromises.unlink(backupPath);
                }
                await fsPromises.rename(logPath, backupPath);
                console.log(`🔄 [LOG ROTATE] Archivo ${logPath} rotado a ${backupPath} (${(stat.size / (1024 * 1024)).toFixed(1)} MB)`);
            }
        } catch (err) {
            console.error(`⚠️ Error rotando log ${logPath}:`, err.message);
        }
    }
}

/**
 * Subida eficiente mediante Stream directo (sin duplicar buffers en memoria)
 */
async function subirArchivoStream(fileStreamOrBuffer, nombreArchivo, mimeType, folderId) {
    let bodyStream;
    if (typeof fileStreamOrBuffer?.pipe === "function") {
        bodyStream = fileStreamOrBuffer;
    } else {
        bodyStream = new Readable();
        bodyStream.push(fileStreamOrBuffer);
        bodyStream.push(null);
    }

    const response = await drive.files.create({
        requestBody: { name: nombreArchivo, parents: [folderId] },
        media: { mimeType, body: bodyStream },
        fields: "id",
    });
    return response.data.id;
}

/**
 * Reintentos con backoff exponencial para subida a Drive (hasta maxReintentos)
 */
async function subirArchivoConReintentos(filePath, nombreArchivo, mimeType, folderId, maxReintentos = 3) {
    let intento = 0;
    while (intento < maxReintentos) {
        intento++;
        try {
            const fileStream = createReadStream(filePath);
            const id = await subirArchivoStream(fileStream, nombreArchivo, mimeType, folderId);
            return id;
        } catch (err) {
            console.error(`⚠️ [DRIVE] Intento ${intento}/${maxReintentos} falló al subir ${nombreArchivo}: ${err.message}`);
            if (intento < maxReintentos) {
                const backoffMs = Math.pow(2, intento) * 1000; // 2s, 4s, 8s
                console.log(`⏳ [DRIVE] Reintentando subida de ${nombreArchivo} en ${backoffMs / 1000}s...`);
                await new Promise(res => setTimeout(res, backoffMs));
            } else {
                throw new Error(`Fallaron los ${maxReintentos} intentos de subida para ${nombreArchivo}: ${err.message}`);
            }
        }
    }
}

// --- MÓDULO DE GOOGLE SHEETS: EFEMÉRIDES E INSTITUCIONES ---

let cacheAgenda = {
    efemerides: [],
    instituciones: [],
    lastFetch: 0
};
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // Caché local de 6 horas
const CACHE_AGENDA_FILE = "./cache_agenda.json";

async function cargarCacheDiscoAgenda() {
    if (existsSync(CACHE_AGENDA_FILE)) {
        try {
            const raw = await fsPromises.readFile(CACHE_AGENDA_FILE, "utf8");
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.efemerides) && Array.isArray(parsed.instituciones)) {
                cacheAgenda = {
                    efemerides: parsed.efemerides,
                    instituciones: parsed.instituciones,
                    lastFetch: parsed.lastFetch || Date.now()
                };
                console.log(`💾 [DISCO AGENDA] Caché cargada desde disco (${parsed.efemerides.length} efemérides y ${parsed.instituciones.length} instituciones).`);
            }
        } catch (e) {
            console.error("❌ Error al cargar cache_agenda.json desde disco:", e.message);
        }
    }
}

async function guardarCacheDiscoAgenda() {
    try {
        await fsPromises.writeFile(CACHE_AGENDA_FILE, JSON.stringify(cacheAgenda), "utf8");
    } catch (e) {
        console.error("❌ Error al guardar cache_agenda.json en disco:", e.message);
    }
}

// Cargar caché de disco al iniciar
await cargarCacheDiscoAgenda();

function parseFechaDiaMes(fechaRaw) {
    if (!fechaRaw) return null;
    const str = String(fechaRaw).trim();
    const parts = str.split(/[\/\-.]/);
    if (parts.length >= 2) {
        const dia = parseInt(parts[0], 10);
        const mes = parseInt(parts[1], 10);
        if (!isNaN(dia) && !isNaN(mes) && dia >= 1 && dia <= 31 && mes >= 1 && mes <= 12) {
            return { dia, mes };
        }
    }
    return null;
}

function parseDiasAnticipacion(val) {
    if (!val) return [7, 3, 0];
    const str = String(val);
    const parsed = str.split(",").map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n));
    return parsed.length > 0 ? parsed : [7, 3, 0];
}

function getFechaArgentina() {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("es-AR", {
        timeZone: "America/Argentina/Buenos_Aires",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    const parts = formatter.formatToParts(now);
    const day = parseInt(parts.find(p => p.type === "day").value, 10);
    const month = parseInt(parts.find(p => p.type === "month").value, 10);
    const year = parseInt(parts.find(p => p.type === "year").value, 10);
    return { day, month, year, dateObj: new Date(year, month - 1, day) };
}

function obtenerDiasHastaFecha(diaEvento, mesEvento) {
    const hoy = getFechaArgentina();
    let targetYear = hoy.year;
    let fechaTarget = new Date(targetYear, mesEvento - 1, diaEvento);
    
    let diffTime = fechaTarget.getTime() - hoy.dateObj.getTime();
    let diffDays = Math.round(diffTime / (1000 * 3600 * 24));
    
    if (diffDays < 0) {
        fechaTarget = new Date(targetYear + 1, mesEvento - 1, diaEvento);
        diffDays = Math.round((fechaTarget.getTime() - hoy.dateObj.getTime()) / (1000 * 3600 * 24));
    }
    
    return diffDays;
}

function parseCSVRow(line) {
    const result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '"') {
            inQuotes = !inQuotes;
        } else if (char === ',' && !inQuotes) {
            result.push(current.trim());
            current = '';
        } else {
            current += char;
        }
    }
    result.push(current.trim());
    return result;
}

async function cargarDatosSheets(forceRefresh = false) {
    const ahora = Date.now();
    if (cacheAgenda.efemerides.length === 0 && cacheAgenda.instituciones.length === 0) {
        await cargarCacheDiscoAgenda();
    }
    if (!forceRefresh && cacheAgenda.lastFetch > 0 && (ahora - cacheAgenda.lastFetch < CACHE_TTL_MS)) {
        return cacheAgenda;
    }

    if (!SPREADSHEET_ID) {
        console.warn("⚠️ [SHEETS] SPREADSHEET_ID no configurado.");
        return cacheAgenda;
    }

    try {
        console.log("📊 [SHEETS] Consultando Google Sheets (Agenda)...");
        
        const urlEf = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent("Efemérides")}`;
        const resEf = await fetch(urlEf);
        const textEf = await resEf.text();

        const urlInst = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent("Instituciones")}`;
        const resInst = await fetch(urlInst);
        const textInst = await resInst.text();

        const efemerides = [];
        const linesEf = textEf.split(/\r?\n/).slice(1);
        for (const line of linesEf) {
            if (!line.trim()) continue;
            const cols = parseCSVRow(line);
            const [fechaRaw, titulo, ambito, sugerencia, diasRaw, estado] = cols;
            if (!fechaRaw || !titulo || String(estado || "").trim().toLowerCase() !== "activo") continue;

            const dateParsed = parseFechaDiaMes(fechaRaw);
            if (!dateParsed) continue;

            efemerides.push({
                tipo: "efemeride",
                dia: dateParsed.dia,
                mes: dateParsed.mes,
                titulo: String(titulo).trim(),
                ambito: ambito ? String(ambito).trim() : "General",
                sugerencia: sugerencia ? String(sugerencia).trim() : "",
                diasAnticipacion: parseDiasAnticipacion(diasRaw)
            });
        }

        const instituciones = [];
        const linesInst = textInst.split(/\r?\n/).slice(1);
        for (const line of linesInst) {
            if (!line.trim()) continue;
            const cols = parseCSVRow(line);
            const [nombreInst, localidad, regional, fechaRaw, anioFundRaw, diasRaw, estado] = cols;
            if (!nombreInst || !fechaRaw || String(estado || "").trim().toLowerCase() !== "activo") continue;

            const dateParsed = parseFechaDiaMes(fechaRaw);
            if (!dateParsed) continue;

            const anioFundacion = anioFundRaw ? parseInt(String(anioFundRaw).trim(), 10) : null;

            instituciones.push({
                tipo: "institucion",
                dia: dateParsed.dia,
                mes: dateParsed.mes,
                nombre: String(nombreInst).trim(),
                localidad: localidad ? String(localidad).trim() : "",
                regional: regional ? String(regional).trim() : "",
                anioFundacion: !isNaN(anioFundacion) ? anioFundacion : null,
                diasAnticipacion: parseDiasAnticipacion(diasRaw)
            });
        }

        if (efemerides.length > 0 || instituciones.length > 0) {
            cacheAgenda = {
                efemerides,
                instituciones,
                lastFetch: ahora
            };
            await guardarCacheDiscoAgenda();
            console.log(`✅ [SHEETS] Caché de agenda actualizada y guardada en disco: ${efemerides.length} efemérides y ${instituciones.length} instituciones activas.`);
        }
        return cacheAgenda;
    } catch (e) {
        console.error("❌ [SHEETS] Error leyendo Google Sheets (Agenda):", e.message);
        if (cacheAgenda.efemerides.length === 0 && cacheAgenda.instituciones.length === 0) {
            await cargarCacheDiscoAgenda();
        }
        return cacheAgenda;
    }
}


async function verificarYNotificarEventosMatutinos() {
    console.log("⏰ [CRON MATUTINO] Ejecutando verificación de efemérides e instituciones...");
    const datos = await cargarDatosSheets(true);
    const hoy = getFechaArgentina();
    
    const alertas = [];

    for (const ef of datos.efemerides) {
        const diasFaltantes = obtenerDiasHastaFecha(ef.dia, ef.mes);
        if (ef.diasAnticipacion.includes(diasFaltantes)) {
            alertas.push({ ...ef, diasFaltantes });
        }
    }

    for (const inst of datos.instituciones) {
        const diasFaltantes = obtenerDiasHastaFecha(inst.dia, inst.mes);
        if (inst.diasAnticipacion.includes(diasFaltantes)) {
            let aniosCumplidos = null;
            if (inst.anioFundacion) {
                aniosCumplidos = hoy.year - inst.anioFundacion;
            }
            alertas.push({ ...inst, diasFaltantes, aniosCumplidos });
        }
    }

    if (alertas.length === 0) {
        console.log("⏰ [CRON MATUTINO] No hay eventos ni aniversarios programados para alertar hoy.");
        return;
    }

    let msg = `🤖 *ALERTAS PRENSI BOT - EFEMÉRIDES Y ANIVERSARIOS*\n\n`;

    alertas.forEach((item, index) => {
        const etiquetaDias = item.diasFaltantes === 0 
            ? "🚨 *¡HOY!*" 
            : `⏳ *Faltan ${item.diasFaltantes} día(s)*`;

        if (item.tipo === "efemeride") {
            msg += `📌 *${item.titulo}* (${etiquetaDias})\n`;
            msg += `  • *Ámbito*: ${item.ambito}\n`;
            msg += `  • *Fecha*: ${String(item.dia).padStart(2, '0')}/${String(item.mes).padStart(2, '0')}\n`;
            if (item.sugerencia) msg += `  • *Sugerencia*: ${item.sugerencia}\n`;
        } else {
            msg += `🏫 *${item.nombre}* (${etiquetaDias})\n`;
            if (item.localidad || item.regional) msg += `  • *Ubicación*: ${item.localidad} (${item.regional})\n`;
            msg += `  • *Fecha Aniversario*: ${String(item.dia).padStart(2, '0')}/${String(item.mes).padStart(2, '0')}\n`;
            if (item.aniosCumplidos) msg += `  • *Cumple*: ${item.aniosCumplidos}° Aniversario (Fundada en ${item.anioFundacion})\n`;
            msg += `  • *Acción*: Preparar gráfica institucional y salutación oficial.\n`;
        }
        if (index < alertas.length - 1) msg += `\n───────────────────\n\n`;
    });

    if (sockGlobal) {
        try {
            await sockGlobal.sendMessage(REPORTE_GROUP_JID, { text: msg });
            console.log(`✅ [CRON MATUTINO] Notificación consolidada enviada a ${REPORTE_GROUP_JID} (${alertas.length} evento(s)).`);
        } catch (err) {
            console.error("❌ [CRON MATUTINO] Error enviando reporte consolidado de agenda:", err);
        }
    }
}

async function obtenerResumenProximosDias(diasLimit = 15) {
    const datos = await cargarDatosSheets(false);
    const hoy = getFechaArgentina();
    
    const proximos = [];

    for (const ef of datos.efemerides) {
        const diasFaltantes = obtenerDiasHastaFecha(ef.dia, ef.mes);
        if (diasFaltantes >= 0 && diasFaltantes <= diasLimit) {
            proximos.push({ ...ef, diasFaltantes });
        }
    }

    for (const inst of datos.instituciones) {
        const diasFaltantes = obtenerDiasHastaFecha(inst.dia, inst.mes);
        if (diasFaltantes >= 0 && diasFaltantes <= diasLimit) {
            let aniosCumplidos = null;
            if (inst.anioFundacion) {
                aniosCumplidos = hoy.year - inst.anioFundacion;
            }
            proximos.push({ ...inst, diasFaltantes, aniosCumplidos });
        }
    }

    proximos.sort((a, b) => a.diasFaltantes - b.diasFaltantes);

    if (proximos.length === 0) {
        return `📅 *Agenda Institucional (Próximos ${diasLimit} Días)*\n\nNo hay efemérides ni aniversarios registrados en la planilla para los próximos ${diasLimit} días.`;
    }

    let msg = `📅 *AGENDA INSTITUCIONAL - PRÓXIMOS ${diasLimit} DÍAS*\n\n`;

    proximos.forEach((item) => {
        const fechaStr = `${String(item.dia).padStart(2, '0')}/${String(item.mes).padStart(2, '0')}`;
        const cuandoStr = item.diasFaltantes === 0 ? "HOY" : `en ${item.diasFaltantes} día(s)`;

        if (item.tipo === "efemeride") {
            msg += `📖 *${fechaStr}* - *${item.titulo}* (${cuandoStr})\n`;
            msg += `   └ Ámbito: ${item.ambito}\n`;
        } else {
            msg += `🏫 *${fechaStr}* - *${item.nombre}* (${cuandoStr})\n`;
            msg += `   └ ${item.localidad || 'DRE'} ${item.aniosCumplidos ? `(${item.aniosCumplidos}° Aniversario)` : ''}\n`;
        }
    });

    return msg;
}

async function obtenerAgendaJSON(options = {}) {
    const { diasLimit = 365, tipo = "todos", q = "" } = options;
    const datos = await cargarDatosSheets(false);
    const hoy = getFechaArgentina();

    let items = [];

    if (tipo === "todos" || tipo === "efemeride") {
        for (const ef of datos.efemerides) {
            const diasFaltantes = obtenerDiasHastaFecha(ef.dia, ef.mes);
            items.push({
                ...ef,
                diasFaltantes,
                fechaFormateada: `${String(ef.dia).padStart(2, '0')}/${String(ef.mes).padStart(2, '0')}`
            });
        }
    }

    if (tipo === "todos" || tipo === "institucion") {
        for (const inst of datos.instituciones) {
            const diasFaltantes = obtenerDiasHastaFecha(inst.dia, inst.mes);
            let aniosCumplidos = null;
            if (inst.anioFundacion) {
                aniosCumplidos = hoy.year - inst.anioFundacion;
            }
            items.push({
                ...inst,
                diasFaltantes,
                aniosCumplidos,
                fechaFormateada: `${String(inst.dia).padStart(2, '0')}/${String(inst.mes).padStart(2, '0')}`
            });
        }
    }

    // Filtrar por límite de días si se especifica (diasLimit > 0)
    if (diasLimit && diasLimit > 0) {
        items = items.filter(item => item.diasFaltantes >= 0 && item.diasFaltantes <= diasLimit);
    }

    // Filtrar por q (búsqueda)
    if (q) {
        const queryL = q.toLowerCase().trim();
        items = items.filter(item => {
            const strSearch = (item.titulo || item.nombre || '') + ' ' + (item.ambito || item.localidad || '') + ' ' + (item.regional || '');
            return strSearch.toLowerCase().includes(queryL);
        });
    }

    // Ordenar por días faltantes (eventos más próximos primero)
    items.sort((a, b) => a.diasFaltantes - b.diasFaltantes);

    return {
        status: "success",
        total: items.length,
        actualizado: new Date(cacheAgenda.lastFetch || Date.now()).toISOString(),
        results: items
    };
}


function obtenerMensajeInterno(message) {
    if (!message) return null;
    if (message.ephemeralMessage) {
        return obtenerMensajeInterno(message.ephemeralMessage.message);
    }
    if (message.viewOnceMessage) {
        return obtenerMensajeInterno(message.viewOnceMessage.message);
    }
    if (message.viewOnceMessageV2) {
        return obtenerMensajeInterno(message.viewOnceMessageV2.message);
    }
    if (message.viewOnceMessageV2Extension) {
        return obtenerMensajeInterno(message.viewOnceMessageV2Extension.message);
    }
    if (message.documentWithCaptionMessage) {
        return obtenerMensajeInterno(message.documentWithCaptionMessage.message);
    }
    return message;
}

let disconnectTimestamp = 0;
let reconnectAttempts = 0;
let reconnectionTimestamps = [];

let cachedBaileysVersion = null;
let limpiezaInicialEjecutada = false;

async function descargarMediaConTimeout(msg, timeoutMs = DOWNLOAD_TIMEOUT_MS) {
    const downloadPromise = downloadMediaMessage(msg, "buffer", {});
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`Timeout de descarga excedido (${timeoutMs / 1000}s)`));
        }, timeoutMs);
        if (timer.unref) timer.unref();
    });
    try {
        const result = await Promise.race([downloadPromise, timeoutPromise]);
        return result;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

function resolverExtensionYMime(item) {
    const mc = item.messageContent || {};
    if (mc.documentMessage) {
        const mime = mc.documentMessage.mimetype || "application/octet-stream";
        const docName = mc.documentMessage.fileName || "";
        const matchExt = docName.match(/\.[a-zA-Z0-9]+$/);
        let ext = matchExt ? matchExt[0].toLowerCase() : "";
        if (!ext) {
            if (mime.includes("pdf")) ext = ".pdf";
            else if (mime.includes("wordprocessingml") || mime.includes("msword")) ext = ".docx";
            else if (mime.includes("spreadsheetml") || mime.includes("excel")) ext = ".xlsx";
            else if (mime.includes("presentationml") || mime.includes("powerpoint")) ext = ".pptx";
            else if (mime.startsWith("image/")) ext = ".jpg";
            else if (mime.startsWith("video/")) ext = ".mp4";
            else if (mime.startsWith("audio/")) ext = ".ogg";
            else if (mime.includes("text/plain")) ext = ".txt";
            else ext = ".bin";
        }
        return { ext, mime, prefix: "doc" };
    }
    if (mc.audioMessage) {
        const mime = mc.audioMessage.mimetype || "audio/ogg; codecs=opus";
        const ext = mime.includes("mp4") || mime.includes("mpeg") || mime.includes("mp3") ? ".mp3" : ".ogg";
        return { ext, mime, prefix: "audio" };
    }
    if (mc.videoMessage) {
        const mime = mc.videoMessage.mimetype || "video/mp4";
        let ext = ".mp4";
        if (mime.includes("quicktime")) ext = ".mov";
        else if (mime.includes("3gpp")) ext = ".3gp";
        return { ext, mime, prefix: "video" };
    }
    return {
        ext: item.isImage ? ".jpg" : ".mp4",
        mime: item.isImage ? "image/jpeg" : "video/mp4",
        prefix: "archivo"
    };
}

async function procesarColaDescargas(sesion, sock, numero) {
    if (sesion.isProcessingQueue) return;
    sesion.isProcessingQueue = true;

    while (sesion.downloadQueue.length > 0) {
        const item = sesion.downloadQueue.shift();
        sesion.activeDownloads++;
        logMessage("info", `[DESCARGA SESION ${sesion.sessionId}] Procesando descarga FIFO para ${numero.split('@')[0]} (Pendientes en cola: ${sesion.downloadQueue.length})`, { evento: "descarga_inicio", numero, sessionId: sesion.sessionId });
        
        try {
            const buffer = await descargarMediaConTimeout(item.msg, DOWNLOAD_TIMEOUT_MS);
            const { ext, mime, prefix } = resolverExtensionYMime(item);
            const fileName = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}${ext}`;
            const filePath = `${TEMP_DIR}/${fileName}`;
            
            await fsPromises.writeFile(filePath, buffer);
            const fileHash = await calcularSha256Archivo(filePath).catch(() => null);

            if (fileHash && mediaDeduplicator.has(fileHash)) {
                await fsPromises.unlink(filePath).catch(() => {});
                logMessage("info", `[DEDUP SESION ${sesion.sessionId}] Archivo duplicado omitido (${fileHash.slice(0, 10)}...)`, { evento: "descarga_duplicada", numero, sessionId: sesion.sessionId });
                if (item.msg?.key) {
                    sock.sendMessage(numero, { react: { text: "♻️", key: item.msg.key } }).catch(() => {});
                }
                continue;
            }

            sesion.bytesDescargados = (sesion.bytesDescargados || 0) + buffer.length;
            
            sesion.archivosLocales.push({
                path: filePath,
                name: fileName,
                mimeType: mime,
                hash: fileHash
            });
            await guardarSesionesActivas();
            logMessage("info", `[DESCARGA SESION ${sesion.sessionId}] Guardado archivo local: ${fileName} (${(buffer.length / (1024 * 1024)).toFixed(2)} MB). Total acumulado: ${(sesion.bytesDescargados / (1024 * 1024)).toFixed(1)} MB`, { evento: "descarga_exito", numero, sessionId: sesion.sessionId });
        } catch (downloadErr) {
            logMessage("error", `❌ [DESCARGA ERROR SESION ${sesion.sessionId}] Falló la descarga para ${numero.split('@')[0]}: ${downloadErr.message}`, { evento: "descarga_error", numero, sessionId: sesion.sessionId });
        } finally {
            sesion.activeDownloads--;
            logMessage("info", `[DESCARGA SESION ${sesion.sessionId}] Descarga finalizada para ${numero.split('@')[0]} (Activas: ${sesion.activeDownloads})`, { evento: "descarga_fin", numero, sessionId: sesion.sessionId });
        }
    }

    sesion.isProcessingQueue = false;

    if (sesion.activeDownloads === 0 && sesion.downloadQueue.length === 0) {
        evaluarTimeoutSubidaDrive(sesion, sock, numero);
    }
}

function evaluarTimeoutSubidaDrive(sesion, sock, numero, delayMs = 180000) {
    if (sesion.archivosLocales.length > 0) {
        if (sesion.timeoutId) {
            clearTimeout(sesion.timeoutId);
            sesion.timeoutId = null;
        }
        const segs = Math.round(delayMs / 1000);
        logMessage("info", `[SESION ${sesion.sessionId}] Programando subida a Drive en ${segs}s para ${numero.split('@')[0]} (${sesion.archivosLocales.length} archivos en espera)`, { evento: "sesion_timer", numero, sessionId: sesion.sessionId });
        sesion.timeoutId = setTimeout(async () => {
            const sockActiva = sockGlobal || sock;
            try {
                logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Iniciando proceso de subida para ${numero.split('@')[0]}`, { evento: "drive_inicio", numero, sessionId: sesion.sessionId });
                sesiones.delete(numero);
                await guardarSesionesActivas();

                const now = new Date();
                const year = now.getFullYear();
                const month = String(now.getMonth() + 1).padStart(2, '0');
                const day = String(now.getDate()).padStart(2, '0');
                const numLimpio = numero.split('@')[0];
                const contacto = await buscarContactoPorTelefono(numLimpio, sheets, SPREADSHEET_ID).catch(() => null);
                let carpetaName = contacto?.nombreFolder
                    ? `${year}${month}${day}_${contacto.nombreFolder}_${numLimpio}`
                    : `${year}${month}${day}_${numLimpio}`;
                
                if (sesion.esRecap) {
                    carpetaName = `${year}${month}${day}_Recap`;
                }
                
                let carpeta = await buscarCarpeta(carpetaName);
                if (!carpeta) {
                    logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Creando carpeta: ${carpetaName}`, { evento: "drive_crear_carpeta", numero, sessionId: sesion.sessionId });
                    carpeta = await crearCarpeta(carpetaName);
                }
                
                let subidosConExito = 0;
                const transcripciones = [];
                for (const archivo of sesion.archivosLocales) {
                    if (existsSync(archivo.path)) {
                        logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Subiendo archivo a Drive (Streaming con reintentos): ${archivo.name}`, { evento: "drive_subida_archivo", numero, sessionId: sesion.sessionId });
                        try {
                            if (isGeminiEnabled() && archivo.mimeType?.startsWith("audio/")) {
                                const transcripcion = await transcribirAudioGemini(archivo.path, archivo.mimeType);
                                if (transcripcion) {
                                    transcripciones.push(transcripcion);
                                }
                            }
                            await subirArchivoConReintentos(archivo.path, archivo.name, archivo.mimeType, carpeta.id);
                            if (archivo.hash) {
                                await mediaDeduplicator.add(archivo.hash, { name: archivo.name, folder: carpetaName });
                            }
                            await fsPromises.unlink(archivo.path);
                            logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Archivo subido y eliminado localmente: ${archivo.name}`, { evento: "drive_archivo_ok", numero, sessionId: sesion.sessionId });
                            subidosConExito++;
                        } catch (uploadErr) {
                            logMessage("error", `❌ [DRIVE SESION ${sesion.sessionId}] Falló definitivamente la subida de ${archivo.name}. Se conserva en ./temp/: ${uploadErr.message}`, { evento: "drive_archivo_error", numero, sessionId: sesion.sessionId });
                        }
                    }
                }
                
                if (subidosConExito > 0) {
                    // Si el usuario envió textos, epígrafes, audios transcriptos o escuela identificada, generar info_envio.txt
                    const tieneTextos = Array.isArray(sesion.textosEnviados) && sesion.textosEnviados.length > 0;
                    if (tieneTextos || transcripciones.length > 0 || contacto) {
                        try {
                            const fechaStr = now.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
                            const borradorIA = isGeminiEnabled() && (tieneTextos || transcripciones.length > 0)
                                ? await generarBorradorPrensaGemini({ textos: sesion.textosEnviados, transcripciones, escuela: contacto })
                                : null;
                            const lineasInfo = [
                                "==================================================",
                                "INFORMACIÓN Y EPÍGRAFES DEL ENVÍO - PRENSI BOT",
                                "==================================================",
                                `Remitente (WhatsApp): +${numLimpio} (https://wa.me/${numLimpio})`,
                                ...(contacto ? [`Institución identificada: ${contacto.institucion}${contacto.localidad ? ` (${contacto.localidad})` : ""}`] : []),
                                `Fecha de procesamiento: ${fechaStr}`,
                                `Archivos subidos en la sesión: ${subidosConExito}`,
                                "--------------------------------------------------"
                            ];
                            if (tieneTextos) {
                                lineasInfo.push("MENSAJES / DESCRIPCIÓN ENVIADA POR EL USUARIO:", "");
                                lineasInfo.push(...sesion.textosEnviados.map((t, i) => `[${t.hora}] Mensaje ${i + 1}:\n${t.texto}\n`));
                            }
                            if (transcripciones.length > 0) {
                                lineasInfo.push("--------------------------------------------------", "TRANSCRIPCIÓN AUTOMÁTICA DE AUDIO(S):", "");
                                lineasInfo.push(...transcripciones.map((tr, i) => `[Audio ${i + 1}]:\n${tr}\n`));
                            }
                            if (borradorIA) {
                                lineasInfo.push("--------------------------------------------------", "BORRADOR SUGERIDO PARA REDES (IA):", "", borradorIA, "");
                            }
                            lineasInfo.push("==================================================");
                            const contenidoInfo = lineasInfo.join("\n");
                            const infoBuffer = Buffer.from(contenidoInfo, "utf8");
                            const nombreInfo = sesion.esRecap ? `info_envio_${numLimpio}_${Date.now()}.txt` : `info_envio_${Date.now()}.txt`;
                            await subirArchivoStream(infoBuffer, nombreInfo, "text/plain; charset=utf-8", carpeta.id);
                            logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Archivo de epígrafe ${nombreInfo} subido con éxito.`, { evento: "drive_info_txt_ok", numero, sessionId: sesion.sessionId });
                        } catch (txtErr) {
                            logMessage("warn", `⚠️ [DRIVE SESION ${sesion.sessionId}] No se pudo subir info_envio.txt: ${txtErr.message}`, { evento: "drive_info_txt_error", numero, sessionId: sesion.sessionId });
                        }
                    }

                    enviosNuevos++;
                    await guardarContador();
                    logMessage("info", `[DRIVE SESION ${sesion.sessionId}] Subida completada con éxito para ${numero.split('@')[0]}. Enviando mensaje de agradecimiento.`, { evento: "drive_exito", numero, sessionId: sesion.sessionId });
                    if (sockActiva) {
                        await sockActiva.sendMessage(numero, { text: "Gracias por compartirlo con el equipo de Prensa." });
                    }
                } else {
                    logMessage("error", `❌ [DRIVE SESION ${sesion.sessionId}] No se pudo subir ningún archivo enviado por wa.me/${numero.split('@')[0]}. Los archivos se conservan en ./temp/.`, { evento: "drive_fallo_total", numero, sessionId: sesion.sessionId });
                    try {
                        if (sockActiva) {
                            await sockActiva.sendMessage(ADMIN_NUMBER_JID, { text: `⚠️ *Error de Subida a Drive*\nFalló la subida de todos los archivos enviados por: wa.me/${numero.split('@')[0]}\nLos archivos se conservan en ./temp/ del servidor para revisión manual.` });
                        }
                    } catch (notifyErr) {
                        console.error("Error al notificar al admin:", notifyErr);
                    }
                }
            } catch (err) {
                logMessage("error", `[DRIVE SESION ${sesion.sessionId}] Error inesperado durante el ciclo de subida a drive: ${err.message}`, { evento: "drive_error_inesperado", numero, sessionId: sesion.sessionId });
                try {
                    if (sockActiva) {
                        await sockActiva.sendMessage(ADMIN_NUMBER_JID, { text: `⚠️ *Error Inesperado en Subida a Drive*\nOcurrió un fallo en el ciclo de subida para: wa.me/${numero.split('@')[0]}` });
                    }
                } catch (notifyErr) {
                    console.error("Error al notificar al admin:", notifyErr);
                }
            }
        }, delayMs);
    } else {
        const sockActiva = sockGlobal || sock;
        const esComandoRecap = sesion.esRecap;
        if (!esComandoRecap) {
            const ahora = Date.now();
            const ultimaBienvenida = bienvenidaEnviada.get(numero) || 0;
            const COOLDOWN_MS = 24 * 60 * 60 * 1000;

            if (ahora - ultimaBienvenida > COOLDOWN_MS) {
                logMessage("info", `[BIENVENIDA SESION ${sesion.sessionId}] Enviando mensaje de bienvenida a ${numero.split('@')[0]}`, { evento: "bienvenida_enviada", numero, sessionId: sesion.sessionId });
                bienvenidaEnviada.set(numero, ahora);
                if (sockActiva) {
                    sockActiva.sendMessage(numero, { text: WELCOME_MESSAGE }).catch(e => console.error("Error enviando bienvenida:", e));
                }
            } else {
                logMessage("info", `[BIENVENIDA SESION ${sesion.sessionId}] Omitiendo bienvenida para ${numero.split('@')[0]} por cooldown`, { evento: "bienvenida_cooldown", numero, sessionId: sesion.sessionId });
            }
        } else {
            logMessage("info", `[COMANDO SESION ${sesion.sessionId}] Recibido #recap de ${numero.split('@')[0]}`, { evento: "comando_recap", numero, sessionId: sesion.sessionId });
        }
        sesiones.delete(numero);
        guardarSesionesActivas().catch(() => {});
    }
}

async function iniciarBot() {
    console.log("🚀 Iniciando bot...");
    if (!drive) {
        await initGoogleDrive();
    }
    
    if (!existsSync(TEMP_DIR)) {
        await fsPromises.mkdir(TEMP_DIR, { recursive: true });
    }
    
    if (!limpiezaInicialEjecutada) {
        limpiezaInicialEjecutada = true;
        await mediaDeduplicator.load();
        await rehidratarSesionesActivas();
        await limpiarArchivosHuerfanos(24 * 60 * 60 * 1000);
    }
    
    if (!authControl) {
        authControl = await useSqliteAuthState("./auth_info.db", "./auth_info");
    }
    const { state, saveCreds } = authControl;
    
    if (!cachedBaileysVersion) {
        try {
            const { version } = await fetchLatestBaileysVersion();
            cachedBaileysVersion = version;
        } catch (vErr) {
            console.warn("⚠️ No se pudo obtener última versión de Baileys online, usando fallback por defecto.");
        }
    }
    
    if (sockGlobal) {
        try {
            sockGlobal.ev.removeAllListeners();
            sockGlobal.end(undefined);
        } catch (e) {
            // Ignorar errores al cerrar socket antiguo
        }
    }
    
    const sockOptions = {
        auth: state, 
        printQRInTerminal: false, 
        browser: Browsers.ubuntu("Chrome"),
        markOnlineOnConnect: true,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => true,
        getMessage: async (key) => {
            const id = key?.id;
            if (!id) return undefined;
            const entry = sentMessagesCache.get(id);
            if (!entry) return undefined;
            if (Date.now() - entry.timestamp > SENT_MSG_CACHE_TTL_MS) {
                sentMessagesCache.delete(id);
                return undefined;
            }
            return entry.message;
        }
    };

    if (cachedBaileysVersion) {
        sockOptions.version = cachedBaileysVersion;
    }

    const sock = makeWASocket(sockOptions);

    const originalSendMessage = sock.sendMessage.bind(sock);
    sock.sendMessage = async (jid, content, options) => {
        const sentMsg = await originalSendMessage(jid, content, options);
        registrarMensajeEnviado(sentMsg);
        return sentMsg;
    };
    
    sockGlobal = sock;

    sock.ev.on("connection.update", async (update) => {
        const { connection, qr, lastDisconnect, receivedPendingNotifications } = update;
        if (qr) { console.log("\n📱 ESCANEA ESTE QR:\n"); QRCode.generate(qr, { small: true }); }
        
        if (connection === "close") {
            whatsappConnected = false;
            disconnectTimestamp = Date.now();
            const statusCode = (lastDisconnect?.error)?.output?.statusCode;
            const errorMsg = lastDisconnect?.error?.message || "Desconexión de socket de WhatsApp";
            await registrarEventoConexion(`🔴 Desconexión de socket (Código: ${statusCode || "N/A"} - Error: ${errorMsg})`);

            const isLoggedOut = statusCode === DisconnectReason?.loggedOut || statusCode === 401;
            const isSessionConflict = statusCode === 405 || statusCode === 409 || statusCode === 412;

            if (isSessionConflict && authControl?.clearSessionKeys) {
                console.warn(`⚠️ [AUTH] Código ${statusCode} detectado. Limpiando claves de sesión Signal obsoletas antes de reconectar...`);
                await authControl.clearSessionKeys("session-").catch(() => {});
            }

            if (isLoggedOut) {
                console.error("🚨 [CRITICO] El bot fue deslogueado de WhatsApp (DisconnectReason.loggedOut / 401). Reconexión automática detenida.");
                await registrarEventoConexion("🚨 [LOGOUT] El bot fue deslogueado de WhatsApp. Se requiere nuevo código QR.");
                try {
                    if (sockGlobal) {
                        await sockGlobal.sendMessage(ADMIN_NUMBER_JID, { text: `🚨 *ALERTA CRÍTICA: BOT DESLOGUEADO*\n\nEl bot de WhatsApp ha sido desvinculado (loggedOut / 401).\nSe requiere intervención manual para volver a escanear el código QR.` });
                    }
                } catch (errAlert) {
                    console.error("Error al notificar logout al admin:", errAlert);
                }
            } else {
                reconnectAttempts++;
                const delays = [2000, 5000, 10000, 20000, 30000];
                const delayMs = delays[Math.min(reconnectAttempts - 1, delays.length - 1)];
                console.log(`🔄 [RECONEXION] Programando intento ${reconnectAttempts} en ${delayMs / 1000}s (Código: ${statusCode || "N/A"})...`);
                setTimeout(iniciarBot, delayMs);
            }
        }

        if (connection === "open") {
            whatsappConnected = true;
            lastConnectedAt = Date.now();
            reconnectAttempts = 0; // Resetear backoff progresivo
            const ahora = Date.now();

            // Historial de reconexiones en los últimos 10 minutos
            reconnectionTimestamps.push(ahora);
            reconnectionTimestamps = reconnectionTimestamps.filter(t => (ahora - t) <= 10 * 60 * 1000);

            let gapSeconds = 0;
            if (disconnectTimestamp > 0) {
                gapSeconds = Math.floor((ahora - disconnectTimestamp) / 1000);
            }
            
            const pendingInfo = receivedPendingNotifications === false 
                ? "0 (Sin notificaciones pendientes)" 
                : (receivedPendingNotifications ? "Sí (Hay notificaciones pendientes)" : "Completada");

            await registrarEventoConexion(`🟢 Conexión de WhatsApp restablecida. Duración del corte: ${gapSeconds}s. Notificaciones offline: ${pendingInfo}`);

            const esCorteLargo = gapSeconds >= CONNECTION_GAP_ALERT_SECONDS;
            const esSyncIncompleto = receivedPendingNotifications === false || receivedPendingNotifications === 0;

            if (disconnectTimestamp > 0 && (esCorteLargo || esSyncIncompleto)) {
                const horaCorte = new Date(disconnectTimestamp).toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
                const horaReconexion = new Date(ahora).toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
                
                logMessage("info", `[RECONEXION] Socket reconectado. Inicio: ${horaCorte}, Fin: ${horaReconexion}, Duración: ${gapSeconds}s`);
                // Notificación por WhatsApp deshabilitada a pedido del usuario (para no saturar mensajes por micro-cortes)
            }

            // Registro en log para reconexiones en ventana de 10 minutos (notificación por WhatsApp deshabilitada)
            if (reconnectionTimestamps.length >= MAX_RECONNECTS_PER_10MIN && disconnectTimestamp > 0) {
                console.warn(`⚠️ [RED] Se detectaron ${reconnectionTimestamps.length} reconexiones en los últimos 10 minutos.`);
            }

            disconnectTimestamp = 0;

            // Si existen sesiones rehidratadas desde disco al arrancar, programar su subida a Drive en 15s
            for (const [num, sesion] of sesiones.entries()) {
                if (sesion.rehidratada && !sesion.timeoutId && sesion.archivosLocales.length > 0) {
                    sesion.rehidratada = false;
                    evaluarTimeoutSubidaDrive(sesion, sock, num, 15000);
                }
            }
        }
    });
    
    sock.ev.on("creds.update", saveCreds);
    
    sock.ev.on("messages.upsert", async ({ messages, type }) => {
        // Aceptar tanto mensajes en tiempo real ("notify") como recuperados tras reconexión ("append")
        if (type !== "notify" && type !== "append") return;

        for (const msg of messages) {
            if (!msg.message) continue;
            if (msg.key.fromMe) continue;
            
            const msgId = msg.key.id;
            if (esMensajeDuplicado(msgId)) {
                console.log(`[MENSAJE DUPLICADO] Omitiendo mensaje ya procesado (ID: ${msgId})`);
                continue;
            }
            
            const msgTimestamp = typeof msg.messageTimestamp === "number" 
                ? msg.messageTimestamp 
                : (msg.messageTimestamp?.low || 0);
            const ahoraSec = Math.floor(Date.now() / 1000);
            // Umbral de 15 minutos (900s) para permitir mensajes en cola recibidos tras reconexión
            if (msgTimestamp > 0 && (ahoraSec - msgTimestamp) > 900) {
                console.log(`[MENSAJE] Omitiendo mensaje antiguo (recibido hace ${ahoraSec - msgTimestamp} s)`);
                continue;
            }

            const rawJid = msg.key.remoteJid || "";
            const senderPn = msg.key.remoteJidAlt || msg.key.senderPn || "";
            const participant = msg.key.participant || msg.participant || "";

            // Seleccionar el JID de número telefónico real si el mensaje viene identificado con @lid
            const numero = (senderPn && senderPn.endsWith("@s.whatsapp.net")) ? senderPn : (rawJid.endsWith("@lid") ? rawJid : rawJid);

            const messageContent = obtenerMensajeInterno(msg.message);
            if (!messageContent) continue;

            const messageKeys = Object.keys(messageContent);
            const validKeys = [
                "conversation", "extendedTextMessage", "imageMessage", "videoMessage",
                "audioMessage", "documentMessage", "stickerMessage", "contactMessage",
                "contactsArrayMessage", "locationMessage", "liveLocationMessage",
                "interactiveResponseMessage", "buttonsResponseMessage", "listResponseMessage",
                "templateButtonReplyMessage"
            ];
            const hasValidKey = messageKeys.some(key => validKeys.includes(key));
            if (!hasValidKey) continue;

            const texto = messageContent.conversation || 
                          messageContent.extendedTextMessage?.text || 
                          messageContent.imageMessage?.caption || 
                          messageContent.videoMessage?.caption || 
                          messageContent.documentMessage?.caption ||
                          "";

            // Normalizar texto (remover tildes/acentos y espacios iniciales)
            const textoLimpio = texto.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

            // Detectar #agenda, #efemerides, #supervisores, #certificado/#constancia, #ayuda/#menu, #estado, #listo/#enviar
            const esComandoAgenda = /^#\s*(agenda|agendas|efemerid)/i.test(textoLimpio);
            const esComandoSupervisores = /^#\s*superv/i.test(textoLimpio);
            const esComandoCertificados = /^#\s*(certificad|constancia)/i.test(textoLimpio);
            const esComandoAyuda = /^#\s*(ayuda|menu|comandos)/i.test(textoLimpio);
            const esComandoEstado = /^#\s*estado\b/i.test(textoLimpio);
            const esComandoListo = /^#\s*(listo|enviar|finalizar)\b/i.test(textoLimpio);

            // Ignorar strictly todo mensaje de grupo, canal, difusión o estado (salvo comandos autorizados en grupo)
            const isGroup = !!participant || 
                            rawJid.includes("@g.us") || 
                            rawJid.endsWith("@broadcast") ||
                            rawJid.endsWith("@newsletter") ||
                            rawJid === REPORTE_GROUP_JID;

            if (isGroup) {
                const isGroupChat = rawJid.includes("@g.us") || rawJid === REPORTE_GROUP_JID;
                if (isGroupChat && (esComandoAgenda || esComandoSupervisores || esComandoCertificados || esComandoAyuda || esComandoEstado)) {
                    if (esComandoAyuda) {
                        await sock.sendMessage(rawJid, { text: generarMenuAyuda(true) }).catch(() => {});
                    } else if (esComandoEstado && rawJid === REPORTE_GROUP_JID) {
                        await sock.sendMessage(rawJid, { text: generarReporteEstado() }).catch(() => {});
                    } else if (esComandoAgenda) {
                        console.log(`[COMANDO AGENDA EN GRUPO] Recibido "${texto.trim()}" en ${rawJid}`);
                        try {
                            const respuestaAgenda = await obtenerResumenProximosDias(15);
                            await sock.sendMessage(rawJid, { text: respuestaAgenda });
                            console.log(`[SENT GROUP] ${new Date().toISOString()} -> ${rawJid}: ${respuestaAgenda.slice(0, 50).replace(/\n/g, ' ')}...`);
                        } catch (errAgenda) {
                            console.error("❌ Error al responder comando agenda en grupo:", errAgenda);
                        }
                    } else if (esComandoSupervisores) {
                        console.log(`[COMANDO SUPERVISORES EN GRUPO] Recibido "${texto.trim()}" en ${rawJid}`);
                        try {
                            const respuestaSup = await responderSupervisoresWhatsApp(texto, sheets);
                            await sock.sendMessage(rawJid, { text: respuestaSup });
                            console.log(`[SENT GROUP] ${new Date().toISOString()} -> ${rawJid}: ${respuestaSup.slice(0, 50).replace(/\n/g, ' ')}...`);
                        } catch (errSup) {
                            console.error("❌ Error al responder comando supervisores en grupo:", errSup);
                        }
                    } else if (esComandoCertificados) {
                        console.log(`[COMANDO CERTIFICADOS EN GRUPO] Recibido "${texto.trim()}" en ${rawJid}`);
                        try {
                            const respuestaCert = await responderCertificadosWhatsApp(drive, CERTIFICADOS_FOLDER_ID, texto, DOMAIN_NAME);
                            await sock.sendMessage(rawJid, { text: respuestaCert });
                            console.log(`[SENT GROUP] ${new Date().toISOString()} -> ${rawJid}: ${respuestaCert.slice(0, 50).replace(/\n/g, ' ')}...`);
                        } catch (errCert) {
                            console.error("❌ Error al responder comando certificados en grupo:", errCert);
                        }
                    }
                } else {
                    if (isGroupChat) {
                        console.log(`[GRUPO IGNORADO] ID: ${rawJid}`);
                    } else if (participant) {
                        console.log(`[MENSAJE DE GRUPO IGNORADO] Participante: ${participant.split('@')[0]} en ${rawJid}`);
                    } else {
                        console.log(`[DIFUSION/CANAL IGNORADO] ID: ${rawJid}`);
                    }
                }
                continue;
            }

            const targetJid = (numero && numero.endsWith("@s.whatsapp.net")) ? numero : rawJid;

            if (esComandoAyuda) {
                await sock.sendMessage(targetJid, { text: generarMenuAyuda(false) }).catch(() => {});
                continue;
            }

            if (esComandoEstado && targetJid === ADMIN_NUMBER_JID) {
                await sock.sendMessage(targetJid, { text: generarReporteEstado() }).catch(() => {});
                continue;
            }

            if (esComandoListo) {
                const sesionActiva = sesiones.get(numero);
                if (sesionActiva && sesionActiva.archivosLocales.length > 0 && sesionActiva.activeDownloads === 0 && sesionActiva.downloadQueue.length === 0) {
                    await sock.sendMessage(targetJid, { text: `⏳ Subiendo ${sesionActiva.archivosLocales.length} archivo(s) a Google Drive ahora mismo...` }).catch(() => {});
                    evaluarTimeoutSubidaDrive(sesionActiva, sock, numero, 500);
                } else if (sesionActiva && (sesionActiva.activeDownloads > 0 || sesionActiva.downloadQueue.length > 0)) {
                    await sock.sendMessage(targetJid, { text: "⏳ Todavía estoy terminando de descargar los archivos enviados. En unos segundos comenzará la subida." }).catch(() => {});
                } else {
                    await sock.sendMessage(targetJid, { text: "ℹ️ No tienes archivos pendientes en cola para subir." }).catch(() => {});
                }
                continue;
            }

            if (esComandoAgenda) {
                console.log(`[COMANDO AGENDA PRIVADO] Recibido de ${numero.split('@')[0]} (Target JID: ${targetJid})`);
                try {
                    const respuestaAgenda = await obtenerResumenProximosDias(15);
                    await sock.sendMessage(targetJid, { text: respuestaAgenda });
                    console.log(`[SENT PRIVATE] ${new Date().toISOString()} -> ${targetJid}: ${respuestaAgenda.slice(0, 50).replace(/\n/g, ' ')}...`);
                } catch (errAgenda) {
                    console.error("❌ Error respondiendo agenda en privado:", errAgenda);
                }
                continue;
            }

            if (esComandoSupervisores) {
                console.log(`[COMANDO SUPERVISORES PRIVADO] Recibido de ${numero.split('@')[0]} (Target JID: ${targetJid})`);
                try {
                    const respuestaSup = await responderSupervisoresWhatsApp(texto, sheets);
                    await sock.sendMessage(targetJid, { text: respuestaSup });
                    console.log(`[SENT PRIVATE] ${new Date().toISOString()} -> ${targetJid}: ${respuestaSup.slice(0, 50).replace(/\n/g, ' ')}...`);
                } catch (errSup) {
                    console.error("❌ Error respondiendo supervisores en privado:", errSup);
                }
                continue;
            }

            if (esComandoCertificados) {
                console.log(`[COMANDO CERTIFICADOS PRIVADO] Recibido de ${numero.split('@')[0]} (Target JID: ${targetJid})`);
                try {
                    const respuestaCert = await responderCertificadosWhatsApp(drive, CERTIFICADOS_FOLDER_ID, texto, DOMAIN_NAME);
                    await sock.sendMessage(targetJid, { text: respuestaCert });
                    console.log(`[SENT PRIVATE] ${new Date().toISOString()} -> ${targetJid}: ${respuestaCert.slice(0, 50).replace(/\n/g, ' ')}...`);
                } catch (errCert) {
                    console.error("❌ Error respondiendo certificados en privado:", errCert);
                }
                continue;
            }

            const isImage = !!messageContent.imageMessage || (messageContent.documentMessage?.mimetype?.startsWith("image/"));
            const isVideo = !!messageContent.videoMessage || (messageContent.documentMessage?.mimetype?.startsWith("video/"));
            const isAudio = !!messageContent.audioMessage || (messageContent.documentMessage?.mimetype?.startsWith("audio/"));
            const isDocument = !!messageContent.documentMessage;
            let esArchivo = isImage || isVideo || isAudio || isDocument;

            const tipoMsg = messageKeys.find(key => validKeys.includes(key)) || "desconocido";

            console.log(`[MENSAJE] Recibido de ${numero.split('@')[0]} - Tipo: ${tipoMsg} - Texto: "${texto}" - Es archivo: ${!!esArchivo}`);

            try {
                if (!sesiones.has(numero)) {
                    const sessionId = generarSessionId(numero);
                    logMessage("info", `[SESION ${sessionId}] Creando nueva sesión para ${numero.split('@')[0]}`, { evento: "sesion_crear", numero, sessionId });
                    sesiones.set(numero, { 
                        sessionId,
                        archivosLocales: [],
                        textosEnviados: [],
                        timeoutId: null,
                        esRecap: false,
                        activeDownloads: 0,
                        downloadQueue: [],
                        isProcessingQueue: false,
                        bytesDescargados: 0
                    });
                }

                const sesion = sesiones.get(numero);

                if (texto.toLowerCase().includes("#recap")) {
                    logMessage("info", `[SESION ${sesion.sessionId}] Activado modo recap para ${numero.split('@')[0]}`, { evento: "recap_modo", numero, sessionId: sesion.sessionId });
                    sesion.esRecap = true;
                }

                const textoSinRecap = texto.replace(/#recap/gi, "").trim();
                if (textoSinRecap.length > 0) {
                    const horaMsg = new Date().toLocaleTimeString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", second: "2-digit" });
                    sesion.textosEnviados.push({ hora: horaMsg, texto: textoSinRecap });
                    if (sesion.archivosLocales.length > 0) {
                        guardarSesionesActivas().catch(() => {});
                    }
                }

                if (sesion.timeoutId) {
                    logMessage("info", `[SESION ${sesion.sessionId}] Cancelando timeout anterior para ${numero.split('@')[0]}`, { evento: "timeout_cancelar", numero, sessionId: sesion.sessionId });
                    clearTimeout(sesion.timeoutId);
                    sesion.timeoutId = null;
                }

                let sizeInBytes = 0;
                if (esArchivo) {
                    if (messageContent.imageMessage) sizeInBytes = Number(messageContent.imageMessage.fileLength || 0);
                    else if (messageContent.videoMessage) sizeInBytes = Number(messageContent.videoMessage.fileLength || 0);
                    else if (messageContent.audioMessage) sizeInBytes = Number(messageContent.audioMessage.fileLength || 0);
                    else if (messageContent.documentMessage) sizeInBytes = Number(messageContent.documentMessage.fileLength || 0);

                    const maxSizeBytes = MAX_FILE_SIZE_MB * 1024 * 1024;
                    const maxSessionBytes = MAX_SESSION_MB * 1024 * 1024;

                    if (sizeInBytes > maxSizeBytes) {
                        const sizeMB = (sizeInBytes / (1024 * 1024)).toFixed(1);
                        logMessage("warn", `[DESCARGA OMITIDA SESION ${sesion.sessionId}] Archivo de ${numero.split('@')[0]} supera límite individual (${sizeMB} MB > ${MAX_FILE_SIZE_MB} MB)`, { evento: "limite_archivo_individual", numero, sessionId: sesion.sessionId });
                        await sock.sendMessage(numero, { text: `⚠️ El archivo enviado es demasiado pesado (${sizeMB} MB). El tamaño máximo permitido por archivo es de ${MAX_FILE_SIZE_MB} MB.` });
                        esArchivo = false;
                    } else if ((sesion.bytesDescargados || 0) + sizeInBytes > maxSessionBytes) {
                        const acumuladoMB = ((sesion.bytesDescargados || 0) / (1024 * 1024)).toFixed(1);
                        logMessage("warn", `[DESCARGA OMITIDA SESION ${sesion.sessionId}] Archivo de ${numero.split('@')[0]} supera límite acumulado (${acumuladoMB} MB cargados, máx ${MAX_SESSION_MB} MB)`, { evento: "limite_sesion_acumulado", numero, sessionId: sesion.sessionId });
                        await sock.sendMessage(numero, { text: `⚠️ Se ha alcanzado el límite máximo acumulado de archivos por envío (${MAX_SESSION_MB} MB). Los archivos recibidos hasta ahora serán procesados.` });
                        esArchivo = false;
                    }
                }

                if (esArchivo) {
                    sock.sendMessage(targetJid, { react: { text: "📥", key: msg.key } }).catch(() => {});
                    sesion.downloadQueue.push({ msg, isImage, messageContent, sizeInBytes });
                    procesarColaDescargas(sesion, sock, numero);
                } else if (sesion.activeDownloads === 0 && sesion.downloadQueue.length === 0) {
                    evaluarTimeoutSubidaDrive(sesion, sock, numero);
                }

            } catch (e) {
                console.error(e);
                try {
                    await sock.sendMessage(ADMIN_NUMBER_JID, { text: `⚠️ *Error de Procesamiento*\nOcurrió un error al procesar un mensaje de: wa.me/${numero.split('@')[0]}` });
                } catch (notifyErr) {
                    console.error("Error al notificar al admin:", notifyErr);
                }
            }
        }
    });
}

// Cron nocturno de baja actividad (03:00 AM ART): Pre-carga y refresco silencioso de Agenda, Efemérides y Supervisores + Limpieza de archivos temporales huérfanos y rotación de logs
cron.schedule('0 3 * * *', async () => {
    console.log("🌙 [CRON NOCTURNO 03:00 AM] Refrescando datos de Agenda, Efemérides y Supervisores...");
    try {
        await cargarDatosSheets(true);
        if (sheets) {
            await obtenerSupervisores(sheets, { forzar: true });
            await cargarContactosEscuelas(sheets, SPREADSHEET_ID, { forzar: true });
        }
        if (authControl?.pruneOldKeys) {
            authControl.pruneOldKeys();
        }
        mediaDeduplicator.prune();
        console.log("✅ [CRON NOCTURNO 03:00 AM] Refresco automático nocturno completado exitosamente.");
    } catch (err) {
        console.error("❌ [CRON NOCTURNO 03:00 AM] Error durante refresco nocturno:", err.message);
    }

    try {
        await limpiarArchivosHuerfanos(24 * 60 * 60 * 1000);
        limpiarMapaBienvenida(24 * 60 * 60 * 1000);
        await rotarLogsGrandes(10 * 1024 * 1024);
    } catch (cleanErr) {
        console.error("❌ [CRON NOCTURNO 03:00 AM] Error durante limpieza de archivos temporales:", cleanErr.message);
    }
}, {
    timezone: "America/Argentina/Buenos_Aires"
});

// Cron diario matutino (07:00 AM ART): Verificación de efemérides y aniversarios institucionales
cron.schedule('0 7 * * *', async () => {
    try {
        await verificarYNotificarEventosMatutinos();
    } catch (err) {
        console.error("[CRON MATUTINO] Error ejecutando verificación matutina:", err);
    }
}, {
    timezone: "America/Argentina/Buenos_Aires"
});

cron.schedule('0 8-19 * * 1-5', async () => {

    if (enviosNuevos > 0 && sockGlobal) {
        const enviosAEnviar = enviosNuevos;
        try {
            const localHourStr = new Date().toLocaleString("en-US", { timeZone: "America/Argentina/Buenos_Aires", hour: "numeric", hour12: false });
            const currentHour = parseInt(localHourStr, 10);
            
            let reportText = "";
            if (currentHour === 8) {
                reportText = `🤖 *Reporte Prensi Bot*\n\nEn el período fuera de horario (desde ayer a las 19:00) he recibido material nuevo de ${enviosAEnviar} sesión(es) de WhatsApp. Revisar el chat o la carpeta de Drive.`;
            } else {
                reportText = `🤖 *Reporte Prensi Bot*\n\nEn la última hora he recibido material nuevo de ${enviosAEnviar} sesión(es) de WhatsApp. Revisar el chat o la carpeta de Drive.`;
            }
            
            await sockGlobal.sendMessage(REPORTE_GROUP_JID, { text: reportText });
            console.log(`[CRON] Reporte enviado (Hora: ${currentHour}). Envios reseteados de ${enviosAEnviar} a 0.`);
        } catch (error) {
            console.error("[CRON] Error enviando reporte:", error);
        } finally {
            enviosNuevos = 0;
            await guardarContador();
        }
    }
}, {
    timezone: "America/Argentina/Buenos_Aires"
});

const CANONICAL_ROUTES = {
    "/": {
        title: "Dirección Regional Educativa Regiones X-A y X-B - Portal de Consultas",
        description: "Portal Oficial de Consultas Institucionales y Emisión de Certificados de la DRE Regiones X-A y X-B (Provincia del Chaco).",
        canonicalPath: "/"
    },
    "/supervisores": {
        title: "Directorio de Supervisores | DRE Regiones X-A y X-B",
        description: "Directorio oficial de supervisores y autoridades educativas de la DRE Regiones X-A y X-B por Regional y Nivel.",
        canonicalPath: "/supervisores"
    },
    "/instituciones": {
        title: "Instituciones Educativas | DRE Regiones X-A y X-B",
        description: "Directorio oficial de escuelas e instituciones educativas pertenecientes a la DRE Regiones X-A y X-B.",
        canonicalPath: "/instituciones"
    },
    "/proyectos": {
        title: "Proyectos Presentados | DRE Regiones X-A y X-B",
        description: "Iniciativas pedagógicas, institucionales y comunitarias impulsadas y acompañadas por la DRE Regiones X-A y X-B.",
        canonicalPath: "/proyectos"
    },
    "/efemerides": {
        title: "Agenda & Efemérides | DRE Regiones X-A y X-B",
        description: "Calendario de efemérides y aniversarios institucionales de las escuelas de la DRE Regiones X-A y X-B.",
        canonicalPath: "/efemerides"
    },
    "/documentacion": {
        title: "Documentación Institucional | DRE Regiones X-A y X-B",
        description: "Descarga de formularios, disposiciones y documentos institucionales oficiales de la DRE Regiones X-A y X-B.",
        canonicalPath: "/documentacion"
    },
    "/certificados": {
        title: "Certificados & Constancias | DRE Regiones X-A y X-B",
        description: "Buscador y validador oficial de certificados y constancias emitidos por la DRE Regiones X-A y X-B.",
        canonicalPath: "/certificados"
    }
};

const ROUTE_ALIASES = {
    "/listaSupervisores": "/supervisores",
    "/supervisoras": "/supervisores",
    "/escuelas": "/instituciones",
    "/listaInstituciones": "/instituciones",
    "/proyectos-presentados": "/proyectos",
    "/agenda": "/efemerides",
    "/documentos": "/documentacion",
    "/constancias": "/certificados"
};

function escapeHtmlAttr(str = "") {
    return String(str).replace(/[&<>"']/g, c => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    }[c]));
}

function generarHTMLConMetaTags(rawHtml, routeData, requestHost, fullUrl) {
    let html = rawHtml;
    const titleText = routeData.title;
    const descText = routeData.description;
    const host = requestHost || "prensi.macrointell.com.ar";
    const imageUrl = `https://${host}/logo.png`;

    // Reemplazar <title>
    html = html.replace(/<title>.*?<\/title>/i, `<title>${escapeHtmlAttr(titleText)}</title>`);

    // Remover meta tags OG / Twitter previos para evitar duplicación
    html = html.replace(/<meta\s+property=["']og:[^"']+["'][^>]*>/gi, '');
    html = html.replace(/<meta\s+name=["']twitter:[^"']+["'][^>]*>/gi, '');

    const ogTags = `
  <!-- Meta tags dinámicos para vistas previas en WhatsApp y redes sociales -->
  <meta property="og:title" content="${escapeHtmlAttr(titleText)}">
  <meta property="og:description" content="${escapeHtmlAttr(descText)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${escapeHtmlAttr(fullUrl)}">
  <meta property="og:image" content="${escapeHtmlAttr(imageUrl)}">
  <meta property="og:site_name" content="DRE Regiones X-A y X-B">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtmlAttr(titleText)}">
  <meta name="twitter:description" content="${escapeHtmlAttr(descText)}">
  <meta name="twitter:image" content="${escapeHtmlAttr(imageUrl)}">
`;

    return html.replace('</head>', `${ogTags}\n</head>`);
}

let cacheIndexHtml = { content: null, mtimeMs: 0 };

async function obtenerIndexHtmlCacheado() {
    const htmlPath = "./public/index.html";
    if (!existsSync(htmlPath)) return null;
    const stat = await fsPromises.stat(htmlPath);
    if (!cacheIndexHtml.content || stat.mtimeMs !== cacheIndexHtml.mtimeMs) {
        const rawContent = await fsPromises.readFile(htmlPath, "utf8");
        cacheIndexHtml = { content: rawContent, mtimeMs: stat.mtimeMs };
    }
    return cacheIndexHtml.content;
}

const API_RATE_LIMIT_PER_MIN = parseInt(process.env.API_RATE_LIMIT_PER_MIN || "40", 10);
const apiRateLimitMap = new Map(); // ip -> { count, resetAt }

function obtenerIpCliente(req) {
    const xff = req.headers["x-forwarded-for"];
    if (xff) {
        return String(xff).split(",")[0].trim();
    }
    return String(req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown").trim();
}

function verificarRateLimitApi(req, res) {
    const ip = obtenerIpCliente(req);
    const ahora = Date.now();
    let entry = apiRateLimitMap.get(ip);

    if (!entry || ahora >= entry.resetAt) {
        if (apiRateLimitMap.size > 2000) {
            for (const [k, v] of apiRateLimitMap.entries()) {
                if (ahora >= v.resetAt) apiRateLimitMap.delete(k);
            }
        }
        entry = { count: 1, resetAt: ahora + 60000 };
        apiRateLimitMap.set(ip, entry);
        return true;
    }

    entry.count++;
    if (entry.count > API_RATE_LIMIT_PER_MIN) {
        res.writeHead(429, { "Content-Type": "application/json; charset=utf-8", "Retry-After": "60" });
        res.end(JSON.stringify({ status: "error", message: "Demasiadas consultas seguidas. Por favor aguardá un minuto e intentá nuevamente." }));
        return false;
    }
    return true;
}

function esPeticionInternaAutorizada(req) {
    const authHeader = String(req.headers.authorization || "").trim();
    if (INTERNAL_API_TOKEN && authHeader === `Bearer ${INTERNAL_API_TOKEN}`) {
        return true;
    }
    const remoteIp = String(req.socket?.remoteAddress || "");
    const esLoopback = remoteIp === "127.0.0.1" || remoteIp === "::1" || remoteIp === "::ffff:127.0.0.1";
    const tieneProxyHeader = Boolean(req.headers["x-forwarded-for"] || req.headers["x-real-ip"]);
    return esLoopback && !tieneProxyHeader;
}

function esWebhookPrensaAutorizado(req) {
    if (!PRENSA_WEBHOOK_TOKEN) return false;
    const authHeader = String(req.headers["authorization"] || "");
    const apiKeyHeader = String(req.headers["x-api-key"] || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const provided = bearer || apiKeyHeader.trim();
    if (!provided) return false;
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(PRENSA_WEBHOOK_TOKEN, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function dividirMensajeWhatsApp(texto, maxLen = 3800) {
    const clean = String(texto || "").trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];
    const chunks = [];
    let resto = clean;
    while (resto.length > maxLen) {
        let corte = resto.lastIndexOf("\n", maxLen);
        if (corte < Math.floor(maxLen * 0.5)) corte = maxLen;
        chunks.push(resto.slice(0, corte).trim());
        resto = resto.slice(corte).trim();
    }
    if (resto.length > 0) chunks.push(resto);
    return chunks;
}

function formatearMensajeWebhookPrensa(data = {}) {
    if (typeof data.message === "string" && data.message.trim().length > 0) {
        return data.message.trim();
    }
    if (Array.isArray(data.items) && data.items.length > 0) {
        const header = `📰 *Resumen Diario (${data.source || "Prensa"})*`;
        const body = data.items.map((item, idx) => {
            const comentarios = Array.isArray(item.suggestedComments) && item.suggestedComments.length > 0
                ? `\n   💬 _Sugerencias:_ ${item.suggestedComments.slice(0, 3).join(" | ")}`
                : "";
            return `${idx + 1}. *${item.account || "Cuenta"}*\n   ${item.summary || ""}\n   🔗 ${item.url || ""}${comentarios}`;
        }).join("\n\n");
        return `${header}\n\n${body}`;
    }
    return "";
}

function iniciarHttpServer() {
    const server = http.createServer(async (req, res) => {
        const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
        const pathname = urlObj.pathname;
        const search = urlObj.search || "";

        // 1. Redirecciones 301 Permanentes para Alias (Preservando Query Parameters)
        if (ROUTE_ALIASES[pathname]) {
            const targetCanonical = ROUTE_ALIASES[pathname] + search;
            res.writeHead(301, { "Location": targetCanonical });
            res.end();
            return;
        }

        // 2. Servir rutas canónicas de la Lista Blanca con Meta Tags Dinámicos (Soporta GET y HEAD)
        if ((req.method === "GET" || req.method === "HEAD") && (CANONICAL_ROUTES[pathname] || pathname === "/index.html")) {
            const routeData = CANONICAL_ROUTES[pathname] || CANONICAL_ROUTES["/"];
            try {
                const rawContent = await obtenerIndexHtmlCacheado();
                if (rawContent) {
                    const fullUrl = `https://${req.headers.host || DOMAIN_NAME}${pathname === '/index.html' ? '/' : pathname}${search}`;
                    const finalHtml = generarHTMLConMetaTags(rawContent, routeData, req.headers.host, fullUrl);
                    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
                    if (req.method === "HEAD") {
                        res.end();
                    } else {
                        res.end(finalHtml);
                    }
                    return;
                }
            } catch (err) {
                console.error("Error al servir index.html:", err);
            }
        }

        // 2.5 Healthcheck para monitoreo externo (UptimeRobot / Caddy)
        if (req.method === "GET" && pathname === "/healthz") {
            const mem = process.memoryUsage();
            const desconectadoLargo = !whatsappConnected && disconnectTimestamp > 0 && (Date.now() - disconnectTimestamp) > 5 * 60 * 1000;
            const status = desconectadoLargo ? "degraded" : "ok";
            res.writeHead(desconectadoLargo ? 503 : 200, { "Content-Type": "application/json; charset=utf-8" });
            res.end(JSON.stringify({
                status,
                whatsappConnected,
                lastConnectedAt: lastConnectedAt || null,
                uptimeSec: Math.floor(process.uptime()),
                rssMB: Math.round(mem.rss / 1048576),
                heapUsedMB: Math.round(mem.heapUsed / 1048576),
                activeSessions: sesiones.size,
                driveReady: Boolean(drive)
            }));
            return;
        }

        // 3. Rutas de la API (con Rate Limiting por IP)
        if (req.method === "GET" && req.url.startsWith("/api/")) {
            if (!verificarRateLimitApi(req, res)) return;
        }

        if (req.method === "GET" && req.url.startsWith("/api/certificados")) {
            try {
                const queryParam = urlObj.searchParams.get("dni") || urlObj.searchParams.get("q") || "";
                const dataCert = await buscarCertificados(drive, CERTIFICADOS_FOLDER_ID, queryParam);
                res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: dataCert.status, query: queryParam, results: dataCert.results }));
                return;
            } catch (errApi) {
                console.error("Error en API de certificados:", errApi);
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ status: "error", message: errApi.message }));
                return;
            }
        }

        if (req.method === "GET" && req.url.startsWith("/api/supervisores")) {
            try {
                const base = await obtenerSupervisores(sheets);
                const region = urlObj.searchParams.get("region");
                const nivel = urlObj.searchParams.get("nivel");
                const q = urlObj.searchParams.get("q");
                const payload = (region || nivel || q) ? filtrarSupervisores(base, { region, nivel, q }) : base;
                res.writeHead(200, { 
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "public, max-age=60"
                });
                res.end(JSON.stringify(payload));
                return;
            } catch (errSup) {
                console.error("Error en API de supervisores:", errSup);
                res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: "error", message: errSup.message }));
                return;
            }
        }

        if (req.method === "GET" && req.url.startsWith("/api/agenda")) {
            try {
                const diasParam = urlObj.searchParams.get("dias");
                const diasLimit = (diasParam !== null && diasParam !== "365" && diasParam !== "all") ? parseInt(diasParam, 10) : 365;
                const tipo = urlObj.searchParams.get("tipo") || "todos";
                const q = urlObj.searchParams.get("q") || "";

                const payload = await obtenerAgendaJSON({ diasLimit, tipo, q });
                res.writeHead(200, { 
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "public, max-age=60"
                });
                res.end(JSON.stringify(payload));
                return;
            } catch (errAgenda) {
                console.error("Error en API de agenda:", errAgenda);
                res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: "error", message: errAgenda.message }));
                return;
            }
        }

        if (req.method === "POST" && pathname === "/api/webhook/prensa") {
            if (!PRENSA_WEBHOOK_TOKEN) {
                res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: "error", message: "Webhook token not configured" }));
                return;
            }
            if (!esWebhookPrensaAutorizado(req)) {
                res.writeHead(401, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: "error", message: "Unauthorized" }));
                return;
            }

            let body = "";
            let bodyTooLarge = false;
            req.on("data", chunk => {
                if (body.length + chunk.length > 262144) {
                    bodyTooLarge = true;
                    req.destroy();
                    return;
                }
                body += chunk.toString();
            });
            req.on("end", async () => {
                if (bodyTooLarge) {
                    res.writeHead(413, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ status: "error", message: "Payload too large" }));
                    return;
                }
                try {
                    const data = JSON.parse(body || "{}");
                    const textoFinal = formatearMensajeWebhookPrensa(data);
                    if (!textoFinal) {
                        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                        res.end(JSON.stringify({ status: "error", message: "Empty message or items" }));
                        return;
                    }
                    const chunks = dividirMensajeWhatsApp(textoFinal, 3800);
                    const targetJid = data.target === "admin" ? ADMIN_NUMBER_JID : REPORTE_GROUP_JID;

                    if (data.dryRun) {
                        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                        res.end(JSON.stringify({ status: "ok", dryRun: true, chunks: chunks.length, target: targetJid }));
                        return;
                    }

                    if (!sockGlobal || !whatsappConnected) {
                        res.writeHead(503, { "Content-Type": "application/json; charset=utf-8" });
                        res.end(JSON.stringify({ status: "error", message: "WhatsApp not connected" }));
                        return;
                    }

                    for (const part of chunks) {
                        await sockGlobal.sendMessage(targetJid, { text: part });
                    }
                    logMessage("info", `[WEBHOOK PRENSA] Enviado reporte de ${data.source || "externo"} (${chunks.length} parte(s)) a ${targetJid}`, { evento: "webhook_prensa_ok" });
                    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ status: "success", sentChunks: chunks.length, target: targetJid }));
                    return;
                } catch (errWebhook) {
                    console.error("Error procesando /api/webhook/prensa:", errWebhook);
                    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
                    res.end(JSON.stringify({ status: "error", message: "Invalid request" }));
                }
            });
            return;
        }

        if (req.method === "POST" && pathname === "/send-message") {
            if (!esPeticionInternaAutorizada(req)) {
                res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
                res.end(JSON.stringify({ status: "error", message: "Forbidden" }));
                return;
            }

            let body = "";
            let bodyTooLarge = false;
            req.on("data", chunk => {
                if (body.length + chunk.length > 16384) {
                    bodyTooLarge = true;
                    req.destroy();
                    return;
                }
                body += chunk.toString();
            });
            req.on("end", async () => {
                if (bodyTooLarge) return;
                try {
                    const data = JSON.parse(body);
                    const message = data.message;
                    if (message && sockGlobal) {
                        await sockGlobal.sendMessage(ADMIN_NUMBER_JID, { text: message });
                        res.writeHead(200, { "Content-Type": "application/json" });
                        res.end(JSON.stringify({ status: "success" }));
                        return;
                    }
                } catch (e) {
                    console.error("Error processing HTTP message request:", e);
                }
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ status: "error", message: "Invalid request" }));
            });
        } else {
            // 4. Archivos estáticos y manejo 404 (el resto de rutas no listadas en lista blanca darán 404)
            servirArchivoEstatico(req, res);
        }
    });

    server.listen(PORT, "0.0.0.0", () => {
        console.log(`🚀 HTTP Server listening on http://0.0.0.0:${PORT}`);
    });
}

async function apagarLimpio(signal) {
    console.log(`\n🛑 Recibida señal ${signal}. Guardando contador, sesiones activas y cerrando base de datos...`);
    await guardarContador();
    await guardarSesionesActivas();
    if (authControl?.close) {
        await authControl.close();
    }
    process.exit(0);
}

process.on("SIGINT", () => apagarLimpio("SIGINT"));
process.on("SIGTERM", () => apagarLimpio("SIGTERM"));

iniciarBot().catch(console.error);
iniciarHttpServer();
