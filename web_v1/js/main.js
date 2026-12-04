/**
 * PulseRemote main controller:
 * - Real-time WebSocket state sync with optimistic UI locks
 * - Smooth 60fps progress bar & synced lyrics (auto-pauses on manual scroll)
 * - Overlay stack integrated with Android/browser Back button
 * - Keyboard shortcuts & QR code onboarding
 */

import { apiRequest, RealtimeClient } from './api.js';
import { bindPlayerGestures } from './gestures.js';
import { THEMES, ThemeEngine } from './theme.js';
import {
  applyImage,
  artistsText,
  copyText,
  formatTime,
  renderEmpty,
  renderPlaylistGrid,
  renderPlaylistShelf,
  renderQueueList,
  renderTrackListBatched,
  renderTrackRow,
} from './views.js';

const $ = id => document.getElementById(id);
const MODES = ['order', 'list_loop', 'single_loop', 'shuffle'];
const MODE_LABELS = { order: '顺序播放', list_loop: '列表循环', single_loop: '单曲循环', shuffle: '随机播放' };
const MODE_ICONS = { order: '#i-repeat', list_loop: '#i-repeat', single_loop: '#i-repeat-one', shuffle: '#i-shuffle' };
const HOT_SEARCHES = ['周杰伦', '陈奕迅', '林俊杰', '久石让', '告五人', 'Taylor Swift'];
const RECENT_KEY = 'pr-recent-searches';

const el = {
  greeting: $('greeting'),
  qrOpen: $('qr-open'),
  statusChip: $('status-chip'),
  connectionDot: $('connection-dot'),
  statusText: $('status-text'),
  nowCard: $('now-card'),
  nowOpen: $('now-open'),
  homeCover: $('home-cover'),
  homeLabel: $('home-label'),
  homeTitle: $('home-title'),
  homeArtist: $('home-artist'),
  homePlay: $('home-play'),
  homePlayUse: $('home-play-use'),
  homeProgress: $('home-progress'),
  connectCard: $('connect-card'),
  connectTitle: $('connect-title'),
  connectMessage: $('connect-message'),
  quickSourceBar: $('quick-source-bar'),
  likedCard: $('liked-card'),
  likedCount: $('liked-count'),
  homeShelf: $('home-shelf'),
  homePlaylists: $('home-playlists'),
  homeNote: $('home-note'),

  searchEyebrow: $('search-eyebrow'),
  searchForm: $('song-search-form'),
  songQuery: $('song-query'),
  searchClear: $('search-clear'),
  searchWarning: $('search-warning'),
  suggestBlock: $('suggest-block'),
  hotChips: $('hot-chips'),
  recentBlock: $('recent-block'),
  recentChips: $('recent-chips'),
  playlistCaption: $('playlist-caption'),
  playlistCount: $('playlist-count'),
  playlistResults: $('playlist-results'),
  songResultLabel: $('song-result-label'),
  songResultCount: $('song-result-count'),
  songResults: $('song-results'),

  libraryRefresh: $('library-refresh'),
  playlistGrid: $('playlist-grid'),
  libraryStatus: $('library-status'),
  libraryCount: $('library-count'),
  libraryDetail: $('library-detail'),
  detailBack: $('detail-back'),
  detailCover: $('detail-cover'),
  detailTitle: $('detail-title'),
  detailMeta: $('detail-meta'),
  detailPlay: $('detail-play'),
  detailTracks: $('detail-tracks'),

  mini: $('mini'),
  miniOpen: $('mini-open'),
  miniCover: $('mini-cover'),
  miniTitle: $('mini-title'),
  miniArtist: $('mini-artist'),
  miniPlay: $('mini-play'),
  miniPlayUse: $('mini-play-use'),
  miniProgress: $('mini-progress'),

  player: $('player'),
  playerHead: $('player-head'),
  playerClose: $('player-close'),
  playerMore: $('player-more'),
  playerSource: $('player-source'),
  playerStage: $('player-stage'),
  artButton: $('art-button'),
  cover: $('cover'),
  lyricsPane: $('lyrics-pane'),
  lyricsScroll: $('lyrics-scroll'),
  trackTitle: $('track-title'),
  trackArtist: $('track-artist'),
  likeButton: $('like-button'),
  playerDevice: $('player-device'),
  playerDeviceText: $('player-device-text'),
  deviceEq: $('device-eq'),
  seek: $('seek-slider'),
  currentTime: $('current-time'),
  durationTime: $('duration-time'),
  modeButton: $('mode-button'),
  modeIcon: $('mode-icon'),
  modeMark: $('mode-mark'),
  previousButton: $('previous-button'),
  playButton: $('play-button'),
  playIcon: $('play-icon'),
  nextButton: $('next-button'),
  queueButton: $('queue-button'),
  muteButton: $('mute-button'),
  muteIcon: $('mute-icon'),
  volume: $('volume-slider'),
  volTargetBtn: $('vol-target-btn'),
  lyricsToggle: $('lyrics-toggle'),
  gestureHint: $('gesture-hint'),
  gestureIcon: $('gesture-icon'),
  gestureText: $('gesture-text'),

  scrim: $('scrim'),
  queueSheet: $('queue-sheet'),
  queueStatus: $('queue-status'),
  queueList: $('queue-list'),
  settingsSheet: $('settings-sheet'),
  settingsConnNote: $('settings-conn-note'),
  sourceSegments: $('source-segments'),
  autoFollowToggle: $('auto-follow-toggle'),
  autoFollowBadge: $('auto-follow-badge'),
  volumeSegments: $('volume-segments'),
  desktopLyricsToggle: $('desktop-lyrics-toggle'),
  desktopLyricsBadge: $('desktop-lyrics-badge'),
  styleGrid: $('style-grid'),
  globalBgToggle: $('global-bg-toggle'),
  globalBgBadge: $('global-bg-badge'),
  motionToggle: $('motion-toggle'),
  motionBadge: $('motion-badge'),
  settingsQrBtn: $('settings-qr-btn'),

  qrSheet: $('qr-sheet'),
  qrBox: $('qr-box'),
  qrUrl: $('qr-url'),
  qrEndpoints: $('qr-endpoints'),
  qrCopy: $('qr-copy'),
  toast: $('toast'),
};

