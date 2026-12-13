/**
 * Zero-dependency Node.js HTTP Static, Media Auto-Discovery, HTTP 206 Range,
 * SSE + RFC 6455 WebSocket Sync & Hybrid Multi-Monitor Kiosk Server.
 */

import http from "node:http";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { CUES, IDLE_CEILING_VIDEO } from "./public/js/catalog.js";

const AUDIO_EXTENSIONS = [".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".m4v"];
const MAX_SYNC_BODY_BYTES = 32768;

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD_BYTES = 65536;
const MAX_WS_BUFFER_BYTES = 131072;
const OBS_HTTP_STALE_MS = 45000;

const MEDIA_MIME_TYPES = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
};

const STATIC_MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function hasTraversalToken(rawPath) {
  return /(\.\.|%2e%2e|%2e\.|\.%2e|\\|%5c|%00|\0)/i.test(rawPath);
}

function isSafeOverrideFilename(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith(".") &&
    !value.includes("/") &&
    !value.includes("\\") &&
    !value.includes("..") &&
    !value.includes("\0")
  );
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseFiniteNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function clampNonNegInt(value, fallback = 0) {
  const num = parseFiniteNumber(value);
  return num !== null ? Math.max(0, Math.floor(num)) : fallback;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, statusCode, message, extraHeaders = {}) {
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(message),
    ...extraHeaders,
  });
  res.end(message);
}

function readJsonBody(req, res, maxBytes = MAX_SYNC_BODY_BYTES, { allowEmpty = false } = {}) {
  return new Promise((resolve) => {
    const contentLengthHeader = req.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const declaredLen = Number(contentLengthHeader);
      if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
        req.resume();
        sendJson(res, 413, { error: "Payload Too Large" });
        resolve(undefined);
        return;
      }
    }

    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.resume();
        sendJson(res, 413, { error: "Payload Too Large" });
        resolve(undefined);
        return;
      }
      chunks.push(chunk);
    });

    req.on("error", () => {
      if (settled) {
        return;
      }
      settled = true;
      if (!res.headersSent) {
        sendJson(res, 400, { error: "Request Stream Error" });
      }
      resolve(undefined);
    });

    req.on("close", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(undefined);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;

      const rawText = Buffer.concat(chunks).toString("utf8").trim();
      if (rawText === "" && allowEmpty) {
        resolve({});
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        sendJson(res, 400, { error: "Invalid JSON payload" });
        resolve(undefined);
        return;
      }

      if (!isPlainObject(parsed)) {
        sendJson(res, 400, { error: "Sync payload must be a JSON object" });
        resolve(undefined);
        return;
      }

      resolve(parsed);
    });
  });
}

async function listRegularFiles(dirPath) {
  let entries;
  try {
    entries = await fsp.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    if (entry.isFile()) {
      files.push(entry.name);
    }
  }
  return files;
}

function matchMediaFile(targetId, mediaFiles, allowedExtensions) {
  const id = targetId.toLowerCase();
  const candidates = [];

  for (const filename of mediaFiles) {
    const parsed = path.parse(filename);
    const ext = parsed.ext.toLowerCase();
    const extPriority = allowedExtensions.indexOf(ext);
    if (extPriority === -1) {
      continue;
    }

    const stem = parsed.name.toLowerCase();
    const normalized = stem.replace(/^\d+[\s._-]+/, "");

    let tier = 0;
    if (stem === id) {
      tier = 1;
    } else if (normalized === id) {
      tier = 2;
    } else if (
      stem.startsWith(`${id}-`) ||
      stem.startsWith(`${id}_`) ||
      stem.startsWith(`${id} `) ||
      normalized.startsWith(`${id}-`) ||
      normalized.startsWith(`${id}_`) ||
      normalized.startsWith(`${id} `)
    ) {
      tier = 3;
    }

    if (tier > 0) {
      candidates.push({ filename, tier, extPriority });
    }
  }

  candidates.sort((a, b) => {
    if (a.tier !== b.tier) {
      return a.tier - b.tier;
    }
    if (a.extPriority !== b.extPriority) {
      return a.extPriority - b.extPriority;
    }
    return a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0;
  });

  return candidates[0]?.filename ?? null;
}

async function loadManifest(mediaDir) {
  const manifestPath = path.join(mediaDir, "manifest.json");
  try {
    const raw = await fsp.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw);
    if (isPlainObject(parsed)) {
      return parsed;
    }
  } catch {
    // Missing or malformed manifest must never crash media discovery
  }
  return null;
}

function encodeWsFrame(opcode, payloadBuf = Buffer.alloc(0)) {
  const buf = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = buf.length;
  const firstByte = 0x80 | (opcode & 0x0f);

  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = firstByte;
    header[1] = len;
  } else if (len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = firstByte;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = firstByte;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return len === 0 ? header : Buffer.concat([header, buf]);
}

function findWindowsBrowserExecutable() {
  if (process.platform !== "win32") {
    return null;
  }
  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const localAppData = process.env.LocalAppData || "";

  const candidates = [
    path.win32.join(pf, "Google", "Chrome", "Application", "chrome.exe"),
    path.win32.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    ...(localAppData
      ? [path.win32.join(localAppData, "Google", "Chrome", "Application", "chrome.exe")]
      : []),
    path.win32.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.win32.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
  ];

  for (const exePath of candidates) {
    try {
      if (fs.existsSync(exePath)) {
        return exePath;
      }
    } catch {
      // Ignore permission or stat issues on candidate paths
    }
  }
  return null;
}

function detectWindowsDisplaysDefault() {
  if (process.platform !== "win32") {
    return Promise.resolve([]);
  }

  const psScript = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "@([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {",
    "  [PSCustomObject]@{",
    "    DeviceName = $_.DeviceName",
    "    Primary = $_.Primary",
    "    Bounds = @{ X = $_.Bounds.X; Y = $_.Bounds.Y; Width = $_.Bounds.Width; Height = $_.Bounds.Height }",
    "    WorkingArea = @{ X = $_.WorkingArea.X; Y = $_.WorkingArea.Y; Width = $_.WorkingArea.Width; Height = $_.WorkingArea.Height }",
    "  }",
    "}) | ConvertTo-Json -Compress -Depth 4",
  ].join("; ");

  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      { timeout: 3500, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          if (Array.isArray(parsed)) {
            resolve(parsed);
          } else if (isPlainObject(parsed)) {
            resolve([parsed]);
          } else {
            resolve([]);
          }
        } catch {
          resolve([]);
        }
      },
    );
  });
}

const XRANDR_CONNECTED_RE =
  /^(\S+)\s+connected\s+(?:(primary)\s+)?(\d+)x(\d+)([+-]\d+)([+-]\d+)\b/;

export function annotateMirroredDisplays(displays) {
  if (!Array.isArray(displays) || displays.length === 0) {
    return [];
  }
  const primary =
    displays.find((d) => d.isPrimary) ?? (displays.length > 1 ? displays[0] : null);

  return displays.map((d) => {
    const isMirrored = Boolean(
      primary &&
        d !== primary &&
        !d.isPrimary &&
        d.bounds?.x === primary.bounds?.x &&
        d.bounds?.y === primary.bounds?.y,
    );
    let label = typeof d.label === "string" ? d.label : "";
    if (isMirrored && !label.includes("Зеркало основного")) {
      if (label.includes(", Внешний)")) {
        label = label.replace(", Внешний)", ", Зеркало основного!)");
      } else {
        label = `${label} [Зеркало основного]`.trim();
      }
    }
    return {
      ...d,
      label,
      isMirrored,
    };
  });
}

export function parseLinuxXrandrDisplays(xrandrStdout) {
  if (typeof xrandrStdout !== "string" || xrandrStdout.length === 0) {
    return [];
  }
  const displays = [];
  for (const line of xrandrStdout.split(/\r?\n/)) {
    const match = XRANDR_CONNECTED_RE.exec(line);
    if (!match) {
      continue;
    }
    const name = match[1];
    const isPrimary = match[2] === "primary";
    const width = Number(match[3]);
    const height = Number(match[4]);
    const x = Number(match[5]);
    const y = Number(match[6]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      continue;
    }
    displays.push({
      id: name,
      label: `${name} (${width}\u00d7${height}${isPrimary ? ", Основной" : ", Внешний"})`,
      isPrimary,
      bounds: { x, y, width, height },
      source: "linux-xrandr",
    });
  }
  return annotateMirroredDisplays(displays);
}

