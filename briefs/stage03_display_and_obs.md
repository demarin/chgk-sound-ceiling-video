# Wave 3 Brief — Hybrid Multi-Monitor Projector Routing & OBS Browser Source Audio Bridge (`stage03-display-routing-and-obs-bridge`)

## Goal
Extend the merged Wave 1 + Wave 2 **«Что? Где? Когда?» Broadcast Show-Control Application** with two production live-event capabilities agreed with the user:
1. **Hybrid Multi-Monitor Ceiling Projector Selector & Borderless Kiosk Launcher**:
   - Windows-native monitor discovery & isolated Chrome/Edge `--app --kiosk` borderless launcher via Node.js (`GET /api/displays`, `POST /api/projector/launch`, `POST /api/projector/close`), seamlessly paired with browser-side `window.getScreenDetails()` multi-screen discovery & popup/fullscreen fallback.
   - Clean display selector dropdown + launch/close controls directly in the Operator Console (`public/index.html`, `public/js/operator-app.js`, `public/css/styles.css`).
2. **OBS Browser Source Zero-Software Network Audio Bridge (`/obs-audio.html`)**:
   - Zero-dependency RFC 6455 WebSocket server (`ws://<host>:<port>/ws`) built into `server.mjs` using only `node:crypto` + `node:http` `upgrade` handling (alongside existing SSE `/api/events` fallback).
   - RAM `AudioBuffer` preloading (`decodeAudioData`) & mid-track `offsetSec` catch-up playback in `ChgkAudioEngine` (`public/js/audio-engine.js`) so OBS plays cached studio audio from RAM with zero Wi-Fi dropout risk and catches up to the exact elapsed second on late-join/reconnect.
   - Invisible transparent OBS Browser Source receiver (`public/obs-audio.html` + `public/js/obs-audio-app.js`) with **no custom audio delay UI** (audio sync offset is handled natively inside OBS `Advanced Audio Properties -> Sync Offset`).
   - Live OBS connection & RAM cache telemetry badge + one-click copyable `http://<LAN-IP>:<port>/obs-audio.html` URL pill in the Operator Console header, plus updated `start-windows.bat`.

---

## Detailed Engineering Requirements

### 1. `server.mjs` — WebSocket Bus (`/ws`), Windows Display Discovery & Kiosk Chrome Launcher
Keep 100% zero external NPM dependencies (`node:http`, `node:crypto`, `node:child_process`, `node:fs`, `node:os`, `node:path`). Preserve all existing `createChgkServer(...)` exports and behaviors while adding injectable hooks for deterministic cross-platform testing:

`createChgkServer({ rootDir, publicDir, mediaDir, keepAliveMs = 15000, displayDetector, kioskLauncher } = {})`

#### 1A. RFC 6455 Zero-Dependency WebSocket Endpoint (`/ws`)
- Handle `server.on("upgrade", (req, socket, head) => ...)` when pathname is `/ws` (destroy socket with `404` on unknown upgrade paths).
- Perform standard RFC 6455 handshake (`Sec-WebSocket-Key` + `"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"` SHA-1 base64 -> `101 Switching Protocols`).
- Parse masked client frames (text opcode `0x1`, close `0x8`, ping `0x9` -> auto-reply pong `0xA`, pong `0xA`; support 7-bit, 16-bit `126`, and 64-bit `127` payload lengths up to `64 KB`; close cleanly on oversized/malformed frames without crashing the server!).
- Encode unmasked server text JSON frames (`0x81`, supporting `<126` and `126..65535` byte payloads, plus `>65535` 64-bit length if needed).
- Parse query string on `/ws?role=obs|operator|projector&clientId=...`:
  - Immediately send `{ type: "WELCOME", serverNowMs: Date.now(), state: getSyncState(), obsTelemetry: getObsTelemetry(), network: getNetworkInfo() }`.
  - Whenever `POST /api/sync` (or an incoming WebSocket `{ type: "OPERATOR_SYNC", state }` message from operator) updates `syncState`:
    - Record `syncState.serverStartedAtMs` when a cue starts/crossfades (or preserve `startedAtMs`) and compute `elapsedSec` accurately on `getSyncState()` so late-joining OBS clients know exact current track position!
    - Broadcast `{ type: "SYNC_STATE", serverNowMs: Date.now(), state: getSyncState() }` to **all** connected WebSocket clients AND broadcast `event: sync` to all SSE `/api/events` clients!
  - Handle incoming `{ type: "OBS_STATUS", clientId, preloadedCount, totalAudioFiles, audioUnlocked, activeCueId, userAgent }` from `role=obs` WebSocket clients (and also accept `POST /api/obs-status` HTTP fallback for SSE-only environments!):
    - Maintain active OBS client registry (auto-removing on socket `close`/`error` or stale HTTP heartbeat >45s).
    - Broadcast `{ type: "OBS_TELEMETRY", obsTelemetry: getObsTelemetry() }` over WebSocket and `event: obs` over SSE!
