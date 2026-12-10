# Stage 11: Visual-Only Final Credits (`credits_macabre`) and Zero-Latency Warm Audio Pipeline (RAM Preload + Hardware Keep-Alive Pilot)

## Context & Root-Cause Findings

1. **Silent Infinite Ceiling Visual for «Финальные титры» (`credits_macabre`, hotkey `D`):**
   - Because `win_znatoki` («Победа знатоков») already plays *Ekseption — Dance Macabre* (`chgk2_end.mp3`), the user decided that **«Финальные титры» (`credits_macabre`) must run completely without music (neither MP3 nor Web Audio synth fallback)** — clicking it smoothly fades out any currently playing audio track into silence, crossfades the ceiling projector to `credits_macabre.mp4`, and loops that visual infinitely until the operator clicks `credits_macabre` a second time, triggers another cue, or presses Stop All (`Esc`).

2. **Root Causes of "Cold vs Warm" Audio Startup Delay on Operator Console:**
   When the operator leaves the console untouched during a long discussion and then clicks a cue (e.g. «Гонг»), video transitions immediately while audio lags noticeably — whereas clicking again shortly afterward ("warm mode") responds instantaneously. Three stacked causes were identified in the codebase:
   - **Cause A — Missing `audioEngine.preloadAllAudio()` on Operator Console:** `public/js/obs-audio-app.js` preloads all MP3s into uncompressed RAM `AudioBuffer`s on startup, **but `public/js/operator-app.js` never called `audioEngine.preloadAllAudio()` at all!** Consequently, `#decodedBuffers` on the operator console was always empty (`0/21`), forcing every click into `#startRealAudioVoice()` (`new Audio(audioUrl)` -> fresh HTTP `GET / Range` with `Cache-Control: no-cache` -> MP3 demux + decoder startup). After 30–60s of inactivity, Chrome closes idle HTTP sockets and evicts media buffers, paying full network + decoder spin-up latency right on click.
   - **Cause B — OS Audio Driver / PipeWire / PulseAudio / WASAPI / HDMI DAC Idle Sleep:** When Web Audio `AudioContext` outputs exact digital zero (`0.0f`) or has zero active `AudioScheduledSourceNode`s for `>5–15 seconds`, Chromium's `SilentAudioSink` optimization and OS audio daemons (Linux PipeWire/WirePlumber `session.suspend-timeout-seconds = 5`, PulseAudio `module-suspend-on-idle`, Windows Realtek/WASAPI power saving, and HDMI audio carrier) suspend the hardware PCM sink. Waking an ALSA/PipeWire/HDMI audio stream from idle adds `400–1200 ms` of cold-start latency.
   - **Cause C — Missing `{ latencyHint: "interactive" }` and Early `pointerdown` Resume:** `AudioContext` was created without `{ latencyHint: "interactive" }`, and `pointerdown` unlock in `operator-app.js` used `{ once: true }`, so if the OS ever suspended `AudioContext` during a long idle period, resume waited until `click` (`pointerup`) instead of starting `50–120 ms` earlier on `pointerdown`.

---

## Detailed Engineering Specification

### 1. Visual-Only Infinite Loop for `credits_macabre`

#### `public/js/catalog.js`
- Add `visualOnly = false` option to `defineCue({ ..., holdVideoOnEnd = false, visualOnly = false, visualPreset })` and freeze `visualOnly: Boolean(visualOnly)` on every cue object.
- Update `credits_macabre`:
  - `subtitle: "Только потолочное видео (цикл)"`
  - `holdVideoOnEnd: true`
  - `visualOnly: true`
- All other `21` cues MUST have `visualOnly: false`.

#### `media/manifest.json`
- Remove `"audio"` from `"credits_macabre"`:
  ```json
  "credits_macabre": { "video": "credits_macabre.mp4" }
  ```
- All other `21` cues retain both `"audio"` and `"video"`.

