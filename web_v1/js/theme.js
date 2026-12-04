/**
 * Dynamic cover-art color extraction, 9 atmospheric themes, and 60fps Canvas particle engine.
 */

export const THEMES = [
  { id: 'tint', name: '封面取色', swatch: 'linear-gradient(135deg,#1ed760,#184e34)' },
  { id: 'night', name: '纯黑', swatch: '#08080a' },
  { id: 'aurora', name: '极光', swatch: 'linear-gradient(135deg,#2ce6b2,#7c4dff)' },
  { id: 'rain', name: '雨夜', swatch: 'linear-gradient(135deg,#6ec4ff,#102438)' },
  { id: 'snow', name: '下雪', swatch: 'linear-gradient(135deg,#dceeff,#1b2d45)' },
  { id: 'sakura', name: '樱花', swatch: 'linear-gradient(135deg,#ff9ec2,#3c192b)' },
  { id: 'starry', name: '星空', swatch: 'linear-gradient(135deg,#b8a4ff,#0b0d21)' },
  { id: 'sunset', name: '黄昏', swatch: 'linear-gradient(135deg,#ff9966,#3d1816)' },
  { id: 'ocean', name: '深海', swatch: 'linear-gradient(135deg,#45e2e6,#072c38)' },
];

const PARTICLE_THEMES = new Set(['rain', 'snow', 'sakura', 'starry', 'ocean']);

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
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

export class ThemeEngine {
  constructor({ washA, washB, canvas, themeColorMeta }) {
    this.washA = washA;
    this.washB = washB;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.themeColorMeta = themeColorMeta;

    this.style = localStorage.getItem('pr-style') || 'tint';
    this.globalBg = localStorage.getItem('pr-global') === 'on';
    this.motion = localStorage.getItem('pr-motion') !== 'off';
    this.playerOpen = false;

    this._sampleCanvas = document.createElement('canvas');
    this._sampleCanvas.width = 28;
    this._sampleCanvas.height = 28;
    this._sampleCtx = this._sampleCanvas.getContext('2d', { willReadFrequently: true });
    this._tintCache = new Map();
    this._lastUrl = '';
    this._washIdx = 0;

    this._particles = [];
    this._raf = 0;
    this._lastFrame = 0;

    this.applySettings();
    window.addEventListener('resize', () => this._resizeCanvas());
    document.addEventListener('visibilitychange', () => this._syncParticles());
  }

  setStyle(styleId) {
    this.style = THEMES.some(t => t.id === styleId) ? styleId : 'tint';
    localStorage.setItem('pr-style', this.style);
    this.applySettings();
  }

  setGlobalBg(on) {
    this.globalBg = Boolean(on);
    localStorage.setItem('pr-global', this.globalBg ? 'on' : 'off');
    this.applySettings();
  }

  setMotion(on) {
    this.motion = Boolean(on);
    localStorage.setItem('pr-motion', this.motion ? 'on' : 'off');
    this.applySettings();
  }

  setPlayerOpen(open) {
    this.playerOpen = Boolean(open);
    this._syncParticles();
    this._syncMetaColor();
  }

  applySettings() {
    const root = document.documentElement;
    root.dataset.style = this.style;
    root.dataset.global = this.globalBg ? 'on' : 'off';
    root.dataset.motion = this.motion ? 'on' : 'off';
    this._particles = [];
    this._syncParticles();
    this._syncMetaColor();
  }

