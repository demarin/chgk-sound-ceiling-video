# Wave 2 Brief — Web Audio Crossfade Engine, Dual-Deck Ceiling Video Engine, Operator Console & Projector Page (`stage02-console-and-engines`)

## Goal
Build the complete browser show-control frontend on top of the Wave 1 modules (`public/js/catalog.js`, `public/js/transition-controller.js`, and `server.mjs`):
1. Click-free Web Audio API playback, fade-out, crossfade, and synthesized ChGK placeholder engine (`public/js/audio-engine.js`).
2. Dual-deck glitch-free ceiling video crossfade & 60fps procedural Canvas visual engine (`public/js/video-engine.js`).
3. Dedicated borderless ceiling projector receiver page (`public/projector.html` + `public/js/projector-app.js`).
4. Ergonomic dark-studio TV ChGK Operator Console (`public/index.html` + `public/css/styles.css` + `public/js/operator-app.js`).
5. Automated integration & contract verification test suite (`tests/ui-integration.test.mjs`).

## Target Files to Create

### 1. `public/js/audio-engine.js`
Export `ChgkAudioEngine` class:
- Uses a single shared `AudioContext` -> `masterGain` (`GainNode`) -> `ctx.destination` (exposing `getAudioContext()`, `getMasterGain()`, and `setOutputSinkId(deviceId)` via `ctx.setSinkId` when supported in Chrome 110+, so future OBS virtual-cable / secondary audio routing plugs right in!).
- Lazy-unlocks/resumes `AudioContext` on first user click/keypress.
- Accepts `mediaMap` from `GET /api/media` (`updateMediaMap(mediaData)`).
- Executes transition commands emitted by `TransitionController`:
  - **When real `audioUrl` exists for `cueId`**: creates an `HTMLAudioElement` (`src = audioUrl`, `preload = "auto"`), routes it through `ctx.createMediaElementSource(audioEl)` -> per-voice `voiceGain` (`GainNode`) -> `masterGain`. Starts playback cleanly (if crossfading, ramps `voiceGain` from `0.0001` to `1.0` over `Math.min(250, fadeDurationMs)` ms to avoid transient clicks; on direct start from silence, crisp `15ms` anti-click ramp) and fires `onNaturalEnd(cueId)` when `audioEl.onended` triggers!
  - **When `audioUrl` is `null` (live placeholder fallback)**: synthesizes an authentic, pleasant multi-oscillator / filtered-noise Web Audio cue routed into per-voice `voiceGain` -> `masterGain`, with an accurate completion timer firing `onNaturalEnd(cueId)`:
    - **`minute_60` (60.0s)** and **`blitz_20` (20.0s)**: schedules subtle studio clock pulse ticks every 1.0s plus crisp broadcast tone beeps at `0.0s` (start, 880 Hz), `50.0s` / `15.0s` (double warning beep, 1046.5 Hz), and `60.0s` / `20.0s` (final long completion tone, 1318.5 Hz, 0.8s) — using `AudioContext.currentTime` hardware-accurate scheduling!
    - Distinct recognizable synth presets for `gong` (deep resonant metallic FM gong shimmer), `volchok` (accelerating rhythmic pulse + gallop motif), `zarathustra` (C–G–C brass sunrise triad + timpani hits), `intro_queen` (dramatic minor strings motif), `black_box` (upbeat *Ra-ta-ta* staccato rhythm), `sector_zero` (energetic dance synth pulse), `correct_1..3` (bright major swing brass chords), `wrong_1..3` (dramatic minor/saxophone intervals), `tea_pause` / `music_pause` (warm jazz 5/4 chords), `win_znatoki` / `win_viewers` / `crystal_owl` / `credits_macabre`!
  - **Smooth Fade-Out & Crossfade**:
    - `fadeOutVoice(cueId, fadeDurationMs)`: cancels scheduled future gain changes on that voice's `voiceGain`, anchors current gain `voiceGain.gain.setValueAtTime(currentVal, now)`, ramps smoothly to `0.0001` at `now + fadeDurationMs / 1000`, and after `fadeDurationMs + 60` ms stops & disconnects all oscillators / pauses `<audio>` and calls `onFadeComplete(cueId)`.
    - Supports overlapping fades cleanly (e.g. rapid clicking across 3 buttons fades out all previous voices without cutting or leaking nodes).
  - Exposes `getPlaybackProgress(cueId)` returning `{ elapsedSec, durationSec, remainingSec }` (reading `audioEl.currentTime` / `audioEl.duration` for real audio files, or `AudioContext` elapsed time vs `cue.durationSec` for synth tracks).

