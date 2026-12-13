import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import {
  CATEGORIES,
  IDLE_CEILING_VIDEO,
  CUES,
  CUE_BY_ID,
  getCueById,
  getCuesByCategory,
} from "../public/js/catalog.js";

import {
  DEFAULT_FADE_DURATION_MS,
  MIN_FADE_DURATION_MS,
  MAX_FADE_DURATION_MS,
  DEFAULT_ECHO_CUT_MS,
  MIN_ECHO_CUT_MS,
  MAX_ECHO_CUT_MS,
  TransitionController,
} from "../public/js/transition-controller.js";

import { createChgkServer } from "../server.mjs";

function rawHttpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function openSseClient(port, reqPath = "/api/events") {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method: "GET",
        path: reqPath,
      },
      (res) => {
        res.setEncoding("utf8");
        let buffer = "";
        const events = [];
        const waiters = [];

        function flushFrames() {
          while (true) {
            const idx = buffer.indexOf("\n\n");
            if (idx === -1) {
              break;
            }
            const rawFrame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);

            if (!rawFrame.trim() || rawFrame.startsWith(":")) {
              continue;
            }

            let eventName = "message";
            const dataLines = [];
            for (const line of rawFrame.split("\n")) {
              if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trim());
              }
            }

            const parsed = {
              event: eventName,
              data: dataLines.length > 0 ? JSON.parse(dataLines.join("\n")) : null,
            };
            if (waiters.length > 0) {
              const waiter = waiters.shift();
              waiter.resolve(parsed);
            } else {
              events.push(parsed);
            }
          }
        }

        res.on("data", (chunk) => {
          buffer += chunk;
          flushFrames();
        });

        resolve({
          res,
          req,
          nextEvent(timeoutMs = 3000) {
            if (events.length > 0) {
              return Promise.resolve(events.shift());
            }
            return new Promise((resWait, rejWait) => {
              const timer = setTimeout(() => {
                const i = waiters.indexOf(waiter);
                if (i !== -1) waiters.splice(i, 1);
                rejWait(new Error("Timed out waiting for SSE event"));
              }, timeoutMs);
              const waiter = {
                resolve(ev) {
                  clearTimeout(timer);
                  resWait(ev);
                },
              };
              waiters.push(waiter);
            });
          },
          close() {
            req.destroy();
            res.destroy();
          },
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Catalog (public/js/catalog.js)", () => {
  it("exports frozen CATEGORIES in exact order and IDLE_CEILING_VIDEO", () => {
    assert.equal(Object.isFrozen(CATEGORIES), true);
    assert.deepEqual(
      CATEGORIES.map((c) => c.id),
      ["opening", "gameplay", "answers", "specials", "finale"],
    );
    assert.equal(CATEGORIES[1].priority, "primary");
    assert.equal(CATEGORIES[2].priority, "primary");

    assert.equal(Object.isFrozen(IDLE_CEILING_VIDEO), true);
    assert.deepEqual(IDLE_CEILING_VIDEO, {
      id: "idle",
      title: "Фоновая атмосфера зала (постоянный цикл)",
      loop: true,
      visualPreset: "casino_ambient",
    });
  });

  it("exports 23 frozen cues with unique IDs, unique hotkeys, valid presets, and exact timer beeps", () => {
    assert.equal(Object.isFrozen(CUES), true);
    assert.equal(CUES.length, 23);

    const allowedVariants = new Set(["default", "timer", "correct", "wrong", "gold", "special"]);
    const allowedVisualPresets = new Set([
      "opening",
      "volchok",
      "gong",
      "timer_60",
      "timer_20",
      "black_box",
      "correct",
      "wrong",
      "specials",
      "finale",
    ]);
    const categoryIds = new Set(CATEGORIES.map((c) => c.id));

    const ids = new Set();
    const hotkeys = new Set();
    const hotkeyLabels = new Set();

    for (const cue of CUES) {
      assert.equal(Object.isFrozen(cue), true);
      assert.ok(categoryIds.has(cue.category), `Invalid category for ${cue.id}`);
      assert.ok(allowedVariants.has(cue.variant), `Invalid variant for ${cue.id}`);
      assert.ok(allowedVisualPresets.has(cue.visualPreset), `Invalid visualPreset for ${cue.id}`);
      assert.equal(cue.synthPreset, cue.id);
      assert.equal(typeof cue.title, "string");
      assert.equal(typeof cue.subtitle, "string");
      assert.ok(cue.durationSec > 0);
      assert.ok(Array.isArray(cue.beeps));
      if (
        cue.id === "tea_pause" ||
        cue.id === "music_pause" ||
        cue.id === "award_fanfare" ||
        cue.id === "credits_macabre"
      ) {
        assert.equal(cue.holdVideoOnEnd, true, `${cue.id} must have holdVideoOnEnd=true`);
      } else {
        assert.equal(cue.holdVideoOnEnd, false, `${cue.id} must have holdVideoOnEnd=false`);
      }
      if (cue.id === "credits_macabre") {
        assert.equal(cue.visualOnly, true, `${cue.id} must have visualOnly=true`);
      } else {
        assert.equal(cue.visualOnly, false, `${cue.id} must have visualOnly=false`);
      }

      assert.equal(ids.has(cue.id), false, `Duplicate cue id: ${cue.id}`);
      ids.add(cue.id);

      assert.equal(hotkeys.has(cue.hotkey), false, `Duplicate hotkey: ${cue.hotkey}`);
      hotkeys.add(cue.hotkey);

      assert.equal(hotkeyLabels.has(cue.hotkeyLabel), false, `Duplicate hotkeyLabel: ${cue.hotkeyLabel}`);
      hotkeyLabels.add(cue.hotkeyLabel);

      if (cue.id === "minute_60") {
        assert.equal(cue.durationSec, 60);
        assert.deepEqual(cue.beeps, [
          { atSec: 0, type: "start" },
          { atSec: 50, type: "warn" },
          { atSec: 60, type: "end" },
        ]);
      } else if (cue.id === "blitz_20") {
        assert.equal(cue.durationSec, 20);
        assert.deepEqual(cue.beeps, [
          { atSec: 0, type: "start" },
          { atSec: 15, type: "warn" },
          { atSec: 20, type: "end" },
        ]);
      } else {
        assert.deepEqual(cue.beeps, []);
      }
    }
  });

  it("provides accurate lookup via CUE_BY_ID, getCueById, and getCuesByCategory", () => {
    assert.equal(CUE_BY_ID.size, 23);
    assert.equal(getCueById("volchok")?.hotkey, "KeyV");
    assert.equal(getCueById("correct_4")?.hotkey, "Digit4");
    assert.equal(getCueById("correct_4")?.category, "answers");
    assert.equal(getCueById("wrong_1")?.hotkey, "Digit5");
    assert.equal(getCueById("wrong_2")?.hotkey, "Digit6");
    assert.equal(getCueById("wrong_3")?.hotkey, "Digit7");
    assert.equal(getCueById("credits_macabre")?.category, "finale");
    assert.equal(getCueById("nonexistent"), null);
    assert.equal(CUE_BY_ID.has("sector_zero"), false);
    assert.equal(CUE_BY_ID.has("sector_13"), false);
    assert.equal(getCueById("sector_zero"), null);
    assert.equal(getCueById("sector_13"), null);
    assert.equal(CUE_BY_ID.has("prop_bring"), false);
    assert.equal(getCueById("prop_bring"), null);
    assert.equal(getCueById("team_present")?.subtitle, "Hooked on Swing / In the Mood");
    assert.equal(getCueById("sector_superblitz")?.subtitle, "Glenn Miller — In the Mood");
    assert.equal(getCueById("music_pause")?.subtitle, "KPM — Set the Night Alight");
    assert.equal(getCueById("music_pause")?.durationSec, 25);
    assert.equal(getCueById("music_pause")?.holdVideoOnEnd, true);
    assert.equal(getCueById("award_fanfare")?.category, "finale");
    assert.equal(getCueById("award_fanfare")?.hotkey, "KeyF");
    assert.equal(getCueById("award_fanfare")?.hotkeyLabel, "F");
    assert.equal(getCueById("award_fanfare")?.durationSec, 13);
    assert.equal(getCueById("award_fanfare")?.holdVideoOnEnd, true);
    assert.equal(getCueById("award_fanfare")?.visualOnly, false);
    assert.equal(getCueById("credits_macabre")?.subtitle, "Только потолочное видео (цикл)");
    assert.equal(getCueById("credits_macabre")?.holdVideoOnEnd, true);
    assert.equal(getCueById("credits_macabre")?.visualOnly, true);

    const grouped = getCuesByCategory();
    assert.equal(grouped.length, 5);
    assert.deepEqual(
      grouped.map((g) => g.cues.length),
      [3, 5, 7, 3, 5],
    );
    assert.equal(
      grouped.reduce((sum, g) => sum + g.cues.length, 0),
      23,
    );
  });
});

