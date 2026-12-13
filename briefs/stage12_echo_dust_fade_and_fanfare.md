# Stage 12 Specification: Perceptual Fade-Out, Combined Echo-Dust Cutoff ("Обрыв в эхо"), Instant/Capped Fade-In & Finale Award Fanfares (`award_fanfare`)

## Context & Pre-Existing Media Assets Already on Disk
The following media files and manifest updates are ALREADY prepared in the repository working tree (DO NOT delete or overwrite `media/audio/*`, `media/video/*`, `media/manifest.json`, or `scripts/generate_ceiling_videos.py`):
- `media/audio/award_fanfare.mp3` (`12.53 s` ceremonial award fanfare)
- `media/video/award_fanfare.mp4` (`14.0 s` native `1920x1080 @ 30fps` golden laurel wreath & stardust loop)
- `media/audio/set_the_night_alight_kpm.mp3` (trimmed to `25.15 s` musical phrase intro sting with smooth fade-out)
- `media/manifest.json` (already maps `"award_fanfare": { "audio": "award_fanfare.mp3", "video": "award_fanfare.mp4" }`)
- `scripts/generate_ceiling_videos.py` (already contains `shader_award_fanfare` and 24 `VIDEO_SPECS`)

---

## Deliverable 1: Finale Cue `award_fanfare` & `music_pause` Duration (`public/js/catalog.js`)
1. Update `music_pause` `durationSec` from `20` to `25` (matching the trimmed `25.15 s` MP3 sting).
2. Add the 23rd cue `award_fanfare` in category `"finale"`, placed right after `crystal_owl` and before `credits_macabre`:
   ```js
   defineCue({
     id: "award_fanfare",
     category: "finale",
     title: "Фанфары награждения",
     subtitle: "Вручение призов и спецноминаций",
     hotkey: "KeyF",
     hotkeyLabel: "F",
     variant: "gold",
     durationSec: 13,
     visualPreset: "finale",
     holdVideoOnEnd: true,
   }),
   ```
   - Total cues in `CUES` is now **23** (category counts `[3, 5, 7, 3, 5]`).
   - Cues with `holdVideoOnEnd === true`: `tea_pause`, `music_pause`, `award_fanfare`, `credits_macabre`.
   - Cues with `visualOnly === true`: ONLY `credits_macabre`.

---

## Deliverable 2: Expanded Fade Range & Echo-Cutoff Parameter (`public/js/transition-controller.js`)
1. Expand `MAX_FADE_DURATION_MS` from `5000` to **`8000`** (`8.0 s`). Keep `DEFAULT_FADE_DURATION_MS = 700` and `MIN_FADE_DURATION_MS = 100`.
2. Export new constants:
   ```js
   export const DEFAULT_ECHO_CUT_MS = 1200;
   export const MIN_ECHO_CUT_MS = 0;
   export const MAX_ECHO_CUT_MS = 6000;
   ```
3. In `TransitionController`:
   - Constructor signature: `constructor({ fadeDurationMs = DEFAULT_FADE_DURATION_MS, echoCutMs = DEFAULT_ECHO_CUT_MS, nowFn = () => Date.now() } = {})`, parsing and clamping `echoCutMs` to `[MIN_ECHO_CUT_MS, MAX_ECHO_CUT_MS]` (`Math.round`).
   - **CRITICAL BACKWARDS-COMPATIBILITY INVARIANT**:
     - `getSnapshot()` MUST continue returning the exact 6 keys (`activeCueId`, `fadingOutCueIds`, `ceilingVideoId`, `fadeDurationMs`, `startedAtMs`, `transitionSeq`) — do NOT add extra keys to `getSnapshot()`.
     - `triggerCue`, `notifyFadeCompleted`, `notifyTrackEnded`, `stopAll`, and `setFadeDurationMs` MUST keep their exact existing returned command object shapes so existing `assert.deepEqual` tests continue to pass untouched.
   - Add `getEchoCutMs()` returning `this.#echoCutMs`.
   - Add `setEchoCutMs(ms)`:
     - Parse finite number via `parseFiniteNumber(ms)`.
     - If valid (`parsed !== null`), clamp to `[MIN_ECHO_CUT_MS, MAX_ECHO_CUT_MS]`, update `this.#echoCutMs`, build:
       ```js
       const command = {
         type: "ECHO_CUT_CHANGED",
         echoCutMs: this.#echoCutMs,
         fadeDurationMs: this.#fadeDurationMs,
         ceilingVideoId: this.#activeCueId ?? IDLE_CEILING_VIDEO.id,
         transitionSeq: this.#transitionSeq,
       };
       ```
       emit it via `this.#emit(command)`, and return `command`.
     - If invalid (`parsed === null`), return the same command object shape with current `this.#echoCutMs` without emitting.

