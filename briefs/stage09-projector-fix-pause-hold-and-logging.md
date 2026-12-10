# Stage 09: Multi-Monitor Projector Lockout Fix, Continuous Ceiling Video Hold for Tea/Music Pauses, and Diagnostic Logging

## Context & Problem Statement

Real-world testing on the operator's laptop surfaced three concrete requirements:

1. **Critical Bug — Multi-Monitor Projector Fullscreen Lockout on Primary Laptop Screen:**
   When switching monitors/HDMI modes and clicking **«ОТКРЫТЬ ОКНО ПРОЕКТОРА»** with the **HDMI** output selected:
   - The projector window opened fullscreen on the **primary laptop screen** instead of HDMI.
   - No keyboard shortcut (`Esc`, `F11`, `Ctrl+W`, etc.) could close or exit the fullscreen overlay.

   **Root causes identified in current code:**
   - `buildKioskArgs()` in `server.mjs` passed `--kiosk`, which locks out `Escape`, `F11`, `Ctrl+W`, and window decorations in Chrome/Chromium, AND causes several window managers to fullscreen on the focused/primary monitor regardless of `--window-position`.
   - Under Linux Wayland sessions (`WAYLAND_DISPLAY` + `DISPLAY` via XWayland), `xrandr` returns X11 coordinates, but Chrome running natively on Wayland ignores `--window-position=X,Y` completely (Wayland `xdg-shell` forbids client global positioning) unless `--ozone-platform=x11` is passed to the dedicated projector Chrome instance.
   - `handleProjectorLaunch()` used a fixed shared `/tmp/chgk-projector-kiosk-profile` directory while `stopKioskProcess()` fired `SIGTERM` without awaiting process termination — causing `SingletonLock` handoff to an old process and reusing stale `Default/Preferences` `window_placement` `(0, 0)` saved when HDMI was unplugged/switched.
   - `handleProjectorLaunch()` prioritized stale `body.bounds` from the frontend over freshly detected `matchedDisplay.bounds`, and fell back to `displays[0]` (the primary laptop screen!) in fullscreen mode when an external display disconnected or was in OS Mirror mode (`+0+0`, same origin as primary).
   - `public/projector.html` and `public/js/projector-app.js` had **no `Escape` key close handler** and **no `✕ Закрыть (Esc)` button** in `#projector-hud`.

2. **Continuous Looped Ceiling Video for Tea Pause (`tea_pause`) & Music Pause (`music_pause`):**
   - When the operator triggers **«Чайная пауза»** (`tea_pause`) or **«Музыкальная пауза»** (`music_pause`), the **audio track must play once** (never loop audio), **while the corresponding ceiling video (`tea_pause` / `music_pause`) must continue looping continuously on the ceiling** after the audio ends, keeping the pause visual on the ceiling until the operator clicks the pause button a second time, switches to another cue, or presses Stop All (`PANIC_FADE_ALL`).

3. **Structured Diagnostic Logging (`logs/chgk.log` + `/api/logs` + Console Download Button):**
   - Because development and live laptop testing happen on separate machines, the application must record structured diagnostic logs (server + operator console + projector window + OBS receiver) to `logs/chgk.log` and expose `GET /api/logs` / `POST /api/logs` plus a one-click **«📥 Скачать лог»** button on the operator console so the user can easily send log files back.

---

## Detailed Engineering Specification

### 1. Cue Catalog & State Machine: `holdVideoOnEnd` for `tea_pause` and `music_pause`

#### `public/js/catalog.js`
- Add `holdVideoOnEnd = false` parameter to `defineCue({ ..., holdVideoOnEnd = false, visualPreset })` and include `holdVideoOnEnd: Boolean(holdVideoOnEnd)` in every frozen cue object.
- Set `holdVideoOnEnd: true` on:
  - `tea_pause` («Чайная пауза»)
  - `music_pause` («Музыкальная пауза»)
- All other 21 cues MUST have `holdVideoOnEnd: false`.

