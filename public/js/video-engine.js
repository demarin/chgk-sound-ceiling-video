/**
 * Dual-Deck Seamless Ceiling Video & 60fps Procedural Canvas Engine.
 * Node-safe module: never accesses window, document, or requestAnimationFrame at module load.
 */

import { IDLE_CEILING_VIDEO, getCueById } from "./catalog.js";

const TWO_PI = Math.PI * 2;

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function fillRadialBackdrop(ctx, w, h, cx, cy, maxR, stops) {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, w, h);
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(1, maxR * 1.15));
  for (const [offset, color] of stops) {
    grad.addColorStop(offset, color);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

function drawRotatingBeams(ctx, cx, cy, maxR, count, angleOffset, halfSpread, innerColor, outerColor = "rgba(0,0,0,0)") {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < count; i += 1) {
    const a = angleOffset + (i / count) * TWO_PI;
    const xEnd = cx + Math.cos(a) * maxR * 1.2;
    const yEnd = cy + Math.sin(a) * maxR * 1.2;
    const grad = ctx.createLinearGradient(cx, cy, xEnd, yEnd);
    grad.addColorStop(0, innerColor);
    grad.addColorStop(1, outerColor);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, maxR * 1.2, a - halfSpread, a + halfSpread);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawRingTicks(ctx, cx, cy, radius, count, tickLen, majorEvery, activeLimit, baseColor, activeColor, baseWidth = 2) {
  ctx.save();
  for (let i = 0; i < count; i += 1) {
    const a = -Math.PI / 2 + (i / count) * TWO_PI;
    const isMajor = majorEvery > 0 && i % majorEvery === 0;
    const len = isMajor ? tickLen * 1.6 : tickLen;
    const rOuter = radius;
    const rInner = radius - len;
    const isActive = activeLimit === null ? false : i < activeLimit;
    ctx.strokeStyle = isActive ? activeColor : baseColor;
    ctx.lineWidth = isMajor ? baseWidth * 1.65 : baseWidth;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * rInner, cy + Math.sin(a) * rInner);
    ctx.lineTo(cx + Math.cos(a) * rOuter, cy + Math.sin(a) * rOuter);
    ctx.stroke();
  }
  ctx.restore();
}