---

## Deliverable 3: Perceptual Fade-Out, Combined Echo-Dust Cutoff, Instant/Capped Fade-In & `award_fanfare` Synth (`public/js/audio-engine.js`)

### 3.1 `SYNTH_PRESETS.award_fanfare`
Add `award_fanfare(ctx, destination, cue, startTime)` to `SYNTH_PRESETS`: a festive ceremonial brass fanfare (`Bb-major -> F-major -> Gm -> C-major -> F/Bb` triumphant chords + rising trumpet arpeggios + timpani accents) returning `{ nodes, stopAtSec: cue.durationSec }`.

### 3.2 `echoCutMs` State & Pre-Fader `voice.sourceBus`
- `ChgkAudioEngine` constructor accepts `initialEchoCutMs = 1200` (clamped to `[0, 6000]`).
- Expose `getEchoCutMs()` and `setEchoCutMs(ms)` (clamping finite numbers to `[0, 6000]` and returning `this.#echoCutMs`).
- Maintain `this.#activeEchoTails = new Set()` for independent ringing reverb/echo-dust tails.
- In `startCue`: create `const sourceBus = ctx.createGain(); sourceBus.gain.setValueAtTime(1.0, ctx.currentTime); sourceBus.connect(voiceGain);` and store `sourceBus` on `voice` (`voice.sourceBus = sourceBus`). Connect `bufSource`, `MediaElementAudioSourceNode`, and `synth` presets to `voice.sourceBus` instead of directly to `voice.gainNode` (`source -> voice.sourceBus -> voice.gainNode -> this.#masterGain`), and disconnect `voice.sourceBus` inside `#disposeVoice`. This gives a clean unity-gain pre-fader tap for any voice type (`"buffer"`, `"audio"`, or `"synth"`).

### 3.3 Fade-In Rules (Zero Fade-In from Silence vs. Fast Capped Ramp on Active Crossfade)
Create helper `#applyFadeInEnvelope(gainParam, now, isCrossfade, fadeDurationMs)` used by `#startBufferVoice`, `#startRealAudioVoice`, and `#startSynthVoice`:
1. **From Silence (`!isCrossfade`)**:
   - Triggered on `START`, AND on `CROSSFADE` whenever `Boolean(command.fadeOutCueId)` is `false` (e.g. switching from `credits_macabre` or from `tea_pause`/`music_pause`/`award_fanfare` after its audio already finished, OR when `this.#activeVoices` had no audible outgoing voice).
   - **Exact 0 ms fade-in**:
     ```js
     gainParam.cancelScheduledValues(now);
     gainParam.setValueAtTime(1.0, now);
     ```
     (NO `0.0001` start, NO `15 ms` ramp — immediate 100% full gain from sample 0!).