function findLinuxBrowserExecutable() {
  if (process.platform !== "linux") {
    return null;
  }
  if (!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    return null;
  }
  const browsers = [
    "google-chrome-stable",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "brave-browser",
    "microsoft-edge",
  ];
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const binName of browsers) {
    for (const dir of pathDirs) {
      const candidate = path.join(dir, binName);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // Ignore missing or non-executable candidates
      }
    }
  }
  return null;
}

function findNativeBrowserExecutable() {
  if (process.platform === "win32") {
    return findWindowsBrowserExecutable();
  }
  if (process.platform === "linux") {
    return findLinuxBrowserExecutable();
  }
  return null;
}

function detectLinuxDisplaysDefault() {
  if (process.platform !== "linux" || !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) {
    return Promise.resolve([]);
  }
  return new Promise((resolve) => {
    execFile("xrandr", ["--query"], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(parseLinuxXrandrDisplays(stdout));
    });
  });
}

function normalizeDisplay(raw, index) {
  const item = isPlainObject(raw) ? raw : {};
  const boundsRaw = isPlainObject(item.bounds)
    ? item.bounds
    : isPlainObject(item.Bounds)
      ? item.Bounds
      : isPlainObject(item.workingArea)
        ? item.workingArea
        : isPlainObject(item.WorkingArea)
          ? item.WorkingArea
          : item;

  const x = parseFiniteNumber(boundsRaw.x ?? boundsRaw.X ?? item.x ?? item.left) ?? 0;
  const y = parseFiniteNumber(boundsRaw.y ?? boundsRaw.Y ?? item.y ?? item.top) ?? 0;
  const rawW = parseFiniteNumber(boundsRaw.width ?? boundsRaw.Width ?? item.width);
  const rawH = parseFiniteNumber(boundsRaw.height ?? boundsRaw.Height ?? item.height);
  const width = rawW !== null && rawW > 0 ? Math.round(rawW) : 1920;
  const height = rawH !== null && rawH > 0 ? Math.round(rawH) : 1080;

  const isPrimary = Boolean(item.isPrimary ?? item.primary ?? item.Primary ?? false);
  const rawId = item.id ?? item.deviceName ?? item.DeviceName;
  const id =
    typeof rawId === "string" && rawId.trim().length > 0 ? rawId.trim() : `display-${index + 1}`;

  const rawLabel = item.label;
  const label =
    typeof rawLabel === "string" && rawLabel.trim().length > 0
      ? rawLabel.trim()
      : `Экран ${index + 1} (${width}\u00d7${height}${isPrimary ? ", Основной" : ", Внешний"})`;

  const source = typeof item.source === "string" && item.source.length > 0 ? item.source : "native";

  const isMirrored = Boolean(item.isMirrored ?? false);

  return {
    id,
    label,
    isPrimary,
    isMirrored,
    bounds: {
      x: Math.round(x),
      y: Math.round(y),
      width,
      height,
    },
    source,
  };
}

export function buildKioskArgs({
  url,
  bounds,
  profileDir,
  fullscreen = true,
  platform = "win32",
  env = {},
}) {
  const x = Math.round(parseFiniteNumber(bounds?.x) ?? 0);
  const y = Math.round(parseFiniteNumber(bounds?.y) ?? 0);
  const width = Math.round(parseFiniteNumber(bounds?.width) ?? 1920);
  const height = Math.round(parseFiniteNumber(bounds?.height) ?? 1080);

  const isFullscreen = fullscreen !== false;
  const args = [
    `--user-data-dir=${profileDir}`,
    `--window-position=${x},${y}`,
    `--window-size=${width},${height}`,
  ];

  if (isFullscreen) {
    // True frameless fullscreen on external displays (avoids Chromium's --app + --start-fullscreen titlebar bug).
    // Safe exit is guaranteed via Esc -> POST /api/projector/close, operator "✕ Закрыть" button, and primary/mirror overlap guard.
    args.push("--kiosk");
  } else {
    args.push(`--app=${url}`);
  }

  if (platform === "linux" && typeof env?.DISPLAY === "string" && env.DISPLAY.trim().length > 0) {
    args.push("--ozone-platform=x11", "--class=chgk-projector");
  }

  args.push(
    "--autoplay-policy=no-user-gesture-required",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-infobars",
    "--disable-session-crashed-bubble",
    "--disable-restore-session-state",
    "--disable-features=Translate",
  );

  if (isFullscreen) {
    args.push(url);
  }

  return args;
}

const MAX_LOG_ENTRIES = 1500;
const MAX_LOG_BODY_BYTES = 65536;
const MAX_LOG_POST_ENTRIES = 50;
const MAX_LOG_STRING_LEN = 512;
const MAX_LOG_DATA_JSON_LEN = 4096;