const state = {
  data: null,
  receivedAt: 0,
  wsOnline: false,
  screen: 'home',
  playerOpen: false,
  lyricsOpen: false,
  activeSheet: null, // 'queue' | 'settings' | 'qr' | null
  detailOpen: false,
  filter: 'all',
  library: null,
  currentPlaylist: null,
  lyricsKey: '',
  activeLyricIdx: -1,
  lyricScrollPauseUntil: 0,
  searchSeq: 0,
  detailSeq: 0,
  detailBatchRef: { value: 0 },
  queueKey: '',
  // Optimistic locks prevent UI flicker while waiting for backend confirmation
  locks: {
    playingUntil: 0,
    playingVal: false,
    seekUntil: 0,
    seekVal: 0,
    seekDragging: false,
    volUntil: 0,
    volVal: 50,
    volDragging: false,
  },
  info: null,
  selectedQrUrl: '',
  toastTimer: 0,
};

const theme = new ThemeEngine({
  washA: $('wash-a'),
  washB: $('wash-b'),
  canvas: $('fx-canvas'),
  themeColorMeta: $('theme-color'),
});

const realtime = new RealtimeClient({
  onState: payload => applyState(payload),
  onConnectionChange: online => {
    state.wsOnline = online;
    updateConnectionChrome();
  },
});

/* ---- Helpers ---- */

function toast(msg, ms = 2400) {
  el.toast.textContent = msg;
  el.toast.classList.add('is-showing');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.toast.classList.remove('is-showing'), ms);
}

function sourceLabel(src) {
  return src === 'spotify' ? 'Spotify' : '网易云音乐';
}

function updateGreeting() {
  const h = new Date().getHours();
  el.greeting.textContent = h < 6 ? '夜深了' : h < 12 ? '早上好' : h < 18 ? '下午好' : '晚上好';
}

function livePosition() {
  const cur = state.data?.current;
  if (!cur) return 0;
  if (state.locks.seekDragging || Date.now() < state.locks.seekUntil) {
    return state.locks.seekVal;
  }
  const playing = Date.now() < state.locks.playingUntil ? state.locks.playingVal : Boolean(cur.playing);
  let pos = Number(cur.position_seconds) || 0;
  if (playing) {
    pos += Math.max(0, Date.now() - state.receivedAt) / 1000;
  }
  const dur = Number(cur.duration_seconds) || 0;
  return dur > 0 ? Math.min(pos, dur) : pos;
}

function setRangeFill(input, ratio) {
  const pct = Math.max(0, Math.min(100, ratio * 100));
  input.style.background = `linear-gradient(90deg, var(--accent) ${pct}%, rgba(255,255,255,0.18) ${pct}%)`;
}

/* ---- Navigation & Overlays ---- */

function switchScreen(name) {
  state.screen = name;
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('is-active', s.dataset.screen === name));
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.screen === name));
  if (name === 'library' && !state.library) {
    loadLibrary();
  }
}

function openPlayer() {
  if (state.playerOpen) return;
  state.playerOpen = true;
  el.player.classList.add('is-open');
  el.player.setAttribute('aria-hidden', 'false');
  theme.setPlayerOpen(true);
  history.pushState({ layer: 'player' }, '');
}

function closePlayer() {
  if (!state.playerOpen) return;
  state.playerOpen = false;
  el.player.classList.remove('is-open');
  el.player.setAttribute('aria-hidden', 'true');
  theme.setPlayerOpen(false);
}

function openSheet(name) {
  closeSheet(false);
  state.activeSheet = name;
  el.scrim.classList.add('is-open');
  const map = { queue: el.queueSheet, settings: el.settingsSheet, qr: el.qrSheet };
  map[name]?.classList.add('is-open');
  if (name === 'qr') loadQrInfo();
  if (name === 'queue') renderQueueFromState(true);
  history.pushState({ layer: `sheet:${name}` }, '');
}

function closeSheet(pop = false) {
  if (!state.activeSheet) return;
  state.activeSheet = null;
  el.scrim.classList.remove('is-open');
  el.queueSheet.classList.remove('is-open');
  el.settingsSheet.classList.remove('is-open');
  el.qrSheet.classList.remove('is-open');
  if (pop) {
    /* history handled on popstate */
  }
}

window.addEventListener('popstate', () => {
  if (state.activeSheet) {
    closeSheet();
  } else if (state.playerOpen) {
    closePlayer();
  } else if (state.detailOpen) {
    closeDetail();
  }
});

/* ---- State Rendering ---- */