2. **During Active Crossfade (`isCrossfade === true`)**:
   - Incoming track begins playing immediately at `now` from an audible initial level `0.18` and ramps smoothly to `1.0` over a **fast strictly capped duration**:
     `const fadeInSec = clamp((Number(fadeDurationMs) || 700) * 0.22, 80, 320) / 1000;` (NEVER longer than `0.32 s`, even if `fadeDurationMs` is `8000 ms`!).
   - Schedule via 8 `linearRampToValueAtTime` knots (`k = 1..8`):
     `gainParam.cancelScheduledValues(now);`
     `gainParam.setValueAtTime(0.18, now);`
     For `k = 1..8`: `u = k / 8`, `val = 0.18 + 0.82 * Math.sin(0.5 * Math.PI * u)`, `gainParam.linearRampToValueAtTime(val, now + fadeInSec * u);`.
3. Whenever `startCue` starts an audible cue (`!cue.visualOnly`), call `this.#duckActiveEchoTails(0.22)` so any lingering echo-dust tail from a previous stop smoothly fades to `0` in `220 ms`.

### 3.4 Perceptually Uniform Equal-Loudness Fade-Out Curve
Replace the old abrupt `-80 dB` `exponentialRampToValueAtTime(MIN_EXP_GAIN, ...)` in `fadeOutVoice` with a 16-knot Stevens/equal-loudness raised-cosine curve using ONLY `setValueAtTime` and `linearRampToValueAtTime` (compatible with both Chromium Web Audio and minimal mock `AudioParam`s in tests):
- For total fade duration `fadeSec = Math.max(0.02, fadeMs / 1000)` and initial gain `startVal = clamp(Number.isFinite(gainParam.value) && gainParam.value > 0 ? gainParam.value : 1.0, 0.0001, 1.5)`:
  `g(t) = startVal * Math.pow(Math.cos(0.5 * Math.PI * clamp(t / fadeSec, 0, 1)), 2)`
- When `withEchoCut === false` (used on `CROSSFADE`, `PANIC_FADE_ALL`, `fadeOutAll`, and duplicate-cue replacement):
  - Schedule `K = 16` knots `k = 1..16` at `t_k = fadeSec * (k / 16)` with `linearRampToValueAtTime(k === 16 ? 0 : g(t_k), now + t_k)`.
  - **NO** echo-dust reverb tail is created.
  - `voice.fadeTimer` runs after `fadeMs + 60` ms, disposing `voice` and invoking `this.#onFadeComplete?.(cueId)`.

### 3.5 Combined Fade-Out + Echo-Dust Cutoff ("Обрыв в эхо / пыль") on Second Click (`FADE_OUT_TO_IDLE`)
- In `executeCommand(command)`:
  - `case "FADE_OUT_TO_IDLE"`: call `this.fadeOutVoice(command.fadeOutCueId, command.fadeDurationMs, { withEchoCut: true, echoCutMs: command.echoCutMs ?? this.#echoCutMs });`
  - `case "CROSSFADE"`:
    - `const hasOutgoingAudio = Boolean(command.fadeOutCueId && this.#activeVoices.has(command.fadeOutCueId));`
    - `this.fadeOutVoice(command.fadeOutCueId, command.fadeDurationMs, { withEchoCut: false });`
    - `void this.startCue(command.cueId, { isCrossfade: hasOutgoingAudio, fadeDurationMs: command.fadeDurationMs, offsetSec });`
  - `case "ECHO_CUT_CHANGED"`: `this.setEchoCutMs(command.echoCutMs);`
  - `case "PANIC_FADE_ALL"`: `this.#duckActiveEchoTails(0.2); this.fadeOutAll(command.fadeDurationMs);`
