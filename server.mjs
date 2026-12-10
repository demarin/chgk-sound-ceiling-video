/**
 * Zero-dependency Node.js HTTP Static, Media Auto-Discovery, HTTP 206 Range & SSE Sync Server.
 */

import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { CUES, IDLE_CEILING_VIDEO } from "./public/js/catalog.js";

const AUDIO_EXTENSIONS = [".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"];
const VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".m4v"];
const MAX_SYNC_BODY_BYTES = 32768;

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
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Missing or malformed manifest must never crash media discovery
  }
  return null;
}

export function createChgkServer({
  rootDir = path.dirname(fileURLToPath(import.meta.url)),
  publicDir,
  mediaDir,
  keepAliveMs = 15000,
} = {}) {
  const resolvedRootDir = path.resolve(rootDir);
  const resolvedPublicDir = path.resolve(publicDir ?? path.join(resolvedRootDir, "public"));
  const resolvedMediaDir = path.resolve(mediaDir ?? path.join(resolvedRootDir, "media"));
  const resolvedAudioDir = path.join(resolvedMediaDir, "audio");
  const resolvedVideoDir = path.join(resolvedMediaDir, "video");

  const sseClients = new Set();
  const syncState = {
    activeCueId: null,
    fadingOutCueIds: [],
    ceilingVideoId: IDLE_CEILING_VIDEO.id,
    transition: null,
    transitionSeq: 0,
    fadeDurationMs: 700,
    masterVolume: 0.9,
    score: { znatoki: 0, viewers: 0 },
    mediaVersion: 0,
    updatedAtMs: Date.now(),
  };

  function getSyncState() {
    return {
      ...syncState,
      fadingOutCueIds: [...syncState.fadingOutCueIds],
      score: { ...syncState.score },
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

  let keepAliveTimer = null;
  if (Number.isFinite(keepAliveMs) && keepAliveMs > 0) {
    keepAliveTimer = setInterval(() => {
      for (const clientRes of [...sseClients]) {
        try {
          clientRes.write(": keepalive\n\n");
        } catch {
          sseClients.delete(clientRes);
        }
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
      manifest && manifest.cues && typeof manifest.cues === "object" && !Array.isArray(manifest.cues)
        ? manifest.cues
        : manifest;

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
      if (override && typeof override === "object" && !Array.isArray(override)) {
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

  function handlePostSync(req, res) {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method Not Allowed" }, { Allow: "POST" });
      return;
    }

    const contentLengthHeader = req.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const declaredLen = Number(contentLengthHeader);
      if (Number.isFinite(declaredLen) && declaredLen > MAX_SYNC_BODY_BYTES) {
        req.resume();
        sendJson(res, 413, { error: "Payload Too Large" });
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
      if (totalBytes > MAX_SYNC_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        req.resume();
        sendJson(res, 413, { error: "Payload Too Large" });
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
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;

      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        sendJson(res, 400, { error: "Invalid JSON payload" });
        return;
      }

      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        sendJson(res, 400, { error: "Sync payload must be a JSON object" });
        return;
      }

      if ("activeCueId" in parsed && (parsed.activeCueId === null || typeof parsed.activeCueId === "string")) {
        syncState.activeCueId = parsed.activeCueId;
      }
      if (Array.isArray(parsed.fadingOutCueIds)) {
        syncState.fadingOutCueIds = parsed.fadingOutCueIds.filter((id) => typeof id === "string");
      }
      if (typeof parsed.ceilingVideoId === "string" && parsed.ceilingVideoId.length > 0) {
        syncState.ceilingVideoId = parsed.ceilingVideoId;
      }
      if (
        "transition" in parsed &&
        (parsed.transition === null || (typeof parsed.transition === "object" && !Array.isArray(parsed.transition)))
      ) {
        syncState.transition = parsed.transition;
      }
      if ("transitionSeq" in parsed && Number.isFinite(Number(parsed.transitionSeq))) {
        syncState.transitionSeq = Number(parsed.transitionSeq);
      }
      if ("fadeDurationMs" in parsed && Number.isFinite(Number(parsed.fadeDurationMs))) {
        syncState.fadeDurationMs = Number(parsed.fadeDurationMs);
      }
      if ("masterVolume" in parsed && Number.isFinite(Number(parsed.masterVolume))) {
        syncState.masterVolume = Number(parsed.masterVolume);
      }
      if (parsed.score && typeof parsed.score === "object" && !Array.isArray(parsed.score)) {
        if ("znatoki" in parsed.score && Number.isFinite(Number(parsed.score.znatoki))) {
          syncState.score.znatoki = Number(parsed.score.znatoki);
        }
        if ("viewers" in parsed.score && Number.isFinite(Number(parsed.score.viewers))) {
          syncState.score.viewers = Number(parsed.score.viewers);
        }
      }
      if ("mediaVersion" in parsed && Number.isFinite(Number(parsed.mediaVersion))) {
        syncState.mediaVersion = Number(parsed.mediaVersion);
      }

      syncState.updatedAtMs = Date.now();
      const snapshot = getSyncState();
      broadcastSse("sync", snapshot);

      sendJson(res, 200, {
        ok: true,
        clients: sseClients.size,
        state: snapshot,
      });
    });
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
      handlePostSync(req, res);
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

  async function close() {
    if (keepAliveTimer) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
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
      console.log("  Доступ по локальной сети (LAN / OBS / второй ПК):");
      for (const ip of lanIps) {
        console.log(`    - Пульт:    http://${ip}:${actualPort}`);
        console.log(`    - Проектор: http://${ip}:${actualPort}/projector.html`);
      }
    }
    console.log("  Для остановки нажмите Ctrl+C");
    console.log("=========================================================");
  });
}
