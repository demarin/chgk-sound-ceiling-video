/**
 * ChGK Broadcast Web Audio Crossfade & Synthesized Cue Engine.
 * Node-safe module: never accesses window, document, or AudioContext at module load.
 */

import { getCueById } from "./catalog.js";

const NOISE_BUFFER_CACHE = new WeakMap();
const ECHO_DUST_IR_CACHE = new WeakMap();
const MIN_EXP_GAIN = 0.0001;

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function getEchoDustImpulseBuffer(ctx, durationSec = 3.4) {
  let buffer = ECHO_DUST_IR_CACHE.get(ctx);
  if (buffer) {
    return buffer;
  }
  const sampleRate = Math.max(8000, Number(ctx.sampleRate) || 44100);
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  buffer = ctx.createBuffer(2, length, sampleRate);

  const tapTimes = [0.023, 0.047, 0.079, 0.118, 0.167];
  const tapAmps = [0.38, 0.30, 0.23, 0.17, 0.12];

  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let seed = (0xc46c2026 ^ (ch === 0 ? 0 : 0x9e3779b9)) >>> 0;
    if (seed === 0) {
      seed = 0x12345678;
    }
    let lp = 0;
    for (let i = 0; i < length; i += 1) {
      seed ^= (seed << 13) >>> 0;
      seed ^= seed >>> 17;
      seed ^= (seed << 5) >>> 0;
      const raw = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      const t = i / sampleRate;
      const bloom = clamp(t / 0.025, 0, 1);
      const env = 0.55 * Math.exp(-t / 0.85) + 0.45 * Math.exp(-t / 1.65);
      const alpha = clamp(0.82 - 0.68 * (t / durationSec), 0.10, 0.85);
      lp += alpha * (raw - lp);
      data[i] = lp * bloom * env;
    }
    for (let k = 0; k < tapTimes.length; k += 1) {
      const idx = Math.floor((tapTimes[k] + ch * 0.0045) * sampleRate);
      if (idx >= 0 && idx < length) {
        const sign = (k + ch) % 2 === 0 ? 1 : -1;
        data[idx] += sign * tapAmps[k];
      }
    }
  }

  let peak = 0;
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      const absVal = Math.abs(data[i]);
      if (absVal > peak) {
        peak = absVal;
      }
    }
  }
  if (peak > 1e-6) {
    const scale = 0.55 / peak;
    for (let ch = 0; ch < 2; ch += 1) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < length; i += 1) {
        data[i] *= scale;
      }
    }
  }

  ECHO_DUST_IR_CACHE.set(ctx, buffer);
  return buffer;
}

function getNoiseBuffer(ctx, durationSec = 2) {
  let buffer = NOISE_BUFFER_CACHE.get(ctx);
  if (buffer) {
    return buffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  NOISE_BUFFER_CACHE.set(ctx, buffer);
  return buffer;
}

function scheduleTone(
  ctx,
  destination,
  nodes,
  {
    freq,
    endFreq = null,
    type = "triangle",
    start,
    duration,
    peak = 0.16,
    attack = 0.012,
    release = 0.045,
    detune = 0,
    filterFreq = null,
    filterQ = 1,
    vibratoRate = 0,
    vibratoDepth = 0,
  },
) {
  const safeDur = Math.max(0.02, duration);
  const safePeak = clamp(peak, 0.001, 0.42);
  const atk = Math.min(attack, safeDur * 0.4);
  const rel = Math.min(release, safeDur * 0.45);
  const end = start + safeDur;

  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), start);
  if (endFreq !== null && endFreq > 0) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), end);
  }
  if (detune !== 0) {
    osc.detune.setValueAtTime(detune, start);
  }

  const env = ctx.createGain();
  env.gain.setValueAtTime(MIN_EXP_GAIN, start);
  env.gain.exponentialRampToValueAtTime(safePeak, start + Math.max(0.004, atk));
  const sustainEnd = Math.max(start + atk + 0.002, end - rel);
  env.gain.setValueAtTime(safePeak, sustainEnd);
  env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, end);
  env.gain.linearRampToValueAtTime(0, end + 0.008);

  if (vibratoRate > 0 && vibratoDepth > 0) {
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.type = "sine";
    lfo.frequency.setValueAtTime(vibratoRate, start);
    lfoGain.gain.setValueAtTime(vibratoDepth, start);
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    lfo.start(start);
    lfo.stop(end + 0.015);
    nodes.push(lfo, lfoGain);
  }

  if (filterFreq !== null) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(filterFreq, start);
    filter.Q.setValueAtTime(filterQ, start);
    osc.connect(filter);
    filter.connect(env);
    nodes.push(filter);
  } else {
    osc.connect(env);
  }

  env.connect(destination);
  osc.start(start);
  osc.stop(end + 0.015);
  nodes.push(osc, env);
}

function scheduleFmTone(
  ctx,
  destination,
  nodes,
  {
    carrierFreq,
    modFreq,
    modIndex,
    carrierType = "sine",
    modType = "sine",
    start,
    duration,
    peak = 0.2,
    attack = 0.006,
  },
) {
  const safeDur = Math.max(0.04, duration);
  const safePeak = clamp(peak, 0.001, 0.42);
  const atk = Math.min(attack, safeDur * 0.25);
  const end = start + safeDur;

  const carrier = ctx.createOscillator();
  const mod = ctx.createOscillator();
  const modGain = ctx.createGain();
  const env = ctx.createGain();

  carrier.type = carrierType;
  carrier.frequency.setValueAtTime(Math.max(20, carrierFreq), start);

  mod.type = modType;
  mod.frequency.setValueAtTime(Math.max(1, modFreq), start);
  modGain.gain.setValueAtTime(Math.max(0.1, modIndex), start);
  modGain.gain.exponentialRampToValueAtTime(1, end);

  env.gain.setValueAtTime(MIN_EXP_GAIN, start);
  env.gain.exponentialRampToValueAtTime(safePeak, start + Math.max(0.003, atk));
  env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, end);
  env.gain.linearRampToValueAtTime(0, end + 0.01);

  mod.connect(modGain);
  modGain.connect(carrier.frequency);
  carrier.connect(env);
  env.connect(destination);

  mod.start(start);
  carrier.start(start);
  mod.stop(end + 0.02);
  carrier.stop(end + 0.02);
  nodes.push(mod, modGain, carrier, env);
}

function scheduleNoiseHit(
  ctx,
  destination,
  nodes,
  { start, duration = 0.08, filterType = "bandpass", freq = 1400, q = 2.0, peak = 0.1 },
) {
  const safeDur = Math.max(0.015, duration);
  const safePeak = clamp(peak, 0.001, 0.35);
  const end = start + safeDur;

  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx, 2);
  src.loop = true;

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(freq, start);
  filter.Q.setValueAtTime(q, start);

  const env = ctx.createGain();
  env.gain.setValueAtTime(MIN_EXP_GAIN, start);
  env.gain.exponentialRampToValueAtTime(safePeak, start + 0.003);
  env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, end);
  env.gain.linearRampToValueAtTime(0, end + 0.005);

  src.connect(filter);
  filter.connect(env);
  env.connect(destination);

  src.start(start);
  src.stop(end + 0.01);
  nodes.push(src, filter, env);
}

function scheduleChord(
  ctx,
  destination,
  nodes,
  { freqs, start, duration, type = "sawtooth", filterFreq = 1600, peak = 0.075, attack = 0.05, release = 0.18 },
) {
  const perVoicePeak = clamp(peak / Math.max(1, Math.sqrt(freqs.length) * 0.7), 0.02, 0.14);
  for (let i = 0; i < freqs.length; i += 1) {
    scheduleTone(ctx, destination, nodes, {
      freq: freqs[i],
      type,
      start,
      duration,
      peak: perVoicePeak,
      attack,
      release,
      detune: (i % 2 === 0 ? -1 : 1) * 4,
      filterFreq,
      filterQ: 0.9,
    });
  }
}

function scheduleTimpani(ctx, destination, nodes, { freq = 65.4, start, duration = 0.75, peak = 0.24 }) {
  scheduleTone(ctx, destination, nodes, {
    freq: freq * 1.18,
    endFreq: freq,
    type: "sine",
    start,
    duration,
    peak,
    attack: 0.006,
    release: duration * 0.85,
  });
  scheduleNoiseHit(ctx, destination, nodes, {
    start,
    duration: 0.055,
    filterType: "lowpass",
    freq: 380,
    q: 0.8,
    peak: peak * 0.45,
  });
}