- In `fadeOutVoice(cueId, fadeDurationMs = 700, { withEchoCut = false, echoCutMs = undefined } = {})`:
  - When `withEchoCut === true`:
    - Let `fadeSec = Math.max(0.05, fadeMs / 1000)`.
    - Let `rawCutMs = Number.isFinite(Number(echoCutMs)) ? clamp(Number(echoCutMs), 0, 6000) : this.#echoCutMs`.
    - Let `rawCutSec = rawCutMs / 1000`.
    - Because the track must **always** dissolve into echo-dust on second-click stop (`"в пыль он будет уходить в любом случае"`), clamp the effective cutoff point so it captures audio even at `0.0 s` (45 ms micro-shard) and before the fade hits total zero when `rawCutSec >= fadeSec`:
      `const effectiveCutSec = rawCutSec >= fadeSec ? Math.max(0.045, fadeSec * 0.88) : Math.max(0.045, rawCutSec);`
      `const antiPopSec = Math.min(0.045, Math.max(0.015, fadeSec * 0.25));`
    - **Dry envelope (`voice.gainNode.gain`):**
      1. `gainParam.cancelScheduledValues(now);`
      2. `gainParam.setValueAtTime(startVal, now);`
      3. Schedule `N = Math.max(2, Math.min(16, Math.ceil((effectiveCutSec / fadeSec) * 16)))` linear knots from `0` up to `effectiveCutSec` following `g(t) = startVal * Math.pow(Math.cos(0.5 * Math.PI * clamp(t / fadeSec, 0, 1)), 2)`.
      4. Right after `now + effectiveCutSec`, cut the dry track cleanly to `0`:
         `gainParam.linearRampToValueAtTime(0, now + effectiveCutSec + antiPopSec);`
    - **Echo-Dust Wet Throw Graph (`#spawnEchoDustTail(ctx, voice, now, effectiveCutSec, antiPopSec, dryValAtCut)`):**
      - Feature-detect `typeof ctx.createConvolver === "function" && typeof ctx.createBiquadFilter === "function" && typeof ctx.createBuffer === "function" && this.#masterGain` (if running against a minimal mock `AudioContext` without `createConvolver`, skip wet graph creation gracefully without throwing!).
      - Build & cache a stereo (`2`-channel, `3.4 s`) Velvet-Hall Dust Impulse Response `AudioBuffer` per `AudioContext` in `ECHO_DUST_IR_CACHE = new WeakMap()` using a fast deterministic PRNG (`xorshift32` seeded e.g. `0xC46C2026`, so unit tests are 100% deterministic and fast):
        - Include decorrelated L/R early hall reflections (`23 ms, 47 ms, 79 ms, 118 ms, 167 ms`) + diffuse air tail with `25 ms` bloom attack, dual decay (`0.55 * Math.exp(-t / 0.85) + 0.45 * Math.exp(-t / 1.65)`), and progressive one-pole low-pass air-damping along `t` so high frequencies soften into shimmering "memory dust", normalized to peak `~0.55`.
      - Create `sendGain = ctx.createGain()`:
        - Connect `voice.sourceBus.connect(sendGain)`.
        - Open `sendGain.gain` ONLY during the final `~220 ms` shard right before cutoff:
          `const sendOpenAt = Math.max(now, now + effectiveCutSec - 0.22);`
          `const sendPeak = clamp(Math.max(0.34, dryValAtCut * 0.88), 0.30, 0.90);`
          - If `sendOpenAt > now + 0.002`: `sendGain.gain.setValueAtTime(0, now); sendGain.gain.setValueAtTime(0, sendOpenAt);`
          - Else: `sendGain.gain.setValueAtTime(sendPeak * 0.45, now);`
          - `sendGain.gain.linearRampToValueAtTime(sendPeak, now + effectiveCutSec);`
          - `sendGain.gain.linearRampToValueAtTime(0, now + effectiveCutSec + antiPopSec);`
      - Filter & Space chain:
        - `hpFilter = ctx.createBiquadFilter()` (`type = "highpass"`, `frequency = 260` Hz, `Q = 0.7`) — removes low-end mud so only the hollow melodic/harmonic ghost enters the dust tail.
        - `convolver = ctx.createConvolver()`; `convolver.buffer = getEchoDustImpulseBuffer(ctx);`
        - `lpSweep = ctx.createBiquadFilter()` (`type = "lowpass"`, `frequency` set to `3000` Hz at `now + effectiveCutSec` and ramping via `linearRampToValueAtTime(520, now + effectiveCutSec + 3.2)`).
        - `wetOutGain = ctx.createGain()`: set to `0.95` at `now`, holding `0.95` at `now + effectiveCutSec + 0.2`, then decaying smoothly via 8 cosine-squared `linearRampToValueAtTime` knots to `0` at `now + effectiveCutSec + 3.45`.
        - Connect `sendGain -> hpFilter -> convolver -> lpSweep -> wetOutGain -> this.#masterGain`.
        - Optional diffused memory-echo tap: if `typeof ctx.createDelay === "function"`, also connect `hpFilter -> delayNode (0.185 s) -> delayTapGain (0.30) -> convolver` (and `delayTapGain -> lpSweep` via `0.16` gain) so the very last note softly echoes inside the dust cloud!
      - Track `{ wetOutGain, nodes: [...], timer }` in `this.#activeEchoTails`, auto-cleaning up after `Math.round((effectiveCutSec + 3.6) * 1000)` ms, and expose `getActiveEchoTailCount()` on `ChgkAudioEngine` for clean observability and testing!
    - **Dry Voice Disposal Timing:**
      When `withEchoCut === true`, the dry voice finishes cutting at `dryFinishMs = Math.min(fadeMs, Math.round((effectiveCutSec + antiPopSec) * 1000))`. Schedule `voice.fadeTimer` for `dryFinishMs + 50` ms so the dry source stops promptly right after the cutoff (never leaking later bars of the song!) and `this.#onFadeComplete?.(cueId)` transitions the button cleanly back to `idle` while the independent wet tail continues ringing in `this.#activeEchoTails`!
  - In `dispose()`: also clear and disconnect all entries in `this.#activeEchoTails`.