- Add `GET /api/network`: returns `{ port, lanIps, obsAudioUrls: lanIps.map(ip => ...), fallbackObsUrl: "http://localhost:<port>/obs-audio.html", obsTelemetry: getObsTelemetry() }`.

#### 1B. Hybrid Multi-Monitor Discovery & Windows `--app --kiosk` Launcher
- `GET /api/displays`:
  - Uses injected `displayDetector()` if provided; otherwise on `process.platform === "win32"` executes `powershell.exe -NoProfile -NonInteractive -Command` querying `[System.Windows.Forms.Screen]::AllScreens` (with 3500ms timeout, never throwing on error) to return each screen's `DeviceName`, `Primary`, `Bounds` (`X, Y, Width, Height`), and `WorkingArea`, plus detected browser executable path (`chrome.exe` or `msedge.exe` in standard Windows install paths).
  - On non-Windows platforms (when no `displayDetector` mock is injected), returns `{ platform: process.platform, nativeKioskSupported: false, browserExecutableFound: false, displays: [], kioskState: getKioskState() }`.
  - Normalized display item format:
    `{ id: string, label: string, isPrimary: boolean, bounds: { x: number, y: number, width: number, height: number }, source: "native" }`.
- `POST /api/projector/launch`:
  - Accepts JSON `{ displayId?: string, bounds?: { x: number, y: number, width: number, height: number } }`.
  - Resolves target bounds from `displayId` (against detected displays) or explicit numeric `bounds` (which allows Windows Chrome's `window.getScreenDetails()` coordinates to also launch native borderless `--kiosk`!).
  - If a previous kiosk child process is still running, terminates it cleanly first.
  - Uses injected `kioskLauncher({ url, bounds, displayId, profileDir })` if provided; otherwise on Windows spawns detected `chrome.exe` / `msedge.exe` with:
    `--user-data-dir=<tempProfileDir>`, `--app=http://localhost:<actualPort>/projector.html?kiosk=1`, `--window-position=<x>,<y>`, `--window-size=<width>,<height>`, `--kiosk`, `--autoplay-policy=no-user-gesture-required`, `--no-first-run`, `--no-default-browser-check`, `--disable-infobars`, `--disable-session-crashed-bubble`.
  - Returns `200` `{ ok: true, mode: "native-kiosk", kioskState }` when launched, or `200` `{ ok: false, fallbackToBrowser: true, reason: "..." }` when native kiosk is unsupported on the host OS so the frontend immediately falls back to browser popup/fullscreen!
- `POST /api/projector/close`:
  - Stops any running native kiosk child process and returns `{ ok: true, kioskState }`.
- Ensure `app.close()` cleans up all WebSocket sockets, ping timers, and any spawned kiosk child process.

---

### 2. `public/js/audio-engine.js` — RAM `AudioBuffer` Preloading & Mid-Track `offsetSec` Support
Enhance `ChgkAudioEngine` cleanly without breaking any existing Wave 2 method signatures or tests:
- Add `#decodedBuffers = new Map()` (`cueId -> { url, buffer: AudioBuffer }`) and `#preloadStats = { preloadedCount: 0, totalAudioFiles: 0, loading: false }`.
- Add `async preloadAllAudio({ fetchFn = globalThis.fetch } = {})`:
  - Scans all entries in `this.#mediaMap.cues` that have a non-null `audioUrl`.
  - Evicts any cached buffer whose `url` changed.
  - Fetches each `audioUrl` (`cache: "no-store"`), reads `arrayBuffer()`, decodes via `await ctx.decodeAudioData(arrayBuf)`, stores in `#decodedBuffers`, updates `#preloadStats`, and invokes optional `onPreloadProgress?.(this.getPreloadStats())` callback!
  - Handles decode/network errors per-file gracefully without aborting remaining files.
  - Returns `this.getPreloadStats()` (`{ preloadedCount, totalAudioFiles, loading }`).
- Update `startCue(cueId, { isCrossfade = false, fadeDurationMs = 700, offsetSec = 0 } = {})` and `executeCommand(command)`:
  - Allow `command.offsetSec` (default `0`).
  - **Path 1 — Decoded RAM `AudioBuffer` exists in `#decodedBuffers.get(cueId)`**:
    - Creates `const bufSource = ctx.createBufferSource(); bufSource.buffer = cached.buffer; bufSource.connect(voice.gainNode);`
    - Clamps `safeOffset = clamp(offsetSec, 0, Math.max(0, cached.buffer.duration - 0.02))`.
    - Applies the same click-free gain ramp (`15ms` direct or `Math.min(250, fadeDurationMs)` crossfade), starts via `bufSource.start(now, safeOffset)`, sets `voice.source = "buffer"`, `voice.bufferOffsetSec = safeOffset`, `voice.bufferDurationSec = cached.buffer.duration`, and attaches `bufSource.onended` to trigger natural end when not fading/disposed!
    - Update `getPlaybackProgress(cueId)` to support `voice.source === "buffer"` (`elapsedSec = safeOffset + (ctx.currentTime - voice.startTime)` vs `bufferDurationSec`).
  - **Path 2 — Real `audioUrl` not yet decoded into RAM**: keeps existing `#startRealAudioVoice` (`HTMLAudioElement` with `audioEl.currentTime = offsetSec` if `offsetSec > 0`).
  - **Path 3 — Synthesized placeholder (`#startSynthVoice`)**: if `offsetSec > 0` (e.g. late-joining OBS during 60s `minute_60` or 20s `blitz_20` when testing without MP3s!), adjusts remaining duration `Math.max(0.05, totalSec - offsetSec)` and for countdown timer presets (`timer_60`, `timer_20`) schedules only ticks/beeps with `atSec >= offsetSec` shifted by `-offsetSec` so the `50s` warning beep and `60s` final beep still fire synchronously with the operator!

---

### 3. `public/obs-audio.html` & `public/js/obs-audio-app.js` — OBS Browser Source Audio Receiver
- **`public/obs-audio.html`**:
  - Strictly transparent background (`html, body { background: transparent !important; margin: 0; padding: 0; overflow: hidden; }`).
  - Hidden by default (`display: none`) optional debug HUD (`#obs-debug-hud`) shown ONLY when URL has `?debug=1` or `?hud=1` (or if `AudioContext` remains suspended in a regular desktop browser tab outside OBS, showing a small unobtrusive badge «Кликните для разблокировки звука (вне OBS)» that disappears permanently once `ctx.state === "running"`).
  - Loads `<script type="module" src="/js/obs-audio-app.js"></script>`.
- **`public/js/obs-audio-app.js`**:
  - Initializes `ChgkAudioEngine` (`initialVolume: 0.9`), fetches `GET /api/media`, calls `await audioEngine.preloadAllAudio()`, and sends `OBS_STATUS` telemetry (`preloadedCount`, `totalAudioFiles`, `audioUnlocked`) to `server.mjs`.
  - Connects via WebSocket (`ws(s)://${location.host}/ws?role=obs&clientId=...`) with automatic exponential-backoff reconnect (`500ms -> 1s -> 2s -> 4s`) AND simultaneous/fallback `EventSource("/api/events")`.
  - Deduplicates incoming state transitions via `(sessionId, transitionSeq)`:
    - **Initial connect / Reconnect catch-up (`isInitial` or missed seq while active cue is playing)**:
      If `state.activeCueId` is non-null, computes `offsetSec` from server-reported `elapsedSec` (or `(serverNowMs - state.transition.startedAtMs) / 1000`), sets `audioEngine.setMasterVolume(state.masterVolume)`, and starts `state.activeCueId` at `offsetSec` (provided `offsetSec < cueDuration`)!
    - **Live transitions**: executes `START`, `FADE_OUT_TO_IDLE`, `CROSSFADE`, `PANIC_FADE_ALL`, live `masterVolume` updates, and re-runs `preloadAllAudio()` whenever `state.mediaVersion` increments!
  - Zero artificial audio delay UI/sliders (sync offset belongs natively in OBS).

---

### 4. Operator Console Integration (`public/index.html`, `public/js/operator-app.js`, `public/css/styles.css`, `start-windows.bat`)
- **Projector Display Selector in `public/index.html` & `ScreenTargetController`**:
  - Add `<select id="select-projector-display" class="projector-display-select" aria-label="Экран для вывода проектора">` + button `<button id="btn-detect-displays" type="button" class="btn-subtle" title="Обновить список экранов">↻ Экраны</button>` + existing `#btn-open-projector` + compact `#btn-close-projector` (visible/enabled when native kiosk or popup window is open).
  - `ScreenTargetController` hybrid logic:
    1. Fetches `GET /api/displays` on boot (getting Windows native displays + `nativeKioskSupported`).
    2. Also inspects `window.getScreenDetails()` when permission is already granted or when `#btn-detect-displays` is clicked (merging/updating screen options cleanly and auto-selecting the first external / non-primary display!).
    3. On `#btn-open-projector`: if `nativeKioskSupported` (or server accepts `POST /api/projector/launch` with selected display `id`/`bounds`), launches borderless `--app --kiosk` projector on that exact display! If `fallbackToBrowser` is returned (e.g. non-Windows or Chrome binary not found), seamlessly opens popup `/projector.html` positioned at the selected display's `left,top,width,height` and requests fullscreen on the target `ScreenDetailed` object if available!
- **OBS Status & URL Copy Bar in `public/index.html`**:
  - In `.status-badges` / header bar, add:
    - `<span id="obs-status-badge" class="status-badge">OBS: Ожидание</span>` (turns green `is-ready` showing `● OBS: Подключён (Кэш X/Y)` when at least 1 OBS Browser Source client is connected!).
    - `<button id="btn-copy-obs-url" type="button" class="btn-subtle" title="Скопировать ссылку для OBS Browser Source">📋 Ссылка для OBS</button>` (copies `http://<LAN-IP>:<port>/obs-audio.html` from `GET /api/network` to clipboard and briefly flashes `✓ Скопировано: http://...`!).
  - Upgrade operator sync transport: connect operator console to `/ws?role=operator` (falling back seamlessly to `POST /api/sync`) so commands reach OBS in `<2ms` over persistent TCP WebSocket AND receive live `OBS_TELEMETRY` updates!
- **`start-windows.bat` & `media/README.md`**:
  - Update `start-windows.bat` and `server.mjs` startup banner to print the ready-to-paste OBS Browser Source URL (`http://<LAN-IP>:3000/obs-audio.html`) and brief 2-bullet OBS setup reminder (`Control audio via OBS` ON, `Shutdown source when not visible` OFF).

---

### 5. Automated Verification (`tests/display-and-obs.test.mjs`)
Add a comprehensive `node:test` + `node:assert/strict` test suite verifying:
1. **RFC 6455 WebSocket `/ws` end-to-end**: real TCP/HTTP `Upgrade` client handshake, `WELCOME` frame receipt, operator `OPERATOR_SYNC` / `POST /api/sync` instant push to `role=obs` WebSocket client, `OBS_STATUS` telemetry roundtrip updating `GET /api/network` & `OBS_TELEMETRY` broadcast, and clean disconnect removal.
2. **Hybrid Display & Kiosk API**: `GET /api/displays`, `POST /api/projector/launch`, and `POST /api/projector/close` using injected `displayDetector` and `kioskLauncher` mocks (verifying exact `--app`, `--kiosk`, `--window-position=1920,0`, `--autoplay-policy=no-user-gesture-required` flags, re-launch process replacement, and non-Windows `fallbackToBrowser: true` behavior).
3. **`ChgkAudioEngine` RAM Preload & Offset Playback**: mocked `AudioContext` + `fetchFn` verifying `preloadAllAudio()` decodes all real audio URLs via `decodeAudioData`, `startCue(..., { offsetSec: 24.5 })` plays from cached `AudioBufferSourceNode` at exact `24.5s` offset with zero `HTMLAudioElement` network fetch, and `getPlaybackProgress()` reports accurate offset-adjusted elapsed/remaining time.
4. **Static & DOM Contract Check**: `GET /obs-audio.html` and `GET /js/obs-audio-app.js` return `200`, transparent CSS rules present, zero delay sliders in `obs-audio.html` / `index.html`, and new projector display selector + OBS copy URL controls wired in `index.html` & `operator-app.js`.