#### `public/js/transition-controller.js`
- Add private field `#audioEnded = false;` and public method `isAudioEnded() { return this.#audioEnded; }`.
- **Backwards-compatibility requirement:** Keep `getSnapshot()` returning the exact 6 existing properties (`activeCueId`, `fadingOutCueIds`, `ceilingVideoId`, `fadeDurationMs`, `startedAtMs`, `transitionSeq`) so all existing `assert.deepEqual(ctrl.getSnapshot(), ...)` tests pass unchanged.
- In `triggerCue(cueId)`:
  - **Case A (`#activeCueId === null`):** set `this.#audioEnded = false;` and start normally (`type: "START"`).
  - **Case B (`#activeCueId === cueId`, second click on active cue):**
    - Capture `const prevAudioEnded = this.#audioEnded; this.#audioEnded = false;`.
    - Only add `cueId` to `this.#fadingOutCueIds` when `!prevAudioEnded` (if audio already ended naturally during video-hold, there is no audio voice left to fade out — avoid leaving `cueId` stuck in `fadingOutCueIds`!).
    - Set `this.#activeCueId = null; this.#startedAtMs = null;`.
    - Emit `{ type: "FADE_OUT_TO_IDLE", cueId: null, fadeOutCueId: prevAudioEnded ? null : cueId, ceilingVideoId: IDLE_CEILING_VIDEO.id, fadeDurationMs: this.#fadeDurationMs, transitionSeq: this.#transitionSeq }`.
  - **Case C (`#activeCueId !== cueId`, crossfade to different cue):**
    - Capture `const prevCueId = this.#activeCueId; const prevAudioEnded = this.#audioEnded; this.#audioEnded = false;`.
    - `this.#fadingOutCueIds.delete(cueId);`
    - Only add `prevCueId` to `this.#fadingOutCueIds` when `!prevAudioEnded`.
    - Set `this.#activeCueId = cueId; this.#startedAtMs = this.#nowFn();`.
    - Emit `{ type: "CROSSFADE", cueId, fadeOutCueId: prevAudioEnded ? null : prevCueId, ceilingVideoId: cueId, fadeDurationMs: this.#fadeDurationMs, transitionSeq: this.#transitionSeq }`.
- In `notifyTrackEnded(cueId)`:
  - When `this.#activeCueId === cueId`:
    - Look up `const cue = CUE_BY_ID.get(cueId);`.
    - If `cue?.holdVideoOnEnd === true`:
      - `this.#fadingOutCueIds.delete(cueId);`
      - If `!this.#audioEnded`:
        - `this.#transitionSeq += 1;`
        - `this.#audioEnded = true;`
      - Keep `this.#activeCueId = cueId` (so `ceilingVideoId` remains `cueId`!).
      - Build command:
        ```js
        const command = {
          type: "AUDIO_ENDED_HOLD_VIDEO",
          cueId,
          endedCueId: cueId,
          ceilingVideoId: cueId,
          fadeDurationMs: this.#fadeDurationMs,
          transitionSeq: this.#transitionSeq,
        };
        ```
      - Emit (when transitioning `#audioEnded` from `false -> true`) and return `command`.
    - Otherwise (`!cue?.holdVideoOnEnd`): set `this.#audioEnded = false;` and run existing `NATURAL_END_TO_IDLE` logic unchanged.
- In `stopAll()`:
  - When `this.#activeCueId !== null`:
    - Capture `const prev = this.#activeCueId; const prevAudioEnded = this.#audioEnded; this.#audioEnded = false;`.
    - Only add `prev` to `this.#fadingOutCueIds` when `!prevAudioEnded`.
    - Reset `this.#activeCueId = null; this.#startedAtMs = null; this.#transitionSeq += 1;`.
    - Emit `{ type: "PANIC_FADE_ALL", cueId: null, fadeOutCueId: prevAudioEnded ? null : prev, fadingOutCueIds: [...this.#fadingOutCueIds], ceilingVideoId: IDLE_CEILING_VIDEO.id, fadeDurationMs: this.#fadeDurationMs, transitionSeq: this.#transitionSeq }`.

