/**
 * TV «Что? Где? Когда?» Operator Console Application.
 * Coordinates TransitionController, ChgkAudioEngine, ChgkVideoEngine, hotkeys, and Projector sync.
 */

import { CUES, IDLE_CEILING_VIDEO, getCueById, getCuesByCategory } from "./catalog.js";
import { TransitionController } from "./transition-controller.js";
import { ChgkAudioEngine } from "./audio-engine.js";
import { ChgkVideoEngine } from "./video-engine.js";

const CEILING_CHANGING_COMMANDS = new Set([
  "START",
  "FADE_OUT_TO_IDLE",
  "CROSSFADE",
  "NATURAL_END_TO_IDLE",
  "PANIC_FADE_ALL",
]);

const WS_RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000];

export class ScreenTargetController {
  #projectorWindow = null;
  #url;
  #targetName;
  #displays = [];
  #selectedDisplayId = null;
  #nativeKioskSupported = false;
  #kioskActive = false;
  #screenDetailedById = new Map();
  #onStateChange;

  constructor({ url = "/projector.html", targetName = "chgk-projector", onStateChange = null } = {}) {
    this.#url = url;
    this.#targetName = targetName;
    this.#onStateChange = typeof onStateChange === "function" ? onStateChange : null;
  }

  #notifyChange() {
    this.#onStateChange?.({
      displays: this.getDisplays(),
      selectedDisplay: this.getSelectedDisplay(),
      nativeKioskSupported: this.#nativeKioskSupported,
      isOpen: this.isOpen(),
    });
  }

  getWindow() {
    if (this.#projectorWindow && !this.#projectorWindow.closed) {
      return this.#projectorWindow;
    }
    this.#projectorWindow = null;
    return null;
  }

  getDisplays() {
    return this.#displays.map((d) => ({ ...d, bounds: { ...d.bounds } }));
  }

  setSelectedDisplay(id) {
    if (id === null || id === undefined || id === "") {
      this.#selectedDisplayId = null;
      this.#notifyChange();
      return null;
    }
    const found = this.#displays.find((d) => d.id === id) ?? null;
    if (found) {
      this.#selectedDisplayId = found.id;
    }
    this.#notifyChange();
    return this.getSelectedDisplay();
  }

  getSelectedDisplay() {
    if (this.#displays.length === 0) {
      return null;
    }
    const match = this.#displays.find((d) => d.id === this.#selectedDisplayId);
    return match ?? this.#displays[0];
  }

  isOpen() {
    return Boolean(this.#kioskActive || this.getWindow());
  }

  syncKioskState(kioskState) {
    this.#kioskActive = Boolean(kioskState?.active);
    this.#notifyChange();
  }

  async detectDisplays({ requestBrowserPermission = false } = {}) {
    let nativeDisplays = [];
    this.#screenDetailedById.clear();

    if (typeof globalThis.fetch === "function") {
      try {
        const res = await fetch("/api/displays", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          this.#nativeKioskSupported = Boolean(data.nativeKioskSupported);
          this.#kioskActive = Boolean(data.kioskState?.active);
          if (Array.isArray(data.displays)) {
            nativeDisplays = data.displays.map((d) => ({
              ...d,
              bounds: { ...d.bounds },
              source: d.source || "native",
            }));
          }
        }
      } catch {
        // Continue to browser screen details fallback
      }
    }

    let browserScreens = [];
    const getScreenDetailsFn = globalThis.window?.getScreenDetails;
    if (typeof getScreenDetailsFn === "function") {
      let canQuery = Boolean(requestBrowserPermission);
      if (!canQuery && typeof globalThis.navigator?.permissions?.query === "function") {
        try {
          const perm = await globalThis.navigator.permissions.query({ name: "window-management" });
          canQuery = perm?.state === "granted";
        } catch {
          canQuery = false;
        }
      }

      if (canQuery) {
        try {
          const details = await getScreenDetailsFn.call(globalThis.window);
          if (Array.isArray(details?.screens)) {
            browserScreens = details.screens;
          }
        } catch {
          // Permission denied or unavailable
        }
      }
    }

    if (nativeDisplays.length > 0) {
      for (const nd of nativeDisplays) {
        const matchedScreen = browserScreens.find((s) => {
          const sx = Number.isFinite(s.left) ? s.left : (s.availLeft ?? 0);
          const sy = Number.isFinite(s.top) ? s.top : (s.availTop ?? 0);
          return Math.abs(nd.bounds.x - sx) <= 24 && Math.abs(nd.bounds.y - sy) <= 24;
        });
        if (matchedScreen) {
          this.#screenDetailedById.set(nd.id, matchedScreen);
        }
      }
      this.#displays = nativeDisplays;
    } else if (browserScreens.length > 0) {
      this.#displays = browserScreens.map((s, idx) => {
        const x = Number.isFinite(s.left) ? s.left : (s.availLeft ?? 0);
        const y = Number.isFinite(s.top) ? s.top : (s.availTop ?? 0);
        const width = Number.isFinite(s.width) && s.width > 0 ? s.width : (s.availWidth ?? 1280);
        const height = Number.isFinite(s.height) && s.height > 0 ? s.height : (s.availHeight ?? 720);
        const availX = Number.isFinite(s.availLeft) ? s.availLeft : x;
        const availY = Number.isFinite(s.availTop) ? s.availTop : y;
        const availW = Number.isFinite(s.availWidth) && s.availWidth > 0 ? s.availWidth : width;
        const availH = Number.isFinite(s.availHeight) && s.availHeight > 0 ? s.availHeight : height;
        const isPrimary = Boolean(s.isPrimary);
        const id = `browser-screen-${idx + 1}`;
        const baseName = typeof s.label === "string" && s.label.trim() ? s.label.trim() : `Экран ${idx + 1}`;
        const label = `${baseName} (${Math.round(width)}\u00d7${Math.round(height)}${isPrimary ? ", Основной" : ", Внешний"})`;

        this.#screenDetailedById.set(id, s);
        return {
          id,
          label,
          isPrimary,
          bounds: {
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
          },
          popupBounds: {
            x: Math.round(availX),
            y: Math.round(availY),
            width: Math.round(availW),
            height: Math.round(availH),
          },
          source: "browser",
        };
      });
    } else {
      this.#displays = [];
    }

    const stillExists = this.#displays.some((d) => d.id === this.#selectedDisplayId);
    if (!stillExists) {
      const firstExternal = this.#displays.find((d) => !d.isPrimary);
      this.#selectedDisplayId = (firstExternal ?? this.#displays[0])?.id ?? null;
    }

    this.#notifyChange();
    return {
      displays: this.getDisplays(),
      selectedDisplay: this.getSelectedDisplay(),
      nativeKioskSupported: this.#nativeKioskSupported,
      kioskActive: this.#kioskActive,
    };
  }

  async openProjector({ displayId } = {}) {
    const desiredId = displayId !== undefined ? displayId : this.#selectedDisplayId;
    const prevDisplays = this.#displays;

    if (this.#nativeKioskSupported || this.#displays.length === 0) {
      await this.detectDisplays({ requestBrowserPermission: false });
      if (desiredId && this.#displays.some((d) => d.id === desiredId)) {
        this.#selectedDisplayId = desiredId;
        this.#notifyChange();
      } else if (
        desiredId &&
        !desiredId.startsWith("browser-screen-") &&
        prevDisplays.some((d) => d.id === desiredId && !d.isPrimary)
      ) {
        return {
          ok: false,
          error: "DISPLAY_NOT_FOUND",
          message: `Экран «${desiredId}» отключён или не найден.`,
        };
      }
    } else if (displayId !== undefined) {
      this.setSelectedDisplay(displayId);
    }

    const target = this.getSelectedDisplay();

    if (this.#nativeKioskSupported && typeof globalThis.fetch === "function") {
      try {
        const res = await fetch("/api/projector/launch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayId: target?.id ?? undefined,
            bounds: target?.bounds ?? undefined,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.ok === false && data.error === "DISPLAY_NOT_FOUND") {
            this.#notifyChange();
            return {
              ok: false,
              error: data.error,
              message: data.message,
            };
          }
          if (data?.ok && data.mode === "native-kiosk") {
            this.#kioskActive = true;
            this.#notifyChange();
            return {
              ok: true,
              mode: "native-kiosk",
              fullscreen: data.fullscreen !== false,
              warning: data.warning ?? null,
              kioskState: data.kioskState,
              windowRef: null,
              reused: false,
              placement: "native-kiosk",
            };
          }
          if (data?.fallbackToBrowser) {
            this.#nativeKioskSupported = false;
          }
        }
      } catch {
        // Fall through smoothly to browser popup/fullscreen
      }
    }

    const existing = this.getWindow();
    if (existing) {
      try {
        existing.focus();
      } catch {
        // Ignore focus restriction
      }
      this.#notifyChange();
      return { windowRef: existing, reused: true, placement: "existing" };
    }

    const defaultFeatures = "popup,width=1280,height=720";
    let features = defaultFeatures;
    let placement = "default";
    let screenDetailed = target ? this.#screenDetailedById.get(target.id) ?? null : null;

    if (target?.bounds) {
      const b = target.popupBounds ?? target.bounds;
      features = `popup,left=${Math.round(b.x)},top=${Math.round(b.y)},width=${Math.round(b.width)},height=${Math.round(b.height)}`;
      placement = target.isPrimary ? "primary-screen" : "external-screen";
    } else if (typeof globalThis.window?.getScreenDetails === "function") {
      try {
        const details = await globalThis.window.getScreenDetails();
        const screens = Array.isArray(details?.screens) ? details.screens : [];
        const external =
          screens.find((screen) => screen !== details.currentScreen) ||
          screens.find((screen) => !screen.isPrimary);

        if (external) {
          screenDetailed = external;
          const left = Number.isFinite(external.availLeft) ? external.availLeft : external.left ?? 0;
          const top = Number.isFinite(external.availTop) ? external.availTop : external.top ?? 0;
          const width = Number.isFinite(external.availWidth)
            ? external.availWidth
            : external.width ?? 1280;
          const height = Number.isFinite(external.availHeight)
            ? external.availHeight
            : external.height ?? 720;
          features = `popup,left=${Math.round(left)},top=${Math.round(top)},width=${Math.round(width)},height=${Math.round(height)}`;
          placement = "external-screen";
        }
      } catch {
        // Permission denied or unavailable; fall back safely to standard popup
      }
    }

    let win = globalThis.window?.open?.(this.#url, this.#targetName, features) ?? null;
    if (!win && features !== defaultFeatures) {
      placement = "fallback";
      win = globalThis.window?.open?.(this.#url, this.#targetName, defaultFeatures) ?? null;
    }

    if (win) {
      this.#projectorWindow = win;
      try {
        win.focus();
      } catch {
        // Ignore focus restriction
      }
      if (screenDetailed) {
        const tryRequestFullscreen = () => {
          try {
            const reqFs = win.document?.documentElement?.requestFullscreen;
            if (typeof reqFs === "function") {
              Promise.resolve(reqFs.call(win.document.documentElement, { screen: screenDetailed })).catch(
                () => {},
              );
            }
          } catch {
            // Ignore cross-window fullscreen restriction
          }
        };
        win.addEventListener?.("load", tryRequestFullscreen, { once: true });
      }
    }

    this.#notifyChange();
    return { windowRef: win, reused: false, placement };
  }

  async closeProjector() {
    if (this.#kioskActive && typeof globalThis.fetch === "function") {
      try {
        await fetch("/api/projector/close", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      } catch {
        // Ignore network error during close
      }
      this.#kioskActive = false;
    }

    const win = this.getWindow();
    if (win) {
      try {
        win.close();
      } catch {
        // Ignore close restrictions
      }
      this.#projectorWindow = null;
    }

    this.#notifyChange();
    return { ok: true, isOpen: this.isOpen() };
  }
}

function formatSecondsLabel(ms) {
  const safeMs = Number.isFinite(Number(ms)) ? Number(ms) : 0;
  return `${(safeMs / 1000).toFixed(1)} с`;
}

function formatTimeSec(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalTenths = Math.floor(safe * 10 + 1e-6);
  const mins = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const wholeSecs = Math.floor(remTenths / 10);
  const tenths = remTenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(wholeSecs).padStart(2, "0")}.${tenths}`;
}

function isTextInputElement(el) {
  if (!el) {
    return false;
  }
  if (el.isContentEditable) {
    return true;
  }
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    const type = (el.type || "text").toLowerCase();
    return !["range", "checkbox", "radio", "button", "submit", "reset"].includes(type);
  }
  return false;
}

function createCueCardElement(cue) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `cue-card cue-card--${cue.variant}`;
  btn.dataset.cueId = cue.id;
  btn.dataset.category = cue.category;
  btn.dataset.variant = cue.variant;
  btn.dataset.state = "idle";
  btn.setAttribute("aria-pressed", "false");

  const top = document.createElement("span");
  top.className = "cue-card__top";

  const titleWrap = document.createElement("span");
  titleWrap.className = "cue-card__title-wrap";

  const liveDot = document.createElement("span");
  liveDot.className = "cue-card__live-dot";
  liveDot.setAttribute("aria-hidden", "true");

  const titleEl = document.createElement("span");
  titleEl.className = "cue-card__title";
  titleEl.textContent = cue.title;

  titleWrap.append(liveDot, titleEl);

  const hotkeyEl = document.createElement("kbd");
  hotkeyEl.className = "cue-card__hotkey";
  hotkeyEl.textContent = cue.hotkeyLabel;

  top.append(titleWrap, hotkeyEl);

  const subtitleEl = document.createElement("span");
  subtitleEl.className = "cue-card__subtitle";
  subtitleEl.textContent = cue.subtitle;

  const footer = document.createElement("span");
  footer.className = "cue-card__footer";

  const badges = document.createElement("span");
  badges.className = "cue-card__badges";

  const audioBadge = document.createElement("span");
  audioBadge.className = "cue-badge cue-badge--audio";
  audioBadge.textContent = cue.visualOnly ? "БЕЗ ЗВУКА" : "SYNTH";

  const videoBadge = document.createElement("span");
  videoBadge.className = "cue-badge cue-badge--video";
  videoBadge.textContent = "FX";

  const durBadge = document.createElement("span");
  durBadge.className = "cue-badge cue-badge--dur";
  durBadge.textContent = cue.visualOnly ? "∞" : `${cue.durationSec}с`;

  badges.append(audioBadge, videoBadge, durBadge);

  const hintEl = document.createElement("span");
  hintEl.className = "cue-card__state-hint";

  footer.append(badges, hintEl);

  const progressTrack = document.createElement("span");
  progressTrack.className = "cue-card__progress-track";
  progressTrack.setAttribute("aria-hidden", "true");

  const progressFill = document.createElement("span");
  progressFill.className = "cue-card__progress-fill";

  progressTrack.appendChild(progressFill);
  btn.append(top, subtitleEl, footer, progressTrack);

  return {
    el: btn,
    audioBadge,
    videoBadge,
    hintEl,
    progressFill,
  };
}

function initOperatorApp() {
  const zonePrimaryEl = document.getElementById("cue-zone-primary");
  const zoneSecondaryEl = document.getElementById("cue-zone-secondary");
  const previewStageEl = document.getElementById("ceiling-preview-stage");
  const previewLabelEl = document.getElementById("ceiling-preview-label");

  if (!zonePrimaryEl || !zoneSecondaryEl || !previewStageEl) {
    return;
  }

  const audioStatusBadge = document.getElementById("audio-status-badge");
  const mediaCountBadge = document.getElementById("media-count-badge");
  const btnRefreshMedia = document.getElementById("btn-refresh-media");
  const obsStatusBadge = document.getElementById("obs-status-badge");
  const btnCopyObsUrl = document.getElementById("btn-copy-obs-url");

  const nowPlayingTitle = document.getElementById("now-playing-title");
  const nowPlayingSubtitle = document.getElementById("now-playing-subtitle");
  const nowPlayingTimer = document.getElementById("now-playing-timer");
  const nowPlayingProgressBar = document.getElementById("now-playing-progress-bar");
  const nowPlayingProgressFill = document.getElementById("now-playing-progress-fill");

  const scoreZnatokiDec = document.getElementById("score-znatoki-dec");
  const scoreZnatokiVal = document.getElementById("score-znatoki-val");
  const scoreZnatokiInc = document.getElementById("score-znatoki-inc");
  const scoreViewersDec = document.getElementById("score-viewers-dec");
  const scoreViewersVal = document.getElementById("score-viewers-val");
  const scoreViewersInc = document.getElementById("score-viewers-inc");
  const btnScoreReset = document.getElementById("btn-score-reset");

  const sliderMasterVolume = document.getElementById("slider-master-volume");
  const labelMasterVolume = document.getElementById("label-master-volume");
  const sliderFadeDuration = document.getElementById("slider-fade-duration");
  const labelFadeDuration = document.getElementById("label-fade-duration");
  const sliderEchoCut = document.getElementById("slider-echo-cut");
  const labelEchoCut = document.getElementById("label-echo-cut");
  const toggleHotkeys = document.getElementById("toggle-hotkeys");
  const selectProjectorDisplay = document.getElementById("select-projector-display");
  const btnDetectDisplays = document.getElementById("btn-detect-displays");
  const btnOpenProjector = document.getElementById("btn-open-projector");
  const btnCloseProjector = document.getElementById("btn-close-projector");
  const btnPanicStop = document.getElementById("btn-panic-stop");

  const sessionId =
    globalThis.crypto?.randomUUID?.() ??
    `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const cardByCueId = new Map();
  const hotkeyToCueId = new Map(CUES.map((cue) => [cue.hotkey, cue.id]));

  let masterVolume = Number(sliderMasterVolume?.value ?? 90) / 100;
  const score = { znatoki: 0, viewers: 0 };
  let mediaVersion = 0;
  let lastCommand = null;
  let syncPostChain = Promise.resolve();
  let operatorWs = null;
  let wsReconnectTimer = null;
  let wsBackoffIdx = 0;
  let pageDisposed = false;
  let obsAudioCopyUrl = `${globalThis.location?.origin ?? ""}/obs-audio.html`;
  let copyFlashTimer = null;
  let volumeSyncTimer = null;

  let lastRenderedDisplaysKey = null;

  function renderDisplaySelectorState() {
    if (selectProjectorDisplay) {
      const displays = screenTarget.getDisplays();
      const selected = screenTarget.getSelectedDisplay();
      const nextKey = displays.map((d) => `${d.id}:${d.label}`).join("|");

      if (nextKey !== lastRenderedDisplaysKey) {
        lastRenderedDisplaysKey = nextKey;
        selectProjectorDisplay.innerHTML = "";

        if (displays.length === 0) {
          const opt = document.createElement("option");
          opt.value = "";
          opt.textContent = "Экран: Авто (Окно браузера)";
          selectProjectorDisplay.appendChild(opt);
        } else {
          for (const d of displays) {
            const opt = document.createElement("option");
            opt.value = d.id;
            opt.textContent = d.label;
            selectProjectorDisplay.appendChild(opt);
          }
        }
      }

      if (selected?.id) {
        selectProjectorDisplay.value = selected.id;
      }
    }

    if (btnCloseProjector) {
      btnCloseProjector.hidden = !screenTarget.isOpen();
    }
  }

  const screenTarget = new ScreenTargetController({
    onStateChange: () => {
      renderDisplaySelectorState();
    },
  });
  const previewVideoEngine = new ChgkVideoEngine(previewStageEl, { isPreview: true });

  const controller = new TransitionController({
    fadeDurationMs: Number(sliderFadeDuration?.value ?? 1800),
    echoCutMs: Number(sliderEchoCut?.value ?? 1200),
  });

  let preloadChain = Promise.resolve();

  const audioEngine = new ChgkAudioEngine({
    initialVolume: masterVolume,
    initialEchoCutMs: controller.getEchoCutMs(),
    onNaturalEnd: (cueId) => {
      controller.notifyTrackEnded(cueId);
    },
    onFadeComplete: (cueId) => {
      controller.notifyFadeCompleted(cueId);
    },
    onPreloadProgress: () => {
      updateAudioStatusBadge();
    },
  });

  const channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel("chgk-show-bus") : null;

  function updateAudioStatusBadge() {
    if (!audioStatusBadge) {
      return;
    }
    const stats = audioEngine.getPreloadStats();
    const ramSuffix =
      stats.totalAudioFiles > 0
        ? stats.loading
          ? ` · Кэш RAM ${stats.preloadedCount}/${stats.totalAudioFiles}…`
          : ` · RAM ${stats.preloadedCount}/${stats.totalAudioFiles}`
        : "";
    if (audioEngine.isUnlocked()) {
      audioStatusBadge.textContent = `Аудио: Прогрето${ramSuffix}`;
      audioStatusBadge.classList.remove("is-standby");
      audioStatusBadge.classList.add("is-ready");
    } else {
      audioStatusBadge.textContent = `Аудио: Ожидает клика${ramSuffix}`;
      audioStatusBadge.classList.remove("is-ready");
      audioStatusBadge.classList.add("is-standby");
    }
  }

  function unlockAudio() {
    return audioEngine.unlock().then(() => {
      updateAudioStatusBadge();
    });
  }

  function postOperatorLog(event, data = {}, level = "info") {
    if (typeof globalThis.fetch !== "function") {
      return;
    }
    try {
      void fetch("/api/logs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level, source: "operator", event, data }),
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Non-blocking diagnostic telemetry
    }
  }

  function buildSyncPayload(cmd, snapshot) {
    const transitionPayload = cmd
      ? { ...cmd, sessionId, startedAtMs: snapshot.startedAtMs }
      : { type: "INIT", sessionId, startedAtMs: snapshot.startedAtMs };

    return {
      activeCueId: snapshot.activeCueId,
      fadingOutCueIds: [...snapshot.fadingOutCueIds],
      ceilingVideoId: snapshot.ceilingVideoId,
      audioEnded: controller.isAudioEnded(),
      transition: transitionPayload,
      transitionSeq: snapshot.transitionSeq,
      fadeDurationMs: snapshot.fadeDurationMs,
      echoCutMs: controller.getEchoCutMs(),
      masterVolume,
      score: { ...score },
      mediaVersion,
    };
  }

  function updateObsStatusBadge(obsTelemetry) {
    if (!obsStatusBadge) {
      return;
    }
    const count = Number(obsTelemetry?.connectedCount) || 0;
    if (count > 0) {
      const preloaded = Number(obsTelemetry?.preloadedCount) || 0;
      const total = Number(obsTelemetry?.totalAudioFiles) || 0;
      obsStatusBadge.textContent = `● OBS: Подключён (Кэш ${preloaded}/${total})`;
      obsStatusBadge.classList.add("is-ready");
      obsStatusBadge.classList.remove("is-standby");
    } else {
      obsStatusBadge.textContent = "OBS: Ожидание";
      obsStatusBadge.classList.remove("is-ready", "is-standby");
    }
  }

  function applyNetworkInfo(network) {
    if (!network || typeof network !== "object") {
      return;
    }
    const preferredUrl =
      (Array.isArray(network.obsAudioUrls) && network.obsAudioUrls[0]) ||
      network.fallbackObsUrl ||
      null;
    if (preferredUrl) {
      obsAudioCopyUrl = preferredUrl;
      if (btnCopyObsUrl) {
        btnCopyObsUrl.title = `Скопировать ссылку для OBS Browser Source: ${preferredUrl}`;
      }
    }
    if (network.obsTelemetry) {
      updateObsStatusBadge(network.obsTelemetry);
    }
  }

  async function refreshNetworkInfo() {
    try {
      const res = await fetch("/api/network", { cache: "no-store" });
      if (!res.ok) {
        return;
      }
      const data = await res.json();
      applyNetworkInfo(data);
    } catch {
      // Keep default URL on network error
    }
  }

  async function copyTextToClipboard(text) {
    if (globalThis.navigator?.clipboard?.writeText) {
      try {
        await globalThis.navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to textarea copy fallback
      }
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      const copied = document.execCommand("copy");
      document.body.removeChild(ta);
      return copied;
    } catch {
      return false;
    }
  }

  function postServerSync(state) {
    syncPostChain = syncPostChain
      .then(() =>
        fetch("/api/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state),
        }),
      )
      .catch(() => {
        // Non-blocking fallback when server is temporarily unreachable
      });
  }

  function publishSyncState(cmd = lastCommand, snapshot = controller.getSnapshot()) {
    const state = buildSyncPayload(cmd, snapshot);
    channel?.postMessage({ type: "SYNC_STATE", state });
    if (operatorWs && operatorWs.readyState === WebSocket.OPEN) {
      try {
        operatorWs.send(JSON.stringify({ type: "OPERATOR_SYNC", state }));
        return;
      } catch {
        // Fall back to HTTP POST /api/sync
      }
    }
    postServerSync(state);
  }

  function scheduleOperatorWsReconnect() {
    if (pageDisposed || wsReconnectTimer !== null) {
      return;
    }
    const delay = WS_RECONNECT_DELAYS_MS[Math.min(wsBackoffIdx, WS_RECONNECT_DELAYS_MS.length - 1)];
    wsBackoffIdx = Math.min(wsBackoffIdx + 1, WS_RECONNECT_DELAYS_MS.length - 1);
    wsReconnectTimer = setTimeout(() => {
      wsReconnectTimer = null;
      connectOperatorWebSocket();
    }, delay);
  }

  function connectOperatorWebSocket() {
    if (pageDisposed || typeof globalThis.WebSocket !== "function") {
      return;
    }
    const proto = globalThis.location?.protocol === "https:" ? "wss:" : "ws:";
    const host = globalThis.location?.host ?? "localhost:3000";
    const wsUrl = `${proto}//${host}/ws?role=operator&clientId=${encodeURIComponent(sessionId)}`;

    try {
      operatorWs = new WebSocket(wsUrl);
    } catch {
      scheduleOperatorWsReconnect();
      return;
    }

    const socketRef = operatorWs;

    socketRef.addEventListener("open", () => {
      if (pageDisposed || operatorWs !== socketRef) {
        return;
      }
      wsBackoffIdx = 0;
      const state = buildSyncPayload(lastCommand, controller.getSnapshot());
      try {
        socketRef.send(JSON.stringify({ type: "OPERATOR_SYNC", state }));
      } catch {
        // Ignore send errors on closing socket
      }
    });

    socketRef.addEventListener("message", (event) => {
      if (pageDisposed || operatorWs !== socketRef) {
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
        if (msg.obsTelemetry) {
          updateObsStatusBadge(msg.obsTelemetry);
        }
        if (msg.network) {
          applyNetworkInfo(msg.network);
        }
        if (msg.kioskState) {
          screenTarget.syncKioskState(msg.kioskState);
        }
      } else if (msg.type === "OBS_TELEMETRY") {
        updateObsStatusBadge(msg.obsTelemetry);
      } else if (msg.type === "PROJECTOR_STATE") {
        screenTarget.syncKioskState(msg.kioskState);
      }
    });

    socketRef.addEventListener("close", () => {
      if (operatorWs === socketRef) {
        operatorWs = null;
        scheduleOperatorWsReconnect();
      }
    });

    socketRef.addEventListener("error", () => {
      // Close event handles reconnect scheduling
    });
  }

  function renderCueCards() {
    zonePrimaryEl.innerHTML = "";
    zoneSecondaryEl.innerHTML = "";

    for (const category of getCuesByCategory()) {
      const panel = document.createElement("section");
      panel.className = "category-panel";
      panel.dataset.category = category.id;

      const header = document.createElement("div");
      header.className = "category-header";
      const h2 = document.createElement("h2");
      h2.className = "category-title";
      h2.textContent = category.title;
      header.appendChild(h2);
      panel.appendChild(header);

      if (category.id === "answers") {
        const split = document.createElement("div");
        split.className = "cue-answers-split";

        const correctCol = document.createElement("div");
        correctCol.className = "answers-col answers-col--correct";
        const correctTitle = document.createElement("div");
        correctTitle.className = "answers-col-title";
        correctTitle.textContent = "Верный ответ";
        correctCol.appendChild(correctTitle);

        const wrongCol = document.createElement("div");
        wrongCol.className = "answers-col answers-col--wrong";
        const wrongTitle = document.createElement("div");
        wrongTitle.className = "answers-col-title";
        wrongTitle.textContent = "Неверный ответ";
        wrongCol.appendChild(wrongTitle);

        for (const cue of category.cues) {
          const card = createCueCardElement(cue);
          card.el.addEventListener("click", () => handleCueClick(cue.id));
          cardByCueId.set(cue.id, card);
          if (cue.variant === "correct") {
            correctCol.appendChild(card.el);
          } else {
            wrongCol.appendChild(card.el);
          }
        }

        split.append(correctCol, wrongCol);
        panel.appendChild(split);
      } else {
        const grid = document.createElement("div");
        grid.className =
          category.id === "gameplay" ? "cue-grid cue-grid--gameplay" : "cue-grid cue-grid--secondary";

        for (const cue of category.cues) {
          const card = createCueCardElement(cue);
          card.el.addEventListener("click", () => handleCueClick(cue.id));
          cardByCueId.set(cue.id, card);
          grid.appendChild(card.el);
        }
        panel.appendChild(grid);
      }

      if (category.priority === "primary") {
        zonePrimaryEl.appendChild(panel);
      } else {
        zoneSecondaryEl.appendChild(panel);
      }
    }
  }

  function updateCardStates(snapshot) {
    const fadingSet = new Set(snapshot.fadingOutCueIds);
    const audioEnded = controller.isAudioEnded();
    const activeCue = snapshot.activeCueId ? getCueById(snapshot.activeCueId) : null;

    for (const [cueId, card] of cardByCueId.entries()) {
      if (snapshot.activeCueId === cueId) {
        card.el.dataset.state = "active";
        card.el.dataset.videoHold = activeCue?.visualOnly || audioEnded ? "true" : "false";
        card.el.setAttribute("aria-pressed", "true");
        if (activeCue?.visualOnly) {
          card.hintEl.textContent = "Видео титров (цикл) · Клик → вернуть фон";
          card.progressFill.style.width = "100%";
        } else if (audioEnded) {
          card.hintEl.textContent = "Видео (цикл) · Клик → вернуть фон";
          card.progressFill.style.width = "100%";
        } else {
          card.hintEl.textContent = "Повторный клик → обрыв в эхо";
        }
      } else if (fadingSet.has(cueId)) {
        card.el.dataset.state = "fading";
        delete card.el.dataset.videoHold;
        card.el.setAttribute("aria-pressed", "false");
        card.el.classList.remove("is-warn", "is-end");
        card.hintEl.textContent = "Fade Out...";
        card.progressFill.style.width = "0%";
      } else {
        card.el.dataset.state = "idle";
        delete card.el.dataset.videoHold;
        card.el.setAttribute("aria-pressed", "false");
        card.el.classList.remove("is-warn", "is-end");
        card.hintEl.textContent = "";
        card.progressFill.style.width = "0%";
      }
    }

    if (nowPlayingTitle) {
      nowPlayingTitle.textContent = activeCue
        ? activeCue.title
        : "Ожидание · Потолок: Фоновый цикл";
    }
    if (nowPlayingSubtitle) {
      if (activeCue?.visualOnly) {
        nowPlayingSubtitle.textContent = `${activeCue.subtitle} · Без звука, видео идёт по кругу`;
      } else if (activeCue && audioEnded) {
        nowPlayingSubtitle.textContent = `${activeCue.subtitle} · Аудио завершено, видео на потолке идёт по кругу`;
      } else if (activeCue) {
        nowPlayingSubtitle.textContent = `${activeCue.subtitle} · Повторный клик — обрыв в эхо`;
      } else {
        nowPlayingSubtitle.textContent = "Нажмите любую кнопку сигнала или горячую клавишу";
      }
    }
    if (activeCue?.visualOnly) {
      if (nowPlayingTimer) {
        nowPlayingTimer.textContent = "∞ ЦИКЛ";
        nowPlayingTimer.classList.remove("is-warn", "is-end");
      }
      if (nowPlayingProgressBar) {
        nowPlayingProgressBar.classList.remove("is-warn", "is-end");
        nowPlayingProgressBar.setAttribute("aria-valuenow", "100");
      }
      if (nowPlayingProgressFill) {
        nowPlayingProgressFill.style.width = "100%";
        nowPlayingProgressFill.classList.remove("is-warn", "is-end");
      }
      previewVideoEngine.setTimerProgress(null);
    } else if (activeCue && audioEnded) {
      if (nowPlayingProgressFill) {
        nowPlayingProgressFill.style.width = "100%";
      }
      nowPlayingProgressBar?.setAttribute("aria-valuenow", "100");
    } else if (!activeCue) {
      if (nowPlayingTimer) {
        nowPlayingTimer.textContent = "00:00.0 / 00:00.0";
        nowPlayingTimer.classList.remove("is-warn", "is-end");
      }
      if (nowPlayingProgressBar) {
        nowPlayingProgressBar.classList.remove("is-warn", "is-end");
        nowPlayingProgressBar.setAttribute("aria-valuenow", "0");
      }
      if (nowPlayingProgressFill) {
        nowPlayingProgressFill.style.width = "0%";
        nowPlayingProgressFill.classList.remove("is-warn", "is-end");
      }
      previewVideoEngine.setTimerProgress(null);
    }

    if (previewLabelEl) {
      const videoCue =
        snapshot.ceilingVideoId === IDLE_CEILING_VIDEO.id
          ? null
          : getCueById(snapshot.ceilingVideoId);
      previewLabelEl.textContent = videoCue ? videoCue.title : "Фон (Idle)";
    }
  }

  function handleCueClick(cueId) {
    void unlockAudio();
    controller.triggerCue(cueId);
  }

  controller.subscribe((cmd, snapshot) => {
    lastCommand = cmd;
    audioEngine.executeCommand(cmd);

    if (CEILING_CHANGING_COMMANDS.has(cmd.type)) {
      previewVideoEngine.transitionTo(cmd.ceilingVideoId, cmd.fadeDurationMs, {
        startedAtMs: snapshot.startedAtMs,
      });
    }

    updateCardStates(snapshot);
    publishSyncState(cmd, snapshot);
  });

  async function refreshMediaCatalog({ broadcast = false } = {}) {
    try {
      const res = await fetch("/api/media", { cache: "no-store" });
      if (!res.ok) {
        return;
      }
      const data = await res.json();
      audioEngine.updateMediaMap(data);
      preloadChain = preloadChain.then(() => audioEngine.preloadAllAudio()).catch(() => {});
      updateAudioStatusBadge();
      previewVideoEngine.updateMediaMap(data);

      const counts = data.counts ?? { audioFound: 0, videoFound: 0 };
      if (mediaCountBadge) {
        mediaCountBadge.textContent = `Медиафайлы: ${counts.audioFound} аудио / ${counts.videoFound} видео`;
        mediaCountBadge.title = data.idleVideoFile
          ? `Фоновое видео потолка: ${data.idleVideoFile}`
          : "Фон потолка: процедурная Canvas-анимация";
      }

      for (const [cueId, card] of cardByCueId.entries()) {
        const entry = data.cues?.[cueId];
        const cue = getCueById(cueId);
        const hasAudio = Boolean(entry?.audioUrl);
        const hasVideo = Boolean(entry?.videoUrl);

        if (cue?.visualOnly) {
          card.audioBadge.textContent = "БЕЗ ЗВУКА";
          card.audioBadge.classList.add("is-real-media");
          card.audioBadge.title = "Только потолочный видеоэффект (без аудио)";
        } else {
          card.audioBadge.textContent = hasAudio ? "MP3" : "SYNTH";
          card.audioBadge.classList.toggle("is-real-media", hasAudio);
          card.audioBadge.title = entry?.audioFile ?? "Синтезатор Web Audio";
        }

        card.videoBadge.textContent = hasVideo ? "MP4" : "FX";
        card.videoBadge.classList.toggle("is-real-media", hasVideo);
        card.videoBadge.title = entry?.videoFile ?? "Процедурная проекция Canvas";
      }

      if (broadcast) {
        mediaVersion += 1;
        channel?.postMessage({ type: "MEDIA_REFRESH", mediaVersion });
        publishSyncState(lastCommand, controller.getSnapshot());
      }
    } catch {
      // Keep running with synth/canvas fallbacks if media scan fails
    }
  }

  function updateScoreDisplay() {
    if (scoreZnatokiVal) {
      scoreZnatokiVal.textContent = String(score.znatoki);
    }
    if (scoreViewersVal) {
      scoreViewersVal.textContent = String(score.viewers);
    }
    publishSyncState(lastCommand, controller.getSnapshot());
  }

  // Scoreboard handlers
  scoreZnatokiInc?.addEventListener("click", () => {
    score.znatoki += 1;
    updateScoreDisplay();
  });
  scoreZnatokiDec?.addEventListener("click", () => {
    score.znatoki = Math.max(0, score.znatoki - 1);
    updateScoreDisplay();
  });
  scoreViewersInc?.addEventListener("click", () => {
    score.viewers += 1;
    updateScoreDisplay();
  });
  scoreViewersDec?.addEventListener("click", () => {
    score.viewers = Math.max(0, score.viewers - 1);
    updateScoreDisplay();
  });
  btnScoreReset?.addEventListener("click", () => {
    score.znatoki = 0;
    score.viewers = 0;
    updateScoreDisplay();
  });

  // Master controls
  sliderMasterVolume?.addEventListener("input", () => {
    const pct = Number(sliderMasterVolume.value);
    masterVolume = Math.min(1, Math.max(0, pct / 100));
    if (labelMasterVolume) {
      labelMasterVolume.textContent = `${Math.round(masterVolume * 100)}%`;
    }
    audioEngine.setMasterVolume(masterVolume);
    if (volumeSyncTimer === null) {
      volumeSyncTimer = setTimeout(() => {
        volumeSyncTimer = null;
        publishSyncState(lastCommand, controller.getSnapshot());
      }, 50);
    }
  });
  sliderMasterVolume?.addEventListener("change", () => {
    if (volumeSyncTimer !== null) {
      clearTimeout(volumeSyncTimer);
      volumeSyncTimer = null;
    }
    publishSyncState(lastCommand, controller.getSnapshot());
  });

  sliderFadeDuration?.addEventListener("input", () => {
    const ms = Number(sliderFadeDuration.value);
    if (labelFadeDuration) {
      labelFadeDuration.textContent = formatSecondsLabel(ms);
    }
    controller.setFadeDurationMs(ms);
  });

  sliderEchoCut?.addEventListener("input", () => {
    const ms = Number(sliderEchoCut.value);
    if (labelEchoCut) {
      labelEchoCut.textContent = formatSecondsLabel(ms);
    }
    controller.setEchoCutMs(ms);
  });

  btnRefreshMedia?.addEventListener("click", () => {
    void refreshMediaCatalog({ broadcast: true });
  });

  btnCopyObsUrl?.addEventListener("click", () => {
    void copyTextToClipboard(obsAudioCopyUrl).then(() => {
      if (!btnCopyObsUrl) {
        return;
      }
      btnCopyObsUrl.textContent = `✓ Скопировано: ${obsAudioCopyUrl}`;
      if (copyFlashTimer !== null) {
        clearTimeout(copyFlashTimer);
      }
      copyFlashTimer = setTimeout(() => {
        copyFlashTimer = null;
        if (btnCopyObsUrl) {
          btnCopyObsUrl.textContent = "📋 Ссылка для OBS";
        }
      }, 2500);
    });
  });

  selectProjectorDisplay?.addEventListener("change", () => {
    screenTarget.setSelectedDisplay(selectProjectorDisplay.value);
  });

  btnDetectDisplays?.addEventListener("click", () => {
    void screenTarget.detectDisplays({ requestBrowserPermission: true }).then((info) => {
      postOperatorLog("operator.displays_detected", {
        trigger: "manual",
        nativeKioskSupported: info.nativeKioskSupported,
        count: info.displays.length,
        selectedDisplayId: info.selectedDisplay?.id ?? null,
        displays: info.displays.map((d) => ({
          id: d.id,
          isPrimary: d.isPrimary,
          isMirrored: Boolean(d.isMirrored),
          bounds: d.bounds,
        })),
      });
    });
  });

  btnOpenProjector?.addEventListener("click", () => {
    void unlockAudio();
    void screenTarget.openProjector().then((result) => {
      renderDisplaySelectorState();
      if (result?.ok === false && result.message) {
        if (nowPlayingSubtitle) {
          nowPlayingSubtitle.textContent = result.message;
        }
      } else if (result?.warning) {
        if (nowPlayingSubtitle) {
          nowPlayingSubtitle.textContent = result.warning;
        }
      }
      postOperatorLog(
        "operator.projector_open",
        {
          ok: result?.ok !== false,
          mode: result?.mode ?? result?.placement ?? null,
          fullscreen: result?.fullscreen ?? null,
          error: result?.error ?? null,
          warning: result?.warning ?? null,
          selectedDisplayId: screenTarget.getSelectedDisplay()?.id ?? null,
        },
        result?.ok === false ? "warn" : "info",
      );
    });
  });

  btnCloseProjector?.addEventListener("click", () => {
    void screenTarget.closeProjector().then(() => {
      renderDisplaySelectorState();
      postOperatorLog("operator.projector_close", { trigger: "console-button" });
    });
  });

  btnPanicStop?.addEventListener("click", () => {
    void unlockAudio();
    controller.stopAll();
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (event) => {
    if (event.code === "Escape") {
      event.preventDefault();
      void unlockAudio();
      controller.stopAll();
      return;
    }

    if (!toggleHotkeys?.checked) {
      return;
    }
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (isTextInputElement(document.activeElement)) {
      return;
    }

    const cueId = hotkeyToCueId.get(event.code);
    if (cueId) {
      event.preventDefault();
      handleCueClick(cueId);
    }
  });

  // Keep Web Audio unlocked across pointer gestures, window focus, and tab visibility
  const onPointerUnlock = () => {
    if (!audioEngine.isUnlocked()) {
      void unlockAudio();
    }
  };
  document.addEventListener("pointerdown", onPointerUnlock, { passive: true });
  window.addEventListener("focus", () => {
    if (!audioEngine.isUnlocked()) {
      void unlockAudio();
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !audioEngine.isUnlocked()) {
      void unlockAudio();
    }
  });

  // Respond immediately when projector window opens or closes
  if (channel) {
    channel.addEventListener("message", (event) => {
      if (event.data?.type === "PROJECTOR_READY") {
        channel.postMessage({
          type: "SYNC_STATE",
          state: buildSyncPayload(lastCommand, controller.getSnapshot()),
        });
      } else if (event.data?.type === "PROJECTOR_CLOSED") {
        screenTarget.syncKioskState({ active: false });
        postOperatorLog("operator.projector_closed_signal", {
          reason: event.data.reason ?? "unknown",
        });
      }
    });
  }

  window.addEventListener("error", (event) => {
    postOperatorLog(
      "operator.error",
      {
        message: event.message ?? "Unknown error",
        filename: event.filename ?? null,
        lineno: event.lineno ?? null,
        colno: event.colno ?? null,
      },
      "error",
    );
  });

  window.addEventListener("unhandledrejection", (event) => {
    postOperatorLog(
      "operator.unhandledrejection",
      {
        reason:
          event.reason instanceof Error
            ? event.reason.message
            : String(event.reason ?? "Unknown rejection"),
      },
      "error",
    );
  });

  // Telemetry & progress RAF loop
  let telemetryRafId = null;

  let lastShownCloseBtn = false;

  function tickTelemetry() {
    const isProjectorOpen = screenTarget.isOpen();
    if (btnCloseProjector && isProjectorOpen !== lastShownCloseBtn) {
      lastShownCloseBtn = isProjectorOpen;
      btnCloseProjector.hidden = !isProjectorOpen;
    }

    const snapshot = controller.getSnapshot();
    if (snapshot.activeCueId) {
      const cue = getCueById(snapshot.activeCueId);
      const progress = audioEngine.getPlaybackProgress(snapshot.activeCueId);
      const activeCard = cardByCueId.get(snapshot.activeCueId);

      if (cue && progress) {
        const pct = Math.min(100, Math.max(0, progress.progress * 100));
        const warnBeep = cue.beeps.find((b) => b.type === "warn");
        const endBeep = cue.beeps.find((b) => b.type === "end");

        const isEnd = Boolean(endBeep && progress.elapsedSec >= endBeep.atSec);
        const isWarn = Boolean(!isEnd && warnBeep && progress.elapsedSec >= warnBeep.atSec);

        if (nowPlayingTimer) {
          nowPlayingTimer.textContent = `${formatTimeSec(progress.elapsedSec)} / ${formatTimeSec(progress.durationSec)}`;
          nowPlayingTimer.classList.toggle("is-warn", isWarn);
          nowPlayingTimer.classList.toggle("is-end", isEnd);
        }
        if (nowPlayingProgressBar) {
          nowPlayingProgressBar.classList.toggle("is-warn", isWarn);
          nowPlayingProgressBar.classList.toggle("is-end", isEnd);
          nowPlayingProgressBar.setAttribute("aria-valuenow", String(Math.round(pct)));
        }
        if (nowPlayingProgressFill) {
          nowPlayingProgressFill.style.width = `${pct.toFixed(2)}%`;
          nowPlayingProgressFill.classList.toggle("is-warn", isWarn);
          nowPlayingProgressFill.classList.toggle("is-end", isEnd);
        }
        if (activeCard) {
          activeCard.progressFill.style.width = `${pct.toFixed(2)}%`;
          activeCard.el.classList.toggle("is-warn", isWarn);
          activeCard.el.classList.toggle("is-end", isEnd);
        }
        previewVideoEngine.setTimerProgress(progress);
      }
    }

    if (typeof globalThis.requestAnimationFrame === "function") {
      telemetryRafId = globalThis.requestAnimationFrame(tickTelemetry);
    }
  }

  renderCueCards();
  updateCardStates(controller.getSnapshot());
  updateAudioStatusBadge();
  updateObsStatusBadge(null);
  renderDisplaySelectorState();
  connectOperatorWebSocket();
  void refreshNetworkInfo();
  postOperatorLog("operator.boot", {
    screenWidth: globalThis.screen?.width ?? null,
    screenHeight: globalThis.screen?.height ?? null,
    availWidth: globalThis.screen?.availWidth ?? null,
    availHeight: globalThis.screen?.availHeight ?? null,
    devicePixelRatio: globalThis.devicePixelRatio ?? 1,
    innerWidth: globalThis.innerWidth ?? null,
    innerHeight: globalThis.innerHeight ?? null,
    userAgent: globalThis.navigator?.userAgent ?? "",
  });
  void screenTarget.detectDisplays({ requestBrowserPermission: false }).then((info) => {
    postOperatorLog("operator.displays_detected", {
      trigger: "boot",
      nativeKioskSupported: info.nativeKioskSupported,
      count: info.displays.length,
      selectedDisplayId: info.selectedDisplay?.id ?? null,
      displays: info.displays.map((d) => ({
        id: d.id,
        isPrimary: d.isPrimary,
        isMirrored: Boolean(d.isMirrored),
        bounds: d.bounds,
      })),
    });
  });
  void refreshMediaCatalog({ broadcast: false }).then(() => {
    publishSyncState(lastCommand, controller.getSnapshot());
  });

  if (typeof globalThis.requestAnimationFrame === "function") {
    telemetryRafId = globalThis.requestAnimationFrame(tickTelemetry);
  }

  window.addEventListener("pagehide", () => {
    pageDisposed = true;
    if (telemetryRafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(telemetryRafId);
    }
    if (wsReconnectTimer !== null) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (copyFlashTimer !== null) {
      clearTimeout(copyFlashTimer);
      copyFlashTimer = null;
    }
    if (volumeSyncTimer !== null) {
      clearTimeout(volumeSyncTimer);
      volumeSyncTimer = null;
    }
    try {
      operatorWs?.close();
    } catch {
      // Ignore WS close errors
    }
    channel?.close();
    audioEngine.dispose();
    previewVideoEngine.dispose();
  });
}

if (typeof document !== "undefined") {
  initOperatorApp();
}
