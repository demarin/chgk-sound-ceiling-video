#!/usr/bin/env python3
"""
Procedural Ceiling Projection Video Suite Generator v4 (Native 1920x1080 HQ · Chromaticity-Preserving)
for TV «Что? Где? Когда?».

Optical & Artistic Architecture (v4):
  1. Zero Blown-Out White Patches: Hue/saturation-preserving max-norm filmic roll-off
     `M_out = 0.94 * M / sqrt(0.52 + M^2)` scales RGB channels proportionally so beam
     intersections and dense particles preserve rich velvety color gradients and never
     hard-clip into flat `#FFFFFF` projector burn blobs.
  2. True Native 1920x1080 Evaluation (Zero Upscaling, H.264 CRF 16).
  3. Field-Refined Visual Choreography:
     - `idle` (24s): Wider elliptical reach, 1.5x slower calm waves, sharp ring edges at the
       central plaster rosette progressively softening/blurring outward into gradient mist,
       and smooth non-green complementary palette morphing (Teal-Orange -> Cobalt-Gold ->
       Amethyst-Peach).
     - `volchok` (10s): Concentric staggered circular arc-bands (starting at varied angles
       around the circle with balanced radial symmetry) revolving clockwise at uniform speed
       with long smoothly-fading golden-amber trails (zero straight beam, zero random flyers).
     - `black_box` (10s): Larger outer frame + 3 nested rotating/counter-rotating rounded SDF
       squares, all three rendered with metallic rims and volumetric aura mist.
     - `correct_3` (10s): Collimated sky-tracker searchlights sweeping across the sky dome from
       horizon batteries with physical beam divergence and zero white intersection hotspots.
     - `correct_4` (12s): 2x slower calm drift, varied individual flight angles, and natural
       bokeh/star-mote/symmetric-spindle morphologies (zero uniform 3-dot tadpole tails).
     - `wrong_1` (10s): Jagged storm lightning rifts that split open into two diverging
       wormhole/portal lips before dissolving smoothly into brooding clouds.
     - `wrong_3` (12s): Multi-angle organic noir twilight ribbons + varied drifting dust motes.
     - `intro_queen` (14s): Wide velvety violet nebula gradient, full 0..100% star fade-in/out,
       and 4 subtle shooting stars gliding across different sky regions.
     - `tea_pause` (20s): Extended liquid-silk flow with smooth complementary color transitions
       (amber/teal, coral/sapphire, amethyst/jade-mint, copper/turquoise).
     - `music_pause` (16s): Multi-angle organically domain-warped flowing concert veil ribbons.
     - `win_znatoki` (12s): Rotating crown beams that independently fade out and bloom back in
       for epic shimmer + 8-burst multi-color harmonious fireworks palette.
     - `win_viewers` (14s): Slowly drifting background city bokeh + varied foreground droplets
       and wisps (varied counts and individual wind angles).
"""

import argparse
import atexit
from concurrent.futures import ProcessPoolExecutor, as_completed
import ctypes
import gc
import math
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np

TAU = 2.0 * math.pi

_C_KERNEL_SOURCE = r"""
#include <math.h>
#include <stdint.h>

#define INV_TAU 0.15915494309189535f
#define TAU_F   6.28318530717958648f
#define HALF_PI 1.57079632679489662f
#define B_COEF  1.27323954473516268f
#define C_COEF -0.40528473456935109f

static inline float fast_sinf(float x) {
    float k = nearbyintf(x * INV_TAU);
    float r = x - k * TAU_F;
    float y = B_COEF * r + C_COEF * r * fabsf(r);
    return 0.225f * (y * fabsf(y) - y) + y;
}

static inline float fast_cosf(float x) {
    return fast_sinf(x + HALF_PI);
}

// Chromaticity-preserving max-norm filmic roll-off: preserves R:G:B hue & saturation at all intensities,
// completely preventing blown-out flat white (#FFFFFF) hotspots on beam intersections!
void tone_map_to_rgb24(
    const float* __restrict__ rgb_in,
    const float* __restrict__ p_mask,
    const float* __restrict__ dither_row,
    uint8_t* __restrict__ out_u8,
    int H,
    int W,
    int frame_idx
) {
    const int shift = (frame_idx * 11) % W;
    for (int y = 0; y < H; ++y) {
        uint8_t* out_row = out_u8 + (size_t)y * W * 3;
        if (y < 2 || y >= H - 2) {
            for (int i = 0; i < W * 3; ++i) out_row[i] = 0;
            continue;
        }
        const float* in_row = rgb_in + (size_t)y * W * 3;
        const float* pm_row = p_mask + (size_t)y * W;
        const float y_flip = ((y + frame_idx) & 1) ? -1.0f : 1.0f;

        for (int x = 0; x < W; ++x) {
            uint8_t* px_out = out_row + x * 3;
            if (x < 2 || x >= W - 2) {
                px_out[0] = 0; px_out[1] = 0; px_out[2] = 0;
                continue;
            }
            const float pm = pm_row[x];
            if (pm <= 0.0f) {
                px_out[0] = 0; px_out[1] = 0; px_out[2] = 0;
                continue;
            }
            const float* px_in = in_row + x * 3;
            float r = px_in[0] > 0.0f ? px_in[0] : 0.0f;
            float g = px_in[1] > 0.0f ? px_in[1] : 0.0f;
            float b = px_in[2] > 0.0f ? px_in[2] : 0.0f;

            float m = r > g ? r : g;
            if (b > m) m = b;

            if (m <= 0.0005f) {
                px_out[0] = 0; px_out[1] = 0; px_out[2] = 0;
                continue;
            }

            // Hue-preserving peak compression: asymptote 0.945 -> rich color, zero flat white burn!
            const float m_toned = (0.945f * m) / sqrtf(0.52f + m * m);
            const float scale = (m_toned / m) * pm;

            int dx = x + shift;
            if (dx >= W) dx -= W;
            const float* dith = dither_row + dx * 3;

            const float ch[3] = { r * scale, g * scale, b * scale };
            for (int c = 0; c < 3; ++c) {
                if (ch[c] <= 0.0022f) {
                    px_out[c] = 0;
                } else {
                    float d = ch[c] + dith[c] * y_flip;
                    if (d < 0.0f) d = 0.0f;
                    if (d > 0.965f) d = 0.965f;
                    px_out[c] = (uint8_t)(d * 255.0f + 0.5f);
                }
            }
        }
    }
}

void water_caustic_network_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    float* __restrict__ out_2d,
    int H,
    int W,
    float t,
    float scale
) {
    float cos_sx_85[4096];
    float cos_sx_64[4096];
    float sx_arr[4096];
    for (int x = 0; x < W; ++x) {
        float sx = x_1d[x] * scale;
        sx_arr[x] = sx;
        cos_sx_85[x] = 0.50f * fast_cosf(sx * 0.85f - t * 0.42f);
        cos_sx_64[x] = 0.95f * fast_cosf(sx * 0.64f - t * 0.48f);
    }

    for (int y = 0; y < H; ++y) {
        const float sy = y_1d[y] * scale;
        const float wy_base = sy + 0.50f * fast_sinf(sy * 0.90f + t * 0.38f);
        const float wx_yterm = 0.95f * fast_sinf(sy * 0.68f + t * 0.55f);
        float* row = out_2d + (size_t)y * W;

        for (int x = 0; x < W; ++x) {
            const float wx = sx_arr[x] + wx_yterm + cos_sx_85[x];
            const float wy = wy_base + cos_sx_64[x];

            const float w1 = fabsf(fast_sinf(wx * 0.88f + wy * 0.41f + t * 0.85f));
            const float w2 = fabsf(fast_sinf(wx * -0.48f + wy * 0.86f - t * 0.72f));
            const float w3 = fabsf(fast_sinf((wx * 0.65f - wy * 0.75f) * 1.08f + t * 0.60f + 0.5f * fast_sinf(wx * 0.5f)));

            const float om1 = 1.0f - w1;
            const float om2 = 1.0f - w2;
            const float om3 = 1.0f - w3;

            const float om1_2 = om1 * om1;
            const float om2_2 = om2 * om2;
            const float om3_2 = om3 * om3;

            const float ridge1 = om1_2 * om1_2;
            const float ridge2 = om2_2 * om2_2;
            const float ridge3 = om3_2 * om3_2 * sqrtf(om3 > 0.0f ? om3 : 0.0f);

            const float nodes = (ridge1 * ridge2 + ridge2 * ridge3) * 1.5f;
            float val = 0.52f * ridge1 + 0.52f * ridge2 + 0.42f * ridge3 + nodes;
            if (val < 0.0f) val = 0.0f;
            if (val > 1.65f) val = 1.65f;
            row[x] = val;
        }
    }
}

void fbm_clouds_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    float* __restrict__ out_2d,
    int H,
    int W,
    float scale,
    float t_a,
    float t_b
) {
    float s1x[4096], s2x_s[4096], s2x_c[4096], c2x_s[4096], c2x_c[4096];
    float s3x_s[4096], s3x_c[4096], c3x_s[4096], c3x_c[4096];

    for (int x = 0; x < W; ++x) {
        const float sx = x_1d[x] * scale;
        s1x[x] = fast_sinf(sx * 2.1f + t_a);

        const float a2 = sx * (0.8f * 4.3f) - t_a * 2.0f;
        s2x_s[x] = fast_sinf(a2);
        s2x_c[x] = fast_cosf(a2);

        const float b2 = -sx * (0.6f * 4.1f) + t_b;
        c2x_c[x] = fast_cosf(b2);
        c2x_s[x] = fast_sinf(b2);

        const float a3 = sx * (0.6f * 7.7f) + t_b * 2.0f;
        s3x_s[x] = fast_sinf(a3);
        s3x_c[x] = fast_cosf(a3);

        const float b3 = sx * (0.8f * 7.3f) - t_a;
        c3x_c[x] = fast_cosf(b3);
        c3x_s[x] = fast_sinf(b3);
    }

    for (int y = 0; y < H; ++y) {
        const float sy = y_1d[y] * scale;
        const float c1y = fast_cosf(sy * 2.3f - t_b);

        const float ay2 = sy * (0.6f * 4.3f);
        const float say2 = fast_sinf(ay2), cay2 = fast_cosf(ay2);

        const float by2 = sy * (0.8f * 4.1f);
        const float sby2 = fast_sinf(by2), cby2 = fast_cosf(by2);

        const float ay3 = -sy * (0.8f * 7.7f);
        const float say3 = fast_sinf(ay3), cay3 = fast_cosf(ay3);

        const float by3 = sy * (0.6f * 7.3f);
        const float sby3 = fast_sinf(by3), cby3 = fast_cosf(by3);

        float* row = out_2d + (size_t)y * W;
        for (int x = 0; x < W; ++x) {
            const float n1 = s1x[x] * c1y;
            const float sin2 = s2x_s[x] * cay2 + s2x_c[x] * say2;
            const float cos2 = c2x_c[x] * cby2 - c2x_s[x] * sby2;
            const float n2 = sin2 * cos2;

            const float sin3 = s3x_s[x] * cay3 + s3x_c[x] * say3;
            const float cos3 = c3x_c[x] * cby3 - c3x_s[x] * sby3;
            const float n3 = sin3 * cos3;

            float val = 0.5f + 0.5f * (0.50f * n1 + 0.32f * n2 + 0.18f * n3);
            if (val < 0.0f) val = 0.0f;
            if (val > 1.0f) val = 1.0f;
            row[x] = val;
        }
    }
}

void beam_fan_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    float* __restrict__ out_2d,
    int H,
    int W,
    float ox,
    float oy,
    float aim_angle,
    float width_rad,
    float reach
) {
    const float ux = cosf(aim_angle);
    const float uy = sinf(aim_angle);
    const float inv_w2 = 1.0f / (width_rad * width_rad);
    const float inv_reach = 1.0f / reach;

    for (int y = 0; y < H; ++y) {
        const float dy = y_1d[y] - oy;
        const float dy2 = dy * dy;
        float* row = out_2d + (size_t)y * W;

        for (int x = 0; x < W; ++x) {
            const float dx = x_1d[x] - ox;
            const float dist2 = dx * dx + dy2;
            const float dist = sqrtf(dist2) + 1e-4f;
            const float inv_d = 1.0f / dist;
            const float dot = (dx * ux + dy * uy) * inv_d;
            if (dot <= 0.15f) {
                row[x] = 0.0f;
                continue;
            }
            const float om_dot = 1.0f - dot;
            const float dang2 = 2.0f * om_dot + 0.333333f * om_dot * om_dot;
            const float arg = dang2 * inv_w2;
            if (arg > 9.5f) {
                row[x] = 0.0f;
                continue;
            }
            const float cone = expf(-arg);
            float t_sm = dist * (1.0f / 0.18f);
            if (t_sm > 1.0f) t_sm = 1.0f;
            const float sm = t_sm * t_sm * (3.0f - 2.0f * t_sm);
            row[x] = cone * expf(-dist * inv_reach) * sm;
        }
    }
}

// Physical collimated sky-searchlight beam with aperture radius `r0` + gradual divergence `div_k * along`
void sky_searchlight_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    float* __restrict__ out_2d,
    int H,
    int W,
    float ox,
    float oy,
    float aim_angle,
    float r0,
    float div_k,
    float reach
) {
    const float ux = cosf(aim_angle);
    const float uy = sinf(aim_angle);
    const float inv_reach = 1.0f / reach;

    for (int y = 0; y < H; ++y) {
        const float dy = y_1d[y] - oy;
        float* row = out_2d + (size_t)y * W;
        for (int x = 0; x < W; ++x) {
            const float dx = x_1d[x] - ox;
            const float along = dx * ux + dy * uy;
            if (along <= 0.0f) {
                row[x] = 0.0f;
                continue;
            }
            const float perp = dx * uy - dy * ux;
            const float w = r0 + div_k * along;
            const float arg = (perp * perp) / (w * w);
            if (arg > 9.5f) {
                row[x] = 0.0f;
                continue;
            }
            float t_sm = along * (1.0f / 0.22f);
            if (t_sm > 1.0f) t_sm = 1.0f;
            const float sm = t_sm * t_sm * (3.0f - 2.0f * t_sm);
            row[x] = expf(-arg) * expf(-along * inv_reach) * sm;
        }
    }
}
"""