---

## Deliverable 4: Cap Optical Ceiling Video Dissolve Duration (`public/js/video-engine.js`)
In `ChgkVideoEngine.transitionTo(nextVideoId, fadeDurationMs = 700, ...)`:
- Compute `const rawFadeMs = Math.max(50, Number.isFinite(Number(fadeDurationMs)) ? Number(fadeDurationMs) : 700);`
- Cap the optical CSS opacity cross-dissolve at `1500 ms`:
  `const fadeMs = Math.min(1500, rawFadeMs);`
  so an operator stretching audio fade-out to `6000..8000 ms` still gets a crisp, smooth `1.5 s` ceiling visual cross-dissolve instead of 8 seconds of double-exposed video!

---

## Deliverable 5: Operator UI Sliders & OBS Sync (`public/index.html`, `public/css/styles.css`, `public/js/operator-app.js`, `server.mjs`, `public/js/obs-audio-app.js`)

1. **`public/index.html`**:
   - Update `#slider-fade-duration` group:
     ```html
     <div class="slider-group" title="Длительность плавного затухания (общая для кроссфейда и повторного клика)">
       <label for="slider-fade-duration" class="slider-label">
         Затухание <strong id="label-fade-duration" class="slider-value">1.8 с</strong>
       </label>
       <input id="slider-fade-duration" type="range" min="200" max="8000" step="100" value="1800">
     </div>

     <div class="slider-group" title="Секунда, на которой при повторном клике мелодия обрывается и уходит в эхо-пыль">
       <label for="slider-echo-cut" class="slider-label">
         Обрыв в эхо <strong id="label-echo-cut" class="slider-value">1.2 с</strong>
       </label>
       <input id="slider-echo-cut" type="range" min="0" max="6000" step="100" value="1200">
     </div>
     ```
   - Update `.preview-dock-hint` text to:
     `Повторный клик по активному сигналу — затухание с обрывом в эхо. Клик по другому — быстрый Crossfade.`
