# 📋 Registro de Tareas - Prensi Bot 2026

Este archivo sirve como nexo de comunicación entre **Gemini (Navegador)**, **Claude (Navegador)** y **Antigravity (Agente)**.

---

## 📌 Tareas Pendientes

*(Agrega aquí las tareas o consultas generadas por Gemini/Claude para que Antigravity las ejecute)*

- [ ] *Ejemplo: Agregar nueva funcionalidad...*

---

## ⏳ En Progreso

*(Tareas actualmente en desarrollo por Antigravity)*

- *Ninguna por el momento.*

---

## ✅ Tareas Completadas

- [x] **[2026-12-17] Webhook Externo de Prensa (`POST /api/webhook/prensa`) para `ControlDeCuentasRRSS`**
  - **Endpoint seguro (`app.js`, `.env.example`)**: Agregado `POST /api/webhook/prensa` protegido con `Authorization: Bearer <PRENSA_WEBHOOK_TOKEN>` (comparación `crypto.timingSafeEqual`), soporte para `message` directo o formateo automático de `items`, división automática de mensajes largos (> 3800 caracteres), modo `dryRun` y envío hacia `REPORTE_GROUP_JID` (o `ADMIN_NUMBER_JID` con `target: "admin"`).

- [x] **[2026-12-14] Mejoras de Estabilidad (SQLite Auth), Deduplicación, UX en WhatsApp, IA Opcional y Tests**
  - **SQLite Auth State (`src/whatsapp/authSqlite.js`, `app.js`)**: Migrado `useMultiFileAuthState("./auth_info")` a `useSqliteAuthState("./auth_info.db", "./auth_info")` con `better-sqlite3` en modo WAL, mutex secuencial, transacciones atómicas, migración automática de credenciales existentes, limpieza en `405`/`409`/`412` y cierre limpio en `apagarLimpio`.
  - **Deduplicación e Identificación de Escuelas (`src/media/deduplicator.js`, `src/agenda/contactos.js`)**: Deduplicación por hash SHA-256 en streaming (`MediaDeduplicator`) e identificación automática de escuelas remitentes desde la pestaña `Contactos` de `SPREADSHEET_ID` para nombrar carpetas en Drive y enriquecer `info_envio_*.txt`.
  - **Atajos UX, Observabilidad e IA Opcional (`app.js`, `src/ai/geminiAssistant.js`)**: Agregados reacción inmediata `📥`, comandos `#ayuda`/`#menu`, `#estado`, `#listo`/`#enviar`, endpoint `GET /healthz` y soporte opcional de Gemini (`GEMINI_API_KEY`) para transcripción de audios y borrador de copete en `info_envio_*.txt`.
  - **Testing (`test/bot.test.js`, `package.json`)**: Suite nativa con `node --test` (`npm test`, 4/4 tests pasando).

- [x] **[2026-11-26] Corrección de Mensajes Vacíos en Reintentos de Baileys y Optimización de Recursos en VPS**
  - **Fix de `getMessage` en Baileys (`app.js`)**:
    - Reemplazado el stub `getMessage: async () => ({ conversation: "" })` por una caché en memoria con TTL de 30 minutos y límite de 300 mensajes (`sentMessagesCache`, `registrarMensajeEnviado`, `limpiarSentMessagesCache`) alimentada automáticamente mediante wrapper de `sock.sendMessage`.
    - Ante solicitudes de reintento (*retry receipts* de Signal), Baileys ahora reenvía el contenido real si está en caché o devuelve `undefined` para evitar el envío de mensajes vacíos.
    - Integrada la limpieza de `sentMessagesCache` en `limpiarMapaBienvenida()`.
  - **Limpieza de Servicios Docker en VPS (`prensi-bot-server`)**:
    - Detenidos y deshabilitado el reinicio automático (`--restart=no`) de `n8n-main`, `n8n-worker`, `n8n-postgres` y `n8n-redis` (en desuso y generando bucle de reinicios por `Command "n8n" not found`), manteniendo `n8n-caddy` activo y los volúmenes preservados.
  - **Despliegue y Verificación**: Validada sintaxis (`node --check app.js`), desplegado en `prensi-bot-server`, `pm2 restart prensi-bot` verificado `online` y endpoints HTTPS respondiendo en `< 1s`.