function sanitizeLogValue(value, depth = 0) {
  if (value === null || value === undefined) {
    return value ?? null;
  }
  if (typeof value === "string") {
    return value.length > MAX_LOG_STRING_LEN ? `${value.slice(0, MAX_LOG_STRING_LEN)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (depth >= 3) {
    return String(value).slice(0, MAX_LOG_STRING_LEN);
  }
  if (Array.isArray(value)) {
    return value.slice(0, 24).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 32)) {
      out[String(k).slice(0, 64)] = sanitizeLogValue(v, depth + 1);
    }
    return out;
  }
  return String(value).slice(0, MAX_LOG_STRING_LEN);
}

function sanitizeLogData(data) {
  const sanitized = isPlainObject(data) ? sanitizeLogValue(data, 0) : {};
  try {
    const encoded = JSON.stringify(sanitized);
    if (encoded.length <= MAX_LOG_DATA_JSON_LEN) {
      return sanitized;
    }
    return {
      truncated: true,
      preview: encoded.slice(0, MAX_LOG_DATA_JSON_LEN),
    };
  } catch {
    return { truncated: true };
  }
}

export function createChgkServer({
  rootDir = path.dirname(fileURLToPath(import.meta.url)),
  publicDir,
  mediaDir,
  logDir,
  enableFileLogging = true,
  keepAliveMs = 15000,
  displayDetector,
  kioskLauncher,
  allowNativeDetection = true,
} = {}) {
  const resolvedRootDir = path.resolve(rootDir);
  const resolvedPublicDir = path.resolve(publicDir ?? path.join(resolvedRootDir, "public"));
  const resolvedMediaDir = path.resolve(mediaDir ?? path.join(resolvedRootDir, "media"));
  const resolvedAudioDir = path.join(resolvedMediaDir, "audio");
  const resolvedVideoDir = path.join(resolvedMediaDir, "video");
  const resolvedLogDir = path.resolve(logDir ?? path.join(resolvedRootDir, "logs"));
  const logFilePath = path.join(resolvedLogDir, "chgk.log");

  const logEntries = [];
  let logDirCreated = false;
  let logWriteChain = Promise.resolve();

  function formatLogLine(entry) {
    return `${entry.ts} [${entry.level}] [${entry.source}] ${entry.event} ${JSON.stringify(entry.data)}\n`;
  }

  function recordLog(level, source, event, data = {}) {
    const ts = new Date().toISOString();
    const safeLevel =
      level === "warn" || level === "error" || level === "debug" ? level : "info";
    const safeSource =
      typeof source === "string" && source.trim().length > 0
        ? source.trim().slice(0, 64)
        : "server";
    const safeEvent =
      typeof event === "string" && event.trim().length > 0
        ? event.trim().slice(0, 128)
        : "event";
    const safeData = sanitizeLogData(data);

    const entry = {
      ts,
      level: safeLevel,
      source: safeSource,
      event: safeEvent,
      data: safeData,
    };

    logEntries.push(entry);
    if (logEntries.length > MAX_LOG_ENTRIES) {
      logEntries.splice(0, logEntries.length - MAX_LOG_ENTRIES);
    }

    if (enableFileLogging) {
      const line = formatLogLine(entry);
      logWriteChain = logWriteChain
        .then(async () => {
          if (!logDirCreated) {
            await fsp.mkdir(resolvedLogDir, { recursive: true });
            logDirCreated = true;
          }
          await fsp.appendFile(logFilePath, line, "utf8");
        })
        .catch(() => {
          // Swallow file logging errors so show control is never blocked
        });
    }

    return entry;
  }

  recordLog("info", "server", "server.init", {
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    nodeVersion: process.version,
    DISPLAY: process.env.DISPLAY ?? null,
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null,
    XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE ?? null,
  });

  const sseClients = new Set();
  const wsClients = new Set();
  const obsClients = new Map();
  let wsSeq = 0;

  let activeKioskProc = null;
  let activeKioskProfileDir = null;
  let kioskState = {
    active: false,
    pid: null,
    displayId: null,
    bounds: null,
    fullscreen: false,
    url: null,
    args: [],
    startedAtMs: null,
  };

  const syncState = {
    activeCueId: null,
    fadingOutCueIds: [],
    ceilingVideoId: IDLE_CEILING_VIDEO.id,
    audioEnded: false,
    transition: null,
    transitionSeq: 0,
    fadeDurationMs: 700,
    echoCutMs: 1200,
    masterVolume: 0.9,
    score: { znatoki: 0, viewers: 0 },
    mediaVersion: 0,
    updatedAtMs: Date.now(),
    serverStartedAtMs: null,
  };

  function getSyncState() {
    const elapsedSec =
      syncState.activeCueId && Number.isFinite(syncState.serverStartedAtMs)
        ? Math.max(0, (Date.now() - syncState.serverStartedAtMs) / 1000)
        : 0;

    return {
      ...syncState,
      fadingOutCueIds: [...syncState.fadingOutCueIds],
      score: { ...syncState.score },
      serverStartedAtMs: syncState.serverStartedAtMs,
      elapsedSec,
    };
  }

  function getKioskState() {
    return {
      ...kioskState,
      bounds: kioskState.bounds ? { ...kioskState.bounds } : null,
      args: [...kioskState.args],
    };
  }

  function pruneStaleObsClients() {
    const now = Date.now();
    let changed = false;
    for (const [id, entry] of [...obsClients.entries()]) {
      if (entry.transport === "http" && now - entry.lastSeenMs > OBS_HTTP_STALE_MS) {
        obsClients.delete(id);
        changed = true;
      }
    }
    return changed;
  }

  function getObsTelemetry() {
    pruneStaleObsClients();
    const entries = [...obsClients.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs);
    const latest = entries[0] ?? null;

    return {
      connectedCount: entries.length,
      preloadedCount: latest ? latest.preloadedCount : 0,
      totalAudioFiles: latest ? latest.totalAudioFiles : 0,
      audioUnlocked: entries.some((entry) => Boolean(entry.audioUnlocked)),
      clients: entries.map(({ socket: _socket, ...publicEntry }) => ({ ...publicEntry })),
    };
  }

  function getServerPort() {
    const addr = server.listening ? server.address() : null;
    if (addr && typeof addr === "object" && Number.isFinite(addr.port)) {
      return addr.port;
    }
    return Number(process.env.PORT) || 3000;
  }

  function getNetworkInfo() {
    const port = getServerPort();
    const lanIps = getLanIpv4Addresses();
    return {
      port,
      lanIps,
      obsAudioUrls: lanIps.map((ip) => `http://${ip}:${port}/obs-audio.html`),
      fallbackObsUrl: `http://localhost:${port}/obs-audio.html`,
      obsTelemetry: getObsTelemetry(),
    };
  }

  function broadcastSse(eventName, dataPayload) {
    if (sseClients.size === 0) {
      return;
    }
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(dataPayload)}\n\n`;
    for (const clientRes of [...sseClients]) {
      try {
        clientRes.write(frame);
      } catch {
        sseClients.delete(clientRes);
      }
    }
  }

  function sendWsJson(wsClient, payloadObj) {
    if (wsClient.closed || wsClient.socket.destroyed || !wsClient.socket.writable) {
      return;
    }
    try {
      const frame = encodeWsFrame(0x1, Buffer.from(JSON.stringify(payloadObj), "utf8"));
      wsClient.socket.write(frame);
    } catch {
      wsClient.destroy();
    }
  }

  function broadcastWs(payloadObj) {
    if (wsClients.size === 0) {
      return;
    }
    const frame = encodeWsFrame(0x1, Buffer.from(JSON.stringify(payloadObj), "utf8"));
    for (const wsClient of [...wsClients]) {
      if (wsClient.closed || wsClient.socket.destroyed || !wsClient.socket.writable) {
        wsClient.destroy();
        continue;
      }
      try {
        wsClient.socket.write(frame);
      } catch {
        wsClient.destroy();
      }
    }
  }

  function broadcastObsTelemetry() {
    const obsTelemetry = getObsTelemetry();
    broadcastWs({ type: "OBS_TELEMETRY", obsTelemetry });
    broadcastSse("obs", obsTelemetry);
    return obsTelemetry;
  }

  function broadcastProjectorState() {
    const state = getKioskState();
    broadcastWs({ type: "PROJECTOR_STATE", kioskState: state });
    broadcastSse("projector", state);
    return state;
  }

  function applySyncUpdate(parsed) {
    if (!isPlainObject(parsed)) {
      return null;
    }

    const prevCueId = syncState.activeCueId;
    const prevSeq = syncState.transitionSeq;

    if ("activeCueId" in parsed && (parsed.activeCueId === null || typeof parsed.activeCueId === "string")) {
      syncState.activeCueId = parsed.activeCueId;
    }
    if (Array.isArray(parsed.fadingOutCueIds)) {
      syncState.fadingOutCueIds = parsed.fadingOutCueIds.filter((id) => typeof id === "string");
    }
    if (typeof parsed.ceilingVideoId === "string" && parsed.ceilingVideoId.length > 0) {
      syncState.ceilingVideoId = parsed.ceilingVideoId;
    }
    if ("transition" in parsed && (parsed.transition === null || isPlainObject(parsed.transition))) {
      syncState.transition = parsed.transition;
    }
    const nextSeq = parseFiniteNumber(parsed.transitionSeq);
    if (nextSeq !== null) {
      syncState.transitionSeq = nextSeq;
    }
    const nextFade = parseFiniteNumber(parsed.fadeDurationMs);
    if (nextFade !== null) {
      syncState.fadeDurationMs = nextFade;
    }
    const nextEchoCut = parseFiniteNumber(parsed.echoCutMs);
    if (nextEchoCut !== null) {
      syncState.echoCutMs = Math.min(6000, Math.max(0, Math.round(nextEchoCut)));
    }
    const nextVol = parseFiniteNumber(parsed.masterVolume);
    if (nextVol !== null) {
      syncState.masterVolume = nextVol;
    }
    if (isPlainObject(parsed.score)) {
      const nextZnatoki = parseFiniteNumber(parsed.score.znatoki);
      if (nextZnatoki !== null) {
        syncState.score.znatoki = nextZnatoki;
      }
      const nextViewers = parseFiniteNumber(parsed.score.viewers);
      if (nextViewers !== null) {
        syncState.score.viewers = nextViewers;
      }
    }
    const nextMediaVer = parseFiniteNumber(parsed.mediaVersion);
    if (nextMediaVer !== null) {
      syncState.mediaVersion = nextMediaVer;
    }

    const nowMs = Date.now();
    syncState.updatedAtMs = nowMs;

    const transitionType = syncState.transition?.type ?? null;
    if (syncState.activeCueId === null) {
      syncState.serverStartedAtMs = null;
    } else if (
      syncState.activeCueId !== prevCueId ||
      (syncState.transitionSeq !== prevSeq &&
        (transitionType === "START" || transitionType === "CROSSFADE")) ||
      syncState.serverStartedAtMs === null
    ) {
      syncState.serverStartedAtMs = nowMs;
    }

    if (
      syncState.activeCueId === null ||
      transitionType === "START" ||
      transitionType === "CROSSFADE"
    ) {
      syncState.audioEnded = false;
    } else if (parsed.audioEnded === true || transitionType === "AUDIO_ENDED_HOLD_VIDEO") {
      syncState.audioEnded = true;
    } else if (typeof parsed.audioEnded === "boolean") {
      syncState.audioEnded = parsed.audioEnded;
    }

    if (syncState.transitionSeq !== prevSeq) {
      recordLog("info", "server", "sync.transition", {
        transitionSeq: syncState.transitionSeq,
        type: transitionType,
        activeCueId: syncState.activeCueId,
        ceilingVideoId: syncState.ceilingVideoId,
        audioEnded: syncState.audioEnded,
      });
    }

    const snapshot = getSyncState();
    broadcastSse("sync", snapshot);
    broadcastWs({ type: "SYNC_STATE", serverNowMs: nowMs, state: snapshot });
    return snapshot;
  }

  function upsertObsClient(clientId, data, { transport, socketRef = null }) {
    const existing = obsClients.get(clientId);
    const nextEntry = {
      clientId,
      transport,
      preloadedCount: clampNonNegInt(data?.preloadedCount, existing?.preloadedCount ?? 0),
      totalAudioFiles: clampNonNegInt(data?.totalAudioFiles, existing?.totalAudioFiles ?? 0),
      audioUnlocked:
        typeof data?.audioUnlocked === "boolean"
          ? data.audioUnlocked
          : Boolean(existing?.audioUnlocked ?? false),
      activeCueId:
        data && "activeCueId" in data && (data.activeCueId === null || typeof data.activeCueId === "string")
          ? data.activeCueId
          : (existing?.activeCueId ?? null),
      userAgent:
        typeof data?.userAgent === "string"
          ? data.userAgent.slice(0, 256)
          : (existing?.userAgent ?? ""),
      lastSeenMs: Date.now(),
      socket: socketRef,
    };
    obsClients.set(clientId, nextEntry);
    return nextEntry;
  }

  let keepAliveTimer = null;
  if (Number.isFinite(keepAliveMs) && keepAliveMs > 0) {
    const pingFrame = encodeWsFrame(0x9, Buffer.alloc(0));
    keepAliveTimer = setInterval(() => {
      for (const clientRes of [...sseClients]) {
        try {
          clientRes.write(": keepalive\n\n");
        } catch {
          sseClients.delete(clientRes);
        }
      }
      for (const wsClient of [...wsClients]) {
        if (wsClient.closed || wsClient.socket.destroyed || !wsClient.socket.writable) {
          wsClient.destroy();
          continue;
        }
        try {
          wsClient.socket.write(pingFrame);
        } catch {
          wsClient.destroy();
        }
      }
      if (pruneStaleObsClients()) {
        broadcastObsTelemetry();
      }
    }, keepAliveMs);
    keepAliveTimer.unref();
  }

  async function scanMediaCatalog() {
    const [audioFiles, videoFiles, manifest] = await Promise.all([
      listRegularFiles(resolvedAudioDir),
      listRegularFiles(resolvedVideoDir),
      loadManifest(resolvedMediaDir),
    ]);

    const audioFileSet = new Set(audioFiles);
    const videoFileSet = new Set(videoFiles);
    const cueOverrides =
      manifest && isPlainObject(manifest.cues) ? manifest.cues : manifest;

    let idleVideoFile = matchMediaFile(IDLE_CEILING_VIDEO.id, videoFiles, VIDEO_EXTENSIONS);
    if (manifest && isSafeOverrideFilename(manifest.idleVideo) && videoFileSet.has(manifest.idleVideo)) {
      idleVideoFile = manifest.idleVideo;
    }

    const cues = {};
    let audioFound = 0;
    let videoFound = 0;

    for (const cue of CUES) {
      let audioFile = matchMediaFile(cue.id, audioFiles, AUDIO_EXTENSIONS);
      let videoFile = matchMediaFile(cue.id, videoFiles, VIDEO_EXTENSIONS);

      const override = cueOverrides?.[cue.id];
      if (isPlainObject(override)) {
        if (isSafeOverrideFilename(override.audio) && audioFileSet.has(override.audio)) {
          audioFile = override.audio;
        }
        if (isSafeOverrideFilename(override.video) && videoFileSet.has(override.video)) {
          videoFile = override.video;
        }
      }

      if (audioFile) {
        audioFound += 1;
      }
      if (videoFile) {
        videoFound += 1;
      }

      cues[cue.id] = {
        audioUrl: audioFile ? `/media/audio/${encodeURIComponent(audioFile)}` : null,
        videoUrl: videoFile ? `/media/video/${encodeURIComponent(videoFile)}` : null,
        audioFile: audioFile ?? null,
        videoFile: videoFile ?? null,
      };
    }

    const idleVideoUrl = idleVideoFile ? `/media/video/${encodeURIComponent(idleVideoFile)}` : null;

    return {
      cues,
      idleVideoUrl,
      idleVideoFile: idleVideoFile ?? null,
      counts: {
        audioFound,
        videoFound,
        totalCues: CUES.length,
        hasIdleVideo: Boolean(idleVideoUrl),
      },
    };
  }

  async function detectDisplaysPayload() {
    const hasCustomDetector = typeof displayDetector === "function";
    const hasCustomLauncher = typeof kioskLauncher === "function";
    const nativeBrowserFound = allowNativeDetection ? Boolean(findNativeBrowserExecutable()) : false;

    let payload;
    if (hasCustomDetector) {
      const detected = await displayDetector();
      if (Array.isArray(detected)) {
        const displays = annotateMirroredDisplays(
          detected.map((item, idx) => normalizeDisplay(item, idx)),
        );
        const browserExecutableFound = hasCustomLauncher ? true : nativeBrowserFound;
        const nativeKioskSupported = hasCustomLauncher ? true : browserExecutableFound;
        payload = {
          platform: process.platform,
          nativeKioskSupported,
          browserExecutableFound,
          displays,
          kioskState: getKioskState(),
        };
      } else if (isPlainObject(detected)) {
        const platform = typeof detected.platform === "string" ? detected.platform : process.platform;
        const rawDisplays = Array.isArray(detected.displays) ? detected.displays : [];
        const displays = annotateMirroredDisplays(
          rawDisplays.map((item, idx) => normalizeDisplay(item, idx)),
        );
        const browserExecutableFound =
          typeof detected.browserExecutableFound === "boolean"
            ? detected.browserExecutableFound
            : hasCustomLauncher
              ? true
              : nativeBrowserFound;
        const nativeKioskSupported =
          typeof detected.nativeKioskSupported === "boolean"
            ? detected.nativeKioskSupported
            : hasCustomLauncher
              ? true
              : browserExecutableFound;
        payload = {
          platform,
          nativeKioskSupported,
          browserExecutableFound,
          displays,
          kioskState: getKioskState(),
        };
      }
    }

    if (!payload) {
      if (!allowNativeDetection) {
        payload = {
          platform: process.platform,
          nativeKioskSupported: hasCustomLauncher,
          browserExecutableFound: hasCustomLauncher,
          displays: [],
          kioskState: getKioskState(),
        };
      } else if (process.platform === "win32") {
        const rawDisplays = await detectWindowsDisplaysDefault();
        const displays = annotateMirroredDisplays(
          rawDisplays.map((item, idx) => normalizeDisplay(item, idx)),
        );
        payload = {
          platform: process.platform,
          nativeKioskSupported: hasCustomLauncher || nativeBrowserFound,
          browserExecutableFound: nativeBrowserFound,
          displays,
          kioskState: getKioskState(),
        };
      } else if (process.platform === "linux") {
        const rawDisplays = await detectLinuxDisplaysDefault();
        const displays = annotateMirroredDisplays(
          rawDisplays.map((item, idx) => normalizeDisplay(item, idx)),
        );
        payload = {
          platform: process.platform,
          nativeKioskSupported: hasCustomLauncher || nativeBrowserFound,
          browserExecutableFound: nativeBrowserFound,
          displays,
          kioskState: getKioskState(),
        };
      } else {
        payload = {
          platform: process.platform,
          nativeKioskSupported: hasCustomLauncher,
          browserExecutableFound: hasCustomLauncher,
          displays: [],
          kioskState: getKioskState(),
        };
      }
    }

    recordLog("info", "server", "displays.detected", {
      platform: payload.platform,
      nativeKioskSupported: payload.nativeKioskSupported,
      browserExecutableFound: payload.browserExecutableFound,
      count: payload.displays.length,
      displays: payload.displays.map((d) => ({
        id: d.id,
        isPrimary: d.isPrimary,
        isMirrored: d.isMirrored,
        bounds: d.bounds,
        source: d.source,
      })),
    });

    return payload;
  }

  async function stopKioskProcess() {
    const proc = activeKioskProc;
    const profileDir = activeKioskProfileDir;
    const wasActive = Boolean(proc || kioskState.active);
    const prevPid = kioskState.pid;
    const prevDisplayId = kioskState.displayId;

    activeKioskProc = null;
    activeKioskProfileDir = null;
    kioskState = {
      active: false,
      pid: null,
      displayId: null,
      bounds: null,
      fullscreen: false,
      url: null,
      args: [],
      startedAtMs: null,
    };

    if (proc && typeof proc.kill === "function") {
      try {
        proc.kill("SIGTERM");
      } catch {
        try {
          proc.kill();
        } catch {
          // Process already exited
        }
      }

      if ("exitCode" in proc && proc.exitCode === null && typeof proc.once === "function") {
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
          };
          const timer = setTimeout(() => {
            if (proc.exitCode === null) {
              if (process.platform === "win32" && Number.isFinite(proc.pid)) {
                execFile(
                  "taskkill",
                  ["/PID", String(proc.pid), "/T", "/F"],
                  { windowsHide: true },
                  () => finish(),
                );
                return;
              }
              try {
                proc.kill("SIGKILL");
              } catch {
                // Already exited
              }
            }
            finish();
          }, 600);
          proc.once("exit", finish);
        });
      }
    }

    if (profileDir) {
      await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
    }

    if (wasActive) {
      recordLog("info", "server", "projector.close", {
        pid: prevPid,
        displayId: prevDisplayId,
      });
      broadcastProjectorState();
    }
  }

  async function serveMediaFile(req, res, baseDir, rawFilePart) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }

    if (!rawFilePart) {
      sendText(res, 404, "Not Found");
      return;
    }

    let decodedFile;
    try {
      decodedFile = decodeURIComponent(rawFilePart);
    } catch {
      sendText(res, 400, "Bad Request");
      return;
    }

    if (hasTraversalToken(decodedFile) || decodedFile.includes("/")) {
      sendText(res, 403, "Forbidden");
      return;
    }

    if (decodedFile.startsWith(".")) {
      sendText(res, 404, "Not Found");
      return;
    }

    const resolvedBase = path.resolve(baseDir);
    const resolvedFile = path.resolve(resolvedBase, decodedFile);
    if (!resolvedFile.startsWith(resolvedBase + path.sep)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    let st;
    try {
      st = await fsp.stat(resolvedFile);
    } catch {
      sendText(res, 404, "Not Found");
      return;
    }

    if (!st.isFile()) {
      sendText(res, 404, "Not Found");
      return;
    }

    const size = st.size;
    const ext = path.extname(resolvedFile).toLowerCase();
    const contentType = MEDIA_MIME_TYPES[ext] ?? "application/octet-stream";
    const rangeHeader = req.headers.range;

    if (rangeHeader === undefined) {
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
      });
      if (req.method === "HEAD" || size === 0) {
        res.end();
        return;
      }
      const stream = fs.createReadStream(resolvedFile);
      res.on("close", () => stream.destroy());
      stream.on("error", () => {
        if (!res.headersSent) {
          sendText(res, 500, "Internal Server Error");
        } else {
          res.end();
        }
      });
      stream.pipe(res);
      return;
    }

    const rangeStr = Array.isArray(rangeHeader) ? rangeHeader[0] : String(rangeHeader).trim();
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeStr);
    if (!match || size === 0) {
      res.writeHead(416, {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
      });
      res.end();
      return;
    }

    const [, startStr, endStr] = match;
    if (startStr === "" && endStr === "") {
      res.writeHead(416, {
        "Content-Range": `bytes */${size}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-cache",
      });
      res.end();
      return;
    }

    let start;
    let end;

    if (startStr === "") {
      const suffixLen = Number(endStr);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        res.writeHead(416, {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-cache",
        });
        res.end();
        return;
      }
      start = Math.max(0, size - suffixLen);
      end = size - 1;
    } else {
      start = Number(startStr);
      if (!Number.isFinite(start) || start >= size) {
        res.writeHead(416, {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-cache",
        });
        res.end();
        return;
      }
      if (endStr === "") {
        end = size - 1;
      } else {
        end = Math.min(Number(endStr), size - 1);
        if (!Number.isFinite(end) || end < start) {
          res.writeHead(416, {
            "Content-Range": `bytes */${size}`,
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-cache",
          });
          res.end();
          return;
        }
      }
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      "Content-Type": contentType,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(chunkSize),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-cache",
    });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolvedFile, { start, end });
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.headersSent) {
        sendText(res, 500, "Internal Server Error");
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }

  async function serveStaticFile(req, res, rawPath) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
      return;
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendText(res, 400, "Bad Request");
      return;
    }

    if (hasTraversalToken(decodedPath)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    let relPath;
    if (decodedPath === "/") {
      relPath = "index.html";
    } else if (decodedPath === "/projector" || decodedPath === "/projector/") {
      relPath = "projector.html";
    } else if (decodedPath === "/obs-audio" || decodedPath === "/obs-audio/") {
      relPath = "obs-audio.html";
    } else {
      relPath = decodedPath.replace(/^\/+/, "");
      if (!relPath) {
        relPath = "index.html";
      }
    }

    const resolvedFile = path.resolve(resolvedPublicDir, relPath);
    if (!resolvedFile.startsWith(resolvedPublicDir + path.sep)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    if (path.basename(resolvedFile).startsWith(".")) {
      sendText(res, 404, "Not Found");
      return;
    }

    let st;
    try {
      st = await fsp.stat(resolvedFile);
    } catch {
      sendText(res, 404, "Not Found");
      return;
    }

    if (!st.isFile()) {
      sendText(res, 404, "Not Found");
      return;
    }

    const ext = path.extname(resolvedFile).toLowerCase();
    const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": String(st.size),
      "Cache-Control": "no-cache",
    });

    if (req.method === "HEAD" || st.size === 0) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolvedFile);
    res.on("close", () => stream.destroy());
    stream.on("error", () => {
      if (!res.headersSent) {
        sendText(res, 500, "Internal Server Error");
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  }

  function handleSseEvents(req, res) {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "GET" });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }

    sseClients.add(res);
    res.write(`event: sync\ndata: ${JSON.stringify(getSyncState())}\n\n`);

    const cleanup = () => {
      sseClients.delete(res);
    };
    req.on("close", cleanup);
    res.on("close", cleanup);
  }

  async function handlePostSync(req, res) {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST" });
      return;
    }

    const parsed = await readJsonBody(req, res, MAX_SYNC_BODY_BYTES);
    if (!parsed) {
      return;
    }

    const snapshot = applySyncUpdate(parsed);
    sendJson(res, 200, {
      ok: true,
      clients: sseClients.size,
      wsClients: wsClients.size,
      state: snapshot,
    });
  }

  async function handlePostObsStatus(req, res) {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST" });
      return;
    }

    const parsed = await readJsonBody(req, res, MAX_SYNC_BODY_BYTES);
    if (!parsed) {
      return;
    }

    const clientId =
      typeof parsed.clientId === "string" && parsed.clientId.trim().length > 0
        ? parsed.clientId.trim().slice(0, 128)
        : "obs-http";

    upsertObsClient(clientId, parsed, { transport: "http", socketRef: null });
    const obsTelemetry = broadcastObsTelemetry();
    sendJson(res, 200, { ok: true, obsTelemetry });
  }

  async function handleProjectorLaunch(req, res) {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST" });
      return;
    }

    const body = await readJsonBody(req, res, MAX_SYNC_BODY_BYTES, { allowEmpty: true });
    if (!body) {
      return;
    }

    const hasCustomLauncher = typeof kioskLauncher === "function";
    const browserExe = allowNativeDetection ? findNativeBrowserExecutable() : null;
    const displayInfo = await detectDisplaysPayload();

    if (!displayInfo.nativeKioskSupported || (!hasCustomLauncher && !browserExe)) {
      sendJson(res, 200, {
        ok: false,
        fallbackToBrowser: true,
        reason:
          process.platform !== "win32" && process.platform !== "linux"
            ? "Native --app --kiosk launcher is supported on Windows and Linux desktop; using browser popup fallback."
            : "Chrome, Chromium, or Edge executable (or desktop session) was not found; using browser popup fallback.",
      });
      return;
    }

    const bodyBounds = isPlainObject(body.bounds) ? body.bounds : null;
    const bx = parseFiniteNumber(bodyBounds?.x);
    const by = parseFiniteNumber(bodyBounds?.y);
    const bw = parseFiniteNumber(bodyBounds?.width);
    const bh = parseFiniteNumber(bodyBounds?.height);
    const hasValidBodyBounds =
      bx !== null && by !== null && bw !== null && bh !== null && bw > 0 && bh > 0;

    const requestedDisplayId =
      typeof body.displayId === "string" && body.displayId.trim().length > 0
        ? body.displayId.trim()
        : null;

    const displays = displayInfo.displays ?? [];
    const matchedDisplay = requestedDisplayId
      ? displays.find((d) => d.id === requestedDisplayId) ?? null
      : null;

    let targetBounds;
    let targetDisplayId;
    let resolvedDisplay = matchedDisplay;

    if (matchedDisplay) {
      targetBounds = { ...matchedDisplay.bounds };
      targetDisplayId = matchedDisplay.id;
    } else if (
      requestedDisplayId &&
      displays.length > 0 &&
      !requestedDisplayId.startsWith("browser-screen-")
    ) {
      recordLog("warn", "server", "projector.launch_rejected", {
        reason: "DISPLAY_NOT_FOUND",
        requestedDisplayId,
        availableDisplays: displays.map((d) => d.id),
      });
      sendJson(res, 200, {
        ok: false,
        error: "DISPLAY_NOT_FOUND",
        message: `Выбранный экран «${requestedDisplayId}» не найден. Проверьте кабель HDMI и обновите список экранов.`,
      });
      return;
    } else if (hasValidBodyBounds) {
      targetBounds = {
        x: Math.round(bx),
        y: Math.round(by),
        width: Math.round(bw),
        height: Math.round(bh),
      };
      targetDisplayId = requestedDisplayId;
    } else {
      const defaultDisplay =
        displays.find((d) => !d.isPrimary && !d.isMirrored) ??
        displays.find((d) => !d.isPrimary) ??
        displays[0] ??
        null;
      resolvedDisplay = defaultDisplay;
      if (defaultDisplay) {
        targetBounds = { ...defaultDisplay.bounds };
        targetDisplayId = defaultDisplay.id;
      } else {
        targetBounds = { x: 0, y: 0, width: 1920, height: 1080 };
        targetDisplayId = requestedDisplayId;
      }
    }

    const primaryDisplay = displays.find((d) => d.isPrimary) ?? null;
    const isOverlappingPrimary = Boolean(
      resolvedDisplay?.isPrimary ||
        resolvedDisplay?.isMirrored ||
        (!resolvedDisplay &&
          !hasValidBodyBounds &&
          !displays.some((d) => !d.isPrimary && !d.isMirrored)) ||
        (primaryDisplay &&
          targetBounds.x === primaryDisplay.bounds.x &&
          targetBounds.y === primaryDisplay.bounds.y),
    );

    const shouldFullscreen = body.forceFullscreen === true ? true : !isOverlappingPrimary;
    let launchBounds;
    if (shouldFullscreen) {
      launchBounds = { ...targetBounds };
    } else {
      const w = Math.max(640, Math.round(targetBounds.width * 0.72));
      const h = Math.max(400, Math.round(targetBounds.height * 0.72));
      launchBounds = {
        x: targetBounds.x + Math.round((targetBounds.width - w) / 2),
        y: targetBounds.y + Math.round((targetBounds.height - h) / 2),
        width: w,
        height: h,
      };
    }

    let warning = null;
    if (!shouldFullscreen) {
      warning = resolvedDisplay?.isMirrored
        ? "Включён режим дублирования (Mirror): проектор открыт в окне, чтобы не перекрыть пульт. Переключите мониторы в режим «Расширить» (Extend)."
        : "Выбран основной экран пульта: проектор открыт в безопасном окне (Esc — закрыть), чтобы не перекрывать управление.";
    }

    await stopKioskProcess();

    const actualPort = getServerPort();
    const url = `http://localhost:${actualPort}/projector.html?kiosk=1&fullscreen=${shouldFullscreen ? 1 : 0}&targetX=${launchBounds.x}&targetY=${launchBounds.y}&targetW=${launchBounds.width}&targetH=${launchBounds.height}`;
    const profileDir = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-projector-profile-"));
    const defaultProfileDir = path.join(profileDir, "Default");
    await fsp.mkdir(defaultProfileDir, { recursive: true });
    await fsp.writeFile(
      path.join(defaultProfileDir, "Preferences"),
      JSON.stringify({
        browser: {
          custom_chrome_frame: true,
          window_placement: {
            left: launchBounds.x,
            top: launchBounds.y,
            right: launchBounds.x + launchBounds.width,
            bottom: launchBounds.y + launchBounds.height,
            maximized: false,
            work_area_left: targetBounds.x,
            work_area_top: targetBounds.y,
            work_area_right: targetBounds.x + targetBounds.width,
            work_area_bottom: targetBounds.y + targetBounds.height,
          },
        },
        translate: {
          enabled: false,
        },
      }),
      "utf8",
    );

    const args = buildKioskArgs({
      url,
      bounds: launchBounds,
      profileDir,
      fullscreen: shouldFullscreen,
      platform: process.platform,
      env: process.env,
    });

    let proc;
    try {
      if (hasCustomLauncher) {
        proc = await kioskLauncher({
          url,
          bounds: launchBounds,
          displayId: targetDisplayId,
          profileDir,
          args,
          fullscreen: shouldFullscreen,
        });
      } else {
        proc = spawn(browserExe, args, {
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: false,
        });
      }
    } catch (err) {
      await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
      sendJson(res, 200, {
        ok: false,
        fallbackToBrowser: true,
        reason: err?.message || "Failed to launch kiosk browser process.",
      });
      return;
    }

    if (proc === false || proc === null) {
      await fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
      sendJson(res, 200, {
        ok: false,
        fallbackToBrowser: true,
        reason: "Kiosk launcher declined launch; falling back to browser window.",
      });
      return;
    }

    if (proc?.stderr && typeof proc.stderr.on === "function") {
      const stderrChunks = [];
      let stderrBytes = 0;
      let stderrLogged = false;
      const flushStderr = () => {
        if (stderrLogged || stderrBytes === 0) {
          return;
        }
        stderrLogged = true;
        const text = Buffer.concat(stderrChunks).toString("utf8").slice(0, 4096).trim();
        if (text) {
          recordLog("warn", "server", "projector.stderr", {
            pid: Number.isFinite(proc?.pid) ? proc.pid : null,
            stderr: text,
          });
        }
      };
      proc.stderr.on("data", (chunk) => {
        if (stderrBytes >= 4096) {
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        const slice = buf.subarray(0, 4096 - stderrBytes);
        stderrChunks.push(slice);
        stderrBytes += slice.length;
      });
      proc.stderr.on("end", flushStderr);
    }

    activeKioskProc = proc;
    activeKioskProfileDir = profileDir;
    kioskState = {
      active: true,
      pid: Number.isFinite(proc?.pid) ? proc.pid : null,
      displayId: targetDisplayId,
      bounds: { ...launchBounds },
      fullscreen: shouldFullscreen,
      url,
      args: [...args],
      startedAtMs: Date.now(),
    };

    if (typeof proc?.on === "function") {
      let exitHandled = false;
      const clearIfCurrent = (codeOrErr, signal) => {
        if (exitHandled) {
          return;
        }
        exitHandled = true;
        if (activeKioskProc === proc) {
          activeKioskProc = null;
          activeKioskProfileDir = null;
          kioskState = {
            active: false,
            pid: null,
            displayId: null,
            bounds: null,
            fullscreen: false,
            url: null,
            args: [],
            startedAtMs: null,
          };
          void fsp.rm(profileDir, { recursive: true, force: true }).catch(() => {});
          recordLog("info", "server", "projector.exit", {
            pid: Number.isFinite(proc?.pid) ? proc.pid : null,
            displayId: targetDisplayId,
            code: typeof codeOrErr === "number" ? codeOrErr : null,
            signal: typeof signal === "string" ? signal : null,
            error: codeOrErr instanceof Error ? codeOrErr.message : null,
          });
          broadcastProjectorState();
        }
      };
      proc.on("exit", clearIfCurrent);
      proc.on("close", clearIfCurrent);
      proc.on("error", clearIfCurrent);
    }

    recordLog("info", "server", "projector.launch", {
      pid: kioskState.pid,
      displayId: targetDisplayId,
      bounds: launchBounds,
      fullscreen: shouldFullscreen,
      warning,
    });
    broadcastProjectorState();

    sendJson(res, 200, {
      ok: true,
      mode: "native-kiosk",
      fullscreen: shouldFullscreen,
      warning,
      kioskState: getKioskState(),
    });
  }

  async function handleProjectorClose(req, res) {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST" });
      return;
    }

    const body = await readJsonBody(req, res, MAX_SYNC_BODY_BYTES, { allowEmpty: true });
    if (!body) {
      return;
    }

    await stopKioskProcess();
    sendJson(res, 200, {
      ok: true,
      kioskState: getKioskState(),
    });
  }

  async function handleLogs(req, res, rawUrl) {
    if (req.method === "POST") {
      const parsed = await readJsonBody(req, res, MAX_LOG_BODY_BYTES);
      if (!parsed) {
        return;
      }

      const rawList = Array.isArray(parsed.entries)
        ? parsed.entries.slice(0, MAX_LOG_POST_ENTRIES)
        : [parsed];

      let recorded = 0;
      for (const item of rawList) {
        if (!isPlainObject(item)) {
          continue;
        }
        recordLog(item.level, item.source ?? "client", item.event ?? "client.event", item.data ?? {});
        recorded += 1;
      }

      sendJson(res, 200, { ok: true, recorded });
      return;
    }

    if (req.method === "GET") {
      const parsedUrl = new URL(rawUrl, "http://localhost");
      const format = parsedUrl.searchParams.get("format");
      const isDownload = parsedUrl.searchParams.get("download") === "1";

      if (enableFileLogging) {
        await logWriteChain;
      }

      if (format === "json") {
        sendJson(
          res,
          200,
          {
            ok: true,
            logFile: enableFileLogging ? logFilePath : null,
            count: logEntries.length,
            entries: [...logEntries],
          },
          { "Cache-Control": "no-store" },
        );
        return;
      }

      const bufferedText = logEntries.map((entry) => formatLogLine(entry)).join("");
      let outText = bufferedText;
      if (enableFileLogging) {
        try {
          const diskText = await fsp.readFile(logFilePath, "utf8");
          if (diskText.length > bufferedText.length) {
            outText = diskText;
          }
        } catch {
          // File may not exist yet; use bufferedText
        }
      }

      const headers = {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Length": Buffer.byteLength(outText),
        "Cache-Control": "no-store",
      };
      if (isDownload) {
        headers["Content-Disposition"] = 'attachment; filename="chgk-diagnostics.log"';
      }
      res.writeHead(200, headers);
      res.end(outText);
      return;
    }

    sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "GET, POST" });
  }

  async function handleRequest(req, res) {
    const rawUrl = req.url || "/";
    const queryIdx = rawUrl.indexOf("?");
    const rawPath = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);

    if (hasTraversalToken(rawPath)) {
      sendText(res, 403, "Forbidden");
      return;
    }

    if (rawPath === "/api/media") {
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      const catalog = await scanMediaCatalog();
      if (req.method === "HEAD") {
        const body = JSON.stringify(catalog);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }
      sendJson(res, 200, catalog, { "Cache-Control": "no-store" });
      return;
    }

    if (rawPath === "/api/events") {
      handleSseEvents(req, res);
      return;
    }

    if (rawPath === "/api/sync") {
      await handlePostSync(req, res);
      return;
    }

    if (rawPath === "/api/obs-status") {
      await handlePostObsStatus(req, res);
      return;
    }

    if (rawPath === "/api/network") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "GET" });
        return;
      }
      sendJson(res, 200, getNetworkInfo(), { "Cache-Control": "no-store" });
      return;
    }

    if (rawPath === "/api/displays") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "GET" });
        return;
      }
      const displaysPayload = await detectDisplaysPayload();
      sendJson(res, 200, displaysPayload, { "Cache-Control": "no-store" });
      return;
    }

    if (rawPath === "/api/projector/launch") {
      await handleProjectorLaunch(req, res);
      return;
    }

    if (rawPath === "/api/projector/close") {
      await handleProjectorClose(req, res);
      return;
    }

    if (rawPath === "/api/logs") {
      await handleLogs(req, res, rawUrl);
      return;
    }

    if (rawPath.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not Found" });
      return;
    }

    if (rawPath.startsWith("/media/audio/")) {
      await serveMediaFile(req, res, resolvedAudioDir, rawPath.slice("/media/audio/".length));
      return;
    }

    if (rawPath.startsWith("/media/video/")) {
      await serveMediaFile(req, res, resolvedVideoDir, rawPath.slice("/media/video/".length));
      return;
    }

    await serveStaticFile(req, res, rawPath);
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendText(res, 500, "Internal Server Error");
      } else {
        try {
          res.end();
        } catch {
          // Ignore write errors on closing stream
        }
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || "/", "http://localhost");
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    if (parsedUrl.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const upgradeHeader = String(req.headers.upgrade || "").toLowerCase();
    const rawKey = req.headers["sec-websocket-key"];
    const wsKey = typeof rawKey === "string" ? rawKey.trim() : "";

    if (upgradeHeader !== "websocket" || !wsKey) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash("sha1")
      .update(wsKey + WS_GUID)
      .digest("base64");

    const rawRole = parsedUrl.searchParams.get("role");
    const role =
      rawRole === "obs" || rawRole === "operator" || rawRole === "projector" ? rawRole : "unknown";
    const rawClientId = parsedUrl.searchParams.get("clientId");
    const clientId =
      rawClientId && rawClientId.trim().length > 0 ? rawClientId.trim().slice(0, 128) : `ws-${++wsSeq}`;

    try {
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${acceptKey}`,
          "",
          "",
        ].join("\r\n"),
      );
      socket.setNoDelay(true);
    } catch {
      socket.destroy();
      return;
    }

    const wsClient = {
      socket,
      role,
      clientId,
      lastPongMs: Date.now(),
      closed: false,
      destroy() {
        cleanup(true);
      },
    };

    let rxBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let fragOpcode = null;
    let fragChunks = [];
    let fragBytes = 0;

    function cleanup(forceDestroy = false) {
      if (!wsClient.closed) {
        wsClient.closed = true;
        wsClients.delete(wsClient);

        let obsChanged = false;
        for (const [key, entry] of [...obsClients.entries()]) {
          if (entry.socket === wsClient) {
            obsClients.delete(key);
            obsChanged = true;
            recordLog("info", "server", "obs.disconnect", { clientId: key });
          }
        }
        if (obsChanged) {
          broadcastObsTelemetry();
        }
      }

      if (forceDestroy && !socket.destroyed) {
        socket.destroy();
      }
    }

    function sendCloseAndFinish(code, reason = "") {
      if (wsClient.closed) {
        return;
      }
      if (!socket.destroyed && socket.writable) {
        const reasonBuf = reason ? Buffer.from(reason, "utf8").subarray(0, 123) : Buffer.alloc(0);
        const closePayload = Buffer.allocUnsafe(2 + reasonBuf.length);
        closePayload.writeUInt16BE(code, 0);
        if (reasonBuf.length > 0) {
          reasonBuf.copy(closePayload, 2);
        }
        try {
          socket.end(encodeWsFrame(0x8, closePayload));
        } catch {
          // Ignore write errors on closing socket
        }
      }
      cleanup(true);
    }

    function handleTextMessage(text) {
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (!isPlainObject(msg)) {
        return;
      }

      if (msg.type === "OPERATOR_SYNC" && isPlainObject(msg.state)) {
        applySyncUpdate(msg.state);
      } else if (msg.type === "OBS_STATUS") {
        const targetClientId =
          typeof msg.clientId === "string" && msg.clientId.trim().length > 0
            ? msg.clientId.trim().slice(0, 128)
            : wsClient.clientId;
        if (targetClientId !== wsClient.clientId && obsClients.get(wsClient.clientId)?.socket === wsClient) {
          obsClients.delete(wsClient.clientId);
        }
        wsClient.clientId = targetClientId;
        upsertObsClient(targetClientId, msg, { transport: "ws", socketRef: wsClient });
        broadcastObsTelemetry();
      } else if (msg.type === "PING") {
        sendWsJson(wsClient, { type: "PONG", serverNowMs: Date.now() });
      }
    }

    function processBuffer() {
      if (rxBuf.length > MAX_WS_BUFFER_BYTES) {
        sendCloseAndFinish(1009, "Buffer Too Large");
        return;
      }

      while (rxBuf.length >= 2 && !wsClient.closed) {
        const b0 = rxBuf[0];
        const b1 = rxBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const rsv = b0 & 0x70;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;

        if (rsv !== 0 || !masked) {
          sendCloseAndFinish(1002, "Protocol Error");
          return;
        }

        let offset = 2;
        if (payloadLen === 126) {
          if (rxBuf.length < 4) {
            break;
          }
          payloadLen = rxBuf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (rxBuf.length < 10) {
            break;
          }
          const bigLen = rxBuf.readBigUInt64BE(2);
          if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
            sendCloseAndFinish(1009, "Message Too Big");
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
          sendCloseAndFinish(1009, "Message Too Big");
          return;
        }

        if (opcode >= 0x8 && (!fin || payloadLen > 125)) {
          sendCloseAndFinish(1002, "Invalid Control Frame");
          return;
        }

        const totalFrameBytes = offset + 4 + payloadLen;
        if (rxBuf.length < totalFrameBytes) {
          break;
        }

        const maskKey = rxBuf.subarray(offset, offset + 4);
        const maskedPayload = rxBuf.subarray(offset + 4, totalFrameBytes);
        rxBuf = rxBuf.subarray(totalFrameBytes);

        const payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = maskedPayload[i] ^ maskKey[i & 3];
        }

        if (opcode === 0x8) {
          const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
          const validCloseCode = closeCode >= 1000 && closeCode < 5000 ? closeCode : 1000;
          if (!socket.destroyed && socket.writable) {
            const reply = Buffer.allocUnsafe(2);
            reply.writeUInt16BE(validCloseCode, 0);
            try {
              socket.end(encodeWsFrame(0x8, reply));
            } catch {
              // Ignore write error on closing
            }
          }
          cleanup(false);
          return;
        }

        if (opcode === 0x9) {
          if (!socket.destroyed && socket.writable) {
            try {
              socket.write(encodeWsFrame(0xA, payload));
            } catch {
              cleanup(true);
              return;
            }
          }
          continue;
        }

        if (opcode === 0xA) {
          wsClient.lastPongMs = Date.now();
          continue;
        }

        if (opcode === 0x2) {
          sendCloseAndFinish(1003, "Unsupported Binary Data");
          return;
        }

        if (opcode === 0x1) {
          if (fragOpcode !== null) {
            sendCloseAndFinish(1002, "Expected Continuation Frame");
            return;
          }
          if (fin) {
            handleTextMessage(payload.toString("utf8"));
          } else {
            fragOpcode = 0x1;
            fragChunks = [payload];
            fragBytes = payload.length;
          }
          continue;
        }

        if (opcode === 0x0) {
          if (fragOpcode === null) {
            sendCloseAndFinish(1002, "Unexpected Continuation Frame");
            return;
          }
          fragBytes += payload.length;
          if (fragBytes > MAX_WS_PAYLOAD_BYTES) {
            sendCloseAndFinish(1009, "Message Too Big");
            return;
          }
          fragChunks.push(payload);
          if (fin) {
            const combined = Buffer.concat(fragChunks, fragBytes);
            fragOpcode = null;
            fragChunks = [];
            fragBytes = 0;
            handleTextMessage(combined.toString("utf8"));
          }
          continue;
        }

        sendCloseAndFinish(1002, "Unsupported Opcode");
        return;
      }
    }

    socket.on("data", (chunk) => {
      if (wsClient.closed) {
        return;
      }
      if (rxBuf.length + chunk.length > MAX_WS_BUFFER_BYTES) {
        sendCloseAndFinish(1009, "Buffer Too Large");
        return;
      }
      rxBuf = rxBuf.length === 0 ? Buffer.from(chunk) : Buffer.concat([rxBuf, chunk]);
      processBuffer();
    });

    socket.on("close", () => cleanup(false));
    socket.on("error", () => cleanup(true));

    wsClients.add(wsClient);

    if (role === "obs") {
      upsertObsClient(
        clientId,
        { userAgent: String(req.headers["user-agent"] || "") },
        { transport: "ws", socketRef: wsClient },
      );
      recordLog("info", "server", "obs.connect", {
        clientId,
        userAgent: String(req.headers["user-agent"] || "").slice(0, 256),
      });
    }

    sendWsJson(wsClient, {
      type: "WELCOME",
      serverNowMs: Date.now(),
      state: getSyncState(),
      obsTelemetry: getObsTelemetry(),
      network: getNetworkInfo(),
      kioskState: getKioskState(),
    });

    if (role === "obs") {
      broadcastObsTelemetry();
    }

    if (rxBuf.length > 0) {
      processBuffer();
    }
  });

  async function close() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }

    await stopKioskProcess();
    await logWriteChain;

    for (const wsClient of [...wsClients]) {
      wsClient.closed = true;
      try {
        wsClient.socket.destroy();
      } catch {
        // Ignore already-closed sockets
      }
    }
    wsClients.clear();
    obsClients.clear();

    for (const clientRes of [...sseClients]) {
      try {
        clientRes.end();
      } catch {
        // Ignore already-closed responses
      }
    }
    sseClients.clear();

    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }

    if (!server.listening) {
      return;
    }

    await new Promise((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  return {
    server,
    scanMediaCatalog,
    getSyncState,
    getObsTelemetry,
    getNetworkInfo,
    getKioskState,
    close,
  };
}

function getLanIpv4Addresses() {
  const addresses = [];
  let interfaces = {};
  try {
    interfaces = os.networkInterfaces();
  } catch {
    return addresses;
  }
  for (const entries of Object.values(interfaces)) {
    if (!Array.isArray(entries)) {
      continue;
    }
    for (const entry of entries) {
      if ((entry.family === "IPv4" || entry.family === 4) && !entry.internal) {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || "0.0.0.0";
  const app = createChgkServer();

  let closing = false;
  const shutdown = async () => {
    if (closing) {
      return;
    }
    closing = true;
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  app.server.listen(port, host, () => {
    const addr = app.server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    const lanIps = getLanIpv4Addresses();

    console.log("=========================================================");
    console.log("  ЧТО? ГДЕ? КОГДА? · Сервер звукового и видео-сопровождения");
    console.log("=========================================================");
    console.log(`  Пульт оператора: http://localhost:${actualPort}`);
    console.log(`  Экран проектора: http://localhost:${actualPort}/projector.html`);
    if (lanIps.length > 0) {
      console.log(`  OBS Browser Source: http://${lanIps[0]}:${actualPort}/obs-audio.html`);
      console.log(`  OBS Fallback URL:   http://localhost:${actualPort}/obs-audio.html`);
      console.log("  Доступ по локальной сети (LAN / OBS / второй ПК):");
      for (const ip of lanIps) {
        console.log(`    - Пульт:    http://${ip}:${actualPort}`);
        console.log(`    - Проектор: http://${ip}:${actualPort}/projector.html`);
        console.log(`    - OBS Звук: http://${ip}:${actualPort}/obs-audio.html`);
      }
    } else {
      console.log(`  OBS Browser Source: http://localhost:${actualPort}/obs-audio.html`);
    }
    console.log("  Памятка OBS Browser Source:");
    console.log("    * Control audio via OBS = ON");
    console.log("    * Shutdown source when not visible = OFF");
    console.log("  Для остановки нажмите Ctrl+C");
    console.log("=========================================================");
  });
}
