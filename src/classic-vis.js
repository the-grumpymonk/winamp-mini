// Faithful Winamp 2.x classic Spectrum Analyzer and Oscilloscope.
//
// Behavior (FFT, falloff, peaks, styles) comes from Webamp's VisPainter, a
// port of Nullsoft vis_classic and the WACUP FFTNullsoft FFT. By default we
// draw that state at full window resolution: smooth bars with a vertical
// viscolor.txt gradient, thin peak caps, and a smooth oscilloscope — the look
// of the classic vis in a larger window, not a blown-up 76×16.
// A "Pixel (original size)" option switches back to 76×16 nearest-neighbor.
//
// Defaults match Winamp / Webamp:
//   analyzer style Normal, bars Thick, peaks on,
//   analyzer falloff Normal (moderate), peak falloff Slow,
//   oscilloscope style Lines, pixel mode off.
import { BarPaintHandler, WavePaintHandler } from './vendor/VisPainter.ts';

export const CLASSIC_DEFAULTS = {
  coloring: 'normal',       // normal | fire | line
  bandwidth: 'wide',        // wide (thick) | thin
  peaks: true,
  saFalloff: 1.6,           // seconds for a full bar to drift to zero (visual)
  saPeakFalloff: 1.6,
  oscStyle: 'lines',        // dots | lines | solid
  pixel: false,             // true = 76×16 nearest-neighbor
  oscSmooth: 7,             // 0 (raw) … 10 (very calm); default noticeably calm
  sensitivity: 1.8,         // visual bar gain, 0.5–4
  autoGain: false,          // normalize to recent loudness
};

// Falloff is stored as seconds for a full-height bar (or peak, after a short hold)
// to drift to zero. Time-based, so a 165 Hz display is not several times faster
// than Winamp. The slider goes slower than Winamp's Slowest (~1.33 s) down to 2 s.
export const FALLOFF_SEC_MIN = 0.125; // Winamp Fastest
export const FALLOFF_SEC_MAX = 2.0;   // new slowest (gentler than Winamp Slowest)
export const FALLOFF_SEC_DEFAULT = 1.6; // between Winamp Slowest and the new floor
export const FALLOFF_WINAMP = {
  slower: 15 / (3 / 16 * 60),    // ~1.333 s
  slow: 15 / (6 / 16 * 60),      // ~0.667 s
  moderate: 15 / (12 / 16 * 60), // ~0.333 s
  fast: 15 / (16 / 16 * 60),     // 0.25 s
  faster: 15 / (32 / 16 * 60),   // 0.125 s
};
export const FALLOFF_TICKS = [
  { sec: FALLOFF_SEC_MAX, label: '' },
  { sec: FALLOFF_WINAMP.slower, label: 'Slowest' },
  { sec: FALLOFF_WINAMP.slow, label: 'Slow' },
  { sec: FALLOFF_WINAMP.moderate, label: 'Normal' },
  { sec: FALLOFF_WINAMP.fast, label: 'Fast' },
  { sec: FALLOFF_WINAMP.faster, label: 'Fastest' },
];

export function clampFalloffSec(n, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback != null ? fallback : FALLOFF_SEC_DEFAULT;
  return Math.min(FALLOFF_SEC_MAX, Math.max(FALLOFF_SEC_MIN, v));
}

// Named Winamp values keep their original times. The old 'Slowest' is migrated
// to the new slower default so existing Slowest users get the gentler drop.
export function migrateFalloff(value, { slowerMeansDefault = false } = {}) {
  if (value === 'slower') return slowerMeansDefault ? FALLOFF_SEC_DEFAULT : FALLOFF_WINAMP.slower;
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(FALLOFF_WINAMP, value)) {
    return FALLOFF_WINAMP[value];
  }
  return clampFalloffSec(value, FALLOFF_SEC_DEFAULT);
}

export function falloffSecToSlider(sec) {
  const s = clampFalloffSec(sec, FALLOFF_SEC_DEFAULT);
  const a = Math.log(FALLOFF_SEC_MAX);
  const b = Math.log(FALLOFF_SEC_MIN);
  return (Math.log(s) - a) / (b - a) * 100;
}

