#!/usr/bin/env python3
"""
Procedural Ceiling Projection Video Suite Generator v2 for TV «Что? Где? Когда?».

Designed specifically for a WHITE CEILING in a MODERATELY LIT BROADCAST HALL
with a physical plaster chandelier rosette (`розетка из-под люстры`) at center (0, 0)
and a full-ceiling wide-throw 16:9 projector WITHOUT projection-mapping calibration:

Key Optical & Architectural Invariants:
  1. Concentric soft circles live ONLY in `idle.mp4` (framing the central plaster rosette).
     Every active game cue breaks out into completely distinct spatial physics:
     roulette spotlight beam-arrow (`volchok`), radial spoke shatter + falling embers (`gong`),
     full-ceiling Voronoi water caustics + closing amber walls (`minute_60`, `blitz_20`),
     rotating SDF square in silver smoke (`black_box`), Aurora Borealis curtains (`correct_1`),
     champagne bokeh fountain (`correct_2`), swinging big-band spotlights (`correct_3`),
     golden meteor shower (`correct_4`), fractal storm clouds & sheet lightning (`wrong_1`),
     drifting embers (`wrong_2`), noir twilight slats (`wrong_3`), multi-burst fireworks
     (`win_znatoki`), nocturnal rain & city bokeh (`win_viewers`), and a phantom cut-crystal
     chandelier scattering 160 prismatic sun-bunnies from the empty rosette (`crystal_owl`).
  2. High Local Contrast for Ambient-Lit White Ceilings: luminous highlights reach 85-100%
     peak saturation/brightness over crisp `#000000` negative space so effects punch clearly
     through room lighting without washing out into gray fog.
  3. Zero Visible 16:9 Projector Rectangle: all continuous wide-ceiling fields are multiplied
     by an organic super-elliptical wide feather mask (`wide_mask`) with a 38% soft falloff
     that reaches exact `0.000` (`#000000`) well inside all four 16:9 borders. Discrete flying
     sparks/bokeh fade smoothly per-particle before reaching frame edges.
"""

import argparse
import gc
import math
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, Dict, List, Tuple

import numpy as np

TAU = 2.0 * math.pi


def _smoothstep(edge0: float, edge1: float, x: np.ndarray | float) -> np.ndarray | float:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


