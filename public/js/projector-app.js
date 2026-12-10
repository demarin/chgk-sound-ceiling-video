/**
 * Dedicated Ceiling Projector Receiver Page Controller.
 * Syncs ceiling visuals via BroadcastChannel("chgk-show-bus") + SSE EventSource("/api/events").
 */

import { IDLE_CEILING_VIDEO, getCueById } from "./catalog.js";
import { ChgkVideoEngine } from "./video-engine.js";

function initProjectorApp() {
  const stageEl = document.getElementById("projector-stage");
  const hudEl = document.getElementById("projector-hud");
  const syncStatusEl = document.getElementById("projector-sync-status");
  const modeLabelEl = document.getElementById("projector-mode-label");
  const btnFullscreen = document.getElementById("btn-fullscreen");

  if (!stageEl) {
    return;
  }

  const videoEngine = new ChgkVideoEngine(stageEl, { isPreview: false });

  let lastSessionId = null;
  let lastTransitionSeq = -1;
  let lastMediaVersion = -1;
  let mediaRefreshInFlight = null;

  async function refreshMedia() {
    if (mediaRefreshInFlight) {
      return mediaRefreshInFlight;
    }
    mediaRefreshInFlight = (async () => {
      try {
        const res = await fetch("/api/media", { cache: "no-store" });
        if (!res.ok) {
          return;
        }
        const data = await res.json();
        videoEngine.updateMediaMap(data);
      } catch {
        // Keep current canvas/video playback alive on transient network errors
      } finally {
        mediaRefreshInFlight = null;
      }
    })();
    return mediaRefreshInFlight;
  }

  function setSyncIndicator(connected) {
    if (!syncStatusEl) {
      return;
    }
    if (connected) {
      syncStatusEl.textContent = "● Синхронизировано с пультом";
      syncStatusEl.classList.remove("is-reconnecting");
    } else {
      syncStatusEl.textContent = "○ Переподключение к пульту...";
      syncStatusEl.classList.add("is-reconnecting");
    }
  }

  function applySyncState(state) {
    if (!state || typeof state !== "object") {
      return;
    }

    const incomingMediaVer = Number.isFinite(Number(state.mediaVersion))
      ? Number(state.mediaVersion)
      : -1;
    if (incomingMediaVer > lastMediaVersion) {
      lastMediaVersion = incomingMediaVer;
      if (incomingMediaVer > 0) {
        void refreshMedia();
      }
    }

    const sessionId = state.transition?.sessionId ?? null;
    const seq = Number.isFinite(Number(state.transitionSeq)) ? Number(state.transitionSeq) : 0;

    const isInitial = lastTransitionSeq === -1;
    const isNewSession = Boolean(sessionId && sessionId !== lastSessionId);
    const isNewerSeq = seq > lastTransitionSeq;

    if (!isInitial && !isNewSession && !isNewerSeq) {
      return;
    }

    if (sessionId) {
      lastSessionId = sessionId;
    }
    lastTransitionSeq = seq;

    const videoId = state.ceilingVideoId || IDLE_CEILING_VIDEO.id;
    const fadeDurationMs = Number.isFinite(Number(state.fadeDurationMs))
      ? Number(state.fadeDurationMs)
      : 700;
    const startedAtMs = state.transition?.startedAtMs ?? null;

    videoEngine.transitionTo(videoId, fadeDurationMs, { startedAtMs });

    if (modeLabelEl) {
      const cue = videoId === IDLE_CEILING_VIDEO.id ? null : getCueById(videoId);
      modeLabelEl.textContent = cue ? cue.title : "Фон (Idle)";
    }
  }

  // Initial media discovery
  void refreshMedia();

  // Channel 1: Instant same-browser BroadcastChannel sync
  const channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel("chgk-show-bus") : null;

  if (channel) {
    channel.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") {
        return;
      }
      if (msg.type === "SYNC_STATE") {
        setSyncIndicator(true);
        applySyncState(msg.state);
      } else if (msg.type === "MEDIA_REFRESH") {
        const ver = Number(msg.mediaVersion);
        if (Number.isFinite(ver) && ver > lastMediaVersion) {
          lastMediaVersion = ver;
        }
        void refreshMedia();
      }
    });

    channel.postMessage({ type: "PROJECTOR_READY" });
  }

  // Channel 2: Server-Sent Events fallback / cross-device LAN sync
  const es = typeof EventSource === "function" ? new EventSource("/api/events") : null;

  if (es) {
    es.addEventListener("open", () => {
      setSyncIndicator(true);
    });

    es.addEventListener("error", () => {
      setSyncIndicator(false);
    });

    es.addEventListener("sync", (event) => {
      setSyncIndicator(true);
      try {
        const state = JSON.parse(event.data);
        applySyncState(state);
      } catch {
        // Ignore malformed SSE payload
      }
    });
  }

  // Auto-hide HUD & cursor after 2000ms idle
  let hideTimer = null;

  function scheduleHudAutoHide() {
    document.body.classList.remove("cursor-hidden");
    hudEl?.classList.remove("is-hidden");
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
    }
    hideTimer = setTimeout(() => {
      document.body.classList.add("cursor-hidden");
      hudEl?.classList.add("is-hidden");
    }, 2000);
  }

  for (const evtName of ["mousemove", "pointerdown", "keydown"]) {
    window.addEventListener(evtName, scheduleHudAutoHide, { passive: true });
  }
  scheduleHudAutoHide();

  // Fullscreen toggle (button click or double-click stage)
  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen rejection when triggered without user gesture
    }
  }

  btnFullscreen?.addEventListener("click", (e) => {
    e.stopPropagation();
    void toggleFullscreen();
  });

  stageEl.addEventListener("dblclick", () => {
    void toggleFullscreen();
  });

  window.addEventListener("pagehide", () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
    }
    es?.close();
    channel?.close();
    videoEngine.dispose();
  });
}

if (typeof document !== "undefined") {
  initProjectorApp();
}
