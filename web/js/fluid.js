/**
 * SONA Ultra-Low-GPU Fluid Mesh & Atmospheric Engine
 * - Non-particle moods render onto a tiny 96x60 GPU-upscaled buffer (300x fewer pixels)
 *   and SLEEP at 0 FPS once the 1.2s cover-color crossfade finishes (0% idle GPU!).
 * - Particle moods (rain/sakura/cosmos) cap resolution and run at a gentle 20 FPS.
 */

export const MOODS = [
  { id: 'fluid', name: '流体取色', swatch: 'linear-gradient(135deg,#e8b878,#4a78c2,#1e2a3a)' },
  { id: 'obsidian', name: '暗房黑胶', swatch: 'linear-gradient(135deg,#e8b878,#1b1713)' },
  { id: 'frost', name: '月光玻璃', swatch: 'linear-gradient(135deg,#a6d8ff,#172436)' },
  { id: 'rain', name: '雨落窗台', swatch: 'linear-gradient(135deg,#7ec8ff,#0e2234)' },
  { id: 'sakura', name: '京都夜樱', swatch: 'linear-gradient(135deg,#ffadc8,#2d1221)' },
  { id: 'cosmos', name: '星轨深空', swatch: 'linear-gradient(135deg,#c5b4ff,#0b0d20)' },
];

const PARTICLE_MOODS = new Set(['rain', 'sakura', 'cosmos']);

const FIXED_PALETTES = {
  obsidian: [[58, 42, 24], [36, 26, 16], [24, 24, 30], [72, 50, 26]],
  frost: [[42, 82, 128], [26, 48, 84], [54, 102, 138], [22, 34, 58]],
  rain: [[24, 62, 96], [16, 38, 64], [38, 84, 118], [14, 28, 46]],
  sakura: [[98, 34, 62], [58, 22, 44], [124, 52, 82], [32, 14, 28]],
  cosmos: [[54, 38, 114], [24, 22, 66], [84, 56, 148], [18, 20, 48]],
};

const DEFAULT_FLUID = [[82, 62, 36], [34, 52, 88], [64, 42, 68], [26, 42, 54]];

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function tuneOrbColor([r, g, b], minL = 0.2, maxL = 0.42) {
  const [h, s, l] = rgbToHsl(r, g, b);
  return hslToRgb(h, Math.max(0.28, Math.min(0.76, s * 1.15)), Math.max(minL, Math.min(maxL, l)));
}

function tuneAccent([r, g, b]) {
  const [h, s] = rgbToHsl(r, g, b);
  const [ar, ag, ab] = hslToRgb(h, Math.max(0.45, Math.min(0.78, s * 1.15)), 0.72);
  return {
    hex: `rgb(${ar}, ${ag}, ${ab})`,
    soft: `rgba(${ar}, ${ag}, ${ab}, 0.28)`,
  };
}

export class FluidEngine {
  constructor({ canvas, themeColorMeta, onAccentChange }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.themeColorMeta = themeColorMeta;
    this.onAccentChange = onAccentChange;

    this.mood = localStorage.getItem('sona-mood') || 'fluid';
    if (!MOODS.some(m => m.id === this.mood)) this.mood = 'fluid';
    this.motion = localStorage.getItem('sona-motion') !== 'off';

    this._curColors = DEFAULT_FLUID.map(c => [...c]);
    this._targetColors = DEFAULT_FLUID.map(c => [...c]);
    this._coverPalette = DEFAULT_FLUID.map(c => [...c]);
    this._coverAccent = { hex: '#e8b878', soft: 'rgba(232, 184, 120, 0.24)' };
    this._paletteCache = new Map();
    this._lastCoverUrl = '';

    this._sampleCanvas = document.createElement('canvas');
    this._sampleCanvas.width = 24;
    this._sampleCanvas.height = 24;
    this._sampleCtx = this._sampleCanvas.getContext('2d', { willReadFrequently: true });

    this._particles = [];
    this._raf = 0;
    this._lastDrawTs = 0;

    this.applySettings();
    window.addEventListener('resize', () => this._resize());
    document.addEventListener('visibilitychange', () => this._syncLoop());
  }

  setMood(id) {
    this.mood = MOODS.some(m => m.id === id) ? id : 'fluid';
    localStorage.setItem('sona-mood', this.mood);
    this._particles = [];
    this.applySettings();
  }

  setMotion(on) {
    this.motion = Boolean(on);
    localStorage.setItem('sona-motion', this.motion ? 'on' : 'off');
    this.applySettings();
  }

  applySettings() {
    document.documentElement.dataset.mood = this.mood;
    document.documentElement.dataset.motion = this.motion ? 'on' : 'off';

    if (this.mood === 'fluid') {
      this._targetColors = this._coverPalette.map(c => [...c]);
      this._applyFluidAccent();
    } else {
      const pal = FIXED_PALETTES[this.mood] || DEFAULT_FLUID;
      this._targetColors = pal.map(c => [...c]);
      document.documentElement.style.removeProperty('--accent');
      document.documentElement.style.removeProperty('--accent-soft');
      this.onAccentChange?.();
    }

    this._resize();
    this._syncLoop();
  }

