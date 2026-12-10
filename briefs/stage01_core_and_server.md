# Wave 1 Brief — Core Cue Catalog, Crossfade State Machine & Local Media Server (`stage01-core-and-server`)

## Goal
Build the zero-dependency foundational layer of the **«Что? Где? Когда?» (TV Format) Broadcast Operator Show-Control Application**:
1. Canonical ChGK categorized sound & ceiling-video cue catalog (`public/js/catalog.js`).
2. Pure deterministic crossfade/fade-out/idle-video state machine (`public/js/transition-controller.js`) shared by browser UI and Node tests.
3. Local Node.js media & sync server (`server.mjs`) with automatic `media/audio/` + `media/video/` file discovery, HTTP `206 Partial Content` (`Range`) media streaming, static serving, and SSE cross-window/LAN live sync bus.
4. Windows one-click launcher (`start-windows.bat`), drop-in media folder structure (`media/README.md`, `media/audio/.gitkeep`, `media/video/.gitkeep`), and comprehensive automated test suite (`tests/core.test.mjs`).

## Target Files to Create

### 1. `public/js/catalog.js` (Isomorphic ES Module — works in Browser & Node)
Export:
- `CATEGORIES`: ordered array of 5 ergonomic operator categories:
  1. `{ id: "opening", title: "Открытие игры", accent: "gold", priority: "secondary" }`
  2. `{ id: "gameplay", title: "Ход раунда", accent: "amber", priority: "primary" }` (main central action pad!)
  3. `{ id: "answers", title: "Ответ и счёт (межраундовые)", accent: "emerald-crimson", priority: "primary" }`
  4. `{ id: "specials", title: "Секторы и паузы", accent: "cyan", priority: "secondary" }`
  5. `{ id: "finale", title: "Финал игры", accent: "purple", priority: "secondary" }`
- `IDLE_CEILING_VIDEO`: `{ id: "idle", title: "Фоновая атмосфера зала (постоянный цикл)", loop: true, visualPreset: "casino_ambient" }`
- `CUES`: array of 22 canonical TV «Что? Где? Когда?» cues, each with:
  - `id` (snake_case slug matching expected filename stem in `media/audio/<id>.<ext>` and `media/video/<id>.<ext>`),
  - `category` (one of the 5 category IDs),
  - `title` (concise Russian button label for operator),
  - `subtitle` (canonical musical reference / timing note),
  - `hotkey` (ergonomic single key string like `"KeyG"`, `"KeyV"`, `"KeyM"`, `"KeyB"`, `"Digit1"`, etc., or `null`),
  - `hotkeyLabel` (human label e.g. `"G"`, `"M"`, `"B"`, `"1"`),
  - `variant` (`"default" | "timer" | "correct" | "wrong" | "gold" | "special"`),
  - `durationSec` (exact duration for timers: `60` for `minute_60`, `20` for `blitz_20`; approximate synth placeholder length for others, e.g. `4`..`25`),
  - `beeps` (for timers: `minute_60` -> `[{ atSec: 0, type: "start" }, { atSec: 50, type: "warn" }, { atSec: 60, type: "end" }]`; `blitz_20` -> `[{ atSec: 0, type: "start" }, { atSec: 15, type: "warn" }, { atSec: 20, type: "end" }]`; `[]` for non-timers),
  - `synthPreset` (identifier used by Wave 2 Web Audio synthesizer fallback when real audio file is not yet dropped),
  - `visualPreset` (identifier used by Wave 2 Canvas ceiling projector fallback when real video file is not yet dropped).

Include all 22 canonical cues:
- `opening`:
  - `intro_queen` («Что наша жизнь? Игра!», Ария Германа / Заставка)
  - `zarathustra` («Так говорил Заратустра», Выход знатоков за стол)
  - `team_present` (Представление команды, Оркестровый свинг)
- `gameplay`:
  - `volchok` (Волчок, «Дикая лошадь»)
  - `gong` (Гонг, Сигнал к вопросу)
  - `minute_60` (Минута обсуждения — 60 сек, Бип 50с + Финал 60с)
  - `blitz_20` (Блиц / Суперблиц — 20 сек, Бип 15с + Финал 20с)
  - `black_box` (Чёрный ящик, James Last — Ra-ta-ta)
  - `prop_bring` (Вынос предмета, Выход распорядителя)
