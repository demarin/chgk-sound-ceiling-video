#!/usr/bin/env python3
"""
Procedural Ceiling Projection Video Suite Generator v3 (Native Pixel-Exact 1920x1080 HQ)
for TV «Что? Где? Когда?».

Upgrades in v3 (Native 1080p Broadcast Edition):
  1. True Native 1920x1080 Evaluation (Zero Upscaling): Every pixel of the 1920x1080 frame
     is evaluated directly in float32 without 360p->1080p bicubic upscaling, eliminating all
     pixelation and softness on full-ceiling projections.
  2. High-Bitrate Visually Lossless H.264 (`-crf 16 -preset fast -maxrate 7M -bufsize 14M`).
  3. 1080p Optical Micro-Detail Tuning: Crisp pinpoint stars, sharp SDF silver square edges
     for `black_box`, razor-clean roulette spotlight pointer for `volchok`, fine electric
     lightning veins for `wrong_1`, delicate rain threads over lush city bokeh for `win_viewers`,
     and sparkling cut-crystal sun-bunnies for `crystal_owl`.
  4. Optional C/SIMD Kernel Acceleration + LPT Multi-Core Parallelism (`--jobs`), with automatic
     pure-NumPy fallback on machines without `clang`.
  5. Strict Zero-Rectangle Guarantee: Outer frame boundary is exact `#000000` (`0,0,0`) with
     wide organic super-elliptical feathering (`wide_mask`) for uncalibrated white ceilings.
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
            int dx = x + shift;
            if (dx >= W) dx -= W;
            const float* dith = dither_row + dx * 3;

            for (int c = 0; c < 3; ++c) {
                float v = px_in[c];
                if (v <= 0.0f) {
                    px_out[c] = 0;
                    continue;
                }
                float toned = (v / sqrtf(1.0f + 0.55f * v * v)) * pm;
                if (toned <= 0.0025f) {
                    px_out[c] = 0;
                } else {
                    float d = toned + dith[c] * y_flip;
                    if (d < 0.0f) d = 0.0f;
                    if (d > 1.0f) d = 1.0f;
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

        const float a2 = sx * (0.8f * 4.3f) - t_a * 1.4f;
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

    cache_dir = Path(tempfile.gettempdir()) / "chgk-ceiling-c-cache"
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
    except OSError:
        cache_dir = Path(__file__).resolve().parent / "__pycache__"
        cache_dir.mkdir(parents=True, exist_ok=True)

    so_path = cache_dir / f"libchgk_1080p_{os.getpid()}.so"
    c_path = cache_dir / f"chgk_1080p_{os.getpid()}.c"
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
    """Precomputed 16:9 coordinates, wide organic ceiling feather mask, and BLAS/SIMD buffers."""

    def __init__(self, w: int = 1920, h: int = 1080) -> None:
        self.w = w
        self.h = h
        self.aspect = w / float(h)
        self.y_1d = np.ascontiguousarray(np.linspace(-1.0, 1.0, h, dtype=np.float32))
        self.x_1d = np.ascontiguousarray(np.linspace(-self.aspect, self.aspect, w, dtype=np.float32))

        y = self.y_1d[:, None]
        x = self.x_1d[None, :]
        # Keep 1D broadcast views for separable ops as well as contiguous 2D arrays
        self.x_row = x
        self.y_col = y
        self.x = np.broadcast_to(x, (h, w)).astype(np.float32)
        self.y = np.broadcast_to(y, (h, w)).astype(np.float32)

        self.r = np.sqrt(x * x + y * y).astype(np.float32)
        self.theta = np.arctan2(y, x).astype(np.float32)

        r2 = self.r * self.r
        self.ang_env = (r2 / (r2 + 0.035)).astype(np.float32)

        # 1. Rosette circular mask (for `idle` and central rosette effects: r_cut = 0.78)
        self.rosette_mask = (1.0 - _smoothstep(0.36, 0.78, self.r)).astype(np.float32)
        self.rosette_mask = np.where(self.r < 0.78, self.rosette_mask, 0.0).astype(np.float32)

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
        dy = self.y_1d[:, None] - py[None, :]  # (H, N)
        dx = self.x_1d[None, :] - px[:, None]  # (N, W)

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
        n2 = np.sin((sx * 0.8 + sy * 0.6) * 4.3 - t_a * 1.4) * np.cos((sy * 0.8 - sx * 0.6) * 4.1 + t_b)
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
        toned = clipped / np.sqrt(1.0 + 0.55 * clipped * clipped)
        toned *= self.particle_mask[:, :, None]
        shift = (frame_idx * 11) % self.w
        dith = np.roll(self.dither_row, -shift, axis=0)[None, :, :]
        lit = toned > 0.0025
        out = np.where(lit, np.clip(toned + dith, 0.0, 1.0), 0.0)
        out[0:2, :, :] = 0.0
        out[-2:, :, :] = 0.0
        out[:, 0:2, :] = 0.0
        out[:, -2:, :] = 0.0
        return (out * 255.0 + 0.5).astype(np.uint8)


def _rgb(r: float, g: float, b: float) -> np.ndarray:
    return np.array([r, g, b], dtype=np.float32)[None, None, :]


# ==============================================================================
# 1. IDLE — ONLY EFFECT USING SOFT CONCENTRIC CIRCLES AROUND THE PLASTER ROSETTE
# ==============================================================================

def shader_idle(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau
    warp = 0.22 * (g.cos3 * math.cos(p1) + g.sin3 * math.sin(p1))
    crest1 = (0.5 + 0.5 * np.sin(g.r * 19.0 - p1 + warp)) ** 4.2
    crest2 = (0.5 + 0.5 * np.sin(g.r * 12.5 - p2 + 1.2 - 0.4 * warp)) ** 4.8
    rosette_rim = np.exp(-((g.r - 0.13) / 0.032) ** 2) * (0.75 + 0.25 * math.sin(p1))

    c_cyan_blue = _rgb(0.28, 0.68, 1.00)
    c_warm_gold = _rgb(1.00, 0.70, 0.22)

    field = (
        crest1[:, :, None] * c_cyan_blue * 1.05
        + crest2[:, :, None] * c_warm_gold * 0.52
        + rosette_rim[:, :, None] * c_warm_gold * 0.75
    )
    return field * g.rosette_mask[:, :, None]


# ==============================================================================
# 2. OPENING BLOCK (Crisp 1080p Starfield Observatory, Premiere Spotlights, 6-Beam Club)
# ==============================================================================

_RNG_STARS = np.random.default_rng(101)
_STAR_X = _RNG_STARS.uniform(-1.60, 1.60, 210).astype(np.float32)
_STAR_Y = _RNG_STARS.uniform(-0.88, 0.88, 210).astype(np.float32)
_STAR_FREQ = _RNG_STARS.integers(1, 5, 210).astype(np.float32)
_STAR_PH = _RNG_STARS.uniform(0.0, TAU, 210).astype(np.float32)
_STAR_SZ = _RNG_STARS.uniform(0.0085, 0.024, 210).astype(np.float32)
_STAR_TINT = _RNG_STARS.uniform(0.0, 1.0, 210).astype(np.float32)


def shader_intro_queen(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    twinkle = 0.25 + 0.75 * (0.5 + 0.5 * np.sin(TAU * _STAR_FREQ * tau + _STAR_PH)) ** 2.6
    cols = np.stack(
        [
            twinkle * (0.85 + 0.25 * _STAR_TINT),
            twinkle * (0.82 + 0.15 * (1.0 - _STAR_TINT)),
            twinkle * (1.00 - 0.35 * _STAR_TINT),
        ],
        axis=-1,
    ).astype(np.float32) * 1.30
    stars = g.render_gaussian_particles(_STAR_X, _STAR_Y, _STAR_SZ, cols)

    diag = g.x_row * 0.48 + g.y_col * 0.88 + 0.14 * np.sin(g.x_row * 2.5 + p1)
    band = np.exp(-((diag / 0.34) ** 2)) * (0.55 + 0.45 * g.fbm_clouds(1.3, p1, -p1))
    nebula = band[:, :, None] * _rgb(0.58, 0.28, 0.95) * 0.65 + (band ** 2)[:, :, None] * _rgb(1.0, 0.76, 0.32) * 0.45
    return stars + nebula * g.wide_mask[:, :, None]


def shader_zarathustra(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    sweep = 0.34 * math.sin(p1)
    b_left1 = g.beam_fan(-1.55, -0.55, 0.34 + sweep * 0.7, 0.15, reach=3.5)
    b_left2 = g.beam_fan(-1.55, 0.55, -0.34 - sweep * 0.7, 0.15, reach=3.5)
    b_right1 = g.beam_fan(1.55, -0.55, math.pi - 0.34 - sweep * 0.7, 0.15, reach=3.5)
    b_right2 = g.beam_fan(1.55, 0.55, -math.pi + 0.34 + sweep * 0.7, 0.15, reach=3.5)

    beams_warm = b_left1 + b_right2
    beams_ivory = b_left2 + b_right1
    cross_flare = ((b_left1 + b_left2) * (b_right1 + b_right2)) * 1.85
    rosette_crown = np.exp(-((g.r / 0.17) ** 2)) * (0.75 + 0.25 * math.cos(p1))

    field = (
        beams_warm[:, :, None] * _rgb(1.0, 0.72, 0.20) * 0.95
        + beams_ivory[:, :, None] * _rgb(1.0, 0.90, 0.58) * 0.85
        + cross_flare[:, :, None] * _rgb(1.0, 0.98, 0.85)
        + rosette_crown[:, :, None] * _rgb(1.0, 0.84, 0.38) * 0.95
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

    rosette = np.exp(-((g.r - 0.12) / 0.025) ** 2)[:, :, None] * _rgb(1.0, 0.86, 0.42)
    body = (
        beams[:, :, None] * _rgb(1.0, 0.74, 0.22) * 1.05
        + beams_alt[:, :, None] * _rgb(0.24, 0.88, 0.82) * 0.75
        + rosette
    ) * g.wide_mask[:, :, None]
    return body + bokeh * g.wide_mask[:, :, None]


# ==============================================================================
# 3. MAIN GAMEPLAY (Roulette Beam-Arrow, Spoke Shatter Gong, Water Caustics, SDF Square)
# ==============================================================================

_RNG_SPARKS = np.random.default_rng(303)
_GONG_ANG = _RNG_SPARKS.uniform(0.0, TAU, 180).astype(np.float32)
_GONG_SPD = _RNG_SPARKS.uniform(0.32, 0.95, 180).astype(np.float32)
_GONG_SZ = _RNG_SPARKS.uniform(0.012, 0.032, 180).astype(np.float32)
_GONG_COL_T = _RNG_SPARKS.uniform(0.0, 1.0, 180).astype(np.float32)

_VOL_LAG = _RNG_SPARKS.uniform(0.04, 1.55, 100).astype(np.float32)
_VOL_PH = _RNG_SPARKS.uniform(0.0, 1.0, 100).astype(np.float32)
_VOL_SZ = _RNG_SPARKS.uniform(0.011, 0.026, 100).astype(np.float32)


def shader_volchok(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    head_ang = TAU * 2.0 * tau
    d_ang = (head_ang - g.theta) % TAU

    lead_beam = np.exp(-((np.minimum(d_ang, TAU - d_ang) / 0.068) ** 2))
    comet_tail = np.exp(-d_ang / 0.85) * (d_ang < 2.6) * _smoothstep(0.0, 0.045, d_ang)
    radial_reach = _smoothstep(0.04, 0.16, g.r) * (1.0 - _smoothstep(0.75, 1.45, g.r))

    spark_r = 0.14 + 1.05 * ((_VOL_PH + tau * 3.0) % 1.0)
    s_ang = head_ang - _VOL_LAG - 0.22 * spark_r
    px = spark_r * np.cos(s_ang) * 1.18
    py = spark_r * np.sin(s_ang) * 0.84
    fade_s = (1.0 - _VOL_LAG / 1.75) * np.sin(np.pi * ((_VOL_PH + tau * 3.0) % 1.0))
    s_cols = np.stack([fade_s * 1.20, fade_s * 0.74, fade_s * 0.22], axis=-1).astype(np.float32)
    sparks = g.render_gaussian_particles(px, py, _VOL_SZ, s_cols)

    rosette_pivot = np.exp(-((g.r - 0.10) / 0.022) ** 2)

    field = (
        (comet_tail * radial_reach)[:, :, None] * _rgb(0.96, 0.44, 0.08) * 1.10
        + (lead_beam * radial_reach)[:, :, None] * _rgb(1.00, 0.94, 0.70) * 1.50
        + rosette_pivot[:, :, None] * _rgb(1.00, 0.78, 0.30) * 1.15
    ) * g.wide_mask[:, :, None]
    return field + sparks * g.wide_mask[:, :, None]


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
        (spokes * spoke_reach * spoke_env)[:, :, None] * _rgb(1.0, 0.80, 0.34) * 1.35
        + flash[:, :, None] * _rgb(1.0, 0.90, 0.60) * 1.40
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

    r_hi = 0.88 * 0.45 * (1.0 - warn_mix) + 1.00 * 0.50 * warn_mix
    g_hi = 0.98 * 0.45 * (1.0 - warn_mix) + 0.92 * 0.50 * warn_mix
    b_hi = 1.00 * 0.45 * (1.0 - warn_mix) + 0.52 * 0.50 * warn_mix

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

    r_hi = 0.92 * 0.45 * (1.0 - warn_mix) + 1.00 * 0.50 * warn_mix
    g_hi = 1.00 * 0.45 * (1.0 - warn_mix) + 0.92 * 0.50 * warn_mix
    b_hi = 1.00 * 0.45 * (1.0 - warn_mix) + 0.55 * 0.50 * warn_mix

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


def shader_black_box(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    ang = (math.pi * 0.5) * tau
    ca, sa = math.cos(ang), math.sin(ang)
    rx = g.x_row * ca - g.y_col * sa
    ry = g.x_row * sa + g.y_col * ca

    qx = np.maximum(np.abs(rx) - 0.31, 0.0)
    qy = np.maximum(np.abs(ry) - 0.31, 0.0)
    outside_d = np.sqrt(qx * qx + qy * qy)
    inside_d = np.minimum(np.maximum(np.abs(rx) - 0.31, np.abs(ry) - 0.31), 0.0)
    sdf = outside_d + inside_d - 0.03

    # Crisp 1080p platinum-silver edge + soft volumetric aura
    square_edge = np.exp(-((sdf / 0.0135) ** 2))
    square_glow = np.exp(-((sdf / 0.080) ** 2)) * 0.44

    ang2 = -(math.pi * 0.5) * tau + math.pi * 0.25
    c2, s2 = math.cos(ang2), math.sin(ang2)
    rx2 = g.x_row * c2 - g.y_col * s2
    ry2 = g.x_row * s2 + g.y_col * c2
    sdf2 = np.maximum(np.abs(rx2), np.abs(ry2)) - 0.21
    inner_diamond = np.exp(-((sdf2 / 0.011) ** 2)) * 0.55

    p_mist = TAU * tau
    smoke = g.fbm_clouds(1.8, p_mist, -p_mist) * np.exp(-((g.r / 0.58) ** 2))

    return (
        smoke[:, :, None] * _rgb(0.30, 0.40, 0.56) * 0.55
        + square_glow[:, :, None] * _rgb(0.68, 0.80, 1.00)
        + inner_diamond[:, :, None] * _rgb(0.85, 0.92, 1.00)
        + square_edge[:, :, None] * _rgb(1.00, 1.00, 1.00) * 1.40
    ) * g.wide_mask[:, :, None]


def shader_prop_bring(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    u = g.x_row * 0.85 - g.y_col * 0.52
    v = g.x_row * 0.52 + g.y_col * 0.85
    ribbon1 = np.exp(-(((v - 0.22 * np.sin(u * 2.4 - p1)) / 0.15) ** 2))
    ribbon2 = np.exp(-(((v + 0.18 + 0.20 * np.cos(u * 2.0 - p1)) / 0.13) ** 2))
    striations = 0.65 + 0.35 * np.sin(u * 9.0 - p1 * 2.0)

    field = (
        (ribbon1 * striations)[:, :, None] * _rgb(1.0, 0.86, 0.54) * 1.05
        + ribbon2[:, :, None] * _rgb(0.95, 0.72, 0.34) * 0.70
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 4. CORRECT ANSWERS (Aurora, Champagne Bokeh, Big-Band Spotlights, Shooting Stars)
# ==============================================================================

_RNG_BOKEH = np.random.default_rng(404)
_BOK_ANG = _RNG_BOKEH.uniform(0.0, TAU, 145).astype(np.float32)
_BOK_PHASE = _RNG_BOKEH.uniform(0.0, 1.0, 145).astype(np.float32)
_BOK_SZ = _RNG_BOKEH.uniform(0.024, 0.062, 145).astype(np.float32)
_BOK_TINT = _RNG_BOKEH.uniform(0.0, 1.0, 145).astype(np.float32)

_RNG_METEOR = np.random.default_rng(408)
_MET_PHASE = _RNG_METEOR.uniform(0.0, 1.0, 75).astype(np.float32)
_MET_LANE = _RNG_METEOR.uniform(-0.82, 0.82, 75).astype(np.float32)
_MET_TINT = _RNG_METEOR.uniform(0.0, 1.0, 75).astype(np.float32)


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

    aurora = (
        c1[:, :, None] * _rgb(0.18, 1.00, 0.68) * 1.15
        + c2[:, :, None] * _rgb(1.00, 0.82, 0.26) * 1.05
        + c3[:, :, None] * _rgb(0.20, 0.88, 1.00) * 0.85
        + (c1 * c2)[:, :, None] * _rgb(1.00, 0.98, 0.82) * 0.90
    )
    return aurora * g.wide_mask[:, :, None]


def shader_correct_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    prog = (_BOK_PHASE + tau * 2.0) % 1.0
    rad = 0.06 + (prog ** 0.78) * 1.55
    swirl = _BOK_ANG + 0.65 * prog + 0.15 * np.sin(TAU * tau)
    px = rad * np.cos(swirl) * 1.08
    py = rad * np.sin(swirl) * 0.72

    alpha = np.sin(np.pi * prog) ** 0.75
    c_gold = np.array([1.15, 0.86, 0.30], dtype=np.float32)
    c_mint = np.array([0.26, 1.05, 0.76], dtype=np.float32)
    cols = (
        (_BOK_TINT[:, None] * c_gold[None, :] + (1.0 - _BOK_TINT[:, None]) * c_mint[None, :])
        * alpha[:, None]
    ).astype(np.float32)

    bokeh = g.render_gaussian_particles(px, py, _BOK_SZ * (0.7 + 0.5 * prog), cols)
    rosette_glow = np.exp(-((g.r / 0.22) ** 2))[:, :, None] * _rgb(1.0, 0.84, 0.36) * 0.65
    return bokeh + rosette_glow * g.rosette_mask[:, :, None]


def shader_correct_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau

    s1 = g.beam_fan(-1.45, -0.78, 0.52 + 0.38 * math.sin(p1), 0.135, reach=3.4)
    s2 = g.beam_fan(1.45, -0.78, math.pi - 0.52 - 0.38 * math.cos(p1), 0.135, reach=3.4)
    s3 = g.beam_fan(-1.45, 0.78, -0.52 + 0.35 * math.cos(p2), 0.135, reach=3.4)
    s4 = g.beam_fan(1.45, 0.78, -math.pi + 0.52 - 0.35 * math.sin(p1), 0.135, reach=3.4)

    gold_beams = s1 + s4
    mint_beams = s2 + s3
    hotspots = (gold_beams * mint_beams) * 2.2

    field = (
        gold_beams[:, :, None] * _rgb(1.00, 0.78, 0.22) * 1.15
        + mint_beams[:, :, None] * _rgb(0.20, 0.98, 0.74) * 1.00
        + hotspots[:, :, None] * _rgb(1.00, 1.00, 0.88)
    )
    return field * g.wide_mask[:, :, None]


def shader_correct_4(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    prog = (_MET_PHASE + tau * 2.0) % 1.0
    dir_x, dir_y = 0.92, 0.39
    perp_x, perp_y = -0.39, 0.92
    travel = -1.65 + prog * 3.30
    fade = np.sin(np.pi * prog) ** 0.7

    all_px, all_py, all_sz, all_col = [], [], [], []
    for lag, w_amp, sz_s in ((0.0, 1.25, 0.019), (0.048, 0.80, 0.016), (0.098, 0.48, 0.013), (0.152, 0.24, 0.011)):
        tr = travel - lag
        all_px.append(tr * dir_x + _MET_LANE * perp_x * 1.1)
        all_py.append(tr * dir_y + _MET_LANE * perp_y * 0.95)
        all_sz.append(np.full_like(_MET_PHASE, sz_s))
        amp = fade * w_amp
        is_gold = (_MET_TINT > 0.35).astype(np.float32)
        c = np.stack(
            [
                amp * (1.05 * is_gold + 0.30 * (1.0 - is_gold)),
                amp * (0.84 * is_gold + 1.05 * (1.0 - is_gold)),
                amp * (0.32 * is_gold + 0.78 * (1.0 - is_gold)),
            ],
            axis=-1,
        )
        all_col.append(c)

    px = np.concatenate(all_px).astype(np.float32)
    py = np.concatenate(all_py).astype(np.float32)
    sz = np.concatenate(all_sz).astype(np.float32)
    cols = np.concatenate(all_col).astype(np.float32)
    return g.render_gaussian_particles(px, py, sz, cols) * g.wide_mask[:, :, None]


# ==============================================================================
# 5. WRONG ANSWERS (Storm Lightning in Clouds, Drifting Embers, Noir Twilight Slats)
# ==============================================================================

_RNG_EMBERS = np.random.default_rng(505)
_EMB_PHASE = _RNG_EMBERS.uniform(0.0, 1.0, 125).astype(np.float32)
_EMB_LANE = _RNG_EMBERS.uniform(-0.95, 0.95, 125).astype(np.float32)
_EMB_SZ = _RNG_EMBERS.uniform(0.016, 0.042, 125).astype(np.float32)
_EMB_WOB = _RNG_EMBERS.uniform(0.0, TAU, 125).astype(np.float32)


def shader_wrong_1(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    clouds = g.fbm_clouds(1.5, p1, -p1)
    ridges = clouds ** 2.2

    flash_field = np.zeros((g.h, g.w), dtype=np.float32)
    bolt_veins = np.zeros((g.h, g.w), dtype=np.float32)
    flashes = [
        (0.18, -0.65, -0.25, 0.6),
        (0.52, 0.62, 0.22, -0.8),
        (0.82, -0.10, 0.28, 1.1),
    ]
    for center_tau, fx, fy, tilt in flashes:
        dt = min(abs(tau - center_tau), 1.0 - abs(tau - center_tau))
        env = math.exp(-((dt / 0.055) ** 2))
        if env > 0.01:
            dx = g.x_row - fx
            dy = g.y_col - fy
            loc = np.exp(-((dx * dx + dy * dy) / 0.42))
            flash_field += loc * env
            line_d = (dx * math.sin(tilt) - dy * math.cos(tilt)) + 0.14 * np.sin(
                (dx * math.cos(tilt) + dy * math.sin(tilt)) * 8.5 + clouds * 4.0
            )
            vein = np.exp(-((line_d / 0.016) ** 2)) * loc * env
            bolt_veins += vein

    out = (
        ridges[:, :, None] * _rgb(0.16, 0.28, 0.62) * 0.75
        + (flash_field * clouds)[:, :, None] * _rgb(0.98, 0.16, 0.26) * 1.35
        + bolt_veins[:, :, None] * _rgb(1.00, 0.78, 0.84) * 1.55
    )
    return out * g.wide_mask[:, :, None]


def shader_wrong_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    prog = (_EMB_PHASE + tau) % 1.0
    px = -1.55 + prog * 3.10 + 0.08 * np.sin(p1 + _EMB_WOB)
    py = _EMB_LANE * 0.84 + 0.10 * np.cos(p1 + _EMB_WOB)

    glow = np.sin(np.pi * prog) * (0.65 + 0.35 * np.sin(p1 * 2.0 + _EMB_WOB))
    cols = np.stack([glow * 1.18, glow * 0.22, glow * 0.26], axis=-1).astype(np.float32)
    embers = g.render_gaussian_particles(px, py, _EMB_SZ, cols)

    smoke = (g.fbm_clouds(1.4, p1, p1) ** 2.4)[:, :, None] * _rgb(0.46, 0.08, 0.16) * 0.62
    return (embers + smoke) * g.wide_mask[:, :, None]


def shader_wrong_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    u = g.x_row * 0.78 + g.y_col * 0.62
    v = -g.x_row * 0.62 + g.y_col * 0.78
    slats = (0.5 + 0.5 * np.sin(u * 6.5 + p1 + 0.4 * np.sin(v * 2.5 - p1))) ** 3.2
    counter = (0.5 + 0.5 * np.cos(u * 4.0 - p1)) ** 3.6

    field = (
        slats[:, :, None] * _rgb(0.22, 0.38, 0.78) * 0.92
        + counter[:, :, None] * _rgb(0.78, 0.14, 0.28) * 0.82
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 6. SPECIALS & PAUSES (Superblitz Laser Cross, Tea Liquid Silk, Concert Ribbons)
# ==============================================================================

def shader_sector_superblitz(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau
    d1 = g.y_col - 0.45 * g.x_row - 0.32 * math.sin(p1)
    d2 = g.y_col + 0.45 * g.x_row + 0.32 * math.cos(p1)
    d3 = g.x_row - 0.55 * math.sin(p2)

    b1 = np.exp(-((d1 / 0.030) ** 2))
    b2 = np.exp(-((d2 / 0.030) ** 2))
    b3 = np.exp(-((d3 / 0.034) ** 2))
    sparks = ((b1 * b2) + (b1 * b3) + (b2 * b3)) * 1.85

    field = (
        (b1 + b2)[:, :, None] * _rgb(0.16, 0.92, 1.00) * 1.15
        + b3[:, :, None] * _rgb(1.00, 0.68, 0.16) * 1.10
        + sparks[:, :, None] * _rgb(1.00, 1.00, 0.92)
    )
    return field * g.wide_mask[:, :, None]


def shader_tea_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    k = np.arange(7, dtype=np.float32)
    px = 0.95 * np.sin(p1 + k * 0.95) * np.cos(k * 1.3)
    py = 0.52 * np.cos(p1 + k * 1.15)
    cols = np.array(
        [
            [1.00, 0.62, 0.18],
            [0.95, 0.44, 0.16],
            [1.00, 0.78, 0.34],
            [0.88, 0.38, 0.24],
            [1.00, 0.68, 0.24],
            [0.92, 0.52, 0.18],
            [1.00, 0.82, 0.44],
        ],
        dtype=np.float32,
    ) * 0.62
    pools = g.render_gaussian_particles(px, py, 0.36, cols)
    silk_ridges = (0.5 + 0.5 * np.sin(pools[:, :, 0] * 7.5 + p1)) ** 2.4
    out = pools * 0.75 + silk_ridges[:, :, None] * _rgb(1.0, 0.76, 0.36) * 0.55 * np.clip(pools[:, :, 0:1] * 1.6, 0.0, 1.0)
    return out * g.wide_mask[:, :, None]


def shader_music_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau
    r1 = np.exp(-(((g.y_col - 0.30 * np.sin(g.x_row * 2.1 - p2) - 0.18) / 0.125) ** 2))
    r2 = np.exp(-(((g.y_col - 0.28 * np.cos(g.x_row * 1.8 + p1)) / 0.135) ** 2))
    r3 = np.exp(-(((g.y_col + 0.24 + 0.26 * np.sin(g.x_row * 2.5 + p2)) / 0.125) ** 2))

    field = (
        r1[:, :, None] * _rgb(0.88, 0.26, 0.96) * 1.05
        + r2[:, :, None] * _rgb(1.00, 0.78, 0.28) * 1.00
        + r3[:, :, None] * _rgb(0.28, 0.76, 1.00) * 0.90
        + (r1 * r2)[:, :, None] * _rgb(1.0, 0.95, 0.88)
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 7. FINALE (Grand Fireworks Victory, Nocturnal Rain & Bokeh, Phantom Crystal Chandelier!)
# ==============================================================================

_RNG_FW = np.random.default_rng(707)
_FW_ANG = _RNG_FW.uniform(0.0, TAU, 65).astype(np.float32)
_FW_VEL = _RNG_FW.uniform(0.35, 1.00, 65).astype(np.float32)


def shader_win_znatoki(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    burst_specs = [
        (0.00, 0.00, 0.00, np.array([1.15, 0.88, 0.30], dtype=np.float32)),
        (0.20, -0.78, 0.22, np.array([0.25, 1.10, 0.72], dtype=np.float32)),
        (0.40, 0.82, -0.20, np.array([1.15, 0.72, 0.22], dtype=np.float32)),
        (0.60, -0.58, -0.28, np.array([0.35, 0.96, 1.10], dtype=np.float32)),
        (0.80, 0.64, 0.26, np.array([1.15, 0.94, 0.52], dtype=np.float32)),
    ]

    all_px, all_py, all_sz, all_col = [], [], [], []
    for b_idx, (t0, cx, cy, base_col) in enumerate(burst_specs):
        age = (tau - t0) % 1.0
        if age < 0.52:
            p_age = age / 0.52
            dist = _FW_VEL * (1.0 - math.exp(-3.2 * p_age)) * 0.78
            ang = _FW_ANG + b_idx * 1.1
            fade = ((1.0 - p_age) ** 1.35) * float(_smoothstep(0.0, 0.08, p_age))
            twinkle = 0.72 + 0.28 * np.sin(p_age * 22.0 + _FW_ANG * 7.0)
            for lag_mul, amp_m, sz_v in ((1.0, 1.30, 0.018), (0.85, 0.68, 0.014)):
                all_px.append(cx + dist * lag_mul * np.cos(ang) * 1.12)
                all_py.append(cy + dist * lag_mul * np.sin(ang) * 0.88)
                all_sz.append(np.full_like(_FW_ANG, sz_v))
                amp = (fade * twinkle * amp_m)[:, None]
                all_col.append(amp * base_col[None, :])

    fireworks = np.zeros((g.h, g.w, 3), dtype=np.float32)
    if all_px:
        fireworks = g.render_gaussian_particles(
            np.concatenate(all_px).astype(np.float32),
            np.concatenate(all_py).astype(np.float32),
            np.concatenate(all_sz).astype(np.float32),
            np.concatenate(all_col).astype(np.float32),
        )

    p1 = TAU * tau
    crown = (0.5 + 0.5 * np.cos(10.0 * g.theta - p1 * 2.0)) ** 5.0 * g.ang_env
    crown_env = np.exp(-g.r / 1.15)
    crown_rgb = (crown * crown_env)[:, :, None] * _rgb(1.0, 0.76, 0.22) * 0.75 * g.wide_mask[:, :, None]

    return fireworks + crown_rgb


_RNG_RAIN = np.random.default_rng(709)
_RN_PHASE = _RNG_RAIN.uniform(0.0, 1.0, 85).astype(np.float32)
_RN_LANE = _RNG_RAIN.uniform(-1.35, 1.35, 85).astype(np.float32)
_RN_BOK_X = _RNG_RAIN.uniform(-1.30, 1.30, 28).astype(np.float32)
_RN_BOK_Y = _RNG_RAIN.uniform(-0.68, 0.68, 28).astype(np.float32)
_RN_BOK_PH = _RNG_RAIN.uniform(0.0, TAU, 28).astype(np.float32)
_RN_BOK_T = _RNG_RAIN.uniform(0.0, 1.0, 28).astype(np.float32)


def shader_win_viewers(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    p1 = TAU * tau
    pulse = 0.55 + 0.45 * np.sin(p1 + _RN_BOK_PH)
    b_cols = np.stack(
        [
            pulse * (0.95 * _RN_BOK_T + 0.22 * (1.0 - _RN_BOK_T)),
            pulse * (0.32 * _RN_BOK_T + 0.40 * (1.0 - _RN_BOK_T)),
            pulse * (0.36 * _RN_BOK_T + 0.95 * (1.0 - _RN_BOK_T)),
        ],
        axis=-1,
    ).astype(np.float32) * 0.58
    city_bokeh = g.render_gaussian_particles(_RN_BOK_X, _RN_BOK_Y, 0.13, b_cols)

    prog = (_RN_PHASE + tau) % 1.0
    dx, dy = 0.52, 0.85
    px_perp, py_perp = -0.85, 0.52
    tr = -1.25 + prog * 2.50
    fade = np.sin(np.pi * prog) ** 0.8

    all_x, all_y, all_c = [], [], []
    for lag, amp_m in ((0.0, 1.05), (0.036, 0.68), (0.072, 0.35)):
        t_pos = tr - lag
        all_x.append(t_pos * dx + _RN_LANE * px_perp)
        all_y.append(t_pos * dy + _RN_LANE * py_perp * 0.72)
        a = fade * amp_m
        all_c.append(np.stack([a * 0.68, a * 0.84, a * 1.15], axis=-1))

    threads = g.render_gaussian_particles(
        np.concatenate(all_x).astype(np.float32),
        np.concatenate(all_y).astype(np.float32),
        0.0125,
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
            [1.18, 1.15, 1.08],
            [1.18, 0.88, 0.36],
            [0.52, 0.98, 1.18],
            [1.10, 0.68, 0.98],
        ],
        dtype=np.float32,
    )
    cols = palette[_CR_HUE] * sparkle[:, None]
    sun_bunnies = g.render_gaussian_particles(px, py, _CR_SZ, cols)

    facets = (0.5 + 0.5 * np.cos(12.0 * g.theta + p1)) ** 3.8 * g.ang_env
    chandelier_core = (
        np.exp(-((g.r / 0.18) ** 2))[:, :, None] * _rgb(1.0, 0.96, 0.82) * 1.25
        + (facets * np.exp(-g.r / 0.45))[:, :, None] * _rgb(1.0, 0.84, 0.44) * 0.95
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
    ("idle", 12.0, shader_idle),
    ("intro_queen", 12.0, shader_intro_queen),
    ("zarathustra", 12.0, shader_zarathustra),
    ("team_present", 10.0, shader_team_present),
    ("volchok", 8.0, shader_volchok),
    ("gong", 6.0, shader_gong),
    ("minute_60", 63.0, shader_timer_60),
    ("blitz_20", 24.0, shader_timer_20),
    ("black_box", 10.0, shader_black_box),
    ("prop_bring", 10.0, shader_prop_bring),
    ("correct_1", 8.0, shader_correct_1),
    ("correct_2", 8.0, shader_correct_2),
    ("correct_3", 8.0, shader_correct_3),
    ("correct_4", 8.0, shader_correct_4),
    ("wrong_1", 10.0, shader_wrong_1),
    ("wrong_2", 10.0, shader_wrong_2),
    ("wrong_3", 10.0, shader_wrong_3),
    ("sector_superblitz", 8.0, shader_sector_superblitz),
    ("tea_pause", 12.0, shader_tea_pause),
    ("music_pause", 12.0, shader_music_pause),
    ("win_znatoki", 10.0, shader_win_znatoki),
    ("win_viewers", 12.0, shader_win_viewers),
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

    grid = GridGeometry(440, 248)
    spec_map: Dict[str, Callable] = {cid: fn for cid, _, fn in VIDEO_SPECS}
    samples = [
        ("idle (Только здесь круги у розетки)", spec_map["idle"], 0.35, 4.2),
        ("volchok (Луч-стрелка + шлейф кометы)", spec_map["volchok"], 0.18, 1.4),
        ("gong (Вспышка спиц + золотые искры)", spec_map["gong"], 0.08, 0.45),
        ("minute_60 (Водная каустика · 1080p HQ)", spec_map["minute_60"], 0.30, 18.0),
        ("black_box (Серебряный квадрат · 1080p HQ)", spec_map["black_box"], 0.35, 3.5),
        ("correct_1 (Северное сияние · Аврора)", spec_map["correct_1"], 0.25, 2.0),
        ("correct_2 (Брызги шампанского · Боке)", spec_map["correct_2"], 0.42, 3.3),
        ("correct_3 (Джазовые софиты биг-бэнда)", spec_map["correct_3"], 0.15, 1.2),
        ("wrong_1 (Грозовые тучи и зарница)", spec_map["wrong_1"], 0.18, 1.8),
        ("win_znatoki (Большой салют победы!)", spec_map["win_znatoki"], 0.32, 3.2),
        ("win_viewers (Ночной дождь и огни боке)", spec_map["win_viewers"], 0.40, 4.8),
        ("crystal_owl (Фантомная хрустальная люстра)", spec_map["crystal_owl"], 0.30, 3.0),
    ]

    cols, rows = 3, 4
    pad = 12
    sheet_w = cols * grid.w + (cols + 1) * pad
    sheet_h = rows * (grid.h + 26) + (rows + 1) * pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (14, 18, 28))
    draw = ImageDraw.Draw(sheet)
    font_path = "/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf"
    fnt = ImageFont.truetype(font_path, 13) if Path(font_path).is_file() else ImageFont.load_default()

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
    print(f"Saved v3 HQ contact sheet -> {out_jpeg}")


def main() -> int:
    default_out = str(Path(__file__).resolve().parent.parent / "media" / "video")
    ap = argparse.ArgumentParser(description="Generate procedural ChGK ceiling video effects v3 (Native 1080p HQ)")
    ap.add_argument("--out-dir", default=default_out, help="Target directory for generated .mp4 files")
    ap.add_argument("--only", nargs="*", default=[], help="Optional subset of clip IDs to generate")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--render-width", type=int, default=1920, help="Native shader grid width (default 1920, no upscale)")
    ap.add_argument("--render-height", type=int, default=1080, help="Native shader grid height (default 1080, no upscale)")
    ap.add_argument("--crf", type=int, default=16, help="H.264 CRF quality (lower = higher quality, default 16)")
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
        # Longest Processing Time (LPT) first to minimize multi-worker makespan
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

    print(f"=== Completed {len(selected)} HQ 1080p videos in {time.monotonic() - t_all:.1f}s ===", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