  sampleCover(url) {
    if (!url) {
      this._lastUrl = '';
      this._applyTint([30, 215, 96]);
      return;
    }
    if (url === this._lastUrl) return;
    this._lastUrl = url;

    if (this._tintCache.has(url)) {
      this._applyTint(this._tintCache.get(url));
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (this._lastUrl !== url) return;
      try {
        this._sampleCtx.drawImage(img, 0, 0, 28, 28);
        const data = this._sampleCtx.getImageData(0, 0, 28, 28).data;
        let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const [, s, l] = rgbToHsl(r, g, b);
          if (l < 0.08 || l > 0.92) continue;
          const weight = 0.25 + s * 2.4;
          rSum += r * weight;
          gSum += g * weight;
          bSum += b * weight;
          wSum += weight;
        }
        const rgb = wSum > 0
          ? [Math.round(rSum / wSum), Math.round(gSum / wSum), Math.round(bSum / wSum)]
          : [30, 215, 96];
        this._tintCache.set(url, rgb);
        if (this._tintCache.size > 60) {
          this._tintCache.delete(this._tintCache.keys().next().value);
        }
        this._applyTint(rgb);
      } catch {
        this._applyTint([30, 215, 96]);
      }
    };
    img.src = url;
  }

  _applyTint([r, g, b]) {
    const [h, s, l] = rgbToHsl(r, g, b);
    const sat = Math.max(0.32, Math.min(0.74, s));
    const lit = Math.max(0.28, Math.min(0.46, l));
    const [ra, ga, ba] = hslToRgb(h, sat, lit);
    const [rb, gb, bb] = hslToRgb((h + 18) % 360, sat * 0.78, Math.max(0.11, lit * 0.36));

    const root = document.documentElement.style;
    root.setProperty('--tint-ring', `rgba(${ra},${ga},${ba},0.22)`);
    root.setProperty('--tint-a', `rgba(${ra},${ga},${ba},0.55)`);
    root.setProperty('--tint-b', `rgba(${rb},${gb},${bb},0.9)`);

    // Crossfade between washA and washB
    const nextWash = this._washIdx === 0 ? this.washB : this.washA;
    const prevWash = this._washIdx === 0 ? this.washA : this.washB;
    this._washIdx = 1 - this._washIdx;
    nextWash.style.background = `radial-gradient(95% 65% at 22% 14%, rgba(${ra},${ga},${ba},0.55), transparent 70%), radial-gradient(85% 65% at 82% 80%, rgba(${rb},${gb},${bb},0.92), transparent 75%), #07080b`;
    nextWash.classList.add('is-visible');
    prevWash.classList.remove('is-visible');

    this._lastRgb = [rb, gb, bb];
    this._syncMetaColor();
  }

  _syncMetaColor() {
    if (!this.themeColorMeta) return;
    if (!this.playerOpen) {
      this.themeColorMeta.setAttribute('content', '#050506');
      return;
    }
    const fixed = {
      night: '#000000',
      aurora: '#0c2b28',
      rain: '#102438',
      snow: '#1b2d45',
      sakura: '#3c192b',
      starry: '#0b0d21',
      sunset: '#3d1816',
      ocean: '#072c38',
    };
    if (fixed[this.style]) {
      this.themeColorMeta.setAttribute('content', fixed[this.style]);
    } else if (this._lastRgb) {
      const [r, g, b] = this._lastRgb;
      this.themeColorMeta.setAttribute('content', `rgb(${r},${g},${b})`);
    }
  }

  /* ---- 60fps Lightweight Canvas Particle Engine ---- */

  _resizeCanvas() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    if (!rect || !rect.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._w = rect.width;
    this._h = rect.height;
  }

  _syncParticles() {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const active = this.playerOpen && this.motion && !reduced && !document.hidden && PARTICLE_THEMES.has(this.style);
    if (!active) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      if (this.ctx && this.canvas.width) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
      return;
    }
    this._resizeCanvas();
    if (!this._particles.length) {
      this._seedParticles();
    }
    if (!this._raf) {
      this._lastFrame = performance.now();
      this._raf = requestAnimationFrame(t => this._tick(t));
    }
  }

  _seedParticles() {
    const w = this._w || 400;
    const h = this._h || 800;
    const list = [];
    if (this.style === 'rain') {
      for (let i = 0; i < 60; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, len: 14 + Math.random() * 18, v: 460 + Math.random() * 240, a: 0.16 + Math.random() * 0.24 });
      }
    } else if (this.style === 'snow') {
      for (let i = 0; i < 48; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, r: 1.5 + Math.random() * 2.8, vy: 28 + Math.random() * 44, phase: Math.random() * 6.28, a: 0.3 + Math.random() * 0.5 });
      }
    } else if (this.style === 'sakura') {
      for (let i = 0; i < 28; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, r: 4 + Math.random() * 4, vy: 32 + Math.random() * 34, vx: -12 - Math.random() * 18, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 2.2, a: 0.4 + Math.random() * 0.35 });
      }
    } else if (this.style === 'starry') {
      for (let i = 0; i < 72; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h * 0.78, r: 0.8 + Math.random() * 1.7, phase: Math.random() * 6.28, speed: 1.2 + Math.random() * 2.2 });
      }
    } else if (this.style === 'ocean') {
      for (let i = 0; i < 28; i++) {
        list.push({ x: Math.random() * w, y: Math.random() * h, r: 2.5 + Math.random() * 6.5, vy: 22 + Math.random() * 36, phase: Math.random() * 6.28, a: 0.14 + Math.random() * 0.22 });
      }
    }
    this._particles = list;
  }

  _tick(now) {
    this._raf = 0;
    const dt = Math.min(0.05, (now - this._lastFrame) / 1000);
    this._lastFrame = now;
    const ctx = this.ctx;
    const w = this._w || 400;
    const h = this._h || 800;
    ctx.clearRect(0, 0, w, h);

    if (this.style === 'rain') {
      ctx.lineWidth = 1.1;
      for (const p of this._particles) {
        p.y += p.v * dt;
        p.x -= p.v * 0.12 * dt;
        if (p.y > h) { p.y = -p.len; p.x = Math.random() * (w + 60); }
        ctx.strokeStyle = `rgba(170,220,255,${p.a})`;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.len * 0.12, p.y + p.len);
        ctx.stroke();
      }
    } else if (this.style === 'snow') {
      for (const p of this._particles) {
        p.phase += dt * 1.4;
        p.y += p.vy * dt;
        p.x += Math.sin(p.phase) * 16 * dt;
        if (p.y > h + 6) { p.y = -6; p.x = Math.random() * w; }
        ctx.fillStyle = `rgba(235,246,255,${p.a})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (this.style === 'sakura') {
      for (const p of this._particles) {
        p.y += p.vy * dt;
        p.x += (p.vx + Math.sin(p.rot) * 14) * dt;
        p.rot += p.vr * dt;
        if (p.y > h + 10 || p.x < -12) { p.y = -10; p.x = Math.random() * (w + 40); }
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = `rgba(255,176,208,${p.a})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.r, p.r * 0.56, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    } else if (this.style === 'starry') {
      for (const p of this._particles) {
        p.phase += p.speed * dt;
        const a = 0.2 + 0.72 * (0.5 + 0.5 * Math.sin(p.phase));
        ctx.fillStyle = `rgba(225,218,255,${a})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (this.style === 'ocean') {
      for (const p of this._particles) {
        p.phase += dt * 1.6;
        p.y -= p.vy * dt;
        p.x += Math.sin(p.phase) * 12 * dt;
        if (p.y < -12) { p.y = h + 12; p.x = Math.random() * w; }
        ctx.strokeStyle = `rgba(120,240,245,${p.a})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    this._raf = requestAnimationFrame(t => this._tick(t));
  }
}