2. **`public/css/styles.css`**:
   - Slightly tighten `.slider-group input[type="range"]` width (e.g. `width: 100px;`) and `.header-controls-row` gap (`gap: 10px;`) so all three sliders (`Громкость`, `Затухание`, `Обрыв в эхо`), the hotkey checkbox, and the projector/stop buttons fit comfortably on a single row on 1366px/1920px laptop screens while wrapping cleanly on smaller viewports.
3. **`public/js/operator-app.js`**:
   - Format `#label-fade-duration` and `#label-echo-cut` cleanly in seconds with 1 decimal place (`${(ms / 1000).toFixed(1)} с`, e.g. `1.8 с`, `1.2 с`, `0.0 с`).
   - Initialize `TransitionController` with `fadeDurationMs: Number(sliderFadeDuration?.value ?? 1800)` and `echoCutMs: Number(sliderEchoCut?.value ?? 1200)`.
   - Initialize `ChgkAudioEngine` with `initialVolume: masterVolume` and `initialEchoCutMs: controller.getEchoCutMs()`.
   - Wire `sliderEchoCut?.addEventListener("input", ...)` to update `#label-echo-cut` and call `controller.setEchoCutMs(ms)` (which triggers the controller listener -> `audioEngine.executeCommand(cmd)` + `publishSyncState(cmd, snapshot)`).
   - In `buildSyncPayload(cmd, snapshot)`, include `echoCutMs: controller.getEchoCutMs()`.
   - In `updateCardStates(snapshot)`:
     - When `activeCue && !activeCue.visualOnly && audioEnded`: display `"Видео (цикл) · Клик → вернуть фон"` on the card hint and `"${activeCue.subtitle} · Аудио завершено, видео на потолке идёт по кругу"` in `nowPlayingSubtitle` (accurate for pauses AND `award_fanfare`).
     - When `activeCue && !activeCue.visualOnly && !audioEnded`: display `"Повторный клик → обрыв в эхо"` on the card hint.
4. **`server.mjs`**:
   - Add `echoCutMs: 1200` to initial `syncState`.
   - In `applySyncUpdate(parsed)`:
     ```js
     const nextEchoCut = parseFiniteNumber(parsed.echoCutMs);
     if (nextEchoCut !== null) {
       syncState.echoCutMs = Math.min(6000, Math.max(0, Math.round(nextEchoCut)));
     }
     ```
5. **`public/js/obs-audio-app.js`**:
   - In `applySyncState(state, ...)`:
     - If `Number.isFinite(Number(state.echoCutMs))`, call `audioEngine.setEchoCutMs(Number(state.echoCutMs))`.
     - Extract `const echoCutMs = Number.isFinite(Number(state.echoCutMs)) ? Number(state.echoCutMs) : audioEngine.getEchoCutMs();`.
     - In the live `switch (cmd.type)`, handle `"ECHO_CUT_CHANGED"` (`audioEngine.setEchoCutMs(cmd.echoCutMs ?? echoCutMs)`) and pass `echoCutMs: cmd.echoCutMs ?? echoCutMs` into `audioEngine.executeCommand({ ...cmd, fadeDurationMs: cmd.fadeDurationMs ?? fadeDurationMs, echoCutMs: cmd.echoCutMs ?? echoCutMs })`.

---

## Deliverable 6: Documentation (`README.md` & `media/README.md`)
1. Update counts to **23** игровой сигнал (`cues`) and **24** потолочных FullHD MP4-ролика (`idle` + 23 события), adding `award_fanfare` («Фанфары награждения», горячая клавиша `F`, удержание потолочного видео после окончания фанфар) and updating `music_pause` (`25с`).
2. Document the two transition sliders (`Затухание` `0.2–8.0 с` с перцептивно-равномерной кривой громкости и `Обрыв в эхо` `0.0–6.0 с` при повторном клике в тишину, плюс мгновенный старт из тишины `0 мс` и быстрый лимитированный fade-in `<= 320 мс` при переключении треков).
3. Add an explicit, prominent note in **both** `README.md` (under «Генерация процедурных потолочных видео») and `media/README.md` (at the top of section 7) clarifying that **все 24 готовых FullHD (`1920x1080 @ 30fps`, `CRF 16`) MP4-видеоэффекта и аудиофайлы уже закоммичены напрямую в Git-репозиторий** — оператору **не нужно** устанавливать Python/FFmpeg или запускать `generate_ceiling_videos.py` для работы пульта (скрипт оставлен исключительно для разработчиков на случай кастомизации шейдеров).

