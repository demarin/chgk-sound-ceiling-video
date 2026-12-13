import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CUE_BY_ID } from "../public/js/catalog.js";
import { SYNTH_PRESETS, ChgkAudioEngine } from "../public/js/audio-engine.js";
import { ScreenTargetController } from "../public/js/operator-app.js";
import { createProjectorCloseHandler } from "../public/js/projector-app.js";
import {
  createChgkServer,
  buildKioskArgs,
  parseLinuxXrandrDisplays,
  annotateMirroredDisplays,
} from "../server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function httpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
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
          const buf = Buffer.concat(chunks);
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: buf,
            text: buf.toString("utf8"),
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

function encodeMaskedClientFrame(opcode, payloadBuf = Buffer.alloc(0), { fin = true, masked = true, force64BitLen = null } = {}) {
  const buf = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = force64BitLen !== null ? force64BitLen : buf.length;
  const b0 = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  const maskBit = masked ? 0x80 : 0x00;

  let header;
  if (force64BitLen === null && len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = b0;
    header[1] = maskBit | len;
  } else if (force64BitLen === null && len <= 65535) {
    header = Buffer.allocUnsafe(4);
    header[0] = b0;
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = b0;
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  if (!masked) {
    return Buffer.concat([header, buf]);
  }

  const maskKey = crypto.randomBytes(4);
  const maskedPayload = Buffer.allocUnsafe(buf.length);
  for (let i = 0; i < buf.length; i += 1) {
    maskedPayload[i] = buf[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, maskedPayload]);
}

function connectRawWebSocket(port, reqPath = "/ws") {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const expectedAccept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");

    const req = http.request({
      hostname: "127.0.0.1",
      port,
      method: "GET",
      path: reqPath,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
      },
    });

    req.on("error", reject);

    req.on("response", (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        reject(new Error(`Unexpected HTTP response ${res.statusCode}: ${Buffer.concat(chunks).toString("utf8")}`));
      });
    });

    req.on("upgrade", (res, socket, head) => {
      try {
        assert.equal(res.statusCode, 101);
        assert.equal(res.headers["sec-websocket-accept"], expectedAccept);
      } catch (err) {
        socket.destroy();
        reject(err);
        return;
      }

      let rxBuf = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
      const frames = [];
      const waiters = [];
      let closedPromiseResolve;
      const closedPromise = new Promise((r) => {
        closedPromiseResolve = r;
      });

      function pushFrame(frame) {
        if (waiters.length > 0) {
          const idx = waiters.findIndex((w) => !w.predicate || w.predicate(frame));
          if (idx !== -1) {
            const [waiter] = waiters.splice(idx, 1);
            clearTimeout(waiter.timer);
            waiter.resolve(frame);
            return;
          }
        }
        frames.push(frame);
      }

      function parseFrames() {
        while (rxBuf.length >= 2) {
          const b0 = rxBuf[0];
          const b1 = rxBuf[1];
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let payloadLen = b1 & 0x7f;
          let offset = 2;

          if (payloadLen === 126) {
            if (rxBuf.length < 4) break;
            payloadLen = rxBuf.readUInt16BE(2);
            offset = 4;
          } else if (payloadLen === 127) {
            if (rxBuf.length < 10) break;
            payloadLen = Number(rxBuf.readBigUInt64BE(2));
            offset = 10;
          }

          const maskOffset = masked ? 4 : 0;
          if (rxBuf.length < offset + maskOffset + payloadLen) {
            break;
          }

          const payload = Buffer.from(rxBuf.subarray(offset + maskOffset, offset + maskOffset + payloadLen));
          rxBuf = rxBuf.subarray(offset + maskOffset + payloadLen);

          let json = null;
          if (opcode === 0x1) {
            json = JSON.parse(payload.toString("utf8"));
          } else if (opcode === 0x8 && payload.length >= 2) {
            json = { closeCode: payload.readUInt16BE(0), reason: payload.subarray(2).toString("utf8") };
          }
          pushFrame({ opcode, payload, json });
        }
      }

      socket.on("data", (chunk) => {
        rxBuf = rxBuf.length === 0 ? Buffer.from(chunk) : Buffer.concat([rxBuf, chunk]);
        parseFrames();
      });

      socket.on("close", () => {
        closedPromiseResolve();
      });

      socket.on("error", () => {
        closedPromiseResolve();
      });

      if (rxBuf.length > 0) {
        parseFrames();
      }

      resolve({
        socket,
        headers: res.headers,
        nextFrame(predicate = null, timeoutMs = 3000) {
          const existingIdx = frames.findIndex((f) => !predicate || predicate(f));
          if (existingIdx !== -1) {
            const [match] = frames.splice(existingIdx, 1);
            return Promise.resolve(match);
          }
          return new Promise((resWait, rejWait) => {
            const waiter = {
              predicate,
              resolve: resWait,
              timer: setTimeout(() => {
                const i = waiters.indexOf(waiter);
                if (i !== -1) waiters.splice(i, 1);
                rejWait(new Error("Timed out waiting for WS frame"));
              }, timeoutMs),
            };
            waiters.push(waiter);
          });
        },
        async nextJson(type = null, timeoutMs = 3000) {
          const frame = await this.nextFrame(
            (f) => f.opcode === 0x1 && (!type || f.json?.type === type),
            timeoutMs,
          );
          return frame.json;
        },
        sendJson(obj) {
          socket.write(encodeMaskedClientFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8")));
        },
        sendRaw(buf) {
          socket.write(buf);
        },
        waitClosed() {
          return closedPromise;
        },
        close() {
          if (!socket.destroyed) {
            try {
              const codeBuf = Buffer.allocUnsafe(2);
              codeBuf.writeUInt16BE(1000, 0);
              socket.end(encodeMaskedClientFrame(0x8, codeBuf));
            } catch {
              socket.destroy();
            }
          }
          return closedPromise;
        },
      });
    });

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
            if (idx === -1) break;
            const rawFrame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            if (!rawFrame.trim() || rawFrame.startsWith(":")) continue;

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
              waiters.shift().resolve(parsed);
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
          nextEvent(timeoutMs = 3000) {
            if (events.length > 0) return Promise.resolve(events.shift());
            return new Promise((resWait, rejWait) => {
              const waiter = {
                resolve(ev) {
                  clearTimeout(timer);
                  resWait(ev);
                },
              };
              const timer = setTimeout(() => {
                const i = waiters.indexOf(waiter);
                if (i !== -1) waiters.splice(i, 1);
                rejWait(new Error("Timed out waiting for SSE event"));
              }, timeoutMs);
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

function createFakeBufferAudioContext() {
  const scheduled = {
    oscillators: [],
    bufferSources: [],
    gains: [],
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

  const ctx = {
    scheduled,
    sampleRate: 44100,
    currentTime: 10,
    state: "running",
    destination: { connect() {} },
    async resume() {
      ctx.state = "running";
    },
    async close() {},
    createGain() {
      const gainNode = {
        gain: makeAudioParam(1),
        disconnected: false,
        connect() {},
        disconnect() {
          gainNode.disconnected = true;
        },
      };
      scheduled.gains.push(gainNode);
      return gainNode;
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
      const src = {
        buffer: null,
        loop: false,
        onended: null,
        startedArgs: null,
        stopped: false,
        connect() {},
        disconnect() {},
        start(when, offset) {
          src.startedArgs = { when, offset };
        },
        stop() {
          src.stopped = true;
        },
      };
      scheduled.bufferSources.push(src);
      return src;
    },
    async decodeAudioData(arrayBuf) {
      const text = Buffer.from(arrayBuf).toString("utf8");
      if (text === "CORRUPT") {
        throw new Error("Unable to decode audio data");
      }
      return {
        duration: 40,
        numberOfChannels: 2,
        sampleRate: 44100,
        tag: text,
      };
    },
  };
  return ctx;
}

describe("Stage 03 — RFC 6455 WebSocket /ws, OBS Telemetry & Network API", () => {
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

  it("rejects non-/ws upgrades with 404 and invalid upgrade headers with 400", async () => {
    await assert.rejects(
      () => connectRawWebSocket(port, "/invalid-ws"),
      /Unexpected HTTP response 404/,
    );

    const badUpgrade = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        method: "GET",
        path: "/ws",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
        },
      });
      req.on("response", (res) => resolve(res.statusCode));
      req.on("error", reject);
      req.end();
    });
    assert.equal(badUpgrade, 400);
  });

  it("completes RFC 6455 handshake, pushes WELCOME, forwards OPERATOR_SYNC & POST /api/sync with elapsedSec, and tracks OBS_STATUS", async () => {
    const sse = await openSseClient(port, "/api/events");
    const initialSse = await sse.nextEvent();
    assert.equal(initialSse.event, "sync");
    assert.equal(initialSse.data.activeCueId, null);

    const obsWs = await connectRawWebSocket(port, "/ws?role=obs&clientId=obs-studio-1");
    const operatorWs = await connectRawWebSocket(port, "/ws?role=operator&clientId=op-1");

    try {
      const obsWelcome = await obsWs.nextJson("WELCOME");
      assert.equal(typeof obsWelcome.serverNowMs, "number");
      assert.equal(obsWelcome.state.ceilingVideoId, "idle");
      assert.equal(obsWelcome.obsTelemetry.connectedCount, 1);
      assert.equal(obsWelcome.network.port, port);
      assert.ok(obsWelcome.network.fallbackObsUrl.endsWith(`:${port}/obs-audio.html`));

      const opWelcome = await operatorWs.nextJson("WELCOME");
      assert.equal(opWelcome.obsTelemetry.connectedCount, 1);

      // SSE must emit event: obs upon OBS connection mutation
      const sseObsConnect = await sse.nextEvent();
      assert.equal(sseObsConnect.event, "obs");
      assert.equal(sseObsConnect.data.connectedCount, 1);

      // OBS_STATUS update -> OBS_TELEMETRY over WS, SSE, and GET /api/network
      obsWs.sendJson({
        type: "OBS_STATUS",
        clientId: "obs-studio-1",
        preloadedCount: 5,
        totalAudioFiles: 7,
        audioUnlocked: true,
        activeCueId: null,
        userAgent: "OBS-CEF/103",
      });

      const opTelemetry = await operatorWs.nextJson("OBS_TELEMETRY");
      assert.equal(opTelemetry.obsTelemetry.connectedCount, 1);
      assert.equal(opTelemetry.obsTelemetry.preloadedCount, 5);
      assert.equal(opTelemetry.obsTelemetry.totalAudioFiles, 7);
      assert.equal(opTelemetry.obsTelemetry.audioUnlocked, true);

      const sseObsUpdate = await sse.nextEvent();
      assert.equal(sseObsUpdate.event, "obs");
      assert.equal(sseObsUpdate.data.preloadedCount, 5);

      const netRes = await httpRequest({ port, reqPath: "/api/network" });
      assert.equal(netRes.statusCode, 200);
      const netJson = JSON.parse(netRes.text);
      assert.equal(netJson.port, port);
      assert.equal(netJson.obsTelemetry.preloadedCount, 5);
      assert.equal(netJson.obsTelemetry.clients[0].transport, "ws");

      // Operator sends OPERATOR_SYNC (using >126 byte 16-bit masked payload) -> pushed to OBS WS + SSE
      const opSyncState = {
        activeCueId: "minute_60",
        fadingOutCueIds: [],
        ceilingVideoId: "minute_60",
        transition: {
          type: "START",
          cueId: "minute_60",
          sessionId: "op-session-1",
          startedAtMs: Date.now(),
        },
        transitionSeq: 1,
        fadeDurationMs: 700,
        masterVolume: 0.88,
        score: { znatoki: 2, viewers: 1 },
        mediaVersion: 1,
      };
      operatorWs.sendJson({ type: "OPERATOR_SYNC", state: opSyncState });

      const obsSync = await obsWs.nextJson("SYNC_STATE");
      assert.equal(obsSync.state.activeCueId, "minute_60");
      assert.equal(obsSync.state.transitionSeq, 1);
      assert.ok(typeof obsSync.state.serverStartedAtMs === "number");
      assert.ok(obsSync.state.elapsedSec >= 0 && obsSync.state.elapsedSec < 5);

      const sseSync = await sse.nextEvent();
      assert.equal(sseSync.event, "sync");
      assert.equal(sseSync.data.activeCueId, "minute_60");

      // Wait 40ms then POST /api/sync volume tweak -> elapsedSec preserves and grows, wsClients returned
      await new Promise((r) => setTimeout(r, 40));
      const postRes = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/sync",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...opSyncState,
          masterVolume: 0.65,
        }),
      });
      assert.equal(postRes.statusCode, 200);
      const postJson = JSON.parse(postRes.text);
      assert.equal(postJson.clients, 1);
      assert.equal(postJson.wsClients, 2);
      assert.ok(postJson.state.elapsedSec >= 0.03);

      const obsVolSync = await obsWs.nextJson("SYNC_STATE");
      assert.equal(obsVolSync.state.masterVolume, 0.65);

      const sseVolSync = await sse.nextEvent();
      assert.equal(sseVolSync.event, "sync");

      // Fragmented text frame (0x1 fin=false followed by 0x0 fin=true) + PING -> PONG
      const fragPart1 = Buffer.from('{"type":', "utf8");
      const fragPart2 = Buffer.from('"PING"}', "utf8");
      operatorWs.sendRaw(encodeMaskedClientFrame(0x1, fragPart1, { fin: false }));
      operatorWs.sendRaw(encodeMaskedClientFrame(0x0, fragPart2, { fin: true }));
      const pongJson = await operatorWs.nextJson("PONG");
      assert.equal(typeof pongJson.serverNowMs, "number");

      // Raw RFC 6455 Ping (0x9) -> Pong (0xA)
      operatorWs.sendRaw(encodeMaskedClientFrame(0x9, Buffer.from("hb")));
      const pongFrame = await operatorWs.nextFrame((f) => f.opcode === 0xA);
      assert.equal(pongFrame.payload.toString("utf8"), "hb");

      // Disconnect OBS WS -> cleans up obsClients & notifies operator
      await obsWs.close();
      const opAfterDisconnect = await operatorWs.nextJson("OBS_TELEMETRY");
      assert.equal(opAfterDisconnect.obsTelemetry.connectedCount, 0);

      const sseObsDisconnect = await sse.nextEvent();
      assert.equal(sseObsDisconnect.event, "obs");
      assert.equal(sseObsDisconnect.data.connectedCount, 0);

      // HTTP fallback POST /api/obs-status
      const httpObsRes = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/obs-status",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: "obs-http-fallback",
          preloadedCount: 3,
          totalAudioFiles: 4,
          audioUnlocked: true,
          activeCueId: "minute_60",
        }),
      });
      assert.equal(httpObsRes.statusCode, 200);
      const httpObsJson = JSON.parse(httpObsRes.text);
      assert.equal(httpObsJson.ok, true);
      assert.equal(httpObsJson.obsTelemetry.connectedCount, 1);
      assert.equal(httpObsJson.obsTelemetry.clients[0].transport, "http");
      assert.equal(app.getObsTelemetry().preloadedCount, 3);
    } finally {
      await obsWs.close();
      await operatorWs.close();
      sse.close();
    }
  });

  it("survives malformed JSON, oversized 64-bit frames, unmasked frames, and binary opcodes cleanly", async () => {
    const ws1 = await connectRawWebSocket(port, "/ws?role=operator");
    await ws1.nextJson("WELCOME");

    // Malformed JSON must not disconnect or crash
    ws1.sendRaw(encodeMaskedClientFrame(0x1, Buffer.from("{not-valid-json")));
    ws1.sendJson({ type: "PING" });
    const pong = await ws1.nextJson("PONG");
    assert.equal(pong.type, "PONG");
    await ws1.close();

    // Oversized 64-bit frame (> 64 KB) -> close 1009
    const wsBig = await connectRawWebSocket(port, "/ws?role=obs");
    await wsBig.nextJson("WELCOME");
    wsBig.sendRaw(encodeMaskedClientFrame(0x1, Buffer.alloc(0), { force64BitLen: 100000 }));
    const bigClose = await wsBig.nextFrame((f) => f.opcode === 0x8);
    assert.equal(bigClose.json.closeCode, 1009);
    await wsBig.waitClosed();

    // Unmasked client frame -> close 1002
    const wsUnmasked = await connectRawWebSocket(port, "/ws?role=obs");
    await wsUnmasked.nextJson("WELCOME");
    wsUnmasked.sendRaw(encodeMaskedClientFrame(0x1, Buffer.from("{}"), { masked: false }));
    const protoClose = await wsUnmasked.nextFrame((f) => f.opcode === 0x8);
    assert.equal(protoClose.json.closeCode, 1002);
    await wsUnmasked.waitClosed();

    // Binary opcode -> close 1003
    const wsBin = await connectRawWebSocket(port, "/ws?role=obs");
    await wsBin.nextJson("WELCOME");
    wsBin.sendRaw(encodeMaskedClientFrame(0x2, Buffer.from([1, 2, 3])));
    const binClose = await wsBin.nextFrame((f) => f.opcode === 0x8);
    assert.equal(binClose.json.closeCode, 1003);
    await wsBin.waitClosed();

    // Server still healthy after malformed clients
    const healthRes = await httpRequest({ port, reqPath: "/api/network" });
    assert.equal(healthRes.statusCode, 200);
  });
});