_C_LIB: Optional[ctypes.CDLL] = None
_C_LIB_TRIED = False


def _get_c_lib() -> Optional[ctypes.CDLL]:
    global _C_LIB, _C_LIB_TRIED
    if _C_LIB_TRIED:
        return _C_LIB
    _C_LIB_TRIED = True

    compiler = shutil.which("clang") or shutil.which("gcc")
    if not compiler:
        return None

    cache_dir = Path(os.environ.get("TMPDIR") or tempfile.gettempdir()) / "chgk-ceiling-c-cache"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        cache_dir = Path(__file__).resolve().parent / "__pycache__"
        cache_dir.mkdir(parents=True, exist_ok=True)

    so_path = cache_dir / f"libchgk_v4_{os.getpid()}.so"
    c_path = cache_dir / f"chgk_v4_{os.getpid()}.c"
    try:
        c_path.write_text(_C_KERNEL_SOURCE, encoding="utf-8")
        cmd = [compiler, "-O3", "-ffast-math", "-shared", "-fPIC", str(c_path), "-lm", "-o", str(so_path)]
        res = subprocess.run(cmd, capture_output=True, timeout=20)
        if res.returncode == 0 and so_path.is_file():
            _C_LIB = ctypes.CDLL(str(so_path))
            atexit.register(lambda p=so_path: p.unlink(missing_ok=True))
    except Exception:
        _C_LIB = None
    finally:
        try:
            c_path.unlink(missing_ok=True)
        except OSError:
            pass
    return _C_LIB


def _smoothstep(edge0: float, edge1: float, x: np.ndarray | float) -> np.ndarray | float:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