export function falloffSliderToSec(pos) {
  const a = Math.log(FALLOFF_SEC_MAX);
  const b = Math.log(FALLOFF_SEC_MIN);
  const p = Math.min(100, Math.max(0, Number(pos) || 0));
  return Math.exp(a + (p / 100) * (b - a));
}

export function falloffLabel(sec) {
  const s = clampFalloffSec(sec, FALLOFF_SEC_DEFAULT);
  for (const tick of FALLOFF_TICKS) {
    if (!tick.label) continue;
    if (Math.abs(s - tick.sec) / tick.sec < 0.08) return tick.label;
  }
  return s.toFixed(1) + 's';
}

const VIS_W = 76;
const VIS_H = 16;
const MAX_LEVEL = 15; // VisPainter maxHeight

// Official Winamp 2.91 viscolor.txt, used only until the active skin's palette is ready.
const BASE_291_COLORS = [
  'rgb(0,0,0)',
  'rgb(24,33,41)',
  'rgb(239,49,16)',
  'rgb(206,41,16)',
  'rgb(214,90,0)',
  'rgb(214,102,0)',
  'rgb(214,115,0)',
  'rgb(198,123,8)',
  'rgb(222,165,24)',
  'rgb(214,181,33)',
  'rgb(189,222,41)',
  'rgb(148,222,33)',
  'rgb(41,206,16)',
  'rgb(50,190,16)',
  'rgb(57,181,16)',
  'rgb(49,156,8)',
  'rgb(41,148,0)',
  'rgb(24,132,8)',
  'rgb(255,255,255)',
  'rgb(214,214,222)',
  'rgb(181,189,189)',
  'rgb(160,170,175)',
  'rgb(148,156,165)',
  'rgb(150,150,150)',
];

function padColors(list) {
  const out = Array.isArray(list) ? list.slice() : [];
  for (let i = 0; i < 24; i++) {
    if (!out[i]) out[i] = BASE_291_COLORS[i];
  }
  return out;
}

