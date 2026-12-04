/**
 * Touch & pointer gestures for the full-screen player:
 * - Cover art horizontal swipe -> Previous / Next track
 * - Cover art vertical swipe -> Volume control with live HUD
 * - Header pull down -> Collapse player (without blocking header button clicks!)
 */

export function bindPlayerGestures({
  playerEl,
  headerEl,
  artBtn,
  hintEl,
  hintIconEl,
  hintTextEl,
  getVolume,
  onVolumeChange,
  onVolumeCommit,
  onSkipNext,
  onSkipPrev,
  onClosePlayer,
}) {
  let hintTimer = 0;
  let suppressClickUntil = 0;

  const showHint = (icon, text, hold = false) => {
    hintIconEl.setAttribute('href', icon);
    hintTextEl.textContent = text;
    hintEl.classList.add('is-showing');
    clearTimeout(hintTimer);
    if (!hold) {
      hintTimer = setTimeout(() => hintEl.classList.remove('is-showing'), 750);
    }
  };
  const hideHint = () => {
    clearTimeout(hintTimer);
    hintEl.classList.remove('is-showing');
  };

  // Prevent native image drag hijacking gestures
  artBtn.addEventListener('dragstart', e => e.preventDefault());

  // 1) Cover art swipe (volume + skip)
  let artState = null;
  let lastVolSend = 0;

  artBtn.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    artState = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      axis: null,
      startVol: getVolume(),
      lastVol: getVolume(),
      moved: false,
    };
  });

  artBtn.addEventListener('pointermove', e => {
    if (!artState || artState.id !== e.pointerId) return;
    const dx = e.clientX - artState.x0;
    const dy = e.clientY - artState.y0;
    if (!artState.axis) {
      if (Math.hypot(dx, dy) < 11) return;
      artState.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
      artState.moved = true;
      artBtn.classList.add('is-swiping');
      try { artBtn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }

    if (artState.axis === 'x') {
      const clamped = Math.max(-72, Math.min(72, dx * 0.55));
      artBtn.style.transform = `translateX(${clamped}px) rotate(${clamped * 0.04}deg)`;
      if (dx < -42) showHint('#i-next', '松手下一首', true);
      else if (dx > 42) showHint('#i-prev', '松手上一首', true);
      else hideHint();
    } else if (artState.axis === 'y') {
      const delta = Math.round(-dy / 2.2);
      const nextVol = Math.max(0, Math.min(100, artState.startVol + delta));
      artState.lastVol = nextVol;
      showHint(nextVol === 0 ? '#i-volume-mute' : '#i-volume', `音量 ${nextVol}%`, true);
      onVolumeChange(nextVol);
      const now = Date.now();
      if (now - lastVolSend > 140) {
        lastVolSend = now;
        onVolumeCommit(nextVol);
      }
    }
  });

  const finishArtGesture = e => {
    if (!artState || artState.id !== e.pointerId) return;
    const st = artState;
    artState = null;
    artBtn.classList.remove('is-swiping');
    artBtn.style.transform = '';
    if (!st.moved) return;

    suppressClickUntil = Date.now() + 360;
    const dx = e.clientX - st.x0;
    if (st.axis === 'x') {
      if (dx < -42) {
        showHint('#i-next', '下一首');
        onSkipNext();
      } else if (dx > 42) {
        showHint('#i-prev', '上一首');
        onSkipPrev();
      } else {
        hideHint();
      }
    } else if (st.axis === 'y') {
      onVolumeCommit(st.lastVol);
      showHint(st.lastVol === 0 ? '#i-volume-mute' : '#i-volume', `音量 ${st.lastVol}%`);
    }
  };

  artBtn.addEventListener('pointerup', finishArtGesture);
  artBtn.addEventListener('pointercancel', finishArtGesture);

  // Intercept synthetic click right after a swipe so lyrics don't accidentally toggle
  artBtn.addEventListener('click', e => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);

  // 2) Header pull-down to close player (NEVER captures clicks on buttons)
  let pullState = null;

  headerEl.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    pullState = { id: e.pointerId, y0: e.clientY, active: false, dy: 0 };
  });

  window.addEventListener('pointermove', e => {
    if (!pullState || pullState.id !== e.pointerId) return;
    const dy = e.clientY - pullState.y0;
    if (!pullState.active) {
      if (dy < 14) return;
      pullState.active = true;
      playerEl.classList.add('is-dragging');
    }
    pullState.dy = Math.max(0, dy);
    playerEl.style.transform = `translateY(${pullState.dy}px)`;
  });

  const finishPull = e => {
    if (!pullState || pullState.id !== e.pointerId) return;
    const st = pullState;
    pullState = null;
    playerEl.classList.remove('is-dragging');
    playerEl.style.transform = '';
    if (st.active && st.dy > 96) {
      onClosePlayer();
    }
  };

  window.addEventListener('pointerup', finishPull);
  window.addEventListener('pointercancel', finishPull);
}
