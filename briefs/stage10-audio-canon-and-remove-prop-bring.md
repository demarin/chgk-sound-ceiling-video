# Stage 10: Remove `prop_bring` («Вынос предмета») and Bind All 22 Canonical Audio Tracks in `media/manifest.json`

## Objective

1. **Remove `prop_bring` («Вынос предмета»)** completely across the catalog, Web Audio synth presets, procedural ceiling video generator, manifest, documentation, and test suite (the live game uses only «Чёрный ящик», so «Вынос предмета» must not clutter the «Ход раунда» deck).
   - Total cues change from `23` to **`22`** (`[3, 5, 7, 3, 4]` across `opening`, `gameplay`, `answers`, `specials`, `finale`).
   - Total ceiling videos change from `24` to **`23`** (`idle` + `22` cues).
2. **Bind real canonical ChGK MP3 tracks to all remaining previously unmapped buttons** in `media/manifest.json` (achieving **22 / 22** audio-mapped cues — zero synth stubs remaining):
   - `intro_queen` («Что наша жизнь? Игра!», hotkey `Q`): `"audio": "intro_modern_2013_logo.mp3"` (user's selected 3rd Aria Germana intro variant). Update subtitle in `public/js/catalog.js` to `"Ария Германа · Заставка (2013)"` (or keep clear descriptive subtitle `"Ария Германа / Заставка"`).
   - `team_present` («Представление команды», hotkey `T`): `"audio": "team_present_hooked_on_swing_in_the_mood.mp3"` (*The Kings of Swing Orchestra — Hooked on Swing / In the Mood*). Update subtitle in `public/js/catalog.js` to `"Hooked on Swing / In the Mood"`.
   - `sector_superblitz` («Сектор Суперблиц / Блиц», hotkey `S`): `"audio": "glenn_miller_in_the_mood.mp3"` (classic *Glenn Miller — In the Mood*, used in TV ChGK when Superblitz/Blitz is announced and players leave the table). Update subtitle in `public/js/catalog.js` to `"Glenn Miller — In the Mood"`.
   - `music_pause` («Музыкальная пауза», hotkey `U`): `"audio": "set_the_night_alight_kpm.mp3"` (modern First Channel TV ChGK big-band pause bumper *Colin Sheen / KPM — Set the Night Alight*, while retaining `holdVideoOnEnd: true` so the ceiling video loops continuously after the track finishes). Update subtitle in `public/js/catalog.js` to `"KPM — Set the Night Alight"`.
   - `credits_macabre` («Финальные титры», hotkey `D`): `"audio": "chgk2_end.mp3"` (*Ekseption — Dance Macabre*, Camille Saint-Saëns).

---

## Required File Changes

### 1. `public/js/catalog.js`
- Delete the `prop_bring` cue definition (`id: "prop_bring"`, hotkey `"KeyP"`).
- Update subtitles for clarity on the operator console:
  - `team_present`: `subtitle: "Hooked on Swing / In the Mood"`
  - `sector_superblitz`: `subtitle: "Glenn Miller — In the Mood"`
  - `music_pause`: `subtitle: "KPM — Set the Night Alight"` (ensure `holdVideoOnEnd: true` remains set!)
- Verify `CUES.length === 22` and category distribution is `[3, 5, 7, 3, 4]`.

### 2. `public/js/audio-engine.js`
- Delete `prop_bring(ctx, destination, cue, startTime)` from `SYNTH_PRESETS` so `Object.keys(SYNTH_PRESETS)` continues to match `CUES` 1-to-1 (`22` presets).

### 3. `media/manifest.json`
- Remove `"prop_bring"`.
- Ensure all `22` cues have BOTH `"audio"` and `"video"` mapped:
  ```json
  {
    "idleVideo": "idle.mp4",
    "cues": {
      "intro_queen": { "audio": "intro_modern_2013_logo.mp3", "video": "intro_queen.mp4" },
      "zarathustra": { "audio": "meeting.mp3", "video": "zarathustra.mp4" },
      "team_present": { "audio": "team_present_hooked_on_swing_in_the_mood.mp3", "video": "team_present.mp4" },
      "volchok": { "audio": "volchok лошадь.mp3", "video": "volchok.mp4" },
      "gong": { "audio": "chgk2_gong.mp3", "video": "gong.mp4" },
      "minute_60": { "audio": "02 ЧГК Beep.mp3", "video": "minute_60.mp4" },
      "blitz_20": { "audio": "20 секунд начало отсчета.mp3", "video": "blitz_20.mp4" },
      "black_box": { "audio": "yashik.mp3", "video": "black_box.mp4" },
      "correct_1": { "audio": "pause1.mp3", "video": "correct_1.mp4" },
      "correct_2": { "audio": "pause3.mp3", "video": "correct_2.mp4" },
      "correct_3": { "audio": "correct3_sing_sing_sing_L_Prima.mp3", "video": "correct_3.mp4" },
      "correct_4": { "audio": "correct_alt_pause6.mp3", "video": "correct_4.mp4" },
      "wrong_1": { "audio": "неправильный саксофон.mp3", "video": "wrong_1.mp4" },
      "wrong_2": { "audio": "неправильный ответ тромбон.mp3", "video": "wrong_2.mp4" },
      "wrong_3": { "audio": "неправильный с пианино.mp3", "video": "wrong_3.mp4" },
      "sector_superblitz": { "audio": "glenn_miller_in_the_mood.mp3", "video": "sector_superblitz.mp4" },
      "tea_pause": { "audio": "chajnaja-pauza.mp3", "video": "tea_pause.mp4" },
      "music_pause": { "audio": "set_the_night_alight_kpm.mp3", "video": "music_pause.mp4" },
      "win_znatoki": { "audio": "chgk2_end.mp3", "video": "win_znatoki.mp4" },
      "win_viewers": { "audio": "ending.mp3", "video": "win_viewers.mp4" },
      "crystal_owl": { "audio": "chgk2_owl.mp3", "video": "crystal_owl.mp4" },
      "credits_macabre": { "audio": "chgk2_end.mp3", "video": "credits_macabre.mp4" }
    }
  }
  ```

### 4. `scripts/generate_ceiling_videos.py`
- Remove `shader_prop_bring` and remove `("prop_bring", 10.0, shader_prop_bring)` from `VIDEO_SPECS` so `VIDEO_SPECS` has `23` entries (`idle` + `22` cues) matching `["idle", ...CUES.map((c) => c.id)]`.

### 5. `README.md` & `media/README.md`
- Update counts from `23` cues / `24` videos to `22` cues / `23` videos and remove the `prop_bring` row in `media/README.md`.

### 6. `tests/core.test.mjs` & `tests/ui-integration.test.mjs`
- Update `tests/core.test.mjs`:
  - `CUES.length` and `CUE_BY_ID.size`: `23` -> `22`.
  - Category counts: `[3, 6, 7, 3, 4]` -> `[3, 5, 7, 3, 4]`, sum `22`.
  - Assert `CUE_BY_ID.has("prop_bring") === false` and `getCueById("prop_bring") === null`.
  - Update `totalCues` assertions: `23` -> `22`, `videoFound`: `23` -> `22`.
  - Update manifest test (`wires repository media/manifest.json...`): all `22` cues in `CUES` now have mapped audio tracks (`audioMappedEntries.length === 22`, matching `new Set(CUES.map((c) => c.id))`), and verify every mapped audio & video file resolves cleanly via `scanMediaCatalog()` (`catalog.counts.audioFound === 22`, `catalog.counts.videoFound === 22`).
  - Update `Ceiling Video Generator` test: `report.count` `24` -> `23`.
- Update `tests/ui-integration.test.mjs`:
  - `CUES.length` and `CUE_BY_ID.size`: `23` -> `22`, `SYNTH_PRESETS` count `22`, and assert `"prop_bring" in SYNTH_PRESETS === false`.
