var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// server.ts
var import_express = __toESM(require("express"), 1);
var import_fs = __toESM(require("fs"), 1);
var import_path = __toESM(require("path"), 1);
var import_dotenv = __toESM(require("dotenv"), 1);
var import_jszip = __toESM(require("jszip"), 1);
var import_genai = require("@google/genai");
var import_vite = require("vite");
import_dotenv.default.config();
var app = (0, import_express.default)();
var PORT = 3e3;
app.use(import_express.default.json({ limit: "25mb" }));
var aiClient = null;
function getAI() {
  if (!aiClient) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set");
    }
    aiClient = new import_genai.GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
  }
  return aiClient;
}
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
var EXCLUDED_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", ".git", ".vite", ".expo"]);
var EXCLUDED_FILES = /* @__PURE__ */ new Set([
  "CONSOLIDATED_CODEBASE.txt",
  "BingoElChamo_ProyectoCompleto.zip",
  ".env",
  ".env.local"
]);
function collectProjectFiles(rootDir, currentDir = rootDir) {
  const results = [];
  const entries = import_fs.default.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = import_path.default.join(currentDir, entry.name);
    const relPath = import_path.default.relative(rootDir, fullPath).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name) || relPath === "public/assets/aistudio") continue;
      results.push(...collectProjectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      if (EXCLUDED_FILES.has(entry.name) || entry.name.endsWith(".log")) continue;
      results.push(relPath);
    }
  }
  return results.sort();
}
app.get("/api/download/codebase", (_req, res) => {
  const filePath = import_path.default.join(process.cwd(), "CONSOLIDATED_CODEBASE.txt");
  res.download(filePath, "BingoElChamo_CodigoCompleto.txt");
});
app.get("/CONSOLIDATED_CODEBASE.txt", (_req, res) => {
  const filePath = import_path.default.join(process.cwd(), "CONSOLIDATED_CODEBASE.txt");
  res.sendFile(filePath);
});
var cachedZipBuffer = null;
var zipBuildPromise = null;
async function getProjectZipBuffer(forceRebuild = false) {
  if (cachedZipBuffer && !forceRebuild) {
    return cachedZipBuffer;
  }
  if (zipBuildPromise && !forceRebuild) {
    return zipBuildPromise;
  }
  zipBuildPromise = (async () => {
    const rootDir = process.cwd();
    const files = collectProjectFiles(rootDir);
    const zip = new import_jszip.default();
    for (const relPath of files) {
      const fullPath = import_path.default.join(rootDir, relPath);
      const content = import_fs.default.readFileSync(fullPath);
      zip.file(relPath, content);
    }
    const buffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 1 }
    });
    cachedZipBuffer = buffer;
    zipBuildPromise = null;
    return buffer;
  })();
  return zipBuildPromise;
}
var handleZipDownload = async (req, res) => {
  try {
    const force = req.query.refresh === "1";
    const zipBuffer = await getProjectZipBuffer(force);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="BingoElChamo_ProyectoCompleto.zip"');
    res.setHeader("Content-Length", String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    zipBuildPromise = null;
    console.error("Error generating ZIP:", err);
    res.status(500).json({ error: "No se pudo generar el archivo ZIP", details: err?.message });
  }
};
app.get("/api/download/zip", handleZipDownload);
app.get("/BingoElChamo_ProyectoCompleto.zip", handleZipDownload);
app.get("/api/files", (_req, res) => {
  try {
    const rootDir = process.cwd();
    const files = collectProjectFiles(rootDir).map((relPath) => {
      const stat = import_fs.default.statSync(import_path.default.join(rootDir, relPath));
      return { path: relPath, size: stat.size };
    });
    res.json({ count: files.length, files });
  } catch (err) {
    res.status(500).json({ error: err?.message || "Error listing files" });
  }
});
app.get("/api/files/download", (req, res) => {
  const requested = typeof req.query.path === "string" ? req.query.path : "";
  if (!requested) {
    return res.status(400).json({ error: "Missing path parameter" });
  }
  const rootDir = import_path.default.resolve(process.cwd());
  const normalizedRel = requested.replace(/\\/g, "/").replace(/^\/+/, "");
  const allowedFiles = new Set(collectProjectFiles(rootDir));
  if (!allowedFiles.has(normalizedRel)) {
    return res.status(404).json({ error: "File not found or not accessible" });
  }
  const fullPath = import_path.default.resolve(rootDir, normalizedRel);
  if (!fullPath.startsWith(rootDir + import_path.default.sep)) {
    return res.status(403).json({ error: "Forbidden path" });
  }
  const fileName = import_path.default.basename(fullPath);
  res.download(fullPath, fileName);
});
app.get("/descargar", (_req, res) => {
  const rootDir = process.cwd();
  const files = collectProjectFiles(rootDir);
  const rowsHtml = files.map((relPath) => {
    const stat = import_fs.default.statSync(import_path.default.join(rootDir, relPath));
    const kb = (stat.size / 1024).toFixed(1);
    const encoded = encodeURIComponent(relPath);
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;border-bottom:1px solid #1e293b;">
        <div style="min-width:0;">
          <div style="font-family:monospace;font-size:13px;color:#f8fafc;word-break:break-all;">${relPath}</div>
          <div style="font-size:11px;color:#94a3b8;">${kb} KB</div>
        </div>
        <a href="/api/files/download?path=${encoded}" style="flex-shrink:0;background:#1e293b;border:1px solid #334155;color:#fde047;text-decoration:none;padding:6px 12px;border-radius:8px;font-size:12px;font-weight:700;">Descargar</a>
      </div>`;
  }).join("");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(`<!doctype html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Descargar Archivos \u2014 Bingo el Chamo Navide\xF1o</title>
</head>
<body style="margin:0;background:#020617;color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:24px;">
  <div style="max-width:860px;margin:0 auto;">
    <h1 style="margin:0 0 8px;color:#fde047;font-size:24px;">Bingo el Chamo Navide\xF1o \u2014 Descarga de Archivos</h1>
    <p style="margin:0 0 20px;color:#cbd5e1;font-size:14px;">Total de archivos actualizados: <strong>${files.length}</strong>. Cada archivo conserva su nombre y ruta exacta.</p>
    <div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:24px;">
      <a href="/api/download/zip" style="background:#f59e0b;color:#020617;text-decoration:none;padding:12px 18px;border-radius:12px;font-weight:800;font-size:14px;">\u2B07 Descargar TODOS en .ZIP (con carpetas y nombres)</a>
      <a href="/api/download/apk-html" style="background:#10b981;color:#022c22;text-decoration:none;padding:12px 18px;border-radius:12px;font-weight:800;font-size:14px;">\u{1F4F1} Descargar index.html \xFAnico (FreeWebToApk)</a>
      <a href="/api/download/codebase" style="background:#1e293b;color:#e2e8f0;border:1px solid #334155;text-decoration:none;padding:12px 18px;border-radius:12px;font-weight:700;font-size:14px;">\u{1F4C4} Descargar .TXT unificado</a>
    </div>
    <div style="background:#0f172a;border:1px solid #1e293b;border-radius:16px;overflow:hidden;">
      ${rowsHtml}
    </div>
  </div>
</body>
</html>`);
});
app.get("/api/download/apk-html", (_req, res) => {
  const filePath = import_path.default.join(process.cwd(), "dist", "index.html");
  res.download(filePath, "index.html");
});
var presenceStore = /* @__PURE__ */ new Map();
app.get("/api/presence", (_req, res) => {
  res.json(Array.from(presenceStore.values()));
});
app.post("/api/presence/heartbeat", (req, res) => {
  const { email, name, avatar, isOnline = true, role = "PLAYER" } = req.body;
  if (!email) {
    return res.status(400).json({ error: "Missing email" });
  }
  const cleanEmail = email.toLowerCase().trim();
  const existing = presenceStore.get(cleanEmail);
  const updated = {
    email: cleanEmail,
    name: name || existing?.name || cleanEmail.split("@")[0],
    avatar: avatar || existing?.avatar || "\u{1F464}",
    lastActiveAt: Date.now(),
    isOnline: isOnline === true,
    role: role || existing?.role || "PLAYER"
  };
  presenceStore.set(cleanEmail, updated);
  res.json({ success: true, presence: updated });
});
app.post("/api/presence/disconnect", (req, res) => {
  const { email } = req.body;
  if (!email) {
    return res.status(400).json({ error: "Missing email" });
  }
  const cleanEmail = email.toLowerCase().trim();
  const existing = presenceStore.get(cleanEmail);
  if (existing) {
    existing.isOnline = false;
    existing.lastActiveAt = Date.now();
    presenceStore.set(cleanEmail, existing);
  }
  res.json({ success: true });
});
var chatStore = [
  {
    id: "msg-welcome-1",
    senderEmail: "admin@bingoelchamo.com",
    senderName: "Bingo el Chamo Oficial",
    senderAvatar: "\u{1F451}",
    role: "ADMIN",
    text: "\xA1Bienvenidos al Chat en Vivo de jugadores! Que disfruten las partidas y canten muchos Bingos.",
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    badge: "Administrador"
  }
];
function getLatestSundayMidnight(now = /* @__PURE__ */ new Date()) {
  const d = new Date(now);
  const day = d.getDay();
  d.setDate(d.getDate() - day);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function purgeSundayChatMessages() {
  const cutoff = getLatestSundayMidnight();
  const filtered = chatStore.filter((msg) => {
    if (msg.role === "ADMIN" && msg.id.startsWith("msg-welcome")) {
      return true;
    }
    const msgTime = new Date(msg.timestamp).getTime();
    return !isNaN(msgTime) && msgTime >= cutoff;
  });
  if (filtered.length !== chatStore.length) {
    chatStore.length = 0;
    if (filtered.length === 0) {
      chatStore.push({
        id: `msg-welcome-${Date.now()}`,
        senderEmail: "admin@bingoelchamo.com",
        senderName: "Bingo el Chamo Oficial",
        senderAvatar: "\u{1F451}",
        role: "ADMIN",
        text: "\xA1Chat semanal reiniciado! Los mensajes de los usuarios se borran autom\xE1ticamente los domingos a las 00:00 AM en tiempo real.",
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        badge: "Administrador"
      });
    } else {
      chatStore.push(...filtered);
    }
  }
}
purgeSundayChatMessages();
setInterval(purgeSundayChatMessages, 2e3);
app.get("/api/chat", (_req, res) => {
  purgeSundayChatMessages();
  res.json(chatStore);
});
app.post("/api/chat", (req, res) => {
  purgeSundayChatMessages();
  const { senderEmail, senderName, senderAvatar, role = "PLAYER", text, badge } = req.body;
  if (!text || typeof text !== "string" || !text.trim()) {
    return res.status(400).json({ error: "Message text cannot be empty" });
  }
  const cleanEmail = (senderEmail || "anonimo@bingo.com").toLowerCase().trim();
  const newMsg = {
    id: `msg-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
    senderEmail: cleanEmail,
    senderName: senderName || cleanEmail.split("@")[0],
    senderAvatar: senderAvatar || "\u{1F464}",
    role,
    text: text.trim().slice(0, 300),
    // Max 300 chars per message
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    badge: badge || void 0
  };
  chatStore.push(newMsg);
  if (chatStore.length > 150) {
    chatStore.splice(0, chatStore.length - 150);
  }
  presenceStore.set(cleanEmail, {
    email: cleanEmail,
    name: senderName || cleanEmail.split("@")[0],
    avatar: senderAvatar || "\u{1F464}",
    lastActiveAt: Date.now(),
    isOnline: true,
    role
  });
  res.json({ success: true, message: newMsg, messages: chatStore });
});
app.post("/api/receipt/analyze", async (req, res) => {
  try {
    const { imageBase64, mimeType = "image/jpeg" } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: "Missing imageBase64" });
    }
    const ai = getAI();
    const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, "");
    const promptText = `
You are an expert banking receipt OCR validator for Venezuelan banking transactions (Pago M\xF3vil, transferencias bancarias como Banesco, Mercantil, BDV, Bancamiga, Provincial, etc.).
Carefully inspect this payment voucher/capture image.
Extract:
- amount: The monetary amount transferred in VES (number only). CRITICAL: In Venezuelan bank receipts, decimals use comma (e.g. "Bs. 500,00" = 500 VES, "Bs. 75,00" = 75 VES). Do NOT confuse phone numbers (e.g. 0414-75...), dates, or transaction reference numbers with the amount. If the amount is ambiguous, default to 0.
- reference: The transaction reference number / comprobante (string of digits).
- bank: The name of the bank (e.g. "Banesco", "Banco de Venezuela", "Mercantil", "Bancamiga").
- date: Date or timestamp on receipt if visible.
- phoneOrId: Recipient or sender phone or national ID (C\xE9dula) if visible.
- isValidReceipt: boolean indicating if this looks like a genuine bank receipt or transfer capture.
- notes: short summary in Spanish.
`;
    const response = await ai.models.generateContent({
      model: "gemini-3.8-flash",
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: cleanBase64
            }
          },
          {
            text: promptText
          }
        ]
      },
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: import_genai.Type.OBJECT,
          properties: {
            amount: { type: import_genai.Type.NUMBER },
            reference: { type: import_genai.Type.STRING },
            bank: { type: import_genai.Type.STRING },
            date: { type: import_genai.Type.STRING },
            phoneOrId: { type: import_genai.Type.STRING },
            isValidReceipt: { type: import_genai.Type.BOOLEAN },
            notes: { type: import_genai.Type.STRING }
          },
          required: ["amount", "reference", "bank", "isValidReceipt", "notes"]
        }
      }
    });
    const responseText = response.text || "{}";
    const data = JSON.parse(responseText);
    res.json(data);
  } catch (error) {
    console.error("Error analyzing receipt:", error);
    res.status(500).json({
      error: "Failed to analyze receipt",
      details: error?.message || String(error)
    });
  }
});
var activeWinnerAnnouncement = null;
app.get("/api/game/winner", (_req, res) => {
  res.json({ announcement: activeWinnerAnnouncement });
});
app.post("/api/game/winner", (req, res) => {
  activeWinnerAnnouncement = req.body;
  res.json({ success: true, announcement: activeWinnerAnnouncement });
});
app.delete("/api/game/winner", (_req, res) => {
  activeWinnerAnnouncement = null;
  res.json({ success: true });
});
var gameTimerState = {
  remainingSeconds: 1800,
  configuredDuration: 1800,
  isPaused: false,
  targetTimestamp: Date.now() + 1800 * 1e3,
  lastUpdated: Date.now(),
  gameRound: 1
};
var tombolaState = {
  drawnBalls: [],
  currentBall: null,
  autoMode: false,
  isGameCompleted: false,
  drawIntervalSeconds: 4,
  lastUpdated: Date.now(),
  gameId: `game-${Date.now()}`
};
app.get("/api/game/timer", (_req, res) => {
  const now = Date.now();
  if (!gameTimerState.isPaused && gameTimerState.targetTimestamp) {
    const diff = Math.max(0, Math.ceil((gameTimerState.targetTimestamp - now) / 1e3));
    gameTimerState.remainingSeconds = diff;
  }
  res.json({
    ...gameTimerState,
    serverTime: now
  });
});
app.post("/api/game/timer", (req, res) => {
  const { remainingSeconds, configuredDuration, isPaused, gameRound } = req.body || {};
  const now = Date.now();
  if (typeof configuredDuration === "number" && configuredDuration > 0) {
    gameTimerState.configuredDuration = Math.min(86400, Math.max(5, Math.round(configuredDuration)));
  }
  if (typeof isPaused === "boolean") {
    gameTimerState.isPaused = isPaused;
    if (isPaused) {
      if (gameTimerState.targetTimestamp) {
        const diff = Math.max(0, Math.ceil((gameTimerState.targetTimestamp - now) / 1e3));
        gameTimerState.remainingSeconds = diff;
      }
    } else {
      gameTimerState.targetTimestamp = now + gameTimerState.remainingSeconds * 1e3;
    }
  }
  if (typeof remainingSeconds === "number") {
    const safeRemaining = Math.max(0, Math.round(remainingSeconds));
    gameTimerState.remainingSeconds = safeRemaining;
    if (!gameTimerState.isPaused) {
      gameTimerState.targetTimestamp = now + safeRemaining * 1e3;
    }
  } else if (!gameTimerState.isPaused && !isPaused) {
    gameTimerState.targetTimestamp = now + gameTimerState.remainingSeconds * 1e3;
  }
  if (typeof gameRound === "number") {
    gameTimerState.gameRound = gameRound;
  }
  gameTimerState.lastUpdated = now;
  res.json({ success: true, timer: { ...gameTimerState, serverTime: now } });
});
app.get("/api/game/tombola", (_req, res) => {
  res.json(tombolaState);
});
app.post("/api/game/tombola", (req, res) => {
  const { drawnBalls, currentBall, autoMode, isGameCompleted, drawIntervalSeconds, gameId } = req.body || {};
  if (Array.isArray(drawnBalls)) {
    tombolaState.drawnBalls = drawnBalls;
  }
  if (currentBall !== void 0) {
    tombolaState.currentBall = currentBall;
  }
  if (typeof autoMode === "boolean") {
    tombolaState.autoMode = autoMode;
  }
  if (typeof isGameCompleted === "boolean") {
    tombolaState.isGameCompleted = isGameCompleted;
  }
  if (typeof drawIntervalSeconds === "number") {
    tombolaState.drawIntervalSeconds = drawIntervalSeconds;
  }
  if (typeof gameId === "string" && gameId) {
    tombolaState.gameId = gameId;
  }
  tombolaState.lastUpdated = Date.now();
  res.json({ success: true, tombola: tombolaState });
});
app.delete("/api/game/tombola", (_req, res) => {
  tombolaState = {
    drawnBalls: [],
    currentBall: null,
    autoMode: false,
    isGameCompleted: false,
    drawIntervalSeconds: tombolaState.drawIntervalSeconds,
    lastUpdated: Date.now(),
    gameId: `game-${Date.now()}`
  };
  res.json({ success: true, tombola: tombolaState });
});
var torneoBilletalState = {
  isEnabled: false,
  // Default cerrado para usuarios hasta que el administrador lo active
  title: "Gran Torneo Billetal - Bingo el Chamo",
  prizeVES: 15e3,
  entryFeeVES: 100,
  scheduledTime: "S\xE1bado Especial 8:00 PM (Hora VE)",
  rulesDescription: "Modalidad Cart\xF3n Lleno de Alta Premiaci\xF3n. Pozo garantizado en Bol\xEDvares. Solo jugadores con saldo verificado.",
  minPlayers: 5,
  maxPlayers: 100,
  registeredCount: 0,
  registeredUsers: [],
  lastUpdated: Date.now(),
  adminNote: "Inscripciones y acceso gestionados directamente por el Administrador Oficial."
};
app.get("/api/torneo", (_req, res) => {
  res.json(torneoBilletalState);
});
app.post("/api/torneo", (req, res) => {
  torneoBilletalState = {
    ...torneoBilletalState,
    ...req.body,
    lastUpdated: Date.now()
  };
  res.json({ success: true, torneo: torneoBilletalState });
});
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await (0, import_vite.createServer)({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distPath = import_path.default.join(process.cwd(), "dist");
    app.use(import_express.default.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(import_path.default.join(distPath, "index.html"));
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Bingo el Chamo Server running on http://0.0.0.0:${PORT}`);
    getProjectZipBuffer().catch((err) => {
      console.warn("ZIP pre-warm notice:", err);
    });
  });
}
startServer();
//# sourceMappingURL=server.cjs.map
