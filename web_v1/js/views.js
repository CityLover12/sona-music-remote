/**
 * Reusable DOM renderers for tracks, playlists, search, library, queue (with drag sort) & QR modal.
 */

export function formatTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function artistsText(track) {
  const list = Array.isArray(track?.artists) ? track.artists.filter(Boolean) : [];
  return list.join(' / ') || '未知歌手';
}

export function safeCoverUrl(url) {
  const val = String(url || '').trim();
  if (val.startsWith('/covers/') && !val.includes('..')) return val;
  if (val.startsWith('https://')) return val;
  if (/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(val)) return val;
  return '';
}

export function applyImage(img, url) {
  if (!img) return;
  const safe = safeCoverUrl(url);
  if (img.dataset.src === safe) return;
  img.dataset.src = safe;
  if (!safe) {
    img.hidden = true;
    img.classList.remove('is-ready');
    img.removeAttribute('src');
    return;
  }
  const token = String(Number(img.dataset.tok || 0) + 1);
  img.dataset.tok = token;
  img.classList.remove('is-ready');
  const loader = new Image();
  loader.decoding = 'async';
  loader.onload = () => {
    if (img.dataset.tok !== token) return;
    img.src = safe;
    img.hidden = false;
    requestAnimationFrame(() => img.classList.add('is-ready'));
  };
  loader.onerror = () => {
    if (img.dataset.tok !== token) return;
    img.hidden = true;
    img.removeAttribute('src');
  };
  loader.src = safe;
}

function makeThumb(url, cls = 'row-art') {
  const wrap = document.createElement('span');
  wrap.className = cls;
  const fallback = document.createElement('span');
  fallback.className = 'cover-fallback';
  fallback.innerHTML = '<svg aria-hidden="true"><use href="#i-note"/></svg>';
  wrap.append(fallback);
  const safe = safeCoverUrl(url);
  if (safe) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.src = safe;
    img.onerror = () => img.remove();
    wrap.append(img);
  }
  return wrap;
}

export function renderEmpty(container, title, detail) {
  const box = document.createElement('div');
  box.className = 'empty-state';
  const strong = document.createElement('strong');
  strong.textContent = title;
  const span = document.createElement('span');
  span.textContent = detail;
  box.append(strong, span);
  container.replaceChildren(box);
}

export function renderPlaylistShelf(container, playlists, onOpen) {
  const frag = document.createDocumentFragment();
  for (const pl of playlists.slice(0, 14)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pl-card';
    btn.append(makeThumb(pl.cover_url, 'pl-card-art'));
    const title = document.createElement('strong');
    title.textContent = pl.name;
    const sub = document.createElement('span');
    sub.textContent = `${pl.track_count || 0} 首`;
    btn.append(title, sub);
    btn.addEventListener('click', () => onOpen(pl));
    frag.append(btn);
  }
  container.replaceChildren(frag);
}

export function renderPlaylistGrid(container, playlists, onOpen) {
  if (!playlists.length) {
    renderEmpty(container, '暂无歌单', '确认电脑上已登录网易云音乐，点击右上角刷新同步。');
    return;
  }
  const frag = document.createDocumentFragment();
  for (const pl of playlists) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pl-tile';
    btn.append(makeThumb(pl.cover_url, 'pl-tile-art'));
    const title = document.createElement('strong');
    title.textContent = pl.name;
    const sub = document.createElement('span');
    sub.textContent = `${pl.track_count || 0} 首 · ${pl.creator || '网易云'}`;
    btn.append(title, sub);
    btn.addEventListener('click', () => onOpen(pl));
    frag.append(btn);
  }
  container.replaceChildren(frag);
}

export function renderTrackRow(track, {
  currentId = 0,
  showAddNext = false,
  showLike = true,
  onPlay,
  onAddNext,
  onLike,
}) {
  const row = document.createElement('div');
  row.className = 'row';
  if (currentId && Number(track.id) === Number(currentId)) {
    row.classList.add('is-current');
  }

  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'row-main';
  main.append(makeThumb(track.cover_url, 'row-art'));
  const copy = document.createElement('span');
  copy.className = 'row-copy';
  const name = document.createElement('strong');
  name.textContent = track.name || track.title || '未知歌曲';
  const sub = document.createElement('span');
  const albumPart = track.album ? ` · ${track.album}` : '';
  sub.textContent = `${artistsText(track)}${albumPart}`;
  copy.append(name, sub);
  main.append(copy);
  main.addEventListener('click', () => onPlay?.(track));
  row.append(main);

  if (track.duration_seconds > 0) {
    const dur = document.createElement('span');
    dur.className = 'row-dur';
    dur.textContent = formatTime(track.duration_seconds);
    row.append(dur);
  }

  if (showAddNext) {
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'row-action';
    nextBtn.title = '下一首播放';
    nextBtn.setAttribute('aria-label', '下一首播放');
    nextBtn.innerHTML = '<svg aria-hidden="true"><use href="#i-plus"/></svg>';
    nextBtn.addEventListener('click', e => {
      e.stopPropagation();
      onAddNext?.(track);
    });
    row.append(nextBtn);
  }

  if (showLike && track.id) {
    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = `row-action${track.liked ? ' is-liked' : ''}`;
    likeBtn.dataset.liked = String(Boolean(track.liked));
    likeBtn.setAttribute('aria-label', track.liked ? '取消喜欢' : '加入我喜欢');
    likeBtn.innerHTML = '<svg aria-hidden="true"><use href="#i-heart"/></svg>';
    likeBtn.addEventListener('click', e => {
      e.stopPropagation();
      const nextLiked = likeBtn.dataset.liked !== 'true';
      onLike?.(track.id, nextLiked, likeBtn);
    });
    row.append(likeBtn);
  }

  return row;
}

