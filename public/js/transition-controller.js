/**
 * Deterministic Playback, Crossfade & Idle Ceiling Video State Machine.
 * Isomorphic ES module shared by Browser UI and Node.js test suite.
 */

import { CUE_BY_ID, IDLE_CEILING_VIDEO } from "./catalog.js";

export const DEFAULT_FADE_DURATION_MS = 700;
export const MIN_FADE_DURATION_MS = 100;
export const MAX_FADE_DURATION_MS = 8000;

export const DEFAULT_ECHO_CUT_MS = 1200;
export const MIN_ECHO_CUT_MS = 0;
export const MAX_ECHO_CUT_MS = 6000;

function parseFiniteNumber(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function clampFadeMs(num) {
  return Math.min(MAX_FADE_DURATION_MS, Math.max(MIN_FADE_DURATION_MS, Math.round(num)));
}

function clampEchoCutMs(num) {
  return Math.min(MAX_ECHO_CUT_MS, Math.max(MIN_ECHO_CUT_MS, Math.round(num)));
}

export class TransitionController {
  #activeCueId = null;
  #fadingOutCueIds = new Set();
  #audioEnded = false;
  #fadeDurationMs;
  #echoCutMs;
  #startedAtMs = null;
  #transitionSeq = 0;
  #nowFn;
  #listeners = new Set();

  constructor({
    fadeDurationMs = DEFAULT_FADE_DURATION_MS,
    echoCutMs = DEFAULT_ECHO_CUT_MS,
    nowFn = () => Date.now(),
  } = {}) {
    if (typeof nowFn !== "function") {
      throw new TypeError("nowFn must be a function");
    }
    const parsedFade = parseFiniteNumber(fadeDurationMs);
    this.#fadeDurationMs = parsedFade === null ? DEFAULT_FADE_DURATION_MS : clampFadeMs(parsedFade);
    const parsedEcho = parseFiniteNumber(echoCutMs);
    this.#echoCutMs = parsedEcho === null ? DEFAULT_ECHO_CUT_MS : clampEchoCutMs(parsedEcho);
    this.#nowFn = nowFn;
  }

  getEchoCutMs() {
    return this.#echoCutMs;
  }

  isAudioEnded() {
    return this.#audioEnded;
  }

  getSnapshot() {
    return {
      activeCueId: this.#activeCueId,
      fadingOutCueIds: [...this.#fadingOutCueIds],
      ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
      fadeDurationMs: this.#fadeDurationMs,
      startedAtMs: this.#startedAtMs,
      transitionSeq: this.#transitionSeq,
    };
  }

  subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("listener must be a function");
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(command) {
    if (this.#listeners.size === 0) {
      return;
    }
    const snapshot = this.getSnapshot();
    for (const listener of [...this.#listeners]) {
      listener(command, snapshot);
    }
  }

  triggerCue(cueId) {
    if (!CUE_BY_ID.has(cueId)) {
      throw new Error(`Unknown cueId: ${String(cueId)}`);
    }
    const cue = CUE_BY_ID.get(cueId);

    this.#transitionSeq += 1;

    // Case A: Idle -> start new cue and switch ceiling from idle to cue visual
    if (this.#activeCueId === null) {
      this.#audioEnded = Boolean(cue.visualOnly);
      this.#fadingOutCueIds.delete(cueId);
      this.#activeCueId = cueId;
      this.#startedAtMs = this.#nowFn();
      const command = {
        type: "START",
        cueId,
        fadeOutCueId: null,
        ceilingVideoId: cueId,
        fadeDurationMs: this.#fadeDurationMs,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    // Case B: Second click on active cue -> smooth fade out & ceiling back to idle loop
    if (this.#activeCueId === cueId) {
      const prevAudioEnded = this.#audioEnded;
      this.#audioEnded = false;
      if (!prevAudioEnded) {
        this.#fadingOutCueIds.add(cueId);
      }
      this.#activeCueId = null;
      this.#startedAtMs = null;
      const command = {
        type: "FADE_OUT_TO_IDLE",
        cueId: null,
        fadeOutCueId: prevAudioEnded ? null : cueId,
        ceilingVideoId: IDLE_CEILING_VIDEO.id,
        fadeDurationMs: this.#fadeDurationMs,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    // Case C: Different cue clicked while active -> simultaneous audio & video crossfade
    const prevCueId = this.#activeCueId;
    const prevAudioEnded = this.#audioEnded;
    this.#audioEnded = Boolean(cue.visualOnly);
    this.#fadingOutCueIds.delete(cueId);
    if (!prevAudioEnded) {
      this.#fadingOutCueIds.add(prevCueId);
    }
    this.#activeCueId = cueId;
    this.#startedAtMs = this.#nowFn();
    const command = {
      type: "CROSSFADE",
      cueId,
      fadeOutCueId: prevAudioEnded ? null : prevCueId,
      ceilingVideoId: cueId,
      fadeDurationMs: this.#fadeDurationMs,
      transitionSeq: this.#transitionSeq,
    };
    this.#emit(command);
    return command;
  }

  notifyFadeCompleted(cueId) {
    const wasPresent = this.#fadingOutCueIds.delete(cueId);
    const command = {
      type: "FADE_COMPLETED",
      cueId,
      changed: wasPresent,
      ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
      fadeDurationMs: this.#fadeDurationMs,
      transitionSeq: this.#transitionSeq,
    };
    if (wasPresent) {
      this.#emit(command);
    }
    return command;
  }

  notifyTrackEnded(cueId) {
    if (this.#activeCueId === cueId) {
      const cue = CUE_BY_ID.get(cueId);
      if (cue?.holdVideoOnEnd === true) {
        this.#fadingOutCueIds.delete(cueId);
        const wasEnded = this.#audioEnded;
        if (!wasEnded) {
          this.#transitionSeq += 1;
          this.#audioEnded = true;
        }
        const command = {
          type: "AUDIO_ENDED_HOLD_VIDEO",
          cueId,
          endedCueId: cueId,
          ceilingVideoId: cueId,
          fadeDurationMs: this.#fadeDurationMs,
          transitionSeq: this.#transitionSeq,
        };
        if (!wasEnded) {
          this.#emit(command);
        }
        return command;
      }

      this.#audioEnded = false;
      this.#transitionSeq += 1;
      this.#activeCueId = null;
      this.#startedAtMs = null;
      this.#fadingOutCueIds.delete(cueId);
      const command = {
        type: "NATURAL_END_TO_IDLE",
        cueId: null,
        endedCueId: cueId,
        ceilingVideoId: IDLE_CEILING_VIDEO.id,
        fadeDurationMs: this.#fadeDurationMs,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    const wasFading = this.#fadingOutCueIds.delete(cueId);
    const command = {
      type: "IGNORED_STALE_END",
      endedCueId: cueId,
      ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
      fadeDurationMs: this.#fadeDurationMs,
      transitionSeq: this.#transitionSeq,
    };
    if (wasFading) {
      this.#emit(command);
    }
    return command;
  }

  stopAll() {
    if (this.#activeCueId !== null) {
      const prev = this.#activeCueId;
      const prevAudioEnded = this.#audioEnded;
      this.#audioEnded = false;
      if (!prevAudioEnded) {
        this.#fadingOutCueIds.add(prev);
      }
      this.#activeCueId = null;
      this.#startedAtMs = null;
      this.#transitionSeq += 1;
      const command = {
        type: "PANIC_FADE_ALL",
        cueId: null,
        fadeOutCueId: prevAudioEnded ? null : prev,
        fadingOutCueIds: [...this.#fadingOutCueIds],
        ceilingVideoId: IDLE_CEILING_VIDEO.id,
        fadeDurationMs: this.#fadeDurationMs,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    return {
      type: "NOOP_ALREADY_IDLE",
      cueId: null,
      fadeOutCueId: null,
      fadingOutCueIds: [...this.#fadingOutCueIds],
      ceilingVideoId: IDLE_CEILING_VIDEO.id,
      fadeDurationMs: this.#fadeDurationMs,
      transitionSeq: this.#transitionSeq,
    };
  }

  setFadeDurationMs(ms) {
    const parsed = parseFiniteNumber(ms);
    if (parsed !== null) {
      this.#fadeDurationMs = clampFadeMs(parsed);
      const command = {
        type: "FADE_DURATION_CHANGED",
        fadeDurationMs: this.#fadeDurationMs,
        ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    return {
      type: "FADE_DURATION_CHANGED",
      fadeDurationMs: this.#fadeDurationMs,
      ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
      transitionSeq: this.#transitionSeq,
    };
  }

  setEchoCutMs(ms) {
    const parsed = parseFiniteNumber(ms);
    if (parsed !== null) {
      this.#echoCutMs = clampEchoCutMs(parsed);
      const command = {
        type: "ECHO_CUT_CHANGED",
        echoCutMs: this.#echoCutMs,
        fadeDurationMs: this.#fadeDurationMs,
        ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
        transitionSeq: this.#transitionSeq,
      };
      this.#emit(command);
      return command;
    }

    return {
      type: "ECHO_CUT_CHANGED",
      echoCutMs: this.#echoCutMs,
      fadeDurationMs: this.#fadeDurationMs,
      ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
      transitionSeq: this.#transitionSeq,
    };
  }
}
