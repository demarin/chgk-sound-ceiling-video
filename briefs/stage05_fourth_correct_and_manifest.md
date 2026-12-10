# Wave 5 Brief — Add 4th Correct Answer Cue (`correct_4`) & Wire `media/manifest.json` (`stage05-fourth-correct-and-manifest`)

## Goal
1. Add the user-approved 4th correct-answer cue (`correct_4`) to `public/js/catalog.js` and `public/js/audio-engine.js`, updating cue subtitles to reflect the exact verified tracks in the user's collection.
2. Create `media/manifest.json` mapping all 17 confirmed MP3 files in `media/audio/` to their exact cue IDs.
3. Update `media/README.md` and automated tests (`tests/core.test.mjs`, `tests/ui-integration.test.mjs`) for the 23-cue catalog and verify 100% pass with `node --test`.

## Exact Changes Required

### 1. `public/js/catalog.js`
- Update subtitles of existing cues to accurately reflect the confirmed tracks:
  - `correct_1`: subtitle `"Gershwin — Rhapsody in Blue (Пауза 1)"`, hotkey `"Digit1"`, hotkeyLabel `"1"`
  - `correct_2`: subtitle `"Max Greger — Keep Swinging Max (Пауза 3)"`, hotkey `"Digit2"`, hotkeyLabel `"2"`
  - `correct_3`: subtitle `"Louis Prima — Sing, Sing, Sing"`, hotkey `"Digit3"`, hotkeyLabel `"3"`
  - Add **`correct_4`** immediately after `correct_3` in `"answers"` category:
    - `id: "correct_4"`
    - `category: "answers"`
    - `title: "Правильный ответ №4"`
    - `subtitle: "Свинг-отбивка клуба (Пауза 6)"`
    - `hotkey: "Digit4"`, `hotkeyLabel: "4"`
    - `variant: "correct"`
    - `durationSec: 14`
    - `visualPreset: "correct"`
  - Shift hotkeys of `wrong_1`, `wrong_2`, `wrong_3` cleanly so there are zero hotkey collisions:
    - `wrong_1`: subtitle `"Bugle Call Rag — саксофон"`, `hotkey: "Digit5"`, `hotkeyLabel: "5"`
    - `wrong_2`: subtitle `"Тромбон — неверный ответ"`, `hotkey: "Digit6"`, `hotkeyLabel: "6"`
    - `wrong_3`: subtitle `"Ellington — с пианино"`, `hotkey: "Digit7"`, `hotkeyLabel: "7"`
- Total cues in `CUES`: `23` (`CUE_BY_ID.size === 23`), all with unique IDs and unique hotkeys.

### 2. `public/js/audio-engine.js`
- Add `correct_4(ctx, destination, cue, startTime)` to `SYNTH_PRESETS` (an upbeat major big-band swing brass progression distinct from `correct_1..3`, returning `{ nodes, stopAtSec }`), keeping 1-to-1 parity between `CUES` and `SYNTH_PRESETS`.

### 3. `media/manifest.json`
Create valid UTF-8 JSON mapping the user's confirmed files in `media/audio/`:
```json
{
  "cues": {
    "zarathustra": { "audio": "meeting.mp3" },
    "volchok": { "audio": "volchok лошадь.mp3" },
    "gong": { "audio": "chgk2_gong.mp3" },
    "minute_60": { "audio": "02 ЧГК Beep.mp3" },
    "blitz_20": { "audio": "20 секунд начало отсчета.mp3" },
    "black_box": { "audio": "yashik.mp3" },
    "tea_pause": { "audio": "chajnaja-pauza.mp3" },
    "correct_1": { "audio": "pause1.mp3" },
    "correct_2": { "audio": "pause3.mp3" },
    "correct_3": { "audio": "correct3_sing_sing_sing_L_Prima.mp3" },
    "correct_4": { "audio": "correct_alt_pause6.mp3" },
    "wrong_1": { "audio": "неправильный саксофон.mp3" },
    "wrong_2": { "audio": "неправильный ответ тромбон.mp3" },
    "wrong_3": { "audio": "неправильный с пианино.mp3" },
    "win_znatoki": { "audio": "chgk2_end.mp3" },
    "win_viewers": { "audio": "ending.mp3" },
    "crystal_owl": { "audio": "chgk2_owl.mp3" }
  }
}
```

### 4. `media/README.md` & Tests (`tests/core.test.mjs`, `tests/ui-integration.test.mjs`)
- Update `media/README.md` table and cue count (`23`).
- Update cue count assertions in `tests/core.test.mjs` and `tests/ui-integration.test.mjs` from `22` to `23` and add an assertion verifying that `createChgkServer()` against the repository's real `media/` directory resolves the mapped files via `media/manifest.json` cleanly when present (without hardcoding dependency on untracked `.mp3` files inside isolated temp-dir unit tests!).