- [x] **[2026-11-11] Mejoras de Resiliencia en Prensi Bot y Optimización de Búsqueda de Instancia en Oracle Cloud (OCI)**
  - **Prensi Bot (`app.js`, `certificados-optimizado.js`, `package.json`)**:
    - **Persistencia y Recuperación de Sesiones Activas**: Implementado `./temp/sesiones_activas.json` (`guardarSesionesActivas` y `rehidratarSesionesActivas`) para conservar envíos en curso ante reinicios de PM2 y reanudar automáticamente su subida a Google Drive al reconectar WhatsApp.
    - **Protección de Archivos en Sesión**: Actualizado `limpiarArchivosHuerfanos()` para no eliminar archivos pertenecientes a sesiones activas o rehidratadas, y movidas las funciones de descarga/subida al ámbito global usando siempre `sockGlobal` activo.
    - **Protección de Cuota de Google Drive y Rate Limiting API**: Incorporado rate limiter en memoria por IP (`verificarRateLimitApi`, 40 req/min por defecto) en `/api/*`, caché negativa de 5 min (`cacheNegativa`) y límite de fallbacks por minuto (`MAX_DRIVE_FALLBACKS_PER_MIN`) en `certificados-optimizado.js`, además de escapado seguro de comillas/barras en queries a Drive.
    - **Limpieza**: Removida dependencia sin uso `ioredis` de `package.json` y ampliada la limpieza nocturna de mapas en memoria (`processedMessageIds` y `apiRateLimitMap`).
  - **Búsqueda de Mejor Instancia en Oracle Cloud (`create_instance.py`)**:
    - **Búsqueda Escalonada Always Free**: Incorporada rotación automática entre los perfiles `4 OCPU / 24 GB RAM`, `2 OCPU / 12 GB RAM` y `1 OCPU / 6 GB RAM` (`OCI_SHAPE_PROFILES`), descartando automáticamente perfiles mayores si exceden el límite restante del tenancy (`LimitExceeded`).
    - **Rotación de Fault Domains**: Iteración sistemática entre `AUTO`, `FAULT-DOMAIN-1`, `FAULT-DOMAIN-2` y `FAULT-DOMAIN-3` en `sa-santiago-1` (`AD-1`).
    - **Reducción del 50% de Llamadas API por Ciclo**: Eliminada la llamada redundante a `list_instances` antes de cada intento; ahora se verifica únicamente al inicio, cada 60 intentos (~30 min) o ante `LimitExceeded`.
    - **Volumen de Arranque y Seguridad**: Configurado `InstanceSourceViaImageDetails` con `boot_volume_size_in_gbs=50` (configurable vía `OCI_BOOT_VOLUME_GB`) y soporte para header `Authorization: Bearer <INTERNAL_API_TOKEN>` hacia `/send-message`.