function buildCountdownTimerPreset(ctx, destination, cue, startTime, warnAtSec, offsetSec = 0) {
  const nodes = [];
  const totalSec = cue.durationSec;
  const clampedOffset = clamp(Number(offsetSec) || 0, 0, totalSec);

  // Subtle studio clock ticks every 1.0s
  for (let sec = Math.ceil(clampedOffset); sec < totalSec; sec += 1) {
    const t = startTime + (sec - clampedOffset);
    const isFinalPhase = sec >= warnAtSec;
    scheduleNoiseHit(ctx, destination, nodes, {
      start: t,
      duration: 0.025,
      filterType: "bandpass",
      freq: isFinalPhase ? 2600 : 1900,
      q: 3.5,
      peak: isFinalPhase ? 0.08 : 0.045,
    });
    scheduleTone(ctx, destination, nodes, {
      freq: sec % 2 === 0 ? 1150 : 920,
      type: "sine",
      start: t,
      duration: 0.028,
      peak: isFinalPhase ? 0.065 : 0.035,
      attack: 0.002,
      release: 0.02,
    });
  }

  // Start beep at 0.0s (880 Hz, 0.22s)
  if (clampedOffset <= 0.05) {
    scheduleTone(ctx, destination, nodes, {
      freq: 880,
      type: "sine",
      start: startTime,
      duration: 0.22,
      peak: 0.26,
      attack: 0.006,
      release: 0.04,
    });
  }

  // Double warning beep at 50.0s / 15.0s (1046.5 Hz, two 0.15s tones at +0.00s & +0.22s)
  for (const offset of [0, 0.22]) {
    const atSec = warnAtSec + offset;
    if (atSec >= clampedOffset) {
      scheduleTone(ctx, destination, nodes, {
        freq: 1046.5,
        type: "sine",
        start: startTime + (atSec - clampedOffset),
        duration: 0.15,
        peak: 0.28,
        attack: 0.005,
        release: 0.035,
      });
    }
  }

  // Final completion tone at 60.0s / 20.0s (1318.5 Hz, 0.80s)
  if (totalSec >= clampedOffset) {
    scheduleTone(ctx, destination, nodes, {
      freq: 1318.5,
      type: "sine",
      start: startTime + (totalSec - clampedOffset),
      duration: 0.8,
      peak: 0.3,
      attack: 0.006,
      release: 0.14,
    });
  }

  return {
    nodes,
    stopAtSec: Math.max(0.05, totalSec + 0.85 - clampedOffset),
  };
}

function buildPatternLoop(ctx, destination, nodes, startTime, totalSec, stepSec, onStep) {
  const steps = Math.floor((totalSec - 0.05) / stepSec);
  for (let i = 0; i < steps; i += 1) {
    const t = startTime + i * stepSec;
    const dur = Math.min(stepSec, startTime + totalSec - t - 0.02);
    if (dur <= 0.03) {
      break;
    }
    onStep(i, t, dur);
  }
}

