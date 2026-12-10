import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CUES, CUE_BY_ID, IDLE_CEILING_VIDEO } from "../public/js/catalog.js";
import { TransitionController } from "../public/js/transition-controller.js";
import { SYNTH_PRESETS, ChgkAudioEngine } from "../public/js/audio-engine.js";
import { VISUAL_PRESETS, ChgkVideoEngine } from "../public/js/video-engine.js";
import { ScreenTargetController } from "../public/js/operator-app.js";
import { createChgkServer } from "../server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method: "GET",
        path: reqPath,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

function createFakeAudioContext() {
  const scheduled = {
    oscillators: [],
    expRamps: [],
  };

  function makeAudioParam(initial = 0) {
    const param = {
      value: initial,
      setValueAtTime(val) {
        param.value = val;
      },
      linearRampToValueAtTime(val) {
        param.value = val;
      },
      exponentialRampToValueAtTime(val, atTime) {
        assert.ok(val > 0, `exponentialRampToValueAtTime target must be > 0, got ${val}`);
        scheduled.expRamps.push({ val, atTime });
        param.value = val;
      },
      cancelScheduledValues() {},
    };
    return param;
  }

  return {
    scheduled,
    sampleRate: 44100,
    currentTime: 10,
    state: "running",
    destination: { connect() {} },
    createGain() {
      return {
        gain: makeAudioParam(1),
        connect() {},
        disconnect() {},
      };
    },
    createOscillator() {
      const osc = {
        type: "sine",
        frequency: makeAudioParam(440),
        detune: makeAudioParam(0),
        startedAt: null,
        stoppedAt: null,
        connect() {},
        disconnect() {},
        start(t) {
          osc.startedAt = t;
        },
        stop(t) {
          osc.stoppedAt = t;
        },
      };
      scheduled.oscillators.push(osc);
      return osc;
    },
    createBiquadFilter() {
      return {
        type: "lowpass",
        frequency: makeAudioParam(1000),
        Q: makeAudioParam(1),
        connect() {},
        disconnect() {},
      };
    },
    createBuffer(channels, length) {
      return {
        numberOfChannels: channels,
        length,
        getChannelData() {
          return new Float32Array(length);
        },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        loop: false,
        connect() {},
        disconnect() {},
        start() {},
        stop() {},
      };
    },
  };
}

function createFakeCanvas2dContext() {
  const grad = { addColorStop() {} };
  return {
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "butt",
    shadowColor: "#000",
    shadowBlur: 0,
    font: "12px sans-serif",
    textAlign: "center",
    textBaseline: "middle",
    globalCompositeOperation: "source-over",
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    fill() {},
    stroke() {},
    fillRect() {},
    fillText() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    setTransform() {},
    createRadialGradient() {
      return grad;
    },
    createLinearGradient() {
      return grad;
    },
  };
}