describe("TransitionController (public/js/transition-controller.js)", () => {
  it("initializes in idle state, clamps fadeDurationMs, and rejects unknown cues", () => {
    const ctrl = new TransitionController({ fadeDurationMs: 50, nowFn: () => 1000 });
    assert.deepEqual(ctrl.getSnapshot(), {
      activeCueId: null,
      fadingOutCueIds: [],
      ceilingVideoId: "idle",
      fadeDurationMs: MIN_FADE_DURATION_MS,
      startedAtMs: null,
      transitionSeq: 0,
    });

    const fallbackCtrl = new TransitionController({ fadeDurationMs: Number.NaN });
    assert.equal(fallbackCtrl.getSnapshot().fadeDurationMs, DEFAULT_FADE_DURATION_MS);

    const maxCtrl = new TransitionController({ fadeDurationMs: 99999 });
    assert.equal(maxCtrl.getSnapshot().fadeDurationMs, MAX_FADE_DURATION_MS);

    assert.throws(() => ctrl.triggerCue("does_not_exist"), /Unknown cueId/);
    assert.throws(() => ctrl.subscribe("not-a-fn"), TypeError);
  });

  it("handles start, same-cue fade out to idle, crossfade, rapid re-click, and fade completion", () => {
    let clock = 10_000;
    const ctrl = new TransitionController({ fadeDurationMs: 700, nowFn: () => clock });
    const events = [];
    const unsubscribe = ctrl.subscribe((cmd, snap) => events.push({ cmd, snap }));

    // 1. Idle -> START
    const startCmd = ctrl.triggerCue("gong");
    assert.deepEqual(startCmd, {
      type: "START",
      cueId: "gong",
      fadeOutCueId: null,
      ceilingVideoId: "gong",
      fadeDurationMs: 700,
      transitionSeq: 1,
    });
    assert.equal(ctrl.getSnapshot().activeCueId, "gong");
    assert.equal(ctrl.getSnapshot().ceilingVideoId, "gong");
    assert.equal(ctrl.getSnapshot().startedAtMs, 10_000);

    // 2. Second click on same cue -> FADE_OUT_TO_IDLE
    clock = 12_000;
    const fadeOutCmd = ctrl.triggerCue("gong");
    assert.deepEqual(fadeOutCmd, {
      type: "FADE_OUT_TO_IDLE",
      cueId: null,
      fadeOutCueId: "gong",
      ceilingVideoId: "idle",
      fadeDurationMs: 700,
      transitionSeq: 2,
    });
    assert.deepEqual(ctrl.getSnapshot(), {
      activeCueId: null,
      fadingOutCueIds: ["gong"],
      ceilingVideoId: "idle",
      fadeDurationMs: 700,
      startedAtMs: null,
      transitionSeq: 2,
    });

    // 3. Rapid re-click of fading cue removes it from fadingOutCueIds
    clock = 12_200;
    const restartCmd = ctrl.triggerCue("gong");
    assert.equal(restartCmd.type, "START");
    assert.equal(restartCmd.transitionSeq, 3);
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);

    // 4. Click different cue -> CROSSFADE
    clock = 13_000;
    const crossfadeCmd = ctrl.triggerCue("volchok");
    assert.deepEqual(crossfadeCmd, {
      type: "CROSSFADE",
      cueId: "volchok",
      fadeOutCueId: "gong",
      ceilingVideoId: "volchok",
      fadeDurationMs: 700,
      transitionSeq: 4,
    });
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, ["gong"]);

    // 5. Rapidly crossfade back to the still-fading cue "gong"
    clock = 13_100;
    const crossBackCmd = ctrl.triggerCue("gong");
    assert.equal(crossBackCmd.type, "CROSSFADE");
    assert.equal(crossBackCmd.fadeOutCueId, "volchok");
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, ["volchok"]);

    // 6. notifyFadeCompleted cleans up without bumping transitionSeq
    const fadeDone1 = ctrl.notifyFadeCompleted("volchok");
    assert.equal(fadeDone1.type, "FADE_COMPLETED");
    assert.equal(fadeDone1.changed, true);
    assert.equal(fadeDone1.transitionSeq, 5);
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);

    const fadeDone2 = ctrl.notifyFadeCompleted("volchok");
    assert.equal(fadeDone2.changed, false);

    assert.equal(unsubscribe(), true);
    assert.equal(unsubscribe(), false);
    const countBefore = events.length;
    ctrl.triggerCue("minute_60");
    assert.equal(events.length, countBefore);
  });

  it("handles track completion, stale ends, stopAll(), and setFadeDurationMs clamping", () => {
    const ctrl = new TransitionController();

    // Idle stopAll is NOOP without seq bump
    const noop = ctrl.stopAll();
    assert.equal(noop.type, "NOOP_ALREADY_IDLE");
    assert.equal(noop.transitionSeq, 0);

    ctrl.triggerCue("intro_queen");
    ctrl.triggerCue("minute_60");

    // Stale end from previous fading cue
    const staleEnd = ctrl.notifyTrackEnded("intro_queen");
    assert.equal(staleEnd.type, "IGNORED_STALE_END");
    assert.equal(staleEnd.endedCueId, "intro_queen");
    assert.equal(ctrl.getSnapshot().activeCueId, "minute_60");
    assert.equal(ctrl.getSnapshot().transitionSeq, 2);
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);

    // Active track natural completion -> back to idle
    const naturalEnd = ctrl.notifyTrackEnded("minute_60");
    assert.deepEqual(naturalEnd, {
      type: "NATURAL_END_TO_IDLE",
      cueId: null,
      endedCueId: "minute_60",
      ceilingVideoId: "idle",
      fadeDurationMs: 700,
      transitionSeq: 3,
    });
    assert.equal(ctrl.getSnapshot().activeCueId, null);
    assert.equal(ctrl.getSnapshot().ceilingVideoId, "idle");

    // Panic stopAll while active
    ctrl.triggerCue("zarathustra");
    const panic = ctrl.stopAll();
    assert.equal(panic.type, "PANIC_FADE_ALL");
    assert.equal(panic.fadeOutCueId, "zarathustra");
    assert.equal(panic.ceilingVideoId, "idle");
    assert.deepEqual(panic.fadingOutCueIds, ["zarathustra"]);
    assert.equal(ctrl.getSnapshot().activeCueId, null);

    // Clamping setFadeDurationMs
    const low = ctrl.setFadeDurationMs(20);
    assert.equal(low.fadeDurationMs, 100);
    const high = ctrl.setFadeDurationMs(12000);
    assert.equal(high.fadeDurationMs, 8000);
    const mid = ctrl.setFadeDurationMs("1250");
    assert.equal(mid.fadeDurationMs, 1250);
  });

  it("holds ceiling video after audio ends on tea_pause/music_pause and clears cleanly on click, crossfade, or stopAll()", () => {
    const ctrl = new TransitionController({ fadeDurationMs: 700, nowFn: () => 5000 });
    const emitted = [];
    ctrl.subscribe((cmd, snap) => emitted.push({ cmd, snap }));

    // 1. Start tea_pause -> audio ends -> AUDIO_ENDED_HOLD_VIDEO
    ctrl.triggerCue("tea_pause");
    assert.equal(ctrl.isAudioEnded(), false);

    const holdCmd = ctrl.notifyTrackEnded("tea_pause");
    assert.deepEqual(holdCmd, {
      type: "AUDIO_ENDED_HOLD_VIDEO",
      cueId: "tea_pause",
      endedCueId: "tea_pause",
      ceilingVideoId: "tea_pause",
      fadeDurationMs: 700,
      transitionSeq: 2,
    });
    assert.equal(ctrl.isAudioEnded(), true);
    assert.deepEqual(ctrl.getSnapshot(), {
      activeCueId: "tea_pause",
      fadingOutCueIds: [],
      ceilingVideoId: "tea_pause",
      fadeDurationMs: 700,
      startedAtMs: 5000,
      transitionSeq: 2,
    });
    // Strict 6-key backwards compatibility of getSnapshot()
    assert.deepEqual(Object.keys(ctrl.getSnapshot()).sort(), [
      "activeCueId",
      "ceilingVideoId",
      "fadeDurationMs",
      "fadingOutCueIds",
      "startedAtMs",
      "transitionSeq",
    ]);

    // Repeat notifyTrackEnded is idempotent and does not emit or bump transitionSeq
    const emittedCountBefore = emitted.length;
    const repeatHoldCmd = ctrl.notifyTrackEnded("tea_pause");
    assert.equal(repeatHoldCmd.transitionSeq, 2);
    assert.equal(emitted.length, emittedCountBefore);

    // 2. Second click on tea_pause while in video-hold -> FADE_OUT_TO_IDLE with fadeOutCueId: null
    const releaseCmd = ctrl.triggerCue("tea_pause");
    assert.deepEqual(releaseCmd, {
      type: "FADE_OUT_TO_IDLE",
      cueId: null,
      fadeOutCueId: null,
      ceilingVideoId: "idle",
      fadeDurationMs: 700,
      transitionSeq: 3,
    });
    assert.equal(ctrl.isAudioEnded(), false);
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);
    assert.equal(ctrl.getSnapshot().ceilingVideoId, "idle");

    // 3. Crossfade from video-hold (music_pause) to gong -> fadeOutCueId: null
    ctrl.triggerCue("music_pause");
    ctrl.notifyTrackEnded("music_pause");
    assert.equal(ctrl.isAudioEnded(), true);
    const crossCmd = ctrl.triggerCue("gong");
    assert.equal(crossCmd.type, "CROSSFADE");
    assert.equal(crossCmd.cueId, "gong");
    assert.equal(crossCmd.fadeOutCueId, null);
    assert.equal(crossCmd.ceilingVideoId, "gong");
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);
    assert.equal(ctrl.isAudioEnded(), false);

    // 4. stopAll() from video-hold -> PANIC_FADE_ALL with fadeOutCueId: null
    ctrl.triggerCue("tea_pause");
    ctrl.notifyFadeCompleted("gong");
    ctrl.notifyTrackEnded("tea_pause");
    assert.equal(ctrl.isAudioEnded(), true);
    const panicCmd = ctrl.stopAll();
    assert.equal(panicCmd.type, "PANIC_FADE_ALL");
    assert.equal(panicCmd.fadeOutCueId, null);
    assert.deepEqual(panicCmd.fadingOutCueIds, []);
    assert.equal(panicCmd.ceilingVideoId, "idle");
    assert.equal(ctrl.isAudioEnded(), false);
  });

  it("handles visualOnly cue (credits_macabre) without audio and crossfades out prior audio", () => {
    const ctrl = new TransitionController({ fadeDurationMs: 700, nowFn: () => 9000 });

    // 1. Idle -> triggerCue("credits_macabre")
    const startCmd = ctrl.triggerCue("credits_macabre");
    assert.equal(startCmd.type, "START");
    assert.equal(startCmd.cueId, "credits_macabre");
    assert.equal(startCmd.ceilingVideoId, "credits_macabre");
    assert.equal(ctrl.isAudioEnded(), true);

    // 2. Second click -> FADE_OUT_TO_IDLE with no audio fade-out
    const stopCmd = ctrl.triggerCue("credits_macabre");
    assert.equal(stopCmd.type, "FADE_OUT_TO_IDLE");
    assert.equal(stopCmd.fadeOutCueId, null);
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);
    assert.equal(ctrl.isAudioEnded(), false);
    assert.equal(ctrl.getSnapshot().ceilingVideoId, "idle");

    // 3. Active audio cue (crystal_owl) -> triggerCue("credits_macabre") -> CROSSFADE
    ctrl.triggerCue("crystal_owl");
    assert.equal(ctrl.isAudioEnded(), false);
    const crossCmd = ctrl.triggerCue("credits_macabre");
    assert.equal(crossCmd.type, "CROSSFADE");
    assert.equal(crossCmd.cueId, "credits_macabre");
    assert.equal(crossCmd.fadeOutCueId, "crystal_owl");
    assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, ["crystal_owl"]);
    assert.equal(ctrl.getSnapshot().activeCueId, "credits_macabre");
    assert.equal(ctrl.isAudioEnded(), true);
  });

  it("clamps echoCutMs, emits ECHO_CUT_CHANGED only on valid input, preserves 6-key snapshot, and holds video on award_fanfare", () => {
    const ctrl = new TransitionController({ fadeDurationMs: 1800, echoCutMs: -250 });
    assert.equal(ctrl.getEchoCutMs(), MIN_ECHO_CUT_MS);

    const defaultCtrl = new TransitionController();
    assert.equal(defaultCtrl.getEchoCutMs(), DEFAULT_ECHO_CUT_MS);

    const highCtrl = new TransitionController({ echoCutMs: 99999 });
    assert.equal(highCtrl.getEchoCutMs(), MAX_ECHO_CUT_MS);

    const emitted = [];
    ctrl.subscribe((cmd, snap) => emitted.push({ cmd, snap }));

    const changedCmd = ctrl.setEchoCutMs(1450.4);
    assert.deepEqual(changedCmd, {
      type: "ECHO_CUT_CHANGED",
      echoCutMs: 1450,
      fadeDurationMs: 1800,
      ceilingVideoId: "idle",
      transitionSeq: 0,
    });
    assert.equal(ctrl.getEchoCutMs(), 1450);
    assert.equal(emitted.length, 1);

    const clampedHigh = ctrl.setEchoCutMs(9000);
    assert.equal(clampedHigh.echoCutMs, 6000);
    assert.equal(ctrl.getEchoCutMs(), 6000);
    assert.equal(emitted.length, 2);

    const clampedLow = ctrl.setEchoCutMs(-10);
    assert.equal(clampedLow.echoCutMs, 0);
    assert.equal(ctrl.getEchoCutMs(), 0);
    assert.equal(emitted.length, 3);

    // Invalid inputs must not mutate echoCutMs or emit
    for (const invalid of [null, undefined, "", true, Number.NaN, "abc"]) {
      const res = ctrl.setEchoCutMs(invalid);
      assert.equal(res.echoCutMs, 0);
      assert.equal(ctrl.getEchoCutMs(), 0);
      assert.equal(emitted.length, 3);
    }

    // award_fanfare triggers AUDIO_ENDED_HOLD_VIDEO and keeps exact 6-key snapshot
    ctrl.triggerCue("award_fanfare");
    const holdCmd = ctrl.notifyTrackEnded("award_fanfare");
    assert.equal(holdCmd.type, "AUDIO_ENDED_HOLD_VIDEO");
    assert.equal(holdCmd.cueId, "award_fanfare");
    assert.equal(holdCmd.ceilingVideoId, "award_fanfare");
    assert.equal(ctrl.isAudioEnded(), true);
    assert.deepEqual(Object.keys(ctrl.getSnapshot()).sort(), [
      "activeCueId",
      "ceilingVideoId",
      "fadeDurationMs",
      "fadingOutCueIds",
      "startedAtMs",
      "transitionSeq",
    ]);
  });
});