export const SYNTH_PRESETS = Object.freeze({
  intro_queen(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Dramatic C-minor aria swell: Cm -> Ab -> G7 -> Cm
    const chords = [
      { at: 0, dur: 4.5, freqs: [130.81, 196.0, 261.63, 311.13, 392.0], melody: 523.25 },
      { at: 4.5, dur: 4.5, freqs: [103.83, 155.56, 207.65, 261.63, 311.13], melody: 622.25 },
      { at: 9.0, dur: 4.5, freqs: [98.0, 146.83, 246.94, 293.66, 349.23], melody: 587.33 },
      { at: 13.5, dur: 4.4, freqs: [130.81, 196.0, 261.63, 311.13, 523.25], melody: 523.25 },
    ];
    for (const ch of chords) {
      if (ch.at >= total - 0.1) break;
      const dur = Math.min(ch.dur, total - ch.at - 0.05);
      scheduleChord(ctx, destination, nodes, {
        freqs: ch.freqs,
        start: startTime + ch.at,
        duration: dur,
        type: "sawtooth",
        filterFreq: 1450,
        peak: 0.18,
        attack: 0.35,
        release: 0.55,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: ch.melody,
        type: "triangle",
        start: startTime + ch.at + 0.25,
        duration: Math.max(0.2, dur - 0.35),
        peak: 0.14,
        attack: 0.15,
        release: 0.35,
        vibratoRate: 5.2,
        vibratoDepth: 3.5,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: ch.freqs[0] * 0.5,
        start: startTime + ch.at,
        duration: 0.8,
        peak: 0.2,
      });
    }
    return { nodes, stopAtSec: total };
  },

  zarathustra(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Sunrise C2-G2-C3 organ/brass pedal + heroic fifths + timpani
    scheduleTone(ctx, destination, nodes, {
      freq: 65.41,
      type: "sawtooth",
      start: startTime,
      duration: total - 0.1,
      peak: 0.12,
      attack: 0.8,
      release: 0.9,
      filterFreq: 420,
    });
    const fanfares = [
      { at: 1.0, notes: [130.81, 196.0, 261.63], third: 311.13, fourth: 329.63 },
      { at: 7.5, notes: [130.81, 196.0, 261.63], third: 329.63, fourth: 311.13 },
      { at: 14.0, notes: [130.81, 196.0, 261.63, 523.25], third: 329.63, fourth: 392.0 },
    ];
    for (const f of fanfares) {
      scheduleTone(ctx, destination, nodes, {
        freq: f.notes[0],
        type: "sawtooth",
        start: startTime + f.at,
        duration: 1.4,
        peak: 0.13,
        attack: 0.12,
        filterFreq: 1300,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: f.notes[1],
        type: "sawtooth",
        start: startTime + f.at + 1.1,
        duration: 1.4,
        peak: 0.14,
        attack: 0.12,
        filterFreq: 1500,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: f.notes[2],
        type: "sawtooth",
        start: startTime + f.at + 2.2,
        duration: 1.5,
        peak: 0.16,
        attack: 0.1,
        filterFreq: 1800,
      });
      scheduleChord(ctx, destination, nodes, {
        freqs: [130.81, 196.0, 261.63, f.third],
        start: startTime + f.at + 3.5,
        duration: 1.8,
        type: "sawtooth",
        filterFreq: 2100,
        peak: 0.22,
        attack: 0.04,
        release: 0.4,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: 65.41,
        start: startTime + f.at + 3.5,
        duration: 0.7,
        peak: 0.25,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: 98.0,
        start: startTime + f.at + 4.3,
        duration: 0.65,
        peak: 0.22,
      });
    }
    return { nodes, stopAtSec: total };
  },

  team_present(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    const bassLine = [130.81, 164.81, 196.0, 220.0, 233.08, 220.0, 196.0, 164.81];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.5, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: bassLine[i % bassLine.length],
        type: "triangle",
        start: t,
        duration: Math.min(0.42, dur),
        peak: 0.18,
        attack: 0.01,
        release: 0.08,
      });
      scheduleNoiseHit(ctx, destination, nodes, {
        start: t,
        duration: 0.04,
        filterType: "highpass",
        freq: 5200,
        peak: i % 2 === 1 ? 0.07 : 0.035,
      });
      if (i % 4 === 0 || i % 4 === 3) {
        scheduleChord(ctx, destination, nodes, {
          freqs: [261.63, 329.63, 392.0, 466.16],
          start: t,
          duration: Math.min(0.24, dur),
          type: "sawtooth",
          filterFreq: 1900,
          peak: 0.15,
          attack: 0.01,
          release: 0.07,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  volchok(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Accelerating roulette ticks + "Wild Horse" gallop rhythm
    let t = 0;
    let interval = 0.34;
    let step = 0;
    while (t < total - 0.6) {
      const absT = startTime + t;
      scheduleNoiseHit(ctx, destination, nodes, {
        start: absT,
        duration: 0.03,
        filterType: "bandpass",
        freq: 2600 + (step % 4) * 200,
        q: 4.5,
        peak: 0.1,
      });
      const gallopNotes = [146.83, 146.83, 220.0, 174.61, 196.0, 220.0];
      scheduleTone(ctx, destination, nodes, {
        freq: gallopNotes[step % gallopNotes.length],
        type: "sawtooth",
        start: absT,
        duration: Math.min(0.16, interval * 0.85),
        peak: 0.15,
        attack: 0.008,
        release: 0.04,
        filterFreq: 1700,
      });
      t += interval;
      if (t < total * 0.55) {
        interval = Math.max(0.13, interval * 0.96);
      } else {
        interval = Math.min(0.32, interval * 1.05);
      }
      step += 1;
    }
    scheduleChord(ctx, destination, nodes, {
      freqs: [146.83, 220.0, 293.66, 369.99],
      start: startTime + total - 0.9,
      duration: 0.85,
      type: "sawtooth",
      filterFreq: 2000,
      peak: 0.22,
      attack: 0.02,
      release: 0.3,
    });
    return { nodes, stopAtSec: total };
  },

  gong(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Deep metallic FM shimmer + noise impact
    scheduleNoiseHit(ctx, destination, nodes, {
      start: startTime,
      duration: 0.16,
      filterType: "bandpass",
      freq: 950,
      q: 1.2,
      peak: 0.22,
    });
    scheduleFmTone(ctx, destination, nodes, {
      carrierFreq: 110.0,
      modFreq: 163.5,
      modIndex: 280,
      start: startTime,
      duration: total - 0.1,
      peak: 0.24,
      attack: 0.005,
    });
    scheduleFmTone(ctx, destination, nodes, {
      carrierFreq: 221.5,
      modFreq: 311.0,
      modIndex: 180,
      start: startTime,
      duration: Math.max(1.5, total * 0.85),
      peak: 0.14,
      attack: 0.01,
    });
    scheduleTone(ctx, destination, nodes, {
      freq: 55.0,
      type: "sine",
      start: startTime,
      duration: total - 0.1,
      peak: 0.22,
      attack: 0.02,
      release: total * 0.75,
    });
    return { nodes, stopAtSec: total };
  },

  minute_60(ctx, destination, cue, startTime, offsetSec = 0) {
    return buildCountdownTimerPreset(ctx, destination, cue, startTime, 50, offsetSec);
  },

  blitz_20(ctx, destination, cue, startTime, offsetSec = 0) {
    return buildCountdownTimerPreset(ctx, destination, cue, startTime, 15, offsetSec);
  },

  black_box(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Upbeat "Ra-ta-ta" staccato brass & snare groove
    const riff = [293.66, 293.66, 349.23, 392.0, 440.0, 392.0, 349.23, 329.63];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.25, (i, t, dur) => {
      if (i % 2 === 0 || i % 8 === 3) {
        scheduleTone(ctx, destination, nodes, {
          freq: riff[i % riff.length],
          type: "square",
          start: t,
          duration: Math.min(0.14, dur),
          peak: 0.13,
          attack: 0.006,
          release: 0.03,
          filterFreq: 1650,
        });
      }
      if (i % 4 === 2) {
        scheduleNoiseHit(ctx, destination, nodes, {
          start: t,
          duration: 0.07,
          filterType: "highpass",
          freq: 1800,
          peak: 0.1,
        });
      }
      if (i % 4 === 0) {
        scheduleTimpani(ctx, destination, nodes, {
          freq: 73.42,
          start: t,
          duration: 0.2,
          peak: 0.16,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  correct_1(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Bright major swing brass + tom groove (Sing, Sing, Sing energy)
    const swing = [523.25, 659.25, 783.99, 659.25, 880.0, 783.99, 659.25, 587.33];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.35, (i, t, dur) => {
      scheduleTimpani(ctx, destination, nodes, {
        freq: i % 2 === 0 ? 98.0 : 130.81,
        start: t,
        duration: 0.25,
        peak: 0.16,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: swing[i % swing.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.24, dur),
        peak: 0.15,
        attack: 0.01,
        filterFreq: 2200,
      });
      if (i % 4 === 0) {
        scheduleChord(ctx, destination, nodes, {
          freqs: [261.63, 329.63, 392.0, 523.25],
          start: t,
          duration: Math.min(0.55, dur * 1.5),
          type: "sawtooth",
          filterFreq: 2100,
          peak: 0.16,
          attack: 0.015,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  correct_2(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // "In the Mood" style bouncy major arpeggio swing
    const arp = [233.08, 293.66, 349.23, 466.16, 349.23, 293.66, 261.63, 349.23];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.28, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: arp[i % arp.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.22, dur),
        peak: 0.15,
        attack: 0.01,
        filterFreq: 1950,
      });
      if (i % 4 === 2) {
        scheduleNoiseHit(ctx, destination, nodes, {
          start: t,
          duration: 0.05,
          filterType: "highpass",
          freq: 4500,
          peak: 0.075,
        });
      }
      if (i % 8 === 0) {
        scheduleChord(ctx, destination, nodes, {
          freqs: [233.08, 293.66, 349.23, 466.16],
          start: t,
          duration: Math.min(0.7, total - i * 0.28 - 0.05),
          type: "triangle",
          peak: 0.16,
          attack: 0.02,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  correct_3(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Driving high-energy synth fanfare ("The Race")
    const lead = [329.63, 392.0, 493.88, 659.25, 587.33, 493.88, 392.0, 440.0];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.2, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: i % 2 === 0 ? 82.41 : 164.81,
        type: "sawtooth",
        start: t,
        duration: Math.min(0.16, dur),
        peak: 0.15,
        attack: 0.005,
        filterFreq: 900,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: lead[i % lead.length],
        type: "square",
        start: t,
        duration: Math.min(0.15, dur),
        peak: 0.11,
        attack: 0.006,
        filterFreq: 2400,
      });
    });
    return { nodes, stopAtSec: total };
  },

  correct_4(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Upbeat F-major big-band swing brass progression
    const lead = [349.23, 440.0, 523.25, 587.33, 698.46, 587.33, 523.25, 440.0];
    const bass = [87.31, 110.0, 130.81, 146.83];
    const chords = [
      [349.23, 440.0, 523.25, 659.25],
      [261.63, 329.63, 392.0, 466.16],
    ];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.3, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: lead[i % lead.length],
        type: "sawtooth",
        filterFreq: 2150,
        start: t,
        duration: Math.min(0.24, dur),
        peak: 0.14,
        attack: 0.01,
      });
      if (i % 2 === 0) {
        scheduleTimpani(ctx, destination, nodes, {
          freq: bass[Math.floor(i / 2) % bass.length],
          start: t,
          duration: 0.24,
          peak: 0.15,
        });
      } else {
        scheduleNoiseHit(ctx, destination, nodes, {
          start: t,
          duration: 0.045,
          filterType: "highpass",
          freq: 5200,
          peak: 0.06,
        });
      }
      if (i % 4 === 0) {
        scheduleChord(ctx, destination, nodes, {
          freqs: chords[Math.floor(i / 4) % chords.length],
          start: t,
          duration: Math.min(0.48, dur * 1.4),
          type: "sawtooth",
          filterFreq: 2000,
          peak: 0.15,
          attack: 0.015,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  wrong_1(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // "Anvil Chorus" dramatic minor brass + metallic anvil hits
    const minor = [220.0, 261.63, 246.94, 220.0, 196.0, 220.0];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.65, (i, t, dur) => {
      if (i % 2 === 1) {
        scheduleFmTone(ctx, destination, nodes, {
          carrierFreq: 880,
          modFreq: 1340,
          modIndex: 420,
          start: t,
          duration: Math.min(0.45, dur),
          peak: 0.18,
          attack: 0.003,
        });
      }
      scheduleTone(ctx, destination, nodes, {
        freq: minor[i % minor.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.48, dur),
        peak: 0.15,
        attack: 0.015,
        filterFreq: 1350,
      });
    });
    return { nodes, stopAtSec: total };
  },

  wrong_2(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Melancholic saxophone-like vibrato melody over minor pad
    const sax = [329.63, 293.66, 261.63, 246.94, 220.0, 246.94, 261.63, 220.0];
    scheduleChord(ctx, destination, nodes, {
      freqs: [110.0, 164.81, 220.0, 261.63],
      start: startTime,
      duration: total - 0.1,
      type: "triangle",
      filterFreq: 950,
      peak: 0.14,
      attack: 0.3,
      release: 0.6,
    });
    buildPatternLoop(ctx, destination, nodes, startTime, total, 1.5, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: sax[i % sax.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(1.25, dur),
        peak: 0.16,
        attack: 0.09,
        release: 0.25,
        filterFreq: 1450,
        vibratoRate: 5.5,
        vibratoDepth: 6.5,
      });
    });
    return { nodes, stopAtSec: total };
  },

  wrong_3(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Dramatic minor descending stinger & suspended tension
    const desc = [293.66, 277.18, 261.63, 220.0];
    for (let i = 0; i < desc.length; i += 1) {
      const t = startTime + i * 2.5;
      if (t >= startTime + total - 0.3) break;
      const dur = Math.min(2.3, startTime + total - t - 0.05);
      scheduleChord(ctx, destination, nodes, {
        freqs: [desc[i] * 0.5, desc[i], desc[i] * 1.189, desc[i] * 1.498],
        start: t,
        duration: dur,
        type: "sawtooth",
        filterFreq: 1200,
        peak: 0.2,
        attack: 0.06,
        release: 0.4,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: desc[i] * 0.25,
        start: t,
        duration: 0.7,
        peak: 0.22,
      });
    }
    return { nodes, stopAtSec: total };
  },

  sector_superblitz(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Rising tension arpeggio + sub pulse
    const notes = [220.0, 261.63, 329.63, 440.0, 523.25, 659.25];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.22, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: notes[i % notes.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.18, dur),
        peak: 0.14,
        attack: 0.005,
        filterFreq: 1800 + Math.min(1800, i * 45),
      });
      if (i % 4 === 0) {
        scheduleTone(ctx, destination, nodes, {
          freq: 55.0,
          type: "sine",
          start: t,
          duration: 0.3,
          peak: 0.2,
          attack: 0.005,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },

  tea_pause(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Warm 5/4 jazz chords (Take Five 3+2 feel: Ebm7 -> Bbm7)
    const beat = 0.42;
    const bar = beat * 5;
    const bars = Math.floor((total - 0.1) / bar);
    for (let b = 0; b < bars; b += 1) {
      const t = startTime + b * bar;
      scheduleChord(ctx, destination, nodes, {
        freqs: [155.56, 233.08, 277.18, 369.99],
        start: t,
        duration: beat * 2.8,
        type: "triangle",
        filterFreq: 1300,
        peak: 0.16,
        attack: 0.03,
        release: 0.2,
      });
      scheduleChord(ctx, destination, nodes, {
        freqs: [116.54, 174.61, 207.65, 277.18],
        start: t + beat * 3,
        duration: beat * 1.8,
        type: "triangle",
        filterFreq: 1150,
        peak: 0.14,
        attack: 0.03,
        release: 0.18,
      });
      for (let sub = 0; sub < 5; sub += 1) {
        scheduleNoiseHit(ctx, destination, nodes, {
          start: t + sub * beat,
          duration: 0.04,
          filterType: "highpass",
          freq: 5500,
          peak: sub === 0 || sub === 3 ? 0.06 : 0.03,
        });
      }
    }
    return { nodes, stopAtSec: total };
  },

  music_pause(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Lush lounge maj7 pad progression (Fmaj7 -> Em7 -> Dm7 -> Cmaj7)
    const prog = [
      [174.61, 220.0, 261.63, 329.63],
      [164.81, 196.0, 246.94, 293.66],
      [146.83, 174.61, 220.0, 261.63],
      [130.81, 164.81, 196.0, 246.94],
    ];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 4.0, (i, t, dur) => {
      scheduleChord(ctx, destination, nodes, {
        freqs: prog[i % prog.length],
        start: t,
        duration: dur,
        type: "sine",
        peak: 0.2,
        attack: 0.35,
        release: 0.5,
      });
      scheduleTone(ctx, destination, nodes, {
        freq: prog[i % prog.length][3] * 2,
        type: "triangle",
        start: t + 0.5,
        duration: Math.max(0.4, dur - 0.8),
        peak: 0.08,
        attack: 0.2,
        vibratoRate: 4.5,
        vibratoDepth: 3,
      });
    });
    return { nodes, stopAtSec: total };
  },

  win_znatoki(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Triumphant C-major brass fanfare + timpani
    const fanfare = [
      [261.63, 329.63, 392.0, 523.25],
      [293.66, 369.99, 440.0, 587.33],
      [392.0, 493.88, 587.33, 783.99],
      [261.63, 329.63, 392.0, 523.25],
    ];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 2.5, (i, t, dur) => {
      scheduleChord(ctx, destination, nodes, {
        freqs: fanfare[i % fanfare.length],
        start: t,
        duration: dur,
        type: "sawtooth",
        filterFreq: 2300,
        peak: 0.22,
        attack: 0.03,
        release: 0.35,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: i % 2 === 0 ? 65.41 : 98.0,
        start: t,
        duration: 0.65,
        peak: 0.24,
      });
    });
    return { nodes, stopAtSec: total };
  },

  win_viewers(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Majestic dramatic A-minor / E-major finale
    const prog = [
      [110.0, 164.81, 220.0, 261.63],
      [146.83, 220.0, 261.63, 349.23],
      [164.81, 207.65, 246.94, 329.63],
      [110.0, 164.81, 220.0, 329.63],
    ];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 3.0, (i, t, dur) => {
      scheduleChord(ctx, destination, nodes, {
        freqs: prog[i % prog.length],
        start: t,
        duration: dur,
        type: "sawtooth",
        filterFreq: 1650,
        peak: 0.2,
        attack: 0.12,
        release: 0.4,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: prog[i % prog.length][0] * 0.5,
        start: t,
        duration: 0.8,
        peak: 0.22,
      });
    });
    return { nodes, stopAtSec: total };
  },

  crystal_owl(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Crystalline FM celesta bells + shimmering octave strings
    scheduleChord(ctx, destination, nodes, {
      freqs: [261.63, 392.0, 523.25, 659.25],
      start: startTime,
      duration: total - 0.1,
      type: "sine",
      peak: 0.14,
      attack: 0.6,
      release: 0.9,
    });
    const bells = [1046.5, 1318.51, 1567.98, 2093.0, 1567.98, 1318.51];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.9, (i, t, dur) => {
      scheduleFmTone(ctx, destination, nodes, {
        carrierFreq: bells[i % bells.length],
        modFreq: bells[i % bells.length] * 2.0,
        modIndex: 90,
        start: t,
        duration: Math.min(1.4, dur + 0.4, startTime + total - t - 0.05),
        peak: 0.15,
        attack: 0.004,
      });
    });
    return { nodes, stopAtSec: total };
  },

  award_fanfare(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Ceremonial brass fanfare: Bb -> F -> Gm -> C -> F/Bb resolution
    const progression = [
      [233.08, 293.66, 349.23, 466.16],
      [174.61, 220.0, 261.63, 349.23],
      [196.0, 233.08, 293.66, 392.0],
      [261.63, 329.63, 392.0, 523.25],
      [233.08, 349.23, 466.16, 587.33],
    ];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 2.5, (i, t, dur) => {
      scheduleChord(ctx, destination, nodes, {
        freqs: progression[i % progression.length],
        start: t,
        duration: dur,
        type: "sawtooth",
        filterFreq: 2400,
        peak: 0.22,
        attack: 0.03,
        release: 0.3,
      });
      scheduleTimpani(ctx, destination, nodes, {
        freq: i % 2 === 0 ? 58.27 : 87.31,
        start: t,
        duration: 0.65,
        peak: 0.24,
      });
    });
    const trumpetArp = [466.16, 587.33, 698.46, 932.33];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.65, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: trumpetArp[i % trumpetArp.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.42, dur),
        peak: 0.14,
        attack: 0.015,
        release: 0.12,
        filterFreq: 2800,
      });
    });
    return { nodes, stopAtSec: total };
  },

  credits_macabre(ctx, destination, cue, startTime) {
    const nodes = [];
    const total = cue.durationSec;
    // Baroque-rock minor riff (Danse Macabre / Ekseption feel in G minor)
    const riff = [392.0, 554.37, 587.33, 523.25, 466.16, 440.0, 392.0, 369.99];
    buildPatternLoop(ctx, destination, nodes, startTime, total, 0.3, (i, t, dur) => {
      scheduleTone(ctx, destination, nodes, {
        freq: riff[i % riff.length],
        type: "sawtooth",
        start: t,
        duration: Math.min(0.24, dur),
        peak: 0.14,
        attack: 0.008,
        filterFreq: 2100,
      });
      if (i % 2 === 0) {
        scheduleTone(ctx, destination, nodes, {
          freq: 98.0,
          type: "triangle",
          start: t,
          duration: Math.min(0.25, dur),
          peak: 0.16,
          attack: 0.006,
        });
      }
      if (i % 8 === 0) {
        scheduleTimpani(ctx, destination, nodes, {
          freq: 98.0,
          start: t,
          duration: 0.45,
          peak: 0.2,
        });
      }
    });
    return { nodes, stopAtSec: total };
  },
});

const PRIORITY_PRELOAD_ORDER = [
  "gong",
  "volchok",
  "minute_60",
  "blitz_20",
  "black_box",
  "correct_1",
  "correct_2",
  "correct_3",
  "correct_4",
  "wrong_1",
  "wrong_2",
  "wrong_3",
];
const PRIORITY_RANK = new Map(PRIORITY_PRELOAD_ORDER.map((id, idx) => [id, idx]));

export class ChgkAudioEngine {
  #onNaturalEnd;
  #onFadeComplete;
  #onPreloadProgress;
  #masterVolume;
  #echoCutMs;
  #ctx = null;
  #masterGain = null;
  #keepAliveOsc = null;
  #keepAliveGain = null;
  #stateChangeHandler = null;
  #mediaMap = { cues: {}, idleVideoUrl: null, counts: null };
  #decodedBuffers = new Map();
  #preloadStats = { preloadedCount: 0, totalAudioFiles: 0, loading: false };
  #activeVoices = new Map();
  #fadingVoices = new Set();
  #activeEchoTails = new Set();
  #nextVoiceId = 0;
  #disposed = false;

  constructor({
    onNaturalEnd = null,
    onFadeComplete = null,
    onPreloadProgress = null,
    initialVolume = 0.9,
    initialEchoCutMs = 1200,
  } = {}) {
    this.#onNaturalEnd = typeof onNaturalEnd === "function" ? onNaturalEnd : null;
    this.#onFadeComplete = typeof onFadeComplete === "function" ? onFadeComplete : null;
    this.#onPreloadProgress = typeof onPreloadProgress === "function" ? onPreloadProgress : null;
    const vol = Number(initialVolume);
    this.#masterVolume = Number.isFinite(vol) ? clamp(vol, 0, 1) : 0.9;
    const rawCut =
      initialEchoCutMs !== null &&
      initialEchoCutMs !== undefined &&
      initialEchoCutMs !== "" &&
      typeof initialEchoCutMs !== "boolean"
        ? Number(initialEchoCutMs)
        : Number.NaN;
    this.#echoCutMs = Number.isFinite(rawCut) ? clamp(Math.round(rawCut), 0, 6000) : 1200;
  }

  getEchoCutMs() {
    return this.#echoCutMs;
  }

  setEchoCutMs(ms) {
    if (
      ms !== null &&
      ms !== undefined &&
      ms !== "" &&
      typeof ms !== "boolean" &&
      Number.isFinite(Number(ms))
    ) {
      this.#echoCutMs = clamp(Math.round(Number(ms)), 0, 6000);
    }
    return this.#echoCutMs;
  }

  getActiveEchoTailCount() {
    return this.#activeEchoTails.size;
  }

  getAudioContext() {
    return this.#ctx;
  }

  getMasterGain() {
    return this.#masterGain;
  }

  isUnlocked() {
    return this.#ctx?.state === "running";
  }

  isKeepAliveActive() {
    return Boolean(this.#keepAliveOsc && !this.#disposed && this.#ctx?.state === "running");
  }

  getPreloadStats() {
    return { ...this.#preloadStats };
  }

  #countTotalAudioFiles() {
    let total = 0;
    for (const entry of Object.values(this.#mediaMap.cues || {})) {
      if (entry?.audioUrl) {
        total += 1;
      }
    }
    return total;
  }

  #evictStaleDecodedBuffers() {
    for (const [cueId, cached] of [...this.#decodedBuffers.entries()]) {
      const currentUrl = this.#mediaMap.cues?.[cueId]?.audioUrl ?? null;
      if (!currentUrl || currentUrl !== cached.url) {
        this.#decodedBuffers.delete(cueId);
      }
    }
  }

  #ensureKeepAlivePilot() {
    if (this.#disposed || !this.#ctx || this.#ctx.state !== "running" || this.#keepAliveOsc) {
      return;
    }
    if (typeof this.#ctx.createOscillator !== "function" || typeof this.#ctx.createGain !== "function") {
      return;
    }
    const osc = this.#ctx.createOscillator();
    const gain = this.#ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(20, this.#ctx.currentTime);
    gain.gain.setValueAtTime(0.000015, this.#ctx.currentTime);
    osc.connect(gain);
    gain.connect(this.#ctx.destination);
    osc.start(this.#ctx.currentTime);
    this.#keepAliveOsc = osc;
    this.#keepAliveGain = gain;
  }

  #ensureContext() {
    if (this.#disposed) {
      return null;
    }
    if (!this.#ctx) {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (typeof AudioCtx !== "function") {
        return null;
      }
      try {
        this.#ctx = new AudioCtx({ latencyHint: "interactive" });
      } catch {
        this.#ctx = new AudioCtx();
      }
      this.#masterGain = this.#ctx.createGain();
      this.#masterGain.gain.setValueAtTime(this.#masterVolume, this.#ctx.currentTime);
      this.#masterGain.connect(this.#ctx.destination);
      if (typeof this.#ctx.addEventListener === "function") {
        this.#stateChangeHandler = () => {
          if (this.#ctx?.state === "running") {
            this.#ensureKeepAlivePilot();
          }
        };
        this.#ctx.addEventListener("statechange", this.#stateChangeHandler);
      }
      if (this.#ctx.state === "running") {
        this.#ensureKeepAlivePilot();
      }
    }
    return this.#ctx;
  }

  async unlock() {
    const ctx = this.#ensureContext();
    if (!ctx) {
      return false;
    }
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // Browsers reject resume outside user gesture; keep waiting for next click
      }
    }
    if (ctx.state === "running") {
      this.#ensureKeepAlivePilot();
    }
    return this.isUnlocked();
  }

  setMasterVolume(level) {
    const parsed = Number(level);
    const clamped = Number.isFinite(parsed) ? clamp(parsed, 0, 1) : this.#masterVolume;
    this.#masterVolume = clamped;
    if (this.#masterGain && this.#ctx) {
      const now = this.#ctx.currentTime;
      const g = this.#masterGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(clamped, now + 0.02);
    }
    return this.#masterVolume;
  }

  async setOutputSinkId(deviceId) {
    const ctx = this.#ensureContext();
    if (!ctx) {
      return { ok: false, reason: "AudioContext is unavailable" };
    }
    if (typeof ctx.setSinkId !== "function") {
      return { ok: false, reason: "AudioContext.setSinkId is not supported" };
    }
    try {
      await ctx.setSinkId(deviceId);
      return { ok: true, sinkId: deviceId };
    } catch (err) {
      return { ok: false, reason: err?.message || String(err) };
    }
  }

  updateMediaMap(mediaData) {
    if (!mediaData || typeof mediaData !== "object") {
      return;
    }
    this.#mediaMap = {
      cues: mediaData.cues && typeof mediaData.cues === "object" ? { ...mediaData.cues } : {},
      idleVideoUrl: mediaData.idleVideoUrl ?? null,
      counts: mediaData.counts ?? null,
    };
    this.#evictStaleDecodedBuffers();
    this.#preloadStats = {
      ...this.#preloadStats,
      preloadedCount: this.#decodedBuffers.size,
      totalAudioFiles: this.#countTotalAudioFiles(),
    };
  }

  async preloadAllAudio({ fetchFn = globalThis.fetch, concurrency = 4 } = {}) {
    if (this.#disposed) {
      return this.getPreloadStats();
    }

    this.#evictStaleDecodedBuffers();
    const entries = [];
    for (const [cueId, entry] of Object.entries(this.#mediaMap.cues || {})) {
      if (entry?.audioUrl) {
        entries.push([cueId, entry.audioUrl]);
      }
    }
    entries.sort(
      (a, b) => (PRIORITY_RANK.get(a[0]) ?? Infinity) - (PRIORITY_RANK.get(b[0]) ?? Infinity),
    );

    this.#preloadStats = {
      preloadedCount: this.#decodedBuffers.size,
      totalAudioFiles: entries.length,
      loading: true,
    };
    this.#onPreloadProgress?.(this.getPreloadStats());

    try {
      const ctx = this.#ensureContext();
      if (!ctx || typeof fetchFn !== "function" || typeof ctx.decodeAudioData !== "function") {
        return this.getPreloadStats();
      }

      if (entries.length > 0) {
        const workerCount = Math.max(1, Math.min(Math.floor(Number(concurrency) || 4), entries.length));
        let nextIdx = 0;

        const runWorker = async () => {
          while (!this.#disposed) {
            const idx = nextIdx;
            nextIdx += 1;
            if (idx >= entries.length) {
              break;
            }
            const [cueId, audioUrl] = entries[idx];
            const existing = this.#decodedBuffers.get(cueId);
            if (existing && existing.url === audioUrl) {
              continue;
            }
            try {
              const res = await fetchFn(audioUrl);
              if (!res || !res.ok) {
                continue;
              }
              const rawBuf = await res.arrayBuffer();
              const decodeInput = typeof rawBuf?.slice === "function" ? rawBuf.slice(0) : rawBuf;
              const decodedBuffer = await ctx.decodeAudioData(decodeInput);
              if (this.#disposed) {
                break;
              }
              const latestUrl = this.#mediaMap.cues?.[cueId]?.audioUrl ?? null;
              if (!decodedBuffer || latestUrl !== audioUrl) {
                continue;
              }
              this.#decodedBuffers.set(cueId, { url: audioUrl, buffer: decodedBuffer });
              this.#preloadStats = {
                preloadedCount: this.#decodedBuffers.size,
                totalAudioFiles: this.#countTotalAudioFiles(),
                loading: true,
              };
              this.#onPreloadProgress?.(this.getPreloadStats());
            } catch {
              // Single-file fetch/decode failures must not abort remaining cues
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      }
    } finally {
      if (!this.#disposed) {
        this.#preloadStats = {
          preloadedCount: this.#decodedBuffers.size,
          totalAudioFiles: this.#countTotalAudioFiles(),
          loading: false,
        };
        this.#onPreloadProgress?.(this.getPreloadStats());
      }
    }

    return this.getPreloadStats();
  }

  executeCommand(command) {
    if (!command || typeof command !== "object") {
      return;
    }
    const offsetSec = Math.max(0, Number(command.offsetSec) || 0);
    switch (command.type) {
      case "START":
        void this.startCue(command.cueId, {
          isCrossfade: false,
          fadeDurationMs: command.fadeDurationMs,
          offsetSec,
        });
        break;
      case "FADE_OUT_TO_IDLE":
        this.fadeOutVoice(command.fadeOutCueId, command.fadeDurationMs, {
          withEchoCut: true,
          echoCutMs: command.echoCutMs ?? this.#echoCutMs,
        });
        break;
      case "CROSSFADE": {
        const hasOutgoingAudio = Boolean(
          command.fadeOutCueId && this.#activeVoices.has(command.fadeOutCueId),
        );
        this.fadeOutVoice(command.fadeOutCueId, command.fadeDurationMs, { withEchoCut: false });
        void this.startCue(command.cueId, {
          isCrossfade: hasOutgoingAudio,
          fadeDurationMs: command.fadeDurationMs,
          offsetSec,
        });
        break;
      }
      case "ECHO_CUT_CHANGED":
        this.setEchoCutMs(command.echoCutMs);
        break;
      case "PANIC_FADE_ALL":
        this.#duckActiveEchoTails(0.2);
        this.fadeOutAll(command.fadeDurationMs);
        break;
      default:
        break;
    }
  }

  async startCue(cueId, { isCrossfade = false, fadeDurationMs = 700, offsetSec = 0 } = {}) {
    if (this.#disposed) {
      return;
    }
    const cue = getCueById(cueId);
    if (!cue) {
      throw new Error(`Unknown cueId: ${String(cueId)}`);
    }

    if (cue.visualOnly === true) {
      if (this.#ctx && this.#ctx.state === "running") {
        this.#ensureKeepAlivePilot();
      }
      return;
    }

    const ctx = this.#ensureContext();
    if (!ctx || !this.#masterGain) {
      return;
    }

    this.#duckActiveEchoTails(0.22);

    if (this.#activeVoices.has(cueId)) {
      this.fadeOutVoice(cueId, Math.min(200, fadeDurationMs), { withEchoCut: false });
    }

    const safeOffsetSec = Math.max(0, Number(offsetSec) || 0);
    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(1.0, ctx.currentTime);
    voiceGain.connect(this.#masterGain);

    const sourceBus = ctx.createGain();
    sourceBus.gain.setValueAtTime(1.0, ctx.currentTime);
    sourceBus.connect(voiceGain);

    const voice = {
      voiceId: ++this.#nextVoiceId,
      cueId,
      cue,
      gainNode: voiceGain,
      sourceBus,
      nodes: [],
      audioEl: null,
      bufferSource: null,
      bufferOffsetSec: 0,
      bufferDurationSec: cue.durationSec,
      synthOffsetSec: 0,
      source: "pending",
      startTime: ctx.currentTime,
      stopAtSec: cue.durationSec,
      isFading: false,
      disposed: false,
      endTimer: null,
      fadeTimer: null,
    };

    this.#activeVoices.set(cueId, voice);

    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // Continue; if still suspended, browser requires user click
      }
    }

    if (voice.isFading || voice.disposed || this.#disposed || this.#activeVoices.get(cueId) !== voice) {
      return;
    }

    if (ctx.state === "running") {
      this.#ensureKeepAlivePilot();
    }

    const audioUrl = this.#mediaMap.cues?.[cueId]?.audioUrl ?? null;
    const cached = audioUrl ? this.#decodedBuffers.get(cueId) : null;

    if (cached && cached.url === audioUrl && cached.buffer) {
      this.#startBufferVoice(voice, cue, cached.buffer, isCrossfade, fadeDurationMs, safeOffsetSec);
    } else if (audioUrl && typeof globalThis.Audio === "function") {
      await this.#startRealAudioVoice(voice, cue, audioUrl, isCrossfade, fadeDurationMs, safeOffsetSec);
    } else {
      this.#startSynthVoice(voice, cue, isCrossfade, fadeDurationMs, safeOffsetSec);
    }
  }

  #applyFadeInEnvelope(gainParam, now, isCrossfade, fadeDurationMs) {
    gainParam.cancelScheduledValues(now);
    if (!isCrossfade) {
      gainParam.setValueAtTime(1.0, now);
      return;
    }
    const fadeInSec = clamp((Number(fadeDurationMs) || 700) * 0.30, 120, 550) / 1000;
    gainParam.setValueAtTime(0.08, now);
    for (let k = 1; k <= 8; k += 1) {
      const u = k / 8;
      const val = 0.08 + 0.92 * Math.sin(0.5 * Math.PI * u);
      gainParam.linearRampToValueAtTime(val, now + fadeInSec * u);
    }
  }

  #startBufferVoice(voice, cue, buffer, isCrossfade, fadeDurationMs, offsetSec = 0) {
    const ctx = this.#ctx;
    if (!ctx || voice.isFading || voice.disposed || this.#disposed) {
      return;
    }

    const bufSource = ctx.createBufferSource();
    bufSource.buffer = buffer;
    bufSource.connect(voice.sourceBus);

    const bufDuration = Math.max(0.05, Number(buffer.duration) || cue.durationSec);
    const safeOffset = clamp(offsetSec, 0, Math.max(0, bufDuration - 0.02));
    const now = ctx.currentTime;

    this.#applyFadeInEnvelope(voice.gainNode.gain, now, isCrossfade, fadeDurationMs);

    voice.source = "buffer";
    voice.bufferSource = bufSource;
    voice.bufferOffsetSec = safeOffset;
    voice.bufferDurationSec = bufDuration;
    voice.startTime = now;
    voice.stopAtSec = Math.max(0.02, bufDuration - safeOffset);
    voice.nodes.push(bufSource);

    bufSource.onended = () => {
      if (!voice.isFading && !voice.disposed && this.#activeVoices.get(voice.cueId) === voice) {
        this.#activeVoices.delete(voice.cueId);
        this.#disposeVoice(voice);
        this.#onNaturalEnd?.(voice.cueId);
      }
    };

    bufSource.start(now, safeOffset);
  }

  async #startRealAudioVoice(voice, cue, audioUrl, isCrossfade, fadeDurationMs, offsetSec = 0) {
    const ctx = this.#ctx;
    if (!ctx || voice.isFading || voice.disposed || this.#disposed) {
      return;
    }

    const AudioCtor = globalThis.Audio;
    const audioEl = new AudioCtor(audioUrl);
    audioEl.preload = "auto";

    let sourceNode;
    try {
      sourceNode = ctx.createMediaElementSource(audioEl);
      sourceNode.connect(voice.sourceBus);
    } catch {
      this.#startSynthVoice(voice, cue, isCrossfade, fadeDurationMs, offsetSec);
      return;
    }

    voice.audioEl = audioEl;
    voice.nodes.push(sourceNode);
    voice.source = "audio";
    voice.startTime = ctx.currentTime;

    if (offsetSec > 0) {
      const applyOffset = () => {
        try {
          const dur = Number(audioEl.duration);
          const clamped =
            Number.isFinite(dur) && dur > 0
              ? clamp(offsetSec, 0, Math.max(0, dur - 0.05))
              : offsetSec;
          audioEl.currentTime = clamped;
        } catch {
          // Ignore seek errors before metadata is loaded
        }
      };
      applyOffset();
      audioEl.addEventListener?.("loadedmetadata", applyOffset, { once: true });
    }

    const now = ctx.currentTime;
    this.#applyFadeInEnvelope(voice.gainNode.gain, now, isCrossfade, fadeDurationMs);

    let started = false;
    let fellBack = false;

    const fallbackToSynth = () => {
      if (fellBack || started || voice.isFading || voice.disposed || this.#disposed) {
        return;
      }
      fellBack = true;
      audioEl.onended = null;
      audioEl.onerror = null;
      audioEl.onplaying = null;
      try {
        audioEl.pause();
        audioEl.removeAttribute("src");
        audioEl.load();
      } catch {
        // Ignore cleanup errors
      }
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      voice.audioEl = null;
      voice.nodes = [];
      if (this.#activeVoices.get(voice.cueId) === voice) {
        this.#startSynthVoice(voice, cue, isCrossfade, fadeDurationMs, offsetSec);
      }
    };

    audioEl.onplaying = () => {
      started = true;
    };

    audioEl.onerror = () => {
      fallbackToSynth();
    };

    audioEl.onended = () => {
      if (!voice.isFading && !voice.disposed && this.#activeVoices.get(voice.cueId) === voice) {
        this.#activeVoices.delete(voice.cueId);
        this.#disposeVoice(voice);
        this.#onNaturalEnd?.(voice.cueId);
      }
    };

    try {
      await audioEl.play();
      started = true;
    } catch (err) {
      if (err?.name !== "AbortError") {
        fallbackToSynth();
      }
    }
  }

  #startSynthVoice(voice, cue, isCrossfade, fadeDurationMs, offsetSec = 0) {
    const ctx = this.#ctx;
    if (!ctx || voice.isFading || voice.disposed || this.#disposed) {
      return;
    }

    const presetFn = SYNTH_PRESETS[cue.synthPreset] ?? SYNTH_PRESETS.gong;
    const startTime = ctx.currentTime;
    const isTimerPreset = cue.synthPreset === "minute_60" || cue.synthPreset === "blitz_20";
    const clampedOffset = clamp(
      Number(offsetSec) || 0,
      0,
      isTimerPreset ? cue.durationSec : Math.max(0, cue.durationSec - 0.05),
    );

    this.#applyFadeInEnvelope(voice.gainNode.gain, startTime, isCrossfade, fadeDurationMs);

    let built;
    if (isTimerPreset) {
      built = presetFn(ctx, voice.sourceBus, cue, startTime, clampedOffset);
    } else if (clampedOffset > 0) {
      const remainingCue = {
        ...cue,
        durationSec: Math.max(0.05, cue.durationSec - clampedOffset),
      };
      built = presetFn(ctx, voice.sourceBus, remainingCue, startTime);
    } else {
      built = presetFn(ctx, voice.sourceBus, cue, startTime);
    }

    voice.nodes.push(...(built?.nodes ?? []));
    voice.source = "synth";
    voice.synthOffsetSec = clampedOffset;
    voice.startTime = startTime;
    voice.stopAtSec = Math.max(0.05, Number(built?.stopAtSec) || Math.max(0.05, cue.durationSec - clampedOffset));

    voice.endTimer = setTimeout(() => {
      if (!voice.isFading && !voice.disposed && this.#activeVoices.get(voice.cueId) === voice) {
        this.#activeVoices.delete(voice.cueId);
        this.#disposeVoice(voice);
        this.#onNaturalEnd?.(voice.cueId);
      }
    }, Math.round(voice.stopAtSec * 1000));
  }

  #disposeEchoTail(tail) {
    if (!tail) {
      return;
    }
    if (tail.timer !== null) {
      clearTimeout(tail.timer);
      tail.timer = null;
    }
    this.#activeEchoTails.delete(tail);
    for (const node of tail.nodes) {
      try {
        node?.disconnect?.();
      } catch {
        // Ignore disconnect errors
      }
    }
    tail.nodes.length = 0;
  }

  #duckActiveEchoTails(duckSec = 0.22) {
    if (this.#activeEchoTails.size === 0) {
      return;
    }
    const safeDuckSec = Math.max(0.02, Number(duckSec) || 0.22);
    const now = this.#ctx?.currentTime ?? 0;
    for (const tail of [...this.#activeEchoTails]) {
      if (tail.ducked) {
        continue;
      }
      tail.ducked = true;
      if (tail.timer !== null) {
        clearTimeout(tail.timer);
        tail.timer = null;
      }
      if (this.#ctx && tail.wetOutGain?.gain) {
        const g = tail.wetOutGain.gain;
        const curVal = Number.isFinite(g.value) ? clamp(g.value, 0, 1.5) : 0.95;
        g.cancelScheduledValues(now);
        g.setValueAtTime(curVal, now);
        g.linearRampToValueAtTime(0, now + safeDuckSec);
      }
      tail.timer = setTimeout(
        () => this.#disposeEchoTail(tail),
        Math.round(safeDuckSec * 1000) + 40,
      );
    }
  }

  #spawnEchoDustTail(ctx, voice, now, effectiveCutSec, antiPopSec, dryValAtCut) {
    if (
      !voice.sourceBus ||
      !this.#masterGain ||
      typeof ctx.createConvolver !== "function" ||
      typeof ctx.createBiquadFilter !== "function" ||
      typeof ctx.createBuffer !== "function"
    ) {
      return;
    }

    const sendGain = ctx.createGain();
    voice.sourceBus.connect(sendGain);

    const sendOpenAt = Math.max(now, now + effectiveCutSec - 0.22);
    const sendPeak = clamp(Math.max(0.34, dryValAtCut * 0.88), 0.30, 0.90);
    if (sendOpenAt > now + 0.002) {
      sendGain.gain.setValueAtTime(0, now);
      sendGain.gain.setValueAtTime(0, sendOpenAt);
    } else {
      sendGain.gain.setValueAtTime(sendPeak * 0.45, now);
    }
    sendGain.gain.linearRampToValueAtTime(sendPeak, now + effectiveCutSec);
    sendGain.gain.linearRampToValueAtTime(0, now + effectiveCutSec + antiPopSec);

    const hpFilter = ctx.createBiquadFilter();
    hpFilter.type = "highpass";
    hpFilter.frequency.setValueAtTime(260, now);
    hpFilter.Q.setValueAtTime(0.7, now);

    const convolver = ctx.createConvolver();
    convolver.buffer = getEchoDustImpulseBuffer(ctx);

    const lpSweep = ctx.createBiquadFilter();
    lpSweep.type = "lowpass";
    lpSweep.frequency.setValueAtTime(3000, now);
    lpSweep.frequency.setValueAtTime(3000, now + effectiveCutSec);
    lpSweep.frequency.linearRampToValueAtTime(520, now + effectiveCutSec + 3.2);

    const wetOutGain = ctx.createGain();
    wetOutGain.gain.setValueAtTime(0.95, now);
    wetOutGain.gain.setValueAtTime(0.95, now + effectiveCutSec + 0.2);
    for (let k = 1; k <= 8; k += 1) {
      const u = k / 8;
      const val = k === 8 ? 0 : 0.95 * Math.pow(Math.cos(0.5 * Math.PI * u), 2);
      wetOutGain.gain.linearRampToValueAtTime(val, now + effectiveCutSec + 0.2 + 3.25 * u);
    }

    sendGain.connect(hpFilter);
    hpFilter.connect(convolver);
    convolver.connect(lpSweep);
    lpSweep.connect(wetOutGain);
    wetOutGain.connect(this.#masterGain);

    const nodes = [sendGain, hpFilter, convolver, lpSweep, wetOutGain];

    if (typeof ctx.createDelay === "function") {
      const delayNode = ctx.createDelay(0.5);
      delayNode.delayTime.setValueAtTime(0.185, now);
      const delayTapGain = ctx.createGain();
      delayTapGain.gain.setValueAtTime(0.30, now);
      const delayDirectGain = ctx.createGain();
      delayDirectGain.gain.setValueAtTime(0.16, now);

      hpFilter.connect(delayNode);
      delayNode.connect(delayTapGain);
      delayTapGain.connect(convolver);
      delayTapGain.connect(delayDirectGain);
      delayDirectGain.connect(lpSweep);

      nodes.push(delayNode, delayTapGain, delayDirectGain);
    }

    const tail = { wetOutGain, nodes, timer: null, ducked: false };
    this.#activeEchoTails.add(tail);
    tail.timer = setTimeout(
      () => this.#disposeEchoTail(tail),
      Math.round((effectiveCutSec + 3.6) * 1000),
    );
  }

  fadeOutVoice(cueId, fadeDurationMs = 700, { withEchoCut = false, echoCutMs = undefined } = {}) {
    const voice = this.#activeVoices.get(cueId);
    if (!voice || voice.isFading || voice.disposed) {
      return;
    }

    this.#activeVoices.delete(cueId);
    this.#fadingVoices.add(voice);
    voice.isFading = true;

    if (voice.endTimer !== null) {
      clearTimeout(voice.endTimer);
      voice.endTimer = null;
    }
    if (voice.audioEl) {
      voice.audioEl.onended = null;
      voice.audioEl.onerror = null;
      voice.audioEl.onplaying = null;
    }
    if (voice.bufferSource) {
      voice.bufferSource.onended = null;
    }

    const fadeMs = Math.max(20, Number.isFinite(Number(fadeDurationMs)) ? Number(fadeDurationMs) : 700);
    const cos2 = (startVal, t, fadeSec) =>
      startVal * Math.pow(Math.cos(0.5 * Math.PI * clamp(t / fadeSec, 0, 1)), 2);

    let timerDelayMs = fadeMs + 60;

    if (this.#ctx) {
      const now = this.#ctx.currentTime;
      const gainParam = voice.gainNode.gain;
      const startVal = clamp(
        Number.isFinite(gainParam.value) && gainParam.value > 0 ? gainParam.value : 1.0,
        0.0001,
        1.5,
      );

      if (!withEchoCut) {
        const fadeSec = Math.max(0.02, fadeMs / 1000);
        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(startVal, now);
        for (let k = 1; k <= 16; k += 1) {
          const tK = fadeSec * (k / 16);
          const val = k === 16 ? 0 : cos2(startVal, tK, fadeSec);
          gainParam.linearRampToValueAtTime(val, now + tK);
        }
        timerDelayMs = fadeMs + 60;
      } else {
        const fadeSec = Math.max(0.05, fadeMs / 1000);
        const hasValidCut =
          echoCutMs !== null &&
          echoCutMs !== undefined &&
          echoCutMs !== "" &&
          typeof echoCutMs !== "boolean" &&
          Number.isFinite(Number(echoCutMs));
        const rawCutMs = hasValidCut ? clamp(Number(echoCutMs), 0, 6000) : this.#echoCutMs;
        const rawCutSec = rawCutMs / 1000;
        const effectiveCutSec =
          rawCutSec >= fadeSec ? Math.max(0.045, fadeSec * 0.88) : Math.max(0.045, rawCutSec);
        const antiPopSec = Math.min(0.045, Math.max(0.015, fadeSec * 0.25));

        gainParam.cancelScheduledValues(now);
        gainParam.setValueAtTime(startVal, now);
        const nSteps = Math.max(2, Math.min(16, Math.ceil((effectiveCutSec / fadeSec) * 16)));
        for (let k = 1; k <= nSteps; k += 1) {
          const tK = effectiveCutSec * (k / nSteps);
          const val = cos2(startVal, tK, fadeSec);
          gainParam.linearRampToValueAtTime(val, now + tK);
        }
        const dryValAtCut = cos2(startVal, effectiveCutSec, fadeSec);
        gainParam.linearRampToValueAtTime(0, now + effectiveCutSec + antiPopSec);

        this.#spawnEchoDustTail(this.#ctx, voice, now, effectiveCutSec, antiPopSec, dryValAtCut);
        timerDelayMs = Math.min(fadeMs, Math.round((effectiveCutSec + antiPopSec) * 1000)) + 50;
      }
    }

    voice.fadeTimer = setTimeout(() => {
      this.#disposeVoice(voice);
      this.#fadingVoices.delete(voice);
      const hasMoreFades = [...this.#fadingVoices].some((v) => v.cueId === cueId);
      if (!hasMoreFades && !this.#disposed) {
        this.#onFadeComplete?.(cueId);
      }
    }, timerDelayMs);
  }

  fadeOutAll(fadeDurationMs = 700) {
    for (const cueId of [...this.#activeVoices.keys()]) {
      this.fadeOutVoice(cueId, fadeDurationMs, { withEchoCut: false });
    }
  }

  getPlaybackProgress(cueId) {
    const voice = this.#activeVoices.get(cueId);
    if (!voice || voice.disposed) {
      return null;
    }

    if (voice.source === "buffer") {
      const durationSec = Math.max(0.001, voice.bufferDurationSec || voice.cue.durationSec);
      const offset = voice.bufferOffsetSec || 0;
      const rawElapsed = this.#ctx
        ? offset + Math.max(0, this.#ctx.currentTime - voice.startTime)
        : offset;
      const elapsedSec = clamp(rawElapsed, 0, durationSec);
      const remainingSec = Math.max(0, durationSec - elapsedSec);
      return {
        elapsedSec,
        durationSec,
        remainingSec,
        progress: clamp(elapsedSec / durationSec, 0, 1),
        source: "buffer",
      };
    }

    if (voice.source === "audio" && voice.audioEl) {
      const rawDuration = Number(voice.audioEl.duration);
      const durationSec = Math.max(
        0.001,
        Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : voice.cue.durationSec,
      );
      const elapsedSec = clamp(Number(voice.audioEl.currentTime) || 0, 0, durationSec);
      const remainingSec = Math.max(0, durationSec - elapsedSec);
      return {
        elapsedSec,
        durationSec,
        remainingSec,
        progress: clamp(elapsedSec / durationSec, 0, 1),
        source: "audio",
      };
    }

    const durationSec = Math.max(0.001, voice.cue.durationSec);
    const synthOffset = voice.synthOffsetSec || 0;
    const rawElapsed =
      voice.source === "synth" && this.#ctx
        ? synthOffset + Math.max(0, this.#ctx.currentTime - voice.startTime)
        : synthOffset;
    const elapsedSec = clamp(rawElapsed, 0, durationSec);
    const remainingSec = Math.max(0, durationSec - elapsedSec);
    return {
      elapsedSec,
      durationSec,
      remainingSec,
      progress: clamp(elapsedSec / durationSec, 0, 1),
      source: "synth",
    };
  }

  #disposeVoice(voice) {
    if (voice.disposed) {
      return;
    }
    voice.disposed = true;
    if (voice.endTimer !== null) {
      clearTimeout(voice.endTimer);
      voice.endTimer = null;
    }
    if (voice.fadeTimer !== null) {
      clearTimeout(voice.fadeTimer);
      voice.fadeTimer = null;
    }
    if (voice.bufferSource) {
      voice.bufferSource.onended = null;
      voice.bufferSource = null;
    }
    if (voice.audioEl) {
      voice.audioEl.onended = null;
      voice.audioEl.onerror = null;
      voice.audioEl.onplaying = null;
      try {
        voice.audioEl.pause();
        voice.audioEl.removeAttribute("src");
        voice.audioEl.load();
      } catch {
        // Ignore media cleanup errors
      }
      voice.audioEl = null;
    }
    for (const node of voice.nodes) {
      if (typeof node?.stop === "function") {
        try {
          node.stop();
        } catch {
          // Node may already have stopped
        }
      }
      try {
        node?.disconnect?.();
      } catch {
        // Ignore disconnect errors
      }
    }
    voice.nodes.length = 0;
    try {
      voice.sourceBus?.disconnect?.();
    } catch {
      // Ignore disconnect errors
    }
    try {
      voice.gainNode.disconnect();
    } catch {
      // Ignore disconnect errors
    }
  }

  dispose() {
    this.#disposed = true;
    this.#decodedBuffers.clear();
    this.#preloadStats = { preloadedCount: 0, totalAudioFiles: 0, loading: false };
    for (const tail of [...this.#activeEchoTails]) {
      this.#disposeEchoTail(tail);
    }
    for (const voice of this.#activeVoices.values()) {
      this.#disposeVoice(voice);
    }
    this.#activeVoices.clear();
    for (const voice of this.#fadingVoices) {
      this.#disposeVoice(voice);
    }
    this.#fadingVoices.clear();
    if (this.#keepAliveOsc) {
      try {
        this.#keepAliveOsc.stop?.();
      } catch {
        // Ignore
      }
      try {
        this.#keepAliveOsc.disconnect?.();
      } catch {
        // Ignore
      }
      this.#keepAliveOsc = null;
    }
    if (this.#keepAliveGain) {
      try {
        this.#keepAliveGain.disconnect?.();
      } catch {
        // Ignore
      }
      this.#keepAliveGain = null;
    }
    if (this.#masterGain) {
      try {
        this.#masterGain.disconnect();
      } catch {
        // Ignore
      }
      this.#masterGain = null;
    }
    if (this.#ctx) {
      const ctx = this.#ctx;
      if (this.#stateChangeHandler && typeof ctx.removeEventListener === "function") {
        ctx.removeEventListener("statechange", this.#stateChangeHandler);
      }
      this.#stateChangeHandler = null;
      this.#ctx = null;
      if (typeof ctx.close === "function") {
        Promise.resolve(ctx.close()).catch(() => {});
      }
    }
  }
}