#### `public/js/operator-app.js`, `public/css/styles.css`, `server.mjs`, & `public/js/obs-audio-app.js`
- Include `audioEnded: controller.isAudioEnded()` in `buildSyncPayload(...)` in `operator-app.js`, persist `audioEnded: false` (updated on `applySyncUpdate`) in `server.mjs` `syncState` (reset to `false` when `activeCueId === null` or on `START`/`CROSSFADE`; set `true` when `parsed.audioEnded === true` or `transition.type === "AUDIO_ENDED_HOLD_VIDEO"`).
- In `operator-app.js` `updateCardStates(snapshot)`:
  - When `snapshot.activeCueId === cueId`:
    - Keep `card.el.dataset.state = "active"`.
    - Set `card.el.dataset.videoHold = controller.isAudioEnded() ? "true" : "false"`.
    - If `controller.isAudioEnded()`:
      - `card.hintEl.textContent = "Видео паузы (цикл) · Клик → вернуть фон";`
      - `card.progressFill.style.width = "100%";`
      - `nowPlayingSubtitle.textContent = `${activeCue.subtitle} · Аудио завершено, видео паузы идёт по кругу`;`
      - `nowPlayingProgressFill.style.width = "100%";`
  - Clear `delete card.el.dataset.videoHold` (or `"false"`) when inactive.
- In `obs-audio-app.js`:
  - During initial/catch-up sync (`isInitial || isFirst || isNewSession || isSeqJump`): if `Boolean(state.audioEnded)` is `true`, do NOT start audio (`audioEngine.fadeOutAll(fadeDurationMs)`).
  - During live sequential transitions: handle `case "AUDIO_ENDED_HOLD_VIDEO": audioEngine.fadeOutAll(120); break;`.

---

### 2. Multi-Monitor Projector Lockout Fix

#### `server.mjs`
1. **`buildKioskArgs({ url, bounds, profileDir, fullscreen = true, platform = "win32", env = {} })`:**
   - **Remove `"--kiosk"` completely!** Never pass `--kiosk`.
   - Always pass:
     - `--user-data-dir=${profileDir}`
     - `--app=${url}`
     - `--window-position=${x},${y}`
     - `--window-size=${width},${height}`
   - If `fullscreen !== false`, include `"--start-fullscreen"`. (When `fullscreen === false`, omit `"--start-fullscreen"` so it opens as a movable, non-fullscreen window.)
   - If `platform === "linux"` and `typeof env?.DISPLAY === "string" && env.DISPLAY.trim().length > 0`, include `"--ozone-platform=x11"` and `"--class=chgk-projector"` so Linux Wayland+XWayland desktops position the projector window accurately at `xrandr` coordinates `(x, y)` instead of opening on the laptop's primary display.
   - Keep `"--autoplay-policy=no-user-gesture-required"`, `"--no-first-run"`, `"--no-default-browser-check"`, `"--disable-infobars"`, `"--disable-session-crashed-bubble"`.

2. **Mirror / Clone Mode Detection (`annotateMirroredDisplays`):**
   - Create helper `annotateMirroredDisplays(displays)`:
     - Find `const primary = displays.find((d) => d.isPrimary) ?? (displays.length > 1 ? displays[0] : null);`.
     - For each display `d`: `const isMirrored = Boolean(primary && d !== primary && !d.isPrimary && d.bounds.x === primary.bounds.x && d.bounds.y === primary.bounds.y);`.
     - Add `isMirrored` boolean to every display returned by `parseLinuxXrandrDisplays()` and `detectDisplaysPayload()`.
     - When `isMirrored === true`, replace `, Внешний)` in `d.label` with `, Зеркало основного!)` (or append ` [Зеркало основного]`) so the operator sees immediately if HDMI is mirroring `(0, 0)` instead of extending!

