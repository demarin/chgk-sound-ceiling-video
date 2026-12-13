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
      "slider-echo-cut",
      "label-echo-cut",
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
      /<meta[^>]+name=["']google["'][^>]+content=["']notranslate["']/,
      "projector.html must suppress Chrome Google Translate prompt",
    );
    assert.match(
      projectorRes.text,
      /<html[^>]+translate=["']no["']/,
      "projector.html must set translate=\"no\" on <html>",
    );
    assert.match(
      projectorRes.text,
      /<script[^>]+type=["']module["'][^>]+src=["']\/js\/projector-app\.js["']/,
    );
  });

  it("provides frozen SYNTH_PRESETS for all 23 cues and VISUAL_PRESETS for idle + all cues", () => {
    assert.equal(Object.isFrozen(SYNTH_PRESETS), true);
    assert.equal(Object.isFrozen(VISUAL_PRESETS), true);
    assert.equal(typeof ChgkAudioEngine, "function");
    assert.equal(typeof ChgkVideoEngine, "function");
    assert.equal(typeof ScreenTargetController, "function");

    assert.equal(CUES.length, 23);
    assert.equal(CUE_BY_ID.size, 23);
    assert.equal(CUE_BY_ID.has("correct_4"), true);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "correct_4"), true);
    assert.equal(CUE_BY_ID.has("award_fanfare"), true);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "award_fanfare"), true);
    assert.equal(CUE_BY_ID.has("sector_zero"), false);
    assert.equal(CUE_BY_ID.has("sector_13"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "sector_zero"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "sector_13"), false);
    assert.equal(CUE_BY_ID.has("prop_bring"), false);
    assert.equal(Object.hasOwn(SYNTH_PRESETS, "prop_bring"), false);
    assert.equal("prop_bring" in SYNTH_PRESETS, false);
    assert.equal(Object.keys(SYNTH_PRESETS).length, 23);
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

  it("runs all 23 synth presets (including exact 50/60s and 15/20s timer beeps and award_fanfare) and 11 canvas presets cleanly", () => {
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

  it("enforces Stage 12 instant start, <=550ms crossfade fade-in, cos^2 fade-out, Echo-Dust tail & ducking, and 1500ms video cap", async () => {
    function createStage12MockAudioContext() {
      const gains = [];
      const convolvers = [];
      const biquadFilters = [];
      const delays = [];

      function makeParam(initial = 0) {
        const events = [];
        const param = {
          value: initial,
          events,
          setValueAtTime(val, atTime) {
            events.push({ kind: "set", val, atTime });
            param.value = val;
          },
          linearRampToValueAtTime(val, atTime) {
            events.push({ kind: "linear", val, atTime });
            param.value = val;
          },
          exponentialRampToValueAtTime(val, atTime) {
            assert.ok(val > 0, `exponentialRampToValueAtTime target must be > 0, got ${val}`);
            events.push({ kind: "exp", val, atTime });
            param.value = val;
          },
          cancelScheduledValues(atTime) {
            events.push({ kind: "cancel", atTime });
          },
        };
        return param;
      }

      return {
        sampleRate: 44100,
        currentTime: 10,
        state: "running",
        destination: { connect() {} },
        gains,
        convolvers,
        biquadFilters,
        delays,
        async resume() {},
        async close() {},
        createGain() {
          const node = {
            gain: makeParam(1),
            connections: [],
            connect(dest) {
              node.connections.push(dest);
            },
            disconnect() {},
          };
          gains.push(node);
          return node;
        },
        createOscillator() {
          return {
            type: "sine",
            frequency: makeParam(440),
            detune: makeParam(0),
            connect() {},
            disconnect() {},
            start() {},
            stop() {},
          };
        },
        createBiquadFilter() {
          const filter = {
            type: "lowpass",
            frequency: makeParam(1000),
            Q: makeParam(1),
            connections: [],
            connect(dest) {
              filter.connections.push(dest);
            },
            disconnect() {},
          };
          biquadFilters.push(filter);
          return filter;
        },
        createConvolver() {
          const conv = {
            buffer: null,
            connections: [],
            connect(dest) {
              conv.connections.push(dest);
            },
            disconnect() {},
          };
          convolvers.push(conv);
          return conv;
        },
        createDelay(maxDelayTime = 1) {
          const delay = {
            maxDelayTime,
            delayTime: makeParam(0),
            connections: [],
            connect(dest) {
              delay.connections.push(dest);
            },
            disconnect() {},
          };
          delays.push(delay);
          return delay;
        },
        createBuffer(channels, length, sampleRate) {
          const channelData = Array.from({ length: channels }, () => new Float32Array(length));
          return {
            numberOfChannels: channels,
            length,
            sampleRate,
            getChannelData(ch) {
              return channelData[ch];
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

    const prevAudioContext = globalThis.AudioContext;
    const mockCtx = createStage12MockAudioContext();
    globalThis.AudioContext = function MockStage12AudioContext() {
      return mockCtx;
    };

    try {
      const engine = new ChgkAudioEngine({ initialVolume: 0.9, initialEchoCutMs: 1200 });
      await engine.unlock();

      // 1. START from idle -> 0 ms fade-in at gain 1.0 (no MIN_EXP_GAIN ramp)
      const gainsBeforeStart = mockCtx.gains.length;
      engine.executeCommand({
        type: "START",
        cueId: "gong",
        fadeOutCueId: null,
        fadeDurationMs: 4000,
      });
      await new Promise((r) => setTimeout(r, 10));

      const gongVoiceGain = mockCtx.gains[gainsBeforeStart];
      assert.ok(gongVoiceGain, "Expected voiceGain for gong");
      const gongSetsAt10 = gongVoiceGain.gain.events.filter((e) => e.kind === "set" && e.atTime === 10);
      assert.ok(gongSetsAt10.some((e) => e.val === 1.0));
      assert.equal(
        gongVoiceGain.gain.events.some((e) => e.val === 0.0001),
        false,
        "START from silence must not ramp from 0.0001",
      );

      // 2. CROSSFADE with fadeOutCueId: null -> 0 ms fade-in at gain 1.0
      const gainsBeforeSilentCross = mockCtx.gains.length;
      engine.executeCommand({
        type: "CROSSFADE",
        cueId: "award_fanfare",
        fadeOutCueId: null,
        fadeDurationMs: 5000,
      });
      await new Promise((r) => setTimeout(r, 10));
      const fanfareVoiceGain = mockCtx.gains[gainsBeforeSilentCross];
      assert.equal(
        fanfareVoiceGain.gain.events.some((e) => e.kind === "linear"),
        false,
        "CROSSFADE from ended/null outgoing must start immediately at 1.0 without fade-in ramp",
      );

      // 3. Active CROSSFADE with fadeDurationMs = 7000 -> incoming 0.08->1.0 in <=0.55s, outgoing cos^2 over 7.0s, 0 echo tails
      const gainsBeforeCrossfade = mockCtx.gains.length;
      engine.executeCommand({
        type: "CROSSFADE",
        cueId: "volchok",
        fadeOutCueId: "award_fanfare",
        fadeDurationMs: 7000,
      });
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(engine.getActiveEchoTailCount(), 0);
      const fanfareOutEvents = fanfareVoiceGain.gain.events;
      const midKnot = fanfareOutEvents.find((e) => e.kind === "linear" && Math.abs(e.atTime - 13.5) < 1e-6);
      const threeQuarterKnot = fanfareOutEvents.find(
        (e) => e.kind === "linear" && Math.abs(e.atTime - 15.25) < 1e-6,
      );
      const finalKnot = fanfareOutEvents.find((e) => e.kind === "linear" && Math.abs(e.atTime - 17.0) < 1e-6);
      assert.ok(midKnot && Math.abs(midKnot.val - 0.5) < 0.02, `Expected cos^2(3.5s)≈0.50, got ${midKnot?.val}`);
      assert.ok(
        threeQuarterKnot && Math.abs(threeQuarterKnot.val - 0.1464) < 0.02,
        `Expected cos^2(5.25s)≈0.146, got ${threeQuarterKnot?.val}`,
      );
      assert.ok(finalKnot && finalKnot.val === 0, `Expected final knot 0.0, got ${finalKnot?.val}`);

      const volchokVoiceGain = mockCtx.gains[gainsBeforeCrossfade];
      const volchokSet = volchokVoiceGain.gain.events.filter((e) => e.kind === "set" && e.atTime === 10);
      const volchokRamps = volchokVoiceGain.gain.events.filter((e) => e.kind === "linear");
      assert.ok(volchokSet.some((e) => Math.abs(e.val - 0.08) < 1e-6));
      assert.equal(volchokRamps.length, 8);
      assert.ok(volchokRamps[volchokRamps.length - 1].atTime <= 10.55 + 1e-6);
      assert.ok(volchokRamps[volchokRamps.length - 1].atTime >= 10.50);
      assert.ok(Math.abs(volchokRamps[volchokRamps.length - 1].val - 1.0) < 1e-6);

      // 4. Second-click FADE_OUT_TO_IDLE (fadeDurationMs=4000, echoCutMs=1200) -> dry cut at +1.245, Echo-Dust tail, then ducking
      const convBefore = mockCtx.convolvers.length;
      const filtersBefore = mockCtx.biquadFilters.length;
      const gainsBeforeTail = mockCtx.gains.length;
      engine.executeCommand({
        type: "FADE_OUT_TO_IDLE",
        fadeOutCueId: "volchok",
        fadeDurationMs: 4000,
        echoCutMs: 1200,
      });

      assert.equal(engine.getActiveEchoTailCount(), 1);
      assert.equal(mockCtx.convolvers.length, convBefore + 1);
      const irBuf = mockCtx.convolvers[convBefore].buffer;
      assert.equal(irBuf.numberOfChannels, 2);

      const newFilters = mockCtx.biquadFilters.slice(filtersBefore);
      const hp = newFilters.find((f) => f.type === "highpass");
      const lp = newFilters.find((f) => f.type === "lowpass");
      assert.ok(hp && hp.frequency.value === 260);
      assert.ok(
        lp &&
          lp.frequency.events.some((e) => e.kind === "set" && e.val === 3000) &&
          lp.frequency.events.some((e) => e.kind === "linear" && e.val === 520),
      );

      const volchokDryRamps = volchokVoiceGain.gain.events.filter((e) => e.kind === "linear");
      const antiPopCut = volchokDryRamps[volchokDryRamps.length - 1];
      assert.ok(Math.abs(antiPopCut.atTime - 11.245) < 1e-6);
      assert.equal(antiPopCut.val, 0);

      // Subsequent startCue ducks active Echo-Dust tail to 0
      const tailGains = mockCtx.gains.slice(gainsBeforeTail);
      const wetOutGain = tailGains.find((g) => g.gain.events.some((e) => e.kind === "set" && e.val === 0.95));
      assert.ok(wetOutGain, "Expected wetOutGain node from Echo-Dust tail");
      await engine.startCue("gong");
      const duckRamps = wetOutGain.gain.events.filter((e) => e.kind === "linear");
      assert.equal(duckRamps[duckRamps.length - 1].val, 0);
      assert.ok(Math.abs(duckRamps[duckRamps.length - 1].atTime - 10.22) < 1e-6);

      engine.dispose();
      assert.equal(engine.getActiveEchoTailCount(), 0);
    } finally {
      globalThis.AudioContext = prevAudioContext;
    }

    // 5. ChgkVideoEngine optical dissolve cap <= 1500ms
    const fake2d = createFakeCanvas2dContext();
    const fakeDoc = {
      createElement(tag) {
        const el = {
          tagName: tag.toUpperCase(),
          style: {},
          className: "",
          children: [],
          clientWidth: 1280,
          clientHeight: 720,
          width: 0,
          height: 0,
          _src: "",
          get src() { return el._src; },
          set src(v) { el._src = v; },
          get offsetWidth() { return 1280; },
          get innerHTML() { return ""; },
          set innerHTML(_v) { el.children.length = 0; },
          appendChild(child) { el.children.push(child); return child; },
          getContext() { return fake2d; },
          getBoundingClientRect() { return { width: 1280, height: 720 }; },
          play() { return Promise.resolve(); },
          pause() {},
          load() {},
          hasAttribute() { return false; },
          removeAttribute() {},
          addEventListener() {},
          removeEventListener() {},
        };
        return el;
      },
    };
    const container = fakeDoc.createElement("div");
    container.ownerDocument = fakeDoc;
    const videoEngine = new ChgkVideoEngine(container, { isPreview: false });
    videoEngine.transitionTo("volchok", 7500, { startedAtMs: Date.now() });
    assert.equal(container.children[0].style.transition, "opacity 1500ms ease-in-out");
    assert.equal(container.children[1].style.transition, "opacity 1500ms ease-in-out");
    videoEngine.dispose();
  });
});