/** Batched track rendering so 200+ song playlists render without jank. */
export function renderTrackListBatched(container, tracks, opts, cancelTokenRef) {
  const token = ++cancelTokenRef.value;
  container.replaceChildren();
  if (!tracks.length) {
    renderEmpty(container, '暂无曲目', '当前列表没有可显示的歌曲');
    return;
  }
  const BATCH = 28;
  let index = 0;
  const pump = () => {
    if (cancelTokenRef.value !== token) return;
    const frag = document.createDocumentFragment();
    const end = Math.min(index + BATCH, tracks.length);
    for (; index < end; index++) {
      frag.append(renderTrackRow(tracks[index], opts));
    }
    container.append(frag);
    if (index < tracks.length) {
      requestAnimationFrame(pump);
    }
  };
  pump();
}

/** Render playback queue with click-to-jump and drag-handle reorder. */
export function renderQueueList(container, queue, currentId, { onJump, onReorder, onLike }) {
  if (!queue.length) {
    renderEmpty(container, '队列为空或不可用', '网易云需开启 127.0.0.1:9223 通道以读取与编辑队列；Spotify 暂不支持队列读取。');
    return;
  }
  const frag = document.createDocumentFragment();
  queue.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = `row queue-row${Number(item.id) === Number(currentId) ? ' is-current' : ''}`;
    row.dataset.index = String(idx);

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'row-main';
    const copy = document.createElement('span');
    copy.className = 'row-copy';
    const title = document.createElement('strong');
    title.textContent = `${idx + 1}. ${item.name || '未知歌曲'}`;
    const sub = document.createElement('span');
    sub.textContent = artistsText(item);
    copy.append(title, sub);
    main.append(copy);
    main.addEventListener('click', () => onJump(item.id));
    row.append(main);

    const likeBtn = document.createElement('button');
    likeBtn.type = 'button';
    likeBtn.className = `row-action${item.liked ? ' is-liked' : ''}`;
    likeBtn.dataset.liked = String(Boolean(item.liked));
    likeBtn.innerHTML = '<svg aria-hidden="true"><use href="#i-heart"/></svg>';
    likeBtn.addEventListener('click', e => {
      e.stopPropagation();
      onLike(item.id, likeBtn.dataset.liked !== 'true', likeBtn);
    });
    row.append(likeBtn);

    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'row-action queue-grip';
    grip.setAttribute('aria-label', '拖动排序');
    grip.innerHTML = '<svg aria-hidden="true"><use href="#i-grip"/></svg>';
    grip.addEventListener('pointerdown', e => {
      e.preventDefault();
      startQueueDrag(container, row, idx, queue, onReorder, e);
    });
    row.append(grip);

    frag.append(row);
  });
  container.replaceChildren(frag);
}

function startQueueDrag(container, row, startIndex, queue, onReorder, downEvent) {
  const rows = [...container.querySelectorAll('.queue-row')];
  const rowH = row.getBoundingClientRect().height || 54;
  const y0 = downEvent.clientY;
  let targetIndex = startIndex;

  row.classList.add('is-dragging');
  try { downEvent.currentTarget.setPointerCapture(downEvent.pointerId); } catch { /* ignore */ }

  const onMove = e => {
    const dy = e.clientY - y0;
    row.style.transform = `translateY(${dy}px)`;
    const shift = Math.round(dy / rowH);
    const nextIdx = Math.max(0, Math.min(rows.length - 1, startIndex + shift));
    if (nextIdx !== targetIndex) {
      targetIndex = nextIdx;
      rows.forEach((r, i) => {
        if (i === startIndex) return;
        if (startIndex < targetIndex && i > startIndex && i <= targetIndex) {
          r.style.transform = `translateY(${-rowH}px)`;
        } else if (startIndex > targetIndex && i >= targetIndex && i < startIndex) {
          r.style.transform = `translateY(${rowH}px)`;
        } else {
          r.style.transform = '';
        }
      });
    }
  };

  const onEnd = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    row.classList.remove('is-dragging');
    rows.forEach(r => { r.style.transform = ''; });
    if (targetIndex !== startIndex) {
      const nextIds = queue.map(item => Number(item.id));
      const [moved] = nextIds.splice(startIndex, 1);
      nextIds.splice(targetIndex, 0, moved);
      onReorder(nextIds);
    }
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}
