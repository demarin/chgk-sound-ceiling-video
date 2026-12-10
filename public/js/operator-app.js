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

export class ScreenTargetController {
  #projectorWindow = null;
  #url;
  #targetName;

  constructor({ url = "/projector.html", targetName = "chgk-projector" } = {}) {
    this.#url = url;
    this.#targetName = targetName;
  }

  getWindow() {
    if (this.#projectorWindow && !this.#projectorWindow.closed) {
      return this.#projectorWindow;
    }
    this.#projectorWindow = null;
    return null;
  }

  async openProjector() {
    const existing = this.getWindow();
    if (existing) {
      try {
        existing.focus();
      } catch {
        // Ignore focus restriction
      }
      return { windowRef: existing, reused: true, placement: "existing" };
    }

    const defaultFeatures = "popup,width=1280,height=720";
    let features = defaultFeatures;
    let placement = "default";

    if (typeof globalThis.window?.getScreenDetails === "function") {
      try {
        const details = await globalThis.window.getScreenDetails();
        const screens = Array.isArray(details?.screens) ? details.screens : [];
        const external =
          screens.find((screen) => screen !== details.currentScreen) ||
          screens.find((screen) => !screen.isPrimary);

        if (external) {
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
    }

    return { windowRef: win, reused: false, placement };
  }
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
  audioBadge.textContent = "SYNTH";

  const videoBadge = document.createElement("span");
  videoBadge.className = "cue-badge cue-badge--video";
  videoBadge.textContent = "FX";

  const durBadge = document.createElement("span");
  durBadge.className = "cue-badge cue-badge--dur";
  durBadge.textContent = `${cue.durationSec}с`;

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
  const toggleHotkeys = document.getElementById("toggle-hotkeys");
  const btnOpenProjector = document.getElementById("btn-open-projector");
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

  const screenTarget = new ScreenTargetController();
  const previewVideoEngine = new ChgkVideoEngine(previewStageEl, { isPreview: true });

  const controller = new TransitionController({
    fadeDurationMs: Number(sliderFadeDuration?.value ?? 700),
  });

  const audioEngine = new ChgkAudioEngine({
    initialVolume: masterVolume,
    onNaturalEnd: (cueId) => {
      controller.notifyTrackEnded(cueId);
    },
    onFadeComplete: (cueId) => {
      controller.notifyFadeCompleted(cueId);
    },
  });

  const channel =
    typeof BroadcastChannel === "function" ? new BroadcastChannel("chgk-show-bus") : null;

  function updateAudioStatusBadge() {
    if (!audioStatusBadge) {
      return;
    }
    if (audioEngine.isUnlocked()) {
      audioStatusBadge.textContent = "Аудио: Активно (Web Audio)";
      audioStatusBadge.classList.remove("is-standby");
      audioStatusBadge.classList.add("is-ready");
    } else {
      audioStatusBadge.textContent = "Аудио: Ожидает клика";
      audioStatusBadge.classList.remove("is-ready");
      audioStatusBadge.classList.add("is-standby");
    }
  }

  function unlockAudio() {
    return audioEngine.unlock().then(() => {
      updateAudioStatusBadge();
    });
  }

  function buildSyncPayload(cmd, snapshot) {
    const transitionPayload = cmd
      ? { ...cmd, sessionId, startedAtMs: snapshot.startedAtMs }
      : { type: "INIT", sessionId, startedAtMs: snapshot.startedAtMs };

    return {
      activeCueId: snapshot.activeCueId,
      fadingOutCueIds: [...snapshot.fadingOutCueIds],
      ceilingVideoId: snapshot.ceilingVideoId,
      transition: transitionPayload,
      transitionSeq: snapshot.transitionSeq,
      fadeDurationMs: snapshot.fadeDurationMs,
      masterVolume,
      score: { ...score },
      mediaVersion,
    };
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
    postServerSync(state);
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

    for (const [cueId, card] of cardByCueId.entries()) {
      if (snapshot.activeCueId === cueId) {
        card.el.dataset.state = "active";
        card.el.setAttribute("aria-pressed", "true");
        card.hintEl.textContent = "Повторный клик → плавный Fade Out";
      } else if (fadingSet.has(cueId)) {
        card.el.dataset.state = "fading";
        card.el.setAttribute("aria-pressed", "false");
        card.el.classList.remove("is-warn", "is-end");
        card.hintEl.textContent = "Fade Out...";
        card.progressFill.style.width = "0%";
      } else {
        card.el.dataset.state = "idle";
        card.el.setAttribute("aria-pressed", "false");
        card.el.classList.remove("is-warn", "is-end");
        card.hintEl.textContent = "";
        card.progressFill.style.width = "0%";
      }
    }

    const activeCue = snapshot.activeCueId ? getCueById(snapshot.activeCueId) : null;
    if (nowPlayingTitle) {
      nowPlayingTitle.textContent = activeCue
        ? activeCue.title
        : "Ожидание · Потолок: Фоновый цикл";
    }
    if (nowPlayingSubtitle) {
      nowPlayingSubtitle.textContent = activeCue
        ? `${activeCue.subtitle} · Повторный клик — плавный Fade Out`
        : "Нажмите любую кнопку сигнала или горячую клавишу";
    }
    if (!activeCue) {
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
        const hasAudio = Boolean(entry?.audioUrl);
        const hasVideo = Boolean(entry?.videoUrl);

        card.audioBadge.textContent = hasAudio ? "MP3" : "SYNTH";
        card.audioBadge.classList.toggle("is-real-media", hasAudio);
        card.audioBadge.title = entry?.audioFile ?? "Синтезатор Web Audio";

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
  });
  sliderMasterVolume?.addEventListener("change", () => {
    publishSyncState(lastCommand, controller.getSnapshot());
  });

  sliderFadeDuration?.addEventListener("input", () => {
    const ms = Number(sliderFadeDuration.value);
    if (labelFadeDuration) {
      labelFadeDuration.textContent = `${ms} мс`;
    }
    controller.setFadeDurationMs(ms);
  });

  btnRefreshMedia?.addEventListener("click", () => {
    void refreshMediaCatalog({ broadcast: true });
  });

  btnOpenProjector?.addEventListener("click", () => {
    void unlockAudio();
    void screenTarget.openProjector();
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

  // Pre-unlock Web Audio on any first user pointer interaction
  const onFirstGesture = () => {
    void unlockAudio();
  };
  document.addEventListener("pointerdown", onFirstGesture, { once: true, passive: true });

  // Respond immediately when projector window opens
  if (channel) {
    channel.addEventListener("message", (event) => {
      if (event.data?.type === "PROJECTOR_READY") {
        channel.postMessage({
          type: "SYNC_STATE",
          state: buildSyncPayload(lastCommand, controller.getSnapshot()),
        });
      }
    });
  }

  // Telemetry & progress RAF loop
  let telemetryRafId = null;

  function tickTelemetry() {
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
  void refreshMediaCatalog({ broadcast: false }).then(() => {
    publishSyncState(lastCommand, controller.getSnapshot());
  });

  if (typeof globalThis.requestAnimationFrame === "function") {
    telemetryRafId = globalThis.requestAnimationFrame(tickTelemetry);
  }

  window.addEventListener("pagehide", () => {
    if (telemetryRafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(telemetryRafId);
    }
    channel?.close();
    audioEngine.dispose();
    previewVideoEngine.dispose();
  });
}

if (typeof document !== "undefined") {
  initOperatorApp();
}