describe("ChGK HTTP, Media Discovery, Range & SSE Server (server.mjs)", () => {
  let tmpRoot;
  let publicDir;
  let mediaDir;
  let audioDir;
  let videoDir;
  let app;
  let port;

  const sampleAudioPayload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");

  before(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-test-"));
    publicDir = path.join(tmpRoot, "public");
    mediaDir = path.join(tmpRoot, "media");
    audioDir = path.join(mediaDir, "audio");
    videoDir = path.join(mediaDir, "video");

    await fsp.mkdir(publicDir, { recursive: true });
    await fsp.mkdir(audioDir, { recursive: true });
    await fsp.mkdir(videoDir, { recursive: true });

    await fsp.writeFile(path.join(publicDir, "index.html"), "<h1>Operator</h1>", "utf8");
    await fsp.writeFile(path.join(publicDir, "projector.html"), "<h1>Projector</h1>", "utf8");

    // Place discovery fixtures
    await fsp.writeFile(path.join(audioDir, ".gitkeep"), "");
    await fsp.writeFile(path.join(audioDir, "gong.mp3"), sampleAudioPayload);
    await fsp.writeFile(path.join(audioDir, "01_gong.wav"), Buffer.from("LOWER-TIER-GONG"));
    await fsp.writeFile(path.join(audioDir, "04_volchok.mp3"), Buffer.from("VOLCHOK-AUDIO"));
    await fsp.writeFile(path.join(audioDir, "black_box-theme.mp3"), Buffer.from("BLACKBOX-AUDIO"));
    await fsp.writeFile(path.join(audioDir, "correct_10.mp3"), Buffer.from("NO-COLLISION"));
    await fsp.writeFile(path.join(audioDir, "correct_2.wav"), Buffer.from("WAV-LOWER-EXT"));
    await fsp.writeFile(path.join(audioDir, "correct_2.mp3"), Buffer.from("MP3-HIGHER-EXT"));
    await fsp.writeFile(path.join(audioDir, "tea_pause demo.mp3"), Buffer.from("ENCODED-SPACE"));
    await fsp.writeFile(path.join(audioDir, "custom_owl.wav"), Buffer.from("CUSTOM-OWL-WAV"));

    await fsp.writeFile(path.join(videoDir, "minute_60.mp4"), Buffer.from("MINUTE60-VIDEO"));
    await fsp.writeFile(path.join(videoDir, "idle.mp4"), Buffer.from("IDLE-VIDEO-LOOP"));
    await fsp.writeFile(path.join(videoDir, "alt_idle.webm"), Buffer.from("ALT-IDLE-WEBM"));

    app = createChgkServer({
      rootDir: tmpRoot,
      publicDir,
      mediaDir,
      keepAliveMs: 5000,
      enableFileLogging: false,
    });
    await new Promise((resolve) => {
      app.server.listen(0, "127.0.0.1", () => {
        port = app.server.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    await app?.close();
    if (tmpRoot) {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("handles missing media subdirectories gracefully", async () => {
    const emptyRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-empty-"));
    const emptyApp = createChgkServer({
      rootDir: emptyRoot,
      publicDir: path.join(emptyRoot, "public"),
      mediaDir: path.join(emptyRoot, "missing-media"),
      keepAliveMs: 0,
      enableFileLogging: false,
    });
    try {
      const catalog = await emptyApp.scanMediaCatalog();
      assert.equal(catalog.idleVideoUrl, null);
      assert.deepEqual(catalog.counts, {
        audioFound: 0,
        videoFound: 0,
        totalCues: 23,
        hasIdleVideo: false,
      });
    } finally {
      await emptyApp.close();
      await fsp.rm(emptyRoot, { recursive: true, force: true });
    }
  });

  it("discovers exact, prefixed, suffixed, idle media, and tolerates/applies manifest.json", async () => {
    const res1 = await rawHttpRequest({ port, reqPath: "/api/media" });
    assert.equal(res1.statusCode, 200);
    const data = JSON.parse(res1.body.toString("utf8"));

    assert.equal(data.cues.gong.audioUrl, "/media/audio/gong.mp3");
    assert.equal(data.cues.volchok.audioUrl, "/media/audio/04_volchok.mp3");
    assert.equal(data.cues.black_box.audioUrl, "/media/audio/black_box-theme.mp3");
    assert.equal(data.cues.correct_2.audioUrl, "/media/audio/correct_2.mp3");
    assert.equal(data.cues.tea_pause.audioUrl, "/media/audio/tea_pause%20demo.mp3");
    assert.equal(data.cues.correct_1.audioUrl, null, "correct_10.mp3 must not collide with correct_1");
    assert.equal(data.cues.minute_60.videoUrl, "/media/video/minute_60.mp4");
    assert.equal(data.idleVideoUrl, "/media/video/idle.mp4");
    assert.equal(data.idleVideoFile, "idle.mp4");
    assert.deepEqual(data.counts, {
      audioFound: 5,
      videoFound: 1,
      totalCues: 23,
      hasIdleVideo: true,
    });

    // Verify encoded media URL resolves cleanly
    const encodedAudioRes = await rawHttpRequest({ port, reqPath: data.cues.tea_pause.audioUrl });
    assert.equal(encodedAudioRes.statusCode, 200);
    assert.equal(encodedAudioRes.body.toString("utf8"), "ENCODED-SPACE");

    // Malformed manifest.json must not crash /api/media
    const manifestPath = path.join(mediaDir, "manifest.json");
    await fsp.writeFile(manifestPath, "{ invalid json", "utf8");
    const resBrokenManifest = await rawHttpRequest({ port, reqPath: "/api/media" });
    assert.equal(resBrokenManifest.statusCode, 200);

    // Valid manifest override + traversal rejection inside manifest
    await fsp.writeFile(
      manifestPath,
      JSON.stringify({
        idleVideo: "alt_idle.webm",
        cues: {
          crystal_owl: { audio: "custom_owl.wav" },
          gong: { audio: "../escape.mp3" },
        },
      }),
      "utf8",
    );
    const resManifest = await rawHttpRequest({ port, reqPath: "/api/media" });
    assert.equal(resManifest.statusCode, 200);
    const withManifest = JSON.parse(resManifest.body.toString("utf8"));
    assert.equal(withManifest.idleVideoUrl, "/media/video/alt_idle.webm");
    assert.equal(withManifest.cues.crystal_owl.audioUrl, "/media/audio/custom_owl.wav");
    assert.equal(withManifest.cues.gong.audioUrl, "/media/audio/gong.mp3");

    await fsp.rm(manifestPath, { force: true });
  });

  it("serves full 200 GET, empty-body HEAD, 206 Range slices, and 416 invalid ranges", async () => {
    const fullGet = await rawHttpRequest({ port, reqPath: "/media/audio/gong.mp3" });
    assert.equal(fullGet.statusCode, 200);
    assert.equal(fullGet.headers["content-type"], "audio/mpeg");
    assert.equal(fullGet.headers["accept-ranges"], "bytes");
    assert.equal(fullGet.headers["content-length"], String(sampleAudioPayload.length));
    assert.deepEqual(fullGet.body, sampleAudioPayload);

    const headReq = await rawHttpRequest({ port, method: "HEAD", reqPath: "/media/audio/gong.mp3" });
    assert.equal(headReq.statusCode, 200);
    assert.equal(headReq.headers["content-length"], String(sampleAudioPayload.length));
    assert.equal(headReq.body.length, 0);

    // Bounded range bytes=4-11 (8 bytes inclusive)
    const sliceRes = await rawHttpRequest({
      port,
      reqPath: "/media/audio/gong.mp3",
      headers: { Range: "bytes=4-11" },
    });
    assert.equal(sliceRes.statusCode, 206);
    assert.equal(
      sliceRes.headers["content-range"],
      `bytes 4-11/${sampleAudioPayload.length}`,
    );
    assert.equal(sliceRes.headers["content-length"], "8");
    assert.deepEqual(sliceRes.body, sampleAudioPayload.subarray(4, 12));

    // Open-ended range bytes=10-
    const openRes = await rawHttpRequest({
      port,
      reqPath: "/media/audio/gong.mp3",
      headers: { Range: "bytes=10-" },
    });
    assert.equal(openRes.statusCode, 206);
    assert.equal(
      openRes.headers["content-range"],
      `bytes 10-${sampleAudioPayload.length - 1}/${sampleAudioPayload.length}`,
    );
    assert.deepEqual(openRes.body, sampleAudioPayload.subarray(10));

    // Suffix range bytes=-4
    const suffixRes = await rawHttpRequest({
      port,
      reqPath: "/media/audio/gong.mp3",
      headers: { Range: "bytes=-4" },
    });
    assert.equal(suffixRes.statusCode, 206);
    assert.equal(
      suffixRes.headers["content-range"],
      `bytes ${sampleAudioPayload.length - 4}-${sampleAudioPayload.length - 1}/${sampleAudioPayload.length}`,
    );
    assert.deepEqual(suffixRes.body, sampleAudioPayload.subarray(sampleAudioPayload.length - 4));

    // Invalid ranges -> 416
    for (const badRange of ["bytes=9999-10000", "bytes=10-5", "bytes=invalid", "bytes=-0"]) {
      const badRes = await rawHttpRequest({
        port,
        reqPath: "/media/audio/gong.mp3",
        headers: { Range: badRange },
      });
      assert.equal(badRes.statusCode, 416, `Expected 416 for ${badRange}`);
      assert.equal(badRes.headers["content-range"], `bytes */${sampleAudioPayload.length}`);
    }
  });

  it("rejects path traversal attempts with 403 and serves static routes cleanly", async () => {
    for (const maliciousPath of [
      "/media/audio/../../package.json",
      "/media/audio/%2e%2e%2f%2e%2e%2fpackage.json",
      "/media/video/%2E%2E/%2E%2E/package.json",
      "/media/audio/..%5c..%5cpackage.json",
      "/../../package.json",
    ]) {
      const res = await rawHttpRequest({ port, reqPath: maliciousPath });
      assert.equal(res.statusCode, 403, `Expected 403 for ${maliciousPath}`);
    }

    const rootRes = await rawHttpRequest({ port, reqPath: "/" });
    assert.equal(rootRes.statusCode, 200);
    assert.equal(rootRes.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(rootRes.body.toString("utf8"), "<h1>Operator</h1>");

    const projRes = await rawHttpRequest({ port, reqPath: "/projector" });
    assert.equal(projRes.statusCode, 200);
    assert.equal(projRes.body.toString("utf8"), "<h1>Projector</h1>");

    const projSlashRes = await rawHttpRequest({ port, reqPath: "/projector/" });
    assert.equal(projSlashRes.statusCode, 200);
    assert.equal(projSlashRes.body.toString("utf8"), "<h1>Projector</h1>");

    const methodNotAllowedMedia = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/media/audio/gong.mp3",
    });
    assert.equal(methodNotAllowedMedia.statusCode, 405);
    assert.equal(methodNotAllowedMedia.headers.allow, "GET, HEAD");

    const methodNotAllowedSync = await rawHttpRequest({ port, method: "GET", reqPath: "/api/sync" });
    assert.equal(methodNotAllowedSync.statusCode, 405);
    assert.equal(methodNotAllowedSync.headers.allow, "POST");

    const missingApi = await rawHttpRequest({ port, reqPath: "/api/does-not-exist" });
    assert.equal(missingApi.statusCode, 404);
    assert.match(missingApi.headers["content-type"], /application\/json/);

    const missingStatic = await rawHttpRequest({ port, reqPath: "/nope.js" });
    assert.equal(missingStatic.statusCode, 404);
  });

  it("validates POST /api/sync payloads and delivers live SSE updates via GET /api/events", async () => {
    // 400 on malformed JSON
    const badJsonRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync",
      headers: { "Content-Type": "application/json" },
      body: "{bad-json",
    });
    assert.equal(badJsonRes.statusCode, 400);

    // 400 on array JSON
    const arrayJsonRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync",
      headers: { "Content-Type": "application/json" },
      body: "[]",
    });
    assert.equal(arrayJsonRes.statusCode, 400);

    // 413 on >32 KB body
    const oversized = JSON.stringify({ activeCueId: "gong", padding: "x".repeat(35_000) });
    const tooLargeRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync",
      headers: { "Content-Type": "application/json" },
      body: oversized,
    });
    assert.equal(tooLargeRes.statusCode, 413);

    // End-to-end SSE delivery
    const sse = await openSseClient(port, "/api/events");
    try {
      const initialEvent = await sse.nextEvent();
      assert.equal(initialEvent.event, "sync");
      assert.equal(initialEvent.data.ceilingVideoId, "idle");
      assert.equal(initialEvent.data.activeCueId, null);

      const updatePayload = {
        activeCueId: "minute_60",
        ceilingVideoId: "minute_60",
        transitionSeq: 7,
        fadeDurationMs: 650,
        masterVolume: 0.85,
        score: { znatoki: 3, viewers: 2 },
      };

      const syncRes = await rawHttpRequest({
        port,
        method: "POST",
        reqPath: "/api/sync",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updatePayload),
      });
      assert.equal(syncRes.statusCode, 200);
      const syncBody = JSON.parse(syncRes.body.toString("utf8"));
      assert.equal(syncBody.ok, true);
      assert.equal(syncBody.clients, 1);

      const liveEvent = await sse.nextEvent();
      assert.equal(liveEvent.event, "sync");
      assert.equal(liveEvent.data.activeCueId, "minute_60");
      assert.equal(liveEvent.data.ceilingVideoId, "minute_60");
      assert.equal(liveEvent.data.transitionSeq, 7);
      assert.equal(liveEvent.data.fadeDurationMs, 650);
      assert.equal(liveEvent.data.masterVolume, 0.85);
      assert.deepEqual(liveEvent.data.score, { znatoki: 3, viewers: 2 });
      assert.deepEqual(app.getSyncState().score, { znatoki: 3, viewers: 2 });
    } finally {
      sse.close();
    }
  });

  it("wires repository media/manifest.json with idleVideo, all 23 cue videos, and all 22 mapped audio tracks", async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const repoMediaDir = path.join(repoRoot, "media");
    const manifestRaw = await fsp.readFile(path.join(repoMediaDir, "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw);

    assert.equal(manifest.idleVideo, "idle.mp4");
    assert.equal(typeof manifest.cues, "object");
    assert.notEqual(manifest.cues, null);
    assert.equal(Object.hasOwn(manifest.cues, "prop_bring"), false);

    const manifestEntries = Object.entries(manifest.cues);
    assert.equal(manifestEntries.length, CUES.length);

    for (const cue of CUES) {
      assert.equal(Object.hasOwn(manifest.cues, cue.id), true, `Missing cue ID in manifest.json: ${cue.id}`);
      assert.equal(manifest.cues[cue.id].video, `${cue.id}.mp4`);
    }

    for (const [cueId] of manifestEntries) {
      assert.equal(CUE_BY_ID.has(cueId), true, `Unknown cue ID in manifest.json: ${cueId}`);
    }

    const audioMappedEntries = manifestEntries.filter(
      ([, entry]) => typeof entry.audio === "string" && entry.audio.length > 0,
    );
    assert.equal(audioMappedEntries.length, 22);
    assert.deepEqual(
      new Set(audioMappedEntries.map(([cueId]) => cueId)),
      new Set(CUES.filter((c) => c.id !== "credits_macabre").map((c) => c.id)),
    );
    assert.equal(manifest.cues.intro_queen.audio, "intro_modern_2013_logo.mp3");
    assert.equal(manifest.cues.team_present.audio, "team_present_hooked_on_swing_in_the_mood.mp3");
    assert.equal(manifest.cues.sector_superblitz.audio, "glenn_miller_in_the_mood.mp3");
    assert.equal(manifest.cues.music_pause.audio, "set_the_night_alight_kpm.mp3");
    assert.equal("audio" in manifest.cues.credits_macabre, false);
    assert.equal(manifest.cues.credits_macabre.video, "credits_macabre.mp4");

    const repoApp = createChgkServer({
      rootDir: repoRoot,
      mediaDir: repoMediaDir,
      keepAliveMs: 0,
      enableFileLogging: false,
    });
    try {
      const catalog = await repoApp.scanMediaCatalog();
      assert.equal(catalog.counts.totalCues, 23);
      assert.equal(catalog.counts.audioFound, 22);
      assert.equal(catalog.counts.videoFound, 23);
      assert.equal(catalog.counts.hasIdleVideo, true);

      let audioFiles = new Set();
      try {
        audioFiles = new Set(await fsp.readdir(path.join(repoMediaDir, "audio")));
      } catch {
        audioFiles = new Set();
      }

      let videoFiles = new Set();
      try {
        videoFiles = new Set(await fsp.readdir(path.join(repoMediaDir, "video")));
      } catch {
        videoFiles = new Set();
      }

      if (videoFiles.has("idle.mp4")) {
        assert.equal(catalog.idleVideoFile, "idle.mp4");
        assert.equal(catalog.idleVideoUrl, "/media/video/idle.mp4");
      }

      for (const [cueId, entry] of manifestEntries) {
        if (entry.audio) {
          assert.equal(audioFiles.has(entry.audio), true, `Missing audio file on disk: ${entry.audio}`);
          assert.equal(catalog.cues[cueId].audioFile, entry.audio);
          assert.equal(catalog.cues[cueId].audioUrl, `/media/audio/${encodeURIComponent(entry.audio)}`);
        } else {
          assert.equal(catalog.cues[cueId].audioFile, null);
          assert.equal(catalog.cues[cueId].audioUrl, null);
        }
        assert.equal(videoFiles.has(entry.video), true, `Missing video file on disk: ${entry.video}`);
        assert.equal(catalog.cues[cueId].videoFile, entry.video);
        assert.equal(catalog.cues[cueId].videoUrl, `/media/video/${encodeURIComponent(entry.video)}`);
      }
    } finally {
      await repoApp.close();
    }
  });

  it("resolves all 24 manifest-bound ceiling videos via /api/media and streams MP4 with HTTP 206 Range", async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-video-suite-"));
    const tmpMediaDir = path.join(tmpDir, "media");
    const tmpVideoDir = path.join(tmpMediaDir, "video");
    await fsp.mkdir(tmpVideoDir, { recursive: true });
    await fsp.copyFile(path.join(repoRoot, "media", "manifest.json"), path.join(tmpMediaDir, "manifest.json"));

    const payloads = new Map();
    const clipIds = ["idle", ...CUES.map((cue) => cue.id)];
    for (const clipId of clipIds) {
      const payload = Buffer.alloc(64, 0x20);
      Buffer.from(`0000ftypisom:${clipId}`, "utf8").copy(payload, 0);
      payloads.set(clipId, payload);
      await fsp.writeFile(path.join(tmpVideoDir, `${clipId}.mp4`), payload);
    }

    const suiteApp = createChgkServer({
      rootDir: tmpDir,
      mediaDir: tmpMediaDir,
      keepAliveMs: 0,
      enableFileLogging: false,
    });
    try {
      await new Promise((resolve) => suiteApp.server.listen(0, "127.0.0.1", resolve));
      const address = suiteApp.server.address();
      assert.ok(address && typeof address === "object");

      const mediaRes = await rawHttpRequest({ port: address.port, reqPath: "/api/media" });
      assert.equal(mediaRes.statusCode, 200);
      const data = JSON.parse(mediaRes.body.toString("utf8"));

      assert.equal(data.idleVideoUrl, "/media/video/idle.mp4");
      assert.equal(data.idleVideoFile, "idle.mp4");
      assert.equal(data.counts.hasIdleVideo, true);
      assert.equal(data.counts.videoFound, 23);
      assert.equal(data.counts.totalCues, 23);

      for (const cue of CUES) {
        assert.equal(data.cues[cue.id].videoUrl, `/media/video/${cue.id}.mp4`);
        assert.equal(data.cues[cue.id].videoFile, `${cue.id}.mp4`);
      }

      for (const [clipId, reqPath] of [
        ["idle", "/media/video/idle.mp4"],
        ["minute_60", "/media/video/minute_60.mp4"],
      ]) {
        const expectedPayload = payloads.get(clipId);
        const rangeRes = await rawHttpRequest({
          port: address.port,
          reqPath,
          headers: { Range: "bytes=0-15" },
        });
        assert.equal(rangeRes.statusCode, 206);
        assert.equal(rangeRes.headers["content-type"], "video/mp4");
        assert.equal(rangeRes.headers["accept-ranges"], "bytes");
        assert.equal(rangeRes.headers["content-range"], `bytes 0-15/${expectedPayload.length}`);
        assert.equal(rangeRes.headers["content-length"], "16");
        assert.equal(Buffer.compare(rangeRes.body, expectedPayload.subarray(0, 16)), 0);
      }
    } finally {
      await suiteApp.close();
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Ceiling Video Generator v2 (scripts/generate_ceiling_videos.py)", () => {
  it("exports 24 VIDEO_SPECS matching idle + CUES with high-contrast interior and exact #000000 borders", () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const scriptPath = path.join(repoRoot, "scripts", "generate_ceiling_videos.py");

    const pyScript = [
      "import importlib.util, json, sys",
      "spec = importlib.util.spec_from_file_location('ceiling_gen_v2', sys.argv[1])",
      "mod = importlib.util.module_from_spec(spec)",
      "spec.loader.exec_module(mod)",
      "grid = mod.GridGeometry(160, 90)",
      "results = []",
      "ids = []",
      "for idx, (clip_id, duration_s, shader_fn) in enumerate(mod.VIDEO_SPECS):",
      "    ids.append(clip_id)",
      "    samples = [",
      "        (0.35, 18.0),",
      "        (0.08, 0.08 * duration_s),",
      "        (0.18, 0.18 * duration_s),",
      "        (0.35, 0.35 * duration_s),",
      "    ]",
      "    max_peak = 0",
      "    peak_at_35_18 = 0",
      "    max_top = 0",
      "    max_bottom = 0",
      "    max_left = 0",
      "    max_right = 0",
      "    shape = None",
      "    dtype = None",
      "    for k, (tau, t_sec) in enumerate(samples):",
      "        u8 = grid.to_rgb24(shader_fn(grid, tau, t_sec), idx + k)",
      "        shape = list(u8.shape)",
      "        dtype = str(u8.dtype)",
      "        top = int(u8[0, :, :].max())",
      "        bottom = int(u8[-1, :, :].max())",
      "        left = int(u8[:, 0, :].max())",
      "        right = int(u8[:, -1, :].max())",
      "        peak = int(u8.max())",
      "        if k == 0:",
      "            peak_at_35_18 = peak",
      "        if peak > max_peak: max_peak = peak",
      "        if top > max_top: max_top = top",
      "        if bottom > max_bottom: max_bottom = bottom",
      "        if left > max_left: max_left = left",
      "        if right > max_right: max_right = right",
      "    results.append({",
      "        'id': clip_id,",
      "        'duration': float(duration_s),",
      "        'shape': shape,",
      "        'dtype': dtype,",
      "        'peakAt35_18': peak_at_35_18,",
      "        'maxPeak': max_peak,",
      "        'maxTop': max_top,",
      "        'maxBottom': max_bottom,",
      "        'maxLeft': max_left,",
      "        'maxRight': max_right,",
      "    })",
      "print(json.dumps({'count': len(mod.VIDEO_SPECS), 'ids': ids, 'results': results}))",
    ].join("\n");

    const stdout = execFileSync("python3", ["-c", pyScript, scriptPath], {
      encoding: "utf8",
      timeout: 30_000,
    });
    const report = JSON.parse(stdout);

    const expectedIds = ["idle", ...CUES.map((c) => c.id)];
    assert.equal(report.count, 24);
    assert.equal(report.ids.length, expectedIds.length);
    assert.deepEqual(new Set(report.ids), new Set(expectedIds));

    for (const r of report.results) {
      assert.deepEqual(r.shape, [90, 160, 3]);
      assert.equal(r.dtype, "uint8");
      assert.equal(r.maxTop, 0, `${r.id}: top border must be #000000`);
      assert.equal(r.maxBottom, 0, `${r.id}: bottom border must be #000000`);
      assert.equal(r.maxLeft, 0, `${r.id}: left border must be #000000`);
      assert.equal(r.maxRight, 0, `${r.id}: right border must be #000000`);
      assert.ok(r.maxPeak >= 160, `${r.id}: expected high-contrast peak >= 160, got ${r.maxPeak}`);
      if (r.id !== "gong" && r.id !== "wrong_1") {
        assert.ok(
          r.peakAt35_18 >= 160,
          `${r.id}: expected high-contrast peakAt35_18 >= 160, got ${r.peakAt35_18}`,
        );
      }
    }
  });
});