3. **Fresh Display Coordinates & Anti-Primary-Lockout in `handleProjectorLaunch`:**
   - Re-run `const displayInfo = await detectDisplaysPayload();` live on every launch.
   - Coordinate resolution order:
     1. If `requestedDisplayId` matches a live display `matchedDisplay` in `displayInfo.displays`: **ALWAYS use `matchedDisplay.bounds`** (never overwrite a live detected display with potentially stale `body.bounds` from the browser!).
     2. Else if `requestedDisplayId` was provided, `displays.length > 0`, and `!requestedDisplayId.startsWith("browser-screen-")`: **DO NOT fall back to fullscreening `displays[0]`!** Return HTTP 200 `{ ok: false, error: "DISPLAY_NOT_FOUND", message: `Выбранный экран «${requestedDisplayId}» не найден. Проверьте кабель HDMI и обновите список экранов.` }`.
     3. Else if `hasValidBodyBounds`: use `bodyBounds`.
     4. Else: select `displays.find((d) => !d.isPrimary && !d.isMirrored) ?? displays.find((d) => !d.isPrimary) ?? displays[0] ?? null`.
   - **Safe Windowed Mode When Target Overlaps Primary Screen:**
     - Determine `primaryDisplay = displays.find((d) => d.isPrimary) ?? null`.
     - `isOverlappingPrimary = Boolean(matchedDisplay?.isPrimary || matchedDisplay?.isMirrored || (!matchedDisplay && !hasValidBodyBounds && !displays.some((d) => !d.isPrimary && !d.isMirrored)) || (primaryDisplay && targetBounds.x === primaryDisplay.bounds.x && targetBounds.y === primaryDisplay.bounds.y));`
     - `shouldFullscreen = body.forceFullscreen === true ? true : !isOverlappingPrimary;`
     - Compute `launchBounds`:
       - If `shouldFullscreen`: `{ ...targetBounds }`.
       - If `!shouldFullscreen` (opening on primary screen or mirrored HDMI+primary): open a centered non-fullscreen window `{ width: Math.max(640, Math.round(targetBounds.width * 0.72)), height: Math.max(400, Math.round(targetBounds.height * 0.72)), x: targetBounds.x + Math.round((targetBounds.width - w) / 2), y: targetBounds.y + Math.round((targetBounds.height - h) / 2) }` so it NEVER covers or traps the operator's primary laptop screen!
   - **Fresh Per-Launch Ephemeral Profile + Pre-Seeded `Default/Preferences`:**
     - Create `const profileDir = await fsp.mkdtemp(path.join(os.tmpdir(), "chgk-projector-profile-"));`.
     - Create `path.join(profileDir, "Default")` and write `Preferences` JSON with:
       ```json
       {
         "browser": {
           "window_placement": {
             "left": launchBounds.x,
             "top": launchBounds.y,
             "right": launchBounds.x + launchBounds.width,
             "bottom": launchBounds.y + launchBounds.height,
             "maximized": false,
             "work_area_left": targetBounds.x,
             "work_area_top": targetBounds.y,
             "work_area_right": targetBounds.x + targetBounds.width,
             "work_area_bottom": targetBounds.y + targetBounds.height
           }
         }
       }
       ```
     - Build URL: `http://localhost:${actualPort}/projector.html?kiosk=1&fullscreen=${shouldFullscreen ? 1 : 0}&targetX=${launchBounds.x}&targetY=${launchBounds.y}&targetW=${launchBounds.width}&targetH=${launchBounds.height}`.
     - Pass `{ url, bounds: launchBounds, profileDir, fullscreen: shouldFullscreen, platform: process.platform, env: process.env }` to `buildKioskArgs(...)`.
     - When spawning real browser (`!hasCustomLauncher`), use `stdio: ["ignore", "ignore", "pipe"]` so `proc.stderr` lines (up to 4 KB) are captured into the diagnostic log!
     - Store `activeKioskProfileDir = profileDir` and clean it up (`fsp.rm(dir, { recursive: true, force: true }).catch(() => {})`) inside `stopKioskProcess()` and on process exit.
   - **Awaited Process Termination & State Broadcast in `stopKioskProcess()`:**
     - If `proc` is active:
       - Call `proc.kill("SIGTERM")` (and on Windows if real `ChildProcess` with `pid`, optionally `execFile("taskkill", ["/PID", String(proc.pid), "/T", "/F"])` on fallback).
       - If `proc` is a real Node `ChildProcess` (`"exitCode" in proc && proc.exitCode === null`), wait up to `600ms` for `"exit"` event, sending `SIGKILL` if still alive after `600ms`. (If `proc` is a lightweight test double without `exitCode`, do not block waiting for `"exit"`!)
     - Clean up `activeKioskProfileDir`.
     - Broadcast projector state update `{ type: "PROJECTOR_STATE", kioskState: getKioskState() }` over WebSocket and `event: projector` over SSE (also broadcast on launch!).

#### `public/projector.html` & `public/js/projector-app.js`
- In `public/projector.html` inside `#projector-hud`:
  - Add `<span class="hud-sep" aria-hidden="true"></span>` and `<button id="btn-close-window" type="button" title="Закрыть окно проектора (Esc)">✕ Закрыть (Esc)</button>` styled with high-visibility crimson border/tint so moving the mouse immediately reveals an obvious Close button.