### 2. `public/js/video-engine.js`
Export `ChgkVideoEngine` class — Dual-Deck Seamless Ceiling Video Renderer:
- Mounts inside any container element (`new ChgkVideoEngine(containerEl, { isPreview: false })`) — reused BOTH in `/projector.html` (full ceiling projection) AND in the operator console's live «Превью потолка» mini-monitor!
- Builds two stacked absolute-positioned layers (`Deck A` and `Deck B`), each containing a `<video muted playsinline>` element and a `<canvas>` fallback element.
- **Zero-blink transitions (`transitionTo(videoId, fadeDurationMs)`)**:
  - Initially boots straight into `"idle"` at opacity `1` (`IDLE_CEILING_VIDEO`, looped continuously).
  - When `transitionTo(nextVideoId, fadeDurationMs)` is called (where `nextVideoId` is either a `cue.id` or `"idle"`):
    1. Prepares the inactive deck: if `mediaMap` has a real `videoUrl` for `nextVideoId` (or `idleVideoUrl` when `nextVideoId === "idle"`), loads & plays `<video loop>` (`loop = true` so the ceiling visual never freezes black while an audio track plays or during permanent `"idle"` mode!); otherwise starts the 60fps procedural `<canvas>` shader animation for `visualPreset`.
    2. Applies smooth CSS opacity crossfade (`transition: opacity ${fadeDurationMs}ms ease-in-out`): incoming deck ramps `0 -> 1` on top/crossfaded while outgoing deck ramps `1 -> 0`.
    3. Once fade completes, stops/pauses the outgoing deck's `<video>` or `<canvas>` loop so CPU/GPU usage stays low!
- **Procedural 60fps Canvas Presets** (designed specifically for ceiling projection in a darkened game hall — radial/centrosymmetric compositions centered on the room ceiling!):
  - `casino_ambient` (`idle`): deep midnight-gold rotating light rays, subtle concentric owl/table rings, slow breathing starlight particles (seamless loop).
  - `volchok`: dynamic spinning roulette light-arrow sweeping 360° with warm amber motion trails.
  - `gong`: resonant golden concentric shockwave rings expanding from the center of the ceiling.
  - `timer_60` / `timer_20`: giant circular 360° radial progress ring around the ceiling shifting from emerald/cyan -> pulsing amber warning in the last 10s (or 5s) -> crimson flash on final beep.
  - `black_box`: dramatic high-contrast white/silver spotlight beam framing a rotating mysterious dark cube silhouette.
  - Distinct radial ceiling themes for `opening` (sunrise gold halo), `correct` (emerald/gold starbursts), `wrong` (cool cobalt/crimson dramatic rays), `specials` (electric violet/cyan beams), `finale` (grand golden crystal-owl aurora).

### 3. `public/projector.html` & `public/js/projector-app.js`
- Pure black (`#000`) viewport (`100vw x 100vh`, `overflow: hidden`), hides mouse cursor automatically after 2 seconds of inactivity.
- Floating discreet HUD pill (visible only briefly on mouse move or before fullscreen) showing sync status (`● Синхронизировано с пультом`), current visual mode (`Фон (Idle)` or active cue name), and a `На весь экран (F11 / Двойной клик)` button. Double-clicking anywhere toggles `document.documentElement.requestFullscreen()`.
- Listens simultaneously to:
  1. `BroadcastChannel("chgk-show-bus")` (instant sub-millisecond same-browser sync from operator console), AND
  2. `EventSource("/api/events")` (automatic fallback / cross-profile / remote LAN projector sync), deduplicating by `transitionSeq`, plus `GET /api/media` discovery updates!