function updateConnectionChrome() {
  const data = state.data;
  if (!state.wsOnline) {
    el.connectionDot.className = 'status-dot is-warn';
    el.statusText.textContent = '重连中…';
    el.settingsConnNote.textContent = 'WebSocket 重连中，已启用 HTTP 兜底';
    return;
  }
  if (!data) {
    el.connectionDot.className = 'status-dot';
    el.statusText.textContent = '连接中';
    return;
  }
  const srcName = sourceLabel(data.source);
  if (data.connected) {
    el.connectionDot.className = data.limited ? 'status-dot is-warn' : 'status-dot is-online';
    el.statusText.textContent = `${srcName} · ${data.limited ? '基础' : '实时'}`;
    el.settingsConnNote.textContent = `WebSocket 实时同步 · ${data.status_message || '已连接'}`;
  } else {
    el.connectionDot.className = 'status-dot is-error';
    el.statusText.textContent = `${srcName} 未播放`;
    el.settingsConnNote.textContent = data.status_message || '未检测到播放器会话';
  }
}

function applyState(data) {
  state.data = data;
  state.receivedAt = Date.now();
  updateConnectionChrome();

  const cur = data.current;
  const caps = data.capabilities || {};
  const srcName = sourceLabel(data.source);
  const playing = Date.now() < state.locks.playingUntil ? state.locks.playingVal : Boolean(cur?.playing);
  const playHref = playing ? '#i-pause' : '#i-play';

  // Quick source pills
  el.quickSourceBar.querySelectorAll('[data-quick-source]').forEach(btn => {
    const s = btn.dataset.quickSource;
    btn.classList.toggle('is-active', s === data.source);
    btn.classList.toggle('is-live', (data.available_sources || []).includes(s));
  });

  // Home Now Card vs Connect Card
  if (data.connected && cur) {
    el.nowCard.hidden = false;
    el.connectCard.hidden = true;
    el.mini.hidden = false;
    el.homeLabel.textContent = playing ? `正在播放 · ${srcName}` : `已暂停 · ${srcName}`;
    el.homeTitle.textContent = cur.title || '未知歌曲';
    el.homeArtist.textContent = artistsText(cur);
    el.homePlayUse.setAttribute('href', playHref);
    applyImage(el.homeCover, cur.cover_url);

    el.miniTitle.textContent = cur.title || '未知歌曲';
    el.miniArtist.textContent = `${artistsText(cur)} · ${srcName}`;
    el.miniPlayUse.setAttribute('href', playHref);
    applyImage(el.miniCover, cur.cover_url);
  } else {
    el.nowCard.hidden = true;
    el.connectCard.hidden = false;
    el.mini.hidden = true;
    el.connectTitle.textContent = `未连接到 ${srcName}`;
    el.connectMessage.textContent = data.status_message || `请在电脑上打开 ${srcName} 并开始播放。`;
  }

  // Player Screen
  el.player.classList.toggle('is-playing', playing);
  el.playerSource.textContent = data.auto_follow ? `${srcName} · 自动跟随` : srcName;
  el.trackTitle.textContent = cur?.title || '等待播放';
  el.trackArtist.textContent = cur ? `${artistsText(cur)}${cur.album ? ` · ${cur.album}` : ''}` : (data.status_message || '请在电脑上开始播放');
  applyImage(el.cover, cur?.cover_url || '');
  theme.sampleCover(cur?.cover_url || '');

  el.playIcon.setAttribute('href', playHref);
  el.playButton.disabled = !caps.play_pause;
  el.previousButton.disabled = !caps.skip;
  el.nextButton.disabled = !caps.skip;
  el.seek.disabled = !caps.seek || !(cur?.duration_seconds > 0);
  el.deviceEq.hidden = !playing;
  el.playerDeviceText.textContent = `电脑 · ${srcName}${data.limited ? ' (基础模式)' : ''}`;

  // Like button
  el.likeButton.hidden = !caps.like && data.source === 'spotify';
  el.likeButton.disabled = !caps.like || !cur?.id;
  el.likeButton.classList.toggle('is-liked', Boolean(cur?.liked));

  // Mode button
  const mode = data.mode || 'order';
  el.modeButton.disabled = !caps.mode;
  el.modeIcon.setAttribute('href', MODE_ICONS[mode] || '#i-repeat');
  el.modeButton.classList.toggle('is-active', mode !== 'order');
  el.modeMark.hidden = mode !== 'single_loop';
  el.modeButton.title = MODE_LABELS[mode] || '播放模式';

  // Queue button
  el.queueButton.disabled = !caps.queue;

  // Volume & Mute
  const canVol = caps.system_volume || caps.app_volume;
  el.volume.disabled = !canVol;
  el.muteButton.disabled = !canVol;
  el.volTargetBtn.textContent = data.volume_target === 'app' ? '应用' : '系统';
  const muted = Boolean(data.volume_muted);
  el.muteButton.classList.toggle('is-muted', muted);
  el.muteIcon.setAttribute('href', muted || data.volume_percent === 0 ? '#i-volume-mute' : '#i-volume');
  if (!state.locks.volDragging && Date.now() >= state.locks.volUntil && typeof data.volume_percent === 'number') {
    el.volume.value = String(data.volume_percent);
    setRangeFill(el.volume, data.volume_percent / 100);
  }

  // Settings sheet sync
  el.sourceSegments.querySelectorAll('[data-source]').forEach(b => b.classList.toggle('is-active', b.dataset.source === data.source));
  el.autoFollowBadge.textContent = data.auto_follow ? '开启' : '关闭';
  el.autoFollowBadge.classList.toggle('is-on', Boolean(data.auto_follow));
  el.volumeSegments.querySelectorAll('[data-vol-target]').forEach(b => b.classList.toggle('is-active', b.dataset.volTarget === data.volume_target));
  el.desktopLyricsToggle.hidden = !caps.desktop_lyrics;
  el.desktopLyricsBadge.textContent = data.desktop_lyrics_visible ? '开启' : '关闭';
  el.desktopLyricsBadge.classList.toggle('is-on', Boolean(data.desktop_lyrics_visible));

  // Search warning for Spotify or Limited NetEase
  if (data.source === 'spotify') {
    el.searchEyebrow.textContent = 'Spotify 桌面端';
    el.searchWarning.hidden = false;
    el.searchWarning.textContent = 'Spotify 桌面端暂不支持远程搜歌，你可以点击主页「网易云音乐」一键切回网易云搜歌点播。';
  } else if (data.limited) {
    el.searchEyebrow.textContent = '网易云曲库';
    el.searchWarning.hidden = false;
    el.searchWarning.textContent = '当前网易云未开启 9223 本地调试通道：可以浏览搜索结果，但点击点播需要调试参数启动客户端。';
  } else {
    el.searchEyebrow.textContent = '网易云曲库 · 插播不毁队列';
    el.searchWarning.hidden = true;
  }

  // Lyrics
  renderLyricsIfNeeded(cur, data.lyrics || [], Boolean(data.lyrics_loading));

  // Queue (only re-render when sheet open and queue changed)
  if (state.activeSheet === 'queue') {
    renderQueueFromState(false);
  }
}

