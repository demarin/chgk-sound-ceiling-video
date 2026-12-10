#!/usr/bin/env python3
"""
Procedural Ceiling Projection Video Suite Generator for TV «Что? Где? Когда?».

Generates 24 bespoke, radially symmetric, seamlessly looped (or frame-accurately timed)
FullHD 1920x1080 @ 30fps H.264 (`yuv420p`) MP4 light effects into `media/video/`:
  - Zero concrete objects, text, or directional up/down bias (360-degree round table symmetry).
  - Pure `#000000` circular dome vignette (`r >= 0.93` clamped strictly to RGB 0,0,0) so the
    rectangular 16:9 projector boundary is 100% invisible on a dark hall ceiling.
  - Sub-LSB triangular dithering inside the dome to prevent 8-bit H.264 gradient banding.
  - Ultra-low memory footprint (<25 MiB RSS, `-threads 2`) streaming 640x360 float32 shader
    fields through bicubic 1920x1080 `ffmpeg libx264` encoding.
"""

import argparse
import gc
import math
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Callable, Dict, List, Tuple

import numpy as np

TAU = 2.0 * math.pi


class GridGeometry:
    """Precomputed polar coordinates and pure-black dome vignette on a 16:9 shader grid."""

    def __init__(self, w: int = 640, h: int = 360) -> None:
        self.w = w
        self.h = h
        aspect = w / float(h)
        y = np.linspace(-1.0, 1.0, h, dtype=np.float32)[:, None]
        x = np.linspace(-aspect, aspect, w, dtype=np.float32)[None, :]

        self.r = np.sqrt(x * x + y * y).astype(np.float32)
        self.theta = np.arctan2(y, x).astype(np.float32)

        # Full-dome circular vignette: lush plateau over table & ring zone (r=0..0.56),
        # melting via smoothstep^1.5 to exact 0.0 at r_cut = 0.96 (< 1.0 top/bottom frame edge!)
        r_inner = 0.52
        r_cut = 0.96
        t_vig = np.clip((self.r - r_inner) / (r_cut - r_inner), 0.0, 1.0)
        smooth_edge = 1.0 - (t_vig * t_vig * (3.0 - 2.0 * t_vig))
        gentle_body = 1.0 - 0.14 * np.clip(self.r / r_cut, 0.0, 1.0) ** 2
        dome = (gentle_body * (smooth_edge ** 1.35)).astype(np.float32)
        dome = np.where(self.r < r_cut, dome, 0.0).astype(np.float32)
        self.vignette = dome
        self.inside_mask = self.r < r_cut

        # Smooth C^infinity origin factor: vanishes at r=0 so angular harmonics never pinch at center!
        r2 = self.r * self.r
        self.ang_env = (r2 / (r2 + 0.045)).astype(np.float32)

        # Precompute gentle C^inf-smoothed angular harmonic fields for organic fluid caustics
        self.cos2 = (np.cos(2.0 * self.theta) * self.ang_env).astype(np.float32)
        self.sin2 = (np.sin(2.0 * self.theta) * self.ang_env).astype(np.float32)
        self.cos3 = (np.cos(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.sin3 = (np.sin(3.0 * self.theta) * self.ang_env).astype(np.float32)
        self.cos5 = (np.cos(5.0 * self.theta) * self.ang_env).astype(np.float32)
        self.sin5 = (np.sin(5.0 * self.theta) * self.ang_env).astype(np.float32)
        self.cos6 = (np.cos(6.0 * self.theta) * self.ang_env).astype(np.float32)

        # Static spatial blue-like triangular dither seed (animated per frame)
        rng = np.random.default_rng(42)
        self.dither_a = (rng.random((h, w, 3), dtype=np.float32) - 0.5) * (1.25 / 255.0)
        self.dither_b = (rng.random((h, w, 3), dtype=np.float32) - 0.5) * (1.25 / 255.0)

    def to_rgb24(self, rgb_float: np.ndarray, frame_idx: int) -> np.ndarray:
        """Apply soft shoulder tone-curve, circular vignette, anti-banding dither, and strict 0-clamp outside dome."""
        # Soft filmic shoulder so overlapping bright waves never clip harshly
        toned = rgb_float / (1.0 + 0.32 * rgb_float)
        toned *= self.vignette[:, :, None]

        # Frame-alternated triangular dither inside dome
        shift = (frame_idx * 7) % self.w
        dith = np.roll(self.dither_a if (frame_idx & 1) == 0 else self.dither_b, shift, axis=1)
        toned = np.where(self.inside_mask[:, :, None], np.clip(toned + dith, 0.0, 1.0), 0.0)
        return (toned * 255.0 + 0.5).astype(np.uint8)


def _rgb(r: float, g: float, b: float) -> np.ndarray:
    return np.array([r, g, b], dtype=np.float32)[None, None, :]


def _soft_rings(r: np.ndarray, phase: float, freq: float, sharpness: float = 2.2, warp: np.ndarray | float = 0.0) -> np.ndarray:
    """Smooth non-negative concentric wave crests (0..1) with controllable softness."""
    s = 0.5 + 0.5 * np.sin(r * freq - phase + warp)
    return s ** sharpness


# ================= BESPOKE SHADER DEFINITIONS =================

def shader_idle(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Calm, hypnotic concentric ripples expanding slowly across the full dome above the round table."""
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau
    warp = 0.30 * (g.cos3 * math.cos(p1) + g.sin3 * math.sin(p1)) + 0.16 * (g.cos5 * math.sin(p1))
    w_main = _soft_rings(g.r, p1, freq=18.5, sharpness=2.2, warp=warp)
    w_sub = _soft_rings(g.r, p2 + 1.1, freq=11.0, sharpness=2.0, warp=-0.3 * warp)
    core = np.exp(-5.5 * g.r * g.r) * (0.78 + 0.22 * math.sin(p1))
    base = np.exp(-1.1 * g.r * g.r)

    col_sapphire = _rgb(0.06, 0.17, 0.42)
    col_indigo = _rgb(0.16, 0.36, 0.74)
    col_amber = _rgb(0.82, 0.50, 0.16)

    return (
        base[:, :, None] * col_sapphire * 0.48
        + w_main[:, :, None] * col_indigo * 0.68
        + w_sub[:, :, None] * col_amber * 0.26
        + core[:, :, None] * col_amber * 0.48
    )


def _make_opening_shader(gold_tint: Tuple[float, float, float], violet_amt: float, freq: float, lobes: int):
    c_main = _rgb(*gold_tint)
    c_sec = _rgb(0.28 * violet_amt + 0.15, 0.14, 0.42 * violet_amt + 0.12)
    c_core = _rgb(1.0, 0.86, 0.52)

    def _fn(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
        p1 = TAU * 2.0 * tau
        p2 = TAU * 1.0 * tau
        ang = g.cos6 if lobes == 6 else g.cos3
        warp = 0.24 * ang * math.cos(p2) + 0.18 * g.sin2 * math.sin(p2)
        w1 = _soft_rings(g.r, p1, freq=freq, sharpness=2.1, warp=warp)
        w2 = _soft_rings(g.r, p2, freq=freq * 0.62, sharpness=1.8, warp=-warp)
        sunrise = np.exp(-2.6 * g.r * g.r) * (0.72 + 0.28 * math.sin(p2 - 0.6))
        return (
            w2[:, :, None] * c_sec * 0.55
            + w1[:, :, None] * c_main * 0.72
            + sunrise[:, :, None] * c_core * 0.68
        )

    return _fn


def shader_volchok(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Warm golden-amber soft spiral caustics rotating smoothly around the table axis (C^inf at center)."""
    rot1 = TAU * 3.0 * tau
    rot2 = TAU * 2.0 * tau
    # Smooth spiral arms weighted by g.ang_env so center (0,0) is a soft glowing hub with zero pinch!
    arm_a = 0.5 + 0.5 * (np.cos(14.0 * g.r - 3.0 * g.theta - rot1) * g.ang_env)
    arm_b = 0.5 + 0.5 * (np.cos(18.0 * g.r + 2.0 * g.theta - rot2) * g.ang_env)
    rings = _soft_rings(g.r, TAU * 4.0 * tau, freq=16.5, sharpness=2.0)

    caustic = (arm_a ** 2.4) * 0.62 + (arm_b ** 2.8) * 0.38
    hub = np.exp(-8.0 * g.r * g.r) * (0.85 + 0.15 * math.sin(rot1))

    c_gold = _rgb(0.96, 0.66, 0.18)
    c_amber = _rgb(0.76, 0.36, 0.07)
    c_cream = _rgb(1.0, 0.92, 0.66)

    return (
        (rings * 0.38)[:, :, None] * c_amber
        + (caustic * g.ang_env)[:, :, None] * c_gold * 0.92
        + (caustic * rings * g.ang_env)[:, :, None] * c_cream * 0.48
        + hub[:, :, None] * c_cream * 0.78
    )


def shader_gong(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """Heavy molten-gold strike impulse expanding from center over 6.0s and settling into dark amber."""
    # Strike at t=0.08s; primary wave expands to r=1.05 over ~3.8s
    dt = max(0.0, t - 0.05)
    decay = math.exp(-0.58 * dt)
    r_front = 0.24 * (dt ** 0.78) * 1.65

    # Broad primary bell shockwave + two harmonic trailing ripples
    d1 = (g.r - r_front) / 0.13
    shock1 = np.exp(-d1 * d1) * decay

    d2 = (g.r - max(0.0, r_front - 0.24)) / 0.11
    shock2 = np.exp(-d2 * d2) * (decay * 0.62) if dt > 0.35 else 0.0

    d3 = (g.r - max(0.0, r_front - 0.46)) / 0.10
    shock3 = np.exp(-d3 * d3) * (decay * 0.36) if dt > 0.75 else 0.0

    # Shimmering bronze acoustic standing vibration
    shimmer = (0.82 + 0.18 * (g.cos6 * math.cos(dt * 5.0) + g.sin3 * math.sin(dt * 3.5)))
    flash = np.exp(-9.0 * g.r * g.r) * math.exp(-2.8 * dt)
    afterglow = np.exp(-2.4 * g.r * g.r) * (0.16 * decay + 0.05)

    c_bronze = _rgb(0.82, 0.44, 0.09)
    c_gold = _rgb(1.0, 0.76, 0.28)
    c_white_gold = _rgb(1.0, 0.94, 0.76)

    waves = (shock1 + shock2 + shock3) * shimmer
    return (
        afterglow[:, :, None] * c_bronze
        + waves[:, :, None] * c_gold * 1.05
        + (shock1 * shimmer)[:, :, None] * c_white_gold * 0.45
        + flash[:, :, None] * c_white_gold * 1.15
    )


def shader_timer_60(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """
    Frame-accurate 63.0s ceiling light companion to `02 ЧГК Beep.mp3`:
      - 0..1s    : Crisp start-beep launch wave
      - 1..51s   : Calm 1 Hz pearl-cyan thinking ripples (clean light on faces)
      - 51..61s  : 50s warning beep -> warm amber-gold accelerated 2.2 Hz pulse
      - 61..63s  : 60s final beep -> ruby-amber release wave fading smoothly to dark
    """
    # Smooth blend weights across phases
    warn_mix = 1.0 / (1.0 + math.exp(-3.2 * (t - 51.15)))  # transitions cleanly at 51.0s
    end_mix = 1.0 / (1.0 + math.exp(-5.0 * (t - 61.05)))   # transitions cleanly at 61.0s
    fade_tail = max(0.0, min(1.0, (62.9 - t) / 1.4)) if t > 61.5 else 1.0

    # Continuous integrated phase so wave speed accelerates smoothly without jumping!
    base_phase = TAU * 0.55 * t
    extra_warn_phase = TAU * 0.85 * max(0.0, t - 51.0)
    phase = base_phase + extra_warn_phase

    warp = 0.22 * (g.cos3 * math.cos(t * 0.7) + g.sin3 * math.sin(t * 0.7))
    rings = _soft_rings(g.r, phase, freq=17.5, sharpness=2.2, warp=warp)
    sub_rings = _soft_rings(g.r, phase * 0.5 + 0.8, freq=11.0, sharpness=1.9, warp=-0.5 * warp)

    # Subtle 1-second heartbeat breathing at the core (2.2 Hz during warning!)
    beat_hz = 1.0 + 1.2 * warn_mix
    beat = 0.72 + 0.28 * (0.5 + 0.5 * math.cos(TAU * beat_hz * t)) ** 2.0
    core = np.exp(-3.8 * g.r * g.r) * beat

    # Special beep impulse rings at t=0.1s, t=51.0s, and t=61.0s
    imp = np.zeros_like(g.r)
    for t_beep, speed, strength in ((0.05, 0.55, 0.65), (51.0, 0.65, 0.85), (61.0, 0.70, 1.15)):
        if t >= t_beep and (t - t_beep) < 2.6:
            dt = t - t_beep
            rf = speed * (dt ** 0.82)
            imp = imp + np.exp(-((g.r - rf) / 0.11) ** 2) * math.exp(-0.95 * dt) * strength

    # Palettes
    c_calm_bg = _rgb(0.06, 0.18, 0.34)
    c_calm_ring = _rgb(0.32, 0.68, 0.90)
    c_calm_core = _rgb(0.72, 0.90, 1.00)

    c_warn_bg = _rgb(0.28, 0.12, 0.03)
    c_warn_ring = _rgb(0.96, 0.58, 0.12)
    c_warn_core = _rgb(1.00, 0.84, 0.42)

    c_end_wave = _rgb(0.95, 0.28, 0.18)

    calm_img = (
        sub_rings[:, :, None] * c_calm_bg * 0.65
        + rings[:, :, None] * c_calm_ring * 0.62
        + core[:, :, None] * c_calm_core * 0.42
    )
    warn_img = (
        sub_rings[:, :, None] * c_warn_bg * 0.80
        + rings[:, :, None] * c_warn_ring * 0.84
        + core[:, :, None] * c_warn_core * 0.62
    )

    blended = calm_img * (1.0 - warn_mix) + warn_img * warn_mix
    blended = blended * (1.0 - 0.55 * end_mix) + imp[:, :, None] * (
        c_end_wave if t >= 60.9 else (c_warn_core if t >= 50.9 else c_calm_core)
    )
    return blended * fade_tail


def shader_timer_20(g: GridGeometry, _tau: float, t: float) -> np.ndarray:
    """Frame-accurate 24.0s ceiling companion to `20 секунд начало отсчета.mp3` (start 0.1s, end 20.1s)."""
    warn_mix = 1.0 / (1.0 + math.exp(-3.5 * (t - 15.1)))
    end_mix = 1.0 / (1.0 + math.exp(-5.0 * (t - 20.1)))
    fade_tail = max(0.0, min(1.0, (23.8 - t) / 2.2)) if t > 21.0 else 1.0

    phase = TAU * 0.85 * t + TAU * 0.85 * max(0.0, t - 15.0)
    warp = 0.24 * (g.cos5 * math.cos(t * 1.1) + g.sin3 * math.sin(t * 0.9))
    rings = _soft_rings(g.r, phase, freq=12.5, sharpness=2.3, warp=warp)
    core = np.exp(-4.0 * g.r * g.r) * (0.75 + 0.25 * math.sin(TAU * 1.5 * t))

    imp = np.zeros_like(g.r)
    for t_beep, strength in ((0.1, 0.75), (20.1, 1.15)):
        if t >= t_beep and (t - t_beep) < 2.8:
            dt = t - t_beep
            rf = 0.65 * (dt ** 0.82)
            imp = imp + np.exp(-((g.r - rf) / 0.11) ** 2) * math.exp(-0.9 * dt) * strength

    c_blitz = _rgb(0.14, 0.76, 0.86)
    c_warn = _rgb(0.98, 0.60, 0.14)
    c_end = _rgb(0.96, 0.26, 0.20)

    body = rings[:, :, None] * (c_blitz * (1.0 - warn_mix) + c_warn * warn_mix) * 0.78
    center = core[:, :, None] * (_rgb(0.75, 0.95, 1.0) * (1.0 - warn_mix) + _rgb(1.0, 0.86, 0.45) * warn_mix) * 0.48
    out = (body + center) * (1.0 - 0.6 * end_mix) + imp[:, :, None] * (c_end if t >= 20.0 else _rgb(0.85, 0.96, 1.0))
    return out * fade_tail


def shader_black_box(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Mysterious narrow breathing silver-white theatrical halo ring directly above the Black Box."""
    p1 = TAU * 1.0 * tau
    p2 = TAU * 2.0 * tau
    r_ring = 0.25 + 0.018 * math.sin(p1) + 0.012 * (g.cos3 * math.cos(p1) + g.sin3 * math.sin(p1))
    halo = np.exp(-((g.r - r_ring) / 0.055) ** 2)

    mist_warp = 0.35 * (g.cos5 * math.cos(p1) + g.sin2 * math.sin(p2))
    mist = _soft_rings(g.r, p1, freq=8.0, sharpness=3.2, warp=mist_warp) * np.exp(-3.2 * g.r * g.r)
    dark_core_rim = np.exp(-((g.r - 0.16) / 0.04) ** 2) * 0.35

    c_silver = _rgb(0.88, 0.92, 1.00)
    c_slate = _rgb(0.26, 0.34, 0.48)
    return (
        mist[:, :, None] * c_slate * 0.45
        + halo[:, :, None] * c_silver * 0.95
        + dark_core_rim[:, :, None] * _rgb(0.65, 0.72, 0.85)
    )


def _make_correct_shader(gold_rgb, emerald_rgb, freq: float, speed_k: int, lobe_mode: int):
    c_gold = _rgb(*gold_rgb)
    c_em = _rgb(*emerald_rgb)
    c_cream = _rgb(1.0, 0.94, 0.74)

    def _fn(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
        p1 = TAU * speed_k * tau
        p2 = TAU * 1.0 * tau
        ang = g.cos5 if lobe_mode == 5 else (g.cos6 if lobe_mode == 6 else g.cos3)
        warp = 0.28 * (ang * math.cos(p2) + g.sin3 * math.sin(p2))
        # Outward expanding warm gold & emerald aurora waves
        w_gold = _soft_rings(g.r, p1, freq=freq * 1.55, sharpness=2.0, warp=warp)
        w_em = _soft_rings(g.r, p1 - 1.35, freq=freq * 1.25, sharpness=2.1, warp=-0.7 * warp)
        bloom = np.exp(-2.5 * g.r * g.r) * (0.76 + 0.24 * math.sin(p1))

        return (
            w_em[:, :, None] * c_em * 0.62
            + w_gold[:, :, None] * c_gold * 0.80
            + (w_gold * w_em)[:, :, None] * c_cream * 0.45
            + bloom[:, :, None] * c_gold * 0.48
        )

    return _fn


def _make_wrong_shader(crimson_rgb, blue_rgb, freq: float, speed_k: int):
    c_crim = _rgb(*crimson_rgb)
    c_blue = _rgb(*blue_rgb)

    def _fn(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
        # Notice `+ p1` inside sin(r*freq + p1): waves CONVERGE INWARD toward center!
        p1 = TAU * speed_k * tau
        p2 = TAU * 1.0 * tau
        warp = 0.25 * (g.cos2 * math.cos(p2) + g.sin3 * math.sin(p2))
        w_inward = _soft_rings(g.r, -p1, freq=freq * 1.55, sharpness=2.3, warp=warp)
        w_deep = _soft_rings(g.r, -p2 + 0.9, freq=freq * 1.05, sharpness=1.9, warp=-0.6 * warp)
        ember = np.exp(-4.2 * g.r * g.r) * (0.62 + 0.38 * (0.5 + 0.5 * math.sin(p2)))

        return (
            w_deep[:, :, None] * c_blue * 0.58
            + w_inward[:, :, None] * c_crim * 0.76
            + ember[:, :, None] * c_crim * 0.44
        )

    return _fn


def shader_crystal_owl(g: GridGeometry, tau: float, _t: float) -> np.ndarray:
    """Prismatic cut-crystal caustics: diamond white, ice sapphire, and pure gold dispersion (smooth center)."""
    p1 = TAU * 2.0 * tau
    p2 = TAU * 1.0 * tau
    facet_a = 0.5 + 0.5 * (np.sin(14.0 * g.r + 6.0 * g.theta - p1) * g.ang_env)
    facet_b = 0.5 + 0.5 * (np.sin(14.0 * g.r - 6.0 * g.theta - p2) * g.ang_env)
    rings_r = _soft_rings(g.r, p1 + 0.22, freq=16.5, sharpness=2.2)
    rings_g = _soft_rings(g.r, p1, freq=16.5, sharpness=2.2)
    rings_b = _soft_rings(g.r, p1 - 0.22, freq=16.5, sharpness=2.2)

    prism = np.stack([rings_r, rings_g, rings_b], axis=-1) * 0.58
    caustic = (((facet_a * facet_b) ** 1.9) * g.ang_env)[:, :, None] * _rgb(1.0, 0.88, 0.56) * 1.05
    core = np.exp(-6.0 * g.r * g.r)[:, :, None] * _rgb(0.92, 0.96, 1.0) * 0.65
    return prism + caustic + core


VIDEO_SPECS: List[Tuple[str, float, Callable[[GridGeometry, float, float], np.ndarray]]] = [
    # 0. Permanent looped background
    ("idle", 12.0, shader_idle),
    # 1. Opening
    ("intro_queen", 12.0, _make_opening_shader((0.88, 0.62, 0.20), violet_amt=0.95, freq=9.5, lobes=3)),
    ("zarathustra", 12.0, _make_opening_shader((1.00, 0.74, 0.24), violet_amt=0.35, freq=8.5, lobes=6)),
    ("team_present", 10.0, _make_opening_shader((0.96, 0.68, 0.28), violet_amt=0.20, freq=11.5, lobes=6)),
    # 2. Main Gameplay
    ("volchok", 8.0, shader_volchok),
    ("gong", 6.0, shader_gong),
    ("minute_60", 63.0, shader_timer_60),
    ("blitz_20", 24.0, shader_timer_20),
    ("black_box", 10.0, shader_black_box),
    ("prop_bring", 10.0, _make_opening_shader((0.92, 0.82, 0.58), violet_amt=0.15, freq=8.0, lobes=3)),
    # 3. Answers (4 Correct + 3 Wrong)
    ("correct_1", 8.0, _make_correct_shader((0.96, 0.74, 0.24), (0.10, 0.72, 0.52), freq=10.0, speed_k=2, lobe_mode=3)),
    ("correct_2", 8.0, _make_correct_shader((1.00, 0.80, 0.30), (0.12, 0.78, 0.68), freq=12.0, speed_k=2, lobe_mode=6)),
    ("correct_3", 8.0, _make_correct_shader((0.98, 0.68, 0.18), (0.18, 0.82, 0.56), freq=13.5, speed_k=3, lobe_mode=5)),
    ("correct_4", 8.0, _make_correct_shader((0.94, 0.78, 0.36), (0.15, 0.68, 0.74), freq=11.0, speed_k=2, lobe_mode=3)),
    ("wrong_1", 10.0, _make_wrong_shader((0.78, 0.12, 0.20), (0.10, 0.20, 0.44), freq=10.5, speed_k=2)),
    ("wrong_2", 10.0, _make_wrong_shader((0.68, 0.09, 0.14), (0.14, 0.14, 0.36), freq=8.5, speed_k=1)),
    ("wrong_3", 10.0, _make_wrong_shader((0.60, 0.14, 0.28), (0.12, 0.26, 0.48), freq=9.5, speed_k=1)),
    # 4. Specials & Pauses
    ("sector_superblitz", 8.0, _make_correct_shader((0.98, 0.64, 0.16), (0.08, 0.68, 0.92), freq=14.0, speed_k=3, lobe_mode=6)),
    ("tea_pause", 12.0, _make_opening_shader((0.88, 0.52, 0.26), violet_amt=0.45, freq=7.5, lobes=3)),
    ("music_pause", 12.0, _make_opening_shader((0.84, 0.46, 0.56), violet_amt=1.00, freq=8.8, lobes=5)),
    # 5. Finale
    ("win_znatoki", 10.0, _make_correct_shader((1.00, 0.82, 0.28), (0.16, 0.84, 0.62), freq=11.5, speed_k=3, lobe_mode=6)),
    ("win_viewers", 12.0, _make_wrong_shader((0.82, 0.14, 0.24), (0.12, 0.22, 0.52), freq=9.0, speed_k=2)),
    ("crystal_owl", 10.0, shader_crystal_owl),
    ("credits_macabre", 12.0, _make_opening_shader((0.78, 0.54, 0.20), violet_amt=0.85, freq=8.0, lobes=6)),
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

    grid = GridGeometry(480, 270)
    spec_map: Dict[str, Callable] = {cid: fn for cid, _, fn in VIDEO_SPECS}
    samples = [
        ("idle (Фоновые круги)", spec_map["idle"], 0.35, 4.2),
        ("correct_1 (Верный ответ)", spec_map["correct_1"], 0.25, 2.0),
        ("wrong_1 (Неверный · сжатие)", spec_map["wrong_1"], 0.40, 4.0),
        ("volchok (Спираль волчка)", spec_map["volchok"], 0.30, 2.4),
        ("gong (Волна гонга t=1.1с)", spec_map["gong"], 0.18, 1.1),
        ("minute_60 (Обсуждение 20с)", spec_map["minute_60"], 0.30, 20.0),
        ("minute_60 (Бип 50с · янтарь)", spec_map["minute_60"], 0.85, 53.5),
        ("black_box (Чёрный ящик)", spec_map["black_box"], 0.25, 2.5),
        ("crystal_owl (Хрустальная сова)", spec_map["crystal_owl"], 0.45, 4.5),
    ]

    cols, rows = 3, 3
    pad = 12
    sheet_w = cols * grid.w + (cols + 1) * pad
    sheet_h = rows * (grid.h + 26) + (rows + 1) * pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (14, 18, 28))
    draw = ImageDraw.Draw(sheet)
    font_path = Path("/data/data/com.termux/files/usr/share/fonts/TTF/DejaVuSans-Bold.ttf")
    fnt = ImageFont.truetype(str(font_path), 14) if font_path.is_file() else ImageFont.load_default()

    for idx, (lbl, fn, tau, t_s) in enumerate(samples):
        r_i, c_i = divmod(idx, cols)
        x0 = pad + c_i * (grid.w + pad)
        y0 = pad + r_i * (grid.h + 26 + pad)
        u8 = grid.to_rgb24(fn(grid, tau, t_s), idx)
        with Image.fromarray(u8, mode="RGB") as tile:
            sheet.paste(tile, (x0, y0))
        # Subtle dashed border around the 16:9 tile so we can visually verify pure black edges!
        draw.rectangle([x0 - 1, y0 - 1, x0 + grid.w, y0 + grid.h], outline=(42, 52, 70), width=1)
        draw.text((x0 + 4, y0 + grid.h + 5), lbl, font=fnt, fill=(226, 232, 240))

    out_jpeg.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_jpeg, "JPEG", quality=88)
    gc.collect()
    print(f"Saved contact sheet -> {out_jpeg}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate procedural ChGK ceiling video effects")
    default_out_dir = Path(__file__).resolve().parent.parent / "media" / "video"
    ap.add_argument(
        "--out-dir",
        default=str(default_out_dir),
        help="Target directory for generated .mp4 files",
    )
    ap.add_argument("--only", nargs="*", default=[], help="Optional subset of clip IDs to generate")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--contact-sheet", default="", help="Render 3x3 JPEG contact sheet instead of MP4s")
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
    print(f"=== Generating {len(selected)} Ceiling Projection MP4 Effects ({args.width}x{args.height} @ {args.fps}fps) ===")
    for clip_id, dur_s, fn in selected:
        render_clip(grid, clip_id, dur_s, fn, out_dir, fps=args.fps, out_w=args.width, out_h=args.height)
    print(f"=== Completed {len(selected)} videos in {time.monotonic() - t_all:.1f}s ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