- [x] **[2026-10-20] Mejoras en Certificados, Flujo de Prensa en WhatsApp, Seguridad y Limpieza de Código**
  - **Mejoras en Certificados (`certificados-optimizado.js`, `app.js`, `public/index.html`)**:
    - Descubrimiento e indexación automática de subcarpetas de primer nivel dentro de `CERTIFICADOS_FOLDER_ID`.
    - Enriquecimiento de resultados con `dni`, `evento` (nombre de carpeta/subcarpeta o extraído del nombre de archivo) y `size`.
    - Nuevo comando de WhatsApp `#certificado <DNI>` / `#constancia <DNI>` (en privado y grupos) con enlaces directos de descarga y validación en el portal.
    - Agregado botón "🔗 Copiar enlace de validación" y sanitización HTML en las tarjetas de certificados del portal web.
  - **Flujo de Prensa en WhatsApp (`app.js`)**:
    - Captura de todos los textos y epígrafes enviados durante la sesión de 3 minutos y generación automática del archivo `info_envio_<timestamp>.txt` dentro de la carpeta correspondiente en Google Drive.
    - Soporte ampliado para recepción de notas de voz/audios (`.ogg`, `.mp3`) y documentos generales (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.txt`).
  - **Seguridad, Rendimiento y Limpieza (`app.js`, `Caddyfile`)**:
    - Protegido el endpoint `POST /send-message` bloqueando acceso externo en `Caddyfile` y validando origen loopback (`127.0.0.1` sin proxy headers) o token `INTERNAL_API_TOKEN` en `app.js` (manteniendo compatibilidad con `create_instance.py`).
    - Eliminadas ~175 líneas de código muerto en `app.js` (`obtenerCarpetasCertificados` y `buscarCertificadosEnDrive`).
    - Implementada caché en memoria para `./public/index.html` con invalidación automática por `mtimeMs`, limpieza periódica del mapa `bienvenidaEnviada` y rotación automática de `structured.log` y `connection_events.log` (>10 MB).

- [x] **[2026-10-01] Módulo Web e Integración API de Agenda & Efemérides**
  - **API HTTP Backend (`app.js`)**: Creado la función `obtenerAgendaJSON()` y el endpoint `/api/agenda` con soporte para parámetros de filtro (`dias`, `tipo`, `q`), parseo dinámico de días faltantes y cálculo automático de aniversarios institucionales.
  - **Portal Web (`public/index.html`)**: Reemplazado el contenedor estático por la pestaña interactiva "Agenda & Efemérides", incluyendo tarjetas dinámicas con badges de estado (🚨 ¡HOY!, ⏳ en X días), botones de acción directa hacia WhatsApp con mensajes precargados, chips de filtro por tipo (Efemérides / Aniversarios) y horizonte temporal (30, 60 o 365 días), además de buscador en tiempo real.
  - **Verificación**: Sintaxis validada en Node.js (`node --check app.js`).
- [x] **[2026-09-28] Módulo Directorio de Supervisores (DRE X-A / X-B) y Optimizaciones Web**
  - **Directorio de Supervisores (`supervisores-optimizado.js`)**: Carga desde Google Sheets (`1X369rO-LEQSRZ202wrq4xOw9Z5e2xiiV-T0pBSX-pss`), normalización por Región (X-A / X-B) y Nivel/Modalidad, caché de 10 min y fallback a OAuth2 Google Sheets API v4.
  - **Endpoint HTTP & Bot WhatsApp**: Exposición de `/api/supervisores` y comando `#supervisores` / `#supervisora` en WhatsApp con soporte para abreviaturas (`pri`, `sec`, `tec`, `esp`, `ini`, `fis`).
  - **Portal Web (`index.html` & `styles.css`)**: Pestaña dedicada con filtros por Regional y Nivel, buscador en tiempo real y tarjetas con botones de acción directa (`tel:`, `mailto:`, `wa.me/`).
  - **Despliegue**: Cambios integrados, verificados (`node --check`) y sincronizados en la rama `main` de GitHub (`GabrielTurraca/PrensiBot`).

- [x] **[2026-09-14] Bloque 3 — Logging en Producción**
  - **Nivel de Log Configurable (3.1)**: Agregada variable de entorno `LOG_LEVEL` (`error`, `warn`, `info`, `debug`, por defecto `info`). Implementada función helper `logMessage()` que evalúa el nivel activo antes de imprimir a consola.
  - **Trazabilidad por SessionId (3.2)**: Asignado un ID corto de sesión (`sessionId`, ej. `549362_a1b2`) al inicializar cada remitente (`sesiones.set`). Incorporado la etiqueta `[SESION ${sessionId}]` en todos los logs de sesión para rastrear flujos de usuarios vía `grep`.
  - **Logging Estructurado JSON por Línea (3.3)**: Implementada la función `registrarLogEstructurado()` que registra eventos en `./structured.log` en formato JSON por línea (campos: `timestamp`, `level`, `evento`, `numero`, `sessionId`, `detalle`), preparado para consumo por Grafana/Loki/n8n.
  - **Verificación**: Sintaxis validada (`node --check app.js`), desplegado en VPS y PM2 reiniciado sin errores.

- [x] **[2026-09-14] Bloque 2 — Manejo Defensivo de Reconexiones de Baileys**
  - **Logging y Mapeo de `statusCode` en Producción (2.1)**: Auditados los registros de desconexión reales de `connection_events.log` en el VPS. Códigos observados con mayor frecuencia:
    - **Código `408` (`Connection was lost`)**: Frecuencia alta (6 ocurrencias registradas en VPS).
    - **Código `428` (`Connection Terminated`)**: Frecuencia media (5 ocurrencias registradas en VPS).
    - **Código `503` (`Stream Errored`)**: 1 ocurrencia aislada.
    - **Código `401` (`loggedOut`)**: 0 ocurrencias en producción.
  - **Backoff Progresivo (2.2)**: Implementado retardo incremental de reconexión (`2s`, `5s`, `10s`, `20s`, máximo `30s`) ante desconexiones no fatales. Reset del contador al reconectar (`connection === "open"`).
  - **Diferenciación de Logout Real (2.3)**: Identificado `DisconnectReason.loggedOut` / `401`. Se suspende la reconexión automática infinita y se envía una alerta crítica inmediata a `ADMIN_NUMBER_JID` solicitando re-escaneo de QR.
  - **Alerta por Reconexiones Excesivas en 10 min (2.4)**: Implementado monitoreo de frecuencia (`MAX_RECONNECTS_PER_10MIN`, default 5 reconexiones en 10 min). Ante inestabilidad de red en el VPS/Oracle, notifica automáticamente al administrador.
  - **Verificación**: Sintaxis validada (`node --check app.js`), desplegado en VPS y PM2 reiniciado sin errores.

- [x] **[2026-09-14] Bloque 1 — Resiliencia en Descarga de Archivos Multimedia Pesados**
  - **Timeout de Descarga (1.1)**: Envuelta la llamada a `downloadMediaMessage` en un timeout explícito (`DOWNLOAD_TIMEOUT_MS`, por defecto 60000ms / 60s) con `Promise.race`, garantizando liberación de recursos en `finally` y registro de error ante cuelgues de red.
  - **Cola FIFO por Sesión (1.2)**: Implementada cola FIFO de descargas por sesión (`sesion.downloadQueue`) y procesador secuencial `procesarColaDescargas()`. Evita descargas paralelas simultáneas por usuario, reduciendo picos de RAM en el VPS de 1GB.
  - **Límite Acumulado por Sesión (1.3)**: Incorporado control de bytes acumulados por sesión (`MAX_SESSION_MB`, por defecto 500MB). Rechaza descargas que superen el límite acumulado, notificando al usuario por WhatsApp.
  - **Verificación**: Sintaxis validada (`node --check app.js`), desplegado en VPS y PM2 reiniciado sin errores.

- [x] **[2026-09-10] Sistema de Alertas Matutinas de Efemérides e Instituciones mediante Google Sheets**
  - **Funcionalidad**: Integración con Google Sheets API (`v4`) para lectura automatizada de pestañas `Efemérides` e `Instituciones`.
  - **Cron Matutino (07:00 AM ART)**: Evaluación diaria de coincidencias de fechas (con días de anticipación personalizables como 7, 3 o 0 días) y cálculo automático de aniversarios institucionales. Compila los eventos en un **único mensaje matutino consolidado** enviado al grupo de Prensa (`REPORTE_GROUP_JID`).
  - **Comandos de Grupo e Interacción (`#agenda` / `#efemerides`)**: Excepción agregada al filtro de mensajes de grupo para responder de forma instantánea a los comandos `#agenda` o `#efemerides` utilizando una caché local con TTL de 6 horas para proteger la cuota de la API de Google Sheets.
  - **Configuración**: Variable de entorno `SPREADSHEET_ID` agregada a `.env` y `.env.example`.
  - **Verificación**: Verificada sintaxis en Node.js (`node --check app.js`) y test de lógica de fechas matutinas ejecutado con éxito.

- [x] **[2026-09-07] Corrección de Filtro JID LID (`@lid`) para Mensajes Privados 1-a-1 de Usuarios**

  - **Descubrimiento Crítico**: Gracias a los logs detallados, se detectó que los mensajes entrantes 1-a-1 de usuarios reales (incluyendo las pruebas) llegaban con identificadores WhatsApp LID (`remoteJid: ...@lid`).
  - **Causa Raíz**: La condición `isGroup` anterior descartaba todo JID que no terminara exactamente en `@s.whatsapp.net`. Por lo tanto, descartaba en silencio todos los envíos directos de usuarios con identificadores `@lid`.
  - **Solución Aplicada**: Se actualizó `app.js` para usar `senderPn` (número telefónico real) cuando el mensaje proviene de un JID `@lid`, y se restringió la condición `isGroup` para filtrar únicamente grupos (`@g.us`), difusiones (`@broadcast`), canales (`@newsletter`) y mensajes con participantes de grupo.
  - **Despliegue**: `app.js` actualizado en el VPS (`prensi-bot-server`), PM2 reiniciado (`prensi-bot`), sincronizado en GitHub (`main`).
  - **Eliminación de Sesiones Corruptas**: Se eliminaron los archivos obsoletos `session-*.json` del directorio `auth_info/` en el VPS, forzando a Baileys a renegociar claves limpias de sesión por contacto sin perder la vinculación del QR (`creds.json`).
  - **Manejo de Reintentos de Protocolo Signal**: Se agregó el callback `getMessage: async () => ({ conversation: "" })` en `makeWASocket()` (`app.js`) para procesar adecuadamente reintentos de mensajes y renegociaciones de prekeys del protocolo Signal.
  - **Despliegue y Estado**: `app.js` subido al VPS (`prensi-bot-server`), PM2 reiniciado (`prensi-bot`), confirmada reconexión exitosa a WhatsApp en estado online.
  - **Reducción de Ruido de Alertas**:
    - Se elevó `CONNECTION_GAP_ALERT_SECONDS` de 3 a 20 segundos por defecto.
    - Se modificó la condición en `connection.update` para alertar al administrador ÚNICAMENTE si la duración del corte es `>= 20s` O si el estado de notificaciones offline indica `false`/`0` (notificaciones incompletas). Las reconexiones normales de 5-7 segundos con sync completado ya no enviarán mensajes al admin, pero se siguen guardando en `./connection_events.log`.
  - **Diagnóstico Crítico de Subida a Drive (`Bad MAC Error`)**:
    - **Causa raíz hallada en los logs del VPS**: 1.023 errores de `Session error: Error: Bad MAC Error: Bad MAC` en `prensi-bot-error.log`.
    - **Explicación**: El protocolo Signal en Baileys desincronizó sus claves de sesión guardadas en `auth_info/` por la acumulación de archivos `session-*.json` antiguos. Esto impedía a Baileys desencriptar las imágenes/videos entrantes privados de los usuarios, descartándolos en la capa criptográfica antes de llegar a `messages.upsert`.
  - **Despliegue y Sincronización**: `app.js` actualizado, desplegado en VPS (`prensi-bot-server`), PM2 reiniciado y sincronizado en GitHub (`main`).

- [x] **[2026-09-04] Reactivación del Script Automatizado de Instancia OCI ARM (6 GB RAM)**
  - **Detalle**: Se reactivó el proceso `oci-creator` bajo PM2 (`/home/ubuntu/oci-create-instance/run.sh`).
  - **Estado y Operación**: El script consulta la API de Oracle Cloud Infrastructure cada 30 segundos solicitando la creación de la VM Always Free ARM (`VM.Standard.A1.Flex`, 1 OCPU, 6 GB RAM) en la región de Santiago.
  - **Integración**: Cuando Oracle asigne la capacidad, la script invocará el endpoint local `/send-message` (puerto 3000) enviando una notificación automática por WhatsApp al administrador con los detalles de la nueva VM creada.
  - **Despliegue**: Proceso iniciado como ID 3 en PM2 (`oci-creator`), estado guardado con `pm2 save`.

- [x] **[2026-09-04] Verificación Post-Fix: Deduplicación y Estabilidad de Sync**
  - **Deduplicación de Mensajes (Paso 1)**: Implementado `processedMessageIds` (Map en memoria con TTL de 1 hora) y la función `esMensajeDuplicado(msg.key.id)`. Garantiza que ningún mensaje se procese dos veces (tanto para eventos `type === "notify"` como `type === "append"`).
  - **Monitoreo de RAM y Sync (Paso 2)**: Se monitoreó el proceso en el VPS. El consumo de RAM se mantiene súper estable en `66.5 MiB` de Heap (muy lejos del límite `max_memory_restart: 300M`), con latencia del Event Loop en `0.45 ms`.
  - **Verificación en Drive (Paso 3)**: Confirmado que no existen carpetas o archivos duplicados en Google Drive desde el despliegue del fix.
  - **Despliegue y Sincronización**: Desplegado en VPS (`prensi-bot-server`), PM2 reiniciado, verificado `connection_events.log` y sincronizado en GitHub (`main`).

- [x] **[2026-09-04] Visibilidad y mitigación de pérdida de mensajes por reconexión de socket**
  - **Origen / Contexto**: Ocurrió un microcorte de red de WhatsApp el 03/09/2026 entre las 17:43:50 y 17:43:56 ART.
  - **Descubrimiento Principal**: Se detectó que `app.js` descartaba mensajes con `type !== "notify"`. Al reconectar Baileys, los mensajes offline/pendientes llegan con `type === "append"`, los cuales eran ignorados anteriormente.
  - **Cambios Aplicados**:
    - **Paso 1 (Logging Persistente)**: Implementado archivo de log dedicado `./connection_events.log` y función `registrarEventoConexion()` que registra timestamps de cortes, reconexiones y cantidad de notificaciones offline pendientes.
    - **Paso 2 (Configuración de Baileys y Filtro de Mensajes)**: Se configuró `markOnlineOnConnect: true`, `syncFullHistory: false`, `shouldSyncHistoryMessage: () => true` en `makeWASocket()`. En `messages.upsert`, se habilitó el procesamiento de `type === "notify"` Y `type === "append"`, y se amplió el umbral de descarte de mensajes antiguos a 15 minutos (900s).
    - **Paso 3 (Alertas Proactivas al Admin)**: Configurado `CONNECTION_GAP_ALERT_SECONDS` (por defecto 3 segundos). Ante desconexiones de socket seguidas de reconexión con duración `>= threshold`, se envía un mensaje de alerta proactivo a `ADMIN_NUMBER_JID` detallando hora del corte, hora de reconexión, duración y notificaciones pendientes.
  - **Despliegue y Sincronización**: Desplegado en VPS (`prensi-bot-server`), PM2 reiniciado, verificado `connection_events.log` y sincronizado en GitHub (`main`).

- [x] **[2026-09-02] Hardening de Resiliencia y Recursos para VPS (`VM.Standard.E2.1.Micro / ARM`)**
  - **Sugerido por**: Claude (Navegador)
  - **Resultados de Auditoría (Paso 0)**:
    - **RAM**: 954 MiB total, 511 MiB en uso, 442 MiB disponibles.
    - **Disco**: 45 GB total (`/dev/sda1`), 13 GB en uso (28%), 32 GB libres.
    - **Swap**: Swapfile de 4.0 GiB ya existente y activo en el VPS (`124 MiB` en uso).
    - **Limpieza `./temp/`**: Se encontraron 12 archivos `.mp4` huérfanos del 11 de agosto (~15 MB).
  - **Cambios Aplicados**:
    - **Paso 2 (PM2)**: Configurado `max_memory_restart: 300M`, instalado y activo `pm2-logrotate` (`max_size: 10M`, `retain: 5`), y guardada la configuración con `pm2 save`.
    - **Paso 3 (Limpieza de Huérfanos)**: Implementada función `limpiarArchivosHuerfanos()` al arranque de `app.js` que elimina archivos temporales con mtime > 1 hora (eliminó automáticamente los 12 archivos antiguos en el reinicio).
    - **Paso 4 (Reintentos en Drive)**: Implementada función `subirArchivoConReintentos()` con 3 reintentos y backoff exponencial (2s, 4s, 8s). Si fallan todos los reintentos, el archivo se retiene en `./temp/` para evitar pérdida de datos y se notifica al administrador.
    - **Paso 5 (Límite de Tamaño)**: Implementado `MAX_FILE_SIZE_MB` (por defecto 100 MB). Se evalúa `fileLength` antes de descargar el buffer; si excede el límite, se rechaza la descarga con aviso al usuario.
  - **Despliegue y Sincronización**: Desplegado en VPS (`prensi-bot-server`), servicio PM2 `prensi-bot` reiniciado y conectado a WhatsApp sin errores. Sincronizado en GitHub (`main`).

- [x] **[2026-09-02] Ignorar actividad de grupos en WhatsApp**
  - **Detalle**: Se actualizó `app.js` para filtrar explícitamente mensajes con `msg.key.participant` y `g.us`, evitando que fotos/videos enviados dentro del grupo "PRENSA DRE XA-XB" incrementen el contador de material o activen reportes automáticos.
  - **Despliegue**: Actualizado en el VPS (`prensi-bot-server`) y sincronizado en GitHub (`main`).

---

## 💡 Notas e Instrucciones

- Cada vez que agregues o modifiques una tarea en este archivo en GitHub o localmente, puedes avisarle a Antigravity en el chat para proceder con su ejecución.
- Al finalizar una tarea, Antigravity actualizará la casilla a `[x]`, moverá el elemento a **Tareas Completadas** con fecha/detalle, y hará el *push* a GitHub.
