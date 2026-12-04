/**
 * Sculpted 56-Bar Audio Waveform Progress Scrubber
 * Generates a unique organic silhouette per track ID and supports smooth pointer/touch scrubbing.
 */

import { formatTime } from './views.js';

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildPeaks(seedKey, count = 56) {
  let s = hashSeed(seedKey || 'sona-default');
  const nextRand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const peaks = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    // Natural musical dynamics envelope: gentle intro, energetic chorus, smooth outro
    const env = 0.34 + 0.48 * Math.sin(t * Math.PI) + 0.18 * Math.sin(t * Math.PI * 3.2);
    const wave = 0.55 + 0.45 * Math.abs(Math.sin(i * 0.62 + nextRand() * 2.4));
    const jitter = 0.72 + nextRand() * 0.38;
    peaks.push(Math.max(0.16, Math.min(1, env * wave * jitter)));
  }
  return peaks;
}

export class WaveformScrubber {
  constructor({ trackEl, canvasEl, bubbleEl, onScrubPreview, onScrubCommit }) {
    this.trackEl = trackEl;
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.bubbleEl = bubbleEl;
    this.onScrubPreview = onScrubPreview;
    this.onScrubCommit = onScrubCommit;

    this.peaks = buildPeaks('sona-idle');
    this.seedKey = 'sona-idle';
    this.ratio = 0;
    this._lastStep = -1;
    this._accent = '#e8b878';
    this.duration = 0;
    this.enabled = false;
    this.dragging = false;
    this.dragRatio = 0;

    this.refreshAccent();
    this._resize();
    this._bindEvents();
    window.addEventListener('resize', () => this._resize());
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => this._resize()).observe(this.trackEl);
    }
  }

  refreshAccent() {
    this._accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#e8b878';
    this._lastStep = -1;
    this.draw();
  }

  setTrack(seedKey, duration, enabled) {
    let changed = false;
    if (seedKey !== this.seedKey) {
      this.seedKey = seedKey || 'sona-idle';
      this.peaks = buildPeaks(this.seedKey, 56);
      changed = true;
    }
    const nextDur = Number(duration) || 0;
    const nextEnabled = Boolean(enabled && nextDur > 0);
    if (nextDur !== this.duration || nextEnabled !== this.enabled) {
      this.duration = nextDur;
      this.enabled = nextEnabled;
      this.trackEl.style.opacity = this.enabled ? '1' : '0.45';
      changed = true;
    }
    if (changed) {
      this._lastStep = -1;
      this.draw();
    }
  }

  setProgress(ratio) {
    if (this.dragging) return;
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    // Quantize to 168 steps (3 steps per bar) so we redraw ~1-2x/sec instead of 60x/sec!
    const step = Math.round(clamped * 168);
    if (step === this._lastStep) return;
    this._lastStep = step;
    this.ratio = clamped;
    this.trackEl.setAttribute('aria-valuenow', String(Math.round(clamped * 100)));
    this.draw();
  }

  _resize() {
    const rect = this.trackEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * dpr);
    this.canvas.height = Math.round(rect.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._w = rect.width;
    this._h = rect.height;
    this.draw();
  }

  _ratioFromClientX(clientX) {
    const rect = this.trackEl.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  _updateBubble(ratio) {
    if (!this.bubbleEl) return;
    const sec = ratio * this.duration;
    this.bubbleEl.textContent = formatTime(sec);
    this.bubbleEl.style.left = `${Math.max(8, Math.min(92, ratio * 100))}%`;
    this.bubbleEl.hidden = false;
  }

  _bindEvents() {
    this.trackEl.addEventListener('pointerdown', e => {
      if (!this.enabled) return;
      this.dragging = true;
      this.dragRatio = this._ratioFromClientX(e.clientX);
      try { this.trackEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this._updateBubble(this.dragRatio);
      this.onScrubPreview?.(this.dragRatio * this.duration);
      this.draw();
    });

    this.trackEl.addEventListener('pointermove', e => {
      if (!this.dragging) return;
      this.dragRatio = this._ratioFromClientX(e.clientX);
      this._updateBubble(this.dragRatio);
      this.onScrubPreview?.(this.dragRatio * this.duration);
      this.draw();
    });

    const endDrag = () => {
      if (!this.dragging) return;
      this.dragging = false;
      this.ratio = this.dragRatio;
      if (this.bubbleEl) this.bubbleEl.hidden = true;
      this.onScrubCommit?.(this.dragRatio * this.duration);
      this.draw();
    };
    this.trackEl.addEventListener('pointerup', endDrag);
    this.trackEl.addEventListener('pointercancel', endDrag);
  }

  draw() {
    const ctx = this.ctx;
    const w = this._w;
    const h = this._h;
    if (!w || !h) return;

    ctx.clearRect(0, 0, w, h);
    const count = this.peaks.length;
    const step = w / count;
    const barW = Math.max(2, Math.min(3.4, step * 0.56));
    const activeRatio = this.dragging ? this.dragRatio : this.ratio;
    const headIdx = Math.floor(activeRatio * count);
    const accent = this._accent;

    for (let i = 0; i < count; i++) {
      const peak = this.peaks[i];
      const barH = Math.max(4, peak * (h - 6));
      const x = i * step + (step - barW) / 2;
      const y = (h - barH) / 2;
      const isHead = i === headIdx && activeRatio > 0;
      const played = i / count <= activeRatio;

      if (isHead) {
        ctx.fillStyle = '#ffffff';
      } else if (played) {
        ctx.fillStyle = accent;
      } else {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      }

      const r = barW / 2;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, r);
      ctx.fill();
    }
  }
}
