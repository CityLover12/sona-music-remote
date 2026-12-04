/**
 * Tactile gestures for SONA Stage:
 * - Swipe left/right on Vinyl Turntable or Gallery Cover -> Skip track
 * - Swipe up/down on Vinyl Turntable or Gallery Cover -> Smooth volume adjustment with HUD
 * - Pull down on mobile Stage Header -> Dismiss full-screen stage without blocking header buttons
 */

export function bindStageGestures({
  stageEl,
  headerEl,
  swipeTargets,
  hudEl,
  hudIconEl,
  hudTextEl,
  getVolume,
  onVolumeChange,
  onVolumeCommit,
  onSkipNext,
  onSkipPrev,
  onCloseStage,
}) {
  let hudTimer = 0;
  let suppressClickUntil = 0;

  const showHud = (icon, text, hold = false) => {
    hudIconEl.setAttribute('href', icon);
    hudTextEl.textContent = text;
    hudEl.classList.add('is-showing');
    clearTimeout(hudTimer);
    if (!hold) {
      hudTimer = setTimeout(() => hudEl.classList.remove('is-showing'), 780);
    }
  };
  const hideHud = () => {
    clearTimeout(hudTimer);
    hudEl.classList.remove('is-showing');
  };

  for (const target of swipeTargets) {
    if (!target) continue;
    target.addEventListener('dragstart', e => e.preventDefault());

    let st = null;
    let lastSend = 0;

    target.addEventListener('pointerdown', e => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      st = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        axis: null,
        startVol: getVolume(),
        lastVol: getVolume(),
        moved: false,
      };
    });

    target.addEventListener('pointermove', e => {
      if (!st || st.id !== e.pointerId) return;
      const dx = e.clientX - st.x0;
      const dy = e.clientY - st.y0;
      if (!st.axis) {
        if (Math.hypot(dx, dy) < 11) return;
        st.axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        st.moved = true;
        target.classList.add('is-swiping');
        try { target.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      }

      if (st.axis === 'x') {
        const clamped = Math.max(-72, Math.min(72, dx * 0.55));
        target.style.transform = `translateX(${clamped}px) rotate(${clamped * 0.04}deg)`;
        if (dx < -44) showHud('#i-next', '松手下一首', true);
        else if (dx > 44) showHud('#i-prev', '松手上一首', true);
        else hideHud();
      } else {
        const nextVol = Math.max(0, Math.min(100, st.startVol + Math.round(-dy / 2.2)));
        st.lastVol = nextVol;
        showHud(nextVol === 0 ? '#i-volume-mute' : '#i-volume', `音量 ${nextVol}%`, true);
        onVolumeChange(nextVol);
        const now = Date.now();
        if (now - lastSend > 130) {
          lastSend = now;
          onVolumeCommit(nextVol);
        }
      }
    });

    const endSwipe = e => {
      if (!st || st.id !== e.pointerId) return;
      const cur = st;
      st = null;
      target.classList.remove('is-swiping');
      target.style.transform = '';
      if (!cur.moved) return;

      suppressClickUntil = Date.now() + 360;
      const dx = e.clientX - cur.x0;
      if (cur.axis === 'x') {
        if (dx < -44) {
          showHud('#i-next', '下一首');
          onSkipNext();
        } else if (dx > 44) {
          showHud('#i-prev', '上一首');
          onSkipPrev();
        } else {
          hideHud();
        }
      } else {
        onVolumeCommit(cur.lastVol);
        showHud(cur.lastVol === 0 ? '#i-volume-mute' : '#i-volume', `音量 ${cur.lastVol}%`);
      }
    };

    target.addEventListener('pointerup', endSwipe);
    target.addEventListener('pointercancel', endSwipe);
    target.addEventListener('click', e => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    }, true);
  }

  // Mobile pull-down dismissal on stage header (skipped on desktop >= 900px)
  let pull = null;
  headerEl.addEventListener('pointerdown', e => {
    if (window.innerWidth >= 900) return;
    if (e.target.closest('button')) return;
    pull = { id: e.pointerId, y0: e.clientY, active: false, dy: 0 };
  });
  window.addEventListener('pointermove', e => {
    if (!pull || pull.id !== e.pointerId) return;
    const dy = e.clientY - pull.y0;
    if (!pull.active) {
      if (dy < 14) return;
      pull.active = true;
      stageEl.classList.add('is-dragging');
    }
    pull.dy = Math.max(0, dy);
    stageEl.style.transform = `translateY(${pull.dy}px)`;
  });
  const endPull = e => {
    if (!pull || pull.id !== e.pointerId) return;
    const cur = pull;
    pull = null;
    stageEl.classList.remove('is-dragging');
    stageEl.style.transform = '';
    if (cur.active && cur.dy > 96) onCloseStage();
  };
  window.addEventListener('pointerup', endPull);
  window.addEventListener('pointercancel', endPull);
}