function drawOrbitalParticles(ctx, cx, cy, maxR, timeSec, count, rgbStr, speed = 0.25) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (let i = 0; i < count; i += 1) {
    const seed = (i + 1) * 1.6180339;
    const orbit = (0.22 + ((i * 0.137) % 0.72)) * maxR;
    const angle = seed * TWO_PI + timeSec * speed * (i % 2 === 0 ? 1 : -0.7);
    const pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(timeSec * 1.8 + seed * 3));
    const px = cx + Math.cos(angle) * orbit;
    const py = cy + Math.sin(angle) * orbit;
    const size = Math.max(1.2, maxR * (0.005 + (i % 3) * 0.0025));
    ctx.fillStyle = `rgba(${rgbStr}, ${(pulse * 0.65).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(px, py, size, 0, TWO_PI);
    ctx.fill();
  }
  ctx.restore();
}

function drawTimerCountdown(ctx, w, h, state, totalTicks, warnAtSec) {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const maxR = minDim * 0.46;
  const durationSec = Math.max(1, state.durationSec || totalTicks);
  const elapsedSec = clamp(state.elapsedSec ?? 0, 0, durationSec);
  const remainingSec = Math.max(0, state.remainingSec ?? durationSec - elapsedSec);
  const progress = clamp(state.progress ?? elapsedSec / durationSec, 0, 1);
  const timeSec = state.timeSec ?? 0;

  const isEnd = remainingSec <= 0.05 || elapsedSec >= durationSec;
  const isWarn = !isEnd && elapsedSec >= warnAtSec;

  let primaryHex = "#10b981";
  let secondaryHex = "#06b6d4";
  let glowRgba = "16, 185, 129";
  let pulse = 1;

  if (isEnd) {
    const strobe = 0.5 + 0.5 * Math.sin(timeSec * 18);
    primaryHex = "#ef4444";
    secondaryHex = "#fca5a5";
    glowRgba = "239, 68, 68";
    pulse = 0.65 + 0.35 * strobe;
  } else if (isWarn) {
    const warnPulse = 0.5 + 0.5 * Math.sin(timeSec * 7.5);
    primaryHex = "#f59e0b";
    secondaryHex = "#fde68a";
    glowRgba = "245, 158, 11";
    pulse = 0.78 + 0.22 * warnPulse;
  }

  fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
    [0, `rgba(${glowRgba}, ${(0.2 * pulse).toFixed(3)})`],
    [0.58, `rgba(${glowRgba}, ${(0.06 * pulse).toFixed(3)})`],
    [1, "#000000"],
  ]);

  // Subtle rotating radar beams
  drawRotatingBeams(
    ctx,
    cx,
    cy,
    maxR,
    6,
    timeSec * (isWarn ? 0.9 : 0.35),
    0.09,
    `rgba(${glowRgba}, ${(0.09 * pulse).toFixed(3)})`,
  );

  // Outer tick ring
  const tickR = maxR * 0.9;
  const ticksElapsed = Math.floor(progress * totalTicks);
  drawRingTicks(
    ctx,
    cx,
    cy,
    tickR,
    totalTicks,
    minDim * 0.025,
    totalTicks === 60 ? 5 : 5,
    ticksElapsed,
    "rgba(255, 255, 255, 0.16)",
    primaryHex,
    Math.max(1.5, minDim * 0.004),
  );

  // Main countdown track + luminous arc
  const ringR = maxR * 0.75;
  const ringWidth = Math.max(4, minDim * 0.026);

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
  ctx.lineWidth = ringWidth;
  ctx.beginPath();
  ctx.arc(cx, cy, ringR, 0, TWO_PI);
  ctx.stroke();

  const remainingRatio = clamp(1 - progress, 0, 1);
  if (remainingRatio > 0.001) {
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + TWO_PI * remainingRatio;
    const arcGrad = ctx.createLinearGradient(cx - ringR, cy - ringR, cx + ringR, cy + ringR);
    arcGrad.addColorStop(0, secondaryHex);
    arcGrad.addColorStop(1, primaryHex);

    ctx.strokeStyle = arcGrad;
    ctx.lineWidth = ringWidth;
    ctx.lineCap = "round";
    ctx.shadowColor = primaryHex;
    ctx.shadowBlur = minDim * 0.045 * pulse;
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, startAngle, endAngle);
    ctx.stroke();

    // Luminous tip marker
    const tipX = cx + Math.cos(endAngle) * ringR;
    const tipY = cy + Math.sin(endAngle) * ringR;
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(tipX, tipY, ringWidth * 0.55, 0, TWO_PI);
    ctx.fill();
  }
  ctx.restore();

  // Inner subtle concentric ring
  ctx.save();
  ctx.strokeStyle = `rgba(${glowRgba}, ${(0.28 * pulse).toFixed(3)})`;
  ctx.lineWidth = Math.max(1, minDim * 0.003);
  ctx.beginPath();
  ctx.arc(cx, cy, maxR * 0.56, 0, TWO_PI);
  ctx.stroke();
  ctx.restore();

  // Bold centered countdown readout
  const displaySec = isEnd ? 0 : Math.ceil(remainingSec - 0.001);
  const labelText = isEnd ? "00" : String(displaySec).padStart(2, "0");
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = isEnd ? "#fecaca" : "#f8fafc";
  ctx.shadowColor = primaryHex;
  ctx.shadowBlur = minDim * 0.04 * pulse;
  ctx.font = `700 ${Math.round(minDim * 0.24)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  ctx.fillText(labelText, cx, cy - minDim * 0.015);

  ctx.shadowBlur = 0;
  ctx.fillStyle = secondaryHex;
  ctx.font = `600 ${Math.max(10, Math.round(minDim * 0.042))}px system-ui, -apple-system, sans-serif`;
  const caption = isEnd ? "ВРЕМЯ" : totalTicks === 60 ? "МИНУТА · 60 СЕК" : "БЛИЦ · 20 СЕК";
  ctx.fillText(caption, cx, cy + minDim * 0.145);
  ctx.restore();
}