#### `public/js/transition-controller.js`
- In `triggerCue(cueId)`:
  - Look up `const cue = CUE_BY_ID.get(cueId);` (already validated via `CUE_BY_ID.has(cueId)`).
  - **Case A (`#activeCueId === null`, `START`):**
    - Set `this.#audioEnded = Boolean(cue.visualOnly);` (for `visualOnly: true` cues, audio is immediately considered ended so subsequent dismiss/crossfade/stopAll never adds `cueId` to `fadingOutCueIds` waiting for a nonexistent audio fade timer!).
  - **Case B (`#activeCueId === cueId`, `FADE_OUT_TO_IDLE`):**
    - Unchanged from Stage 09: since `prevAudioEnded` is `true` for `visualOnly` cues, `cueId` is NOT added to `#fadingOutCueIds` and `fadeOutCueId` is `null`, while `ceilingVideoId` transitions cleanly to `"idle"`.
  - **Case C (`#activeCueId !== cueId`, `CROSSFADE`):**
    - Capture `const prevCueId = this.#activeCueId; const prevAudioEnded = this.#audioEnded;`.
    - Set `this.#audioEnded = Boolean(cue.visualOnly);`.
    - Only add `prevCueId` to `this.#fadingOutCueIds` when `!prevAudioEnded`, and set `fadeOutCueId: prevAudioEnded ? null : prevCueId`.
    - Notice: crossfading *from* a playing audio cue (e.g. `crystal_owl`) *into* `credits_macabre` sets `fadeOutCueId: "crystal_owl"`, `#fadingOutCueIds: ["crystal_owl"]`, `#activeCueId: "credits_macabre"`, and `ctrl.isAudioEnded() === true`!

#### `public/js/audio-engine.js`
- Keep `SYNTH_PRESETS.credits_macabre` in `SYNTH_PRESETS` (so all 22 cues continue to have synth presets defined for programmatic catalog symmetry).
- In `startCue(cueId, ...)`:
  - After resolving `const cue = getCueById(cueId); if (!cue) throw ...;`:
  - If `cue.visualOnly === true`:
    - Ensure context & keep-alive pilot if already unlocked (`if (this.#ctx && this.#ctx.state === "running") { this.#ensureKeepAlivePilot(); }`).
    - Return immediately **without** creating any voice, **without** playing any MP3, and **without** invoking `SYNTH_PRESETS`!
- In `getPlaybackProgress(cueId)`: returns `null` when no active voice exists (already true).

#### `public/js/obs-audio-app.js`
- In `applySyncState` catch-up path: check `if (cue && !cue.visualOnly && !Boolean(state.audioEnded) && offsetSec < cue.durationSec - 0.1)` before starting audio; if `cue?.visualOnly`, call `audioEngine.fadeOutAll(fadeDurationMs)` so OBS fades out any previous track into clean silence.

#### `public/js/operator-app.js`
- In `createCueCardElement(cue)`:
  - If `cue.visualOnly`:
    - `audioBadge.textContent = "БЕЗ ЗВУКА";`
    - `durBadge.textContent = "∞";`
- In `refreshMediaCatalog()`:
  - For each `[cueId, card]`: look up `const cue = getCueById(cueId);`.
  - If `cue?.visualOnly`:
    - `card.audioBadge.textContent = "БЕЗ ЗВУКА";`
    - `card.audioBadge.classList.add("is-real-media");`
    - `card.audioBadge.title = "Только потолочный видеоэффект (без аудио)";`
  - Else: keep existing `"MP3"` / `"SYNTH"` badge logic.
- In `updateCardStates(snapshot)`:
  - When `activeCue?.visualOnly`:
    - On the active card: `card.el.dataset.videoHold = "true";`, `card.hintEl.textContent = "Видео титров (цикл) · Клик → вернуть фон";`, `card.progressFill.style.width = "100%";`.
    - On Now Playing bar:
      - `nowPlayingSubtitle.textContent = `${activeCue.subtitle} · Без звука, видео идёт по кругу`;`
      - `nowPlayingTimer.textContent = "∞ ЦИКЛ";`
      - `nowPlayingProgressFill.style.width = "100%";`

---

### 2. Zero-Latency Warm Audio Pipeline (RAM Preload + Hardware Keep-Alive Pilot)

#### `public/js/audio-engine.js`
1. **Interactive Latency Context + Auto Keep-Alive Hook (`#ensureContext()`):**
   - Construct `AudioContext` with `{ latencyHint: "interactive" }` (wrapped in `try { this.#ctx = new AudioCtx({ latencyHint: "interactive" }); } catch { this.#ctx = new AudioCtx(); }` so zero-arg test doubles work seamlessly).
   - If `typeof this.#ctx.addEventListener === "function"`, listen for `"statechange"` -> when `this.#ctx?.state === "running"`, call `this.#ensureKeepAlivePilot()`.
   - If `this.#ctx.state === "running"` immediately upon creation (as in unit-test mocks where `state: "running"`), call `this.#ensureKeepAlivePilot()`.

