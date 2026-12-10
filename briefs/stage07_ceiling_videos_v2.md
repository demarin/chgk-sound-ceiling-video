# Wave 7 Brief — Upgrade Ceiling Video Generator to v2 Diverse Physics & Edge-Zero Tests (`stage07-ceiling-videos-v2`)

## Goal
Upgrade `scripts/generate_ceiling_videos.py` to v2 (designed for an ambient-lit white ceiling with soft organic edge feathering, zero rectangular frame borders, concentric circles restricted exclusively to `idle.mp4`, and 23 distinct non-concentric physical effects across all game buttons), and add automated border-zero & v2 generator contract assertions to `tests/core.test.mjs`.

## Exact Changes Required

1. **`scripts/generate_ceiling_videos.py`**:
   - Replace `scripts/generate_ceiling_videos.py` with the verified v2 generator from `/data/data/com.termux/files/home/.gemini/antigravity-cli/brain/fde23316-f52a-4f8a-a240-7682596a842e/scratch/generate_ceiling_videos_v2.py` (preserving mode `0755`, `chmod +x`).
2. **`media/README.md`**:
   - Update the video generator description section to document the v2 diverse visual physics (`idle` concentric rosette rings, `volchok` spotlight pointer + comet tail, `gong` radial spokes & embers, `minute_60`/`blitz_20` liquid water caustics + closing amber walls, `black_box` rotating silver square in smoke, `correct_1..4` Aurora / Bokeh fountain / Big-band spotlights / Meteor shower, `wrong_1..3` Storm lightning / Embers / Noir slats, `win_znatoki` Fireworks, `win_viewers` Nocturnal rain & bokeh, `crystal_owl` Phantom crystal chandelier sun-bunnies) and the soft organic margin feathering for white ceilings without projection mapping.
3. **`tests/core.test.mjs`**:
   - Add a fast deterministic test invoking `python3` inline importing `scripts/generate_ceiling_videos.py` (`GridGeometry(160, 90)` and `VIDEO_SPECS`) verifying:
     a) `VIDEO_SPECS` has exact 24 entries matching `"idle"` + all 23 cue IDs in `CUES`;
     b) For every single one of the 24 shaders evaluated at `tau=0.35, t=18.0`, `grid.to_rgb24(...)` produces non-zero high-contrast interior peak luminance (`max >= 160`) AND **exact `0` (`#000000`) on all 4 outer borders of the 16:9 frame** (`top row == 0`, `bottom row == 0`, `left column == 0`, `right column == 0`), proving zero rectangular projector frame leak!
   - Pass `node --test` with 0 errors.