### 4. `public/index.html`, `public/css/styles.css`, `public/js/operator-app.js`
Build a broadcast-grade dark studio operator console optimized for fast, zero-mistake operation during a live TV-format ChGK game:
- **Top Control & Telemetry Header**:
  - Brand/status block: «ЧТО? ГДЕ? КОГДА? · ПУЛЬТ ОПЕРАТОРА», audio engine status indicator, media counter badge (`Медиафайлы: X аудио / Y видео` + button `↻ Обновить media/`).
  - **Live Active Cue & Countdown Display**: Shows currently playing cue title (or `Ожидание · Потолок: Фоновый цикл`), large tabular-nums timer (`00:50.0 / 01:00.0`) with high-visibility progress bar that pulses amber at 50s (or 15s for 20s blitz) and flashes red at 60s (or 20s).
  - **Game Score Counter**: `Знатоки [ - ] 0 : 0 [ + ] Телезрители` (quick tally helper for the operator, resettable).
  - **Master Controls**: Master Volume slider (`0–100%`), Fade/Crossfade Time slider (`200–2500 мс`, default `700 мс`), **«ОТКРЫТЬ ОКНО ПРОЕКТОРА»** button (opens `/projector.html` in a separate popup/screen window and exposes a clean `ScreenTargetController` hook ready for Multi-Monitor `getScreenDetails` placement), and a prominent red **«ЗАТУХАНИЕ / СТОП ВСЁ (Esc)»** panic button.
- **Ergonomic Categorized Cue Pad Grid**:
  - **Primary Action Zone** (top/center, large tactile cards, easy to hit without searching):
    - **«Ход раунда»** (`gameplay`): extra-prominent buttons for `Волчок`, `Гонг`, `Минута обсуждения (60с)`, `Блиц / Суперблиц (20с)`, `Чёрный ящик`, `Вынос предмета`.
    - **«Ответ и счёт»** (`answers`): clearly color-coded pair of columns — 3 emerald-accented variants for `Правильный ответ №1..3` and 3 crimson-accented variants for `Неправильный ответ №1..3`.
  - **Secondary Zones** (cleanly organized around/below primary zone):
    - **«Открытие игры»** (`opening`)
    - **«Секторы и паузы»** (`specials`: Зеро, Суперблиц, 13-й сектор, Чайная пауза, Музыкальная пауза)
    - **«Финал игры»** (`finale`: Победа знатоков, Победа телезрителей, Хрустальная сова, Титры — Dance Macabre)
  - **Live Ceiling Preview Dock**: Compact `16:9` / circular ceiling preview monitor running `ChgkVideoEngine(..., { isPreview: true })` right inside the operator console so the operator always sees the exact ceiling video transition in real time even when the projector is behind/above them!
- **Button Visual States (Strictly per User Spec)**:
  - **Idle**: Dark slate studio pad with category accent strip, title, subtitle, hotkey badge, and file-vs-synth badge (`MP3`/`SYNTH`, `MP4`/`FX`).
  - **Active (Playing)**: Full high-contrast illuminated card color change, animated playing indicator, bottom progress fill bar, and hint `Повторный клик → плавный Fade Out`.
  - **Fading Out**: Smooth amber/dimming pulsing badge `Fade Out...` for `fadeDurationMs` until gain reaches zero, then returns to Idle!
- **Keyboard Hotkeys**: Optional toggleable keyboard shortcuts (`Esc` = Fade All, cue hotkeys when no text input is focused).
- **Dual Sync Output**: Every transition & media refresh posts to `BroadcastChannel("chgk-show-bus")` AND `POST /api/sync` so `/projector.html` always mirrors ceiling video transitions smoothly.

### 5. `tests/ui-integration.test.mjs`
Add thorough `node:test` integration tests verifying:
- HTTP `200` serving and valid MIME types for `/`, `/index.html`, `/projector.html`, `/css/styles.css`, `/js/catalog.js`, `/js/transition-controller.js`, `/js/audio-engine.js`, `/js/video-engine.js`, `/js/operator-app.js`, `/js/projector-app.js`.
- Structural verification of `index.html` and `projector.html` (all required mount IDs, module script tags, panic stop, projector launch button, score controls, volume & fade sliders, live ceiling preview container).
- Verification that all `visualPreset` and `synthPreset` values referenced in `CUES` and `IDLE_CEILING_VIDEO` are explicitly handled in `video-engine.js` and `audio-engine.js` (zero missing preset bugs!).