- In `public/js/projector-app.js`:
  - Implement `async function closeProjectorWindow(reason = "user")`:
    - Logs close event to `/api/logs` (`keepalive: true`).
    - Posts `{ type: "PROJECTOR_CLOSED", reason }` to `BroadcastChannel("chgk-show-bus")`.
    - Sends `fetch("/api/projector/close", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", keepalive: true }).catch(() => {})`.
    - If `document.fullscreenElement`, calls `document.exitFullscreen().catch(() => {})`.
    - Calls `try { window.close(); } catch {}`.
  - Bind `#btn-close-window` click -> `void closeProjectorWindow("hud-button")`.
  - Bind `window.addEventListener("keydown", (e) => { if (e.code === "Escape") { e.preventDefault(); void closeProjectorWindow("escape-key"); } })` so pressing **`Esc`** inside the projector window **always** kills/closes the projector window immediately!
  - On startup, parse `targetX`, `targetY`, `targetW`, `targetH` from `location.search`; if finite numbers and `Math.abs((window.screenX ?? 0) - targetX) > 32 || Math.abs((window.screenY ?? 0) - targetY) > 32`, attempt `try { window.moveTo(targetX, targetY); window.resizeTo(targetW, targetH); } catch {}` and send placement telemetry (`target` vs actual `screenX/screenY/innerWidth/innerHeight`) to `POST /api/logs`.

#### `public/js/operator-app.js`
- In `ScreenTargetController.openProjector({ displayId } = {})`:
  - Remember `const desiredId = displayId !== undefined ? displayId : this.#selectedDisplayId;`.
  - If `this.#nativeKioskSupported || this.#displays.length === 0`, refresh `/api/displays` before launching while preserving `desiredId`:
    - If `desiredId` was a specific non-empty external display ID (e.g. `"HDMI-1"`) that existed previously and is **missing** after refresh, do NOT silently switch to primary and launch! Notify state change and return `{ ok: false, error: "DISPLAY_NOT_FOUND", message: `Экран «${desiredId}» отключён или не найден.` }`.
  - Handle `{ ok: false, error: "DISPLAY_NOT_FOUND", message }` from `/api/projector/launch` gracefully without falling back to a primary-screen popup!
- Listen to `msg.type === "PROJECTOR_STATE"` on `operatorWs` (and `WELCOME.kioskState` if provided) + `PROJECTOR_CLOSED` on `BroadcastChannel` to keep `ScreenTargetController` / `#btn-close-projector` visibility accurate at all times.
- When `openProjector()` returns `{ ok: false, message }` or `{ fullscreen: false, warning }`, show the message in `nowPlayingSubtitle` so the operator immediately understands what happened (e.g. if HDMI cable was unplugged or OS is in Mirror mode).

---

### 3. Structured Diagnostic Logging (`logs/chgk.log`, `/api/logs`, Console Button)

- Update `.gitignore` to include `logs/`.
- In `server.mjs`:
  - Add `logDir` option to `createChgkServer({ ..., logDir, enableFileLogging = true })` (default `logDir = path.join(resolvedRootDir, "logs")`, file `chgk.log`).
  - Maintain an in-memory ring buffer of up to `1500` structured log entries `{ ts, level, source, event, data }` and asynchronously append formatted lines (`${ts} [${level}] [${source}] ${event} ${JSON.stringify(data)}\n`) to `path.join(resolvedLogDir, "chgk.log")` (creating `resolvedLogDir` lazily via `mkdir({ recursive: true })` and ignoring filesystem write errors gracefully).
  - Log automatically on the server:
    - `server.init` (platform, arch, release, nodeVersion, env `DISPLAY`, `WAYLAND_DISPLAY`, `XDG_SESSION_TYPE`).
    - `displays.detected` (count, nativeKioskSupported, displays list with `id`, `bounds`, `isPrimary`, `isMirrored`).
    - `projector.launch` / `projector.launch_rejected` / `projector.stderr` / `projector.exit` / `projector.close`.
    - `sync.transition` (whenever `transitionSeq` changes: `type`, `activeCueId`, `ceilingVideoId`, `audioEnded`).
    - `obs.connect` / `obs.disconnect`.
  - Add HTTP routes:
    - `POST /api/logs`: accepts JSON `{ level, source, event, data }` or `{ entries: [...] }` (cap string lengths safely, max 50 entries per request), records them, returns `200 { ok: true, recorded: N }`.
    - `GET /api/logs`:
      - With `?format=json`: returns `200 { ok: true, logFile: ..., count, entries }` (`Cache-Control: no-store`).
      - Default or `?download=1`: returns `200` `text/plain; charset=utf-8` (`Cache-Control: no-store`, plus `Content-Disposition: attachment; filename="chgk-diagnostics.log"` when `download=1` is in query string) with all buffered log lines (or full `chgk.log` disk content if larger).