export const VISUAL_PRESETS = Object.freeze({
  casino_ambient(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const breath = 0.78 + 0.22 * Math.sin(t * 0.65);

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(28, 36, 64, ${(0.55 * breath).toFixed(3)})`],
      [0.45, "rgba(18, 20, 38, 0.45)"],
      [0.82, "rgba(6, 8, 15, 0.85)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 12, t * 0.08, 0.075, "rgba(229, 184, 75, 0.11)");
    drawRotatingBeams(ctx, cx, cy, maxR, 6, -t * 0.05, 0.12, "rgba(56, 189, 248, 0.05)");

    // Concentric game-table rings
    ctx.save();
    for (const [ratio, alpha, lw] of [
      [0.86, 0.22, 1.5],
      [0.64, 0.32, 2],
      [0.36, 0.24, 1.5],
      [0.14, 0.45, 2],
    ]) {
      ctx.strokeStyle = `rgba(229, 184, 75, ${(alpha * breath).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, minDim * 0.0028 * lw);
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * ratio, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();

    drawRingTicks(
      ctx,
      cx,
      cy,
      maxR * 0.86,
      13,
      minDim * 0.035,
      1,
      null,
      "rgba(229, 184, 75, 0.28)",
      "#e5b84b",
      Math.max(1.2, minDim * 0.003),
    );
    drawOrbitalParticles(ctx, cx, cy, maxR, t, 26, "229, 184, 75", 0.12);
  },

  opening(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const swell = 0.75 + 0.25 * Math.sin(t * 1.4);

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(251, 191, 36, ${(0.42 * swell).toFixed(3)})`],
      [0.4, "rgba(180, 120, 30, 0.22)"],
      [0.85, "rgba(25, 16, 6, 0.6)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 16, t * 0.22, 0.085, "rgba(253, 224, 71, 0.22)");
    drawRotatingBeams(ctx, cx, cy, maxR, 8, -t * 0.14, 0.14, "rgba(245, 158, 11, 0.14)");

    ctx.save();
    for (let i = 0; i < 4; i += 1) {
      const rPhase = (t * 0.22 + i * 0.25) % 1;
      const r = maxR * (0.15 + rPhase * 0.82);
      ctx.strokeStyle = `rgba(253, 230, 138, ${((1 - rPhase) * 0.55).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, minDim * 0.006);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();

    drawOrbitalParticles(ctx, cx, cy, maxR, t, 30, "253, 224, 71", 0.28);
  },

  volchok(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, "rgba(217, 119, 6, 0.28)"],
      [0.55, "rgba(69, 34, 6, 0.35)"],
      [1, "#000000"],
    ]);

    // 13 ChGK table sectors
    ctx.save();
    ctx.strokeStyle = "rgba(229, 184, 75, 0.22)";
    ctx.lineWidth = Math.max(1, minDim * 0.003);
    for (let i = 0; i < 13; i += 1) {
      const a = (i / 13) * TWO_PI;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * maxR * 0.16, cy + Math.sin(a) * maxR * 0.16);
      ctx.lineTo(cx + Math.cos(a) * maxR * 0.92, cy + Math.sin(a) * maxR * 0.92);
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(245, 158, 11, 0.5)";
    ctx.lineWidth = Math.max(2, minDim * 0.008);
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.9, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();

    // Spinning roulette light-arrow with golden motion trail
    const spinSpeed = 4.6;
    const arrowAngle = t * spinSpeed;

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const trailSteps = 18;
    for (let i = trailSteps; i >= 1; i -= 1) {
      const frac = 1 - i / trailSteps;
      const a0 = arrowAngle - i * 0.095;
      const a1 = arrowAngle - (i - 1) * 0.095;
      ctx.strokeStyle = `rgba(251, 191, 36, ${(frac * 0.42).toFixed(3)})`;
      ctx.lineWidth = Math.max(4, minDim * 0.045 * frac);
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * 0.62, a0, a1);
      ctx.stroke();
    }

    // Tapered golden arrow pointer
    ctx.translate(cx, cy);
    ctx.rotate(arrowAngle);
    ctx.shadowColor = "#f59e0b";
    ctx.shadowBlur = minDim * 0.04;
    ctx.fillStyle = "#fef08a";
    ctx.beginPath();
    ctx.moveTo(maxR * 0.86, 0);
    ctx.lineTo(-maxR * 0.18, -minDim * 0.032);
    ctx.lineTo(-maxR * 0.08, 0);
    ctx.lineTo(-maxR * 0.18, minDim * 0.032);
    ctx.closePath();
    ctx.fill();

    // Brass spindle cap
    ctx.fillStyle = "#f59e0b";
    ctx.beginPath();
    ctx.arc(0, 0, minDim * 0.045, 0, TWO_PI);
    ctx.fill();
    ctx.restore();
  },

  gong(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const decay = Math.exp(-t * 0.35);

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(254, 240, 138, ${(0.55 * (0.4 + 0.6 * decay)).toFixed(3)})`],
      [0.35, `rgba(217, 119, 6, ${(0.35 * (0.4 + 0.6 * decay)).toFixed(3)})`],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 12, t * 0.25, 0.06, "rgba(253, 224, 71, 0.18)");

    // Expanding concentric shockwaves
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 6; i += 1) {
      const wave = (t * 0.55 + i / 6) % 1;
      const r = maxR * (0.06 + wave * 0.94);
      const alpha = (1 - wave) * (1 - wave) * 0.85;
      ctx.strokeStyle = `rgba(251, 191, 36, ${alpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(2, minDim * (0.024 * (1 - wave * 0.6)));
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();
  },

  timer_60(ctx, w, h, state) {
    drawTimerCountdown(ctx, w, h, state, 60, 50);
  },

  timer_20(ctx, w, h, state) {
    drawTimerCountdown(ctx, w, h, state, 20, 15);
  },

  black_box(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const pulse = 0.8 + 0.2 * Math.sin(t * 2.2);

    // High-contrast stark silver/white overhead spotlight cone
    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(226, 232, 240, ${(0.28 * pulse).toFixed(3)})`],
      [0.42, "rgba(100, 116, 139, 0.14)"],
      [0.72, "rgba(15, 23, 42, 0.25)"],
      [1, "#000000"],
    ]);

    // Aperture spotlight ring
    ctx.save();
    ctx.strokeStyle = "rgba(248, 250, 252, 0.35)";
    ctx.lineWidth = Math.max(1.5, minDim * 0.005);
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.72, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();

    // 3D rotating cube silhouette with crisp silver rim-light
    const ay = t * 0.85;
    const ax = 0.58 + 0.25 * Math.sin(t * 0.5);
    const cosY = Math.cos(ay);
    const sinY = Math.sin(ay);
    const cosX = Math.cos(ax);
    const sinX = Math.sin(ax);
    const scale = minDim * 0.16;

    const verts = [
      [-1, -1, -1],
      [1, -1, -1],
      [1, 1, -1],
      [-1, 1, -1],
      [-1, -1, 1],
      [1, -1, 1],
      [1, 1, 1],
      [-1, 1, 1],
    ].map(([vx, vy, vz]) => {
      const rx = vx * cosY - vz * sinY;
      const rz1 = vx * sinY + vz * cosY;
      const ry = vy * cosX - rz1 * sinX;
      const rz = vy * sinX + rz1 * cosX;
      const persp = 3.6 / (3.6 - rz * 0.65);
      return [cx + rx * scale * persp, cy + ry * scale * persp, rz];
    });

    const faces = [
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [0, 1, 5, 4],
      [2, 3, 7, 6],
      [1, 2, 6, 5],
      [0, 3, 7, 4],
    ];

    // Sort back-to-front by average z
    const sortedFaces = faces
      .map((idx) => ({
        idx,
        avgZ: idx.reduce((sum, v) => sum + verts[v][2], 0) / 4,
      }))
      .sort((a, b) => a.avgZ - b.avgZ);

    ctx.save();
    for (const face of sortedFaces) {
      const [a, b, c, d] = face.idx;
      ctx.beginPath();
      ctx.moveTo(verts[a][0], verts[a][1]);
      ctx.lineTo(verts[b][0], verts[b][1]);
      ctx.lineTo(verts[c][0], verts[c][1]);
      ctx.lineTo(verts[d][0], verts[d][1]);
      ctx.closePath();
      const shade = Math.round(clamp(10 + (face.avgZ + 1) * 14, 6, 36));
      ctx.fillStyle = `rgb(${shade}, ${shade + 2}, ${shade + 6})`;
      ctx.fill();
      ctx.strokeStyle = "rgba(241, 245, 249, 0.85)";
      ctx.lineWidth = Math.max(1.5, minDim * 0.005);
      ctx.stroke();
    }
    ctx.restore();
  },

  correct(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, "rgba(16, 185, 129, 0.42)"],
      [0.45, "rgba(6, 95, 70, 0.25)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 14, t * 0.55, 0.075, "rgba(52, 211, 153, 0.26)");
    drawRotatingBeams(ctx, cx, cy, maxR, 7, -t * 0.35, 0.09, "rgba(251, 191, 36, 0.2)");

    ctx.save();
    for (let i = 0; i < 3; i += 1) {
      const p = (t * 0.45 + i * 0.33) % 1;
      ctx.strokeStyle = `rgba(110, 231, 183, ${((1 - p) * 0.65).toFixed(3)})`;
      ctx.lineWidth = Math.max(2, minDim * 0.009);
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * (0.12 + p * 0.85), 0, TWO_PI);
      ctx.stroke();
    }
    ctx.restore();

    drawOrbitalParticles(ctx, cx, cy, maxR, t, 34, "167, 243, 208", 0.45);
  },

  wrong(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const pulse = 0.65 + 0.35 * Math.sin(t * 3.1);

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(220, 38, 38, ${(0.36 * pulse).toFixed(3)})`],
      [0.48, "rgba(30, 58, 138, 0.3)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 6, t * 0.42, 0.14, "rgba(239, 68, 68, 0.24)");
    drawRotatingBeams(ctx, cx, cy, maxR, 6, -t * 0.32 + 0.5, 0.12, "rgba(59, 130, 246, 0.22)");

    ctx.save();
    ctx.strokeStyle = `rgba(248, 113, 113, ${(0.55 * pulse).toFixed(3)})`;
    ctx.lineWidth = Math.max(2, minDim * 0.012);
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.78, 0, TWO_PI);
    ctx.stroke();

    ctx.strokeStyle = "rgba(96, 165, 250, 0.35)";
    ctx.lineWidth = Math.max(1.5, minDim * 0.005);
    ctx.beginPath();
    ctx.arc(cx, cy, maxR * 0.52, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();
  },

  specials(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, "rgba(168, 85, 247, 0.34)"],
      [0.46, "rgba(6, 182, 212, 0.2)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 10, t * 0.65, 0.08, "rgba(192, 132, 252, 0.22)");
    drawRotatingBeams(ctx, cx, cy, maxR, 5, -t * 0.48, 0.1, "rgba(34, 211, 238, 0.22)");

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(t * 0.4);
    ctx.strokeStyle = "rgba(34, 211, 238, 0.55)";
    ctx.lineWidth = Math.max(1.5, minDim * 0.006);
    ctx.setLineDash([minDim * 0.04, minDim * 0.025]);
    ctx.beginPath();
    ctx.arc(0, 0, maxR * 0.72, 0, TWO_PI);
    ctx.stroke();
    ctx.restore();

    drawOrbitalParticles(ctx, cx, cy, maxR, t, 28, "34, 211, 238", 0.5);
  },

  finale(ctx, w, h, state) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const minDim = Math.min(w, h);
    const maxR = minDim * 0.48;
    const t = state.timeSec ?? 0;
    const shimmer = 0.75 + 0.25 * Math.sin(t * 1.6);

    fillRadialBackdrop(ctx, w, h, cx, cy, maxR, [
      [0, `rgba(253, 224, 71, ${(0.45 * shimmer).toFixed(3)})`],
      [0.4, "rgba(147, 51, 234, 0.25)"],
      [0.8, "rgba(30, 15, 50, 0.35)"],
      [1, "#000000"],
    ]);

    drawRotatingBeams(ctx, cx, cy, maxR, 18, t * 0.24, 0.06, "rgba(250, 204, 21, 0.24)");
    drawRotatingBeams(ctx, cx, cy, maxR, 9, -t * 0.16, 0.11, "rgba(192, 132, 252, 0.18)");

    // Shimmering crystal-owl aurora rings & diamond star
    ctx.save();
    for (const [ratio, color] of [
      [0.88, "rgba(250, 204, 21, 0.5)"],
      [0.65, "rgba(216, 180, 254, 0.42)"],
      [0.42, "rgba(254, 240, 138, 0.65)"],
    ]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.5, minDim * 0.006);
      ctx.beginPath();
      ctx.arc(cx, cy, maxR * ratio, 0, TWO_PI);
      ctx.stroke();
    }

    ctx.translate(cx, cy);
    ctx.rotate(t * 0.2);
    ctx.fillStyle = "rgba(254, 249, 195, 0.85)";
    ctx.shadowColor = "#facc15";
    ctx.shadowBlur = minDim * 0.05;
    for (let i = 0; i < 4; i += 1) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(0, -minDim * 0.09);
      ctx.lineTo(minDim * 0.018, 0);
      ctx.lineTo(0, minDim * 0.09);
      ctx.lineTo(-minDim * 0.018, 0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    drawOrbitalParticles(ctx, cx, cy, maxR, t, 36, "254, 240, 138", 0.32);
  },
});