- `answers`:
  - `correct_1` (Правильный ответ №1, Sing, Sing, Sing)
  - `correct_2` (Правильный ответ №2, In the Mood — свинг)
  - `correct_3` (Правильный ответ №3, Yello — The Race)
  - `wrong_1` (Неправильный ответ №1, Anvil Chorus — телезрители)
  - `wrong_2` (Неправильный ответ №2, Fausto Papetti — саксофон)
  - `wrong_3` (Неправильный ответ №3, Драматичная отбивка раунда)
- `specials`:
  - `sector_zero` (Сектор «Зеро», Doop — Urge 2 Merge)
  - `sector_superblitz` (Сектор Суперблиц / Блиц, Отбивка сектора)
  - `sector_13` (13-й сектор, Вопрос из интернета)
  - `tea_pause` (Чайная пауза, Dave Brubeck — Take Five)
  - `music_pause` (Музыкальная пауза, Выход артистов)
- `finale`:
  - `win_znatoki` (Победа знатоков, Финальные фанфары знатоков)
  - `win_viewers` (Победа телезрителей, Финал в пользу телезрителей)
  - *(or 23 cues total including)* `crystal_owl` (Хрустальная сова, Награждение лучшего знатока) and `credits_macabre` (Финальные титры, Ekseption — Dance Macabre) — include both `crystal_owl` and `credits_macabre` (24 cues total) and export `CUE_BY_ID` map + `getCuesByCategory()` helper!

### 2. `public/js/transition-controller.js` (Isomorphic ES Module)
Export `TransitionController` class implementing the exact show-control playback state machine:
- Constructor options: `{ fadeDurationMs = 700, nowFn = () => Date.now() }`.
- State fields returned by `getSnapshot()`:
  - `activeCueId`: `string | null` (the currently active/playing cue button, highlighted in UI)
  - `fadingOutCueIds`: `string[]` (cues currently ramping down during fade-out or crossfade)
  - `ceilingVideoId`: `string` (`"idle"` whenever `activeCueId === null`, otherwise `activeCueId`!)
  - `fadeDurationMs`: `number` (clamped `100..5000`)
  - `startedAtMs`: `number | null`
  - `transitionSeq`: monotonically incrementing integer so projector receivers can deduplicate events.
- Core transition methods (each returns a structured command descriptor AND notifies `.subscribe(listener)` listeners):
  1. `triggerCue(cueId)`:
     - Validates `cueId` exists in `CUE_BY_ID` (throws `Error` on unknown `cueId`).
     - **Case A — Currently idle (`activeCueId === null`)**:
       Sets `activeCueId = cueId`, `ceilingVideoId = cueId`, `startedAtMs = nowFn()`.
       Returns `{ type: "START", cueId, fadeOutCueId: null, ceilingVideoId: cueId, fadeDurationMs }`.
     - **Case B — Second click on the SAME active cue (`activeCueId === cueId`)**:
       Moves `cueId` into `fadingOutCueIds`, sets `activeCueId = null`, sets `ceilingVideoId = "idle"`, `startedAtMs = null`.
       Returns `{ type: "FADE_OUT_TO_IDLE", cueId: null, fadeOutCueId: cueId, ceilingVideoId: "idle", fadeDurationMs }`.
     - **Case C — Click on a DIFFERENT cue while `prevCueId` is active (`activeCueId !== cueId`)**:
       Moves `prevCueId` into `fadingOutCueIds` (removing `cueId` from `fadingOutCueIds` if it was mid-fade!), sets `activeCueId = cueId`, sets `ceilingVideoId = cueId`, `startedAtMs = nowFn()`.
       Returns `{ type: "CROSSFADE", cueId, fadeOutCueId: prevCueId, ceilingVideoId: cueId, fadeDurationMs }`.
  2. `notifyFadeCompleted(cueId)`: removes `cueId` from `fadingOutCueIds` and notifies listeners.
  3. `notifyTrackEnded(cueId)`: if `activeCueId === cueId`, sets `activeCueId = null`, `ceilingVideoId = "idle"`, `startedAtMs = null`, emits `{ type: "NATURAL_END_TO_IDLE", cueId: null, endedCueId: cueId, ceilingVideoId: "idle", fadeDurationMs }` (if `activeCueId !== cueId`, removes from `fadingOutCueIds` and returns `{ type: "IGNORED_STALE_END", endedCueId: cueId }`).
  4. `stopAll()`: if `activeCueId` is set, behaves like fading out active cue to `"idle"` (`type: "PANIC_FADE_ALL"`).
  5. `setFadeDurationMs(ms)`: updates clamped `100..5000` fade duration.