- In `public/index.html` (inside `.status-badges`):
  - Add `<a id="btn-download-logs" class="btn-subtle" href="/api/logs?download=1" download="chgk-diagnostics.log" title="Скачать файл диагностических логов">📥 Лог</a>` (ensure `.btn-subtle` in `public/css/styles.css` sets `text-decoration: none; display: inline-flex; align-items: center;`).
- In `public/js/operator-app.js` & `public/js/projector-app.js`:
  - Send lightweight non-blocking `POST /api/logs` events on boot (screen metrics, `userAgent`), display detection, projector open/close, window placement, and `window.addEventListener("error", ...)` / `unhandledrejection`.

---

### 4. Automated Test Suite Updates (`tests/`)

Update and expand `tests/core.test.mjs`, `tests/ui-integration.test.mjs`, and `tests/display-and-obs.test.mjs`:
1. **`holdVideoOnEnd` tests (`tests/core.test.mjs` & `tests/ui-integration.test.mjs`):**
   - Verify `tea_pause` and `music_pause` have `holdVideoOnEnd === true`, and all other 21 cues have `holdVideoOnEnd === false`.
   - Verify `TransitionController`: triggering `tea_pause` -> `notifyTrackEnded("tea_pause")` emits `AUDIO_ENDED_HOLD_VIDEO`, sets `ctrl.isAudioEnded() === true`, keeps `activeCueId === "tea_pause"` and `ceilingVideoId === "tea_pause"`; then clicking `tea_pause` again emits `FADE_OUT_TO_IDLE` with `fadeOutCueId: null`, `fadingOutCueIds: []`, `activeCueId: null`, `ceilingVideoId: "idle"`, `ctrl.isAudioEnded() === false`; also test crossfading from `tea_pause` (while in video-hold) to `gong` (`CROSSFADE` with `fadeOutCueId: null`, `fadingOutCueIds: []`) and `stopAll()` from video-hold.
2. **Projector anti-lockout & multi-monitor tests (`tests/display-and-obs.test.mjs`):**
   - Update `buildKioskArgs()` assertions: verify `--kiosk` is NEVER present, `--start-fullscreen` is present when `fullscreen: true` and omitted when `fullscreen: false`, and `--ozone-platform=x11` is added when `platform: "linux"` and `env: { DISPLAY: ":0" }`.
   - Update display normalization assertions for `isMirrored: false`, and add explicit test for mirrored `xrandr` output (`eDP-1` at `+0+0` and `HDMI-1` at `+0+0`) -> `HDMI-1` gets `isMirrored: true`, label indicates mirror, and `/api/projector/launch` for `HDMI-1` launches **non-fullscreen** (`fullscreen: false`, no `--start-fullscreen`) centered window instead of trapping primary screen!
   - Verify `/api/projector/launch` uses fresh `matchedDisplay.bounds` even if stale `body.bounds` `(0, 0)` were sent, and returns `{ ok: false, error: "DISPLAY_NOT_FOUND" }` (without launching on primary!) when a requested external `displayId` (`"HDMI-1"`) is disconnected.
   - Verify `projector.html` contains `id="btn-close-window"` and `projector-app.js` binds `Escape` + `/api/projector/close`.
3. **Diagnostic logging tests (`tests/display-and-obs.test.mjs`):**
   - Verify `POST /api/logs` records client log entries, `GET /api/logs?format=json` returns server + client entries, `GET /api/logs?download=1` returns `text/plain` with `attachment; filename="chgk-diagnostics.log"`, and `index.html` has `id="btn-download-logs"`.
   - Ensure test servers in `tests/` pass a temporary `logDir` (or `enableFileLogging: false` where appropriate) so tests leave the git working tree completely clean!
