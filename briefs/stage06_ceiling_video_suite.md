# Wave 6 Brief — Procedural Ceiling Video Generator & Full 24-Video Manifest Binding (`stage06-ceiling-video-suite`)

## Goal
Integrate the verified FullHD (`1920x1080 @ 30fps`, H.264 `yuv420p`) procedural ceiling projection video generator into the repository (`scripts/generate_ceiling_videos.py`), expose `npm run generate:videos` in `package.json`, bind all 23 cue video effects (`<cue.id>.mp4`) plus `"idleVideo": "idle.mp4"` explicitly in `media/manifest.json`, update `media/README.md`, and verify end-to-end resolution & HTTP `206 Partial Content` streaming via `node --test`.

## Exact Changes Required

### 1. `scripts/generate_ceiling_videos.py`
- Copy the verified generator script from `/data/data/com.termux/files/home/.gemini/antigravity-cli/brain/fde23316-f52a-4f8a-a240-7682596a842e/scratch/generate_ceiling_videos.py` into `scripts/generate_ceiling_videos.py` (mode `0755`, `chmod +x`), setting its default `--out-dir` dynamically relative to `Path(__file__).resolve().parent.parent / "media" / "video"` so it works portably on Windows, macOS, Linux, and Termux!

### 2. `package.json`
- Add `"generate:videos": "python3 scripts/generate_ceiling_videos.py"` to `"scripts"` (preserving `"start"` and `"test"` and zero dependencies).

### 3. `media/manifest.json`
- Set `"idleVideo": "idle.mp4"`.
- Ensure **every single one of the 23 cues** in `CUES` has `"video": "<cue.id>.mp4"` in `"cues"`, while preserving all 17 existing `"audio"` mappings untouched!
  Specifically:
  - Cues with both audio & video (17): `zarathustra`, `volchok`, `gong`, `minute_60`, `blitz_20`, `black_box`, `tea_pause`, `correct_1`, `correct_2`, `correct_3`, `correct_4`, `wrong_1`, `wrong_2`, `wrong_3`, `win_znatoki`, `win_viewers`, `crystal_owl`.
  - Cues with video (and synth audio until MP3 is chosen) (6): `intro_queen`, `team_present`, `prop_bring`, `sector_superblitz`, `music_pause`, `credits_macabre`.

### 4. `media/README.md` & `tests/core.test.mjs`
- Document `npm run generate:videos` (`scripts/generate_ceiling_videos.py`) in `media/README.md`.
- Add/update tests in `tests/core.test.mjs` verifying:
  1. `media/manifest.json` is valid JSON, sets `"idleVideo": "idle.mp4"`, and defines `"video": "<cue.id>.mp4"` for all 23 cues in `CUES` plus `"audio"` for all 17 mapped audio tracks.
  2. When all 24 `.mp4` files are present in `media/video/` (or in a temp test directory populated with the 24 filenames), `GET /api/media` resolves `idleVideoUrl === "/media/video/idle.mp4"`, `counts.hasIdleVideo === true`, and `counts.videoFound === 23` across every single button!
