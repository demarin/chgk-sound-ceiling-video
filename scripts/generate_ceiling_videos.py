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

// Dual-mode tone mapper:
// - mode == 0 (classic ecf7cc8): original per-channel `v / sqrt(1 + 0.55 * v^2)` for all 16 videos
//   that had zero white overexposure at ecf7cc8 (natural wave/layer mixing without intersection tampering).
// - mode == 1 (intersection_gradient): smooth high-brightness non-clipping roll-off + rational spillover
//   used ONLY for the 7 videos that had blown-out white intersection patches at ecf7cc8.
void tone_map_to_rgb24(
    const float* __restrict__ rgb_in,
    const float* __restrict__ p_mask,
    const float* __restrict__ dither_row,
    uint8_t* __restrict__ out_u8,
    int H,
    int W,
    int frame_idx,
    int mode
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

            if (mode == 0) {
                for (int c = 0; c < 3; ++c) {
                    const float v = px_in[c];
                    if (v <= 0.0f) {
                        px_out[c] = 0;
                        continue;
                    }
                    const float toned = (v / sqrtf(1.0f + 0.55f * v * v)) * pm;
                    if (toned <= 0.0025f) {
                        px_out[c] = 0;
                    } else {
                        float d = toned + dith[c] * y_flip;
                        if (d < 0.0f) d = 0.0f;
                        if (d > 1.0f) d = 1.0f;
                        px_out[c] = (uint8_t)(d * 255.0f + 0.5f);
                    }
                }
                continue;
            }

            float r = px_in[0] > 0.0f ? px_in[0] : 0.0f;
            float g = px_in[1] > 0.0f ? px_in[1] : 0.0f;
            float b = px_in[2] > 0.0f ? px_in[2] : 0.0f;

            float m = r > g ? r : g;
            if (b > m) m = b;

            if (m <= 0.0005f) {
                px_out[0] = 0; px_out[1] = 0; px_out[2] = 0;
                continue;
            }

            float m_toned = (1.022f * m) / sqrtf(0.62f + m * m);
            if (m_toned > 0.994f) m_toned = 0.994f;
            const float scale = m_toned / m;

            float rs = r * scale;
            float gs = g * scale;
            float bs = b * scale;

            if (m > 1.08f) {
                const float ex = m - 1.08f;
                const float sheen = (0.85f * ex * ex) / (1.15f + ex * ex);
                const float om = 1.0f - sheen;
                rs = rs * om + (m_toned * 1.000f) * sheen;
                gs = gs * om + (m_toned * 0.982f) * sheen;
                bs = bs * om + (m_toned * 0.935f) * sheen;
            }

            const float ch[3] = { rs * pm, gs * pm, bs * pm };
            for (int c = 0; c < 3; ++c) {
                if (ch[c] <= 0.0022f) {
                    px_out[c] = 0;
                } else {
                    float d = ch[c] + dith[c] * y_flip;
                    if (d < 0.0f) d = 0.0f;
                    if (d > 0.994f) d = 0.994f;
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

// Combined core + Tyndall halo sky-searchlight kernel (2x faster than separate calls)
void sky_searchlight_pair_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    float* __restrict__ out_core,
    float* __restrict__ out_beam,
    int H,
    int W,
    float ox,
    float oy,
    float aim_angle,
    float reach
) {
    const float ux = cosf(aim_angle);
    const float uy = sinf(aim_angle);
    const float inv_reach_c = 1.0f / reach;
    const float inv_reach_h = 1.0f / (reach * 0.92f);

    for (int y = 0; y < H; ++y) {
        const float dy = y_1d[y] - oy;
        float* rc = out_core + (size_t)y * W;
        float* rb = out_beam + (size_t)y * W;
        for (int x = 0; x < W; ++x) {
            const float dx = x_1d[x] - ox;
            const float along = dx * ux + dy * uy;
            if (along <= 0.0f) {
                rc[x] = 0.0f;
                rb[x] = 0.0f;
                continue;
            }
            const float perp = dx * uy - dy * ux;
            const float perp2 = perp * perp;
            const float wh = 0.044f + 0.068f * along;
            const float argh = perp2 / (wh * wh);
            if (argh > 9.5f) {
                rc[x] = 0.0f;
                rb[x] = 0.0f;
                continue;
            }
            float t_sm = along * (1.0f / 0.22f);
            if (t_sm > 1.0f) t_sm = 1.0f;
            const float sm = t_sm * t_sm * (3.0f - 2.0f * t_sm);
            const float halo = expf(-argh) * expf(-along * inv_reach_h) * sm;

            const float wc = 0.017f + 0.030f * along;
            const float argc = perp2 / (wc * wc);
            const float core = (argc < 9.5f) ? (expf(-argc) * expf(-along * inv_reach_c) * sm) : 0.0f;
            rc[x] = core;
            rb[x] = core * 0.76f + halo * 0.26f;
        }
    }
}

// Fast single-pass C kernel for `idle` two-wave interference + variable radial sharpness
void idle_waves_c(
    const float* __restrict__ r_2d,
    const float* __restrict__ cos3_2d,
    const float* __restrict__ sin3_2d,
    const float* __restrict__ exp1_2d,
    const float* __restrict__ exp2_2d,
    const float* __restrict__ mask_2d,
    float* __restrict__ out_rgb,
    int H,
    int W,
    float p1,
    float p2,
    const float* __restrict__ c_cool,
    const float* __restrict__ c_warm
) {
    const float cp1 = cosf(p1);
    const float sp1 = sinf(p1);
    const float rim_amp = (0.75f + 0.25f * sp1) * 0.75f;

    const size_t N = (size_t)H * W;
    for (size_t i = 0; i < N; ++i) {
        const float m = mask_2d[i];
        float* px = out_rgb + i * 3;
        if (m <= 0.0f) {
            px[0] = 0.0f; px[1] = 0.0f; px[2] = 0.0f;
            continue;
        }
        const float r = r_2d[i];
        const float warp = 0.22f * (cos3_2d[i] * cp1 + sin3_2d[i] * sp1);
        const float s1 = 0.5f + 0.5f * fast_sinf(r * 16.5f - p1 + warp);
        const float s2 = 0.5f + 0.5f * fast_sinf(r * 11.0f - p2 + 1.2f - 0.4f * warp);
        const float cr1 = (s1 > 1e-4f) ? expf(exp1_2d[i] * logf(s1)) : 0.0f;
        const float cr2 = (s2 > 1e-4f) ? expf(exp2_2d[i] * logf(s2)) : 0.0f;
        const float dr = (r - 0.13f) * (1.0f / 0.028f);
        const float rim = (dr * dr < 10.0f) ? (expf(-(dr * dr)) * rim_amp) : 0.0f;

        const float a1 = cr1 * 1.05f;
        const float a2 = cr2 * 0.52f + rim;
        px[0] = (a1 * c_cool[0] + a2 * c_warm[0]) * m;
        px[1] = (a1 * c_cool[1] + a2 * c_warm[1]) * m;
        px[2] = (a1 * c_cool[2] + a2 * c_warm[2]) * m;
    }
}

// Fast single-pass C kernel for `music_pause` 5 multi-harmonic sound-wave strings + crossing nodes
void music_waves_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    const float* __restrict__ wide_mask,
    const float* __restrict__ params, // n_waves * 17 floats
    int n_waves,
    float* __restrict__ out_rgb,
    int H,
    int W,
    float p1,
    float p3
) {
    for (int y = 0; y < H; ++y) {
        const float yv = y_1d[y];
        const float* wm_row = wide_mask + (size_t)y * W;
        float* row = out_rgb + (size_t)y * W * 3;
        for (int x = 0; x < W; ++x) {
            const float wm = wm_row[x];
            if (wm <= 0.0f) {
                row[x * 3 + 0] = 0.0f;
                row[x * 3 + 1] = 0.0f;
                row[x * 3 + 2] = 0.0f;
                continue;
            }
            const float xv = x_1d[x];
            float r_acc = 0.0f, g_acc = 0.0f, b_acc = 0.0f;
            float sum_c = 0.0f, sum_c2 = 0.0f;

            for (int k = 0; k < n_waves; ++k) {
                const float* p = params + k * 17;
                // 0:ca, 1:sa, 2:y_off, 3:k_fund, 4:k_over, 5:a_main, 6:a_over,
                // 7:inv_cw2, 8:inv_hw2, 9:sp1_p1, 10:sp2_p1, 11:ph0, 12:sgn1, 13:sgn2,
                // 14:col_r, 15:col_g, 16:col_b
                const float u = xv * p[0] + yv * p[1];
                const float v = -xv * p[1] + yv * p[0] - p[2];

                const float ph0 = p[11];
                const float arc_drift = 0.07f * fast_sinf(u * 1.15f + p1 * p[13] + ph0);
                // Quick vertical bounding reject before computing wave harmonics
                if (fabsf(v - arc_drift) > 0.62f) continue;

                const float uw = u * (1.0f / 1.38f);
                const float string_win = expf(-(uw * uw) * 0.85f);
                const float phrase_env = (0.62f + 0.38f * fast_sinf(u * 1.75f + p1 * p[12] + ph0)) * string_win;

                const float fm = 0.22f * fast_sinf(u * 1.4f - p1 + ph0);
                const float wave_y = phrase_env * (
                    p[5] * fast_sinf(u * p[3] + p[9] + fm + ph0)
                    + p[6] * fast_sinf(u * p[4] + p[10] + ph0 * 1.7f)
                );
                const float dist = v - wave_y - arc_drift;
                const float d2 = dist * dist;
                const float arg_h = d2 * p[8];
                if (arg_h > 9.5f) continue;

                const float halo = expf(-arg_h);
                const float arg_c = d2 * p[7];
                const float core = (arg_c < 9.5f) ? expf(-arg_c) : 0.0f;

                const float pulse = 0.80f + 0.20f * fast_sinf(u * 3.4f - p3 * (-p[12]) + ph0);
                const float strand = (core * 0.82f + halo * 0.30f) * pulse;

                r_acc += strand * p[14];
                g_acc += strand * p[15];
                b_acc += strand * p[16];

                const float cp = core * pulse;
                sum_c += cp;
                sum_c2 += cp * cp;
            }

            float pair_nodes = 0.5f * (sum_c * sum_c - sum_c2);
            if (pair_nodes > 1e-5f) {
                const float nf_halo = expf(1.10f * logf(pair_nodes)) * 1.25f;
                const float nf_core = expf(2.15f * logf(pair_nodes)) * 2.40f;
                const float nf = nf_halo + nf_core;
                r_acc += nf * 1.00f;
                g_acc += nf * 0.95f;
                b_acc += nf * 0.84f;
            }

            row[x * 3 + 0] = r_acc * wm;
            row[x * 3 + 1] = g_acc * wm;
            row[x * 3 + 2] = b_acc * wm;
        }
    }
}

// Fast single-pass clockwise circular arc-bands kernel for `volchok` (35x faster than 12 Python passes)
void volchok_arcs_c(
    const float* __restrict__ x_1d,
    const float* __restrict__ y_1d,
    const float* __restrict__ params, // N * 5 floats: (rad, rw, phi0, trail_len, w_mix)
    int n_tracks,
    float* __restrict__ out_rgb,      // H * W * 3 floats (heads_gold, trails_amber, trails_copper)
    int H,
    int W
) {
    for (int y = 0; y < H; ++y) {
        const float yv = y_1d[y];
        const float y2 = yv * yv;
        float* row = out_rgb + (size_t)y * W * 3;
        for (int x = 0; x < W; ++x) {
            const float xv = x_1d[x];
            const float r = sqrtf(xv * xv + y2);
            float h_gold = 0.0f, t_amber = 0.0f, t_copper = 0.0f;
            if (r > 0.06f && r < 0.94f) {
                const float theta = atan2f(yv, xv);
                for (int k = 0; k < n_tracks; ++k) {
                    const float* p = params + k * 5;
                    const float dr = fabsf(r - p[0]);
                    const float rw = p[1];
                    if (dr >= rw * 3.4f) continue;
                    const float ring_prof = expf(-(dr * dr) / (rw * rw));

                    float lag = p[2] - theta;
                    lag -= TAU_F * floorf(lag * INV_TAU);

                    const float trail_len = p[3];
                    if (lag >= trail_len) continue;

                    float u_fr = lag * (1.0f / 0.11f);
                    if (u_fr > 1.0f) u_fr = 1.0f;
                    const float front_rise = u_fr * u_fr * (3.0f - 2.0f * u_fr);

                    float u_tl = (lag - trail_len * 0.72f) / (trail_len * 0.28f);
                    if (u_tl < 0.0f) u_tl = 0.0f;
                    if (u_tl > 1.0f) u_tl = 1.0f;
                    const float tail_cut = 1.0f - u_tl * u_tl * (3.0f - 2.0f * u_tl);

                    const float tail_fade = expf(-lag / (trail_len * 0.44f)) * tail_cut;
                    const float arc_body = ring_prof * front_rise * tail_fade;
                    const float dn = (lag - 0.10f) * (1.0f / 0.095f);
                    const float arc_nose = (dn * dn < 9.0f) ? (ring_prof * front_rise * expf(-(dn * dn))) : 0.0f;

                    h_gold += arc_nose;
                    t_amber += arc_body * p[4];
                    t_copper += arc_body * (1.0f - p[4]);
                }
            }
            row[x * 3 + 0] = h_gold;
            row[x * 3 + 1] = t_amber;
            row[x * 3 + 2] = t_copper;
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

        # 1b. Expanded circular radial mask for `idle.mp4`: same pure circular symmetry as v3's
        # `rosette_mask` (0.36..0.78), simply extended outward (0.58..0.97) so waves travel ~50%
        # further across the ceiling before smoothly dissolving to #000000 prior to y=+-1.0!
        idle_m = 1.0 - _smoothstep(0.58, 0.97, self.r)
        self.idle_mask = np.ascontiguousarray(
            np.where(self.r < 0.975, idle_m, 0.0),
            dtype=np.float32,
        )
        # Mild radial exponent curve around v3's 4.2/4.8: crisper near center rosette (~6.4) ->
        # v3's classic 4.3 in mid-zone -> gently softer/blurrier (~2.3) as rings reach outer fade.
        self.idle_exp1 = np.ascontiguousarray(2.25 + 4.25 * np.exp(-((self.r / 0.50) ** 1.4)), dtype=np.float32)
        self.idle_exp2 = np.ascontiguousarray(2.55 + 4.55 * np.exp(-((self.r / 0.50) ** 1.4)), dtype=np.float32)
        self.r_contig = np.ascontiguousarray(self.r, dtype=np.float32)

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
        self.cos3_contig = np.ascontiguousarray(self.cos3, dtype=np.float32)
        self.sin3_contig = np.ascontiguousarray(self.sin3, dtype=np.float32)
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

    def to_rgb24(self, rgb_float: np.ndarray, frame_idx: int, intersection_gradient: bool = False) -> np.ndarray:
        mode = 1 if intersection_gradient else 0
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
                ctypes.c_int(mode),
            )
            return self._out_u8

        clipped = np.maximum(rgb_float, 0.0)
        shift = (frame_idx * 11) % self.w
        dith = np.roll(self.dither_row, -shift, axis=0)[None, :, :]

        if not intersection_gradient:
            toned = (clipped / np.sqrt(1.0 + 0.55 * clipped * clipped)) * self.particle_mask[:, :, None]
            lit = toned > 0.0025
            out = np.where(lit, np.clip(toned + dith, 0.0, 1.0), 0.0)
        else:
            m = np.max(clipped, axis=-1, keepdims=True)
            safe_m = np.where(m > 1e-5, m, 1.0)
            m_toned = np.minimum((1.022 * m) / np.sqrt(0.62 + m * m), 0.994)
            scale = np.where(m > 1e-5, m_toned / safe_m, 0.0)
            sat = clipped * scale

            ex = np.maximum(m - 1.08, 0.0)
            sheen = (0.85 * ex * ex) / (1.15 + ex * ex)
            incand = m_toned * np.array([[[1.000, 0.982, 0.935]]], dtype=np.float32)
            toned = (sat * (1.0 - sheen) + incand * sheen) * self.particle_mask[:, :, None]
            lit = toned > 0.0022
            out = np.where(lit, np.clip(toned + dith, 0.0, 0.994), 0.0)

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
    # 1. Cinema Teal <-> Warm Burnt Orange-Amber
    (_rgb(0.10, 0.72, 0.98), _rgb(1.00, 0.52, 0.16)),
    # 2. Classic Cobalt-Azure <-> Warm Gold (v3 heritage pair)
    (_rgb(0.24, 0.64, 1.00), _rgb(1.00, 0.70, 0.22)),
    # 3. Velvet Indigo-Amethyst <-> Warm Sunset Peach-Amber (no green)
    (_rgb(0.52, 0.34, 0.98), _rgb(1.00, 0.58, 0.26)),
]


def shader_idle(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Preserves v3's exact two-wave radial interference & emergence/dissolution choreography
    (`r * 16.5` at 1x speed beating against `r * 11.0` at 2x speed with 3-lobe breathing warp),
    while:
      - running 1.5x slower (36s loop with 2/4 cycles => 18s/9s periods vs v3's 12s/6s),
      - extending circular wave reach from r=0.36..0.78 out to r=0.58..0.97,
      - starting slightly crisper near the rosette and softening toward the outer fade,
      - smoothly morphing across complementary non-green pairs (Teal-Orange, Cobalt-Gold, Indigo-Peach).
    """
    p1 = TAU * 2.0 * tau  # 18.0s period over 36.0s loop (exact 1.5x slower than v3's 12.0s!)
    p2 = TAU * 4.0 * tau  #  9.0s period over 36.0s loop (exact 1.5x slower than v3's  6.0s!)

    c_cool, c_warm = _cyclic_palette_mix(tau, _IDLE_PALETTES)

    if g._c_lib is not None:
        cc = np.ascontiguousarray(c_cool.reshape(3), dtype=np.float32)
        cw = np.ascontiguousarray(c_warm.reshape(3), dtype=np.float32)
        out = np.empty((g.h, g.w, 3), dtype=np.float32)
        g._c_lib.idle_waves_c(
            g.r_contig.ctypes.data_as(ctypes.c_void_p),
            g.cos3_contig.ctypes.data_as(ctypes.c_void_p),
            g.sin3_contig.ctypes.data_as(ctypes.c_void_p),
            g.idle_exp1.ctypes.data_as(ctypes.c_void_p),
            g.idle_exp2.ctypes.data_as(ctypes.c_void_p),
            g.idle_mask.ctypes.data_as(ctypes.c_void_p),
            out.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(g.h),
            ctypes.c_int(g.w),
            ctypes.c_float(p1),
            ctypes.c_float(p2),
            cc.ctypes.data_as(ctypes.c_void_p),
            cw.ctypes.data_as(ctypes.c_void_p),
        )
        return out

    warp = 0.22 * (g.cos3 * math.cos(p1) + g.sin3 * math.sin(p1))
    crest1 = (0.5 + 0.5 * np.sin(g.r * 16.5 - p1 + warp)) ** g.idle_exp1
    crest2 = (0.5 + 0.5 * np.sin(g.r * 11.0 - p2 + 1.2 - 0.4 * warp)) ** g.idle_exp2
    rosette_rim = np.exp(-((g.r - 0.13) / 0.028) ** 2) * (0.75 + 0.25 * math.sin(p1))

    field = (
        crest1[:, :, None] * c_cool * 1.05
        + crest2[:, :, None] * c_warm * 0.52
        + rosette_rim[:, :, None] * c_warm * 0.75
    )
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
    b_left1 = g.beam_fan(-1.55, -0.55, 0.34 + sweep * 0.7, 0.145, reach=3.5)
    b_left2 = g.beam_fan(-1.55, 0.55, -0.34 - sweep * 0.7, 0.145, reach=3.5)
    b_right1 = g.beam_fan(1.55, -0.55, math.pi - 0.34 - sweep * 0.7, 0.145, reach=3.5)
    b_right2 = g.beam_fan(1.55, 0.55, -math.pi + 0.34 + sweep * 0.7, 0.145, reach=3.5)

    beams_warm = b_left1 + b_right2
    beams_ivory = b_left2 + b_right1
    # Dual-scale golden crossing bloom + blazing focal diamond apex where fan beams intersect!
    cross_overlap = (b_left1 + b_left2) * (b_right1 + b_right2) + (b_left1 * b_left2) + (b_right1 * b_right2)
    cross_bloom = (cross_overlap ** 1.25) * 1.35
    cross_apex = (cross_overlap ** 2.60) * 5.20
    rosette_crown = np.exp(-((g.r / 0.17) ** 2)) * (0.65 + 0.25 * math.cos(p1))

    field = (
        beams_warm[:, :, None] * _rgb(1.00, 0.68, 0.18) * 0.84
        + beams_ivory[:, :, None] * _rgb(0.96, 0.80, 0.38) * 0.78
        + cross_bloom[:, :, None] * _rgb(1.00, 0.88, 0.48)
        + cross_apex[:, :, None] * _rgb(1.00, 0.96, 0.78)
        + rosette_crown[:, :, None] * _rgb(1.00, 0.80, 0.32) * 0.78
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
    cw_spin = TAU * 2.0 * tau  # 2 seamless clockwise revolutions over 12.0s

    if g._c_lib is not None:
        params = np.array(
            [[rad, rw, math.radians(deg0) + cw_spin, trail_len, w_mix] for rad, rw, deg0, trail_len, w_mix in _VOLCHOK_TRACKS],
            dtype=np.float32,
        )
        buf = np.empty((g.h, g.w, 3), dtype=np.float32)
        g._c_lib.volchok_arcs_c(
            g.x_1d.ctypes.data_as(ctypes.c_void_p),
            g.y_1d.ctypes.data_as(ctypes.c_void_p),
            params.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(len(_VOLCHOK_TRACKS)),
            buf.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(g.h),
            ctypes.c_int(g.w),
        )
        heads_gold = buf[:, :, 0]
        trails_amber = buf[:, :, 1]
        trails_copper = buf[:, :, 2]
    else:
        heads_gold = np.zeros((g.h, g.w), dtype=np.float32)
        trails_amber = np.zeros((g.h, g.w), dtype=np.float32)
        trails_copper = np.zeros((g.h, g.w), dtype=np.float32)

        for rad, rw, deg0, trail_len, w_mix in _VOLCHOK_TRACKS:
            dr = np.abs(g.r - rad)
            ring_prof = np.where(dr < rw * 3.4, np.exp(-((dr / rw) ** 2)), 0.0).astype(np.float32)

            phi0 = math.radians(deg0) + cw_spin
            lag = (phi0 - g.theta) % TAU

            front_rise = _smoothstep(0.0, 0.11, lag)
            tail_fade = np.exp(-lag / (trail_len * 0.44)) * (1.0 - _smoothstep(trail_len * 0.72, trail_len, lag))
            arc_body = ring_prof * front_rise * tail_fade
            arc_nose = ring_prof * front_rise * np.exp(-(((lag - 0.10) / 0.095) ** 2))

            heads_gold += arc_nose
            trails_amber += arc_body * w_mix
            trails_copper += arc_body * (1.0 - w_mix)

    rosette_ring = np.exp(-((g.r - 0.095) / 0.016) ** 2) * 0.68

    field = (
        trails_copper[:, :, None] * _rgb(0.92, 0.34, 0.10) * 1.00
        + trails_amber[:, :, None] * _rgb(1.00, 0.64, 0.14) * 1.05
        + heads_gold[:, :, None] * _rgb(1.00, 0.86, 0.42) * 0.95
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
    # Dual-scale caustic nodes: soft ridge glow + dazzling pinpoint optical glint at 2/3-ridge vertices!
    cusps = (caustics * caustics) * np.sqrt(caustics) + ((caustics * (1.0 / 1.48)) ** 5.2) * 1.45

    r_base = 0.20 * 0.76 * (1.0 - warn_mix) + 1.00 * 0.84 * warn_mix
    g_base = 0.80 * 0.76 * (1.0 - warn_mix) + 0.60 * 0.84 * warn_mix
    b_base = 1.00 * 0.76 * (1.0 - warn_mix) + 0.12 * 0.84 * warn_mix

    r_hi = 0.56 * 0.46 * (1.0 - warn_mix) + 1.00 * 0.52 * warn_mix
    g_hi = 0.96 * 0.46 * (1.0 - warn_mix) + 0.88 * 0.52 * warn_mix
    b_hi = 1.00 * 0.46 * (1.0 - warn_mix) + 0.44 * 0.52 * warn_mix

    wm = g.wide_mask
    web = np.empty((g.h, g.w, 3), dtype=np.float32)
    web[:, :, 0] = (caustics * r_base + cusps * r_hi) * wm
    web[:, :, 1] = (caustics * g_base + cusps * g_hi) * wm
    web[:, :, 2] = (caustics * b_base + cusps * b_hi) * wm

    if t >= 50.6:
        prog_10s = min(1.0, max(0.0, (t - 51.0) / 10.0))
        om = 1.0 - prog_10s
        # Exact true circle (g.r): smoothly sweeps in from outer wings (1.68) into full 360° circle (0.92)
        # and contracts down to the central table rosette (0.14) while completely erasing waves outside!
        wall_r = 0.14 + 0.78 * om + 0.76 * (om ** 4.5)
        pulse = 0.78 + 0.22 * math.sin(TAU * 2.0 * (t - 51.0))
        rim = np.exp(-(((g.r - wall_r) / 0.048) ** 2)) * warn_mix * pulse * wm
        outside_cut = _smoothstep(wall_r - 0.015, wall_r + 0.040, g.r)
        inside_arena = (1.0 - outside_cut * warn_mix).astype(np.float32)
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
    cusps = (caustics * caustics) * np.sqrt(caustics) + ((caustics * (1.0 / 1.48)) ** 5.2) * 1.45

    r_base = 0.16 * 0.80 * (1.0 - warn_mix) + 1.00 * 0.86 * warn_mix
    g_base = 0.88 * 0.80 * (1.0 - warn_mix) + 0.58 * 0.86 * warn_mix
    b_base = 0.92 * 0.80 * (1.0 - warn_mix) + 0.14 * 0.86 * warn_mix

    r_hi = 0.54 * 0.46 * (1.0 - warn_mix) + 1.00 * 0.52 * warn_mix
    g_hi = 0.98 * 0.46 * (1.0 - warn_mix) + 0.88 * 0.52 * warn_mix
    b_hi = 0.98 * 0.46 * (1.0 - warn_mix) + 0.44 * 0.52 * warn_mix

    prog_20 = min(1.0, max(0.0, (t - 0.1) / 20.0))
    om = 1.0 - prog_20
    # Exact true circle (g.r) eating all caustic waves & glints outside itself as space closes to the rosette
    wall_r = 0.14 + 0.78 * om + 0.74 * (om ** 4.0)
    pulse = 1.0 - 0.20 * warn_mix + 0.20 * warn_mix * math.sin(TAU * 2.5 * max(0.0, t - 15.0))
    rim = np.exp(-(((g.r - wall_r) / 0.044) ** 2)) * (0.68 + 0.56 * warn_mix) * pulse * g.wide_mask
    inside = (1.0 - _smoothstep(wall_r - 0.015, wall_r + 0.040, g.r)) * g.wide_mask

    rim_r = 0.28 * (1.0 - warn_mix) + 1.00 * warn_mix
    rim_g = 0.92 * (1.0 - warn_mix) + 0.72 * warn_mix
    rim_b = 1.00 * (1.0 - warn_mix) + 0.22 * warn_mix

    web = np.empty((g.h, g.w, 3), dtype=np.float32)
    web[:, :, 0] = (caustics * r_base + cusps * r_hi) * inside + rim * rim_r
    web[:, :, 1] = (caustics * g_base + cusps * g_hi) * inside + rim * rim_g
    web[:, :, 2] = (caustics * b_base + cusps * b_hi) * inside + rim * rim_b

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

    edges = e1 * 1.15 + e2 * 0.95 + e3 * 0.90
    auras = g1 * 0.44 + g2 * 0.38 + g3 * 0.36

    return (
        smoke[:, :, None] * _rgb(0.30, 0.40, 0.56) * 0.55
        + auras[:, :, None] * _rgb(0.68, 0.80, 1.00)
        + edges[:, :, None] * _rgb(0.96, 0.98, 1.00) * 1.30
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

    # Dual-scale aurora fold intersections: rich chromatic bloom + high-luminance focal crest!
    p12 = c1 * c2
    p13 = c1 * c3
    p23 = c2 * c3
    cross_12 = (p12 ** 1.25) * 1.20 + (p12 ** 2.50) * 2.60
    cross_13 = (p13 ** 1.25) * 1.15 + (p13 ** 2.50) * 2.50
    cross_23 = (p23 ** 1.25) * 1.15 + (p23 ** 2.50) * 2.50

    aurora = (
        c1[:, :, None] * _rgb(0.14, 0.96, 0.64) * 0.86
        + c2[:, :, None] * _rgb(1.00, 0.76, 0.22) * 0.82
        + c3[:, :, None] * _rgb(0.18, 0.82, 1.00) * 0.76
        + cross_12[:, :, None] * _rgb(0.88, 1.00, 0.68)
        + cross_13[:, :, None] * _rgb(0.54, 1.00, 0.94)
        + cross_23[:, :, None] * _rgb(1.00, 0.96, 0.74)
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


def _searchlight_beam_layers(
    g: GridGeometry, ox: float, oy: float, aim: float, reach: float = 3.6
) -> Tuple[np.ndarray, np.ndarray]:
    """Collimated crisp xenon sky-searchlight core + soft Tyndall atmospheric scatter cone."""
    if g._c_lib is not None:
        out_core = np.empty((g.h, g.w), dtype=np.float32)
        out_beam = np.empty((g.h, g.w), dtype=np.float32)
        g._c_lib.sky_searchlight_pair_c(
            g.x_1d.ctypes.data_as(ctypes.c_void_p),
            g.y_1d.ctypes.data_as(ctypes.c_void_p),
            out_core.ctypes.data_as(ctypes.c_void_p),
            out_beam.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(g.h),
            ctypes.c_int(g.w),
            ctypes.c_float(ox),
            ctypes.c_float(oy),
            ctypes.c_float(aim),
            ctypes.c_float(reach),
        )
        return out_core, out_beam
    core = g.sky_searchlight(ox, oy, aim, r0=0.017, div_k=0.030, reach=reach)
    halo = g.sky_searchlight(ox, oy, aim, r0=0.044, div_k=0.068, reach=reach * 0.92)
    return core, core * 0.76 + halo * 0.26


def shader_correct_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Правильный ответ №3 (Sing, Sing, Sing) — Premiere Sky-Tracker Searchlights mounted beyond
    the horizon, sweeping collimated beams high across the night-sky dome with TRUE physical
    additive light and bright focal sky-crossing accents (zero flat huge white pancakes)!
    """
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau

    specs = [
        (-1.48,  1.18, -math.pi * 0.34 + 0.24 * math.sin(p1 + 0.1), _rgb(1.00, 0.68, 0.16)),
        ( 1.48,  1.18, -math.pi * 0.66 - 0.24 * math.cos(p1 + 0.8), _rgb(0.14, 0.82, 0.98)),
        (-0.56,  1.24, -math.pi * 0.46 + 0.28 * math.sin(p2 + 1.2), _rgb(1.00, 0.80, 0.28)),
        ( 0.56,  1.24, -math.pi * 0.54 - 0.28 * math.sin(p1 + 2.1), _rgb(0.18, 0.90, 0.74)),
        (-1.42, -1.18,  math.pi * 0.33 - 0.22 * math.cos(p2 + 0.5), _rgb(0.32, 0.62, 1.00)),
        ( 1.42, -1.18,  math.pi * 0.67 + 0.22 * math.sin(p1 + 1.6), _rgb(1.00, 0.56, 0.18)),
    ]

    sky_clouds = g.fbm_clouds(1.25, p1, -p1)
    haze = 0.78 + 0.32 * sky_clouds
    field = (sky_clouds ** 2.0)[:, :, None] * _rgb(0.07, 0.12, 0.26) * 0.24

    sum_cores = np.zeros((g.h, g.w), dtype=np.float32)
    sum_cores_sq = np.zeros((g.h, g.w), dtype=np.float32)

    # Pure physical additive superposition of all 6 searchlight beams!
    for ox, oy, aim, b_col in specs:
        core, beam_prof = _searchlight_beam_layers(g, ox, oy, aim)
        shaft = beam_prof * haze
        field = field + shaft[:, :, None] * b_col * 0.88
        c_h = core * haze
        sum_cores += c_h
        sum_cores_sq += c_h * c_h

    # Dual-scale xenon sky-crossing accent: soft halo + blazing maximum-brightness focal diamond!
    pairwise_cross = np.maximum(0.5 * (sum_cores * sum_cores - sum_cores_sq), 0.0)
    cross_flare = (pairwise_cross ** 1.05) * 1.95 + (pairwise_cross ** 1.95) * 5.40
    field = field + cross_flare[:, :, None] * _rgb(1.00, 0.96, 0.84)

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
        slats_blue[:, :, None] * _rgb(0.22, 0.38, 0.78) * 0.90
        + slats_burgundy[:, :, None] * _rgb(0.78, 0.14, 0.28) * 0.82
        + slats_violet[:, :, None] * _rgb(0.46, 0.22, 0.68) * 0.50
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

    b1 = np.exp(-((d1 / 0.031) ** 2))
    b2 = np.exp(-((d2 / 0.031) ** 2))
    b3 = np.exp(-((d3 / 0.035) ** 2))

    # True additive laser blades + maximum-punch star-point focal flare right at the laser crossings!
    p_cc = b1 * b2
    p_cg = (b1 + b2) * b3
    cyan_cross = (p_cc ** 1.05) * 1.85 + (p_cc ** 2.10) * 3.40
    gold_cross = (p_cg ** 1.05) * 1.85 + (p_cg ** 2.10) * 3.40
    field = (
        (b1 + b2)[:, :, None] * _rgb(0.14, 0.88, 1.00) * 0.90
        + b3[:, :, None] * _rgb(1.00, 0.64, 0.14) * 0.92
        + cyan_cross[:, :, None] * _rgb(0.76, 0.99, 1.00)
        + gold_cross[:, :, None] * _rgb(1.00, 0.95, 0.76)
    )
    return field * g.wide_mask[:, :, None]


# 5 cohesive full-scene liquid-silk chapters for `tea_pause` (28s loop):
# Starts with 100% pure classic warm Tea shades (Ceylon amber, honey, steeped copper — exact beloved v3 feel!),
# holds a pure dwell plateau in each mood, and smoothly pours the ENTIRE ceiling from one harmonious
# shade family into the next around the color wheel before returning seamlessly to pure Tea.
_TEA_CHAPTERS = [
    # Chapter 0: 100% Pure Classic Tea (Ceylon Amber, Honey Gold, Steeped Copper)
    (
        np.array([
            [1.00, 0.62, 0.18],
            [0.95, 0.44, 0.15],
            [1.00, 0.78, 0.32],
            [0.88, 0.38, 0.20],
            [1.00, 0.68, 0.22],
            [0.92, 0.52, 0.17],
            [1.00, 0.82, 0.40],
        ], dtype=np.float32),
        np.array([1.00, 0.78, 0.36], dtype=np.float32),
    ),
    # Chapter 1: Karkade Hibiscus & Warm Rose-Copper Tea
    (
        np.array([
            [0.98, 0.32, 0.38],
            [0.88, 0.22, 0.34],
            [1.00, 0.54, 0.44],
            [0.82, 0.24, 0.44],
            [0.96, 0.40, 0.36],
            [0.90, 0.28, 0.40],
            [1.00, 0.62, 0.52],
        ], dtype=np.float32),
        np.array([1.00, 0.56, 0.52], dtype=np.float32),
    ),
    # Chapter 2: Velvet Evening Amethyst & Indigo-Plum
    (
        np.array([
            [0.72, 0.28, 0.96],
            [0.54, 0.22, 0.88],
            [0.86, 0.44, 0.98],
            [0.44, 0.26, 0.92],
            [0.78, 0.34, 0.94],
            [0.60, 0.24, 0.90],
            [0.90, 0.52, 1.00],
        ], dtype=np.float32),
        np.array([0.84, 0.54, 1.00], dtype=np.float32),
    ),
    # Chapter 3: Serene Jade-Turquoise & Seafoam Oolong
    (
        np.array([
            [0.14, 0.82, 0.78],
            [0.12, 0.66, 0.74],
            [0.28, 0.92, 0.80],
            [0.14, 0.72, 0.62],
            [0.18, 0.86, 0.72],
            [0.12, 0.62, 0.68],
            [0.36, 0.94, 0.84],
        ], dtype=np.float32),
        np.array([0.38, 0.94, 0.82], dtype=np.float32),
    ),
    # Chapter 4: Linden Blossom, Sage-Honey & Warm Apricot Gold (bridges smoothly back to Ceylon Tea)
    (
        np.array([
            [0.96, 0.78, 0.26],
            [0.86, 0.68, 0.22],
            [1.00, 0.86, 0.38],
            [0.74, 0.76, 0.28],
            [0.98, 0.74, 0.24],
            [0.88, 0.64, 0.20],
            [1.00, 0.88, 0.44],
        ], dtype=np.float32),
        np.array([1.00, 0.86, 0.42], dtype=np.float32),
    ),
]


def _tea_chapter_weights(u: float, n_chapters: int = 5) -> List[float]:
    """
    Exact partition-of-unity plateau weights (`sum == 1.0`):
    Holds 100.0% pure single-chapter color inside each chapter's dwell plateau (`d <= 0.30`),
    and smoothly transitions ONLY between adjacent harmonious neighbors (`0.30 < d < 0.70`).
    """
    weights: List[float] = []
    for c in range(n_chapters):
        diff = abs(u - (c / float(n_chapters)))
        d = min(diff, 1.0 - diff) * n_chapters
        if d <= 0.30:
            weights.append(1.0)
        elif d >= 0.70:
            weights.append(0.0)
        else:
            s = (d - 0.30) / 0.40
            weights.append(1.0 - s * s * (3.0 - 2.0 * s))
    return weights


def shader_tea_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Чайная пауза (28s continuous loop) — Starts 100% in rich warm Tea tones (exact v3 liquid-silk feel),
    holds pure-color chapters so the whole ceiling shares one unified atmosphere, and gently pours the
    entire story from one harmonious shade family into the next.
    """
    p1 = TAU * 2.0 * tau  # 2 gentle spatial orbits over 28s (14s per silk orbit, calm & meditative)
    k = np.arange(7, dtype=np.float32)
    px = 0.95 * np.sin(p1 + k * 0.95) * np.cos(k * 1.30)
    py = 0.52 * np.cos(p1 + k * 1.15)

    # Shift phase by -0.04 so tau=0.00 begins right at the start of the 100% Pure Tea dwell plateau!
    # Tiny per-pool lag (0.014 * k) makes color transitions gently flow across the pools while still
    # leaving a multi-second window in every chapter where ALL 7 pools are 100% pure in that single mood!
    n_ch = len(_TEA_CHAPTERS)
    cols = np.zeros((7, 3), dtype=np.float32)
    for idx_k in range(7):
        u_k = (tau - 0.035 - 0.012 * idx_k) % 1.0
        w_list = _tea_chapter_weights(u_k, n_ch)
        for c_idx, w_c in enumerate(w_list):
            if w_c > 0.0:
                cols[idx_k] += w_c * _TEA_CHAPTERS[c_idx][0][idx_k]
    cols *= 0.62

    u_ridge = (tau - 0.07) % 1.0
    w_ridge = _tea_chapter_weights(u_ridge, n_ch)
    ridge_rgb = sum(w_c * _TEA_CHAPTERS[c_idx][1] for c_idx, w_c in enumerate(w_ridge) if w_c > 0.0)

    pools = g.render_gaussian_particles(px, py, 0.36, cols)
    lum = 0.38 * pools[:, :, 0] + 0.42 * pools[:, :, 1] + 0.20 * pools[:, :, 2]
    silk_ridges = (0.5 + 0.5 * np.sin(lum * 7.5 + p1)) ** 2.4
    out = (
        pools * 0.75
        + (silk_ridges * np.clip(lum * 1.60, 0.0, 1.0) * 0.55)[:, :, None] * ridge_rgb[None, None, :]
    )
    return out * g.wide_mask[:, :, None]


def shader_music_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Музыкальная пауза (18s continuous loop) — Living Acoustic Sound-Wave Strings:
    5 multi-harmonic audio waveforms (bass, melody, chord, counter-melody, treble overtone)
    gently fanned at natural angles (-16°..+14°), breathing in rhythmic crescendo/decrescendo
    wave-packets with crisp glowing string cores, soft acoustic halos, and bright additive
    accents where sound waves cross!
    """
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau
    p3 = TAU * 3.0 * tau

    # Each sound-wave strand:
    # (angle_deg, y_offset, k_fund, k_over, amp_main, amp_over, core_w, halo_w, speed_m1, speed_m2, ph_shift, rgb_col)
    wave_specs = [
        # 1. Warm Golden-Amber Lead Melody Wave (rich 2-harmonic vocal/sax waveform)
        (-7.0,  -0.06, 4.2,  8.6, 0.24, 0.085, 0.024, 0.088, -2.0,  3.0, 0.0,  _rgb(1.00, 0.68, 0.18)),
        # 2. Electric Magenta-Violet Bass / Cello Wave (deeper sweeping fundamental + warm overtone)
        ( 9.5,   0.11, 3.1,  6.4, 0.27, 0.075, 0.028, 0.098,  1.0, -2.0, 1.4,  _rgb(0.88, 0.22, 0.96)),
        # 3. Cyan-Azure Harmonic Wave (expressive acoustic oscillation)
        (-15.5,  0.17, 5.1, 10.4, 0.21, 0.070, 0.022, 0.082, -3.0,  1.0, 2.7,  _rgb(0.14, 0.82, 1.00)),
        # 4. Rose-Coral Counter-Melody Wave
        ( 14.0, -0.18, 4.6,  9.2, 0.22, 0.075, 0.023, 0.084,  2.0, -3.0, 4.1,  _rgb(0.98, 0.28, 0.50)),
        # 5. Delicate Turquoise-Champagne Treble Overtone Ripple (higher-frequency musical shimmer)
        ( 2.0,   0.02, 7.2, 13.5, 0.15, 0.055, 0.017, 0.064, -3.0, -2.0, 5.2,  _rgb(0.32, 0.96, 0.80)),
    ]

    if g._c_lib is not None:
        p_rows = []
        for ang_deg, y_off, k_fund, k_over, a_main, a_over, core_w, halo_w, sp1, sp2, ph0, w_col in wave_specs:
            ang = math.radians(ang_deg) + 0.05 * math.sin(p1 + ph0)
            c_flat = w_col.reshape(3)
            p_rows.append([
                math.cos(ang),
                math.sin(ang),
                y_off,
                k_fund,
                k_over,
                a_main,
                a_over,
                1.0 / (core_w * core_w),
                1.0 / (halo_w * halo_w),
                sp1 * p1,
                sp2 * p1,
                ph0,
                1.0 if sp1 > 0 else -1.0,
                1.0 if sp2 > 0 else -1.0,
                float(c_flat[0]),
                float(c_flat[1]),
                float(c_flat[2]),
            ])
        params = np.ascontiguousarray(p_rows, dtype=np.float32)
        out = np.empty((g.h, g.w, 3), dtype=np.float32)
        g._c_lib.music_waves_c(
            g.x_1d.ctypes.data_as(ctypes.c_void_p),
            g.y_1d.ctypes.data_as(ctypes.c_void_p),
            g.wide_mask.ctypes.data_as(ctypes.c_void_p),
            params.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(len(wave_specs)),
            out.ctypes.data_as(ctypes.c_void_p),
            ctypes.c_int(g.h),
            ctypes.c_int(g.w),
            ctypes.c_float(p1),
            ctypes.c_float(p3),
        )
        return out

    field = np.zeros((g.h, g.w, 3), dtype=np.float32)
    sum_cores = np.zeros((g.h, g.w), dtype=np.float32)
    sum_cores_sq = np.zeros((g.h, g.w), dtype=np.float32)

    for (
        ang_deg,
        y_off,
        k_fund,
        k_over,
        a_main,
        a_over,
        core_w,
        halo_w,
        sp1,
        sp2,
        ph0,
        w_col,
    ) in wave_specs:
        ang = math.radians(ang_deg) + 0.05 * math.sin(p1 + ph0)
        ca, sa = math.cos(ang), math.sin(ang)
        u = g.x_row * ca + g.y_col * sa
        v = -g.x_row * sa + g.y_col * ca - y_off

        # Acoustic wave-packet envelope: tapers like a vibrating string toward outer ends
        # and breathes rhythmically in musical phrases along `u`
        string_window = np.exp(-((u / 1.38) ** 2) * 0.85)
        phrase_env = (0.62 + 0.38 * np.sin(u * 1.75 + p1 * (1.0 if sp1 > 0 else -1.0) + ph0)) * string_window

        # Multi-harmonic musical waveform (fundamental + overtone + subtle frequency modulation)
        fm = 0.22 * np.sin(u * 1.4 - p1 + ph0)
        wave_y = phrase_env * (
            a_main * np.sin(u * k_fund + sp1 * p1 + fm + ph0)
            + a_over * np.sin(u * k_over + sp2 * p1 + ph0 * 1.7)
        )
        # Gentle large-scale arc drift so strings float naturally rather than sitting on dead-straight axes
        arc_drift = 0.07 * np.sin(u * 1.15 + p2 * 0.5 * (1.0 if sp2 > 0 else -1.0) + ph0)
        dist = v - wave_y - arc_drift

        core = np.exp(-((dist / core_w) ** 2))
        halo = np.exp(-((dist / halo_w) ** 2))

        # Subtle longitudinal acoustic energy pulses traveling along the wave string
        pulse = 0.80 + 0.20 * np.sin(u * 3.4 - p3 * (1.0 if sp1 < 0 else -1.0) + ph0)
        strand = (core * 0.82 + halo * 0.30) * pulse

        # Pure physical additive light!
        field = field + strand[:, :, None] * w_col
        c_p = core * pulse
        sum_cores += c_p
        sum_cores_sq += c_p * c_p

    # Bright acoustic resonance accents right where vibrating sound-wave strings intersect!
    pairwise_nodes = np.maximum(0.5 * (sum_cores * sum_cores - sum_cores_sq), 0.0)
    node_flare = (pairwise_nodes ** 1.10) * 1.25 + (pairwise_nodes ** 2.15) * 2.40
    field = field + node_flare[:, :, None] * _rgb(1.00, 0.95, 0.84)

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


_RNG_AF = np.random.default_rng(791)
_AF_N = 115
_AF_PH = _RNG_AF.uniform(0.0, 1.0, _AF_N).astype(np.float32)
_AF_ANG0 = _RNG_AF.uniform(0.0, TAU, _AF_N).astype(np.float32)
_AF_RAD0 = _RNG_AF.uniform(0.14, 0.36, _AF_N).astype(np.float32)
_AF_RAD_SPAN = _RNG_AF.uniform(0.45, 0.92, _AF_N).astype(np.float32)
_AF_SPIN = _RNG_AF.uniform(-0.55, 0.55, _AF_N).astype(np.float32)
_AF_SZ = _RNG_AF.uniform(0.011, 0.032, _AF_N).astype(np.float32)
_AF_HUE = _RNG_AF.integers(0, 3, _AF_N)


def shader_award_fanfare(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Фанфары награждения (14s seamless loop) — Ceremonial golden laurel wreath ribbons
    gracefully embracing the central ceiling rosette + gently rising champagne, imperial-gold,
    and rose-bronze stardust bokeh motes.
    """
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau

    # Two mirrored ceremonial laurel-wreath light arcs around r ~ 0.42..0.68
    # Modulated with 6 soft leaf-plume undulations that ripple gently upward toward the crown
    leaf_ripple_a = 0.055 * np.sin(6.0 * g.theta - p2) + 0.028 * np.cos(3.0 * g.theta + p1)
    leaf_ripple_b = 0.050 * np.cos(6.0 * g.theta + p2 + 0.8) + 0.025 * np.sin(4.0 * g.theta - p1)

    r_wreath_inner = 0.43 + leaf_ripple_a
    r_wreath_outer = 0.61 + leaf_ripple_b

    # Bilateral laurel symmetry: fuller on the two lateral flanks (cos^2 theta), tapering gracefully at top & bottom clasps
    bilateral = 0.42 + 0.58 * (np.cos(g.theta + 0.18 * math.sin(p1)) ** 2)
    plume_mod_a = (0.55 + 0.45 * np.cos(10.0 * g.theta - p2)) ** 1.6
    plume_mod_b = (0.55 + 0.45 * np.sin(10.0 * g.theta + p2)) ** 1.6

    ribbon_inner = np.exp(-(((g.r - r_wreath_inner) / 0.068) ** 2)) * bilateral * plume_mod_a * g.ang_env
    ribbon_outer = np.exp(-(((g.r - r_wreath_outer) / 0.082) ** 2)) * bilateral * plume_mod_b * g.ang_env
    soft_aura = np.exp(-(((g.r - 0.52) / 0.22) ** 2)) * (0.68 + 0.32 * np.sin(2.0 * g.theta - p1))

    # Gentle warm medallion halo around the central ceiling rosette
    rosette_breath = 0.84 + 0.16 * math.sin(p1)
    rosette_halo = np.exp(-((g.r / 0.21) ** 2)) * rosette_breath * g.rosette_mask

    # Rising & spiralling ceremonial champagne / gold / rose-bronze stardust bokeh
    prog = (_AF_PH + tau) % 1.0
    rad = _AF_RAD0 + (prog ** 0.85) * _AF_RAD_SPAN
    ang = _AF_ANG0 + _AF_SPIN * prog + 0.08 * np.sin(p1 + _AF_ANG0)
    px = rad * np.cos(ang) * 1.34
    py = rad * np.sin(ang) * 0.82

    fade = (np.sin(np.pi * prog) ** 1.25) * (0.65 + 0.35 * np.sin(p2 + _AF_ANG0 * 3.0))
    palette = np.array(
        [
            [1.04, 0.78, 0.24],  # Imperial gold
            [1.02, 0.92, 0.68],  # Warm champagne-platinum
            [0.98, 0.52, 0.32],  # Ceremonial rose-bronze
        ],
        dtype=np.float32,
    )
    p_cols = (palette[_AF_HUE] * fade[:, None] * 0.86).astype(np.float32)
    stardust = g.render_gaussian_particles(px, py, _AF_SZ * (0.78 + 0.38 * prog), p_cols)

    wreath_rgb = (
        ribbon_inner[:, :, None] * _rgb(1.00, 0.76, 0.22) * 0.92
        + ribbon_outer[:, :, None] * _rgb(0.96, 0.54, 0.26) * 0.78
        + soft_aura[:, :, None] * _rgb(0.62, 0.30, 0.58) * 0.34
        + rosette_halo[:, :, None] * _rgb(1.00, 0.84, 0.44) * 0.74
    )
    return (wreath_rgb + stardust) * g.wide_mask[:, :, None]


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


# ONLY the 7 videos that originally had blown-out white intersection patches at commit ecf7cc8:
INTERSECTION_GRADIENT_IDS = frozenset({
    "zarathustra",
    "correct_3",
    "music_pause",
    "correct_1",
    "minute_60",
    "blitz_20",
    "sector_superblitz",
})


VIDEO_SPECS: List[Tuple[str, float, Callable[[GridGeometry, float, float], np.ndarray]]] = [
    ("idle", 36.0, shader_idle),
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
    ("tea_pause", 28.0, shader_tea_pause),
    ("music_pause", 18.0, shader_music_pause),
    ("win_znatoki", 12.0, shader_win_znatoki),
    ("win_viewers", 14.0, shader_win_viewers),
    ("crystal_owl", 10.0, shader_crystal_owl),
    ("award_fanfare", 14.0, shader_award_fanfare),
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
        "-aq-mode",
        "3",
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

    use_ix_grad = clip_id in INTERSECTION_GRADIENT_IDS
    t0 = time.monotonic()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        assert proc.stdin is not None
        for f_idx in range(total_frames):
            tau = f_idx / float(total_frames)
            t_sec = f_idx / float(fps)
            rgb_f = shader_fn(grid, tau, t_sec)
            frame_u8 = grid.to_rgb24(rgb_f, f_idx, intersection_gradient=use_ix_grad)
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
        ("idle (Как v3, но шире, 1.5x медленнее, teal-orange)", spec_map["idle"], 0.05, 1.8),
        ("volchok (Дуги по часовой + плавные шлейфы)", spec_map["volchok"], 0.22, 2.6),
        ("black_box (Крупнее + 3 вращающихся квадрата)", spec_map["black_box"], 0.30, 3.0),
        ("correct_3 (Небесные прожектора + яркие перекрёстки)", spec_map["correct_3"], 0.22, 2.2),
        ("correct_4 (2x медленнее, разные углы/формы)", spec_map["correct_4"], 0.35, 4.2),
        ("wrong_1 (Молния раскрывается порталом)", spec_map["wrong_1"], 0.17, 1.7),
        ("wrong_3 (Разные углы лучей + пылинки)", spec_map["wrong_3"], 0.28, 3.3),
        ("intro_queen (Плавная туманность + падающая звезда)", spec_map["intro_queen"], 0.13, 1.8),
        ("tea_pause (Чайный старт -> смена оттенков всей сцены)", spec_map["tea_pause"], 0.03, 0.8),
        ("music_pause (Живые звуковые волны + яркие узлы)", spec_map["music_pause"], 0.12, 2.1),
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
        cid_lbl = lbl.split(" ", 1)[0]
        u8 = grid.to_rgb24(fn(grid, tau, t_s), idx, intersection_gradient=(cid_lbl in INTERSECTION_GRADIENT_IDS)).copy()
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