### 3. `server.mjs` (Zero-Dependency Node.js HTTP + Media Range + SSE Sync Server)
- Export `createChgkServer({ rootDir, publicDir, mediaDir } = {})` returning `{ server, scanMediaCatalog, getSyncState, close }` so tests can spin up isolated servers on port `0` with temporary `mediaDir` folders!
- When executed directly (`import.meta.url` matches `process.argv[1]`), listen on `Number(process.env.PORT) || 3000` (`0.0.0.0`) and print clear Russian startup instructions (`Пульт оператора: http://localhost:3000`, `Экран проектора: http://localhost:3000/projector.html`, LAN IP addresses for OBS/remote access).
- Endpoints:
  - `GET /api/media`: Dynamically scans `media/audio/` (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.opus`) and `media/video/` (`.mp4`, `.webm`, `.mov`, `.m4v`), plus optional `media/manifest.json` overrides. Matches files whose basename (without extension) equals `<cue.id>` (case-insensitive, also matching prefixes like `<cue.id>-*` or `<NN>_<cue.id>.*`!). Matches `idle.<ext>` in `media/video/` for `idleVideoUrl`. Returns JSON `{ cues: { [id]: { audioUrl: string|null, videoUrl: string|null, audioFile: string|null, videoFile: string|null } }, idleVideoUrl: string|null, idleVideoFile: string|null, counts: { audioFound, videoFound, totalCues } }`.
  - `GET /media/audio/:file` & `GET /media/video/:file`: Strict path-traversal guard (`path.resolve` must stay strictly inside `mediaDir`, returning `403` otherwise). Supports full **HTTP `206 Partial Content`** when `Range: bytes=start-end` header is sent (returning `416 Range Not Satisfiable` on invalid ranges, `200 OK` when no `Range` header is sent, `HEAD` method support, and accurate MIME types).
  - `GET /api/events`: Server-Sent Events (`text/event-stream`, `Cache-Control: no-cache`) pushing `event: sync` with current shared show state immediately on connect and whenever `POST /api/sync` arrives, plus comment keepalive every 15s.
  - `POST /api/sync`: Accepts JSON state update (<32 KB) from the operator console (current `ceilingVideoId`, `activeCueId`, `transition`, `fadeDurationMs`, `masterVolume`, `score`), stores latest snapshot, broadcasts to all connected SSE clients, and returns `{ ok: true, clients: count }`.
  - Static files from `public/`: `/` -> `public/index.html`, `/projector` -> `public/projector.html`, proper `Content-Type` (`text/html; charset=utf-8`, `text/javascript; charset=utf-8`, `text/css; charset=utf-8`, `image/svg+xml`, etc.), `404` JSON/text when missing.

### 4. `start-windows.bat` & `media/README.md` & `media/audio/.gitkeep` & `media/video/.gitkeep`
- `start-windows.bat`: Windows batch launcher (`chcp 65001`, checks `node -v`, starts `node server.mjs`, opens `http://localhost:3000` in Chrome or default browser).
- `media/README.md`: Clear Russian guide listing every cue ID (`intro_queen`, `zarathustra`, ..., `minute_60`, `blitz_20`, `black_box`, ..., `idle`) and supported extensions so the operator can simply drop files into `media/audio/` and `media/video/`.

### 5. `tests/core.test.mjs`
Thorough `node:test` + `node:assert/strict` suite covering:
- Catalog integrity (all 5 categories, all 24 cues, unique IDs & hotkeys, exact 0/50/60s and 0/15/20s timer beeps).
- `TransitionController` state transitions: idle->start, second-click same button -> `FADE_OUT_TO_IDLE` & ceiling back to `"idle"`, click different button -> `CROSSFADE` & ceiling to new cue, rapid re-click of a fading cue, stale `notifyTrackEnded` ignored vs active `notifyTrackEnded` returning ceiling to `"idle"`, `stopAll()`.
- `server.mjs`: `/api/media` auto-discovery with temporary `.mp3`/`.mp4` files (exact match + numbered prefix match + `idle.mp4`), HTTP `200` full stream, HTTP `206` `Range: bytes=4-11` partial slice verification, HTTP `416` invalid range, path traversal rejection (`403`/`400`), and real-time `POST /api/sync` -> `GET /api/events` SSE delivery.