describe("Stage 03 — Hybrid Multi-Monitor Discovery & Kiosk Launcher API", () => {
  it("builds frameless --kiosk flags on external displays and safe windowed --app flags on primary/mirrored displays via buildKioskArgs()", () => {
    const argsWin = buildKioskArgs({
      url: "http://localhost:3000/projector.html?kiosk=1",
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      profileDir: "/tmp/chgk-kiosk",
      fullscreen: true,
      platform: "win32",
    });

    assert.equal(argsWin.includes("--kiosk"), true, "External fullscreen launch must use frameless --kiosk");
    assert.equal(argsWin.includes("--start-fullscreen"), false, "Must not mix --start-fullscreen with --kiosk");
    assert.equal(
      argsWin.some((a) => a.startsWith("--app=")),
      false,
      "Frameless --kiosk must pass positional URL instead of --app= to avoid Chrome App titlebar",
    );
    assert.deepEqual(argsWin, [
      "--user-data-dir=/tmp/chgk-kiosk",
      "--window-position=1920,0",
      "--window-size=1920,1080",
      "--kiosk",
      "--autoplay-policy=no-user-gesture-required",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-infobars",
      "--disable-session-crashed-bubble",
      "--disable-restore-session-state",
      "--disable-features=Translate",
      "http://localhost:3000/projector.html?kiosk=1",
    ]);

    const argsLinuxWindowed = buildKioskArgs({
      url: "http://localhost:3000/projector.html?kiosk=1",
      bounds: { x: 200, y: 150, width: 1382, height: 778 },
      profileDir: "/tmp/chgk-kiosk-linux",
      fullscreen: false,
      platform: "linux",
      env: { DISPLAY: ":0" },
    });

    assert.equal(argsLinuxWindowed.includes("--kiosk"), false);
    assert.equal(argsLinuxWindowed.includes("--start-fullscreen"), false);
    assert.ok(argsLinuxWindowed.includes("--app=http://localhost:3000/projector.html?kiosk=1"));
    assert.ok(argsLinuxWindowed.includes("--ozone-platform=x11"));
    assert.ok(argsLinuxWindowed.includes("--class=chgk-projector"));
    assert.ok(argsLinuxWindowed.includes("--disable-features=Translate"));
  });

  it("normalizes displays, launches native kiosk with exact flags, kills previous process on relaunch, and closes cleanly", async () => {
    const launchedCalls = [];
    const killedPids = [];
    let nextPid = 9001;

    const app = createChgkServer({
      rootDir: ROOT_DIR,
      keepAliveMs: 0,
      enableFileLogging: false,
      displayDetector: async () => [
        {
          DeviceName: "\\\\.\\DISPLAY1",
          Primary: true,
          Bounds: { X: 0, Y: 0, Width: 1920, Height: 1080 },
        },
        {
          DeviceName: "\\\\.\\DISPLAY2",
          Primary: false,
          Bounds: { X: 1920, Y: 0, Width: 1920, Height: 1080 },
        },
      ],
      kioskLauncher: async ({ url, bounds, displayId, profileDir, args, fullscreen }) => {
        const pid = nextPid++;
        launchedCalls.push({ pid, url, bounds, displayId, profileDir, args, fullscreen });
        const listeners = new Map();
        return {
          pid,
          on(ev, fn) {
            listeners.set(ev, fn);
          },
          kill() {
            killedPids.push(pid);
          },
        };
      },
    });

    let port;
    await new Promise((resolve) => {
      app.server.listen(0, "127.0.0.1", () => {
        port = app.server.address().port;
        resolve();
      });
    });

    try {
      const dispRes = await httpRequest({ port, reqPath: "/api/displays" });
      assert.equal(dispRes.statusCode, 200);
      const dispJson = JSON.parse(dispRes.text);
      assert.equal(dispJson.nativeKioskSupported, true);
      assert.equal(dispJson.browserExecutableFound, true);
      assert.equal(dispJson.displays.length, 2);
      assert.deepEqual(dispJson.displays[1], {
        id: "\\\\.\\DISPLAY2",
        label: "Экран 2 (1920\u00d71080, Внешний)",
        isPrimary: false,
        isMirrored: false,
        bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
        source: "native",
      });

      // Launch on external display (even if stale body.bounds=(0,0) are sent, matchedDisplay.bounds wins)
      const launch1 = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayId: "\\\\.\\DISPLAY2",
          bounds: { x: 0, y: 0, width: 800, height: 600 },
        }),
      });
      assert.equal(launch1.statusCode, 200);
      const launch1Json = JSON.parse(launch1.text);
      assert.equal(launch1Json.ok, true);
      assert.equal(launch1Json.mode, "native-kiosk");
      assert.equal(launch1Json.fullscreen, true);
      assert.equal(launch1Json.warning, null);
      assert.equal(launch1Json.kioskState.active, true);
      assert.equal(launch1Json.kioskState.pid, 9001);

      assert.equal(launchedCalls.length, 1);
      assert.deepEqual(launchedCalls[0].bounds, { x: 1920, y: 0, width: 1920, height: 1080 });
      assert.ok(
        launchedCalls[0].url.startsWith(
          `http://localhost:${port}/projector.html?kiosk=1&fullscreen=1&targetX=1920&targetY=0&targetW=1920&targetH=1080`,
        ),
      );
      assert.equal(launchedCalls[0].args.includes("--kiosk"), true);
      assert.equal(launchedCalls[0].args.includes("--start-fullscreen"), false);
      assert.ok(launchedCalls[0].args.includes("--window-position=1920,0"));
      assert.ok(launchedCalls[0].args.includes("--window-size=1920,1080"));
      assert.ok(launchedCalls[0].args.includes("--autoplay-policy=no-user-gesture-required"));
      assert.ok(launchedCalls[0].args.includes("--disable-features=Translate"));
      assert.equal(launchedCalls[0].args[launchedCalls[0].args.length - 1], launchedCalls[0].url);

      // Verify temporary Chrome profile disables Translate and system titlebar frame
      const prefsRaw = await fsp.readFile(path.join(launchedCalls[0].profileDir, "Default", "Preferences"), "utf8");
      const prefsJson = JSON.parse(prefsRaw);
      assert.equal(prefsJson.translate?.enabled, false);
      assert.equal(prefsJson.browser?.custom_chrome_frame, true);

      // Relaunch on primary display -> must kill previous process 9001 first & use safe windowed fallback
      const launch2 = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayId: "\\\\.\\DISPLAY1" }),
      });
      assert.equal(launch2.statusCode, 200);
      const launch2Json = JSON.parse(launch2.text);
      assert.equal(launch2Json.kioskState.pid, 9002);
      assert.equal(launch2Json.fullscreen, false);
      assert.ok(typeof launch2Json.warning === "string" && launch2Json.warning.length > 0);
      assert.equal(launchedCalls[1].args.includes("--kiosk"), false);
      assert.equal(launchedCalls[1].args.includes("--start-fullscreen"), false);
      assert.ok(launchedCalls[1].args.includes(`--app=${launchedCalls[1].url}`));
      assert.deepEqual(killedPids, [9001]);

      // Close projector -> must kill 9002 and mark inactive
      const closeRes = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/close",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(closeRes.statusCode, 200);
      const closeJson = JSON.parse(closeRes.text);
      assert.equal(closeJson.ok, true);
      assert.equal(closeJson.kioskState.active, false);
      assert.deepEqual(killedPids, [9001, 9002]);
    } finally {
      await app.close();
    }
  });

  it("detects mirrored displays, launches mirrored HDMI-1 windowed, and rejects disconnected displayId", async () => {
    const mirroredStdout = [
      "eDP-1 connected primary 1920x1080+0+0",
      "HDMI-1 connected 1920x1080+0+0",
    ].join("\n");
    const parsedMirror = parseLinuxXrandrDisplays(mirroredStdout);
    assert.equal(parsedMirror.length, 2);
    assert.equal(parsedMirror[0].isMirrored, false);
    assert.equal(parsedMirror[1].isMirrored, true);
    assert.equal(parsedMirror[1].label, "HDMI-1 (1920×1080, Зеркало основного!)");

    // Idempotence: repeated annotateMirroredDisplays calls must not double-annotate labels
    const reannotatedMirror = annotateMirroredDisplays(parsedMirror);
    assert.equal(reannotatedMirror[1].label, "HDMI-1 (1920×1080, Зеркало основного!)");
    assert.equal(reannotatedMirror[1].label.includes("[Зеркало основного]"), false);

    const customMirrored = [
      { id: "eDP-1", label: "Built-in", isPrimary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: "HDMI-1", label: "Projector", isPrimary: false, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ];
    const customPass1 = annotateMirroredDisplays(customMirrored);
    const customPass2 = annotateMirroredDisplays(customPass1);
    assert.equal(customPass1[1].label, "Projector [Зеркало основного]");
    assert.equal(customPass2[1].label, "Projector [Зеркало основного]");

    const launched = [];
    let currentDisplays = parsedMirror;
    const mirrorApp = createChgkServer({
      rootDir: ROOT_DIR,
      keepAliveMs: 0,
      enableFileLogging: false,
      displayDetector: async () => currentDisplays,
      kioskLauncher: async (info) => {
        launched.push(info);
        return { pid: 7777, on() {}, kill() {} };
      },
    });

    let port;
    await new Promise((resolve) => {
      mirrorApp.server.listen(0, "127.0.0.1", () => {
        port = mirrorApp.server.address().port;
        resolve();
      });
    });

    try {
      // GET /api/displays must return single non-duplicated mirror label
      const displaysRes = await httpRequest({
        port,
        method: "GET",
        reqPath: "/api/displays",
      });
      assert.equal(displaysRes.statusCode, 200);
      const displaysJson = JSON.parse(displaysRes.text);
      assert.equal(displaysJson.displays.length, 2);
      assert.equal(displaysJson.displays[1].isMirrored, true);
      assert.equal(displaysJson.displays[1].label, "HDMI-1 (1920×1080, Зеркало основного!)");
      assert.equal(displaysJson.displays[1].label.includes("[Зеркало основного]"), false);

      // Launch without explicit displayId on mirrored setup -> safe windowed mode with Mirror warning
      const defaultMirrorLaunch = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(defaultMirrorLaunch.statusCode, 200);
      const defaultMirrorJson = JSON.parse(defaultMirrorLaunch.text);
      assert.equal(defaultMirrorJson.ok, true);
      assert.equal(defaultMirrorJson.fullscreen, false);
      assert.ok(defaultMirrorJson.warning && defaultMirrorJson.warning.includes("Mirror"));
      assert.equal(launched.length, 1);

      // Launch on mirrored HDMI-1 -> must NOT use --start-fullscreen, centered 72% window
      const mirrorLaunch = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayId: "HDMI-1" }),
      });
      assert.equal(mirrorLaunch.statusCode, 200);
      const mirrorJson = JSON.parse(mirrorLaunch.text);
      assert.equal(mirrorJson.ok, true);
      assert.equal(mirrorJson.fullscreen, false);
      assert.ok(mirrorJson.warning && mirrorJson.warning.includes("Mirror"));
      assert.equal(launched.length, 2);
      assert.equal(launched[1].args.includes("--kiosk"), false);
      assert.equal(launched[1].args.includes("--start-fullscreen"), false);
      assert.equal(launched[1].bounds.width, Math.round(1920 * 0.72));
      assert.equal(launched[1].bounds.height, Math.round(1080 * 0.72));

      // Disconnect HDMI-1 -> launching HDMI-1 returns DISPLAY_NOT_FOUND without launching on primary
      currentDisplays = [parsedMirror[0]];
      const missingRes = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayId: "HDMI-1" }),
      });
      assert.equal(missingRes.statusCode, 200);
      const missingJson = JSON.parse(missingRes.text);
      assert.equal(missingJson.ok, false);
      assert.equal(missingJson.error, "DISPLAY_NOT_FOUND");
      assert.equal(launched.length, 2);
    } finally {
      await mirrorApp.close();
    }

    assert.deepEqual(annotateMirroredDisplays([]), []);
  });

  it("exits fullscreen before network I/O, bounds stalled close fetch, and resets closingInProgress when window.close() is blocked", async () => {
    const events = [];
    let fullscreenElement = { id: "projector-stage" };
    let closeCalls = 0;

    const fakeDoc = {
      get fullscreenElement() {
        return fullscreenElement;
      },
      async exitFullscreen() {
        events.push("exitFullscreen");
        fullscreenElement = null;
      },
    };
    const fakeWin = {
      close() {
        closeCalls += 1;
        events.push(`window.close:${closeCalls}`);
      },
    };
    const postedMessages = [];
    const fakeChannel = {
      postMessage(msg) {
        postedMessages.push(msg);
      },
    };

    // Simulate a stalled/unreachable server (fetch never settles)
    const stalledFetch = (url, opts) => {
      events.push(`fetch:${url}:${Boolean(opts?.keepalive)}`);
      return new Promise(() => {});
    };

    const closeProjectorWindow = createProjectorCloseHandler({
      doc: fakeDoc,
      win: fakeWin,
      fetchFn: stalledFetch,
      channel: fakeChannel,
      logFn: () => {},
      closeTimeoutMs: 40,
    });

    const t0 = Date.now();
    await closeProjectorWindow("escape-key");
    const elapsedMs = Date.now() - t0;

    assert.equal(fullscreenElement, null);
    assert.ok(elapsedMs < 500, `Expected bounded close wait, got ${elapsedMs}ms`);
    assert.deepEqual(events.slice(0, 3), [
      "exitFullscreen",
      "fetch:/api/projector/close:true",
      "window.close:1",
    ]);
    assert.deepEqual(postedMessages[0], { type: "PROJECTOR_CLOSED", reason: "escape-key" });

    // Because window.close() was blocked (tab remained open), a second click/Escape must NOT deadlock
    fullscreenElement = { id: "projector-stage" };
    await closeProjectorWindow("hud-button");
    assert.equal(closeCalls, 2);
    assert.equal(fullscreenElement, null);
    assert.deepEqual(postedMessages[1], { type: "PROJECTOR_CLOSED", reason: "hud-button" });
  });

  it("returns fallbackToBrowser: true on non-Windows hosts without custom launcher and drives ScreenTargetController fallback", async () => {
    const app = createChgkServer({
      rootDir: ROOT_DIR,
      keepAliveMs: 0,
      enableFileLogging: false,
      allowNativeDetection: false,
      displayDetector: async () => ({
        platform: "linux",
        nativeKioskSupported: false,
        browserExecutableFound: false,
        displays: [],
      }),
    });

    let port;
    await new Promise((resolve) => {
      app.server.listen(0, "127.0.0.1", () => {
        port = app.server.address().port;
        resolve();
      });
    });

    try {
      const dispRes = await httpRequest({ port, reqPath: "/api/displays" });
      assert.equal(dispRes.statusCode, 200);
      const dispJson = JSON.parse(dispRes.text);
      assert.equal(dispJson.nativeKioskSupported, false);
      assert.deepEqual(dispJson.displays, []);

      const launchRes = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(launchRes.statusCode, 200);
      const launchJson = JSON.parse(launchRes.text);
      assert.equal(launchJson.ok, false);
      assert.equal(launchJson.fallbackToBrowser, true);
    } finally {
      await app.close();
    }

    const appNoDetector = createChgkServer({
      rootDir: ROOT_DIR,
      keepAliveMs: 0,
      enableFileLogging: false,
      allowNativeDetection: false,
    });

    let port2;
    await new Promise((resolve) => {
      appNoDetector.server.listen(0, "127.0.0.1", () => {
        port2 = appNoDetector.server.address().port;
        resolve();
      });
    });

    try {
      const dispRes2 = await httpRequest({ port: port2, reqPath: "/api/displays" });
      assert.equal(dispRes2.statusCode, 200);
      const dispJson2 = JSON.parse(dispRes2.text);
      assert.equal(dispJson2.nativeKioskSupported, false);
      assert.equal(dispJson2.browserExecutableFound, false);
      assert.deepEqual(dispJson2.displays, []);

      const launchRes2 = await httpRequest({
        port: port2,
        method: "POST",
        reqPath: "/api/projector/launch",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(launchRes2.statusCode, 200);
      const launchJson2 = JSON.parse(launchRes2.text);
      assert.equal(launchJson2.ok, false);
      assert.equal(launchJson2.fallbackToBrowser, true);
    } finally {
      await appNoDetector.close();
    }

    // Exercise ScreenTargetController with browser fallback + getScreenDetails + requestFullscreen
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    const openedPopups = [];
    const fullscreenCalls = [];
    const extScreen = {
      label: "Projector HDMI",
      isPrimary: false,
      left: 1920,
      top: 0,
      width: 1920,
      height: 1080,
      availLeft: 1920,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1080,
    };

    globalThis.fetch = async (url) => {
      if (url === "/api/displays") {
        return {
          ok: true,
          async json() {
            return {
              platform: "linux",
              nativeKioskSupported: false,
              browserExecutableFound: false,
              displays: [],
              kioskState: { active: false },
            };
          },
        };
      }
      throw new Error(`Unexpected fetch ${url}`);
    };

    globalThis.window = {
      async getScreenDetails() {
        return {
          currentScreen: { isPrimary: true, left: 0, top: 0, width: 1920, height: 1080 },
          screens: [
            { label: "Laptop", isPrimary: true, left: 0, top: 0, width: 1920, height: 1080 },
            extScreen,
          ],
        };
      },
      open(url, target, features) {
        const loadListeners = [];
        const win = {
          closed: false,
          url,
          target,
          features,
          focused: false,
          focus() {
            win.focused = true;
          },
          close() {
            win.closed = true;
          },
          addEventListener(ev, fn) {
            if (ev === "load") loadListeners.push(fn);
          },
          document: {
            documentElement: {
              async requestFullscreen(opts) {
                fullscreenCalls.push(opts);
              },
            },
          },
          triggerLoad() {
            for (const fn of loadListeners) fn();
          },
        };
        openedPopups.push(win);
        return win;
      },
    };

    try {
      const targetCtrl = new ScreenTargetController();
      const detected = await targetCtrl.detectDisplays({ requestBrowserPermission: true });
      assert.equal(detected.displays.length, 2);
      assert.equal(detected.selectedDisplay.isPrimary, false);
      assert.equal(detected.selectedDisplay.bounds.x, 1920);

      const opened = await targetCtrl.openProjector();
      assert.equal(opened.placement, "external-screen");
      assert.equal(openedPopups.length, 1);
      assert.match(openedPopups[0].features, /left=1920,top=0,width=1920,height=1080/);
      openedPopups[0].triggerLoad();
      assert.equal(fullscreenCalls.length, 1);
      assert.equal(fullscreenCalls[0].screen, extScreen);
      assert.equal(targetCtrl.isOpen(), true);

      await targetCtrl.closeProjector();
      assert.equal(targetCtrl.isOpen(), false);
      assert.equal(openedPopups[0].closed, true);
    } finally {
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }

    // Exercise ScreenTargetController native kiosk launch + close against real HTTP server
    const kioskKills = [];
    const kioskServerApp = createChgkServer({
      rootDir: ROOT_DIR,
      keepAliveMs: 0,
      enableFileLogging: false,
      displayDetector: async () => [
        { id: "DISP1", isPrimary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
        { id: "DISP2", isPrimary: false, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
      ],
      kioskLauncher: async () => ({
        pid: 4242,
        on() {},
        kill() {
          kioskKills.push(4242);
        },
      }),
    });
    let kioskPort;
    await new Promise((resolve) => {
      kioskServerApp.server.listen(0, "127.0.0.1", () => {
        kioskPort = kioskServerApp.server.address().port;
        resolve();
      });
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = (url, opts) => origFetch(`http://127.0.0.1:${kioskPort}${url}`, opts);
    try {
      const nativeCtrl = new ScreenTargetController();
      const det = await nativeCtrl.detectDisplays();
      assert.equal(det.nativeKioskSupported, true);
      assert.equal(det.selectedDisplay.id, "DISP2");

      const launched = await nativeCtrl.openProjector();
      assert.equal(launched.mode, "native-kiosk");
      assert.equal(nativeCtrl.isOpen(), true);

      await nativeCtrl.closeProjector();
      assert.equal(nativeCtrl.isOpen(), false);
      assert.deepEqual(kioskKills, [4242]);

      // Disconnected external display in ScreenTargetController returns DISPLAY_NOT_FOUND without launching
      let fetchCalls = 0;
      const disconnectedDisplaysApp = createChgkServer({
        rootDir: ROOT_DIR,
        keepAliveMs: 0,
        enableFileLogging: false,
        displayDetector: async () =>
          fetchCalls++ === 0
            ? [
                { id: "eDP-1", isPrimary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
                { id: "HDMI-1", isPrimary: false, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
              ]
            : [{ id: "eDP-1", isPrimary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
        kioskLauncher: async () => {
          throw new Error("Must not launch on disconnected display");
        },
      });
      let discPort;
      await new Promise((resolve) => {
        disconnectedDisplaysApp.server.listen(0, "127.0.0.1", () => {
          discPort = disconnectedDisplaysApp.server.address().port;
          resolve();
        });
      });
      try {
        globalThis.fetch = (url, opts) => origFetch(`http://127.0.0.1:${discPort}${url}`, opts);
        const discCtrl = new ScreenTargetController();
        await discCtrl.detectDisplays();
        assert.equal(discCtrl.getSelectedDisplay()?.id, "HDMI-1");
        const discRes = await discCtrl.openProjector();
        assert.equal(discRes.ok, false);
        assert.equal(discRes.error, "DISPLAY_NOT_FOUND");
        assert.equal(discCtrl.isOpen(), false);
      } finally {
        await disconnectedDisplaysApp.close();
      }
    } finally {
      globalThis.fetch = origFetch;
      await kioskServerApp.close();
    }
  });
});

describe("Stage 03 — ChgkAudioEngine RAM Preloading, Offset Buffer Playback & Countdown Synth Catch-Up", () => {
  it("preloads AudioBuffers with partial-failure tolerance, plays at offsetSec from RAM, reports progress, and handles onended/fade", async () => {
    const prevAudioContext = globalThis.AudioContext;
    const prevAudio = globalThis.Audio;
    const fakeCtx = createFakeBufferAudioContext();
    globalThis.AudioContext = function FakeAudioContext() {
      return fakeCtx;
    };
    globalThis.Audio = function ForbiddenHtmlAudio() {
      throw new Error("HTMLAudioElement must not be created when RAM AudioBuffer is cached");
    };

    try {
      const naturalEnds = [];
      const progressSnapshots = [];
      const engine = new ChgkAudioEngine({
        initialVolume: 0.9,
        onNaturalEnd: (id) => naturalEnds.push(id),
        onPreloadProgress: (stats) => progressSnapshots.push(stats),
      });

      engine.updateMediaMap({
        cues: {
          gong: { audioUrl: "/media/audio/gong.mp3" },
          volchok: { audioUrl: "/media/audio/volchok.mp3" },
          black_box: { audioUrl: "/media/audio/corrupt.mp3" },
        },
        idleVideoUrl: null,
      });

      const fetchedUrls = [];
      const stats = await engine.preloadAllAudio({
        fetchFn: async (url) => {
          fetchedUrls.push(url);
          if (url.includes("volchok")) {
            return { ok: false, status: 404 };
          }
          if (url.includes("corrupt")) {
            return {
              ok: true,
              async arrayBuffer() {
                return new TextEncoder().encode("CORRUPT").buffer;
              },
            };
          }
          return {
            ok: true,
            async arrayBuffer() {
              return new TextEncoder().encode("VALID-GONG-MP3").buffer;
            },
          };
        },
      });

      assert.equal(fetchedUrls.length, 3);
      assert.deepEqual(stats, { preloadedCount: 1, totalAudioFiles: 3, loading: false });
      assert.ok(progressSnapshots.some((s) => s.loading === true));
      assert.equal(progressSnapshots[progressSnapshots.length - 1].loading, false);

      // Start cached cue at mid-track offsetSec = 24.5 (must use BufferSource, not HTMLAudioElement)
      await engine.startCue("gong", { offsetSec: 24.5 });
      assert.equal(fakeCtx.scheduled.bufferSources.length, 1);
      const src1 = fakeCtx.scheduled.bufferSources[0];
      assert.equal(src1.startedArgs.when, 10);
      assert.equal(src1.startedArgs.offset, 24.5);

      fakeCtx.currentTime = 13.0; // +3.0s elapsed -> 27.5s total
      const progress = engine.getPlaybackProgress("gong");
      assert.equal(progress.source, "buffer");
      assert.equal(progress.durationSec, 40);
      assert.equal(progress.elapsedSec, 27.5);
      assert.equal(progress.remainingSec, 12.5);
      assert.ok(Math.abs(progress.progress - 27.5 / 40) < 1e-6);

      // Natural end triggers onNaturalEnd
      src1.onended();
      assert.deepEqual(naturalEnds, ["gong"]);
      assert.equal(engine.getPlaybackProgress("gong"), null);

      // Start again then fadeOutVoice -> onended must be cleared and NOT trigger onNaturalEnd
      await engine.startCue("gong", { offsetSec: 5 });
      const src2 = fakeCtx.scheduled.bufferSources[1];
      engine.fadeOutVoice("gong", 50);
      assert.equal(src2.onended, null);
      await new Promise((r) => setTimeout(r, 130));
      assert.deepEqual(naturalEnds, ["gong"]);

      // Updating media URL evicts stale decoded buffer
      engine.updateMediaMap({
        cues: {
          gong: { audioUrl: "/media/audio/gong_v2.mp3" },
        },
      });
      assert.equal(engine.getPreloadStats().preloadedCount, 0);

      engine.dispose();
    } finally {
      globalThis.AudioContext = prevAudioContext;
      globalThis.Audio = prevAudio;
    }
  });

  it("schedules countdown synth catch-up beeps accurately at offsetSec=45 (minute_60) and offsetSec=12 (blitz_20)", () => {
    const ctx60 = createFakeBufferAudioContext();
    const dest60 = ctx60.createGain();
    const minuteCue = CUE_BY_ID.get("minute_60");
    const res60 = SYNTH_PRESETS.minute_60(ctx60, dest60, minuteCue, 10, 45);

    assert.ok(Math.abs(res60.stopAtSec - 15.85) < 1e-6);

    const oscs60 = ctx60.scheduled.oscillators;
    // Start beep (880Hz) must NOT be scheduled when offsetSec=45
    assert.equal(oscs60.some((o) => o.frequency.value === 880), false);
    // Warning 1046.5Hz must fire at +5.0s and +5.22s (startTime 10 -> 15.0 and 15.22)
    assert.ok(
      oscs60.some((o) => o.frequency.value === 1046.5 && Math.abs(o.startedAt - 15.0) < 1e-4),
    );
    assert.ok(
      oscs60.some((o) => o.frequency.value === 1046.5 && Math.abs(o.startedAt - 15.22) < 1e-4),
    );
    // Final 1318.5Hz must fire at +15.0s (startTime 10 -> 25.0)
    assert.ok(
      oscs60.some((o) => o.frequency.value === 1318.5 && Math.abs(o.startedAt - 25.0) < 1e-4),
    );

    const ctx20 = createFakeBufferAudioContext();
    const dest20 = ctx20.createGain();
    const blitzCue = CUE_BY_ID.get("blitz_20");
    const res20 = SYNTH_PRESETS.blitz_20(ctx20, dest20, blitzCue, 20, 12);
    assert.ok(Math.abs(res20.stopAtSec - 8.85) < 1e-6);
    const oscs20 = ctx20.scheduled.oscillators;
    assert.equal(oscs20.some((o) => o.frequency.value === 880), false);
    assert.ok(
      oscs20.some((o) => o.frequency.value === 1046.5 && Math.abs(o.startedAt - 23.0) < 1e-4),
    );
    assert.ok(
      oscs20.some((o) => o.frequency.value === 1046.5 && Math.abs(o.startedAt - 23.22) < 1e-4),
    );
    assert.ok(
      oscs20.some((o) => o.frequency.value === 1318.5 && Math.abs(o.startedAt - 28.0) < 1e-4),
    );
  });

  it("keeps hardware audio sink warm via 20 Hz pilot, starts RAM buffers synchronously, and keeps credits_macabre silent", async () => {
    const prevAudioContext = globalThis.AudioContext;
    const prevAudio = globalThis.Audio;
    const fakeCtx = createFakeBufferAudioContext();
    globalThis.AudioContext = function FakeAudioContext() {
      return fakeCtx;
    };
    globalThis.Audio = function ForbiddenHtmlAudio() {
      throw new Error("HTMLAudioElement must not be created");
    };

    try {
      const engine = new ChgkAudioEngine({ initialVolume: 0.9 });
      await engine.unlock();

      // 1. Keep-alive pilot check
      assert.equal(engine.isKeepAliveActive(), true);
      const pilotOsc = fakeCtx.scheduled.oscillators.find((o) => o.frequency.value === 20);
      assert.ok(pilotOsc, "20 Hz keep-alive oscillator must be created");
      assert.equal(pilotOsc.type, "sine");
      assert.ok(
        fakeCtx.scheduled.gains.some((g) => Math.abs(g.gain.value - 0.000015) < 1e-9),
        "Keep-alive gain must be 0.000015 (-96.5 dBFS)",
      );

      // 2. Synchronous RAM hot-path check
      engine.updateMediaMap({
        cues: {
          gong: { audioUrl: "/media/audio/gong.mp3" },
        },
      });
      await engine.preloadAllAudio({
        fetchFn: async () => ({
          ok: true,
          async arrayBuffer() {
            return new TextEncoder().encode("VALID-GONG-MP3").buffer;
          },
        }),
      });

      const p = engine.startCue("gong");
      assert.equal(fakeCtx.scheduled.bufferSources.length, 1);
      assert.equal(fakeCtx.scheduled.bufferSources[0].startedArgs.when, fakeCtx.currentTime);
      await p;

      // 3. Visual-only silence + crossfade check
      const oscCountBeforeCredits = fakeCtx.scheduled.oscillators.length;
      const bufCountBeforeCredits = fakeCtx.scheduled.bufferSources.length;

      await engine.startCue("credits_macabre");
      assert.equal(engine.getPlaybackProgress("credits_macabre"), null);
      assert.equal(fakeCtx.scheduled.bufferSources.length, bufCountBeforeCredits);
      assert.equal(fakeCtx.scheduled.oscillators.length, oscCountBeforeCredits);

      engine.executeCommand({
        type: "CROSSFADE",
        cueId: "credits_macabre",
        fadeOutCueId: "gong",
        fadeDurationMs: 100,
      });
      assert.equal(engine.getPlaybackProgress("credits_macabre"), null);
      assert.equal(fakeCtx.scheduled.bufferSources.length, bufCountBeforeCredits);
      assert.equal(fakeCtx.scheduled.oscillators.length, oscCountBeforeCredits);

      await new Promise((r) => setTimeout(r, 140));
      assert.equal(engine.getPlaybackProgress("gong"), null);

      engine.dispose();
      assert.equal(engine.isKeepAliveActive(), false);
      assert.notEqual(pilotOsc.stoppedAt, null);
    } finally {
      globalThis.AudioContext = prevAudioContext;
      globalThis.Audio = prevAudio;
    }
  });
});

describe("Stage 03 — Static Assets, Transparent OBS CSS & DOM/UI Contracts", () => {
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

  it("serves /obs-audio.html, /obs-audio, /obs-audio/, and /js/obs-audio-app.js with HTTP 200", async () => {
    const routes = [
      ["/obs-audio.html", "text/html; charset=utf-8"],
      ["/obs-audio", "text/html; charset=utf-8"],
      ["/obs-audio/", "text/html; charset=utf-8"],
      ["/js/obs-audio-app.js", "text/javascript; charset=utf-8"],
    ];

    for (const [reqPath, expectedMime] of routes) {
      const res = await httpRequest({ port, reqPath });
      assert.equal(res.statusCode, 200, `Expected 200 for ${reqPath}`);
      assert.equal(res.headers["content-type"], expectedMime);
      assert.ok(res.text.trim().length > 0);
    }
  });

  it("enforces transparent OBS background, required DOM IDs, and zero audio delay sliders", async () => {
    const [obsHtmlRes, indexHtmlRes, obsJsRes, operatorJsRes] = await Promise.all([
      httpRequest({ port, reqPath: "/obs-audio.html" }),
      httpRequest({ port, reqPath: "/index.html" }),
      httpRequest({ port, reqPath: "/js/obs-audio-app.js" }),
      httpRequest({ port, reqPath: "/js/operator-app.js" }),
    ]);

    assert.match(obsHtmlRes.text, /background:\s*transparent\s*!important/);
    assert.match(obsHtmlRes.text, /id=["']obs-debug-hud["']/);
    assert.match(obsHtmlRes.text, /id=["']obs-unlock-banner["']/);
    assert.match(
      obsHtmlRes.text,
      /<script[^>]+type=["']module["'][^>]+src=["']\/js\/obs-audio-app\.js["']/,
    );

    // Zero audio delay sliders/inputs in either obs-audio.html or index.html
    assert.doesNotMatch(obsHtmlRes.text, /<input\b|delay|sync-?offset/i);
    assert.doesNotMatch(indexHtmlRes.text, /delay|sync-?offset/i);

    for (const id of [
      "obs-status-badge",
      "btn-copy-obs-url",
      "select-projector-display",
      "btn-detect-displays",
      "btn-open-projector",
      "btn-close-projector",
    ]) {
      assert.match(
        indexHtmlRes.text,
        new RegExp(`id=["']${id}["']`),
        `index.html missing id="${id}"`,
      );
    }

    assert.ok(obsJsRes.text.includes('"/api/media"'));
    assert.ok(obsJsRes.text.includes('"/api/obs-status"'));
    assert.ok(obsJsRes.text.includes('EventSource("/api/events")'));
    assert.ok(obsJsRes.text.includes("/ws?role=obs"));

    assert.ok(operatorJsRes.text.includes('"/api/displays"'));
    assert.ok(operatorJsRes.text.includes('"/api/projector/launch"'));
    assert.ok(operatorJsRes.text.includes('"/api/projector/close"'));
    assert.ok(operatorJsRes.text.includes('"/api/network"'));
    assert.ok(operatorJsRes.text.includes("/ws?role=operator"));
  });
});

describe("Linux xrandr display detection and start-linux.sh launcher", () => {
  const launcherPath = path.join(ROOT_DIR, "start-linux.sh");

  it("parseLinuxXrandrDisplays() parses multi-monitor xrandr output and skips disconnected/no-geometry outputs", () => {
    const sampleStdout = [
      "Screen 0: minimum 320 x 200, current 3840 x 1080, maximum 16384 x 16384",
      "eDP-1 connected primary 1920x1080+0+0 (normal left inverted right x axis y axis) 344mm x 193mm",
      "   1920x1080     60.00*+  59.97",
      "   1280x720      60.00",
      "HDMI-1 connected 1920x1080+1920+0 (normal left inverted right x axis y axis) 527mm x 296mm",
      "   1920x1080     60.00*+  50.00",
      "DP-1 disconnected (normal left inverted right x axis y axis)",
      "DP-2 connected (normal left inverted right x axis y axis)",
    ].join("\n");

    const parsed = parseLinuxXrandrDisplays(sampleStdout);
    assert.equal(parsed.length, 2);
    assert.deepEqual(parsed[0], {
      id: "eDP-1",
      label: "eDP-1 (1920\u00d71080, Основной)",
      isPrimary: true,
      isMirrored: false,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      source: "linux-xrandr",
    });
    assert.deepEqual(parsed[1], {
      id: "HDMI-1",
      label: "HDMI-1 (1920\u00d71080, Внешний)",
      isPrimary: false,
      isMirrored: false,
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
      source: "linux-xrandr",
    });

    assert.deepEqual(parseLinuxXrandrDisplays(""), []);
    assert.deepEqual(parseLinuxXrandrDisplays(null), []);
    assert.deepEqual(parseLinuxXrandrDisplays(undefined), []);
  });

  it("start-linux.sh has executable permissions, valid bash syntax, and prints --help usage", async () => {
    const stat = fs.statSync(launcherPath);
    assert.ok((stat.mode & 0o111) !== 0, "start-linux.sh must be executable");

    await new Promise((resolve, reject) => {
      execFile("bash", ["-n", launcherPath], (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`bash -n failed: ${stderr || err.message}`));
          return;
        }
        resolve();
      });
    });

    const helpOut = await new Promise((resolve, reject) => {
      execFile(launcherPath, ["--help"], (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`--help failed: ${stderr || err.message}`));
          return;
        }
        resolve(stdout);
      });
    });
    assert.ok(helpOut.includes("--port"));
    assert.ok(helpOut.includes("--host"));
    assert.ok(helpOut.includes("--no-browser"));
  });

  it("start-linux.sh --no-browser boots server on free port and shuts down cleanly on SIGTERM", async () => {
    const freePort = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.on("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        const allocated = addr.port;
        srv.close((err) => (err ? reject(err) : resolve(allocated)));
      });
    });

    const child = spawn(
      launcherPath,
      ["--no-browser", "--port", String(freePort), "--host", "127.0.0.1"],
      {
        cwd: ROOT_DIR,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    const exitPromise = new Promise((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });

    let stderrLog = "";
    child.stderr.on("data", (chunk) => {
      stderrLog += chunk.toString("utf8");
    });

    try {
      const deadline = Date.now() + 5000;
      let netRes = null;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          throw new Error(`start-linux.sh exited early (${child.exitCode}): ${stderrLog}`);
        }
        try {
          const res = await httpRequest({ port: freePort, reqPath: "/api/network" });
          if (res.statusCode === 200) {
            netRes = res;
            break;
          }
        } catch {
          // Server still starting
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      assert.ok(netRes, `Timed out waiting for /api/network on port ${freePort}. stderr: ${stderrLog}`);
      const netJson = JSON.parse(netRes.text);
      assert.equal(netJson.port, freePort);

      child.kill("SIGTERM");
      const exitInfo = await Promise.race([
        exitPromise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for SIGTERM exit")), 5000),
        ),
      ]);
      assert.ok(
        exitInfo.code === 0 || exitInfo.signal === "SIGTERM",
        `Expected clean exit on SIGTERM, got code=${exitInfo.code}, signal=${exitInfo.signal}`,
      );
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await exitPromise;
      }
    }
  });
});

describe("Stage 09 — Structured Diagnostic Logging (/api/logs & logs/chgk.log)", () => {
  it("records server and client events to memory and chgk.log, and serves JSON and attachment download", async () => {
    const tmpLogDir = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-logs-test-"));
    const logApp = createChgkServer({
      rootDir: ROOT_DIR,
      logDir: tmpLogDir,
      enableFileLogging: true,
      keepAliveMs: 0,
    });

    let port;
    await new Promise((resolve) => {
      logApp.server.listen(0, "127.0.0.1", () => {
        port = logApp.server.address().port;
        resolve();
      });
    });

    try {
      const postSingle = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/logs",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          level: "info",
          source: "operator",
          event: "operator.test_event",
          data: { detail: "ok", count: 2 },
        }),
      });
      assert.equal(postSingle.statusCode, 200);
      assert.deepEqual(JSON.parse(postSingle.text), { ok: true, recorded: 1 });

      const postBatch = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/logs",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          entries: [
            { level: "warn", source: "projector", event: "projector.test_warn", data: { x: 1 } },
            { level: "error", source: "projector", event: "projector.test_err", data: { msg: "boom" } },
          ],
        }),
      });
      assert.equal(postBatch.statusCode, 200);
      assert.deepEqual(JSON.parse(postBatch.text), { ok: true, recorded: 2 });

      const jsonRes = await httpRequest({ port, reqPath: "/api/logs?format=json" });
      assert.equal(jsonRes.statusCode, 200);
      assert.match(jsonRes.headers["content-type"], /application\/json/);
      const jsonData = JSON.parse(jsonRes.text);
      assert.equal(jsonData.ok, true);
      assert.equal(jsonData.logFile, path.join(tmpLogDir, "chgk.log"));
      assert.ok(jsonData.entries.some((e) => e.event === "server.init"));
      assert.ok(jsonData.entries.some((e) => e.event === "operator.test_event"));
      assert.ok(jsonData.entries.some((e) => e.event === "projector.test_warn"));
      assert.ok(jsonData.entries.some((e) => e.event === "projector.test_err"));

      const dlRes = await httpRequest({ port, reqPath: "/api/logs?download=1" });
      assert.equal(dlRes.statusCode, 200);
      assert.equal(dlRes.headers["content-type"], "text/plain; charset=utf-8");
      assert.equal(
        dlRes.headers["content-disposition"],
        'attachment; filename="chgk-diagnostics.log"',
      );
      assert.ok(dlRes.text.includes("server.init"));
      assert.ok(dlRes.text.includes("operator.test_event"));

      const badMethodRes = await httpRequest({ port, method: "DELETE", reqPath: "/api/logs" });
      assert.equal(badMethodRes.statusCode, 405);
      assert.equal(badMethodRes.headers.allow, "GET, POST");

      const diskText = await fsp.readFile(path.join(tmpLogDir, "chgk.log"), "utf8");
      assert.ok(diskText.includes("server.init"));
      assert.ok(diskText.includes("operator.test_event"));
      assert.ok(diskText.includes("projector.test_err"));

      // Verify syncState.audioEnded transitions via POST /api/sync
      const holdSync = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/sync",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeCueId: "tea_pause",
          ceilingVideoId: "tea_pause",
          audioEnded: true,
          transition: { type: "AUDIO_ENDED_HOLD_VIDEO", cueId: "tea_pause" },
          transitionSeq: 2,
        }),
      });
      assert.equal(holdSync.statusCode, 200);
      assert.equal(JSON.parse(holdSync.text).state.audioEnded, true);

      const startSync = await httpRequest({
        port,
        method: "POST",
        reqPath: "/api/sync",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          activeCueId: "gong",
          ceilingVideoId: "gong",
          audioEnded: false,
          transition: { type: "START", cueId: "gong" },
          transitionSeq: 3,
        }),
      });
      assert.equal(startSync.statusCode, 200);
      assert.equal(JSON.parse(startSync.text).state.audioEnded, false);
    } finally {
      await logApp.close();
      await fsp.rm(tmpLogDir, { recursive: true, force: true });
    }
  });

  it("clamps echoCutMs on POST /api/sync (-50->0, 9999->6000, 1450->1450) and broadcasts via SSE and WS", async () => {
    const syncApp = createChgkServer({ rootDir: ROOT_DIR, keepAliveMs: 0, enableFileLogging: false });
    let syncPort;
    await new Promise((resolve) => {
      syncApp.server.listen(0, "127.0.0.1", () => {
        syncPort = syncApp.server.address().port;
        resolve();
      });
    });

    const sse = await openSseClient(syncPort, "/api/events");
    const ws = await connectRawWebSocket(syncPort, "/ws?role=obs&clientId=obs-echo-cut-test");

    try {
      const initialSse = await sse.nextEvent();
      assert.equal(initialSse.event, "sync");
      assert.equal(initialSse.data.echoCutMs, 1200);
      const welcome = await ws.nextJson("WELCOME");
      assert.equal(welcome.state.echoCutMs, 1200);
      const sseObsConnect = await sse.nextEvent();
      assert.equal(sseObsConnect.event, "obs");

      for (const [inputMs, expectedMs] of [
        [-50, 0],
        [9999, 6000],
        [1450, 1450],
      ]) {
        const res = await httpRequest({
          port: syncPort,
          method: "POST",
          reqPath: "/api/sync",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ echoCutMs: inputMs }),
        });
        assert.equal(res.statusCode, 200);
        const body = JSON.parse(res.text);
        assert.equal(body.state.echoCutMs, expectedMs);

        const sseEv = await sse.nextEvent();
        assert.equal(sseEv.event, "sync");
        assert.equal(sseEv.data.echoCutMs, expectedMs);

        const wsMsg = await ws.nextJson("SYNC_STATE");
        assert.equal(wsMsg.state.echoCutMs, expectedMs);
      }
    } finally {
      sse.close();
      await ws.close();
      await syncApp.close();
    }
  });

  it("keeps start-windows.bat pure 7-bit ASCII with strict CRLF line endings for Windows cmd.exe safety", async () => {
    const raw = await fsp.readFile(path.join(ROOT_DIR, "start-windows.bat"));
    assert.ok(raw.length > 0, "start-windows.bat must not be empty");
    let crlfCount = 0;
    let bareLfCount = 0;
    for (let i = 0; i < raw.length; i += 1) {
      assert.ok(
        raw[i] < 128,
        `start-windows.bat must contain only 7-bit ASCII to prevent cmd.exe UTF-8 seek corruption (byte 0x${raw[i].toString(16)} at offset ${i})`,
      );
      if (raw[i] === 0x0a) {
        if (i > 0 && raw[i - 1] === 0x0d) {
          crlfCount += 1;
        } else {
          bareLfCount += 1;
        }
      }
    }
    assert.ok(crlfCount >= 10, `Expected CRLF line endings in start-windows.bat, got ${crlfCount}`);
    assert.equal(bareLfCount, 0, "start-windows.bat must not contain bare LF line endings");
  });
});