class GridGeometry:
    """Precomputed 16:9 coordinates, wide organic ceiling feather masks, and BLAS/SIMD buffers."""

    def __init__(self, w: int = 1920, h: int = 1080) -> None:
        self.w = w
        self.h = h
        self.aspect = w / float(h)
        self.y_1d = np.ascontiguousarray(np.linspace(-1.0, 1.0, h, dtype=np.float32))
        self.x_1d = np.ascontiguousarray(np.linspace(-self.aspect, self.aspect, w, dtype=np.float32))

        y = self.y_1d[:, None]
        x = self.x_1d[None, :]
        self.x_row = x
        self.y_col = y
        self.x = np.broadcast_to(x, (h, w)).astype(np.float32)
        self.y = np.broadcast_to(y, (h, w)).astype(np.float32)

        self.r = np.sqrt(x * x + y * y).astype(np.float32)
        self.theta = np.arctan2(y, x).astype(np.float32)

        r2 = self.r * self.r
        self.ang_env = (r2 / (r2 + 0.035)).astype(np.float32)

        # 1a. Classic compact rosette circular mask (for accent glows near central rosette)
        self.rosette_mask = (1.0 - _smoothstep(0.36, 0.78, self.r)).astype(np.float32)
        self.rosette_mask = np.where(self.r < 0.78, self.rosette_mask, 0.0).astype(np.float32)

        # 1b. Expanded wide-oval mask for `idle.mp4` (reaches visibly across the ceiling in a lit room,
        # full plateau to rho=0.58, smooth luminous fade 0.58..0.98, exact 0.0 before frame bezel!)
        u_idle = self.x / 1.56
        v_idle = self.y / 0.91
        rho_idle = np.sqrt(u_idle * u_idle + v_idle * v_idle).astype(np.float32)
        idle_m = (1.0 - _smoothstep(0.56, 0.98, rho_idle)) ** 1.15
        self.idle_mask = np.ascontiguousarray(
            np.where(rho_idle < 0.985, idle_m, 0.0),
            dtype=np.float32,
        )
        # Spatially varying sharpness for `idle`: crisp distinct rings near center rosette (p~9.0)
        # progressively broadening and softening outward into a smooth atmospheric gradient (p~1.35)
        self.idle_sharpness = (1.35 + 7.80 * np.exp(-((self.r / 0.44) ** 1.35))).astype(np.float32)

        # 2. Wide full-ceiling organic feather mask (zero visible 16:9 projector rectangle!)
        u = self.x / 1.64
        v = self.y / 0.92
        wobble = 0.025 * np.cos(3.0 * self.theta + 0.4) * np.sin(2.0 * self.theta - 0.3) * self.ang_env
        rho = (np.abs(u) ** 2.35 + np.abs(v) ** 2.35) ** (1.0 / 2.35) + wobble
        wide = (1.0 - _smoothstep(0.56, 0.98, rho)) ** 1.35
        border_safe = (np.abs(self.x) < 1.70) & (np.abs(self.y) < 0.95) & (rho < 0.985)
        self.wide_mask = np.ascontiguousarray(np.where(border_safe, wide, 0.0), dtype=np.float32)

        # 3. Particle perimeter safety mask
        u_p = self.x / 1.73
        v_p = self.y / 0.97
        rho_p = np.maximum(np.abs(u_p), np.abs(v_p))
        p_safe = 1.0 - _smoothstep(0.84, 0.99, rho_p)
        self.particle_mask = np.ascontiguousarray(np.where(rho_p < 0.99, p_safe, 0.0), dtype=np.float32)

        # Angular harmonics (C^inf smoothed at origin)
        self.cos3 = (np.cos(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.sin3 = (np.sin(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.gong_spokes = ((0.5 + 0.5 * np.cos(16.0 * self.theta + 0.3)) ** 7.5 * self.ang_env).astype(np.float32)

        # Sub-LSB anti-banding dither
        rng = np.random.default_rng(2026)
        self.dither_row = np.ascontiguousarray(
            (rng.random((w, 3), dtype=np.float32) - 0.5) * (1.2 / 255.0),
            dtype=np.float32,
        )
        self._out_u8 = np.empty((h, w, 3), dtype=np.uint8)
        self._c_lib = _get_c_lib() if (w >= 640 and h >= 360) else None

    def render_gaussian_particles(
        self,
        px: np.ndarray,
        py: np.ndarray,
        sizes: np.ndarray | float,
        colors: np.ndarray,
    ) -> np.ndarray:
        inv_s2 = 1.0 / (np.asarray(sizes, dtype=np.float32) ** 2)
        dy = self.y_1d[:, None] - py[None, :]
        dx = self.x_1d[None, :] - px[:, None]

        if inv_s2.ndim == 0:
            ey = np.exp(-(dy * dy) * inv_s2).astype(np.float32)
            ex = np.exp(-(dx * dx) * inv_s2).astype(np.float32)
        else:
            ey = np.exp(-(dy * dy) * inv_s2[None, :]).astype(np.float32)
            ex = np.exp(-(dx * dx) * inv_s2[:, None]).astype(np.float32)

        ex_rgb = (ex[:, :, None] * colors[:, None, :]).reshape(len(px), self.w * 3)
        out = (ey @ ex_rgb).reshape(self.h, self.w, 3)
        return out

    def fbm_clouds(self, scale: float, t_a: float, t_b: float) -> np.ndarray:
        if self._c_lib is not None and self.w <= 4096:
            out = np.empty((self.h, self.w), dtype=np.float32)
            self._c_lib.fbm_clouds_c(
                self.x_1d.ctypes.data_as(ctypes.c_void_p),
                self.y_1d.ctypes.data_as(ctypes.c_void_p),
                out.ctypes.data_as(ctypes.c_void_p),
                ctypes.c_int(self.h),
                ctypes.c_int(self.w),
                ctypes.c_float(scale),
                ctypes.c_float(t_a),
                ctypes.c_float(t_b),
            )
            return out
        sx = self.x_row * scale
        sy = self.y_col * scale
        n1 = np.sin(sx * 2.1 + t_a) * np.cos(sy * 2.3 - t_b)
        n2 = np.sin((sx * 0.8 + sy * 0.6) * 4.3 - t_a * 2.0) * np.cos((sy * 0.8 - sx * 0.6) * 4.1 + t_b)
        n3 = np.sin((sx * 0.6 - sy * 0.8) * 7.7 + t_b * 2.0) * np.cos((sx * 0.8 + sy * 0.6) * 7.3 - t_a)
        raw = 0.50 * n1 + 0.32 * n2 + 0.18 * n3
        return np.clip(0.5 + 0.5 * raw, 0.0, 1.0).astype(np.float32)

    def water_caustics(self, t: float, scale: float = 4.6) -> np.ndarray:
        if self._c_lib is not None and self.w <= 4096:
            out = np.empty((self.h, self.w), dtype=np.float32)
            self._c_lib.water_caustic_network_c(
                self.x_1d.ctypes.data_as(ctypes.c_void_p),
                self.y_1d.ctypes.data_as(ctypes.c_void_p),
                out.ctypes.data_as(ctypes.c_void_p),
                ctypes.c_int(self.h),
                ctypes.c_int(self.w),
                ctypes.c_float(t),
                ctypes.c_float(scale),
            )
            return out
        sx = self.x_row * scale
        sy = self.y_col * scale
        wx = sx + 0.95 * np.sin(sy * 0.68 + t * 0.55) + 0.50 * np.cos(sx * 0.85 - t * 0.42)
        wy = sy + 0.95 * np.cos(sx * 0.64 - t * 0.48) + 0.50 * np.sin(sy * 0.90 + t * 0.38)
        w1 = np.abs(np.sin(wx * 0.88 + wy * 0.41 + t * 0.85))
        w2 = np.abs(np.sin(wx * -0.48 + wy * 0.86 - t * 0.72))
        w3 = np.abs(np.sin((wx * 0.65 - wy * 0.75) * 1.08 + t * 0.60 + 0.5 * np.sin(wx * 0.5)))
        ridge1 = (1.0 - w1) ** 3.8
        ridge2 = (1.0 - w2) ** 3.8
        ridge3 = (1.0 - w3) ** 4.2
        nodes = (ridge1 * ridge2 + ridge2 * ridge3) * 1.5
        return np.clip(0.52 * ridge1 + 0.52 * ridge2 + 0.42 * ridge3 + nodes, 0.0, 1.65).astype(np.float32)

    def beam_fan(self, ox: float, oy: float, aim_angle: float, width_rad: float, reach: float = 3.2) -> np.ndarray:
        if self._c_lib is not None:
            out = np.empty((self.h, self.w), dtype=np.float32)
            self._c_lib.beam_fan_c(
                self.x_1d.ctypes.data_as(ctypes.c_void_p),
                self.y_1d.ctypes.data_as(ctypes.c_void_p),
                out.ctypes.data_as(ctypes.c_void_p),
                ctypes.c_int(self.h),
                ctypes.c_int(self.w),
                ctypes.c_float(ox),
                ctypes.c_float(oy),
                ctypes.c_float(aim_angle),
                ctypes.c_float(width_rad),
                ctypes.c_float(reach),
            )
            return out
        dx = self.x_row - ox
        dy = self.y_col - oy
        dist = np.sqrt(dx * dx + dy * dy) + 1e-4
        ang = np.arctan2(dy, dx)
        dang = np.arctan2(np.sin(ang - aim_angle), np.cos(ang - aim_angle))
        cone = np.exp(-((dang / width_rad) ** 2))
        falloff = np.exp(-dist / reach) * _smoothstep(0.0, 0.18, dist)
        return (cone * falloff).astype(np.float32)

    def sky_searchlight(
        self,
        ox: float,
        oy: float,
        aim_angle: float,
        r0: float = 0.042,
        div_k: float = 0.115,
        reach: float = 2.9,
    ) -> np.ndarray:
        if self._c_lib is not None:
            out = np.empty((self.h, self.w), dtype=np.float32)
            self._c_lib.sky_searchlight_c(
                self.x_1d.ctypes.data_as(ctypes.c_void_p),
                self.y_1d.ctypes.data_as(ctypes.c_void_p),
                out.ctypes.data_as(ctypes.c_void_p),
                ctypes.c_int(self.h),
                ctypes.c_int(self.w),
                ctypes.c_float(ox),
                ctypes.c_float(oy),
                ctypes.c_float(aim_angle),
                ctypes.c_float(r0),
                ctypes.c_float(div_k),
                ctypes.c_float(reach),
            )
            return out
        ux = math.cos(aim_angle)
        uy = math.sin(aim_angle)
        dx = self.x_row - ox
        dy = self.y_col - oy
        along = dx * ux + dy * uy
        perp = dx * uy - dy * ux
        valid = along > 0.0
        along_pos = np.where(valid, along, 0.0)
        w = r0 + div_k * along_pos
        profile = np.exp(-((perp / w) ** 2)) * np.exp(-along_pos / reach) * _smoothstep(0.0, 0.22, along_pos)
        return np.where(valid, profile, 0.0).astype(np.float32)

    def to_rgb24(self, rgb_float: np.ndarray, frame_idx: int) -> np.ndarray:
        if self._c_lib is not None:
            contig = np.ascontiguousarray(rgb_float, dtype=np.float32)
            self._c_lib.tone_map_to_rgb24(
                contig.ctypes.data_as(ctypes.c_void_p),
                self.particle_mask.ctypes.data_as(ctypes.c_void_p),
                self.dither_row.ctypes.data_as(ctypes.c_void_p),
                self._out_u8.ctypes.data_as(ctypes.c_void_p),
                ctypes.c_int(self.h),
                ctypes.c_int(self.w),
                ctypes.c_int(frame_idx),
            )
            return self._out_u8

        clipped = np.maximum(rgb_float, 0.0)
        m = np.max(clipped, axis=-1, keepdims=True)
        safe_m = np.where(m > 1e-5, m, 1.0)
        m_toned = (0.945 * m) / np.sqrt(0.52 + m * m)
        scale = np.where(m > 1e-5, m_toned / safe_m, 0.0) * self.particle_mask[:, :, None]
        toned = clipped * scale

        shift = (frame_idx * 11) % self.w
        dith = np.roll(self.dither_row, -shift, axis=0)[None, :, :]
        lit = toned > 0.0022
        out = np.where(lit, np.clip(toned + dith, 0.0, 0.965), 0.0)
        out[0:2, :, :] = 0.0
        out[-2:, :, :] = 0.0
        out[:, 0:2, :] = 0.0
        out[:, -2:, :] = 0.0
        return (out * 255.0 + 0.5).astype(np.uint8)


def _rgb(r: float, g: float, b: float) -> np.ndarray:
    return np.array([r, g, b], dtype=np.float32)[None, None, :]


def _cyclic_palette_mix(tau: float, palettes: List[Tuple[np.ndarray, np.ndarray]]) -> Tuple[np.ndarray, np.ndarray]:
    """Smooth C^infinity periodic interpolation across N complementary (cool/primary, warm/secondary) pairs."""
    n = len(palettes)
    weights = []
    for k in range(n):
        ang = TAU * (tau - k / float(n))
        w = max(0.0, 0.5 + 0.5 * math.cos(ang)) ** 2.2
        weights.append(w)
    w_sum = sum(weights) + 1e-8
    c_a = sum((w / w_sum) * palettes[k][0] for k, w in enumerate(weights))
    c_b = sum((w / w_sum) * palettes[k][1] for k, w in enumerate(weights))
    return c_a, c_b


# ==============================================================================
# 1. IDLE (24s) — WIDER REACH, 1.5x SLOWER, SHARP-CENTER -> SOFT-OUTER RINGS,
#                 COMPLEMENTARY PALETTE MORPHING (TEAL-ORANGE / COBALT-GOLD / AMETHYST-PEACH, NO GREEN!)
# ==============================================================================

_IDLE_PALETTES = [
    # 1. Cinema Teal (B > G >> R) <-> Warm Burnt Orange-Amber
    (_rgb(0.06, 0.70, 0.96), _rgb(1.00, 0.48, 0.12)),
    # 2. Deep Cobalt-Sapphire <-> Champagne Gold
    (_rgb(0.18, 0.44, 1.00), _rgb(1.00, 0.72, 0.20)),
    # 3. Velvet Amethyst-Indigo <-> Warm Sunset Peach-Amber
    (_rgb(0.60, 0.24, 0.96), _rgb(1.00, 0.54, 0.28)),
]


def shader_idle(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    # 24.0s loop: p_wave = 2 cycles per 24s (12s wave period -> ~1.6x slower, calm & non-dizzying)
    p_wave = TAU * 2.0 * tau
    p_slow = TAU * 1.0 * tau

    # Gentle organic breathing increases outward so inner rings stay crisp around the plaster rosette
    # while outer waves flow softly into gradient mist rather than looking like a rigid target bullseye.
    outer_flex = _smoothstep(0.18, 0.95, g.r)
    warp = (0.10 + 0.14 * outer_flex) * (g.cos3 * math.cos(p_slow) + g.sin3 * math.sin(p_slow))
    phase = g.r * 13.0 - p_wave + warp

    # Two interleaved complementary wave trains with dark velvet breathing room near the center,
    # gradually widening and blending into a smooth wide gradient toward the outer ceiling oval.
    raw_cool = 0.5 + 0.5 * np.sin(phase)
    raw_warm = 0.5 + 0.5 * np.sin(phase + math.pi + 0.22 * math.sin(p_slow))

    crest_cool = raw_cool ** g.idle_sharpness
    crest_warm = raw_warm ** (g.idle_sharpness * 0.95)

    # Outer gradient veil so the expanding blurry rings melt into a rich luminous gradient before fading
    outer_veil = 0.24 * _smoothstep(0.42, 1.12, g.r)
    veil_split = 0.5 + 0.35 * np.sin(g.theta * 2.0 - p_slow) * g.ang_env

    c_cool, c_warm = _cyclic_palette_mix(tau, _IDLE_PALETTES)
    rosette_rim = np.exp(-((g.r - 0.115) / 0.020) ** 2) * (0.80 + 0.20 * math.sin(p_slow))

    w_cool = crest_cool + outer_veil * veil_split
    w_warm = crest_warm + outer_veil * (1.0 - veil_split)

    # Soft transmittance layering keeps complementary teal & orange rich instead of canceling to grey
    field = w_cool[:, :, None] * c_cool * 1.15
    field = field * (1.0 - 0.45 * np.clip(w_warm, 0.0, 1.0))[:, :, None] + w_warm[:, :, None] * c_warm * 1.05
    field = field + rosette_rim[:, :, None] * c_warm * 0.85
    return field * g.idle_mask[:, :, None]


# ==============================================================================
# 2. OPENING BLOCK (Velvety Nebula + Deep Star Twinkle + 4 Subtle Shooting Stars)
# ==============================================================================

_RNG_STARS = np.random.default_rng(101)
_STAR_X = _RNG_STARS.uniform(-1.58, 1.58, 185).astype(np.float32)
_STAR_Y = _RNG_STARS.uniform(-0.86, 0.86, 185).astype(np.float32)
_STAR_FREQ = _RNG_STARS.choice([1.0, 2.0, 3.0], 185, p=[0.35, 0.45, 0.20]).astype(np.float32)
_STAR_PH = _RNG_STARS.uniform(0.0, TAU, 185).astype(np.float32)
_STAR_SZ = _RNG_STARS.uniform(0.0085, 0.022, 185).astype(np.float32)
_STAR_TINT = _RNG_STARS.uniform(0.0, 1.0, 185).astype(np.float32)

# 4 subtle shooting stars staggered across the 14s loop: (start_tau, x0, y0, dx, dy)
_SHOOTING_STARS = [
    (0.09, -0.95, -0.52, 0.85, 0.34),
    (0.34, 0.82, -0.48, -0.78, 0.38),
    (0.61, -0.35, -0.64, 0.88, 0.26),
    (0.84, 0.55, 0.42, -0.84, -0.28),
]


def shader_intro_queen(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    # Deep star twinkle: stars genuinely fade down to 0% and emerge back to 100%
    wave = 0.5 + 0.5 * np.sin(TAU * _STAR_FREQ * tau + _STAR_PH)
    twinkle = (wave ** 3.8).astype(np.float32)
    cols = np.stack(
        [
            twinkle * (0.86 + 0.20 * _STAR_TINT),
            twinkle * (0.82 + 0.14 * (1.0 - _STAR_TINT)),
            twinkle * (1.00 - 0.30 * _STAR_TINT),
        ],
        axis=-1,
    ).astype(np.float32) * 1.38

    stars = g.render_gaussian_particles(_STAR_X, _STAR_Y, _STAR_SZ, cols)

    # 4 subtle continuous analytical shooting stars (razor-smooth hair-thin meteor streaks, zero dots!)
    meteor_accum = np.zeros((g.h, g.w, 3), dtype=np.float32)
    for t_start, sx0, sy0, sdx, sdy in _SHOOTING_STARS:
        age = (tau - t_start) % 1.0
        life = 0.095  # ~1.3s smooth glide and vanish
        if age < life:
            prog = age / life
            env = math.sin(math.pi * prog) ** 1.3
            hx = sx0 + sdx * prog
            hy = sy0 + sdy * prog
            seg_len = math.hypot(sdx, sdy)
            ux, uy = sdx / seg_len, sdy / seg_len
            rx = g.x_row - hx
            ry = g.y_col - hy
            # `behind` >= 0 behind the meteor head along its velocity vector
            behind = -(rx * ux + ry * uy)
            perp = rx * uy - ry * ux
            tail_len = 0.24
            valid = (behind >= -0.018) & (behind <= tail_len) & (np.abs(perp) < 0.045)
            b_clamped = np.clip(behind, 0.0, tail_len)
            head_cap = _smoothstep(-0.014, 0.006, behind)
            tail_decay = np.exp(-b_clamped / 0.082) * (1.0 - _smoothstep(tail_len * 0.65, tail_len, b_clamped))
            core_line = np.exp(-((perp / 0.0052) ** 2))
            halo_line = 0.32 * np.exp(-((perp / 0.015) ** 2))
            streak = np.where(valid, (core_line + halo_line) * head_cap * tail_decay * env * 0.92, 0.0)
            meteor_accum += streak[:, :, None] * _rgb(0.92, 0.90, 1.05)

    # Smooth multi-scale Milky-Way violet nebula gradient across the middle (soft gradient wings, not a hard stripe or flat egg)
    clouds = g.fbm_clouds(1.15, p1, -p1)
    diag = g.x_row * 0.42 + g.y_col * 0.91 + 0.16 * np.sin(g.x_row * 1.7 + p1)
    band_inner = np.exp(-((diag / 0.34) ** 2)) * (0.32 + 0.68 * (clouds ** 1.25))
    band_outer = np.exp(-((diag / 0.78) ** 2)) * (0.28 + 0.38 * clouds)
    nebula = (
        band_outer[:, :, None] * _rgb(0.38, 0.18, 0.78) * 0.42
        + band_inner[:, :, None] * _rgb(0.56, 0.26, 0.92) * 0.46
        + (band_inner ** 1.7)[:, :, None] * _rgb(0.92, 0.58, 0.30) * 0.32
    )
    return (stars + meteor_accum) * g.particle_mask[:, :, None] + nebula * g.wide_mask[:, :, None]


def shader_zarathustra(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    sweep = 0.34 * math.sin(p1)
    b_left1 = g.beam_fan(-1.55, -0.55, 0.34 + sweep * 0.7, 0.15, reach=3.5)
    b_left2 = g.beam_fan(-1.55, 0.55, -0.34 - sweep * 0.7, 0.15, reach=3.5)
    b_right1 = g.beam_fan(1.55, -0.55, math.pi - 0.34 - sweep * 0.7, 0.15, reach=3.5)
    b_right2 = g.beam_fan(1.55, 0.55, -math.pi + 0.34 + sweep * 0.7, 0.15, reach=3.5)

    beams_warm = b_left1 + b_right2
    beams_ivory = b_left2 + b_right1
    rosette_crown = np.exp(-((g.r / 0.18) ** 2)) * (0.65 + 0.25 * math.cos(p1))

    # Smooth translucent beam blending without white cross_flare burn
    field = (
        beams_warm[:, :, None] * _rgb(1.00, 0.68, 0.18) * 0.92
        + beams_ivory[:, :, None] * _rgb(0.96, 0.78, 0.36) * 0.82
        + rosette_crown[:, :, None] * _rgb(1.00, 0.76, 0.28) * 0.72
    )
    return field * g.wide_mask[:, :, None]


def shader_team_present(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    beams = np.zeros((g.h, g.w), dtype=np.float32)
    beams_alt = np.zeros((g.h, g.w), dtype=np.float32)
    for k in range(6):
        ang = (k / 6.0) * TAU + p1
        b = g.beam_fan(0.0, 0.0, ang, 0.16, reach=1.85)
        if k % 2 == 0:
            beams += b
        else:
            beams_alt += b

    idx = np.arange(55, dtype=np.float32)
    rad = 0.20 + 0.65 * ((idx * 0.618034) % 1.0)
    ang_p = idx * 2.39996 + p1 * (1.0 + (idx % 2))
    px = rad * np.cos(ang_p) * 1.35
    py = rad * np.sin(ang_p) * 0.82
    cols = np.where((idx[:, None] % 2) == 0, np.array([[1.0, 0.82, 0.35]]), np.array([[0.35, 0.95, 0.85]])).astype(np.float32) * 0.78
    bokeh = g.render_gaussian_particles(px, py, 0.036, cols)

    rosette = np.exp(-((g.r - 0.12) / 0.025) ** 2)[:, :, None] * _rgb(1.0, 0.82, 0.36) * 0.75
    body = (
        beams[:, :, None] * _rgb(1.0, 0.72, 0.20) * 0.95
        + beams_alt[:, :, None] * _rgb(0.20, 0.86, 0.82) * 0.75
        + rosette
    ) * g.wide_mask[:, :, None]
    return body + bokeh * g.wide_mask[:, :, None]


# ==============================================================================
# 3. MAIN GAMEPLAY:
#    - `volchok`: Clockwise Staggered Circular Arc-Bands with Smoothly Fading Trails
#    - `black_box`: Enlarged + 3 Nested Rotating Rounded Squares with Volumetric Aura
# ==============================================================================

_RNG_SPARKS = np.random.default_rng(303)
_GONG_ANG = _RNG_SPARKS.uniform(0.0, TAU, 180).astype(np.float32)
_GONG_SPD = _RNG_SPARKS.uniform(0.32, 0.95, 180).astype(np.float32)
_GONG_SZ = _RNG_SPARKS.uniform(0.012, 0.032, 180).astype(np.float32)
_GONG_COL_T = _RNG_SPARKS.uniform(0.0, 1.0, 180).astype(np.float32)

# 12 concentric circular orbital tracks covering all twelve 30° clock slots (0°, 30°, 60°... 330°),
# permuted across radii so adjacent rings never align into one straight bar or single spiral arm,
# while maintaining balanced radial/azimuthal density ("плюс-минус симметричные") around the table.
_VOLCHOK_TRACKS = [
    # (radius, radial_half_width, start_angle_deg, trail_len_rad, warmth_mix)
    (0.15, 0.017, 0.0,   3.00, 0.95),
    (0.21, 0.018, 150.0, 3.20, 0.72),
    (0.27, 0.019, 60.0,  2.85, 0.52),
    (0.33, 0.020, 270.0, 3.30, 0.86),
    (0.39, 0.021, 120.0, 2.95, 0.44),
    (0.45, 0.022, 330.0, 3.25, 0.76),
    (0.51, 0.022, 180.0, 3.05, 0.92),
    (0.57, 0.023, 30.0,  2.90, 0.58),
    (0.63, 0.024, 240.0, 3.35, 0.82),
    (0.69, 0.024, 90.0,  3.00, 0.48),
    (0.75, 0.025, 300.0, 3.15, 0.88),
    (0.81, 0.026, 210.0, 2.90, 0.64),
]


def shader_volchok(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Волчок — Staggered concentric circular arc-bands revolving clockwise at uniform speed,
    leaving long silky fading golden-amber & copper trails around the circle (zero radial ray, zero flyers).
    """
    # Clockwise rotation in screen coordinates (+theta = clockwise: 0° -> 90° -> 180° -> 270°)
    cw_spin = TAU * 2.0 * tau  # 2 seamless clockwise revolutions over 12.0s

    heads_gold = np.zeros((g.h, g.w), dtype=np.float32)
    trails_amber = np.zeros((g.h, g.w), dtype=np.float32)
    trails_copper = np.zeros((g.h, g.w), dtype=np.float32)

    for rad, rw, deg0, trail_len, w_mix in _VOLCHOK_TRACKS:
        dr = np.abs(g.r - rad)
        ring_prof = np.where(dr < rw * 3.4, np.exp(-((dr / rw) ** 2)), 0.0).astype(np.float32)

        phi0 = math.radians(deg0) + cw_spin
        # Angular distance behind the clockwise-moving leading edge (0 at nose, growing counter-clockwise behind it)
        lag = (phi0 - g.theta) % TAU

        # C^1 smooth leading cap (0 at lag=0 so zero seam across wrap) + long exponentially fading circular wake
        front_rise = _smoothstep(0.0, 0.11, lag)
        tail_fade = np.exp(-lag / (trail_len * 0.44)) * (1.0 - _smoothstep(trail_len * 0.72, trail_len, lag))
        arc_body = ring_prof * front_rise * tail_fade
        arc_nose = ring_prof * front_rise * np.exp(-(((lag - 0.10) / 0.095) ** 2))

        heads_gold += arc_nose
        trails_amber += arc_body * w_mix
        trails_copper += arc_body * (1.0 - w_mix)

    rosette_ring = np.exp(-((g.r - 0.095) / 0.016) ** 2) * 0.68

    field = (
        trails_copper[:, :, None] * _rgb(0.92, 0.34, 0.10) * 1.05
        + trails_amber[:, :, None] * _rgb(1.00, 0.64, 0.14) * 1.12
        + heads_gold[:, :, None] * _rgb(1.00, 0.84, 0.38) * 0.92
        + rosette_ring[:, :, None] * _rgb(1.00, 0.72, 0.24)
    )
    return field * g.wide_mask[:, :, None]


def shader_gong(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    dt = max(0.0, t - 0.04)
    spoke_env = math.exp(-2.3 * dt) * float(_smoothstep(0.0, 0.06, t))
    spokes = g.gong_spokes
    spoke_reach = np.exp(-g.r / max(0.25, min(1.5, 2.4 * dt + 0.2)))

    flash = np.exp(-((g.r / 0.23) ** 2)) * math.exp(-1.9 * dt)

    dist = _GONG_SPD * (1.0 - math.exp(-0.75 * dt)) * 1.85
    px = dist * np.cos(_GONG_ANG + 0.12 * dt) * 1.15
    py = dist * np.sin(_GONG_ANG + 0.12 * dt) * 0.85
    ember_life = math.exp(-0.48 * dt) * float(_smoothstep(0.02, 0.18, dt))
    twink = 0.7 + 0.3 * np.sin(dt * 9.0 + _GONG_ANG * 5.0)
    amp = ember_life * twink
    e_cols = np.stack(
        [amp * 1.20, amp * (0.52 + 0.36 * _GONG_COL_T), amp * (0.12 + 0.24 * _GONG_COL_T)],
        axis=-1,
    ).astype(np.float32)
    embers = g.render_gaussian_particles(px, py, _GONG_SZ, e_cols)

    core_field = (
        (spokes * spoke_reach * spoke_env)[:, :, None] * _rgb(1.0, 0.78, 0.30) * 1.25
        + flash[:, :, None] * _rgb(1.0, 0.82, 0.42) * 1.15
    ) * g.wide_mask[:, :, None]
    return core_field + embers


def shader_timer_60(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    warn_mix = 1.0 / (1.0 + math.exp(-3.5 * (t - 51.1)))
    end_mix = 1.0 / (1.0 + math.exp(-5.5 * (t - 61.05)))
    fade_tail = max(0.0, min(1.0, (62.85 - t) / 1.4)) if t > 61.45 else 1.0

    t_flow = t * 1.05 + 0.9 * max(0.0, t - 51.0)
    caustics = g.water_caustics(t_flow, scale=4.5)
    c2 = caustics * caustics

    r_base = 0.28 * 0.85 * (1.0 - warn_mix) + 1.00 * 0.95 * warn_mix
    g_base = 0.84 * 0.85 * (1.0 - warn_mix) + 0.62 * 0.95 * warn_mix
    b_base = 1.00 * 0.85 * (1.0 - warn_mix) + 0.12 * 0.95 * warn_mix

    r_hi = 0.24 * 0.48 * (1.0 - warn_mix) + 1.00 * 0.50 * warn_mix
    g_hi = 0.90 * 0.48 * (1.0 - warn_mix) + 0.76 * 0.50 * warn_mix
    b_hi = 1.00 * 0.48 * (1.0 - warn_mix) + 0.20 * 0.50 * warn_mix

    wm = g.wide_mask
    web = np.empty((g.h, g.w, 3), dtype=np.float32)
    web[:, :, 0] = (caustics * r_base + c2 * r_hi) * wm
    web[:, :, 1] = (caustics * g_base + c2 * g_hi) * wm
    web[:, :, 2] = (caustics * b_base + c2 * b_hi) * wm

    if t >= 50.8:
        prog_10s = min(1.0, max(0.0, (t - 51.0) / 10.0))
        u = g.x_row / 1.55
        v = g.y_col / 0.88
        rho = np.sqrt(u * u + v * v).astype(np.float32)
        wall_r = 0.90 - 0.72 * prog_10s
        pulse = 0.75 + 0.25 * math.sin(TAU * 2.0 * (t - 51.0))
        rim = np.exp(-(((rho - wall_r) / 0.068) ** 2)) * warn_mix * pulse * wm
        inside_arena = (1.0 - 0.75 * _smoothstep(wall_r - 0.04, wall_r + 0.08, rho) * warn_mix).astype(np.float32)
        web *= inside_arena[:, :, None]
        if end_mix > 1e-4:
            web *= (1.0 - 0.7 * end_mix)
        w_scale = 1.25 * (1.0 - 0.5 * end_mix)
        web[:, :, 0] += rim * (1.00 * w_scale)
        web[:, :, 1] += rim * (0.72 * w_scale)
        web[:, :, 2] += rim * (0.20 * w_scale)
    elif end_mix > 1e-4:
        web *= (1.0 - 0.7 * end_mix)

    if t >= 60.95:
        dt_e = max(0.0, t - 61.0)
        fl = np.exp(-((g.r / (0.16 + 0.35 * dt_e)) ** 2)) * math.exp(-1.6 * dt_e) * 1.5
        web[:, :, 0] += fl * 1.00
        web[:, :, 1] += fl * 0.42
        web[:, :, 2] += fl * 0.22

    if fade_tail < 1.0:
        web *= fade_tail
    return web


def shader_timer_20(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    warn_mix = 1.0 / (1.0 + math.exp(-3.5 * (t - 15.0)))
    end_mix = 1.0 / (1.0 + math.exp(-5.5 * (t - 20.1)))
    fade_tail = max(0.0, min(1.0, (23.8 - t) / 2.2)) if t > 20.8 else 1.0

    caustics = g.water_caustics(t * 1.65, scale=5.2)
    c2 = caustics * caustics

    r_base = 0.18 * 0.92 * (1.0 - warn_mix) + 1.00 * 1.00 * warn_mix
    g_base = 0.94 * 0.92 * (1.0 - warn_mix) + 0.60 * 1.00 * warn_mix
    b_base = 0.92 * 0.92 * (1.0 - warn_mix) + 0.14 * 1.00 * warn_mix

    r_hi = 0.20 * 0.48 * (1.0 - warn_mix) + 1.00 * 0.50 * warn_mix
    g_hi = 0.94 * 0.48 * (1.0 - warn_mix) + 0.74 * 0.50 * warn_mix
    b_hi = 0.98 * 0.48 * (1.0 - warn_mix) + 0.18 * 0.50 * warn_mix

    u = g.x_row / 1.55
    v = g.y_col / 0.88
    rho = np.sqrt(u * u + v * v).astype(np.float32)
    prog_20 = min(1.0, max(0.0, (t - 0.1) / 20.0))
    wall_r = 0.92 - 0.72 * (prog_20 ** 1.4)
    rim = np.exp(-(((rho - wall_r) / 0.060) ** 2)) * (0.45 + 0.75 * warn_mix) * g.wide_mask
    inside = (1.0 - 0.65 * _smoothstep(wall_r - 0.03, wall_r + 0.08, rho)) * g.wide_mask

    web = np.empty((g.h, g.w, 3), dtype=np.float32)
    web[:, :, 0] = (caustics * r_base + c2 * r_hi) * inside + rim * 1.00
    web[:, :, 1] = (caustics * g_base + c2 * g_hi) * inside + rim * 0.74
    web[:, :, 2] = (caustics * b_base + c2 * b_hi) * inside + rim * 0.24

    if t >= 20.05:
        dt_e = max(0.0, t - 20.1)
        fl = np.exp(-((g.r / (0.16 + 0.4 * dt_e)) ** 2)) * math.exp(-1.4 * dt_e) * 1.5
        web *= (1.0 - 0.75 * end_mix)
        web[:, :, 0] += fl * 1.00
        web[:, :, 1] += fl * 0.36
        web[:, :, 2] += fl * 0.20

    if fade_tail < 1.0:
        web *= fade_tail
    return web


def _rounded_square_sdf_layer(
    x_row: np.ndarray,
    y_col: np.ndarray,
    angle_rad: float,
    half_side: float,
    corner_r: float,
    edge_w: float,
    glow_w: float,
) -> Tuple[np.ndarray, np.ndarray]:
    ca, sa = math.cos(angle_rad), math.sin(angle_rad)
    rx = x_row * ca - y_col * sa
    ry = x_row * sa + y_col * ca
    ax = np.abs(rx) - half_side
    ay = np.abs(ry) - half_side
    qx = np.maximum(ax, 0.0)
    qy = np.maximum(ay, 0.0)
    sdf = np.sqrt(qx * qx + qy * qy) + np.minimum(np.maximum(ax, ay), 0.0) - corner_r
    edge = np.exp(-((sdf / edge_w) ** 2))
    glow = np.exp(-((sdf / glow_w) ** 2))
    return edge, glow


def shader_black_box(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Чёрный ящик — Enlarged outer square + middle counter-rotating square + innermost rotating
    center square, ALL THREE featuring rounded metallic edges and soft volumetric aura mist!
    (All rotation angles are integer multiples of 90° = π/2 -> 100% seamless loop by 4-fold symmetry.)
    """
    # 1. Enlarged outer square (+90° per loop)
    e1, g1 = _rounded_square_sdf_layer(
        g.x_row, g.y_col, (math.pi * 0.5) * tau, half_side=0.43, corner_r=0.038, edge_w=0.0135, glow_w=0.082
    )
    # 2. Middle counter-rotating square (-90° per loop, tilted 45°)
    e2, g2 = _rounded_square_sdf_layer(
        g.x_row, g.y_col, -(math.pi * 0.5) * tau + math.pi * 0.25, half_side=0.275, corner_r=0.025, edge_w=0.0115, glow_w=0.062
    )
    # 3. Innermost rotating square (+180° per loop, tilted 22.5°)
    e3, g3 = _rounded_square_sdf_layer(
        g.x_row, g.y_col, math.pi * tau + math.pi * 0.125, half_side=0.135, corner_r=0.015, edge_w=0.0105, glow_w=0.048
    )

    p_mist = TAU * tau
    smoke = g.fbm_clouds(1.6, p_mist, -p_mist) * np.exp(-((g.r / 0.78) ** 2))

    edges = e1 * 1.05 + e2 * 0.92 + e3 * 0.88
    auras = g1 * 0.42 + g2 * 0.36 + g3 * 0.34

    return (
        smoke[:, :, None] * _rgb(0.24, 0.36, 0.56) * 0.58
        + auras[:, :, None] * _rgb(0.52, 0.72, 1.00)
        + edges[:, :, None] * _rgb(0.84, 0.92, 1.00) * 1.05
    ) * g.wide_mask[:, :, None]


# ==============================================================================
# 4. CORRECT ANSWERS (Aurora, Champagne Bokeh, Sky Searchlights, Natural Slow Glints)
# ==============================================================================

_RNG_BOKEH = np.random.default_rng(404)
_BOK_ANG = _RNG_BOKEH.uniform(0.0, TAU, 145).astype(np.float32)
_BOK_PHASE = _RNG_BOKEH.uniform(0.0, 1.0, 145).astype(np.float32)
_BOK_SZ = _RNG_BOKEH.uniform(0.024, 0.062, 145).astype(np.float32)
_BOK_TINT = _RNG_BOKEH.uniform(0.0, 1.0, 145).astype(np.float32)


def shader_correct_1(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau

    u = g.x_row * 0.90 + g.y_col * 0.42
    v = -g.x_row * 0.42 + g.y_col * 0.90

    fold1 = v - 0.28 * np.sin(u * 2.2 - p1) - 0.12 * np.cos(u * 4.5 + p2)
    fold2 = v + 0.24 - 0.25 * np.cos(u * 1.9 + p1) - 0.10 * np.sin(u * 3.8 - p2)
    fold3 = v - 0.22 + 0.22 * np.sin(u * 2.6 + p2)

    ray1 = 0.74 + 0.26 * np.sin(u * 9.5 + p2 + 1.5 * np.sin(v * 3.0))
    ray2 = 0.76 + 0.24 * np.cos(u * 7.5 - p1 + 1.2 * np.cos(v * 2.5))
    ray3 = 0.75 + 0.25 * np.sin(u * 11.5 - p2)
    c1 = np.exp(-((fold1 / 0.15) ** 2)) * ray1
    c2 = np.exp(-((fold2 / 0.17) ** 2)) * ray2
    c3 = np.exp(-((fold3 / 0.13) ** 2)) * ray3

    # Smooth saturated aurora ribbons (zero white intersection hotspot!)
    aurora = (
        c1[:, :, None] * _rgb(0.14, 0.96, 0.64) * 1.05
        + c2[:, :, None] * _rgb(1.00, 0.76, 0.22) * 0.95
        + c3[:, :, None] * _rgb(0.18, 0.82, 1.00) * 0.85
    )
    return aurora * g.wide_mask[:, :, None]


def shader_correct_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    prog = (_BOK_PHASE + tau * 2.0) % 1.0
    rad = 0.06 + (prog ** 0.78) * 1.55
    swirl = _BOK_ANG + 0.65 * prog + 0.15 * np.sin(TAU * tau)
    px = rad * np.cos(swirl) * 1.08
    py = rad * np.sin(swirl) * 0.72

    alpha = np.sin(np.pi * prog) ** 0.75
    c_gold = np.array([1.05, 0.78, 0.24], dtype=np.float32)
    c_mint = np.array([0.22, 0.96, 0.72], dtype=np.float32)
    cols = (
        (_BOK_TINT[:, None] * c_gold[None, :] + (1.0 - _BOK_TINT[:, None]) * c_mint[None, :])
        * alpha[:, None]
    ).astype(np.float32)

    bokeh = g.render_gaussian_particles(px, py, _BOK_SZ * (0.7 + 0.5 * prog), cols)
    rosette_glow = np.exp(-((g.r / 0.22) ** 2))[:, :, None] * _rgb(1.0, 0.78, 0.28) * 0.58
    return bokeh + rosette_glow * g.rosette_mask[:, :, None]


def _searchlight_beam_pair(
    g: GridGeometry, ox: float, oy: float, aim: float, reach: float = 3.6
) -> np.ndarray:
    """Collimated crisp xenon sky-searchlight core + soft Tyndall atmospheric scatter cone."""
    core = g.sky_searchlight(ox, oy, aim, r0=0.016, div_k=0.028, reach=reach)
    halo = g.sky_searchlight(ox, oy, aim, r0=0.044, div_k=0.068, reach=reach * 0.92)
    return core * 0.92 + halo * 0.34


def shader_correct_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Правильный ответ №3 (Sing, Sing, Sing) — Premiere Sky-Tracker Searchlights mounted beyond
    the horizon, sweeping narrow collimated beams high across the night-sky dome through drifting
    atmospheric haze, with chromatic transmittance blending so intersections never blow out to white!
    """
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau

    # 6 horizon-mounted sky-tracker batteries (outside the visible oval so beams enter cleanly from the horizon)
    beams = [
        # Bottom-left battery sweeping across upper-right sky
        (_searchlight_beam_pair(g, -1.48, 1.18, -math.pi * 0.34 + 0.24 * math.sin(p1 + 0.1)), _rgb(1.00, 0.68, 0.16)),
        # Bottom-right battery sweeping across upper-left sky
        (_searchlight_beam_pair(g,  1.48, 1.18, -math.pi * 0.66 - 0.24 * math.cos(p1 + 0.8)), _rgb(0.14, 0.82, 0.98)),
        # Bottom-center twin premiere trackers sweeping gently across zenith
        (_searchlight_beam_pair(g, -0.56, 1.24, -math.pi * 0.47 + 0.28 * math.sin(p2 + 1.2)), _rgb(1.00, 0.80, 0.28)),
        (_searchlight_beam_pair(g,  0.56, 1.24, -math.pi * 0.53 - 0.28 * math.sin(p1 + 2.1)), _rgb(0.18, 0.90, 0.74)),
        # Upper-horizon counter-trackers slicing across the night dome
        (_searchlight_beam_pair(g, -1.42, -1.18, math.pi * 0.33 - 0.22 * math.cos(p2 + 0.5)), _rgb(0.34, 0.60, 1.00)),
        (_searchlight_beam_pair(g,  1.42, -1.18, math.pi * 0.67 + 0.22 * math.sin(p1 + 1.6)), _rgb(1.00, 0.54, 0.18)),
    ]

    # Subtle high-altitude night-sky clouds catching the searchlight shafts
    sky_clouds = g.fbm_clouds(1.25, p1, -p1)
    haze = 0.74 + 0.36 * sky_clouds
    night_dome = (sky_clouds ** 2.0)[:, :, None] * _rgb(0.08, 0.14, 0.30) * 0.28

    field = night_dome
    for b_prof, b_col in beams:
        shaft = np.clip(b_prof * haze, 0.0, 1.35)
        # Atmospheric transmittance compositing: crossing beams glide over each other with rich color, zero white blob!
        occ = np.clip(shaft * 0.46, 0.0, 0.72)[:, :, None]
        field = field * (1.0 - occ) + shaft[:, :, None] * b_col * 1.04

    return field * g.wide_mask[:, :, None]


_RNG_C4 = np.random.default_rng(412)
_C4_N = 82
_C4_PH = _RNG_C4.uniform(0.0, 1.0, _C4_N).astype(np.float32)
# Varied individual flight angles (gentle diagonal breeze ~22° ± 28° spread, no rigid parallel rows!)
_C4_ANG = (_RNG_C4.normal(0.36, 0.34, _C4_N)).astype(np.float32)
_C4_X0 = _RNG_C4.uniform(-1.35, 1.35, _C4_N).astype(np.float32)
_C4_Y0 = _RNG_C4.uniform(-0.82, 0.82, _C4_N).astype(np.float32)
_C4_TRAVEL = _RNG_C4.uniform(1.35, 2.45, _C4_N).astype(np.float32)
_C4_SWAY_A = _RNG_C4.uniform(0.02, 0.12, _C4_N).astype(np.float32)
_C4_SWAY_P = _RNG_C4.uniform(0.0, TAU, _C4_N).astype(np.float32)
_C4_TINT = _RNG_C4.uniform(0.0, 1.0, _C4_N).astype(np.float32)
# 3 organic non-tadpole morphologies: 0 = soft round bokeh lantern, 1 = crisp star-mote, 2 = symmetric spindle
_C4_KIND = _RNG_C4.choice([0, 1, 2], _C4_N, p=[0.42, 0.34, 0.24])
_C4_BASE_SZ = _RNG_C4.uniform(0.0, 1.0, _C4_N).astype(np.float32)


def shader_correct_4(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Правильный ответ №4 (12s) — 2x slower calm celestial breeze of varied bokeh lanterns,
    twinkling motes, and symmetric light capsules drifting at varied organic angles (zero tadpoles!).
    """
    prog = (_C4_PH + tau) % 1.0  # 1 calm drift cycle per 12.0s (more than 2x slower!)
    p1 = TAU * tau
    dx = np.cos(_C4_ANG)
    dy = np.sin(_C4_ANG)
    perp_x = -dy
    perp_y = dx

    disp = (prog - 0.5) * _C4_TRAVEL
    sway = _C4_SWAY_A * np.sin(p1 + _C4_SWAY_P)
    cx = _C4_X0 + disp * dx + sway * perp_x
    cy = _C4_Y0 + disp * dy + sway * perp_y

    fade = (np.sin(np.pi * prog) ** 0.85) * (0.72 + 0.28 * np.sin(p1 * 2.0 + _C4_SWAY_P))

    # Rich harmonious gold / warm-amber / emerald-turquoise palette
    c_gold = np.array([1.00, 0.74, 0.22], dtype=np.float32)
    c_teal = np.array([0.16, 0.90, 0.72], dtype=np.float32)
    c_amber = np.array([1.00, 0.52, 0.18], dtype=np.float32)
    base_rgb = np.where(
        (_C4_TINT[:, None] < 0.45),
        c_gold[None, :],
        np.where((_C4_TINT[:, None] < 0.78), c_teal[None, :], c_amber[None, :]),
    ).astype(np.float32)

    all_px, all_py, all_sz, all_col = [], [], [], []

    # Kind 0: Soft glowing bokeh orbs
    m0 = _C4_KIND == 0
    if np.any(m0):
        all_px.append(cx[m0])
        all_py.append(cy[m0])
        all_sz.append(0.028 + 0.030 * _C4_BASE_SZ[m0])
        all_col.append(base_rgb[m0] * (fade[m0, None] * 0.78))

    # Kind 1: Crisp twinkling star-motes
    m1 = _C4_KIND == 1
    if np.any(m1):
        all_px.append(cx[m1])
        all_py.append(cy[m1])
        all_sz.append(0.010 + 0.009 * _C4_BASE_SZ[m1])
        all_col.append(base_rgb[m1] * (fade[m1, None] * 1.15))

    # Kind 2: Symmetric continuous light capsules (brightest in middle, tapering equally at BOTH ends!)
    m2 = _C4_KIND == 2
    if np.any(m2):
        half_len = 0.022 + 0.024 * _C4_BASE_SZ[m2]
        for s_frac, w_sym in ((-1.0, 0.34), (-0.5, 0.74), (0.0, 1.0), (0.5, 0.74), (1.0, 0.34)):
            off = s_frac * half_len
            all_px.append(cx[m2] + off * dx[m2])
            all_py.append(cy[m2] + off * dy[m2])
            all_sz.append(np.full(int(np.sum(m2)), 0.0135, dtype=np.float32))
            all_col.append(base_rgb[m2] * (fade[m2, None] * w_sym * 0.62))

    field = g.render_gaussian_particles(
        np.concatenate(all_px).astype(np.float32),
        np.concatenate(all_py).astype(np.float32),
        np.concatenate(all_sz).astype(np.float32),
        np.concatenate(all_col).astype(np.float32),
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 5. WRONG ANSWERS (Wormhole-Splitting Lightning Rifts, Embers, Organic Noir Twilight)
# ==============================================================================

_RNG_EMBERS = np.random.default_rng(505)
_EMB_PHASE = _RNG_EMBERS.uniform(0.0, 1.0, 125).astype(np.float32)
_EMB_LANE = _RNG_EMBERS.uniform(-0.95, 0.95, 125).astype(np.float32)
_EMB_SZ = _RNG_EMBERS.uniform(0.016, 0.042, 125).astype(np.float32)
_EMB_WOB = _RNG_EMBERS.uniform(0.0, TAU, 125).astype(np.float32)


def shader_wrong_1(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Неправильный ответ №1 — Storm clouds with jagged lightning fissures that split open
    smoothly into two diverging wormhole/portal lips and fade away into the clouds!
    """
    p1 = TAU * tau
    clouds = g.fbm_clouds(1.5, p1, -p1)
    ridges = clouds ** 2.2

    flash_field = np.zeros((g.h, g.w), dtype=np.float32)
    portal_rims = np.zeros((g.h, g.w), dtype=np.float32)
    portal_void = np.zeros((g.h, g.w), dtype=np.float32)

    # 4 staggered wormhole-lightning events: (start_tau, fx, fy, tilt_rad, length)
    rifts = [
        (0.06, -0.62, -0.22, 0.58, 0.52),
        (0.31, 0.58, 0.20, -0.76, 0.56),
        (0.57, -0.08, 0.26, 1.12, 0.50),
        (0.80, 0.24, -0.28, -0.35, 0.48),
    ]
    life = 0.24  # Each rift ignites, opens like a portal, and fades smoothly over 2.4s

    for t0, fx, fy, tilt, r_len in rifts:
        age_raw = (tau - t0) % 1.0
        if age_raw < life:
            p = age_raw / life  # 0..1 lifecycle
            fade_env = float(_smoothstep(0.0, 0.10, p)) * ((1.0 - p) ** 1.55)
            if fade_env > 0.008:
                dx = g.x_row - fx
                dy = g.y_col - fy
                ct, st = math.cos(tilt), math.sin(tilt)
                s_along = dx * ct + dy * st
                d_perp = dx * st - dy * ct

                # Jagged electric lightning fracture that relaxes slightly as the wormhole portal opens
                fine_zig = (1.0 - 0.55 * p) * (
                    0.028 * np.sin(s_along * 22.0 + 1.3) + 0.014 * np.cos(s_along * 39.0 - 0.7)
                )
                jag = 0.105 * np.sin(s_along * 8.5 + clouds * 3.8) + fine_zig
                line_d = d_perp + jag

                # Tapered lens/wormhole opening: 0 at tips, widest in center of fissure!
                along_env = np.exp(-((s_along / r_len) ** 2))
                loc = np.exp(-((dx * dx + dy * dy) / 0.48))

                # Splits from 0.0 (single crack at p=0) into two diverging portal lips up to +-0.17!
                split = 0.175 * (float(_smoothstep(0.05, 0.92, p)) ** 0.78) * along_env
                lip_w = 0.015 + 0.024 * p

                lip_plus = np.exp(-(((line_d - split) / lip_w) ** 2))
                lip_minus = np.exp(-(((line_d + split) / lip_w) ** 2))
                # Normalize at p~0 when both lips coincide so initial strike doesn't double-clip to white
                overlap_norm = 1.0 / (1.0 + np.exp(-((split / 0.018) ** 2)))

                rims = (lip_plus + lip_minus) * overlap_norm * along_env * fade_env
                # Glowing deep-violet/crimson wormhole interior between the two opened lips
                inside = (
                    _smoothstep(split + lip_w, np.maximum(0.001, split * 0.25), np.abs(line_d))
                    * (split > 0.015)
                    * along_env
                    * fade_env
                )

                portal_rims += rims
                portal_void += inside
                flash_field += loc * fade_env * (0.45 + 0.55 * float(p < 0.25))

    out = (
        ridges[:, :, None] * _rgb(0.14, 0.26, 0.60) * 0.75
        + (flash_field * clouds)[:, :, None] * _rgb(0.86, 0.14, 0.26) * 0.95
        + portal_void[:, :, None] * _rgb(0.52, 0.10, 0.46) * 0.88
        + portal_rims[:, :, None] * _rgb(0.98, 0.34, 0.50) * 1.15
    )
    return out * g.wide_mask[:, :, None]


def shader_wrong_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    prog = (_EMB_PHASE + tau) % 1.0
    px = -1.55 + prog * 3.10 + 0.08 * np.sin(p1 + _EMB_WOB)
    py = _EMB_LANE * 0.84 + 0.10 * np.cos(p1 + _EMB_WOB)

    glow = np.sin(np.pi * prog) * (0.65 + 0.35 * np.sin(p1 * 2.0 + _EMB_WOB))
    cols = np.stack([glow * 1.10, glow * 0.22, glow * 0.26], axis=-1).astype(np.float32)
    embers = g.render_gaussian_particles(px, py, _EMB_SZ, cols)

    smoke = (g.fbm_clouds(1.4, p1, p1) ** 2.4)[:, :, None] * _rgb(0.46, 0.08, 0.16) * 0.62
    return (embers + smoke) * g.wide_mask[:, :, None]


_RNG_W3 = np.random.default_rng(533)
_W3_PH = _RNG_W3.uniform(0.0, 1.0, 58).astype(np.float32)
_W3_ANG = _RNG_W3.uniform(-0.45, 1.25, 58).astype(np.float32)
_W3_X0 = _RNG_W3.uniform(-1.35, 1.35, 58).astype(np.float32)
_W3_Y0 = _RNG_W3.uniform(-0.78, 0.78, 58).astype(np.float32)
_W3_SZ = _RNG_W3.uniform(0.015, 0.044, 58).astype(np.float32)
_W3_TINT = _RNG_W3.uniform(0.0, 1.0, 58).astype(np.float32)


def shader_wrong_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Неправильный ответ №3 (Пианино Эллингтона) — Noir jazz-club twilight slats & dust wisps
    at varied intersecting angles and organic curvature instead of rigid parallel stripes.
    """
    p1 = TAU * tau
    turb = g.fbm_clouds(1.15, p1, -p1) - 0.5

    # Three gently curved twilight wave sets at distinct angles (26°, 56°, -16°)
    u1 = g.x_row * 0.89 + g.y_col * 0.45 + 0.26 * turb
    u2 = g.x_row * 0.56 + g.y_col * 0.83 - 0.22 * turb
    u3 = g.x_row * 0.96 - g.y_col * 0.28 + 0.20 * turb

    slats_blue = (0.5 + 0.5 * np.sin(u1 * 5.6 + p1)) ** 3.3
    slats_burgundy = (0.5 + 0.5 * np.cos(u2 * 4.4 - p1)) ** 3.5
    slats_violet = (0.5 + 0.5 * np.sin(u3 * 3.8 + p1 + 1.1)) ** 3.8

    # Softly drifting multi-angle dust motes in the noir light shafts
    prog = (_W3_PH + tau) % 1.0
    disp = (prog - 0.5) * 1.15
    px = _W3_X0 + disp * np.cos(_W3_ANG) + 0.06 * np.sin(p1 + _W3_PH * TAU)
    py = _W3_Y0 + disp * np.sin(_W3_ANG) + 0.06 * np.cos(p1 + _W3_PH * TAU)
    alpha = np.sin(np.pi * prog) * 0.62
    m_cols = np.stack(
        [
            alpha * (0.85 * _W3_TINT + 0.28 * (1.0 - _W3_TINT)),
            alpha * (0.20 * _W3_TINT + 0.44 * (1.0 - _W3_TINT)),
            alpha * (0.36 * _W3_TINT + 0.88 * (1.0 - _W3_TINT)),
        ],
        axis=-1,
    ).astype(np.float32)
    motes = g.render_gaussian_particles(px, py, _W3_SZ, m_cols)

    field = (
        slats_blue[:, :, None] * _rgb(0.20, 0.38, 0.80) * 0.85
        + slats_burgundy[:, :, None] * _rgb(0.80, 0.14, 0.28) * 0.78
        + slats_violet[:, :, None] * _rgb(0.46, 0.22, 0.68) * 0.52
        + motes
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 6. SPECIALS & PAUSES (Superblitz without White Burn, Color-Shifting Tea Pause, Organic Music Pause)
# ==============================================================================

def shader_sector_superblitz(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau
    d1 = g.y_col - 0.45 * g.x_row - 0.32 * math.sin(p1)
    d2 = g.y_col + 0.45 * g.x_row + 0.32 * math.cos(p1)
    d3 = g.x_row - 0.55 * math.sin(p2)

    b1 = np.exp(-((d1 / 0.032) ** 2))
    b2 = np.exp(-((d2 / 0.032) ** 2))
    b3 = np.exp(-((d3 / 0.036) ** 2))

    # Keep exact laser-blade choreography, removing the blown-out white intersection multiplier!
    cyan_blades = b1 + b2 - 0.35 * (b1 * b2)
    field = (
        cyan_blades[:, :, None] * _rgb(0.14, 0.88, 1.00) * 1.02
        + b3[:, :, None] * _rgb(1.00, 0.64, 0.14) * 1.02
    )
    return field * g.wide_mask[:, :, None]


_TEA_PALETTES = [
    # 1. Honey-Amber <-> Deep Teal-Turquoise
    (np.array([1.00, 0.62, 0.16], dtype=np.float32), np.array([0.12, 0.78, 0.82], dtype=np.float32)),
    # 2. Warm Coral-Terracotta <-> Sapphire-Azure
    (np.array([0.98, 0.44, 0.28], dtype=np.float32), np.array([0.24, 0.56, 0.98], dtype=np.float32)),
    # 3. Amethyst-Rose <-> Soft Jade-Mint (green harmonious here per user's note!)
    (np.array([0.86, 0.34, 0.78], dtype=np.float32), np.array([0.24, 0.88, 0.62], dtype=np.float32)),
    # 4. Warm Copper-Gold <-> Emerald-Teal
    (np.array([0.98, 0.72, 0.24], dtype=np.float32), np.array([0.16, 0.82, 0.68], dtype=np.float32)),
]


def shader_tea_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Чайная пауза (20s continuous loop) — Liquid silk metaball pools smoothly morphing through
    harmonious complementary color palettes over time, keeping jewel-toned saturation without grey wash!
    """
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau

    c_primary, c_comp = _cyclic_palette_mix(tau, _TEA_PALETTES)

    # Separate warm/primary and cool/complementary fluid streams so they swirl around each other vividly
    k_a = np.array([0.0, 2.0, 4.0, 6.0], dtype=np.float32)
    k_b = np.array([1.0, 3.0, 5.0, 7.0], dtype=np.float32)

    px_a = 0.96 * np.sin(p1 + k_a * 0.92) * np.cos(k_a * 1.15 + 0.28 * math.sin(p1))
    py_a = 0.54 * np.cos(p1 + k_a * 1.08)
    px_b = 0.96 * np.cos(p1 + k_b * 0.86) * np.sin(k_b * 1.22 - 0.28 * math.cos(p1))
    py_b = 0.54 * np.sin(p1 + k_b * 1.14)

    ones4 = np.ones((4, 3), dtype=np.float32) * 0.56
    field_a = g.render_gaussian_particles(px_a, py_a, 0.35, ones4)[:, :, 0]
    field_b = g.render_gaussian_particles(px_b, py_b, 0.35, ones4)[:, :, 0]

    silk_a = 0.68 + 0.32 * (0.5 + 0.5 * np.sin(field_a * 9.5 + p2)) ** 2.0
    silk_b = 0.68 + 0.32 * (0.5 + 0.5 * np.cos(field_b * 9.5 - p2)) ** 2.0

    wa = np.clip(field_a * silk_a, 0.0, 1.35)
    wb = np.clip(field_b * silk_b, 0.0, 1.35)

    # Chromatic dominance + soft silk transmittance keeps complementary hues saturated and harmonious
    out = wa[:, :, None] * c_primary[None, None, :] * 1.05
    occ_b = np.clip(wb * 0.58, 0.0, 0.78)[:, :, None]
    out = out * (1.0 - occ_b) + wb[:, :, None] * c_comp[None, None, :] * 1.05
    return out * g.wide_mask[:, :, None]


def shader_music_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Музыкальная пауза (16s continuous loop) — Multi-angle organically domain-warped concert veil
    ribbons weaving across distinct spatial paths & angles with translucent silk layering (zero white core).
    """
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau

    warp_a = g.fbm_clouds(1.25, p1, -p1) - 0.5
    warp_b = g.fbm_clouds(1.45, -p1, p1) - 0.5

    # 4 flowing silk ribbons oriented along distinct axes (+24°, -34°, +66°, -18°) AND spatially offset
    # so they weave across different parts of the ceiling rather than piling onto (0,0)!
    v1 = (-g.x_row * 0.41 + g.y_col * 0.91 - 0.24) + 0.38 * warp_a - 0.22 * np.sin(g.x_row * 1.7 - p2)
    v2 = (g.x_row * 0.56 + g.y_col * 0.83 + 0.22) + 0.36 * warp_b + 0.20 * np.cos(g.y_col * 2.0 + p1)
    v3 = (-g.x_row * 0.91 + g.y_col * 0.41 + 0.26) - 0.34 * warp_a + 0.22 * np.sin(g.y_col * 1.9 + p2)
    v4 = (g.x_row * 0.31 - g.y_col * 0.95 - 0.20) + 0.32 * (warp_a - warp_b) - 0.18 * np.cos(g.x_row * 2.1 - p1)

    ribbons = [
        (np.exp(-(((v1 - 0.18 * math.sin(p1)) / 0.145) ** 2)), _rgb(0.86, 0.22, 0.96)),
        (np.exp(-(((v2 + 0.20 * math.cos(p1)) / 0.150) ** 2)), _rgb(1.00, 0.66, 0.18)),
        (np.exp(-(((v3 - 0.18 * math.cos(p2)) / 0.145) ** 2)), _rgb(0.14, 0.78, 0.98)),
        (np.exp(-(((v4 + 0.18 * math.sin(p2)) / 0.135) ** 2)), _rgb(0.96, 0.26, 0.52)),
    ]

    field = np.zeros((g.h, g.w, 3), dtype=np.float32)
    for r_prof, r_col in ribbons:
        occ = np.clip(r_prof * 0.50, 0.0, 0.75)[:, :, None]
        field = field * (1.0 - occ) + r_prof[:, :, None] * r_col * 0.96

    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 7. FINALE (Epic Shimmering Rays + Rich Multi-Color Fireworks; Organic Rain & Drifting Bokeh)
# ==============================================================================

_RNG_FW = np.random.default_rng(707)
_FW_ANG = _RNG_FW.uniform(0.0, TAU, 62).astype(np.float32)
_FW_VEL = _RNG_FW.uniform(0.32, 1.02, 62).astype(np.float32)
_FW_SUB_TINT = _RNG_FW.uniform(0.0, 1.0, 62).astype(np.float32)

# 10 individual crown ray phases & frequencies so rotating rays fade out and reappear epically!
_RAY_ANGLES = np.linspace(0.0, TAU, 10, endpoint=False, dtype=np.float32)
_RAY_PHASES = np.array([0.0, 2.1, 4.3, 1.2, 5.1, 3.0, 0.7, 4.8, 2.6, 5.7], dtype=np.float32)
_RAY_FREQS = np.array([1.0, 2.0, 1.0, 3.0, 2.0, 1.0, 2.0, 3.0, 1.0, 2.0], dtype=np.float32)


def shader_win_znatoki(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Победа знатоков (12s) — 8 multi-hue harmonious firework bouquets (gold, emerald, amethyst,
    ruby-rose, turquoise, copper, sapphire, mint-magenta) + rotating crown rays that independently
    fade into darkness and bloom back with epic shimmer!
    """
    # 8 staggered bursts with primary + accent dual-tone palettes
    burst_specs = [
        (0.00,  0.00,  0.00, np.array([1.00, 0.76, 0.20], dtype=np.float32), np.array([1.00, 0.48, 0.16], dtype=np.float32)),
        (0.125, -0.78, 0.22, np.array([0.18, 0.94, 0.52], dtype=np.float32), np.array([0.78, 0.96, 0.30], dtype=np.float32)),
        (0.25,  0.80, -0.22, np.array([0.78, 0.30, 1.00], dtype=np.float32), np.array([0.98, 0.38, 0.76], dtype=np.float32)),
        (0.375, -0.56, -0.28, np.array([0.16, 0.84, 0.98], dtype=np.float32), np.array([0.32, 0.54, 1.00], dtype=np.float32)),
        (0.50,  0.62,  0.26, np.array([1.00, 0.28, 0.42], dtype=np.float32), np.array([1.00, 0.72, 0.24], dtype=np.float32)),
        (0.625, -0.24, 0.32, np.array([0.28, 0.92, 0.74], dtype=np.float32), np.array([1.00, 0.80, 0.28], dtype=np.float32)),
        (0.75,  0.30, -0.30, np.array([1.00, 0.56, 0.16], dtype=np.float32), np.array([0.94, 0.26, 0.56], dtype=np.float32)),
        (0.875, -0.82, -0.06, np.array([0.46, 0.56, 1.00], dtype=np.float32), np.array([0.26, 0.96, 0.62], dtype=np.float32)),
    ]

    all_px, all_py, all_sz, all_col = [], [], [], []
    for b_idx, (t0, cx, cy, col_a, col_b) in enumerate(burst_specs):
        age = (tau - t0) % 1.0
        if age < 0.46:
            p_age = age / 0.46
            dist = _FW_VEL * (1.0 - math.exp(-3.2 * p_age)) * 0.76
            ang = _FW_ANG + b_idx * 0.85
            fade = ((1.0 - p_age) ** 1.35) * float(_smoothstep(0.0, 0.08, p_age))
            twinkle = 0.68 + 0.32 * np.sin(p_age * 20.0 + _FW_ANG * 7.0)
            p_col = (_FW_SUB_TINT[:, None] * col_a[None, :] + (1.0 - _FW_SUB_TINT[:, None]) * col_b[None, :])
            for lag_mul, amp_m, sz_v in ((1.0, 1.15, 0.0175), (0.86, 0.58, 0.014)):
                all_px.append(cx + dist * lag_mul * np.cos(ang) * 1.12)
                all_py.append(cy + dist * lag_mul * np.sin(ang) * 0.88)
                all_sz.append(np.full_like(_FW_ANG, sz_v))
                amp = (fade * twinkle * amp_m)[:, None]
                all_col.append(amp * p_col)

    fireworks = np.zeros((g.h, g.w, 3), dtype=np.float32)
    if all_px:
        fireworks = g.render_gaussian_particles(
            np.concatenate(all_px).astype(np.float32),
            np.concatenate(all_py).astype(np.float32),
            np.concatenate(all_sz).astype(np.float32),
            np.concatenate(all_col).astype(np.float32),
        )

    # Rotating crown rays where individual rays independently fade out & re-appear with radial shimmer
    p1 = TAU * tau
    crown_accum = np.zeros((g.h, g.w), dtype=np.float32)
    for k in range(10):
        ray_breath = (0.5 + 0.5 * math.sin(TAU * float(_RAY_FREQS[k]) * tau + float(_RAY_PHASES[k]))) ** 2.4
        if ray_breath > 0.015:
            aim = float(_RAY_ANGLES[k]) + p1
            b = g.beam_fan(0.0, 0.0, aim, 0.135, reach=1.55)
            # Subtle radial shimmer wave traveling outward along the ray
            radial_shimmer = 0.72 + 0.28 * np.sin(g.r * 7.5 - p1 * 3.0 + float(_RAY_PHASES[k]))
            crown_accum += b * (ray_breath * radial_shimmer)

    crown_rgb = crown_accum[:, :, None] * _rgb(1.00, 0.74, 0.22) * 0.85 * g.wide_mask[:, :, None]
    return fireworks + crown_rgb


_RNG_RAIN = np.random.default_rng(709)
# Background bokeh: gentle orbital drift parameters (so bokeh slowly floats rather than staying frozen!)
_NB_N = 30
_NB_X0 = _RNG_RAIN.uniform(-1.24, 1.24, _NB_N).astype(np.float32)
_NB_Y0 = _RNG_RAIN.uniform(-0.64, 0.64, _NB_N).astype(np.float32)
_NB_RX = _RNG_RAIN.uniform(0.08, 0.24, _NB_N).astype(np.float32)
_NB_RY = _RNG_RAIN.uniform(0.06, 0.16, _NB_N).astype(np.float32)
_NB_DIR = _RNG_RAIN.choice([-1.0, 1.0], _NB_N).astype(np.float32)
_NB_PH = _RNG_RAIN.uniform(0.0, TAU, _NB_N).astype(np.float32)
_NB_TINT = _RNG_RAIN.uniform(0.0, 1.0, _NB_N).astype(np.float32)
_NB_SZ = _RNG_RAIN.uniform(0.095, 0.155, _NB_N).astype(np.float32)

# Foreground droplets/wisps: varied individual angles around general wind + varied point counts (1, 2, 4, 5)!
_FG_N = 92
_FG_PH = _RNG_RAIN.uniform(0.0, 1.0, _FG_N).astype(np.float32)
# Generally drifting toward ~58° +- 22° individual variation (natural wind chaos, not parallel!)
_FG_ANG = _RNG_RAIN.normal(1.02, 0.28, _FG_N).astype(np.float32)
_FG_X0 = _RNG_RAIN.uniform(-1.35, 1.35, _FG_N).astype(np.float32)
_FG_Y0 = _RNG_RAIN.uniform(-0.82, 0.82, _FG_N).astype(np.float32)
_FG_TRAVEL = _RNG_RAIN.uniform(1.45, 2.55, _FG_N).astype(np.float32)
_FG_SWAY = _RNG_RAIN.uniform(0.02, 0.09, _FG_N).astype(np.float32)
_FG_SWAY_PH = _RNG_RAIN.uniform(0.0, TAU, _FG_N).astype(np.float32)
# Varied droplet structures: 0 = single drop (45%), 1 = pair/doublet (22%), 2 = smooth 4-point wisp (20%), 3 = long 6-point thread (13%)
_FG_KIND = _RNG_RAIN.choice([0, 1, 2, 3], _FG_N, p=[0.45, 0.22, 0.20, 0.13])
_FG_SZ = _RNG_RAIN.uniform(0.0095, 0.0175, _FG_N).astype(np.float32)


def shader_win_viewers(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Победа телезрителей (14s) — Gently drifting nocturnal city bokeh + foreground rain/starlight
    with varied droplet counts and varied individual wind angles (zero rigid 3-dot uniformity!).
    """
    p1 = TAU * tau

    # 1. Slowly drifting & breathing background nocturnal bokeh
    bx = _NB_X0 + _NB_RX * np.cos(_NB_DIR * p1 + _NB_PH)
    by = _NB_Y0 + _NB_RY * np.sin(_NB_DIR * p1 + _NB_PH * 1.3)
    pulse = 0.52 + 0.48 * np.sin(p1 + _NB_PH)
    b_cols = np.stack(
        [
            pulse * (0.92 * _NB_TINT + 0.20 * (1.0 - _NB_TINT)),
            pulse * (0.30 * _NB_TINT + 0.42 * (1.0 - _NB_TINT)),
            pulse * (0.36 * _NB_TINT + 0.94 * (1.0 - _NB_TINT)),
        ],
        axis=-1,
    ).astype(np.float32) * 0.56
    city_bokeh = g.render_gaussian_particles(bx, by, _NB_SZ, b_cols)

    # 2. Varied foreground droplets & wind-blown silver-blue wisps
    prog = (_FG_PH + tau) % 1.0
    dx = np.cos(_FG_ANG)
    dy = np.sin(_FG_ANG)
    disp = (prog - 0.5) * _FG_TRAVEL
    sway = _FG_SWAY * np.sin(p1 + _FG_SWAY_PH)
    cx = _FG_X0 + disp * dx - sway * dy
    cy = _FG_Y0 + disp * dy + sway * dx
    fade = np.sin(np.pi * prog) ** 0.85

    all_x, all_y, all_sz, all_c = [], [], [], []
    patterns = {
        0: ((0.0, 0.95),),
        1: ((0.0, 0.88), (0.032, 0.52)),
        2: ((0.0, 0.78), (0.016, 0.85), (0.032, 0.62), (0.048, 0.34)),
        3: ((0.0, 0.65), (0.015, 0.82), (0.030, 0.88), (0.045, 0.68), (0.060, 0.44), (0.075, 0.22)),
    }
    for kind_id, taps in patterns.items():
        mk = _FG_KIND == kind_id
        if not np.any(mk):
            continue
        for lag, amp_m in taps:
            all_x.append(cx[mk] - lag * dx[mk])
            all_y.append(cy[mk] - lag * dy[mk])
            all_sz.append(_FG_SZ[mk])
            a = fade[mk] * amp_m
            all_c.append(np.stack([a * 0.62, a * 0.80, a * 1.05], axis=-1))

    threads = g.render_gaussian_particles(
        np.concatenate(all_x).astype(np.float32),
        np.concatenate(all_y).astype(np.float32),
        np.concatenate(all_sz).astype(np.float32),
        np.concatenate(all_c).astype(np.float32),
    )
    return (city_bokeh + threads) * g.wide_mask[:, :, None]


_RNG_CRYSTAL = np.random.default_rng(777)
_CR_RAD = _RNG_CRYSTAL.uniform(0.14, 1.02, 165).astype(np.float32)
_CR_ANG = _RNG_CRYSTAL.uniform(0.0, TAU, 165).astype(np.float32)
_CR_DIR = _RNG_CRYSTAL.choice([-1.0, 1.0], 165).astype(np.float32)
_CR_SZ = _RNG_CRYSTAL.uniform(0.012, 0.034, 165).astype(np.float32)
_CR_HUE = _RNG_CRYSTAL.integers(0, 4, 165)


def shader_crystal_owl(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    ang = _CR_ANG + _CR_DIR * p1
    px = _CR_RAD * np.cos(ang) * 1.48
    py = _CR_RAD * np.sin(ang) * 0.84

    sparkle = 0.45 + 0.55 * (0.5 + 0.5 * np.sin(p1 * 3.0 + _CR_ANG * 4.0)) ** 2.0
    palette = np.array(
        [
            [1.05, 1.02, 0.96],
            [1.10, 0.82, 0.30],
            [0.46, 0.92, 1.12],
            [1.02, 0.62, 0.94],
        ],
        dtype=np.float32,
    )
    cols = palette[_CR_HUE] * sparkle[:, None]
    sun_bunnies = g.render_gaussian_particles(px, py, _CR_SZ, cols)

    facets = (0.5 + 0.5 * np.cos(12.0 * g.theta + p1)) ** 3.8 * g.ang_env
    chandelier_core = (
        np.exp(-((g.r / 0.18) ** 2))[:, :, None] * _rgb(1.0, 0.86, 0.52) * 0.95
        + (facets * np.exp(-g.r / 0.45))[:, :, None] * _rgb(1.0, 0.78, 0.36) * 0.90
    )
    return (sun_bunnies + chandelier_core) * g.wide_mask[:, :, None]


def shader_credits_macabre(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    spokes_a = (0.5 + 0.5 * np.cos(8.0 * g.theta - p1)) ** 3.6 * g.ang_env
    spokes_b = (0.5 + 0.5 * np.cos(8.0 * g.theta + p1 + 0.39)) ** 3.6 * g.ang_env
    arch = np.exp(-(((g.r - 0.55 - 0.08 * np.cos(8.0 * g.theta - p1)) / 0.13) ** 2))

    field = (
        spokes_a[:, :, None] * _rgb(0.96, 0.68, 0.20) * 0.95
        + spokes_b[:, :, None] * _rgb(0.68, 0.20, 0.88) * 0.82
        + arch[:, :, None] * _rgb(0.92, 0.24, 0.32) * 0.78
    )
    return field * g.wide_mask[:, :, None]


VIDEO_SPECS: List[Tuple[str, float, Callable[[GridGeometry, float, float], np.ndarray]]] = [
    ("idle", 24.0, shader_idle),
    ("intro_queen", 14.0, shader_intro_queen),
    ("zarathustra", 12.0, shader_zarathustra),
    ("team_present", 10.0, shader_team_present),
    ("volchok", 12.0, shader_volchok),
    ("gong", 6.0, shader_gong),
    ("minute_60", 63.0, shader_timer_60),
    ("blitz_20", 24.0, shader_timer_20),
    ("black_box", 10.0, shader_black_box),
    ("correct_1", 8.0, shader_correct_1),
    ("correct_2", 8.0, shader_correct_2),
    ("correct_3", 10.0, shader_correct_3),
    ("correct_4", 12.0, shader_correct_4),
    ("wrong_1", 10.0, shader_wrong_1),
    ("wrong_2", 10.0, shader_wrong_2),
    ("wrong_3", 12.0, shader_wrong_3),
    ("sector_superblitz", 8.0, shader_sector_superblitz),
    ("tea_pause", 20.0, shader_tea_pause),
    ("music_pause", 16.0, shader_music_pause),
    ("win_znatoki", 12.0, shader_win_znatoki),
    ("win_viewers", 14.0, shader_win_viewers),
    ("crystal_owl", 10.0, shader_crystal_owl),
    ("credits_macabre", 12.0, shader_credits_macabre),
]

SPEC_BY_ID: Dict[str, Tuple[float, Callable[[GridGeometry, float, float], np.ndarray]]] = {
    cid: (dur, fn) for cid, dur, fn in VIDEO_SPECS
}

_WORKER_GRID: Optional[GridGeometry] = None


def _init_worker(render_w: int, render_h: int) -> None:
    global _WORKER_GRID
    _WORKER_GRID = GridGeometry(render_w, render_h)


def render_clip(
    grid: GridGeometry,
    clip_id: str,
    duration_s: float,
    shader_fn: Callable[[GridGeometry, float, float], np.ndarray],
    out_dir: Path,
    fps: int = 30,
    out_w: int = 1920,
    out_h: int = 1080,
    crf: int = 16,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    final_path = out_dir / f"{clip_id}.mp4"
    tmp_path = out_dir / f".{clip_id}.rendering.mp4"

    total_frames = max(1, int(round(duration_s * fps)))
    maxrate = "5500k" if duration_s >= 40.0 else "8500k"
    bufsize = "11000k" if duration_s >= 40.0 else "17000k"

    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-nostats",
        "-threads",
        "2",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{grid.w}x{grid.h}",
        "-r",
        str(fps),
        "-i",
        "-",
    ]
    if grid.w != out_w or grid.h != out_h:
        cmd.extend(["-vf", f"scale={out_w}:{out_h}:flags=lanczos"])
    cmd.extend([
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        str(crf),
        "-maxrate",
        maxrate,
        "-bufsize",
        bufsize,
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(tmp_path),
    ])

    t0 = time.monotonic()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        assert proc.stdin is not None
        for f_idx in range(total_frames):
            tau = f_idx / float(total_frames)
            t_sec = f_idx / float(fps)
            rgb_f = shader_fn(grid, tau, t_sec)
            frame_u8 = grid.to_rgb24(rgb_f, f_idx)
            proc.stdin.write(frame_u8.tobytes())
        proc.stdin.close()
        proc.stdin = None
        stderr_bytes = proc.stderr.read() if proc.stderr else b""
        rc = proc.wait()
        if rc != 0:
            raise RuntimeError(f"ffmpeg failed for {clip_id} (rc={rc}): {stderr_bytes.decode('utf-8', 'replace')[-400:]}")
    finally:
        if proc.stdin:
            proc.stdin.close()
        if proc.stderr:
            proc.stderr.close()
        if proc.poll() is None:
            proc.kill()
            proc.wait()

    tmp_path.replace(final_path)
    dur_wall = time.monotonic() - t0
    sz_kb = final_path.stat().st_size // 1024
    print(f"✓ {clip_id:20s}.mp4 | {duration_s:5.1f}s ({total_frames:4d}f) | {grid.w}x{grid.h} | {sz_kb:6d} KB | {dur_wall:5.2f}s", flush=True)
    gc.collect()
    return final_path


def _worker_render_one(args_tuple: Tuple[str, str, int, int, int, int]) -> str:
    clip_id, out_dir_str, fps, out_w, out_h, crf = args_tuple
    assert _WORKER_GRID is not None
    dur_s, fn = SPEC_BY_ID[clip_id]
    p = render_clip(_WORKER_GRID, clip_id, dur_s, fn, Path(out_dir_str), fps=fps, out_w=out_w, out_h=out_h, crf=crf)
    return str(p)


def render_contact_sheet(out_jpeg: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    grid = GridGeometry(480, 270)
    spec_map: Dict[str, Callable] = {cid: fn for cid, _, fn in VIDEO_SPECS}
    samples = [
        ("idle (Шире, teal-orange, чёткий центр->градиент)", spec_map["idle"], 0.12, 2.8),
        ("volchok (Дуги по часовой + плавные шлейфы)", spec_map["volchok"], 0.22, 2.2),
        ("black_box (Крупнее + 3 вращающихся квадрата)", spec_map["black_box"], 0.30, 3.0),
        ("correct_3 (Небесные прожектора без пересвета)", spec_map["correct_3"], 0.22, 2.2),
        ("correct_4 (2x медленнее, разные углы/формы)", spec_map["correct_4"], 0.35, 4.2),
        ("wrong_1 (Молния раскрывается порталом)", spec_map["wrong_1"], 0.17, 1.7),
        ("wrong_3 (Разные углы лучей + пылинки)", spec_map["wrong_3"], 0.28, 3.3),
        ("intro_queen (Плавная туманность + падающая звезда)", spec_map["intro_queen"], 0.13, 1.8),
        ("tea_pause (Плавная смена комплементарных цветов)", spec_map["tea_pause"], 0.38, 7.6),
        ("music_pause (Естественный хаос лент без белого)", spec_map["music_pause"], 0.30, 4.8),
        ("win_znatoki (Мерцание лучей + 8 цветов салюта)", spec_map["win_znatoki"], 0.18, 2.1),
        ("win_viewers (Плывущее боке + разный дождь)", spec_map["win_viewers"], 0.35, 4.9),
    ]

    cols, rows = 3, 4
    pad = 12
    sheet_w = cols * grid.w + (cols + 1) * pad
    sheet_h = rows * (grid.h + 26) + (rows + 1) * pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (14, 18, 28))
    draw = ImageDraw.Draw(sheet)
    font_path = "/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf"
    fnt = ImageFont.truetype(font_path, 12) if Path(font_path).is_file() else ImageFont.load_default()

    for idx, (lbl, fn, tau, t_s) in enumerate(samples):
        r_i, c_i = divmod(idx, cols)
        x0 = pad + c_i * (grid.w + pad)
        y0 = pad + r_i * (grid.h + 26 + pad)
        u8 = grid.to_rgb24(fn(grid, tau, t_s), idx).copy()
        assert int(u8[0, :, :].max()) == 0 and int(u8[-1, :, :].max()) == 0
        assert int(u8[:, 0, :].max()) == 0 and int(u8[:, -1, :].max()) == 0
        with Image.fromarray(u8, mode="RGB") as tile:
            sheet.paste(tile, (x0, y0))
        draw.rectangle([x0 - 1, y0 - 1, x0 + grid.w, y0 + grid.h], outline=(46, 58, 78), width=1)
        draw.text((x0 + 4, y0 + grid.h + 5), lbl, font=fnt, fill=(226, 232, 240))

    out_jpeg.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_jpeg, "JPEG", quality=92)
    gc.collect()
    print(f"Saved v4 HQ contact sheet -> {out_jpeg}")


def main() -> int:
    default_out = str(Path(__file__).resolve().parent.parent / "media" / "video")
    ap = argparse.ArgumentParser(description="Generate procedural ChGK ceiling video effects v4 (Native 1080p HQ)")
    ap.add_argument("--out-dir", default=default_out, help="Target directory for generated .mp4 files")
    ap.add_argument("--only", nargs="*", default=[], help="Optional subset of clip IDs to generate")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--render-width", type=int, default=1920, help="Native shader grid width (default 1920)")
    ap.add_argument("--render-height", type=int, default=1080, help="Native shader grid height (default 1080)")
    ap.add_argument("--crf", type=int, default=16, help="H.264 CRF quality (default 16)")
    ap.add_argument("--jobs", type=int, default=1, help="Parallel worker processes (default 1)")
    ap.add_argument("--contact-sheet", default="", help="Render 3x4 JPEG contact sheet instead of MP4s")
    args = ap.parse_args()

    if args.contact_sheet:
        render_contact_sheet(Path(args.contact_sheet))
        return 0

    only_set = set(args.only)
    selected = [s for s in VIDEO_SPECS if not only_set or s[0] in only_set]
    if not selected:
        print(f"No matching clip IDs for --only {args.only}", file=sys.stderr)
        return 1

    out_dir = Path(args.out_dir).resolve()
    t_all = time.monotonic()
    print(
        f"=== Generating {len(selected)} Native {args.render_width}x{args.render_height} -> "
        f"{args.width}x{args.height} @ {args.fps}fps (CRF {args.crf}, jobs={args.jobs}) ===",
        flush=True,
    )

    if args.jobs > 1 and len(selected) > 1:
        ordered = sorted(selected, key=lambda item: item[1], reverse=True)
        tasks = [(cid, str(out_dir), args.fps, args.width, args.height, args.crf) for cid, _, _ in ordered]
        with ProcessPoolExecutor(
            max_workers=args.jobs,
            initializer=_init_worker,
            initargs=(args.render_width, args.render_height),
        ) as pool:
            futures = [pool.submit(_worker_render_one, t) for t in tasks]
            for fut in as_completed(futures):
                fut.result()
    else:
        grid = GridGeometry(args.render_width, args.render_height)
        for clip_id, dur_s, fn in selected:
            render_clip(
                grid,
                clip_id,
                dur_s,
                fn,
                out_dir,
                fps=args.fps,
                out_w=args.width,
                out_h=args.height,
                crf=args.crf,
            )

    print(f"=== Completed {len(selected)} HQ 1080p v4 videos in {time.monotonic() - t_all:.1f}s ===", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