function preRenderBg(colors) {
  const bg = document.createElement('canvas');
  bg.width = VIS_W;
  bg.height = VIS_H;
  const ctx = bg.getContext('2d');
  ctx.fillStyle = colors[0];
  ctx.fillRect(0, 0, VIS_W, VIS_H);
  ctx.fillStyle = colors[1];
  for (let x = 0; x < VIS_W; x += 2) {
    for (let y = 1; y < VIS_H; y += 2) {
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return bg;
}

function addSpectrumStops(g, colors) {
  for (let i = 0; i < 16; i++) {
    g.addColorStop(i / 15, colors[2 + i]);
  }
}

function fillBar(ctx, x, y, bw, bh, h, style, colors) {
  let g;
  if (style === 'fire') {
    // Hottest color at this bar's tip, cooling toward the base.
    g = ctx.createLinearGradient(0, y, 0, y + bh);
    addSpectrumStops(g, colors);
  } else {
    // Normal: palette is fixed to the full window height (green at the
    // bottom, yellow/red toward the top). A short bar only shows the lower colors.
    g = ctx.createLinearGradient(0, 0, 0, h);
    addSpectrumStops(g, colors);
  }
  ctx.fillStyle = g;
  ctx.fillRect(x, y, bw, bh);
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function numOr(v, d, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return clamp(n, lo, hi);
}

// Visual-only gain with a soft knee so boosted bars ease into the top instead of pinning.
function softGain(level, gain, max) {
  const v = Math.max(0, level * gain);
  const knee = max * 0.82;
  if (v <= knee) return v;
  const over = v - knee;
  const head = max - knee;
  return knee + head * (over / (over + head));
}

function effectiveSensitivityFromMax(opt, rawMax, gainState) {
  const user = numOr(opt.sensitivity, CLASSIC_DEFAULTS.sensitivity, 0.5, 4);
  if (!opt.autoGain) return user;
  // Time-based recent-loudness so 165 Hz doesn't empty the window in a flash.
  const now = performance.now();
  if (!gainState.lastT) gainState.lastT = now;
  const dt = Math.min(0.08, (now - gainState.lastT) / 1000);
  gainState.lastT = now;
  const decay = Math.pow(0.5, dt / 1.0);
  gainState.recentMax = Math.max(rawMax, (gainState.recentMax || 0) * decay);
  const recent = gainState.recentMax;
  if (recent < 0.8) return user;
  const auto = clamp((MAX_LEVEL * 0.82) / recent, 0.4, 3.5);
  return clamp(user * auto, 0.5, 4);
}

// Decay bars and peaks in *display* space (after sensitivity / soft-clip) so
// visual gain does not make them dump faster. Rates are seconds-based.
function tickDisplayFalloff(fallState, raw, n, thick, gain, opt, playing) {
  const now = performance.now();
  if (!fallState.lastT) fallState.lastT = now;
  const dt = Math.min(0.08, (now - fallState.lastT) / 1000);
  fallState.lastT = now;
  if (!playing) return; // freeze while paused, like classic Winamp
  const barT = clampFalloffSec(opt.saFalloff, FALLOFF_SEC_DEFAULT);
  const peakT = clampFalloffSec(opt.saPeakFalloff, FALLOFF_SEC_DEFAULT);
  const dropPerSec = MAX_LEVEL / barT;
  const peakDropPerSec = MAX_LEVEL / peakT;
  const slowness = (peakT - FALLOFF_SEC_MIN) / (FALLOFF_SEC_MAX - FALLOFF_SEC_MIN);
  const holdSec = 0.08 + slowness * 0.32; // ~0.08 s at Fastest, ~0.40 s at new slowest
  for (let i = 0; i < n; i++) {
    const x = thick ? i * 4 : i;
    const boosted = softGain(Math.max(0, raw[x] || 0), gain, MAX_LEVEL);
    const prev = fallState.level[x] || 0;
    const level = boosted >= prev ? boosted : Math.max(boosted, prev - dropPerSec * dt);
    fallState.level[x] = level;
    if (thick) {
      fallState.level[x + 1] = level;
      fallState.level[x + 2] = level;
    }
    if (level >= (fallState.peak[x] || 0) - 0.02) {
      fallState.peak[x] = Math.max(fallState.peak[x] || 0, level);
      fallState.holdUntil[x] = now + holdSec * 1000;
    } else if (now >= (fallState.holdUntil[x] || 0)) {
      fallState.peak[x] = Math.max(level, (fallState.peak[x] || 0) - peakDropPerSec * dt);
    }
    if ((fallState.peak[x] || 0) < level) fallState.peak[x] = level;
    if (thick) {
      fallState.peak[x + 1] = fallState.peak[x];
      fallState.peak[x + 2] = fallState.peak[x];
      fallState.holdUntil[x + 1] = fallState.holdUntil[x];
      fallState.holdUntil[x + 2] = fallState.holdUntil[x];
    }
  }
}

function paintSpectrumHd(ctx, w, h, painter, opt, colors, gainState, fallState) {
  const raw = painter && painter.saData;
  if (!raw) return false;
  const thick = opt.bandwidth !== 'thin';
  const n = thick ? 19 : 75;
  let rawMax = 0;
  for (let i = 0; i < n; i++) {
    const v = raw[thick ? i * 4 : i] || 0;
    if (v > rawMax) rawMax = v;
  }
  const gain = effectiveSensitivityFromMax(opt, rawMax, gainState || { recentMax: 0 });
  tickDisplayFalloff(fallState, raw, n, thick, gain, opt, !!opt._playing);
  const levels = fallState.level;
  const peakArr = fallState.peak;
  const slot = w / n;
  const gap = thick ? Math.max(2, slot * 0.14) : Math.max(1, slot * 0.22);
  const barW = Math.max(1, slot - gap);

  for (let i = 0; i < n; i++) {
    const xIdx = thick ? i * 4 : i;
    const level = Math.max(0, levels[xIdx] || 0);
    const bx = Math.round(i * slot + (slot - barW) / 2);
    const bw = Math.max(1, Math.round(barW));
    const bh = (level / MAX_LEVEL) * h;
    const lineW = Math.max(2, Math.round(bw * 0.22));
    const lineX = bx + Math.floor((bw - lineW) / 2);
    if (bh >= 0.5) {
      const by = h - bh;
      if (opt.coloring === 'line') {
        fillBar(ctx, lineX, by, lineW, bh, h, 'normal', colors);
      } else {
        fillBar(ctx, bx, by, bw, bh, h, opt.coloring === 'fire' ? 'fire' : 'normal', colors);
      }
    }
    if (opt.peaks && peakArr) {
      const pk = Math.max(0, peakArr[xIdx] || 0);
      if (pk > 0) {
        const py = Math.round(h - (pk / MAX_LEVEL) * h);
        const ph = Math.max(1, Math.round(h / 140));
        const capW = opt.coloring === 'line' ? lineW : bw;
        const capX = opt.coloring === 'line' ? lineX : bx;
        ctx.fillStyle = colors[23] || '#fff';
        ctx.fillRect(capX, Math.max(0, py), capW, ph);
      }
    }
  }
  return true;
}

// Same mapping WavePaintHandler uses, but not snapped to 16 rows.
function ampToY(amp, h) {
  const y16 = (amp / 16) * 2 - 9;
  const t = Math.max(0, Math.min(MAX_LEVEL, y16)) / MAX_LEVEL;
  return t * (h - 1);
}

function oscColorIndex(y16) {
  if (y16 >= 14) return 4;
  if (y16 >= 12) return 3;
  if (y16 >= 10) return 2;
  if (y16 >= 8) return 1;
  if (y16 >= 6) return 0;
  if (y16 >= 4) return 1;
  if (y16 >= 2) return 2;
  return 3;
}

function boxLowpass(src, taps) {
  const n = src.length;
  if (taps <= 1 || n < 3) {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = src[i];
    return out;
  }
  const r = Math.max(1, Math.floor(taps / 2));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    const a = Math.max(0, i - r);
    const b = Math.min(n - 1, i + r);
    for (let j = a; j <= b; j++) { sum += src[j]; count++; }
    out[i] = sum / count;
  }
  return out;
}

function downsampleAvg(src, points) {
  const n = src.length;
  const pts = Math.max(8, Math.min(n, points));
  const out = new Float32Array(pts);
  for (let i = 0; i < pts; i++) {
    const a = Math.floor(i * n / pts);
    const b = Math.max(a + 1, Math.floor((i + 1) * n / pts));
    let sum = 0;
    for (let j = a; j < b; j++) sum += src[j];
    out[i] = sum / (b - a);
  }
  return out;
}

function paintOscHd(ctx, w, h, analyser, colors, opt, playing, waveCache) {
  const smooth = numOr(opt.oscSmooth, CLASSIC_DEFAULTS.oscSmooth, 0, 10);
  const t = smooth / 10;
  // Higher smoothing → slower lerp, fewer points, wider low-pass, slightly lower amplitude.
  const alpha = 1 / (1 + t * 8);          // 1 at 0, ~0.15 at 7, ~0.11 at 10
  const points = Math.round(160 - t * 90); // 160 → 97 → 70
  const taps = 1 + Math.round(t * 8);      // 1 → 7 → 9
  const ampScale = 1 - t * 0.25;           // 1 → 0.825 → 0.75

  if (playing && analyser) {
    const data = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(data);
    const rawLen = Math.min(576, data.length);
    const filtered = boxLowpass(data.subarray(0, rawLen), taps);
    const down = downsampleAvg(filtered, points);
    if (!waveCache.smooth || waveCache.smooth.length !== down.length) {
      waveCache.smooth = down;
    } else {
      const s = waveCache.smooth;
      for (let i = 0; i < down.length; i++) {
        s[i] += (down[i] - s[i]) * alpha;
      }
    }
    waveCache.samples = waveCache.smooth;
  }

  const src = waveCache.samples;
  const midY = ampToY(128, h);
  const lw = Math.max(1.75, h / 90);

  function yOf(amp) {
    const centered = 128 + (amp - 128) * ampScale;
    return ampToY(centered, h);
  }

  if (!src || !src.length) {
    ctx.strokeStyle = colors[18];
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();
    return;
  }

  const pts = src.length;
  const ys = new Array(pts);
  for (let i = 0; i < pts; i++) ys[i] = yOf(src[i]);
  const xAt = (i) => (i / Math.max(1, pts - 1)) * (w - 1);
  const style = opt.oscStyle || 'lines';

  if (style === 'dots') {
    const step = Math.max(1, Math.round(pts / Math.min(160, Math.max(32, w / 4))));
    const r = Math.max(1.25, lw * 0.7);
    for (let i = 0; i < pts; i += step) {
      const y16 = (ys[i] / Math.max(1, h - 1)) * MAX_LEVEL;
      ctx.fillStyle = colors[18 + oscColorIndex(y16)];
      ctx.beginPath();
      ctx.arc(xAt(i), ys[i], r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (style === 'solid') {
    ctx.beginPath();
    ctx.moveTo(0, midY);
    for (let i = 0; i < pts; i++) ctx.lineTo(xAt(i), ys[i]);
    ctx.lineTo(w - 1, midY);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, 0, 0, h);
    const stops = [
      [0, 3], [2 / 15, 3], [2 / 15, 2], [4 / 15, 2], [4 / 15, 1],
      [6 / 15, 1], [6 / 15, 0], [8 / 15, 0], [8 / 15, 1], [10 / 15, 1],
      [10 / 15, 2], [12 / 15, 2], [12 / 15, 3], [14 / 15, 3], [14 / 15, 4], [1, 4],
    ];
    for (const [st, i] of stops) g.addColorStop(st, colors[18 + i]);
    ctx.fillStyle = g;
    ctx.globalAlpha = 0.88;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = colors[18];
  ctx.beginPath();
  for (let i = 0; i < pts; i++) {
    const x = xAt(i);
    const y = ys[i];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/**
 * Overlay the classic vis onto `canvas` (the Milkdrop-window overlay).
 * Call start() when the classic type is selected, stop() when leaving it.
 */
export function attachClassicVis({ canvas, getAnalyser, getColors, getOptions, getPlaying }) {
  const off = document.createElement('canvas');
  off.width = VIS_W;
  off.height = VIS_H;
  const offCtx = off.getContext('2d');
  offCtx.imageSmoothingEnabled = false;

  let painter = null;
  let bg = null;
  let painterKey = '';
  let raf = 0;
  let running = false;
  let savedFft = null;
  const waveCache = { samples: null, smooth: null };
  const gainState = { recentMax: 0, lastT: 0 };
  const fallState = {
    lastT: 0,
    level: new Float32Array(76),
    peak: new Float32Array(76),
    holdUntil: new Float32Array(76),
  };
  let lastOscDraw = 0;
  let lastSpecT = 0;

  function options() {
    const o = getOptions() || {};
    return {
      type: o.type === 'oscilloscope' ? 'oscilloscope' : 'spectrum',
      coloring: o.coloring || CLASSIC_DEFAULTS.coloring,
      bandwidth: o.bandwidth || CLASSIC_DEFAULTS.bandwidth,
      peaks: o.peaks !== false,
      saFalloff: migrateFalloff(o.saFalloff, { slowerMeansDefault: true }),
      saPeakFalloff: migrateFalloff(o.saPeakFalloff, { slowerMeansDefault: true }),
      oscStyle: o.oscStyle || CLASSIC_DEFAULTS.oscStyle,
      pixel: !!o.pixel,
      oscSmooth: numOr(o.oscSmooth, CLASSIC_DEFAULTS.oscSmooth, 0, 10),
      sensitivity: numOr(o.sensitivity, CLASSIC_DEFAULTS.sensitivity, 0.5, 4),
      autoGain: !!o.autoGain,
    };
  }

  function ensurePainter() {
    const an = getAnalyser();
    if (!an) return false;
    // VisPainter's Nullsoft FFT reads 1024 time-domain samples.
    if (an.fftSize !== 1024) {
      if (savedFft == null) savedFft = an.fftSize;
      an.fftSize = 1024;
    }
    const opt = options();
    const colors = padColors(getColors());
    const key = JSON.stringify({
      type: opt.type, coloring: opt.coloring, bandwidth: opt.bandwidth,
      peaks: opt.peaks, oscStyle: opt.oscStyle, colors,
    });
    if (key === painterKey && painter) return true;
    painterKey = key;
    bg = preRenderBg(colors);
    const vis = {
      canvas: off,
      colors,
      analyser: an,
      oscStyle: opt.oscStyle,
      bandwidth: opt.bandwidth,
      coloring: opt.coloring,
      peaks: opt.peaks,
      saFalloff: opt.saFalloff,
      saPeakFalloff: opt.saPeakFalloff,
      renderHeight: VIS_H,
      smallVis: false,
      pixelDensity: 1,
      // doubled+isMWOpen makes VisPainter use pushDown=0 and viscolor 2–17 for
      // the full 16-row spectrum. The non-doubled main-window path shifts by 2
      // pixels (a tiny-slot quirk); we are scaling a clean 76x16 buffer up.
      doubled: true,
      isMWOpen: true,
    };
    painter = opt.type === 'oscilloscope' ? new WavePaintHandler(vis) : new BarPaintHandler(vis);
    painter.prepare();
    // We apply time-based, display-space falloff ourselves. Disable VisPainter's
    // per-frame decay so 165 Hz does not empty the bars in a blink.
    if (painter && opt.type !== 'oscilloscope') {
      painter.falloff = 0;
      painter.peakFalloff = 1;
    }
    return true;
  }

  function measureHost() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    return { w, h, resized: canvas.width !== w || canvas.height !== h };
  }

  function resizeHost() {
    const { w, h, resized } = measureHost();
    if (resized) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h, resized };
  }

  function paintPixel(ctx, w, h, colors) {
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = colors[0];
    ctx.fillRect(0, 0, w, h);
    const scale = Math.min(w / VIS_W, h / VIS_H);
    const dw = Math.max(1, Math.round(VIS_W * scale));
    const dh = Math.max(1, Math.round(VIS_H * scale));
    const dx = Math.floor((w - dw) / 2);
    const dy = Math.floor((h - dh) / 2);
    ctx.drawImage(off, 0, 0, VIS_W, VIS_H, dx, dy, dw, dh);
  }

  function paint() {
    if (!ensurePainter()) return;
    const opt = options();
    const colors = padColors(getColors());
    const playing = !!getPlaying();
    try {
      const size = measureHost();
      // Cap the HD oscilloscope at ~30 fps so the line isn't a 60 Hz scribble.
      // Skip only when the bitmap size is unchanged, so a resize still redraws.
      if (opt.type === 'oscilloscope' && !opt.pixel && !size.resized) {
        const now = performance.now();
        if (now - lastOscDraw < 1000 / 30) return;
        lastOscDraw = now;
      }
      if (playing) {
        if (opt.type === 'spectrum' || opt.pixel) {
          offCtx.drawImage(bg, 0, 0);
          if (opt.pixel && painter && painter.falloff !== undefined) {
            const now = performance.now();
            const dt = lastSpecT ? Math.min(0.08, (now - lastSpecT) / 1000) : 1 / 60;
            lastSpecT = now;
            const barT = clampFalloffSec(opt.saFalloff, FALLOFF_SEC_DEFAULT);
            painter.falloff = 16 * (MAX_LEVEL / barT) * dt;
            painter.peakFalloff = 1; // HD path owns peak hold; pixel mode is best-effort
          } else if (painter) {
            painter.falloff = 0;
            painter.peakFalloff = 1;
          }
          painter.paintFrame();
        }
      }
      const { w, h } = resizeHost();
      const ctx = canvas.getContext('2d');
      if (opt.pixel) {
        paintPixel(ctx, w, h, colors);
        return;
      }
      ctx.imageSmoothingEnabled = true;
      ctx.fillStyle = colors[0];
      ctx.fillRect(0, 0, w, h);
      if (opt.type === 'oscilloscope') {
        paintOscHd(ctx, w, h, getAnalyser(), colors, opt, playing, waveCache);
      } else {
        opt._playing = playing;
        if (!paintSpectrumHd(ctx, w, h, painter, opt, colors, gainState, fallState)) {
          paintPixel(ctx, w, h, colors);
        }
      }
    } catch (err) {
      console.error('classic-vis paint failed', err);
    }
  }

  function loop() {
    if (!running) return;
    paint();
    raf = requestAnimationFrame(loop);
  }

  function start(resetPainter) {
    if (running) {
      if (resetPainter !== false) painterKey = ''; // painter options may have changed
      return;
    }
    running = true;
    loop();
  }

  function stop() {
    running = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    const an = getAnalyser && getAnalyser();
    if (an && savedFft != null && an.fftSize !== savedFft) {
      an.fftSize = savedFft;
    }
    savedFft = null;
    painter = null;
    painterKey = '';
    waveCache.samples = null;
    waveCache.smooth = null;
    gainState.recentMax = 0;
    gainState.lastT = 0;
    fallState.lastT = 0;
    fallState.level.fill(0);
    fallState.peak.fill(0);
    fallState.holdUntil.fill(0);
    lastOscDraw = 0;
    lastSpecT = 0;
  }

  return { start, stop, paint };
}