/* ---- Smooth 60fps Progress & Lyrics Loop ---- */

function tickProgress() {
  const cur = state.data?.current;
  if (cur && cur.duration_seconds > 0) {
    const pos = livePosition();
    const dur = cur.duration_seconds;
    const ratio = Math.max(0, Math.min(1, pos / dur));
    el.homeProgress.style.width = `${ratio * 100}%`;
    el.miniProgress.style.width = `${ratio * 100}%`;
    if (!state.locks.seekDragging) {
      el.seek.max = String(Math.round(dur));
      el.seek.value = String(Math.round(pos));
      setRangeFill(el.seek, ratio);
    }
    el.currentTime.textContent = formatTime(pos);
    el.durationTime.textContent = formatTime(dur);
    highlightActiveLyric(pos * 1000);
  } else {
    el.homeProgress.style.width = '0%';
    el.miniProgress.style.width = '0%';
    el.currentTime.textContent = '0:00';
    el.durationTime.textContent = '0:00';
    setRangeFill(el.seek, 0);
  }
  requestAnimationFrame(tickProgress);
}

/* ---- Lyrics ---- */

function renderLyricsIfNeeded(cur, lyrics, loading) {
  const key = `${cur?.id || ''}|${cur?.title || ''}|${lyrics.length}|${loading ? 1 : 0}`;
  if (key === state.lyricsKey) return;
  state.lyricsKey = key;
  state.activeLyricIdx = -1;

  if (loading && !lyrics.length) {
    el.lyricsScroll.innerHTML = '<p class="lyrics-empty">正在匹配歌词…</p>';
    return;
  }
  if (!lyrics.length) {
    el.lyricsScroll.innerHTML = '<p class="lyrics-empty">纯音乐，请欣赏<br>或当前歌曲暂未匹配到歌词</p>';
    return;
  }
  const frag = document.createDocumentFragment();
  lyrics.forEach((line, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lyric-line';
    btn.dataset.idx = String(idx);
    btn.textContent = line.text;
    if (line.translation) {
      const sub = document.createElement('small');
      sub.textContent = line.translation;
      btn.append(sub);
    }
    btn.addEventListener('click', () => {
      if (!state.data?.capabilities?.seek) return;
      const targetSec = line.time_ms / 1000;
      state.locks.seekVal = targetSec;
      state.locks.seekUntil = Date.now() + 900;
      sendControl('seek', targetSec);
    });
    frag.append(btn);
  });
  el.lyricsScroll.replaceChildren(frag);
}