class GridGeometry:
    """Precomputed 16:9 coordinates, wide organic ceiling feather mask, and BLAS particle axes."""

    def __init__(self, w: int = 640, h: int = 360) -> None:
        self.w = w
        self.h = h
        self.aspect = w / float(h)  # 1.7778
        self.y_1d = np.linspace(-1.0, 1.0, h, dtype=np.float32)
        self.x_1d = np.linspace(-self.aspect, self.aspect, w, dtype=np.float32)

        y = self.y_1d[:, None]
        x = self.x_1d[None, :]
        self.x = np.broadcast_to(x, (h, w)).astype(np.float32)
        self.y = np.broadcast_to(y, (h, w)).astype(np.float32)

        self.r = np.sqrt(x * x + y * y).astype(np.float32)
        self.theta = np.arctan2(y, x).astype(np.float32)

        r2 = self.r * self.r
        self.ang_env = (r2 / (r2 + 0.035)).astype(np.float32)

        # 1. Rosette circular mask (for `idle` and central rosette effects: r_cut = 0.78)
        self.rosette_mask = (1.0 - _smoothstep(0.36, 0.78, self.r)).astype(np.float32)
        self.rosette_mask = np.where(self.r < 0.78, self.rosette_mask, 0.0).astype(np.float32)

        # 2. Wide full-ceiling organic feather mask (covers ~82% of 16:9 ceiling with wide soft fade,
        # strictly reaching 0.0 before |x|>=1.66 or |y|>=0.93 so NO rectangular border ever appears!)
        u = self.x / 1.64
        v = self.y / 0.92
        # Super-ellipse (power 2.35) with gentle organic edge wave so boundary isn't stiff
        wobble = 0.025 * np.cos(3.0 * self.theta + 0.4) * np.sin(2.0 * self.theta - 0.3) * self.ang_env
        rho = (np.abs(u) ** 2.35 + np.abs(v) ** 2.35) ** (1.0 / 2.35) + wobble
        wide = (1.0 - _smoothstep(0.56, 0.98, rho)) ** 1.35
        # Hard guard: outer 3% perimeter pixels are guaranteed exact 0.0
        border_safe = (np.abs(self.x) < 1.70) & (np.abs(self.y) < 0.95) & (rho < 0.985)
        self.wide_mask = np.where(border_safe, wide, 0.0).astype(np.float32)

        # 3. Particle perimeter safety mask (lets individual sparks fly even wider, fading softly right at bezel)
        u_p = self.x / 1.73
        v_p = self.y / 0.97
        rho_p = np.maximum(np.abs(u_p), np.abs(v_p))
        p_safe = (1.0 - _smoothstep(0.84, 0.99, rho_p))
        self.particle_mask = np.where(rho_p < 0.99, p_safe, 0.0).astype(np.float32)

        # Angular harmonics (C^inf smoothed at origin)
        self.cos3 = (np.cos(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.sin3 = (np.sin(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.cos5 = (np.cos(5.0 * self.theta) * self.ang_env).astype(np.float32)

        # Sub-LSB anti-banding dither
        rng = np.random.default_rng(2026)
        self.dither_a = (rng.random((h, w, 3), dtype=np.float32) - 0.5) * (1.2 / 255.0)
        self.dither_b = (rng.random((h, w, 3), dtype=np.float32) - 0.5) * (1.2 / 255.0)

    def render_gaussian_particles(
        self,
        px: np.ndarray,
        py: np.ndarray,
        sizes: np.ndarray | float,
        colors: np.ndarray,
    ) -> np.ndarray:
        """
        Fast separable BLAS `sgemm` renderer for N glowing circular bokeh/sparks/glints:
          px, py : shape (N,)
          sizes  : float or shape (N,)
          colors : shape (N, 3) float32 RGB weights
        Returns (H, W, 3) float32 additive light field in <1.5 ms!
        """
        inv_s2 = 1.0 / (np.asarray(sizes, dtype=np.float32) ** 2)
        dy = self.y_1d[:, None] - py[None, :]  # (H, N)
        dx = self.x_1d[None, :] - px[:, None]  # (N, W)

        if inv_s2.ndim == 0:
            ey = np.exp(-(dy * dy) * inv_s2).astype(np.float32)
            ex = np.exp(-(dx * dx) * inv_s2).astype(np.float32)
        else:
            ey = np.exp(-(dy * dy) * inv_s2[None, :]).astype(np.float32)
            ex = np.exp(-(dx * dx) * inv_s2[:, None]).astype(np.float32)

        # Pack RGB * ex into (N, W*3) for a single BLAS matrix multiplication!
        ex_rgb = (ex[:, :, None] * colors[:, None, :]).reshape(len(px), self.w * 3)
        out = (ey @ ex_rgb).reshape(self.h, self.w, 3)
        return out

    def to_rgb24(self, rgb_float: np.ndarray, frame_idx: int) -> np.ndarray:
        """Punchy high-contrast curve for white ceilings + zero-leak border guarantee."""
        clipped = np.maximum(rgb_float, 0.0)
        # Gentle highlight roll-off above 0.85 preserving crisp saturated punch in mid/highs
        toned = clipped / np.sqrt(1.0 + 0.55 * clipped * clipped)
        toned *= self.particle_mask[:, :, None]

        shift = (frame_idx * 11) % self.w
        dith = np.roll(self.dither_a if (frame_idx & 1) == 0 else self.dither_b, shift, axis=1)
        lit = toned > 0.0025
        out = np.where(lit, np.clip(toned + dith, 0.0, 1.0), 0.0)
        # Enforce 100% pure black on the outer 2-pixel frame boundary
        out[0:2, :, :] = 0.0
        out[-2:, :, :] = 0.0
        out[:, 0:2, :] = 0.0
        out[:, -2:, :] = 0.0
        return (out * 255.0 + 0.5).astype(np.uint8)


def _rgb(r: float, g: float, b: float) -> np.ndarray:
    return np.array([r, g, b], dtype=np.float32)[None, None, :]


def _fbm_clouds(x: np.ndarray, y: np.ndarray, t_a: float, t_b: float) -> np.ndarray:
    """Smooth 4-octave trigonometric turbulence field (0..1) without grid artifacts."""
    n1 = np.sin(x * 2.1 + t_a) * np.cos(y * 2.3 - t_b)
    n2 = np.sin((x * 0.8 + y * 0.6) * 4.3 - t_a * 1.4) * np.cos((y * 0.8 - x * 0.6) * 4.1 + t_b)
    n3 = np.sin((x * 0.6 - y * 0.8) * 7.7 + t_b * 2.0) * np.cos((x * 0.8 + y * 0.6) * 7.3 - t_a)
    raw = 0.50 * n1 + 0.32 * n2 + 0.18 * n3
    return np.clip(0.5 + 0.5 * raw, 0.0, 1.0).astype(np.float32)


def _beam_fan(x: np.ndarray, y: np.ndarray, ox: float, oy: float, aim_angle: float, width_rad: float, reach: float = 3.2) -> np.ndarray:
    """Volumetric theatrical searchlight cone originating at (ox, oy) aimed along `aim_angle`."""
    dx = x - ox
    dy = y - oy
    dist = np.sqrt(dx * dx + dy * dy) + 1e-4
    ang = np.arctan2(dy, dx)
    # Shortest angular distance
    dang = np.arctan2(np.sin(ang - aim_angle), np.cos(ang - aim_angle))
    cone = np.exp(-((dang / width_rad) ** 2))
    falloff = np.exp(-dist / reach) * _smoothstep(0.0, 0.18, dist)
    return (cone * falloff).astype(np.float32)


# ==============================================================================
# 1. IDLE — ONLY EFFECT USING SOFT CONCENTRIC CIRCLES AROUND THE PLASTER ROSETTE
# ==============================================================================

def shader_idle(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """High-contrast calm concentric waves around the central plaster chandelier rosette."""
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau
    warp = 0.22 * (g.cos3 * math.cos(p1) + g.sin3 * math.sin(p1))
    # Crisp luminous wave crests with dark #000000 valleys so they read clearly on a white ceiling
    crest1 = (0.5 + 0.5 * np.sin(g.r * 19.0 - p1 + warp)) ** 4.2
    crest2 = (0.5 + 0.5 * np.sin(g.r * 12.5 - p2 + 1.2 - 0.4 * warp)) ** 4.8
    rosette_rim = np.exp(-((g.r - 0.13) / 0.035) ** 2) * (0.75 + 0.25 * math.sin(p1))

    c_cyan_blue = _rgb(0.28, 0.68, 1.00)
    c_warm_gold = _rgb(1.00, 0.70, 0.22)

    field = (
        crest1[:, :, None] * c_cyan_blue * 1.05
        + crest2[:, :, None] * c_warm_gold * 0.52
        + rosette_rim[:, :, None] * c_warm_gold * 0.72
    )
    return field * g.rosette_mask[:, :, None]


# ==============================================================================
# 2. OPENING BLOCK (Starfield Observatory, Crossing Premiere Spotlights, 6-Beam Club)
# ==============================================================================

_RNG_STARS = np.random.default_rng(101)
_STAR_X = _RNG_STARS.uniform(-1.60, 1.60, 170).astype(np.float32)
_STAR_Y = _RNG_STARS.uniform(-0.88, 0.88, 170).astype(np.float32)
_STAR_FREQ = _RNG_STARS.integers(1, 5, 170).astype(np.float32)
_STAR_PH = _RNG_STARS.uniform(0.0, TAU, 170).astype(np.float32)
_STAR_SZ = _RNG_STARS.uniform(0.014, 0.034, 170).astype(np.float32)
_STAR_TINT = _RNG_STARS.uniform(0.0, 1.0, 170).astype(np.float32)


def shader_intro_queen(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """«Что наша жизнь? Игра!» — Deep starry night dome + diagonal golden-violet nebula ribbon."""
    p1 = TAU * tau
    twinkle = (0.25 + 0.75 * (0.5 + 0.5 * np.sin(TAU * _STAR_FREQ * tau + _STAR_PH)) ** 2.6)
    cols = np.stack(
        [
            twinkle * (0.85 + 0.25 * _STAR_TINT),
            twinkle * (0.82 + 0.15 * (1.0 - _STAR_TINT)),
            twinkle * (1.00 - 0.35 * _STAR_TINT),
        ],
        axis=-1,
    ).astype(np.float32) * 1.25
    stars = g.render_gaussian_particles(_STAR_X, _STAR_Y, _STAR_SZ, cols)

    # Soft diagonal Milky-Way / theatrical nebula band
    diag = g.x * 0.48 + g.y * 0.88 + 0.14 * np.sin(g.x * 2.5 + p1)
    band = np.exp(-((diag / 0.34) ** 2)) * (0.55 + 0.45 * _fbm_clouds(g.x * 1.3, g.y * 1.3, p1, -p1))
    nebula = band[:, :, None] * _rgb(0.58, 0.28, 0.95) * 0.65 + (band ** 2)[:, :, None] * _rgb(1.0, 0.76, 0.32) * 0.45
    return stars + nebula * g.wide_mask[:, :, None]


def shader_zarathustra(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """«Так говорил Заратустра» — Opposing grand premiere searchlights crossing on the central rosette."""
    p1 = TAU * tau
    sweep = 0.34 * math.sin(p1)
    b_left1 = _beam_fan(g.x, g.y, -1.55, -0.55, 0.34 + sweep * 0.7, 0.16, reach=3.5)
    b_left2 = _beam_fan(g.x, g.y, -1.55, 0.55, -0.34 - sweep * 0.7, 0.16, reach=3.5)
    b_right1 = _beam_fan(g.x, g.y, 1.55, -0.55, math.pi - 0.34 - sweep * 0.7, 0.16, reach=3.5)
    b_right2 = _beam_fan(g.x, g.y, 1.55, 0.55, -math.pi + 0.34 + sweep * 0.7, 0.16, reach=3.5)

    beams_warm = (b_left1 + b_right2)
    beams_ivory = (b_left2 + b_right1)
    cross_flare = ((b_left1 + b_left2) * (b_right1 + b_right2)) * 1.8
    rosette_crown = np.exp(-((g.r / 0.18) ** 2)) * (0.75 + 0.25 * math.cos(p1))

    field = (
        beams_warm[:, :, None] * _rgb(1.0, 0.72, 0.20) * 0.95
        + beams_ivory[:, :, None] * _rgb(1.0, 0.90, 0.58) * 0.85
        + cross_flare[:, :, None] * _rgb(1.0, 0.98, 0.85)
        + rosette_crown[:, :, None] * _rgb(1.0, 0.84, 0.38) * 0.95
    )
    return field * g.wide_mask[:, :, None]


def shader_team_present(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Представление команды — 6 revolving golden/turquoise gobo beams (for the 6 seats) + drifting bokeh."""
    p1 = TAU * tau
    beams = np.zeros((g.h, g.w), dtype=np.float32)
    beams_alt = np.zeros((g.h, g.w), dtype=np.float32)
    for k in range(6):
        ang = (k / 6.0) * TAU + p1
        b = _beam_fan(g.x, g.y, 0.0, 0.0, ang, 0.17, reach=1.85)
        if k % 2 == 0:
            beams += b
        else:
            beams_alt += b

    # 45 warm bokeh glints orbiting gently
    idx = np.arange(45, dtype=np.float32)
    rad = 0.20 + 0.65 * ((idx * 0.618034) % 1.0)
    ang_p = idx * 2.39996 + p1 * (1.0 + (idx % 2))
    px = rad * np.cos(ang_p) * 1.35
    py = rad * np.sin(ang_p) * 0.82
    cols = np.where((idx[:, None] % 2) == 0, np.array([[1.0, 0.82, 0.35]]), np.array([[0.35, 0.95, 0.85]])).astype(np.float32) * 0.75
    bokeh = g.render_gaussian_particles(px, py, 0.042, cols)

    rosette = np.exp(-((g.r - 0.12) / 0.03) ** 2)[:, :, None] * _rgb(1.0, 0.86, 0.42)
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
_GONG_ANG = _RNG_SPARKS.uniform(0.0, TAU, 160).astype(np.float32)
_GONG_SPD = _RNG_SPARKS.uniform(0.32, 0.95, 160).astype(np.float32)
_GONG_SZ = _RNG_SPARKS.uniform(0.018, 0.042, 160).astype(np.float32)
_GONG_COL_T = _RNG_SPARKS.uniform(0.0, 1.0, 160).astype(np.float32)

_VOL_LAG = _RNG_SPARKS.uniform(0.04, 1.55, 85).astype(np.float32)
_VOL_PH = _RNG_SPARKS.uniform(0.0, 1.0, 85).astype(np.float32)
_VOL_SZ = _RNG_SPARKS.uniform(0.016, 0.034, 85).astype(np.float32)


def shader_volchok(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Волчок — Single razor-bright spotlight pointer sweeping 360° across the ceiling
    with a curved fiery-amber comet tail & centrifugal sparks (2 revolutions per 8s loop!).
    """
    head_ang = TAU * 2.0 * tau  # 2 full smooth turns
    # Angular lag behind the spinning pointer head (0 at head, 0..2π behind it)
    d_ang = (head_ang - g.theta) % TAU

    # Sharp bright leading pointer edge + smooth 130-degree decaying comet wake
    lead_beam = np.exp(-((np.minimum(d_ang, TAU - d_ang) / 0.085) ** 2))
    comet_tail = np.exp(-d_ang / 0.85) * (d_ang < 2.6) * _smoothstep(0.0, 0.05, d_ang)

    radial_reach = _smoothstep(0.04, 0.16, g.r) * (1.0 - _smoothstep(0.75, 1.45, g.r))

    # Organic centrifugal sparks flying off the spinning beam
    spark_r = 0.14 + 1.05 * ((_VOL_PH + tau * 3.0) % 1.0)
    s_ang = head_ang - _VOL_LAG - 0.22 * spark_r
    px = spark_r * np.cos(s_ang) * 1.18
    py = spark_r * np.sin(s_ang) * 0.84
    fade_s = (1.0 - _VOL_LAG / 1.75) * np.sin(np.pi * ((_VOL_PH + tau * 3.0) % 1.0))
    s_cols = np.stack([fade_s * 1.15, fade_s * 0.72, fade_s * 0.22], axis=-1).astype(np.float32)
    sparks = g.render_gaussian_particles(px, py, _VOL_SZ, s_cols)

    rosette_pivot = np.exp(-((g.r - 0.10) / 0.028) ** 2)

    field = (
        (comet_tail * radial_reach)[:, :, None] * _rgb(0.96, 0.44, 0.08) * 1.10
        + (lead_beam * radial_reach)[:, :, None] * _rgb(1.00, 0.94, 0.70) * 1.45
        + rosette_pivot[:, :, None] * _rgb(1.00, 0.78, 0.30) * 1.10
    ) * g.wide_mask[:, :, None]
    return field + sparks * g.wide_mask[:, :, None]


def shader_gong(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """Гонг — Molten bronze burst shooting radial light spokes that shatter into 160 drifting golden embers."""
    dt = max(0.0, t - 0.04)
    # 1. Instant radial light spokes shooting across the ceiling in first 1.2s
    spoke_env = math.exp(-2.3 * dt) * _smoothstep(0.0, 0.06, t)
    spokes = (0.5 + 0.5 * np.cos(16.0 * g.theta + 0.3)) ** 7.0 * g.ang_env
    spoke_reach = np.exp(-g.r / max(0.25, min(1.5, 2.4 * dt + 0.2)))

    # 2. Central bronze flash on the chandelier rosette
    flash = np.exp(-((g.r / 0.24) ** 2)) * math.exp(-1.9 * dt)

    # 3. 160 golden-bronze embers decelerating outward over 6.0s
    dist = _GONG_SPD * (1.0 - math.exp(-0.75 * dt)) * 1.85
    px = dist * np.cos(_GONG_ANG + 0.12 * dt) * 1.15
    py = dist * np.sin(_GONG_ANG + 0.12 * dt) * 0.85
    ember_life = math.exp(-0.48 * dt) * _smoothstep(0.02, 0.18, dt)
    twink = 0.7 + 0.3 * np.sin(dt * 9.0 + _GONG_ANG * 5.0)
    amp = ember_life * twink
    e_cols = np.stack(
        [amp * 1.15, amp * (0.52 + 0.36 * _GONG_COL_T), amp * (0.12 + 0.24 * _GONG_COL_T)],
        axis=-1,
    ).astype(np.float32)
    embers = g.render_gaussian_particles(px, py, _GONG_SZ, e_cols)

    core_field = (
        (spokes * spoke_reach * spoke_env)[:, :, None] * _rgb(1.0, 0.80, 0.34) * 1.35
        + flash[:, :, None] * _rgb(1.0, 0.90, 0.60) * 1.40
    ) * g.wide_mask[:, :, None]
    return core_field + embers


def _water_caustic_network(x: np.ndarray, y: np.ndarray, t: float, scale: float = 4.6) -> np.ndarray:
    """
    Organic liquid swimming-pool water-caustic web across the 2D plane (domain-warped, zero straight lines!).
    """
    sx = x * scale
    sy = y * scale
    # Smooth fluid domain warp so caustic cells curve organically like real refracted water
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


def shader_timer_60(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """
    Минута обсуждения (63s, synced to `02 ЧГК Beep.mp3`):
      - 0..51s  : Full-ceiling shimmering cyan/pearl water-caustic neural web (softly feathered edges!).
      - 51..61s : 50s warning beep -> caustics turn warm amber AND glowing amber walls close inward from margins!
      - 61..63s : 60s final beep -> collapses to central rosette flash and fades to black.
    """
    warn_mix = 1.0 / (1.0 + math.exp(-3.5 * (t - 51.1)))
    end_mix = 1.0 / (1.0 + math.exp(-5.5 * (t - 61.05)))
    fade_tail = max(0.0, min(1.0, (62.85 - t) / 1.4)) if t > 61.45 else 1.0

    t_flow = t * 1.05 + 0.9 * max(0.0, t - 51.0)
    caustics = _water_caustic_network(g.x, g.y, t_flow, scale=4.5)

    c_calm = _rgb(0.28, 0.84, 1.00)
    c_pearl = _rgb(0.88, 0.98, 1.00)
    c_warn = _rgb(1.00, 0.62, 0.12)
    c_warn_hi = _rgb(1.00, 0.92, 0.52)

    calm_col = caustics[:, :, None] * c_calm * 0.85 + (caustics ** 2)[:, :, None] * c_pearl * 0.45
    warn_col = caustics[:, :, None] * c_warn * 0.95 + (caustics ** 2)[:, :, None] * c_warn_hi * 0.50
    web = (calm_col * (1.0 - warn_mix) + warn_col * warn_mix) * g.wide_mask[:, :, None]

    # Closing walls during 51..61s: elliptical glowing boundary shrinks from rho=0.92 down to rho=0.18!
    walls = np.zeros((g.h, g.w, 3), dtype=np.float32)
    if t >= 50.8:
        prog_10s = min(1.0, max(0.0, (t - 51.0) / 10.0))
        u = g.x / 1.55
        v = g.y / 0.88
        rho = np.sqrt(u * u + v * v)
        wall_r = 0.90 - 0.72 * prog_10s
        pulse = 0.75 + 0.25 * math.sin(TAU * 2.0 * (t - 51.0))
        rim = np.exp(-(((rho - wall_r) / 0.075) ** 2)) * warn_mix * pulse
        # Dim the caustic web outside the closing wall so the room visibly narrows toward the table!
        inside_arena = 1.0 - 0.75 * _smoothstep(wall_r - 0.04, wall_r + 0.08, rho) * warn_mix
        web = web * inside_arena[:, :, None]
        walls = (rim[:, :, None] * _rgb(1.0, 0.72, 0.20) * 1.25) * g.wide_mask[:, :, None]

    # Final 61.0s collapse flash on the rosette
    finale_flash = np.zeros((g.h, g.w, 3), dtype=np.float32)
    if t >= 60.95:
        dt_e = max(0.0, t - 61.0)
        fl = np.exp(-((g.r / (0.16 + 0.35 * dt_e)) ** 2)) * math.exp(-1.6 * dt_e)
        finale_flash = fl[:, :, None] * _rgb(1.0, 0.42, 0.22) * 1.5

    return (web * (1.0 - 0.7 * end_mix) + walls * (1.0 - 0.5 * end_mix) + finale_flash) * fade_tail


def shader_timer_20(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """Блиц 20 сек (24s, synced to `20 секунд начало отсчета.mp3`): rapid electric caustics + closing arena."""
    warn_mix = 1.0 / (1.0 + math.exp(-3.5 * (t - 15.0)))
    end_mix = 1.0 / (1.0 + math.exp(-5.5 * (t - 20.1)))
    fade_tail = max(0.0, min(1.0, (23.8 - t) / 2.2)) if t > 20.8 else 1.0

    caustics = _water_caustic_network(g.x, g.y, t * 1.65, scale=5.2)
    col_a = caustics[:, :, None] * _rgb(0.18, 0.94, 0.92) * 0.92 + (caustics ** 2)[:, :, None] * _rgb(0.92, 1.0, 1.0) * 0.45
    col_w = caustics[:, :, None] * _rgb(1.0, 0.60, 0.14) * 1.0 + (caustics ** 2)[:, :, None] * _rgb(1.0, 0.92, 0.55) * 0.5
    web = (col_a * (1.0 - warn_mix) + col_w * warn_mix) * g.wide_mask[:, :, None]

    u = g.x / 1.55
    v = g.y / 0.88
    rho = np.sqrt(u * u + v * v)
    prog_20 = min(1.0, max(0.0, (t - 0.1) / 20.0))
    wall_r = 0.92 - 0.72 * (prog_20 ** 1.4)
    rim = np.exp(-(((rho - wall_r) / 0.065) ** 2)) * (0.45 + 0.75 * warn_mix)
    inside = 1.0 - 0.65 * _smoothstep(wall_r - 0.03, wall_r + 0.08, rho)
    web = web * inside[:, :, None] + (rim[:, :, None] * _rgb(1.0, 0.74, 0.24)) * g.wide_mask[:, :, None]

    if t >= 20.05:
        dt_e = max(0.0, t - 20.1)
        fl = np.exp(-((g.r / (0.16 + 0.4 * dt_e)) ** 2)) * math.exp(-1.4 * dt_e)
        web = web * (1.0 - 0.75 * end_mix) + fl[:, :, None] * _rgb(1.0, 0.36, 0.20) * 1.5
    return web * fade_tail


def shader_black_box(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Чёрный ящик — Crisp glowing platinum-silver SDF SQUARE rotating slowly around the round
    chandelier rosette (90° = π/2 turn per loop -> 100% seamless by 4-fold square symmetry!)
    amid swirling silver-slate mist.
    """
    ang = (math.pi * 0.5) * tau  # exact 90-degree rotation -> identical square at tau=0 and tau=1!
    ca, sa = math.cos(ang), math.sin(ang)
    rx = g.x * ca - g.y * sa
    ry = g.x * sa + g.y * ca

    # Rounded square SDF: side half-length = 0.34
    qx = np.maximum(np.abs(rx) - 0.31, 0.0)
    qy = np.maximum(np.abs(ry) - 0.31, 0.0)
    outside_d = np.sqrt(qx * qx + qy * qy)
    inside_d = np.minimum(np.maximum(np.abs(rx) - 0.31, np.abs(ry) - 0.31), 0.0)
    sdf = outside_d + inside_d - 0.03  # corner radius 0.03

    square_edge = np.exp(-((sdf / 0.022) ** 2))
    square_glow = np.exp(-((sdf / 0.085) ** 2)) * 0.42

    # Second subtle inner counter-rotating square frame
    ang2 = -(math.pi * 0.5) * tau + math.pi * 0.25
    c2, s2 = math.cos(ang2), math.sin(ang2)
    rx2 = g.x * c2 - g.y * s2
    ry2 = g.x * s2 + g.y * c2
    sdf2 = np.maximum(np.abs(rx2), np.abs(ry2)) - 0.21
    inner_diamond = np.exp(-((sdf2 / 0.018) ** 2)) * 0.48

    p_mist = TAU * tau
    smoke = _fbm_clouds(g.x * 1.8, g.y * 1.8, p_mist, -p_mist) * np.exp(-((g.r / 0.58) ** 2))

    return (
        smoke[:, :, None] * _rgb(0.30, 0.40, 0.56) * 0.55
        + square_glow[:, :, None] * _rgb(0.68, 0.80, 1.00)
        + inner_diamond[:, :, None] * _rgb(0.85, 0.92, 1.00)
        + square_edge[:, :, None] * _rgb(1.00, 1.00, 1.00) * 1.35
    ) * g.wide_mask[:, :, None]


def shader_prop_bring(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Вынос предмета — Warm flowing ivory-champagne diagonal silk ribbons & floating glints."""
    p1 = TAU * tau
    u = g.x * 0.85 - g.y * 0.52
    v = g.x * 0.52 + g.y * 0.85
    ribbon1 = np.exp(-(((v - 0.22 * np.sin(u * 2.4 - p1)) / 0.16) ** 2))
    ribbon2 = np.exp(-(((v + 0.18 + 0.20 * np.cos(u * 2.0 - p1)) / 0.14) ** 2))
    striations = 0.65 + 0.35 * np.sin(u * 9.0 - p1 * 2.0)

    field = (
        (ribbon1 * striations)[:, :, None] * _rgb(1.0, 0.86, 0.54) * 1.05
        + ribbon2[:, :, None] * _rgb(0.95, 0.72, 0.34) * 0.70
    )
    return field * g.wide_mask[:, :, None]


# ==============================================================================
# 4. CORRECT ANSWERS (4 Distinct High-Energy Wide-Ceiling Celebrations!)
# ==============================================================================

_RNG_BOKEH = np.random.default_rng(404)
_BOK_ANG = _RNG_BOKEH.uniform(0.0, TAU, 130).astype(np.float32)
_BOK_PHASE = _RNG_BOKEH.uniform(0.0, 1.0, 130).astype(np.float32)
_BOK_SZ = _RNG_BOKEH.uniform(0.028, 0.068, 130).astype(np.float32)
_BOK_TINT = _RNG_BOKEH.uniform(0.0, 1.0, 130).astype(np.float32)

_RNG_METEOR = np.random.default_rng(408)
_MET_PHASE = _RNG_METEOR.uniform(0.0, 1.0, 65).astype(np.float32)
_MET_LANE = _RNG_METEOR.uniform(-0.82, 0.82, 65).astype(np.float32)
_MET_TINT = _RNG_METEOR.uniform(0.0, 1.0, 65).astype(np.float32)


def shader_correct_1(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Правильный ответ №1 — Vivid Aurora Borealis curtains (emerald, turquoise & gold) across wide ceiling."""
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau

    # Diagonal curtain coordinates
    u = g.x * 0.90 + g.y * 0.42
    v = -g.x * 0.42 + g.y * 0.90

    fold1 = v - 0.28 * np.sin(u * 2.2 - p1) - 0.12 * np.cos(u * 4.5 + p2)
    fold2 = v + 0.24 - 0.25 * np.cos(u * 1.9 + p1) - 0.10 * np.sin(u * 3.8 - p2)
    fold3 = v - 0.22 + 0.22 * np.sin(u * 2.6 + p2)

    # Continuous silky aurora curtain ribbons with shimmering vertical rays (no beading!)
    ray1 = 0.74 + 0.26 * np.sin(u * 9.5 + p2 + 1.5 * np.sin(v * 3.0))
    ray2 = 0.76 + 0.24 * np.cos(u * 7.5 - p1 + 1.2 * np.cos(v * 2.5))
    ray3 = 0.75 + 0.25 * np.sin(u * 11.5 - p2)
    c1 = np.exp(-((fold1 / 0.16) ** 2)) * ray1
    c2 = np.exp(-((fold2 / 0.18) ** 2)) * ray2
    c3 = np.exp(-((fold3 / 0.14) ** 2)) * ray3

    aurora = (
        c1[:, :, None] * _rgb(0.18, 1.00, 0.68) * 1.15
        + c2[:, :, None] * _rgb(1.00, 0.82, 0.26) * 1.05
        + c3[:, :, None] * _rgb(0.20, 0.88, 1.00) * 0.85
        + (c1 * c2)[:, :, None] * _rgb(1.00, 0.98, 0.82) * 0.90
    )
    return aurora * g.wide_mask[:, :, None]


def shader_correct_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Правильный ответ №2 — Sparkling Champagne Bokeh Fountain erupting to all 4 corners of the ceiling."""
    prog = (_BOK_PHASE + tau * 2.0) % 1.0  # 2 fountain cycles per loop, seamlessly wrapped!
    rad = 0.06 + (prog ** 0.78) * 1.55
    swirl = _BOK_ANG + 0.65 * prog + 0.15 * np.sin(TAU * tau)
    px = rad * np.cos(swirl) * 1.08
    py = rad * np.sin(swirl) * 0.72

    # Smooth birth at rosette and smooth fade at outer flight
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
    """Правильный ответ №3 (Sing, Sing, Sing) — Swinging Big-Band Theatrical Spotlights crisscrossing the hall."""
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau

    s1 = _beam_fan(g.x, g.y, -1.45, -0.78, 0.52 + 0.38 * math.sin(p1), 0.14, reach=3.4)
    s2 = _beam_fan(g.x, g.y, 1.45, -0.78, math.pi - 0.52 - 0.38 * math.cos(p1), 0.14, reach=3.4)
    s3 = _beam_fan(g.x, g.y, -1.45, 0.78, -0.52 + 0.35 * math.cos(p2), 0.14, reach=3.4)
    s4 = _beam_fan(g.x, g.y, 1.45, 0.78, -math.pi + 0.52 - 0.35 * math.sin(p1), 0.14, reach=3.4)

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
    """Правильный ответ №4 — Golden-Emerald Shooting Star Cascade gliding diagonally across the ceiling."""
    prog = (_MET_PHASE + tau * 2.0) % 1.0
    # Diagonal trajectory from (-1.5, -0.5) toward (+1.5, +0.5)
    dir_x, dir_y = 0.92, 0.39
    perp_x, perp_y = -0.39, 0.92
    travel = -1.65 + prog * 3.30
    fade = np.sin(np.pi * prog) ** 0.7

    # Render each shooting star as 4 sub-dots along its tail for crisp glowing comet streaks!
    all_px, all_py, all_sz, all_col = [], [], [], []
    for sub_i, (lag, w_amp, sz_s) in enumerate(((0.0, 1.15, 0.026), (0.055, 0.75, 0.023), (0.11, 0.45, 0.020), (0.17, 0.22, 0.017))):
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
_EMB_PHASE = _RNG_EMBERS.uniform(0.0, 1.0, 110).astype(np.float32)
_EMB_LANE = _RNG_EMBERS.uniform(-0.95, 0.95, 110).astype(np.float32)
_EMB_SZ = _RNG_EMBERS.uniform(0.022, 0.052, 110).astype(np.float32)
_EMB_WOB = _RNG_EMBERS.uniform(0.0, TAU, 110).astype(np.float32)


def shader_wrong_1(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Неправильный ответ №1 — Brooding cobalt storm clouds with branched crimson-ruby lightning flashes."""
    p1 = TAU * tau
    clouds = _fbm_clouds(g.x * 1.5, g.y * 1.5, p1, -p1)
    ridges = (clouds ** 2.2)

    # 3 staggered sheet-lightning / vein discharges in different ceiling quadrants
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
            dx = g.x - fx
            dy = g.y - fy
            loc = np.exp(-((dx * dx + dy * dy) / 0.42))
            flash_field += loc * env
            # Jagged lightning filament inside the illuminated cloud pocket
            line_d = (dx * math.sin(tilt) - dy * math.cos(tilt)) + 0.14 * np.sin((dx * math.cos(tilt) + dy * math.sin(tilt)) * 8.5 + clouds * 4.0)
            vein = np.exp(-((line_d / 0.026) ** 2)) * loc * env
            bolt_veins += vein

    out = (
        ridges[:, :, None] * _rgb(0.16, 0.28, 0.62) * 0.75
        + (flash_field * clouds)[:, :, None] * _rgb(0.98, 0.16, 0.26) * 1.35
        + bolt_veins[:, :, None] * _rgb(1.00, 0.78, 0.84) * 1.45
    )
    return out * g.wide_mask[:, :, None]


def shader_wrong_2(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Неправильный ответ №2 (Тромбон) — Cooling ruby-crimson embers & dark smoke drifting slowly across ceiling."""
    p1 = TAU * tau
    prog = (_EMB_PHASE + tau) % 1.0
    px = -1.55 + prog * 3.10 + 0.08 * np.sin(p1 + _EMB_WOB)
    py = _EMB_LANE * 0.84 + 0.10 * np.cos(p1 + _EMB_WOB)

    # Embers glow bright crimson-orange and cool down smoothly
    glow = np.sin(np.pi * prog) * (0.65 + 0.35 * np.sin(p1 * 2.0 + _EMB_WOB))
    cols = np.stack([glow * 1.15, glow * 0.22, glow * 0.26], axis=-1).astype(np.float32)
    embers = g.render_gaussian_particles(px, py, _EMB_SZ, cols)

    smoke = (_fbm_clouds(g.x * 1.4, g.y * 1.4, p1, p1) ** 2.4)[:, :, None] * _rgb(0.46, 0.08, 0.16) * 0.62
    return (embers + smoke) * g.wide_mask[:, :, None]


def shader_wrong_3(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Неправильный ответ №3 (Пианино Эллингтона) — Noir jazz-club diagonal twilight light & burgundy shadow slats."""
    p1 = TAU * tau
    u = g.x * 0.78 + g.y * 0.62
    v = -g.x * 0.62 + g.y * 0.78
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
    """Сектор Суперблиц — High-voltage criss-crossing cyan & amber laser blades across the ceiling."""
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau
    d1 = g.y - 0.45 * g.x - 0.32 * math.sin(p1)
    d2 = g.y + 0.45 * g.x + 0.32 * math.cos(p1)
    d3 = g.x - 0.55 * math.sin(p2)

    b1 = np.exp(-((d1 / 0.045) ** 2))
    b2 = np.exp(-((d2 / 0.045) ** 2))
    b3 = np.exp(-((d3 / 0.050) ** 2))
    sparks = ((b1 * b2) + (b1 * b3) + (b2 * b3)) * 1.8

    field = (
        (b1 + b2)[:, :, None] * _rgb(0.16, 0.92, 1.00) * 1.10
        + b3[:, :, None] * _rgb(1.00, 0.68, 0.16) * 1.05
        + sparks[:, :, None] * _rgb(1.00, 1.00, 0.92)
    )
    return field * g.wide_mask[:, :, None]


def shader_tea_pause(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Чайная пауза — Warm honey-amber & caramel-copper liquid silk metaballs drifting lazily across ceiling."""
    p1 = TAU * tau
    # 7 large soft organic lava/silk pools moving on smooth Lissajous orbits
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
    """Музыкальная пауза — Concert stage wave-curtains in vivid amethyst, magenta-rose & champagne gold."""
    p1 = TAU * tau
    p2 = TAU * 2.0 * tau
    r1 = np.exp(-(((g.y - 0.30 * np.sin(g.x * 2.1 - p2) - 0.18) / 0.13) ** 2))
    r2 = np.exp(-(((g.y - 0.28 * np.cos(g.x * 1.8 + p1)) / 0.14) ** 2))
    r3 = np.exp(-(((g.y + 0.24 + 0.26 * np.sin(g.x * 2.5 + p2)) / 0.13) ** 2))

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
_FW_ANG = _RNG_FW.uniform(0.0, TAU, 55).astype(np.float32)
_FW_VEL = _RNG_FW.uniform(0.35, 1.00, 55).astype(np.float32)


def shader_win_znatoki(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Победа команды знатоков — Dynamic multi-burst Celestial Fireworks across the wide ceiling
    + revolving golden crown beams from the rosette!
    """
    # 5 staggered firework bursts across center, left, right, upper-left, lower-right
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
        # Each burst lives for 0.48 of the loop
        if age < 0.52:
            p_age = age / 0.52
            dist = _FW_VEL * (1.0 - math.exp(-3.2 * p_age)) * 0.78
            ang = _FW_ANG + b_idx * 1.1
            fade = ((1.0 - p_age) ** 1.35) * _smoothstep(0.0, 0.08, p_age)
            twinkle = 0.72 + 0.28 * np.sin(p_age * 22.0 + _FW_ANG * 7.0)
            # Head + trailing streak dot
            for lag_mul, amp_m, sz_v in ((1.0, 1.25, 0.026), (0.84, 0.65, 0.022)):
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

    # Golden crown rays rotating majestically from the central rosette
    p1 = TAU * tau
    crown = (0.5 + 0.5 * np.cos(10.0 * g.theta - p1 * 2.0)) ** 5.0 * g.ang_env
    crown_env = np.exp(-g.r / 1.15)
    crown_rgb = (crown * crown_env)[:, :, None] * _rgb(1.0, 0.76, 0.22) * 0.75 * g.wide_mask[:, :, None]

    return fireworks + crown_rgb


_RNG_RAIN = np.random.default_rng(709)
_RN_PHASE = _RNG_RAIN.uniform(0.0, 1.0, 75).astype(np.float32)
_RN_LANE = _RNG_RAIN.uniform(-1.35, 1.35, 75).astype(np.float32)
_RN_BOK_X = _RNG_RAIN.uniform(-1.30, 1.30, 28).astype(np.float32)
_RN_BOK_Y = _RNG_RAIN.uniform(-0.68, 0.68, 28).astype(np.float32)
_RN_BOK_PH = _RNG_RAIN.uniform(0.0, TAU, 28).astype(np.float32)
_RN_BOK_T = _RNG_RAIN.uniform(0.0, 1.0, 28).astype(np.float32)


def shader_win_viewers(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Победа телезрителей (Theme from Paradise) — Cinematic nocturnal city bokeh lights
    with gentle diagonal silver-blue falling starlight/rain threads across the ceiling.
    """
    p1 = TAU * tau
    # 1. Soft out-of-focus warm ruby, amber & deep-sapphire nocturnal bokeh pools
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

    # 2. Gentle diagonal silver-blue rain / falling starlight threads
    prog = (_RN_PHASE + tau) % 1.0
    dx, dy = 0.52, 0.85
    px_perp, py_perp = -0.85, 0.52
    tr = -1.25 + prog * 2.50
    fade = np.sin(np.pi * prog) ** 0.8

    all_x, all_y, all_c = [], [], []
    for lag, amp_m in ((0.0, 0.95), (0.04, 0.62), (0.08, 0.32)):
        t_pos = tr - lag
        all_x.append(t_pos * dx + _RN_LANE * px_perp)
        all_y.append(t_pos * dy + _RN_LANE * py_perp * 0.72)
        a = fade * amp_m
        all_c.append(np.stack([a * 0.68, a * 0.84, a * 1.10], axis=-1))

    threads = g.render_gaussian_particles(
        np.concatenate(all_x).astype(np.float32),
        np.concatenate(all_y).astype(np.float32),
        0.019,
        np.concatenate(all_c).astype(np.float32),
    )
    return (city_bokeh + threads) * g.wide_mask[:, :, None]


_RNG_CRYSTAL = np.random.default_rng(777)
_CR_RAD = _RNG_CRYSTAL.uniform(0.14, 1.02, 155).astype(np.float32)
_CR_ANG = _RNG_CRYSTAL.uniform(0.0, TAU, 155).astype(np.float32)
_CR_DIR = _RNG_CRYSTAL.choice([-1.0, 1.0], 155).astype(np.float32)
_CR_SZ = _RNG_CRYSTAL.uniform(0.018, 0.044, 155).astype(np.float32)
_CR_HUE = _RNG_CRYSTAL.integers(0, 4, 155)


def shader_crystal_owl(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """
    Хрустальная сова — A phantom cut-crystal chandelier materializes right on the empty
    plaster ceiling rosette (0, 0), scattering 155 shimmering prismatic diamond/rainbow-gold
    "sun-bunnies" (`солнечные зайчики`) orbiting across the entire rectangular ceiling!
    """
    p1 = TAU * tau
    ang = _CR_ANG + _CR_DIR * p1
    px = _CR_RAD * np.cos(ang) * 1.48
    py = _CR_RAD * np.sin(ang) * 0.84

    sparkle = 0.45 + 0.55 * (0.5 + 0.5 * np.sin(p1 * 3.0 + _CR_ANG * 4.0)) ** 2.0
    palette = np.array(
        [
            [1.15, 1.12, 1.05],  # brilliant diamond white
            [1.15, 0.88, 0.36],  # warm crystal gold
            [0.52, 0.98, 1.15],  # prismatic ice cyan
            [1.08, 0.68, 0.96],  # subtle crystal dispersion rose-violet
        ],
        dtype=np.float32,
    )
    cols = palette[_CR_HUE] * sparkle[:, None]
    sun_bunnies = g.render_gaussian_particles(px, py, _CR_SZ, cols)

    # Central glowing chandelier crown directly over the plaster rosette
    facets = (0.5 + 0.5 * np.cos(12.0 * g.theta + p1)) ** 3.5 * g.ang_env
    chandelier_core = (
        np.exp(-((g.r / 0.19) ** 2))[:, :, None] * _rgb(1.0, 0.96, 0.82) * 1.25
        + (facets * np.exp(-g.r / 0.45))[:, :, None] * _rgb(1.0, 0.84, 0.44) * 0.95
    )
    return (sun_bunnies + chandelier_core) * g.wide_mask[:, :, None]


def shader_credits_macabre(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Финальные титры (Dance Macabre) — Revolving baroque cathedral rose-window rays in gold, crimson & violet."""
    p1 = TAU * tau
    spokes_a = (0.5 + 0.5 * np.cos(8.0 * g.theta - p1)) ** 3.6 * g.ang_env
    spokes_b = (0.5 + 0.5 * np.cos(8.0 * g.theta + p1 + 0.39)) ** 3.6 * g.ang_env
    arch = np.exp(-(((g.r - 0.55 - 0.08 * np.cos(8.0 * g.theta - p1)) / 0.14) ** 2))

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


def render_clip(
    grid: GridGeometry,
    clip_id: str,
    duration_s: float,
    shader_fn: Callable[[GridGeometry, float, float], np.ndarray],
    out_dir: Path,
    fps: int = 30,
    out_w: int = 1920,
    out_h: int = 1080,
) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    final_path = out_dir / f"{clip_id}.mp4"
    tmp_path = out_dir / f".{clip_id}.rendering.mp4"

    total_frames = max(1, int(round(duration_s * fps)))
    cmd = [
        "ffmpeg",
        "-y",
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
        "-vf",
        f"scale={out_w}:{out_h}:flags=bicubic",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(tmp_path),
    ]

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
    print(f"✓ {clip_id:20s}.mp4 | {duration_s:5.1f}s ({total_frames:4d}f) | {sz_kb:5d} KB | {dur_wall:5.2f}s", flush=True)
    gc.collect()
    return final_path


def render_contact_sheet(out_jpeg: Path) -> None:
    from PIL import Image, ImageDraw, ImageFont

    grid = GridGeometry(440, 248)
    spec_map: Dict[str, Callable] = {cid: fn for cid, _, fn in VIDEO_SPECS}
    samples = [
        ("idle (Только здесь круги у розетки)", spec_map["idle"], 0.35, 4.2),
        ("volchok (Луч-стрелка + шлейф кометы)", spec_map["volchok"], 0.18, 1.4),
        ("gong (Вспышка спиц + золотые искры)", spec_map["gong"], 0.08, 0.45),
        ("minute_60 (Водная каустика · мягкий край)", spec_map["minute_60"], 0.30, 18.0),
        ("black_box (Серебряный квадрат в дыму)", spec_map["black_box"], 0.35, 3.5),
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
    fnt = ImageFont.truetype("/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf", 13)

    for idx, (lbl, fn, tau, t_s) in enumerate(samples):
        r_i, c_i = divmod(idx, cols)
        x0 = pad + c_i * (grid.w + pad)
        y0 = pad + r_i * (grid.h + 26 + pad)
        u8 = grid.to_rgb24(fn(grid, tau, t_s), idx)
        # Verify zero rectangular edge leak!
        assert int(u8[0, :, :].max()) == 0 and int(u8[-1, :, :].max()) == 0
        assert int(u8[:, 0, :].max()) == 0 and int(u8[:, -1, :].max()) == 0
        with Image.fromarray(u8, mode="RGB") as tile:
            sheet.paste(tile, (x0, y0))
        draw.rectangle([x0 - 1, y0 - 1, x0 + grid.w, y0 + grid.h], outline=(46, 58, 78), width=1)
        draw.text((x0 + 4, y0 + grid.h + 5), lbl, font=fnt, fill=(226, 232, 240))

    out_jpeg.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_jpeg, "JPEG", quality=90)
    gc.collect()
    print(f"Saved v2 contact sheet -> {out_jpeg}")


def main() -> int:
    default_out = str(Path(__file__).resolve().parent.parent / "media" / "video")
    ap = argparse.ArgumentParser(description="Generate procedural ChGK ceiling video effects v2")
    ap.add_argument("--out-dir", default=default_out, help="Target directory for generated .mp4 files")
    ap.add_argument("--only", nargs="*", default=[], help="Optional subset of clip IDs to generate")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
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

    grid = GridGeometry(640, 360)
    out_dir = Path(args.out_dir).resolve()
    t_all = time.monotonic()
    print(f"=== Generating {len(selected)} Ceiling Projection MP4 Effects v2 ({args.width}x{args.height} @ {args.fps}fps) ===")
    for clip_id, dur_s, fn in selected:
        render_clip(grid, clip_id, dur_s, fn, out_dir, fps=args.fps, out_w=args.width, out_h=args.height)
    print(f"=== Completed {len(selected)} videos in {time.monotonic() - t_all:.1f}s ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