---

## Deliverable 7: Test Suite Updates & New Stage 12 Tests (`tests/core.test.mjs`, `tests/ui-integration.test.mjs`, `tests/display-and-obs.test.mjs`)
1. Update existing assertions in `tests/core.test.mjs` and `tests/ui-integration.test.mjs`:
   - `22 -> 23` cues (`[3, 5, 7, 3, 5]` per category), `21 -> 22` mapped audio tracks in `manifest.json`, `23 -> 24` manifest-bound videos and `VIDEO_SPECS`, `award_fanfare` included alongside `tea_pause`, `music_pause`, `credits_macabre` in `holdVideoOnEnd === true`.
   - `MAX_FADE_DURATION_MS` clamping test in `tests/core.test.mjs`: `5000 -> 8000` (use e.g. `ctrl.setFadeDurationMs(12000)` -> `8000`).
   - Add `"slider-echo-cut"` and `"label-echo-cut"` to `requiredOperatorIds` in `tests/ui-integration.test.mjs`.
2. Add comprehensive Stage 12 automated tests verifying:
   - `award_fanfare` catalog properties (`KeyF`, `holdVideoOnEnd: true`, `visualOnly: false`), `SYNTH_PRESETS.award_fanfare`, and `AUDIO_ENDED_HOLD_VIDEO` behavior in `TransitionController`.
   - `TransitionController` `getEchoCutMs()` / `setEchoCutMs()` clamping (`0..6000`), `ECHO_CUT_CHANGED` emission, and strict preservation of the 6-key `getSnapshot()` contract.
   - **Zero fade-in from silence**: `START` from idle and `CROSSFADE` from a silent video-hold (`fadeOutCueId === null`) set `voice.gainNode.gain` directly to `1.0` at `now` without any `0.0001` ramp.
   - **Fast capped fade-in + clean perceptual fade-out on active `CROSSFADE`**: with `fadeDurationMs = 7000`, incoming voice starts at `0.18` at `now` and reaches `1.0` within `<= 0.32 s`, outgoing voice schedules perceptual cosine-squared knots over `7.0 s` (`g(3.5s) ≈ 0.50`, `g(5.25s) ≈ 0.146`) ending at `0.0`, and `engine.getActiveEchoTailCount()` remains `0` (no echo-dust tail on crossfade!).
   - **Combined perceptual fade-out + echo-dust cutoff on `FADE_OUT_TO_IDLE`**: with a full mock `AudioContext` implementing `createConvolver`, `createBiquadFilter`, `createDelay`, `createBuffer`, `createGain` (recording scheduled `setValueAtTime` & `linearRampToValueAtTime` events), triggering second-click `FADE_OUT_TO_IDLE` (`fadeDurationMs = 4000`, `echoCutMs = 1200`) fades dry along `cos^2` up to `now + 1.2`, cuts dry to `0` at `now + 1.245`, spawns an active stereo `ConvolverNode` + `highpass (260 Hz)` + sweeping `lowpass (3000 -> 520 Hz)` Echo-Dust tail (`engine.getActiveEchoTailCount() === 1`), and starting a new cue ducks the lingering echo tail cleanly!
   - **Video dissolve cap**: `ChgkVideoEngine.transitionTo("volchok", 7500)` caps CSS `transition` opacity duration to `1500ms`.
   - **Server & OBS sync**: `POST /api/sync` clamps, stores, and broadcasts `echoCutMs` over `/api/events` and `/ws`.