function highlightActiveLyric(posMs) {
  const lyrics = state.data?.lyrics;
  if (!state.lyricsOpen || !lyrics?.length) return;
  let active = -1;
  for (let i = 0; i < lyrics.length; i++) {
    if (lyrics[i].time_ms <= posMs + 160) active = i;
    else break;
  }
  if (active === state.activeLyricIdx) return;
  state.activeLyricIdx = active;
  const nodes = el.lyricsScroll.querySelectorAll('.lyric-line');
  nodes.forEach((n, i) => n.classList.toggle('is-active', i === active));
  if (active >= 0 && nodes[active] && Date.now() >= state.lyricScrollPauseUntil) {
    nodes[active].scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

/* ---- Control Actions ---- */

async function sendControl(action, value = null, extra = {}) {
  try {
    await apiRequest('/api/control', {
      method: 'POST',
      body: JSON.stringify({ action, value, ...extra }),
    });
  } catch (err) {
    toast(err.message);
  }
}

function togglePlayPause() {
  const curPlaying = Boolean(state.data?.current?.playing);
  state.locks.playingVal = !curPlaying;
  state.locks.playingUntil = Date.now() + 700;
  const href = state.locks.playingVal ? '#i-pause' : '#i-play';
  el.playIcon.setAttribute('href', href);
  el.homePlayUse.setAttribute('href', href);
  el.miniPlayUse.setAttribute('href', href);
  sendControl('play_pause');
}

function cycleMode() {
  const cur = state.data?.mode || 'order';
  const idx = MODES.indexOf(cur);
  const next = MODES[(idx + 1) % MODES.length];
  sendControl('mode', next).then(() => toast(MODE_LABELS[next], 1500));
}

async function toggleLike(songId, liked, btn = null) {
  if (btn) btn.disabled = true;
  try {
    await apiRequest('/api/like', {
      method: 'POST',
      body: JSON.stringify({ id: Number(songId), liked }),
    });
    if (btn) {
      btn.dataset.liked = String(liked);
      btn.classList.toggle('is-liked', liked);
    }
    if (state.data?.current && Number(state.data.current.id) === Number(songId)) {
      el.likeButton.classList.toggle('is-liked', liked);
    }
    toast(liked ? '已加入我喜欢' : '已取消喜欢', 1500);
  } catch (err) {
    toast(err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function playSong(song, mode = 'insert') {
  try {
    await apiRequest('/api/play', {
      method: 'POST',
      body: JSON.stringify({ kind: 'song', id: Number(song.id), mode }),
    });
    if (mode === 'next') {
      toast(`已添加到下一首：${song.name}`);
    }
  } catch (err) {
    toast(err.message);
  }
}

async function playPlaylist(playlistId, startId = 0) {
  try {
    toast('正在载入整张歌单…', 1600);
    await apiRequest('/api/play', {
      method: 'POST',
      body: JSON.stringify({ kind: 'playlist', id: Number(playlistId), start_id: Number(startId || 0) }),
    });
  } catch (err) {
    toast(err.message);
  }
}

/* ---- Queue Sheet ---- */

function renderQueueFromState(force) {
  const queue = state.data?.queue || [];
  const curId = state.data?.current?.id || 0;
  const key = `${curId}|${queue.map(q => q.id).join(',')}`;
  el.queueStatus.textContent = `${queue.length} 首歌曲 · 点击跳播 / 拖动右侧把手排序`;
  if (!force && key === state.queueKey) return;
  state.queueKey = key;
  renderQueueList(el.queueList, queue, curId, {
    onJump: async songId => {
      try {
        toast('正在跳转曲目…', 1400);
        await apiRequest('/api/queue', {
          method: 'POST',
          body: JSON.stringify({ ids: queue.map(q => Number(q.id)), start_id: Number(songId) }),
        });
      } catch (err) {
        toast(err.message);
      }
    },
    onReorder: async nextIds => {
      try {
        toast('正在更新队列顺序…', 1500);
        await apiRequest('/api/queue', {
          method: 'POST',
          body: JSON.stringify({ ids: nextIds, start_id: Number(curId || nextIds[0]) }),
        });
      } catch (err) {
        toast(err.message);
      }
    },
    onLike: (id, liked, btn) => toggleLike(id, liked, btn),
  });
}

/* ---- Search ---- */

function getRecentSearches() {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.slice(0, 8) : [];
  } catch { return []; }
}

function saveRecentSearch(q) {
  const list = [q, ...getRecentSearches().filter(item => item !== q)].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  renderSearchChips();
}

function renderSearchChips() {
  const mk = (text) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = text;
    b.addEventListener('click', () => {
      el.songQuery.value = text;
      el.searchClear.hidden = false;
      runSearch(text);
    });
    return b;
  };
  el.hotChips.replaceChildren(...HOT_SEARCHES.map(mk));
  const recent = getRecentSearches();
  el.recentBlock.hidden = recent.length === 0;
  el.recentChips.replaceChildren(...recent.map(mk));
}

async function runSearch(query) {
  const q = query.trim();
  if (!q) {
    el.suggestBlock.hidden = false;
    el.playlistCaption.hidden = true;
    el.playlistResults.replaceChildren();
    el.songResults.replaceChildren();
    el.songResultLabel.textContent = '输入关键词搜歌（点歌默认插播，不清空队列）';
    el.songResultCount.textContent = '';
    return;
  }
  const seq = ++state.searchSeq;
  el.suggestBlock.hidden = true;
  el.songResultLabel.textContent = `正在搜索「${q}」…`;
  el.songResultCount.textContent = '';
  saveRecentSearch(q);

  try {
    const res = await apiRequest(`/api/search?q=${encodeURIComponent(q)}&kind=all`);
    if (seq !== state.searchSeq) return;

    const playlists = (res.playlists || []).slice(0, 6);
    el.playlistCaption.hidden = playlists.length === 0;
    el.playlistCount.textContent = `${playlists.length} 个`;
    el.playlistResults.replaceChildren();
    for (const pl of playlists) {
      const row = renderTrackRow(
        { id: pl.id, name: pl.name, artists: [pl.creator || '网易云歌单'], album: `${pl.track_count || 0} 首`, cover_url: pl.cover_url },
        { showLike: false, onPlay: () => openPlaylistDetail(pl) }
      );
      el.playlistResults.append(row);
    }

    const songs = res.matches || [];
    el.songResultLabel.textContent = '单曲结果（点击插播 · 点 + 下一首）';
    el.songResultCount.textContent = `${songs.length} 首`;
    if (!songs.length) {
      renderEmpty(el.songResults, '没有找到相关歌曲', '换个关键词试试');
      return;
    }
    const frag = document.createDocumentFragment();
    const curId = state.data?.current?.id || 0;
    for (const song of songs) {
      frag.append(renderTrackRow(song, {
        currentId: curId,
        showAddNext: true,
        showLike: true,
        onPlay: s => playSong(s, 'insert'),
        onAddNext: s => playSong(s, 'next'),
        onLike: (id, liked, btn) => toggleLike(id, liked, btn),
      }));
    }
    el.songResults.replaceChildren(frag);
  } catch (err) {
    if (seq !== state.searchSeq) return;
    el.songResultLabel.textContent = '搜索失败';
    renderEmpty(el.songResults, '无法完成搜索', err.message);
  }
}

/* ---- Library & Playlist Detail ---- */

async function loadLibrary(refresh = false) {
  el.libraryStatus.textContent = '正在同步电脑上的网易云歌单…';
  try {
    const lib = await apiRequest(`/api/library${refresh ? '?refresh=1' : ''}`);
    state.library = lib;
    renderLibrary();
  } catch (err) {
    el.libraryStatus.textContent = err.message;
  }
}

function renderLibrary() {
  const lib = state.library;
  if (!lib) return;
  if (!lib.authenticated) {
    el.likedCard.hidden = true;
    el.homeShelf.hidden = true;
    el.libraryStatus.textContent = lib.error || '请在电脑端登录网易云音乐';
    el.playlistGrid.replaceChildren();
    el.libraryCount.textContent = '';
    return;
  }
  const playlists = lib.playlists || [];
  if (lib.liked_playlist) {
    el.likedCard.hidden = false;
    el.likedCount.textContent = `${lib.liked_playlist.track_count} 首歌曲 · 自动同步`;
  }
  const homeList = playlists.filter(p => !p.liked);
  el.homeShelf.hidden = homeList.length === 0;
  renderPlaylistShelf(el.homePlaylists, homeList, pl => openPlaylistDetail(pl));

  const filtered = playlists.filter(p => {
    if (state.filter === 'owned') return p.owned;
    if (state.filter === 'saved') return !p.owned;
    return true;
  });
  el.libraryCount.textContent = `${filtered.length} 个`;
  el.libraryStatus.textContent = lib.nickname ? `已同步账号：${lib.nickname}` : '';
  renderPlaylistGrid(el.playlistGrid, filtered, pl => openPlaylistDetail(pl));
}

async function openPlaylistDetail(pl) {
  switchScreen('library');
  state.detailOpen = true;
  state.currentPlaylist = pl;
  el.libraryDetail.hidden = false;
  el.detailTitle.textContent = pl.name || '歌单';
  el.detailMeta.textContent = `${pl.track_count || 0} 首歌曲 · 正在加载…`;
  applyImage(el.detailCover, pl.cover_url || '');
  el.detailTracks.innerHTML = '<p class="status-line">正在读取完整歌单曲目…</p>';
  history.pushState({ layer: 'detail' }, '');

  const seq = ++state.detailSeq;
  try {
    const detail = await apiRequest(`/api/library/playlist?id=${pl.id}`);
    if (seq !== state.detailSeq) return;
    state.currentPlaylist = detail;
    el.detailTitle.textContent = detail.name;
    el.detailMeta.textContent = `${detail.track_count} 首歌曲${detail.creator ? ` · ${detail.creator}` : ''}`;
    applyImage(el.detailCover, detail.cover_url || pl.cover_url || '');
    renderTrackListBatched(
      el.detailTracks,
      detail.tracks || [],
      {
        currentId: state.data?.current?.id || 0,
        showAddNext: true,
        showLike: true,
        onPlay: track => playPlaylist(detail.id, track.id),
        onAddNext: track => playSong(track, 'next'),
        onLike: (id, liked, btn) => toggleLike(id, liked, btn),
      },
      state.detailBatchRef
    );
  } catch (err) {
    if (seq !== state.detailSeq) return;
    renderEmpty(el.detailTracks, '加载歌单失败', err.message);
  }
}

function closeDetail() {
  state.detailOpen = false;
  el.libraryDetail.hidden = true;
}

/* ---- QR Modal ---- */

async function loadQrInfo() {
  try {
    const info = await apiRequest('/api/info?refresh=1');
    state.info = info;
    const eps = info.endpoints || [];
    const primary = eps[0]?.url || info.primary_url;
    state.selectedQrUrl = primary;
    el.qrUrl.textContent = primary;
    el.qrBox.innerHTML = info.qr_svg || '<span>无法生成二维码</span>';

    el.qrEndpoints.replaceChildren();
    if (eps.length > 1) {
      eps.forEach(ep => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `chip${ep.url === primary ? ' is-active' : ''}`;
        b.textContent = `${ep.label} (${ep.ip})`;
        b.addEventListener('click', async () => {
          state.selectedQrUrl = ep.url;
          el.qrUrl.textContent = ep.url;
          el.qrEndpoints.querySelectorAll('.chip').forEach(c => c.classList.remove('is-active'));
          b.classList.add('is-active');
          const res = await fetch(`/api/qr?url=${encodeURIComponent(ep.url)}`);
          if (res.ok) el.qrBox.innerHTML = await res.text();
        });
        el.qrEndpoints.append(b);
      });
    }
  } catch (err) {
    el.qrBox.textContent = err.message;
  }
}

/* ---- Build 9 Theme Swatches ---- */

function initStyleGrid() {
  const frag = document.createDocumentFragment();
  for (const t of THEMES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `style-card${theme.style === t.id ? ' is-active' : ''}`;
    btn.dataset.styleId = t.id;
    const dot = document.createElement('span');
    dot.className = 'swatch';
    dot.style.background = t.swatch;
    const label = document.createElement('span');
    label.textContent = t.name;
    btn.append(dot, label);
    btn.addEventListener('click', () => {
      theme.setStyle(t.id);
      syncAppearanceToggles();
    });
    frag.append(btn);
  }
  el.styleGrid.replaceChildren(frag);
  syncAppearanceToggles();
}

function syncAppearanceToggles() {
  el.styleGrid.querySelectorAll('.style-card').forEach(c => {
    c.classList.toggle('is-active', c.dataset.styleId === theme.style);
  });
  el.globalBgBadge.textContent = theme.globalBg ? '开启' : '关闭';
  el.globalBgBadge.classList.toggle('is-on', theme.globalBg);
  el.motionBadge.textContent = theme.motion ? '开启' : '关闭';
  el.motionBadge.classList.toggle('is-on', theme.motion);
}

/* ---- Event Wiring ---- */

function bindEvents() {
  // Tabs & Goto
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => switchScreen(btn.dataset.screen));
  });
  document.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => switchScreen(btn.dataset.goto));
  });

  // Home & Mini Player
  el.qrOpen.addEventListener('click', () => openSheet('qr'));
  el.statusChip.addEventListener('click', () => openSheet('settings'));
  el.connectCard.addEventListener('click', () => openSheet('settings'));
  el.nowOpen.addEventListener('click', openPlayer);
  el.miniOpen.addEventListener('click', openPlayer);
  el.homePlay.addEventListener('click', togglePlayPause);
  el.miniPlay.addEventListener('click', togglePlayPause);
  el.likedCard.addEventListener('click', () => {
    if (state.library?.liked_playlist) openPlaylistDetail(state.library.liked_playlist);
  });

  // Quick source switch on home
  el.quickSourceBar.querySelectorAll('[data-quick-source]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const src = btn.dataset.quickSource;
      try {
        await apiRequest('/api/source', { method: 'POST', body: JSON.stringify({ source: src }) });
        toast(`已切换至 ${sourceLabel(src)}`, 1500);
      } catch (err) { toast(err.message); }
    });
  });

  // Search
  el.searchForm.addEventListener('submit', e => {
    e.preventDefault();
    runSearch(el.songQuery.value);
    el.songQuery.blur();
  });
  el.songQuery.addEventListener('input', () => {
    el.searchClear.hidden = !el.songQuery.value;
    if (!el.songQuery.value) runSearch('');
  });
  el.searchClear.addEventListener('click', () => {
    el.songQuery.value = '';
    el.searchClear.hidden = true;
    runSearch('');
    el.songQuery.focus();
  });

  // Library
  el.libraryRefresh.addEventListener('click', () => loadLibrary(true));
  document.querySelectorAll('[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach(b => b.classList.toggle('is-active', b === btn));
      renderLibrary();
    });
  });
  el.detailBack.addEventListener('click', closeDetail);
  el.detailPlay.addEventListener('click', () => {
    if (state.currentPlaylist?.id) playPlaylist(state.currentPlaylist.id);
  });

  // Player controls
  el.playerClose.addEventListener('click', closePlayer);
  el.playerMore.addEventListener('click', () => openSheet('settings'));
  el.playerDevice.addEventListener('click', () => openSheet('settings'));
  el.playButton.addEventListener('click', togglePlayPause);
  el.previousButton.addEventListener('click', () => sendControl('previous'));
  el.nextButton.addEventListener('click', () => sendControl('next'));
  el.modeButton.addEventListener('click', cycleMode);
  el.queueButton.addEventListener('click', () => openSheet('queue'));
  el.likeButton.addEventListener('click', () => {
    const cur = state.data?.current;
    if (cur?.id) toggleLike(cur.id, !cur.liked);
  });

  // Lyrics toggle
  const toggleLyrics = () => {
    state.lyricsOpen = !state.lyricsOpen;
    el.player.classList.toggle('is-lyrics', state.lyricsOpen);
    el.playerStage.hidden = state.lyricsOpen;
    el.lyricsPane.hidden = !state.lyricsOpen;
    el.lyricsToggle.classList.toggle('is-active', state.lyricsOpen);
    if (state.lyricsOpen) {
      state.activeLyricIdx = -1;
      highlightActiveLyric(livePosition() * 1000);
    }
  };
  el.lyricsToggle.addEventListener('click', toggleLyrics);
  el.artButton.addEventListener('click', toggleLyrics);
  el.lyricsScroll.addEventListener('wheel', () => { state.lyricScrollPauseUntil = Date.now() + 4000; }, { passive: true });
  el.lyricsScroll.addEventListener('touchstart', () => { state.lyricScrollPauseUntil = Date.now() + 4500; }, { passive: true });

  // Seek slider with optimistic lock
  el.seek.addEventListener('pointerdown', () => { state.locks.seekDragging = true; });
  el.seek.addEventListener('input', () => {
    const val = Number(el.seek.value) || 0;
    const dur = Number(state.data?.current?.duration_seconds) || 1;
    state.locks.seekVal = val;
    el.currentTime.textContent = formatTime(val);
    setRangeFill(el.seek, val / dur);
  });
  const commitSeek = () => {
    if (!state.locks.seekDragging) return;
    state.locks.seekDragging = false;
    const val = Number(el.seek.value) || 0;
    state.locks.seekVal = val;
    state.locks.seekUntil = Date.now() + 900;
    sendControl('seek', val);
  };
  el.seek.addEventListener('change', commitSeek);
  el.seek.addEventListener('pointerup', commitSeek);

  // Volume slider + mute + target quick switch
  let volThrottle = 0;
  el.volume.addEventListener('pointerdown', () => { state.locks.volDragging = true; });
  el.volume.addEventListener('input', () => {
    const val = Number(el.volume.value);
    state.locks.volVal = val;
    setRangeFill(el.volume, val / 100);
    const now = Date.now();
    if (now - volThrottle > 120) {
      volThrottle = now;
      sendControl('volume', val);
    }
  });
  const commitVol = () => {
    state.locks.volDragging = false;
    const val = Number(el.volume.value);
    state.locks.volVal = val;
    state.locks.volUntil = Date.now() + 700;
    sendControl('volume', val);
  };
  el.volume.addEventListener('change', commitVol);
  el.volume.addEventListener('pointerup', commitVol);

  el.muteButton.addEventListener('click', () => {
    const nextMute = !state.data?.volume_muted;
    sendControl('mute', nextMute);
  });
  el.volTargetBtn.addEventListener('click', async () => {
    const nextTarget = state.data?.volume_target === 'app' ? 'system' : 'app';
    try {
      await apiRequest('/api/settings', { method: 'POST', body: JSON.stringify({ volume_target: nextTarget }) });
      toast(nextTarget === 'app' ? '已切换：调节播放器独立音量' : '已切换：调节电脑系统音量', 1600);
    } catch (err) { toast(err.message); }
  });

  // Sheets & Settings
  el.scrim.addEventListener('click', () => closeSheet());
  document.querySelectorAll('[data-close-sheet]').forEach(b => b.addEventListener('click', () => closeSheet()));

  el.sourceSegments.querySelectorAll('[data-source]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('/api/source', { method: 'POST', body: JSON.stringify({ source: btn.dataset.source }) });
        toast(`已切换至 ${sourceLabel(btn.dataset.source)}`, 1400);
      } catch (err) { toast(err.message); }
    });
  });

  el.autoFollowToggle.addEventListener('click', async () => {
    const next = !state.data?.auto_follow;
    try {
      await apiRequest('/api/settings', { method: 'POST', body: JSON.stringify({ auto_follow: next }) });
      toast(next ? '已开启自动跟随当前播放器' : '已关闭自动跟随', 1500);
    } catch (err) { toast(err.message); }
  });

  el.volumeSegments.querySelectorAll('[data-vol-target]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('/api/settings', { method: 'POST', body: JSON.stringify({ volume_target: btn.dataset.volTarget }) });
      } catch (err) { toast(err.message); }
    });
  });

  el.desktopLyricsToggle.addEventListener('click', () => {
    sendControl('desktop_lyrics', !state.data?.desktop_lyrics_visible);
  });

  el.globalBgToggle.addEventListener('click', () => {
    theme.setGlobalBg(!theme.globalBg);
    syncAppearanceToggles();
  });
  el.motionToggle.addEventListener('click', () => {
    theme.setMotion(!theme.motion);
    syncAppearanceToggles();
  });
  el.settingsQrBtn.addEventListener('click', () => openSheet('qr'));

  el.qrCopy.addEventListener('click', async () => {
    if (!state.selectedQrUrl) return;
    const ok = await copyText(state.selectedQrUrl);
    toast(ok ? '已复制连接地址到剪贴板' : '复制失败，请手动选中复制');
  });

  // Gestures
  bindPlayerGestures({
    playerEl: el.player,
    headerEl: el.playerHead,
    artBtn: el.artButton,
    hintEl: el.gestureHint,
    hintIconEl: el.gestureIcon,
    hintTextEl: el.gestureText,
    getVolume: () => Number(el.volume.value) || 50,
    onVolumeChange: val => {
      state.locks.volVal = val;
      state.locks.volUntil = Date.now() + 700;
      el.volume.value = String(val);
      setRangeFill(el.volume, val / 100);
    },
    onVolumeCommit: val => sendControl('volume', val),
    onSkipNext: () => sendControl('next'),
    onSkipPrev: () => sendControl('previous'),
    onClosePlayer: closePlayer,
  });

  // Desktop keyboard shortcuts
  window.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlayPause(); }
    else if (e.code === 'ArrowRight') { sendControl('seek', livePosition() + 5); }
    else if (e.code === 'ArrowLeft') { sendControl('seek', Math.max(0, livePosition() - 5)); }
    else if (e.key === 'l' || e.key === 'L') { if (state.playerOpen) toggleLyrics(); }
    else if (e.code === 'Escape') {
      if (state.activeSheet) closeSheet();
      else if (state.playerOpen) closePlayer();
      else if (state.detailOpen) closeDetail();
    }
  });
}

/* ---- Boot ---- */

function boot() {
  updateGreeting();
  initStyleGrid();
  renderSearchChips();
  bindEvents();
  realtime.start();
  loadLibrary();
  requestAnimationFrame(tickProgress);

  if (new URLSearchParams(location.search).get('qr') === '1') {
    openSheet('qr');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

boot();