2. **Hardware Audio Sink Keep-Alive Pilot (`#ensureKeepAlivePilot()`):**
   - Prevents Chromium `SilentAudioSink`, Linux PipeWire/WirePlumber (`5s` idle suspend), PulseAudio `module-suspend-on-idle`, Windows WASAPI power management, and HDMI audio DACs from suspending the hardware PCM stream during long quiet discussions!
   - Private fields: `#keepAliveOsc = null; #keepAliveGain = null;`.
   - `#ensureKeepAlivePilot()`:
     - Guard: if `this.#disposed || !this.#ctx || this.#ctx.state !== "running" || this.#keepAliveOsc` return.
     - Guard: if `typeof this.#ctx.createOscillator !== "function" || typeof this.#ctx.createGain !== "function"` return.
     - Create `osc = this.#ctx.createOscillator()` and `gain = this.#ctx.createGain()`.
     - `osc.type = "sine";`
     - `osc.frequency.setValueAtTime(20, this.#ctx.currentTime);` (`20 Hz` sub-audible pilot)
     - `gain.gain.setValueAtTime(0.000015, this.#ctx.currentTime);` (`-96.5 dBFS` ≈ 1 LSB in 16-bit PCM: non-zero float32 samples keep the hardware DAC/HDMI clock awake continuously while being completely inaudible `-96.5 dB` below full scale).
     - Connect `osc -> gain -> this.#ctx.destination` (directly to `destination`, bypassing `#masterGain` so even 0% master volume keeps the hardware sink warm).
     - `osc.start(this.#ctx.currentTime);`
     - Store `this.#keepAliveOsc = osc; this.#keepAliveGain = gain;`.
   - Add public getter `isKeepAliveActive() { return Boolean(this.#keepAliveOsc && !this.#disposed && this.#ctx?.state === "running"); }`.
   - Call `this.#ensureKeepAlivePilot()` inside `unlock()` once `ctx.state === "running"`.
   - In `dispose()`: cleanly `stop()` and `disconnect()` `#keepAliveOsc` and `#keepAliveGain` and null both fields.

3. **Prioritized Parallel `preloadAllAudio({ fetchFn = globalThis.fetch, concurrency = 4 } = {})`:**
   - Order `entries` so high-priority instant-trigger cues decode FIRST:
     `const PRIORITY_ORDER = ["gong", "volchok", "minute_60", "blitz_20", "black_box", "correct_1", "correct_2", "correct_3", "correct_4", "wrong_1", "wrong_2", "wrong_3"];`
     Sort `entries` so cues in `PRIORITY_ORDER` come first (in that order), followed by all remaining audio-mapped cues!
   - Run up to `Math.max(1, Math.min(concurrency, entries.length))` worker coroutines in parallel pulling from a shared index cursor (`let nextIdx = 0`) so all 21 MP3s decode into RAM `AudioBuffer`s ~3–4× faster on multi-core laptops without blocking the UI!
   - Use `fetchFn(audioUrl)` (allow HTTP caching rather than forcing `cache: "no-store"`, or pass `{ cache: "no-cache" }` only when needed — NOTE: check existing unit test `tests/display-and-obs.test.mjs` where `fetchFn: async (url) => ...` only inspects `url`, so passing `(audioUrl)` or `(audioUrl, { cache: "default" })` is 100% compatible!).

4. **Zero-Await Synchronous Hot-Path Playback in `startCue()`:**
   - Notice: when `ctx.state === "running"` (already unlocked & kept warm by `#keepAliveOsc`) AND `cached && cached.url === audioUrl && cached.buffer` is present in `#decodedBuffers`:
     - Do **NOT** execute any `await` before `this.#startBufferVoice(...)`!
     - Call `this.#ensureKeepAlivePilot();` and `this.#startBufferVoice(voice, cue, cached.buffer, isCrossfade, fadeDurationMs, safeOffsetSec);` **synchronously** before returning! That guarantees `bufSource.start(ctx.currentTime, safeOffset)` is scheduled on the Web Audio render quantum in the **exact same synchronous call stack tick** as the user's button click / keypress (`< 1 ms` latency)!