describe("ChGK Stage 02 UI, Engines & Integration Contracts", () => {
  let app;
  let port;

  before(async () => {
    app = createChgkServer({ rootDir: ROOT_DIR, keepAliveMs: 0, enableFileLogging: false });
    await new Promise((resolve) => {
      app.server.listen(0, "127.0.0.1", () => {
        port = app.server.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    await app?.close();
  });

  it("serves all static HTML, CSS, and ES module assets with HTTP 200 and exact MIME types", async () => {
    const routes = [
      ["/", "text/html; charset=utf-8"],
      ["/index.html", "text/html; charset=utf-8"],
      ["/projector", "text/html; charset=utf-8"],
      ["/projector.html", "text/html; charset=utf-8"],
      ["/css/styles.css", "text/css; charset=utf-8"],
      ["/js/catalog.js", "text/javascript; charset=utf-8"],
      ["/js/transition-controller.js", "text/javascript; charset=utf-8"],
      ["/js/audio-engine.js", "text/javascript; charset=utf-8"],
      ["/js/video-engine.js", "text/javascript; charset=utf-8"],
      ["/js/operator-app.js", "text/javascript; charset=utf-8"],
      ["/js/projector-app.js", "text/javascript; charset=utf-8"],
    ];

    for (const [reqPath, expectedMime] of routes) {
      const res = await httpGet(port, reqPath);
      assert.equal(res.statusCode, 200, `Expected 200 for ${reqPath}`);
      assert.equal(res.headers["content-type"], expectedMime, `Unexpected MIME for ${reqPath}`);
      assert.ok(res.text.trim().length > 0, `Empty response body for ${reqPath}`);
    }
  });

  it("satisfies all required DOM IDs and module/stylesheet tags in index.html and projector.html", async () => {
    const [indexRes, projectorRes] = await Promise.all([
      httpGet(port, "/index.html"),
      httpGet(port, "/projector.html"),
    ]);

    const requiredOperatorIds = [
      "audio-status-badge",
      "media-count-badge",
      "btn-refresh-media",
      "now-playing-title",
      "now-playing-subtitle",
      "now-playing-timer",
      "now-playing-progress-bar",
      "now-playing-progress-fill",
      "score-znatoki-dec",
      "score-znatoki-val",
      "score-znatoki-inc",
      "score-viewers-dec",
      "score-viewers-val",
      "score-viewers-inc",
      "btn-score-reset",
      "slider-master-volume",
      "label-master-volume",
      "slider-fade-duration",
      "label-fade-duration",
      "toggle-hotkeys",
      "btn-open-projector",
      "btn-panic-stop",
      "btn-download-logs",
      "cue-zone-primary",
      "cue-zone-secondary",
      "ceiling-preview-stage",
      "ceiling-preview-label",
    ];

    for (const id of requiredOperatorIds) {
      assert.match(
        indexRes.text,
        new RegExp(`id=["']${id}["']`),
        `index.html missing id="${id}"`,
      );
    }

    assert.match(indexRes.text, /<link[^>]+rel=["']stylesheet["'][^>]+href=["']\/css\/styles\.css["']/);
    assert.match(indexRes.text, /<script[^>]+type=["']module["'][^>]+src=["']\/js\/operator-app\.js["']/);

    const requiredProjectorIds = [
      "projector-stage",
      "projector-hud",
      "projector-sync-status",
      "projector-mode-label",
      "btn-fullscreen",
      "btn-close-window",
    ];

    for (const id of requiredProjectorIds) {
      assert.match(
        projectorRes.text,
        new RegExp(`id=["']${id}["']`),
        `projector.html missing id="${id}"`,
      );
    }

    assert.match(
      projectorRes.text,
      /<script[^>]+type=["']module["'][^>]+src=["']\/js\/projector-app\.js["']/,
    );
  });

  it("provides frozen SYNTH_PRESETS for all 22 cues and VISUAL_PRESETS for idle + all cues", () => {
    assert.equal(Object.isFrozen(SYNTH_PRESETS), true);
    assert.equal(Object.isFrozen(VISUAL_PRESETS), true);
    assert.equal(typeof ChgkAudioEngine, "function");
    assert.equal(typeof ChgkVideoEngine, "function");
    assert.equal(typeof ScreenTargetController, "function");

    assert.equal(CUES.length, 22);
    assert.equal(CUE_BY_ID.size, 22);
    assert.equal(CUE_BY_ID.has("correct_4"), true);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "correct_4"), true);
    assert.equal(CUE_BY_ID.has("sector_zero"), false);
    assert.equal(CUE_BY_ID.has("sector_13"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "sector_zero"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "sector_13"), false);
    assert.equal(CUE_BY_ID.has("prop_bring"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "prop_bring"), false);
    assert.equal("prop_bring" in SYNTH_PRESETS, false);
    assert.equal(Object.keys(SYNTH_PRESETS).length, 22);
    assert.deepEqual(
      Object.keys(SYNTH_PRESETS).sort(),
      CUES.map((c) => c.id).sort(),
    );

    assert.equal(
      typeof VISUAL_PRESETS[IDLE_CEILING_VIDEO.visualPreset],
      "function",
      `Missing visualPreset for idle: ${IDLE_CEILING_VIDEO.visualPreset}`,
    );

    for (const cue of CUES) {
      assert.equal(
        typeof SYNTH_PRESETS[cue.synthPreset],
        "function",
        `Missing synthPreset for cue ${cue.id}: ${cue.synthPreset}`,
      );
      assert.equal(
        typeof VISUAL_PRESETS[cue.visualPreset],
        "function",
        `Missing visualPreset for cue ${cue.id}: ${cue.visualPreset}`,
      );
    }
  });

  it("runs all 22 synth presets (including exact 50/60s and 15/20s timer beeps) and 11 canvas presets cleanly", () => {
    for (const cue of CUES) {
      const ctx = createFakeAudioContext();
      const dest = ctx.createGain();
      const startTime = 10;
      const result = SYNTH_PRESETS[cue.synthPreset](ctx, dest, cue, startTime);
      assert.ok(Array.isArray(result.nodes) && result.nodes.length > 0, `Empty nodes for ${cue.id}`);
      assert.ok(Number.isFinite(result.stopAtSec) && result.stopAtSec > 0, `Bad stopAtSec for ${cue.id}`);

      if (cue.id === "minute_60" || cue.id === "blitz_20") {
        assert.equal(result.stopAtSec, cue.durationSec + 0.85);
        const warnAt = cue.id === "minute_60" ? 50 : 15;
        const freqsAt = (offset) =>
          ctx.scheduled.oscillators
            .filter((o) => Math.abs((o.startedAt ?? -1) - (startTime + offset)) < 0.001)
            .map((o) => o.frequency.value);

        assert.ok(freqsAt(0).includes(880), `${cue.id} missing 880 Hz start beep`);
        assert.ok(freqsAt(warnAt).includes(1046.5), `${cue.id} missing 1046.5 Hz warn beep 1`);
        assert.ok(freqsAt(warnAt + 0.22).includes(1046.5), `${cue.id} missing 1046.5 Hz warn beep 2`);
        assert.ok(freqsAt(cue.durationSec).includes(1318.5), `${cue.id} missing 1318.5 Hz end beep`);
      }
    }

    const fake2d = createFakeCanvas2dContext();
    for (const [presetName, renderFn] of Object.entries(VISUAL_PRESETS)) {
      for (const elapsedSec of [0, 15, 50, 60]) {
        assert.doesNotThrow(() => {
          renderFn(fake2d, 1280, 720, {
            timeSec: elapsedSec,
            elapsedSec,
            durationSec: presetName === "timer_20" ? 20 : 60,
            remainingSec: Math.max(0, (presetName === "timer_20" ? 20 : 60) - elapsedSec),
            progress: Math.min(1, elapsedSec / (presetName === "timer_20" ? 20 : 60)),
            isPreview: false,
            videoId: presetName,
          });
        }, `VISUAL_PRESETS.${presetName} threw at elapsed=${elapsedSec}`);
      }
    }

    const engine = new ChgkAudioEngine({ initialVolume: 1.5 });
    assert.equal(engine.getAudioContext(), null);
    assert.equal(engine.getMasterGain(), null);
    assert.equal(engine.isUnlocked(), false);
    assert.equal(engine.getPlaybackProgress("gong"), null);
    assert.equal(engine.setMasterVolume(-0.4), 0);
    assert.equal(engine.setMasterVolume(1.8), 1);
    engine.updateMediaMap({ cues: {}, idleVideoUrl: null });
    engine.executeCommand({ type: "NOOP_ALREADY_IDLE" });
    engine.dispose();
  });

  it("satisfies BroadcastChannel, SSE sync, POST /api/sync, and CSS state selector contracts", async () => {
    const [projectorJs, operatorJs, obsAudioJs, stylesCss] = await Promise.all([
      fsp.readFile(path.join(ROOT_DIR, "public/js/projector-app.js"), "utf8"),
      fsp.readFile(path.join(ROOT_DIR, "public/js/operator-app.js"), "utf8"),
      fsp.readFile(path.join(ROOT_DIR, "public/js/obs-audio-app.js"), "utf8"),
      fsp.readFile(path.join(ROOT_DIR, "public/css/styles.css"), "utf8"),
    ]);

    assert.ok(projectorJs.includes('BroadcastChannel("chgk-show-bus")'));
    assert.ok(projectorJs.includes('EventSource("/api/events")'));
    assert.match(projectorJs, /addEventListener\(\s*["']sync["']/);
    assert.ok(projectorJs.includes('"/api/projector/close"'));
    assert.ok(projectorJs.includes("Escape"));

    assert.ok(operatorJs.includes('BroadcastChannel("chgk-show-bus")'));
    assert.ok(operatorJs.includes('"/api/sync"'));
    assert.ok(operatorJs.includes("isAudioEnded"));
    assert.ok(obsAudioJs.includes("AUDIO_ENDED_HOLD_VIDEO"));
    assert.ok(obsAudioJs.includes("state.audioEnded"));

    for (const requiredSelector of [
      '[data-state="idle"]',
      '[data-state="active"]',
      '[data-state="fading"]',
      '[data-video-hold="true"]',
      ".is-warn",
      ".is-end",
    ]) {
      assert.ok(
        stylesCss.includes(requiredSelector),
        `styles.css missing selector ${requiredSelector}`,
      );
    }
  });

  it("drives ChgkAudioEngine fade/crossfade lifecycle and ChgkVideoEngine dual-deck transitions", async () => {
    const prevAudioContext = globalThis.AudioContext;
    const fakeCtx = createFakeAudioContext();
    fakeCtx.close = async () => {};
    fakeCtx.resume = async () => {};
    fakeCtx.setSinkId = async () => {};

    globalThis.AudioContext = function FakeAudioContext() {
      return fakeCtx;
    };

    try {
      const ctrl = new TransitionController({ fadeDurationMs: 100 });
      const engine = new ChgkAudioEngine({
        initialVolume: 0.85,
        onNaturalEnd: (id) => ctrl.notifyTrackEnded(id),
        onFadeComplete: (id) => ctrl.notifyFadeCompleted(id),
      });
      ctrl.subscribe((cmd) => engine.executeCommand(cmd));

      await engine.unlock();
      assert.equal(engine.isUnlocked(), true);
      assert.equal(engine.getAudioContext(), fakeCtx);
      assert.ok(engine.getMasterGain());

      const sinkOk = await engine.setOutputSinkId("virtual-obs-cable");
      assert.deepEqual(sinkOk, { ok: true, sinkId: "virtual-obs-cable" });

      // Start gong -> crossfade to volchok -> fade out to idle
      ctrl.triggerCue("gong");
      await new Promise((r) => setTimeout(r, 15));
      const gongProgress = engine.getPlaybackProgress("gong");
      assert.ok(gongProgress && gongProgress.source === "synth");

      ctrl.triggerCue("volchok");
      assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, ["gong"]);
      await new Promise((r) => setTimeout(r, 190));
      assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);

      // Rapid double-toggle on same cue holds fading state until final fade finishes
      ctrl.triggerCue("volchok");
      assert.equal(ctrl.getSnapshot().activeCueId, null);
      assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, ["volchok"]);
      await new Promise((r) => setTimeout(r, 190));
      assert.deepEqual(ctrl.getSnapshot().fadingOutCueIds, []);

      engine.dispose();
    } finally {
      globalThis.AudioContext = prevAudioContext;
    }

    // Dual-deck ChgkVideoEngine verification with lightweight fake DOM
    const fake2d = createFakeCanvas2dContext();
    const fakeDoc = {
      createElement(tag) {
        const attrs = new Set();
        const listeners = new Map();
        const el = {
          tagName: tag.toUpperCase(),
          style: {},
          className: "",
          children: [],
          clientWidth: 1280,
          clientHeight: 720,
          width: 0,
          height: 0,
          muted: false,
          playsInline: false,
          loop: false,
          preload: "",
          currentTime: 0,
          _src: "",
          get src() {
            return el._src;
          },
          set src(v) {
            el._src = v;
            attrs.add("src");
          },
          get offsetWidth() {
            return 1280;
          },
          get innerHTML() {
            return "";
          },
          set innerHTML(_v) {
            el.children.length = 0;
          },
          appendChild(child) {
            el.children.push(child);
            return child;
          },
          getContext() {
            return fake2d;
          },
          getBoundingClientRect() {
            return { width: 1280, height: 720 };
          },
          play() {
            return Promise.resolve();
          },
          pause() {},
          load() {},
          hasAttribute(name) {
            return attrs.has(name);
          },
          removeAttribute(name) {
            attrs.delete(name);
          },
          addEventListener(type, fn) {
            listeners.set(type, fn);
          },
          removeEventListener(type, fn) {
            if (listeners.get(type) === fn) {
              listeners.delete(type);
            }
          },
        };
        return el;
      },
    };
    const container = fakeDoc.createElement("div");
    container.ownerDocument = fakeDoc;

    const videoEngine = new ChgkVideoEngine(container, { isPreview: false });
    assert.equal(container.children.length, 2);
    assert.equal(videoEngine.getCurrentVideoId(), "idle");
    assert.equal(videoEngine.getCurrentSourceMode(), "canvas");
    assert.equal(videoEngine.resolveVisualPreset("idle"), "casino_ambient");
    assert.equal(videoEngine.resolveVisualPreset("minute_60"), "timer_60");

    videoEngine.transitionTo("volchok", 80, { startedAtMs: Date.now() });
    assert.equal(videoEngine.getCurrentVideoId(), "volchok");
    assert.equal(container.children[0].style.opacity, "0");
    assert.equal(container.children[0].style.zIndex, "1");
    assert.equal(container.children[1].style.opacity, "1");
    assert.equal(container.children[1].style.zIndex, "2");

    // Live-switch to real video URL via updateMediaMap
    videoEngine.updateMediaMap({
      idleVideoUrl: "/media/video/idle.mp4",
      cues: {
        volchok: { videoUrl: "/media/video/volchok.mp4" },
      },
    });
    assert.equal(videoEngine.getCurrentSourceMode(), "video");
    assert.equal(videoEngine.resolveVideoUrl("idle"), "/media/video/idle.mp4");

    await new Promise((r) => setTimeout(r, 180));
    videoEngine.dispose();
  });

  it("wires operator-app.js to preload audio into RAM via audioEngine.preloadAllAudio()", async () => {
    const operatorJs = await fsp.readFile(path.join(ROOT_DIR, "public", "js", "operator-app.js"), "utf8");
    assert.ok(operatorJs.includes("audioEngine.preloadAllAudio()"));
  });
});