export class ChgkVideoEngine {
  #container;
  #isPreview;
  #decks = [];
  #activeDeckIndex = 0;
  #currentVideoId = IDLE_CEILING_VIDEO.id;
  #currentResolvedUrl = null;
  #currentStartedAtMs = null;
  #mediaMap = { cues: {}, idleVideoUrl: null };
  #externalProgress = null;
  #transitionToken = 0;
  #cleanupTimer = null;
  #resizeObserver = null;
  #windowResizeHandler = null;
  #disposed = false;

  constructor(containerEl, { isPreview = false } = {}) {
    if (!containerEl) {
      throw new TypeError("ChgkVideoEngine requires a container element");
    }
    this.#container = containerEl;
    this.#isPreview = Boolean(isPreview);

    const doc = containerEl.ownerDocument || globalThis.document;
    this.#container.innerHTML = "";
    if (!this.#container.style.position) {
      const computedPos = globalThis.getComputedStyle?.(this.#container)?.position;
      if (!computedPos || computedPos === "static") {
        this.#container.style.position = "relative";
      }
    }
    if (!this.#container.style.overflow) {
      this.#container.style.overflow = "hidden";
    }
    if (!this.#container.style.backgroundColor) {
      this.#container.style.backgroundColor = "#000000";
    }

    for (let i = 0; i < 2; i += 1) {
      const deckEl = doc.createElement("div");
      deckEl.className = "chgk-video-deck";
      Object.assign(deckEl.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        backgroundColor: "#000000",
        willChange: "opacity",
        pointerEvents: "none",
        opacity: i === 0 ? "1" : "0",
        zIndex: i === 0 ? "2" : "1",
        transition: "none",
      });

      const videoEl = doc.createElement("video");
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.loop = true;
      videoEl.preload = "auto";
      Object.assign(videoEl.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        objectFit: "cover",
        display: "none",
      });

      const canvasEl = doc.createElement("canvas");
      Object.assign(canvasEl.style, {
        position: "absolute",
        inset: "0",
        width: "100%",
        height: "100%",
        display: "block",
      });

      deckEl.appendChild(videoEl);
      deckEl.appendChild(canvasEl);
      this.#container.appendChild(deckEl);

      this.#decks.push({
        el: deckEl,
        videoEl,
        canvasEl,
        ctx: canvasEl.getContext("2d"),
        sourceMode: "canvas",
        videoId: IDLE_CEILING_VIDEO.id,
        presetKey: IDLE_CEILING_VIDEO.visualPreset,
        rafId: null,
        errorHandler: null,
        startedAtMs: Date.now(),
        activatedPerfMs: globalThis.performance?.now?.() ?? Date.now(),
        cssW: 640,
        cssH: 360,
        dpr: 1,
      });
    }

    if (typeof globalThis.ResizeObserver === "function") {
      this.#resizeObserver = new globalThis.ResizeObserver(() => this.resize());
      this.#resizeObserver.observe(this.#container);
    } else if (typeof globalThis.addEventListener === "function") {
      this.#windowResizeHandler = () => this.resize();
      globalThis.addEventListener("resize", this.#windowResizeHandler);
    }

    this.resize();
    this.#prepareDeck(this.#decks[0], IDLE_CEILING_VIDEO.id, Date.now(), 0);
  }

  resolveVideoUrl(videoId) {
    if (!videoId || videoId === IDLE_CEILING_VIDEO.id) {
      return this.#mediaMap.idleVideoUrl ?? null;
    }
    return this.#mediaMap.cues?.[videoId]?.videoUrl ?? null;
  }

  resolveVisualPreset(videoId) {
    if (!videoId || videoId === IDLE_CEILING_VIDEO.id) {
      return IDLE_CEILING_VIDEO.visualPreset;
    }
    const cue = getCueById(videoId);
    if (cue && typeof VISUAL_PRESETS[cue.visualPreset] === "function") {
      return cue.visualPreset;
    }
    return IDLE_CEILING_VIDEO.visualPreset;
  }

  getCurrentVideoId() {
    return this.#currentVideoId;
  }

  getCurrentSourceMode() {
    return this.#decks[this.#activeDeckIndex]?.sourceMode ?? "canvas";
  }

  setTimerProgress(progressObj) {
    this.#externalProgress = progressObj ? { ...progressObj } : null;
  }

  updateMediaMap(mediaData) {
    if (!mediaData || typeof mediaData !== "object") {
      return;
    }
    const prevUrl = this.#currentResolvedUrl;
    this.#mediaMap = {
      cues: mediaData.cues && typeof mediaData.cues === "object" ? { ...mediaData.cues } : {},
      idleVideoUrl: mediaData.idleVideoUrl ?? null,
    };
    const nextUrl = this.resolveVideoUrl(this.#currentVideoId);
    if (nextUrl !== prevUrl) {
      this.transitionTo(this.#currentVideoId, 350, {
        forceReload: true,
        startedAtMs: this.#currentStartedAtMs,
      });
    }
  }

  resize() {
    if (this.#disposed) {
      return;
    }
    const rect = this.#container.getBoundingClientRect?.() ?? { width: 0, height: 0 };
    const cssW = Math.max(1, Math.round(this.#container.clientWidth || rect.width || 640));
    const cssH = Math.max(1, Math.round(this.#container.clientHeight || rect.height || 360));
    const maxDpr = this.#isPreview ? 1.25 : 2;
    const dpr = Math.min(maxDpr, Math.max(1, Number(globalThis.devicePixelRatio) || 1));

    for (const deck of this.#decks) {
      deck.cssW = cssW;
      deck.cssH = cssH;
      deck.dpr = dpr;
      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (deck.canvasEl.width !== targetW) {
        deck.canvasEl.width = targetW;
      }
      if (deck.canvasEl.height !== targetH) {
        deck.canvasEl.height = targetH;
      }
    }
  }

  transitionTo(nextVideoId, fadeDurationMs = 700, { forceReload = false, startedAtMs = null } = {}) {
    if (this.#disposed) {
      return;
    }
    const targetId = nextVideoId || IDLE_CEILING_VIDEO.id;

    if (!forceReload && targetId === this.#currentVideoId) {
      if (startedAtMs !== null && startedAtMs !== undefined) {
        this.#currentStartedAtMs = startedAtMs;
        const activeDeck = this.#decks[this.#activeDeckIndex];
        if (activeDeck) {
          activeDeck.startedAtMs = startedAtMs;
        }
      }
      return;
    }

    const rawFadeMs = Math.max(
      50,
      Number.isFinite(Number(fadeDurationMs)) ? Number(fadeDurationMs) : 700,
    );
    const fadeMs = Math.min(1500, rawFadeMs);
    this.#transitionToken += 1;
    const token = this.#transitionToken;

    if (this.#cleanupTimer !== null) {
      clearTimeout(this.#cleanupTimer);
      this.#cleanupTimer = null;
    }

    this.#externalProgress = null;

    const outgoingIndex = this.#activeDeckIndex;
    const incomingIndex = outgoingIndex === 0 ? 1 : 0;
    const outgoingDeck = this.#decks[outgoingIndex];
    const incomingDeck = this.#decks[incomingIndex];

    this.#stopDeck(incomingDeck);
    this.#prepareDeck(incomingDeck, targetId, startedAtMs, token);

    incomingDeck.el.style.transition = "none";
    incomingDeck.el.style.opacity = "0";
    incomingDeck.el.style.zIndex = "2";
    outgoingDeck.el.style.zIndex = "1";

    // Force reflow so opacity transition ramps cleanly from 0 -> 1 without blink
    void incomingDeck.el.offsetWidth;

    const transitionCss = `opacity ${fadeMs}ms ease-in-out`;
    incomingDeck.el.style.transition = transitionCss;
    outgoingDeck.el.style.transition = transitionCss;
    incomingDeck.el.style.opacity = "1";
    outgoingDeck.el.style.opacity = "0";

    this.#activeDeckIndex = incomingIndex;
    this.#currentVideoId = targetId;
    this.#currentStartedAtMs = startedAtMs;

    this.#cleanupTimer = setTimeout(() => {
      if (this.#disposed || token !== this.#transitionToken) {
        return;
      }
      this.#cleanupTimer = null;
      this.#stopDeck(outgoingDeck);
    }, fadeMs + 80);
  }

  #prepareDeck(deck, videoId, startedAtMs, token) {
    const videoUrl = this.resolveVideoUrl(videoId);
    const presetKey = this.resolveVisualPreset(videoId);

    deck.videoId = videoId;
    deck.presetKey = presetKey;
    deck.startedAtMs = startedAtMs ?? Date.now();
    deck.activatedPerfMs = globalThis.performance?.now?.() ?? Date.now();
    this.#currentResolvedUrl = videoUrl;

    if (videoUrl) {
      deck.sourceMode = "video";
      deck.canvasEl.style.display = "none";
      deck.videoEl.style.display = "block";
      deck.videoEl.loop = true;
      deck.videoEl.muted = true;
      deck.videoEl.playsInline = true;
      deck.videoEl.src = videoUrl;
      try {
        deck.videoEl.currentTime = 0;
      } catch {
        // Ignore seek errors before metadata loads
      }

      const fallback = () => {
        if (this.#disposed || deck.videoId !== videoId) {
          return;
        }
        if (token !== 0 && this.#transitionToken !== token && this.#decks[this.#activeDeckIndex] !== deck) {
          return;
        }
        this.#clearVideoElement(deck);
        this.#startDeckCanvas(deck, videoId, presetKey);
      };

      deck.errorHandler = fallback;
      deck.videoEl.addEventListener("error", fallback, { once: true });

      const playPromise = deck.videoEl.play?.();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch((err) => {
          if (err?.name !== "AbortError") {
            fallback();
          }
        });
      }
    } else {
      this.#startDeckCanvas(deck, videoId, presetKey);
    }
  }

  #startDeckCanvas(deck, videoId, presetKey) {
    deck.sourceMode = "canvas";
    deck.videoEl.style.display = "none";
    deck.canvasEl.style.display = "block";

    const renderer = VISUAL_PRESETS[presetKey] ?? VISUAL_PRESETS.casino_ambient;
    const cue = videoId === IDLE_CEILING_VIDEO.id ? null : getCueById(videoId);
    const raf = globalThis.requestAnimationFrame;

    const renderFrame = (nowPerf) => {
      if (this.#disposed || deck.sourceMode !== "canvas") {
        return;
      }
      const timeSec = Math.max(0, (nowPerf - deck.activatedPerfMs) / 1000);
      const durationSec = cue ? cue.durationSec : 0;

      let elapsedSec = 0;
      let remainingSec = 0;
      let progress = 0;

      if (cue) {
        if (this.#decks[this.#activeDeckIndex] === deck && this.#externalProgress) {
          elapsedSec = clamp(this.#externalProgress.elapsedSec ?? 0, 0, durationSec);
          remainingSec = Math.max(0, this.#externalProgress.remainingSec ?? durationSec - elapsedSec);
          progress = clamp(this.#externalProgress.progress ?? elapsedSec / durationSec, 0, 1);
        } else {
          elapsedSec = clamp((Date.now() - deck.startedAtMs) / 1000, 0, durationSec);
          remainingSec = Math.max(0, durationSec - elapsedSec);
          progress = durationSec > 0 ? clamp(elapsedSec / durationSec, 0, 1) : 0;
        }
      }

      if (deck.ctx) {
        deck.ctx.setTransform(deck.dpr, 0, 0, deck.dpr, 0, 0);
        renderer(deck.ctx, deck.cssW, deck.cssH, {
          timeSec,
          elapsedSec,
          durationSec,
          remainingSec,
          progress,
          isPreview: this.#isPreview,
          videoId,
        });
      }

      if (typeof raf === "function") {
        deck.rafId = raf(renderFrame);
      }
    };

    renderFrame(globalThis.performance?.now?.() ?? Date.now());
  }

  #clearVideoElement(deck) {
    if (deck.errorHandler) {
      deck.videoEl.removeEventListener("error", deck.errorHandler);
      deck.errorHandler = null;
    }
    try {
      deck.videoEl.pause();
      if (deck.videoEl.hasAttribute("src")) {
        deck.videoEl.removeAttribute("src");
        deck.videoEl.load();
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  #stopDeck(deck) {
    if (deck.rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(deck.rafId);
      deck.rafId = null;
    }
    this.#clearVideoElement(deck);
    deck.sourceMode = "idle";
  }

  dispose() {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    if (this.#cleanupTimer !== null) {
      clearTimeout(this.#cleanupTimer);
      this.#cleanupTimer = null;
    }
    if (this.#resizeObserver) {
      this.#resizeObserver.disconnect();
      this.#resizeObserver = null;
    }
    if (this.#windowResizeHandler && typeof globalThis.removeEventListener === "function") {
      globalThis.removeEventListener("resize", this.#windowResizeHandler);
      this.#windowResizeHandler = null;
    }
    for (const deck of this.#decks) {
      this.#stopDeck(deck);
    }
    this.#decks.length = 0;
    this.#container.innerHTML = "";
  }
}