#### `public/js/operator-app.js`
1. Pass `onPreloadProgress: () => { updateAudioStatusBadge(); }` to `new ChgkAudioEngine({ ... })`.
2. Update `updateAudioStatusBadge()` to surface both Web Audio unlock state AND RAM preload progress:
   - Read `const stats = audioEngine.getPreloadStats();`
   - Build suffix:
     - If `stats.totalAudioFiles > 0`:
       - `stats.loading ? ` · Кэш RAM ${stats.preloadedCount}/${stats.totalAudioFiles}…` : ` · RAM ${stats.preloadedCount}/${stats.totalAudioFiles}``
     - Else `""`.
   - When `audioEngine.isUnlocked()`:
     - `audioStatusBadge.textContent = `Аудио: Прогрето${ramSuffix}`;`
     - `is-ready` class active.
   - When `!audioEngine.isUnlocked()`:
     - `audioStatusBadge.textContent = `Аудио: Ожидает клика${ramSuffix}`;`
     - `is-standby` class active.
3. In `refreshMediaCatalog()`:
   - Right after `audioEngine.updateMediaMap(data);`, trigger background RAM preloading serialized on a promise chain (`preloadChain = preloadChain.then(() => audioEngine.preloadAllAudio()).catch(() => {});`) and call `updateAudioStatusBadge();`!
4. Early & Continuous Audio Resume Guard:
   - Replace `{ once: true, passive: true }` on `document.addEventListener("pointerdown", ...)` with a permanent `{ passive: true }` listener: whenever `!audioEngine.isUnlocked()`, `pointerdown` immediately triggers `void unlockAudio();` (`50–120 ms` *before* `click` fires!), and also listen on `window` `"focus"` / `document` `"visibilitychange"` so returning to the tab attempts `if (document.visibilityState === "visible") void unlockAudio();`.

---

### 3. Automated Test Suite Updates (`tests/`)

1. **`tests/core.test.mjs`:**
   - Verify `getCueById("credits_macabre").visualOnly === true` and `getCueById("credits_macabre").holdVideoOnEnd === true`, while all other `21` cues have `visualOnly === false`.
   - Update `media/manifest.json` test: verify `21` cues have `"audio"` mapped (all cues except `credits_macabre`), `credits_macabre` has `"audio" in manifest.cues.credits_macabre === false` and `video === "credits_macabre.mp4"`, and `scanMediaCatalog()` reports `audioFound === 21` and `videoFound === 22`.
   - Add `TransitionController` unit tests for `visualOnly` cue (`credits_macabre`):
     - Idle -> `triggerCue("credits_macabre")` -> `START`, `ctrl.isAudioEnded() === true`, `ceilingVideoId === "credits_macabre"`.
     - Second click `triggerCue("credits_macabre")` -> `FADE_OUT_TO_IDLE` with `fadeOutCueId: null`, `fadingOutCueIds: []`, `ctrl.isAudioEnded() === false`, `ceilingVideoId === "idle"`.
     - Playing audio cue (`crystal_owl`) -> `triggerCue("credits_macabre")` -> `CROSSFADE` with `fadeOutCueId: "crystal_owl"`, `fadingOutCueIds: ["crystal_owl"]`, `activeCueId: "credits_macabre"`, `ctrl.isAudioEnded() === true`.
2. **`tests/display-and-obs.test.mjs` & `tests/ui-integration.test.mjs`:**
   - Verify `ChgkAudioEngine`:
     - Starts the `-96.5 dBFS` (`0.000015`, `20 Hz`) keep-alive pilot oscillator when `AudioContext` is `"running"` (`engine.isKeepAliveActive() === true`), and stops it on `engine.dispose()` (`engine.isKeepAliveActive() === false`).
     - Executes `startCue("gong")` **synchronously** (bufferSource is created & `.start()` is called *before* `await startCue(...)` yields to the microtask queue!) when `gong` is preloaded in RAM and `ctx.state === "running"`.
     - Calling `startCue("credits_macabre")` (where `visualOnly === true`) creates **zero** audio voices, schedules **zero** bufferSources and **zero** synth oscillators (beyond the single keep-alive pilot), while `executeCommand({ type: "CROSSFADE", cueId: "credits_macabre", fadeOutCueId: "gong", fadeDurationMs: 100 })` smoothly fades out `"gong"` into silence!
   - Verify `operator-app.js` calls `audioEngine.preloadAllAudio()`.