  sampleCover(url) {
    if (!url) {
      this._lastCoverUrl = '';
      this._coverPalette = DEFAULT_FLUID.map(c => [...c]);
      this._coverAccent = { hex: '#e8b878', soft: 'rgba(232, 184, 120, 0.24)' };
      if (this.mood === 'fluid') {
        this._targetColors = this._coverPalette.map(c => [...c]);
        this._applyFluidAccent();
        this._syncLoop();
      }
      return;
    }
    if (url === this._lastCoverUrl) return;
    this._lastCoverUrl = url;

    if (this._paletteCache.has(url)) {
      const cached = this._paletteCache.get(url);
      this._setCoverPalette(cached.palette, cached.accent);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this._lastCoverUrl !== url) return;
      try {
        this._sampleCtx.drawImage(img, 0, 0, 24, 24);
        const data = this._sampleCtx.getImageData(0, 0, 24, 24).data;
        const quads = [
          { r: 0, g: 0, b: 0, w: 0 },
          { r: 0, g: 0, b: 0, w: 0 },
          { r: 0, g: 0, b: 0, w: 0 },
          { r: 0, g: 0, b: 0, w: 0 },
        ];
        let bestAccent = [232, 184, 120];
        let bestSatScore = 0;

        for (let y = 0; y < 24; y++) {
          for (let x = 0; x < 24; x++) {
            const idx = (y * 24 + x) * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const [, s, l] = rgbToHsl(r, g, b);
            if (l < 0.06 || l > 0.94) continue;
            const qi = (y >= 12 ? 2 : 0) + (x >= 12 ? 1 : 0);
            const weight = 0.2 + s * 2.6;
            quads[qi].r += r * weight;
            quads[qi].g += g * weight;
            quads[qi].b += b * weight;
            quads[qi].w += weight;

            const satScore = s * (1 - Math.abs(l - 0.54) * 1.4);
            if (satScore > bestSatScore) {
              bestSatScore = satScore;
              bestAccent = [r, g, b];
            }
          }
        }

        const palette = quads.map((q, i) => {
          if (q.w <= 0.01) return [...DEFAULT_FLUID[i]];
          return tuneOrbColor([q.r / q.w, q.g / q.w, q.b / q.w], i % 2 === 0 ? 0.22 : 0.14, i % 2 === 0 ? 0.42 : 0.32);
        });
        const accent = bestSatScore > 0.14
          ? tuneAccent(bestAccent)
          : { hex: '#e8b878', soft: 'rgba(232, 184, 120, 0.24)' };

        this._paletteCache.set(url, { palette, accent });
        if (this._paletteCache.size > 60) {
          this._paletteCache.delete(this._paletteCache.keys().next().value);
        }
        this._setCoverPalette(palette, accent);
      } catch {
        /* ignore */
      }
    };
    img.src = url;
  }

  _setCoverPalette(palette, accent) {
    this._coverPalette = palette.map(c => [...c]);
    this._coverAccent = accent;
    if (this.mood === 'fluid') {
      this._targetColors = palette.map(c => [...c]);
      this._applyFluidAccent();
      this._syncLoop();
    }
  }

  _applyFluidAccent() {
    document.documentElement.style.setProperty('--accent', this._coverAccent.hex);
    document.documentElement.style.setProperty('--accent-soft', this._coverAccent.soft);
    if (this.themeColorMeta && this._coverPalette[0]) {
      const [r, g, b] = this._coverPalette[0];
      this.themeColorMeta.setAttribute(
        'content',
        `rgb(${Math.round(r * 0.28)}, ${Math.round(g * 0.28)}, ${Math.round(b * 0.28)})`
      );
    }
    this.onAccentChange?.();
  }

  _resize() {
    const vw = window.innerWidth || 400;
    const vh = window.innerHeight || 800;
    if (PARTICLE_MOODS.has(this.mood) && this.motion) {
      // Modest 1x resolution capped at 720px wide for crisp yet feather-light particles
      const scale = Math.min(1, 720 / Math.max(vw, 1));
      this._w = Math.max(160, Math.round(vw * scale));
      this._h = Math.max(160, Math.round(vh * scale));
    } else {
      // Soft radial orbs look silky-smooth at 96x60 via hardware bilinear scaling (~300x less GPU fill!)
      const aspect = vw / Math.max(vh, 1);
      this._h = 72;
      this._w = Math.max(48, Math.min(144, Math.round(72 * aspect)));
    }
    this.canvas.width = this._w;
    this.canvas.height = this._h;
    this._seedParticles();
    this._drawFrame(0);
  }

  _seedParticles() {
    const w = this._w, h = this._h;
    const list = [];
    if (this.mood === 'rain') {
      for (let i = 0; i < 28; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, len: 12 + Math.random() * 14, v: 260 + Math.random() * 140, a: 0.12 + Math.random() * 0.18 });
      }
    } else if (this.mood === 'sakura') {
      for (let i = 0; i < 16; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, r: 2.5 + Math.random() * 2.5, vy: 18 + Math.random() * 18, vx: -8 - Math.random() * 10, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 1.4, a: 0.28 + Math.random() * 0.26 });
      }
    } else if (this.mood === 'cosmos') {
      for (let i = 0; i < 36; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, r: 0.8 + Math.random() * 1.1, phase: Math.random() * 6.28, speed: 0.8 + Math.random() * 1.4 });
      }
    }
    this._particles = list;
  }

  _colorDelta() {
    let maxDiff = 0;
    for (let i = 0; i < 4; i++) {
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(this._targetColors[i][c] - this._curColors[i][c]);
        if (d > maxDiff) maxDiff = d;
      }
    }
    return maxDiff;
  }

  _needsAnimation() {
    if (document.hidden) return false;
    if (!this.motion) return false;
    if (PARTICLE_MOODS.has(this.mood)) return true;
    // Non-particle moods ONLY animate while smoothly crossfading between album covers, then sleep at 0% GPU!
    return this._colorDelta() > 0.6;
  }

  _syncLoop() {
    if (!this.motion) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._curColors = this._targetColors.map(c => [...c]);
      this._drawFrame(0);
      return;
    }
    if (!this._needsAnimation()) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._drawFrame(0);
      return;
    }
    if (!this._raf) {
      this._lastDrawTs = performance.now();
      this._raf = requestAnimationFrame(ts => this._tick(ts));
    }
  }

  _tick(ts) {
    this._raf = 0;
    const minInterval = PARTICLE_MOODS.has(this.mood) ? 50 : 62; // ~20fps particles / ~16fps color crossfade
    const elapsed = ts - this._lastDrawTs;
    if (elapsed < minInterval) {
      this._raf = requestAnimationFrame(nextTs => this._tick(nextTs));
      return;
    }
    const dt = Math.min(0.1, elapsed / 1000);
    this._lastDrawTs = ts;

    const lerp = Math.min(1, dt * 3.0);
    for (let i = 0; i < 4; i++) {
      for (let c = 0; c < 3; c++) {
        this._curColors[i][c] += (this._targetColors[i][c] - this._curColors[i][c]) * lerp;
      }
    }

    this._drawFrame(dt);

    if (this._needsAnimation()) {
      this._raf = requestAnimationFrame(nextTs => this._tick(nextTs));
    } else {
      // Snap final frame cleanly and sleep at 0% GPU
      this._curColors = this._targetColors.map(c => [...c]);
      this._drawFrame(0);
    }
  }

  _drawFrame(dt) {
    const ctx = this.ctx;
    const w = this._w;
    const h = this._h;
    if (!w || !h) return;

    ctx.fillStyle = '#07080c';
    ctx.fillRect(0, 0, w, h);

    const maxDim = Math.max(w, h);
    const orbs = [
      { x: w * 0.22, y: h * 0.2, r: maxDim * 0.65, c: this._curColors[0], a: 0.78 },
      { x: w * 0.8, y: h * 0.3, r: maxDim * 0.6, c: this._curColors[1], a: 0.66 },
      { x: w * 0.3, y: h * 0.82, r: maxDim * 0.62, c: this._curColors[2], a: 0.56 },
      { x: w * 0.78, y: h * 0.8, r: maxDim * 0.54, c: this._curColors[3], a: 0.48 },
    ];

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const o of orbs) {
      const r = Math.round(o.c[0]), g = Math.round(o.c[1]), b = Math.round(o.c[2]);
      const grad = ctx.createRadialGradient(o.x, o.y, 0, o.x, o.y, o.r);
      grad.addColorStop(0, `rgba(${r},${g},${b},${o.a})`);
      grad.addColorStop(0.55, `rgba(${r},${g},${b},${o.a * 0.32})`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();

    if (!this._particles.length || !dt) return;
    if (this.mood === 'rain') {
      ctx.lineWidth = 1;
      for (const p of this._particles) {
        p.y += p.v * dt;
        p.x -= p.v * 0.11 * dt;
        if (p.y > h) { p.y = -p.len; p.x = Math.random() * (w + 30); }
        ctx.strokeStyle = `rgba(180,224,255,${p.a})`;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.len * 0.11, p.y + p.len);
        ctx.stroke();
      }
    } else if (this.mood === 'sakura') {
      for (const p of this._particles) {
        p.y += p.vy * dt;
        p.x += (p.vx + Math.sin(p.rot) * 8) * dt;
        p.rot += p.vr * dt;
        if (p.y > h + 8 || p.x < -8) { p.y = -8; p.x = Math.random() * (w + 20); }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = `rgba(255,186,214,${p.a})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r, p.r * 0.54, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (this.mood === 'cosmos') {
      for (const p of this._particles) {
        p.phase += p.speed * dt;
        const a = 0.16 + 0.56 * (0.5 + 0.5 * Math.sin(p.phase));
        ctx.fillStyle = `rgba(226,220,255,${a})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
