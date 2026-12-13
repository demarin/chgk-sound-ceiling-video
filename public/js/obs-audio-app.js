/**
 * OBS Browser Source Invisible Audio Bridge Application.
 * Connects via WebSocket (/ws?role=obs) + SSE (/api/events) fallback,
 * preloads media/audio/* into RAM AudioBuffers, and supports mid-track catch-up.
 */

import { getCueById } from "./catalog.js";
import { ChgkAudioEngine } from "./audio-engine.js";

const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000];
const HTTP_HEARTBEAT_INTERVAL_MS = 15000;

function initObsAudioApp() {
  const hudEl = document.getElementById("obs-debug-hud");
  const connStatusEl = document.getElementById("obs-conn-status");
  const cacheStatusEl = document.getElementById("obs-cache-status");
  const activeCueEl = document.getElementById("obs-active-cue");
  const unlockBannerEl = document.getElementById("obs-unlock-banner");

  const params = new URLSearchParams(globalThis.location?.search ?? "");
  const showHud = params.get("debug") === "1" || params.get("hud") === "1";
  if (hudEl && showHud) {
    hudEl.classList.add("is-visible");
  }

  const clientId =
    globalThis.crypto?.randomUUID?.() ??
    `obs-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  let ws = null;
  let es = null;
  let reconnectTimer = null;
  let heartbeatTimer = null;
  let backoffIdx = 0;
  let disposed = false;

  let lastSessionId = null;
  let lastTransitionSeq = -1;
  let lastMediaVersion = -1;
  let lastActiveCueId = null;
  let bannerDismissed = false;
  let wsConnected = false;
  let sseConnected = false;

  const audioEngine = new ChgkAudioEngine({
    initialVolume: 0.9,
    onPreloadProgress: () => {
      updateHud();
      reportObsStatus();
    },
  });

  function updateHud() {
    if (!showHud) {
      return;
    }
    if (connStatusEl) {
      if (wsConnected) {
        connStatusEl.textContent = "● WS Подключён";
        connStatusEl.classList.add("is-connected");
      } else if (sseConnected) {
        connStatusEl.textContent = "● SSE Подключён";
        connStatusEl.classList.add("is-connected");
      } else {
        connStatusEl.textContent = "○ Переподключение...";
        connStatusEl.classList.remove("is-connected");
      }
    }
    if (cacheStatusEl) {
      const stats = audioEngine.getPreloadStats();
      cacheStatusEl.textContent = `RAM кэш: ${stats.preloadedCount}/${stats.totalAudioFiles}${stats.loading ? "…" : ""}`;
    }
    if (activeCueEl) {
      const cue = lastActiveCueId ? getCueById(lastActiveCueId) : null;
      activeCueEl.textContent = cue ? cue.title : "Ожидание сигнала";
    }
  }

  function updateUnlockBanner() {
    if (!unlockBannerEl) {
      return;
    }
    const unlocked = audioEngine.isUnlocked();
    if (unlocked || bannerDismissed || Boolean(globalThis.window?.obsstudio)) {
      unlockBannerEl.hidden = true;
      unlockBannerEl.classList.remove("is-visible");
      return;
    }
    unlockBannerEl.hidden = false;
    unlockBannerEl.classList.add("is-visible");
  }

  function reportObsStatus() {
    if (disposed) {
      return;
    }
    const stats = audioEngine.getPreloadStats();
    const payload = {
      type: "OBS_STATUS",
      clientId,
      preloadedCount: stats.preloadedCount,
      totalAudioFiles: stats.totalAudioFiles,
      audioUnlocked: audioEngine.isUnlocked(),
      activeCueId: lastActiveCueId,
      userAgent: globalThis.navigator?.userAgent ?? "",
    };

    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
        return;
      } catch {
        // Fall through to HTTP status report
      }
    }

    if (typeof globalThis.fetch === "function") {
      fetch("/api/obs-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => {
        // Non-blocking telemetry fallback
      });
    }
  }

  async function attemptUnlock() {
    const ok = await audioEngine.unlock();
    if (ok) {
      bannerDismissed = true;
    }
    updateUnlockBanner();
    updateHud();
    reportObsStatus();
    return ok;
  }

  unlockBannerEl?.addEventListener("click", () => {
    bannerDismissed = true;
    void attemptUnlock();
  });

  async function refreshAndPreload() {
    if (disposed || typeof globalThis.fetch !== "function") {
      return;
    }
    try {
      const res = await fetch("/api/media", { cache: "no-store" });
      if (!res.ok) {
        return;
      }
      const data = await res.json();
      audioEngine.updateMediaMap(data);
      updateHud();
      await audioEngine.preloadAllAudio();
    } catch {
      // Keep running with existing cache / Web Audio synth fallbacks
    } finally {
      updateHud();
      reportObsStatus();
    }
  }

  let preloadChain = refreshAndPreload();
  const initialPreloadPromise = preloadChain;

  function scheduleMediaRefresh() {
    preloadChain = preloadChain.then(() => refreshAndPreload());
  }

  async function applySyncState(state, { serverNowMs = Date.now(), isInitial = false } = {}) {
    if (!state || typeof state !== "object" || disposed) {
      return;
    }

    if (Number.isFinite(Number(state.masterVolume))) {
      audioEngine.setMasterVolume(Number(state.masterVolume));
    }

    if (
      state.echoCutMs !== null &&
      state.echoCutMs !== undefined &&
      state.echoCutMs !== "" &&
      typeof state.echoCutMs !== "boolean" &&
      Number.isFinite(Number(state.echoCutMs))
    ) {
      audioEngine.setEchoCutMs(Number(state.echoCutMs));
    }

    const incomingMediaVer = Number.isFinite(Number(state.mediaVersion))
      ? Number(state.mediaVersion)
      : -1;
    if (incomingMediaVer > lastMediaVersion) {
      const prevMediaVer = lastMediaVersion;
      lastMediaVersion = incomingMediaVer;
      if (prevMediaVer >= 0 && incomingMediaVer > 0) {
        scheduleMediaRefresh();
      }
    }

    const sessionId = state.transition?.sessionId ?? null;
    const seq = Number.isFinite(Number(state.transitionSeq)) ? Number(state.transitionSeq) : 0;

    const prevSeq = lastTransitionSeq;
    const isFirst = prevSeq === -1;
    const isNewSession = Boolean(sessionId && sessionId !== lastSessionId);
    const isSeqJump = !isFirst && seq > prevSeq + 1;

    if (!isFirst && !isNewSession && seq <= prevSeq) {
      return;
    }

    if (sessionId) {
      lastSessionId = sessionId;
    }
    lastTransitionSeq = seq;
    lastActiveCueId = state.activeCueId ?? null;
    updateHud();

    const fadeDurationMs = Number.isFinite(Number(state.fadeDurationMs))
      ? Number(state.fadeDurationMs)
      : 700;
    const echoCutMs =
      state.echoCutMs !== null &&
      state.echoCutMs !== undefined &&
      state.echoCutMs !== "" &&
      typeof state.echoCutMs !== "boolean" &&
      Number.isFinite(Number(state.echoCutMs))
        ? Number(state.echoCutMs)
        : audioEngine.getEchoCutMs();

    if (isInitial || isFirst || isNewSession || isSeqJump) {
      const waitStartMs = Date.now();
      await initialPreloadPromise;
      if (disposed || lastTransitionSeq !== seq || (sessionId && lastSessionId !== sessionId)) {
        return;
      }
      const waitDeltaSec = Math.max(0, (Date.now() - waitStartMs) / 1000);

      let baseOffsetSec = 0;
      if (Number.isFinite(Number(state.elapsedSec)) && Number(state.elapsedSec) > 0) {
        baseOffsetSec = Number(state.elapsedSec);
      } else if (Number.isFinite(Number(state.transition?.startedAtMs))) {
        baseOffsetSec = Math.max(0, (serverNowMs - Number(state.transition.startedAtMs)) / 1000);
      }
      const offsetSec = Math.max(0, baseOffsetSec + waitDeltaSec);

      const cue = state.activeCueId ? getCueById(state.activeCueId) : null;
      if (cue && !cue.visualOnly && !Boolean(state.audioEnded) && offsetSec < cue.durationSec - 0.1) {
        audioEngine.fadeOutAll(Math.min(250, fadeDurationMs));
        void audioEngine.startCue(cue.id, {
          isCrossfade: false,
          fadeDurationMs,
          offsetSec,
        });
      } else {
        audioEngine.fadeOutAll(fadeDurationMs);
      }
      reportObsStatus();
      return;
    }

    // Live sequential transition
    const cmd = state.transition;
    if (cmd && typeof cmd === "object") {
      switch (cmd.type) {
        case "START":
        case "FADE_OUT_TO_IDLE":
        case "CROSSFADE":
        case "PANIC_FADE_ALL":
          audioEngine.executeCommand({
            ...cmd,
            fadeDurationMs: cmd.fadeDurationMs ?? fadeDurationMs,
            echoCutMs: cmd.echoCutMs ?? echoCutMs,
          });
          break;
        case "ECHO_CUT_CHANGED":
          audioEngine.setEchoCutMs(cmd.echoCutMs ?? echoCutMs);
          break;
        case "NATURAL_END_TO_IDLE":
          audioEngine.fadeOutAll(150);
          break;
        case "AUDIO_ENDED_HOLD_VIDEO":
          audioEngine.fadeOutAll(120);
          break;
        default:
          break;
      }
    }
    reportObsStatus();
  }

  function scheduleWsReconnect() {
    if (disposed || reconnectTimer !== null) {
      return;
    }
    const delay = RECONNECT_DELAYS_MS[Math.min(backoffIdx, RECONNECT_DELAYS_MS.length - 1)];
    backoffIdx = Math.min(backoffIdx + 1, RECONNECT_DELAYS_MS.length - 1);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWebSocket();
    }, delay);
  }

  function connectWebSocket() {
    if (disposed || typeof globalThis.WebSocket !== "function") {
      return;
    }
    const proto = globalThis.location?.protocol === "https:" ? "wss:" : "ws:";
    const host = globalThis.location?.host ?? "localhost:3000";
    const wsUrl = `${proto}//${host}/ws?role=obs&clientId=${encodeURIComponent(clientId)}`;

    try {
      ws = new WebSocket(wsUrl);
    } catch {
      scheduleWsReconnect();
      return;
    }

    const socketRef = ws;

    socketRef.addEventListener("open", () => {
      if (disposed || ws !== socketRef) {
        return;
      }
      wsConnected = true;
      backoffIdx = 0;
      updateHud();
      reportObsStatus();
    });

    socketRef.addEventListener("message", (event) => {
      if (disposed || ws !== socketRef) {
        return;
      }
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") {
        return;
      }
      if (msg.type === "WELCOME") {
        void applySyncState(msg.state, {
          serverNowMs: Number(msg.serverNowMs) || Date.now(),
          isInitial: true,
        });
      } else if (msg.type === "SYNC_STATE") {
        void applySyncState(msg.state, {
          serverNowMs: Number(msg.serverNowMs) || Date.now(),
          isInitial: false,
        });
      }
    });

    socketRef.addEventListener("close", () => {
      if (ws === socketRef) {
        wsConnected = false;
        ws = null;
        updateHud();
        scheduleWsReconnect();
      }
    });

    socketRef.addEventListener("error", () => {
      if (ws === socketRef) {
        wsConnected = false;
        updateHud();
      }
    });
  }

  function connectSseFallback() {
    if (disposed || typeof globalThis.EventSource !== "function") {
      return;
    }
    es = new EventSource("/api/events");

    es.addEventListener("open", () => {
      sseConnected = true;
      updateHud();
    });

    es.addEventListener("error", () => {
      sseConnected = false;
      updateHud();
    });

    es.addEventListener("sync", (event) => {
      sseConnected = true;
      try {
        const state = JSON.parse(event.data);
        void applySyncState(state, { serverNowMs: Date.now(), isInitial: false });
      } catch {
        // Ignore malformed SSE payload
      }
    });
  }

  // Boot audio unlock, transports, and HTTP heartbeat fallback
  void attemptUnlock();
  connectWebSocket();
  connectSseFallback();

  heartbeatTimer = setInterval(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      reportObsStatus();
    }
  }, HTTP_HEARTBEAT_INTERVAL_MS);

  globalThis.window?.addEventListener("pagehide", () => {
    disposed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    try {
      ws?.close();
    } catch {
      // Ignore WS close errors
    }
    es?.close();
    audioEngine.dispose();
  });
}

if (typeof document !== "undefined") {
  initObsAudioApp();
}
