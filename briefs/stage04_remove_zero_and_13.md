# Wave 4 Brief — Remove «Сектор Зеро» and «13-й сектор» (`stage04-remove-zero-and-13`)

## Goal
In the game format conducted by the user, **«Сектор Зеро» (`sector_zero`)** and **«13-й сектор» (`sector_13`)** do not exist and must be completely removed from the operator console, cue catalog, synth fallback map, documentation, and test suites (reducing the cue catalog cleanly from 24 cues to 22 cues).

## Exact Changes Required

1. **`public/js/catalog.js`**:
   - Remove the `sector_zero` and `sector_13` cue definitions from `CUES` (in category `"specials"`).
   - Keep the remaining 3 cues in `"specials"`: `sector_superblitz` («Сектор Суперблиц / Блиц»), `tea_pause` («Чайная пауза»), and `music_pause` («Музыкальная пауза»).
   - `CUES.length` becomes `22` (`CUE_BY_ID.size === 22`).
2. **`public/js/audio-engine.js`**:
   - Remove `sector_zero` and `sector_13` entries from `SYNTH_PRESETS` so `Object.keys(SYNTH_PRESETS)` matches the exact 22 cues 1-to-1 with zero dead code.
3. **`media/README.md`**:
   - Remove `sector_zero` and `sector_13` rows from the cues table and update total count references from `24` to `22`.
4. **`tests/core.test.mjs` & `tests/ui-integration.test.mjs` (& `tests/display-and-obs.test.mjs` if referenced)**:
   - Update cue count assertions from `24` to `22` and ensure explicitly that `CUE_BY_ID.has("sector_zero") === false` and `CUE_BY_ID.has("sector_13") === false`.
   - Pass `node --test` with 0 errors.
