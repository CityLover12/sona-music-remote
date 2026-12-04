/**
 * SONA · Atelier Edition Main Controller
 * - Real-time WebSocket state sync + optimistic UI locks
 * - Turntable / Gallery / Depth-of-Field Lyrics stage choreography
 * - Responsive Desktop Widescreen Console + Mobile Floating Glass Dock
 */

import { apiRequest, RealtimeClient } from './api.js';
import { FluidEngine, MOODS } from './fluid.js';
import { bindStageGestures } from './gestures.js';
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
import { WaveformScrubber } from './waveform.js';

const $ = id => document.getElementById(id);
const NATIVE_SHELL = /SonaApp/i.test(navigator.userAgent);
(() => {
  const qs = new URLSearchParams(location.search);
  const st = Number(qs.get('st'));
  const sb = Number(qs.get('sb'));
  if (Number.isFinite(st) && st > 0) {
    document.documentElement.style.setProperty('--safe-top', `${Math.min(Math.round(st), 72)}px`);
  } else if (NATIVE_SHELL) {
    document.documentElement.style.setProperty('--safe-top', '26px');
  }
  if (Number.isFinite(sb) && sb > 0) {
    document.documentElement.style.setProperty('--safe-bottom', `${Math.min(Math.round(sb), 56)}px`);
  }
})();
const MODES = ['order', 'list_loop', 'single_loop', 'shuffle'];
const MODE_LABELS = { order: '顺序播放', list_loop: '列表循环', single_loop: '单曲循环', shuffle: '随机播放' };
const MODE_ICONS = { order: '#i-repeat', list_loop: '#i-repeat', single_loop: '#i-repeat-one', shuffle: '#i-shuffle' };
const HOT_SEARCHES = ['久石让', '周杰伦', '陈奕迅', '坂本龙一', '告五人', 'Taylor Swift'];
const RECENT_KEY = 'sona-recent-searches';
const STAGE_VIEW_KEY = 'sona-stage-view';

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
  libraryStatus: $('library-status'),
  libraryCount: $('library-count'),
  playlistGrid: $('playlist-grid'),
  libraryDetail: $('library-detail'),
  detailBack: $('detail-back'),
  detailCover: $('detail-cover'),
  detailTitle: $('detail-title'),
  detailMeta: $('detail-meta'),
  detailPlay: $('detail-play'),
  detailTracks: $('detail-tracks'),

  desktopQueueCount: $('desktop-queue-count'),
  desktopQueueStatus: $('desktop-queue-status'),
  desktopQueueList: $('desktop-queue-list'),

  mini: $('mini'),
  miniOpen: $('mini-open'),
  miniCover: $('mini-cover'),
  miniTitle: $('mini-title'),
  miniArtist: $('mini-artist'),
  miniPlay: $('mini-play'),
  miniPlayUse: $('mini-play-use'),
  miniProgress: $('mini-progress'),

  stagePane: $('stage-pane'),
  stageHead: $('stage-head'),
  stageClose: $('stage-close'),
  stageTelemetry: $('stage-telemetry'),
  stageLed: $('stage-led'),
  stageSource: $('stage-source'),
  stageSettings: $('stage-settings'),
  turntableRig: $('turntable-rig'),
  vinylDisc: $('vinyl-disc'),
  vinylCover: $('vinyl-cover'),
  galleryWrap: $('gallery-wrap'),
  galleryFrame: $('gallery-frame'),
  galleryCover: $('gallery-cover'),
  lyricsStage: $('lyrics-stage'),
  lyricsScroll: $('lyrics-scroll'),
  trackTitle: $('track-title'),
  trackArtist: $('track-artist'),
  likeButton: $('like-button'),
  currentTime: $('current-time'),
  durationTime: $('duration-time'),
  codecTag: $('codec-tag'),
  modeButton: $('mode-button'),
  modeIcon: $('mode-icon'),
  modeMark: $('mode-mark'),
  previousButton: $('previous-button'),
  playButton: $('play-button'),
  playIcon: $('play-icon'),
  nextButton: $('next-button'),
  queueButton: $('queue-button'),
  queueBadge: $('queue-badge'),
  muteButton: $('mute-button'),
  muteIcon: $('mute-icon'),
  volume: $('volume-slider'),
  volNum: $('vol-num'),
  volTargetBtn: $('vol-target-btn'),
  gestureHud: $('gesture-hud'),
  hudIcon: $('hud-icon'),
  hudText: $('hud-text'),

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
  moodGrid: $('mood-grid'),
  motionToggle: $('motion-toggle'),
  motionBadge: $('motion-badge'),
  nativeServerBtn: $('native-server-btn'),
  settingsApkLink: $('settings-apk-link'),
  settingsQrBtn: $('settings-qr-btn'),

  qrSheet: $('qr-sheet'),
  qrBox: $('qr-box'),
  qrUrl: $('qr-url'),
  qrEndpoints: $('qr-endpoints'),
  qrCopy: $('qr-copy'),
  qrApkLink: $('qr-apk-link'),
  toast: $('toast'),
};

const state = {
  data: null,
  receivedAt: 0,
  wsOnline: false,
  screen: 'home',
  stageOpen: false,
  stageView: localStorage.getItem(STAGE_VIEW_KEY) || 'vinyl', // 'vinyl' | 'gallery' | 'lyrics'
  prevArtView: 'vinyl',
  activeSheet: null,
  detailOpen: false,
  filter: 'all',
  library: null,
  currentPlaylist: null,
  lyricsKey: '',
  activeLyricIdx: -1,
  lyricManualUntil: 0,
  searchSeq: 0,
  detailSeq: 0,
  detailBatchRef: { value: 0 },
  queueKey: '',
  locks: {
    playingUntil: 0,
    playingVal: false,
    seekUntil: 0,
    seekVal: 0,
    volUntil: 0,
    volVal: 50,
    volDragging: false,
  },
  selectedQrUrl: '',
  toastTimer: 0,
  vinylAngle: 0,
  vinylSpeed: 0,
  lastTickTs: 0,
  rafId: 0,
  lastSecText: '',
  lastDurText: '',
  lastBarPct: -1,
};

if (!['vinyl', 'gallery', 'lyrics'].includes(state.stageView)) state.stageView = 'vinyl';
if (state.stageView !== 'lyrics') state.prevArtView = state.stageView;

let waveform = null;
const fluid = new FluidEngine({
  canvas: $('fluid-canvas'),
  themeColorMeta: $('theme-color'),
  onAccentChange: () => waveform?.refreshAccent(),
});

waveform = new WaveformScrubber({
  trackEl: $('waveform-track'),
  canvasEl: $('waveform-canvas'),
  bubbleEl: $('scrub-bubble'),
  onScrubPreview: sec => {
    state.locks.seekVal = sec;
    el.currentTime.textContent = formatTime(sec, true);
  },
  onScrubCommit: sec => {
    state.locks.seekVal = sec;
    state.locks.seekUntil = Date.now() + 950;
    sendControl('seek', sec);
  },
});

const realtime = new RealtimeClient({
  onState: payload => applyState(payload),
  onConnectionChange: online => {
    state.wsOnline = online;
    updateConnectionChrome();
  },
});

/* ---- Helpers ---- */

function toast(msg, ms = 2300) {
  el.toast.textContent = msg;
  el.toast.classList.add('is-showing');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.toast.classList.remove('is-showing'), ms);
}

function sourceLabel(src) {
  return src === 'spotify' ? 'Spotify' : '网易云音乐';
}

function isDesktop() {
  return window.innerWidth >= 900;
}

function updateGreeting() {
  const h = new Date().getHours();
  el.greeting.textContent = h < 6 ? '深夜听觉时间' : h < 12 ? '晨光正好 · 听点什么' : h < 18 ? '午后松弛时光' : '夜色正好 · 听点什么';
}

function livePosition() {
  const cur = state.data?.current;
  if (!cur) return 0;
  if (waveform.dragging || Date.now() < state.locks.seekUntil) {
    return state.locks.seekVal;
  }
  const playing = Date.now() < state.locks.playingUntil ? state.locks.playingVal : Boolean(cur.playing);
  let pos = Number(cur.position_seconds) || 0;
  if (playing) pos += Math.max(0, Date.now() - state.receivedAt) / 1000;
  const dur = Number(cur.duration_seconds) || 0;
  return dur > 0 ? Math.min(pos, dur) : pos;
}

function setVolFill(val) {
  const pct = Math.max(0, Math.min(100, Number(val) || 0));
  el.volume.style.background = `linear-gradient(90deg, var(--accent) ${pct}%, rgba(255,255,255,0.18) ${pct}%)`;
  el.volNum.textContent = `${Math.round(pct)}%`;
}

/* ---- Stage View Switch (Vinyl / Gallery / Lyrics) ---- */

function setStageView(view) {
  if (!['vinyl', 'gallery', 'lyrics'].includes(view)) return;
  if (view !== 'lyrics') state.prevArtView = view;
  state.stageView = view;
  localStorage.setItem(STAGE_VIEW_KEY, view);
  document.documentElement.dataset.stage = view;

  el.turntableRig.hidden = view !== 'vinyl';
  el.galleryWrap.hidden = view !== 'gallery';
  el.lyricsStage.hidden = view !== 'lyrics';

  document.querySelectorAll('[data-stage-view]').forEach(btn => {
    btn.classList.toggle('is-active', btn.dataset.stageView === view);
  });

  if (view === 'lyrics') {
    state.activeLyricIdx = -1;
    highlightActiveLyric(livePosition() * 1000, true);
  }
  ensureTicker();
}

/* ---- Navigation & Sheets ---- */

function syncMiniVisibility() {
  const hasTrack = Boolean(state.data?.connected && state.data?.current);
  // On Mobile Home the hero card already showcases the active track; show floating mini-island on Search/Library
  el.mini.hidden = !hasTrack || state.screen === 'home';
}

function switchScreen(name) {
  if (name === 'queue' && !isDesktop()) {
    openSheet('queue');
    return;
  }
  state.screen = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('is-active', v.dataset.screen === name));
  document.querySelectorAll('.dock-btn, .d-tab').forEach(b => b.classList.toggle('is-active', b.dataset.screen === name));
  syncMiniVisibility();
  if (name === 'library' && !state.library) loadLibrary();
  if (name === 'queue') renderQueueEverywhere(true);
}

function openStage() {
  if (isDesktop() || state.stageOpen) return;
  state.stageOpen = true;
  el.stagePane.classList.add('is-open');
  waveform.draw();
  ensureTicker();
  history.pushState({ layer: 'stage' }, '');
}

function closeStage() {
  if (!state.stageOpen) return;
  state.stageOpen = false;
  el.stagePane.classList.remove('is-open');
}

function openSheet(name) {
  closeSheet();
  state.activeSheet = name;
  el.scrim.classList.add('is-open');
  const map = { queue: el.queueSheet, settings: el.settingsSheet, qr: el.qrSheet };
  map[name]?.classList.add('is-open');
  if (name === 'qr') loadQrInfo();
  if (name === 'queue') renderQueueEverywhere(true);
  history.pushState({ layer: `sheet:${name}` }, '');
}

function closeSheet() {
  if (!state.activeSheet) return;
  state.activeSheet = null;
  el.scrim.classList.remove('is-open');
  el.queueSheet.classList.remove('is-open');
  el.settingsSheet.classList.remove('is-open');
  el.qrSheet.classList.remove('is-open');
}

window.addEventListener('popstate', () => {
  if (state.activeSheet) closeSheet();
  else if (state.stageOpen) closeStage();
  else if (state.detailOpen) closeDetail();
});

/* ---- State Sync ---- */

function updateConnectionChrome() {
  const data = state.data;
  if (!state.wsOnline) {
    el.connectionDot.className = 'led is-warn';
    el.stageLed.className = 'led is-warn';
    el.statusText.textContent = '重连中…';
    el.settingsConnNote.textContent = 'WebSocket 重连中，已启用 HTTP 兜底';
    return;
  }
  if (!data) {
    el.connectionDot.className = 'led';
    el.stageLed.className = 'led';
    el.statusText.textContent = '连接中';
    return;
  }
  const srcName = sourceLabel(data.source);
  if (data.connected) {
    const cls = data.limited ? 'led is-warn' : 'led is-online';
    el.connectionDot.className = cls;
    el.stageLed.className = cls;
    el.statusText.textContent = `${srcName} · ${data.limited ? '基础' : '实时'}`;
    el.settingsConnNote.textContent = `WebSocket 实时同步 · ${data.status_message || '已连接'}`;
  } else {
    el.connectionDot.className = 'led is-error';
    el.stageLed.className = 'led is-error';
    el.statusText.textContent = `${srcName} 待机`;
    el.settingsConnNote.textContent = data.status_message || '未检测到活跃播放会话';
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

  // Quick source deck
  el.quickSourceBar.querySelectorAll('[data-quick-source]').forEach(btn => {
    const s = btn.dataset.quickSource;
    btn.classList.toggle('is-active', s === data.source);
    btn.classList.toggle('is-live', (data.available_sources || []).includes(s));
  });

  // Home Hero + Mobile Mini Island
  if (data.connected && cur) {
    el.nowCard.hidden = false;
    el.connectCard.hidden = true;
    el.homeLabel.textContent = playing ? `NOW PLAYING · ${srcName}` : `PAUSED · ${srcName}`;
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
    el.connectTitle.textContent = `未连接到 ${srcName}`;
    el.connectMessage.textContent = data.status_message || `在电脑上打开 ${srcName} 开始播放即可实时接管。`;
  }
  syncMiniVisibility();

  // Stage Pane (Vinyl + Gallery + Meta + Waveform)
  el.stagePane.classList.toggle('is-playing', playing);
  const shortSrc = data.source === 'spotify' ? 'Spotify' : '网易云';
  el.stageSource.textContent = isDesktop()
    ? (data.auto_follow ? `${srcName} · 自动` : srcName)
    : shortSrc;
  el.trackTitle.textContent = cur?.title || '等待播放';
  el.trackArtist.textContent = cur
    ? `${artistsText(cur)}${cur.album ? ` — ${cur.album}` : ''}`
    : (data.status_message || '在电脑上打开网易云音乐或 Spotify');
  applyImage(el.vinylCover, cur?.cover_url || '');
  applyImage(el.galleryCover, cur?.cover_url || '');
  fluid.sampleCover(cur?.cover_url || '');

  const trackSeed = cur ? `${cur.id || ''}|${cur.title || ''}` : 'sona-idle';
  waveform.setTrack(trackSeed, cur?.duration_seconds || 0, Boolean(caps.seek));
  el.codecTag.textContent = data.source === 'spotify'
    ? 'SPOTIFY · SMTC'
    : (data.limited ? 'SMTC · BASIC' : 'CDP · HI-FI');

  el.playIcon.setAttribute('href', playHref);
  el.playButton.disabled = !caps.play_pause;
  el.previousButton.disabled = !caps.skip;
  el.nextButton.disabled = !caps.skip;

  // Like button
  el.likeButton.hidden = !caps.like && data.source === 'spotify';
  el.likeButton.disabled = !caps.like || !cur?.id;
  el.likeButton.classList.toggle('is-liked', Boolean(cur?.liked));

  // Mode
  const mode = data.mode || 'order';
  el.modeButton.disabled = !caps.mode;
  el.modeIcon.setAttribute('href', MODE_ICONS[mode] || '#i-repeat');
  el.modeButton.classList.toggle('is-active', mode !== 'order');
  el.modeMark.hidden = mode !== 'single_loop';
  el.modeButton.title = MODE_LABELS[mode] || '播放模式';

  // Queue badges
  const qLen = (data.queue || []).length;
  el.queueButton.disabled = !caps.queue;
  el.queueBadge.hidden = !qLen;
  el.queueBadge.textContent = qLen > 99 ? '99+' : String(qLen);
  el.desktopQueueCount.textContent = String(qLen);

  // Volume + Mute + Target
  const canVol = caps.system_volume || caps.app_volume;
  el.volume.disabled = !canVol;
  el.muteButton.disabled = !canVol;
  el.volTargetBtn.textContent = data.volume_target === 'app' ? '应用' : '系统';
  const muted = Boolean(data.volume_muted);
  el.muteButton.classList.toggle('is-muted', muted);
  el.muteIcon.setAttribute('href', muted || data.volume_percent === 0 ? '#i-volume-mute' : '#i-volume');
  if (!state.locks.volDragging && Date.now() >= state.locks.volUntil && typeof data.volume_percent === 'number') {
    el.volume.value = String(data.volume_percent);
    setVolFill(data.volume_percent);
  }

  // Settings sync
  el.sourceSegments.querySelectorAll('[data-source]').forEach(b => b.classList.toggle('is-active', b.dataset.source === data.source));
  el.autoFollowBadge.textContent = data.auto_follow ? '开启' : '关闭';
  el.autoFollowBadge.classList.toggle('is-on', Boolean(data.auto_follow));
  el.volumeSegments.querySelectorAll('[data-vol-target]').forEach(b => b.classList.toggle('is-active', b.dataset.volTarget === data.volume_target));
  el.desktopLyricsToggle.hidden = !caps.desktop_lyrics;
  el.desktopLyricsBadge.textContent = data.desktop_lyrics_visible ? '开启' : '关闭';
  el.desktopLyricsBadge.classList.toggle('is-on', Boolean(data.desktop_lyrics_visible));

  // Search banner
  if (data.source === 'spotify') {
    el.searchWarning.hidden = false;
    el.searchWarning.textContent = 'Spotify 桌面端暂不支持远程搜歌，可在主页一键切回「网易云音乐」搜索点播。';
  } else if (data.limited) {
    el.searchWarning.hidden = false;
    el.searchWarning.textContent = '当前网易云未开启 9223 调试通道：可浏览曲库与控制播放，点歌需以调试参数启动客户端。';
  } else {
    el.searchWarning.hidden = true;
  }

  // Lyrics & Queue
  renderLyricsIfNeeded(cur, data.lyrics || [], Boolean(data.lyrics_loading));
  if (state.activeSheet === 'queue' || state.screen === 'queue') {
    renderQueueEverywhere(false);
  }
  ensureTicker();
}

/* ---- Smart Low-GPU Ticker (throttled ~24fps when spinning, sleeps at 0% GPU when paused!) ---- */

function ensureTicker() {
  if (!state.rafId && !document.hidden) {
    state.lastTickTs = 0;
    state.rafId = requestAnimationFrame(tickProgress);
  }
}

function tickProgress(ts = performance.now()) {
  state.rafId = 0;
  if (document.hidden) return;

  const elapsedMs = state.lastTickTs ? (ts - state.lastTickTs) : 42;
  if (state.lastTickTs && elapsedMs < 40) {
    state.rafId = requestAnimationFrame(tickProgress);
    return;
  }
  const dt = Math.min(0.1, elapsedMs / 1000);
  state.lastTickTs = ts;

  const cur = state.data?.current;
  const playing = Date.now() < state.locks.playingUntil
    ? state.locks.playingVal
    : Boolean(cur?.playing);

  // Smooth Hi-Fi turntable platter inertia (only touches DOM when vinyl is actually visible!)
  const vinylVisible = state.stageView === 'vinyl' && (isDesktop() || state.stageOpen);
  const targetSpeed = (playing && fluid.motion && vinylVisible) ? 26 : 0;
  state.vinylSpeed += (targetSpeed - state.vinylSpeed) * Math.min(1, dt * 4.2);
  if (Math.abs(state.vinylSpeed) > 0.08) {
    state.vinylAngle = (state.vinylAngle + state.vinylSpeed * dt) % 360;
    if (el.vinylDisc && vinylVisible) {
      el.vinylDisc.style.transform = `rotate(${state.vinylAngle.toFixed(1)}deg)`;
    }
  } else {
    state.vinylSpeed = 0;
  }

  if (cur && cur.duration_seconds > 0) {
    const pos = livePosition();
    const dur = cur.duration_seconds;
    const ratio = Math.max(0, Math.min(1, pos / dur));
    const pct = Math.round(ratio * 500) / 5;
    if (pct !== state.lastBarPct) {
      state.lastBarPct = pct;
      el.homeProgress.style.width = `${pct}%`;
      el.miniProgress.style.width = `${pct}%`;
    }
    waveform.setProgress(ratio);
    if (!waveform.dragging) {
      const secText = formatTime(pos, true);
      if (secText !== state.lastSecText) {
        state.lastSecText = secText;
        el.currentTime.textContent = secText;
      }
    }
    const durText = formatTime(dur, true);
    if (durText !== state.lastDurText) {
      state.lastDurText = durText;
      el.durationTime.textContent = durText;
    }
    highlightActiveLyric(pos * 1000, false);
  } else if (state.lastBarPct !== 0) {
    state.lastBarPct = 0;
    state.lastSecText = '00:00';
    state.lastDurText = '00:00';
    el.homeProgress.style.width = '0%';
    el.miniProgress.style.width = '0%';
    waveform.setProgress(0);
    el.currentTime.textContent = '00:00';
    el.durationTime.textContent = '00:00';
  }

  // Sleep completely (0% GPU/CPU) when paused and platter has coasted to a halt
  if (playing || state.vinylSpeed > 0.08) {
    state.rafId = requestAnimationFrame(tickProgress);
  }
}

/* ---- Depth-of-Field Synced Lyrics ---- */

function renderLyricsIfNeeded(cur, lyrics, loading) {
  const key = `${cur?.id || ''}|${cur?.title || ''}|${lyrics.length}|${loading ? 1 : 0}`;
  if (key === state.lyricsKey) return;
  state.lyricsKey = key;
  state.activeLyricIdx = -1;

  if (loading && !lyrics.length) {
    el.lyricsScroll.innerHTML = '<p class="lyrics-empty">正在匹配双语歌词…</p>';
    return;
  }
  if (!lyrics.length) {
    el.lyricsScroll.innerHTML = '<p class="lyrics-empty">纯音乐，请静心聆听<br>或当前歌曲暂未匹配到歌词</p>';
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
      state.locks.seekUntil = Date.now() + 950;
      sendControl('seek', targetSec);
    });
    frag.append(btn);
  });
  el.lyricsScroll.replaceChildren(frag);
}

function highlightActiveLyric(posMs, forceScroll) {
  const lyrics = state.data?.lyrics;
  if (state.stageView !== 'lyrics' || !lyrics?.length) return;

  const isManual = Date.now() < state.lyricManualUntil;
  el.lyricsScroll.classList.toggle('is-manual', isManual);

  let active = -1;
  for (let i = 0; i < lyrics.length; i++) {
    if (lyrics[i].time_ms <= posMs + 160) active = i;
    else break;
  }
  if (!forceScroll && active === state.activeLyricIdx) return;
  state.activeLyricIdx = active;
  const nodes = el.lyricsScroll.querySelectorAll('.lyric-line');
  nodes.forEach((n, i) => {
    n.classList.toggle('is-active', i === active);
    n.classList.toggle('is-near', active >= 0 && Math.abs(i - active) === 1);
  });
  if (active >= 0 && nodes[active] && !isManual) {
    nodes[active].scrollIntoView({ behavior: forceScroll ? 'auto' : 'smooth', block: 'center' });
  }
}

/* ---- Actions ---- */

async function sendControl(action, value = null) {
  try {
    await apiRequest('/api/control', {
      method: 'POST',
      body: JSON.stringify({ action, value }),
    });
  } catch (err) {
    toast(err.message);
  }
}

function togglePlayPause() {
  const curPlaying = Boolean(state.data?.current?.playing);
  state.locks.playingVal = !curPlaying;
  state.locks.playingUntil = Date.now() + 720;
  const href = state.locks.playingVal ? '#i-pause' : '#i-play';
  el.playIcon.setAttribute('href', href);
  el.homePlayUse.setAttribute('href', href);
  el.miniPlayUse.setAttribute('href', href);
  el.stagePane.classList.toggle('is-playing', state.locks.playingVal);
  ensureTicker();
  sendControl('play_pause');
}

function cycleMode() {
  const cur = state.data?.mode || 'order';
  const next = MODES[(MODES.indexOf(cur) + 1) % MODES.length];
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
    toast(liked ? '已加入我喜欢' : '已取消喜欢', 1400);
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
    if (mode === 'next') toast(`已加入下一首：${song.name}`);
  } catch (err) {
    toast(err.message);
  }
}

async function playPlaylist(playlistId, startId = 0) {
  try {
    toast('正在载入整张歌单…', 1500);
    await apiRequest('/api/play', {
      method: 'POST',
      body: JSON.stringify({ kind: 'playlist', id: Number(playlistId), start_id: Number(startId || 0) }),
    });
  } catch (err) {
    toast(err.message);
  }
}

/* ---- Queue ---- */

function renderQueueEverywhere(force) {
  const queue = state.data?.queue || [];
  const curId = state.data?.current?.id || 0;
  const key = `${curId}|${queue.map(q => q.id).join(',')}`;
  const statusText = `${queue.length} 首歌曲 · 点击跳播 / 拖动右侧把手排序`;
  el.queueStatus.textContent = statusText;
  el.desktopQueueStatus.textContent = statusText;
  if (!force && key === state.queueKey) return;
  state.queueKey = key;

  const opts = {
    onJump: async songId => {
      try {
        toast('正在跳转曲目…', 1300);
        await apiRequest('/api/queue', {
          method: 'POST',
          body: JSON.stringify({ ids: queue.map(q => Number(q.id)), start_id: Number(songId) }),
        });
      } catch (err) { toast(err.message); }
    },
    onReorder: async nextIds => {
      try {
        toast('正在更新队列顺序…', 1400);
        await apiRequest('/api/queue', {
          method: 'POST',
          body: JSON.stringify({ ids: nextIds, start_id: Number(curId || nextIds[0]) }),
        });
      } catch (err) { toast(err.message); }
    },
    onLike: (id, liked, btn) => toggleLike(id, liked, btn),
  };

  renderQueueList(el.queueList, queue, curId, opts);
  renderQueueList(el.desktopQueueList, queue, curId, opts);
}

/* ---- Search ---- */

function getRecentSearches() {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return Array.isArray(list) ? list.slice(0, 8) : [];
  } catch { return []; }
}

function saveRecentSearch(q) {
  const next = [q, ...getRecentSearches().filter(i => i !== q)].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  renderSearchTags();
}

function renderSearchTags() {
  const mk = text => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tag-pill';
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
    el.songResultLabel.textContent = '输入关键词搜索（点击歌曲即插播，保留原队列）';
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
      el.playlistResults.append(renderTrackRow(
        { id: pl.id, name: pl.name, artists: [pl.creator || '网易云歌单'], album: `${pl.track_count || 0} 首`, cover_url: pl.cover_url },
        { showLike: false, onPlay: () => openPlaylistDetail(pl) }
      ));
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
    for (const s of songs) {
      frag.append(renderTrackRow(s, {
        currentId: curId,
        showAddNext: true,
        showLike: true,
        onPlay: item => playSong(item, 'insert'),
        onAddNext: item => playSong(item, 'next'),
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
    el.likedCount.textContent = `${lib.liked_playlist.track_count} 首歌曲`;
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
  el.libraryStatus.textContent = lib.nickname ? `账号已同步 · ${lib.nickname}` : '歌单已同步';
  renderPlaylistGrid(el.playlistGrid, filtered, pl => openPlaylistDetail(pl));
}

async function openPlaylistDetail(pl) {
  switchScreen('library');
  state.detailOpen = true;
  state.currentPlaylist = pl;
  el.libraryDetail.hidden = false;
  el.detailTitle.textContent = pl.name || '歌单';
  el.detailMeta.textContent = `${pl.track_count || 0} 首 · 加载中…`;
  applyImage(el.detailCover, pl.cover_url || '');
  el.detailTracks.innerHTML = '<div class="empty-state"><span>正在读取完整歌单曲目…</span></div>';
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
    renderEmpty(el.detailTracks, '加载失败', err.message);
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
    const eps = info.endpoints || [];
    const primary = eps[0]?.url || info.primary_url;
    state.selectedQrUrl = primary;
    el.qrUrl.textContent = primary;
    el.qrBox.innerHTML = info.qr_svg || '<span>无法生成二维码</span>';
    const showApk = Boolean(info.apk_available) && !NATIVE_SHELL;
    if (el.qrApkLink) el.qrApkLink.hidden = !showApk;
    if (el.settingsApkLink) el.settingsApkLink.hidden = !showApk;

    el.qrEndpoints.replaceChildren();
    if (eps.length > 1) {
      eps.forEach(ep => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `tag-pill${ep.url === primary ? ' is-active' : ''}`;
        b.textContent = `${ep.label} (${ep.ip})`;
        b.addEventListener('click', async () => {
          state.selectedQrUrl = ep.url;
          el.qrUrl.textContent = ep.url;
          el.qrEndpoints.querySelectorAll('.tag-pill').forEach(c => c.classList.remove('is-active'));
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

/* ---- Moods Grid ---- */

function initMoodGrid() {
  const frag = document.createDocumentFragment();
  for (const m of MOODS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mood-card${fluid.mood === m.id ? ' is-active' : ''}`;
    btn.dataset.moodId = m.id;
    const dot = document.createElement('span');
    dot.className = 'mood-dot';
    dot.style.background = m.swatch;
    const name = document.createElement('span');
    name.textContent = m.name;
    btn.append(dot, name);
    btn.addEventListener('click', () => {
      fluid.setMood(m.id);
      syncAppearanceUI();
      waveform.refreshAccent();
    });
    frag.append(btn);
  }
  el.moodGrid.replaceChildren(frag);
  syncAppearanceUI();
}

function syncAppearanceUI() {
  el.moodGrid.querySelectorAll('.mood-card').forEach(c => {
    c.classList.toggle('is-active', c.dataset.moodId === fluid.mood);
  });
  el.motionBadge.textContent = fluid.motion ? '开启' : '关闭';
  el.motionBadge.classList.toggle('is-on', fluid.motion);
}

/* ---- Bind All Interactions ---- */

function bindEvents() {
  document.querySelectorAll('.dock-btn, .d-tab').forEach(btn => {
    btn.addEventListener('click', () => switchScreen(btn.dataset.screen));
  });
  document.querySelectorAll('[data-goto]').forEach(btn => {
    btn.addEventListener('click', () => switchScreen(btn.dataset.goto));
  });
  document.querySelectorAll('[data-stage-view]').forEach(btn => {
    btn.addEventListener('click', () => setStageView(btn.dataset.stageView));
  });

  // Tap vinyl or gallery frame to toggle lyrics
  const flipLyrics = () => setStageView(state.stageView === 'lyrics' ? state.prevArtView : 'lyrics');
  el.turntableRig.addEventListener('click', flipLyrics);
  el.galleryFrame.addEventListener('click', flipLyrics);
  el.lyricsScroll.addEventListener('wheel', () => { state.lyricManualUntil = Date.now() + 4200; }, { passive: true });
  el.lyricsScroll.addEventListener('touchstart', () => { state.lyricManualUntil = Date.now() + 4500; }, { passive: true });

  // Open / close stage & sheets
  el.nowOpen.addEventListener('click', openStage);
  el.miniOpen.addEventListener('click', openStage);
  el.stageClose.addEventListener('click', closeStage);
  el.qrOpen.addEventListener('click', () => openSheet('qr'));
  el.statusChip.addEventListener('click', () => openSheet('settings'));
  el.stageSettings.addEventListener('click', () => openSheet('settings'));
  el.stageTelemetry.addEventListener('click', () => openSheet('settings'));
  el.connectCard.addEventListener('click', () => openSheet('settings'));
  el.scrim.addEventListener('click', closeSheet);
  document.querySelectorAll('[data-close-sheet]').forEach(b => b.addEventListener('click', closeSheet));

  // Playback buttons
  el.homePlay.addEventListener('click', togglePlayPause);
  el.miniPlay.addEventListener('click', togglePlayPause);
  el.playButton.addEventListener('click', togglePlayPause);
  el.previousButton.addEventListener('click', () => sendControl('previous'));
  el.nextButton.addEventListener('click', () => sendControl('next'));
  el.modeButton.addEventListener('click', cycleMode);
  el.queueButton.addEventListener('click', () => {
    if (isDesktop()) switchScreen('queue');
    else openSheet('queue');
  });
  el.likeButton.addEventListener('click', () => {
    const cur = state.data?.current;
    if (cur?.id) toggleLike(cur.id, !cur.liked);
  });

  // Source deck & Liked banner
  el.quickSourceBar.querySelectorAll('[data-quick-source]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('/api/source', { method: 'POST', body: JSON.stringify({ source: btn.dataset.quickSource }) });
        toast(`已切换至 ${sourceLabel(btn.dataset.quickSource)}`, 1400);
      } catch (err) { toast(err.message); }
    });
  });
  el.likedCard.addEventListener('click', () => {
    if (state.library?.liked_playlist) openPlaylistDetail(state.library.liked_playlist);
  });

  // Volume + Mute + Target
  let volThrottle = 0;
  el.volume.addEventListener('pointerdown', () => { state.locks.volDragging = true; });
  el.volume.addEventListener('input', () => {
    const val = Number(el.volume.value);
    state.locks.volVal = val;
    setVolFill(val);
    const now = Date.now();
    if (now - volThrottle > 110) {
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

  el.muteButton.addEventListener('click', () => sendControl('mute', !state.data?.volume_muted));
  el.volTargetBtn.addEventListener('click', async () => {
    const next = state.data?.volume_target === 'app' ? 'system' : 'app';
    try {
      await apiRequest('/api/settings', { method: 'POST', body: JSON.stringify({ volume_target: next }) });
      toast(next === 'app' ? '已切换：播放器独立音量' : '已切换：电脑系统音量', 1500);
    } catch (err) { toast(err.message); }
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

  // Settings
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
      toast(next ? '已开启自动跟随当前播放器' : '已关闭自动跟随', 1400);
    } catch (err) { toast(err.message); }
  });
  el.volumeSegments.querySelectorAll('[data-vol-target]').forEach(btn => {
    btn.addEventListener('click', async () => {
      try {
        await apiRequest('/api/settings', { method: 'POST', body: JSON.stringify({ volume_target: btn.dataset.volTarget }) });
      } catch (err) { toast(err.message); }
    });
  });
  el.desktopLyricsToggle.addEventListener('click', () => sendControl('desktop_lyrics', !state.data?.desktop_lyrics_visible));
  el.motionToggle.addEventListener('click', () => {
    fluid.setMotion(!fluid.motion);
    syncAppearanceUI();
    ensureTicker();
  });
  el.settingsQrBtn.addEventListener('click', () => openSheet('qr'));
  if (el.nativeServerBtn) {
    el.nativeServerBtn.hidden = !NATIVE_SHELL;
    el.nativeServerBtn.addEventListener('click', () => {
      location.href = 'sona://settings';
    });
  }
  el.qrCopy.addEventListener('click', async () => {
    if (!state.selectedQrUrl) return;
    const ok = await copyText(state.selectedQrUrl);
    toast(ok ? '已复制局域网地址' : '复制失败，请手动选中复制');
  });

  // Gestures on both Vinyl Turntable & Gallery Frame
  bindStageGestures({
    stageEl: el.stagePane,
    headerEl: el.stageHead,
    swipeTargets: [el.turntableRig, el.galleryFrame],
    hudEl: el.gestureHud,
    hudIconEl: el.hudIcon,
    hudTextEl: el.hudText,
    getVolume: () => Number(el.volume.value) || 50,
    onVolumeChange: val => {
      state.locks.volVal = val;
      state.locks.volUntil = Date.now() + 700;
      el.volume.value = String(val);
      setVolFill(val);
    },
    onVolumeCommit: val => sendControl('volume', val),
    onSkipNext: () => sendControl('next'),
    onSkipPrev: () => sendControl('previous'),
    onCloseStage: closeStage,
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlayPause(); }
    else if (e.code === 'ArrowRight') { sendControl('seek', livePosition() + 5); }
    else if (e.code === 'ArrowLeft') { sendControl('seek', Math.max(0, livePosition() - 5)); }
    else if (e.key === 'l' || e.key === 'L') { flipLyrics(); }
    else if (e.code === 'Escape') {
      if (state.activeSheet) closeSheet();
      else if (state.stageOpen) closeStage();
      else if (state.detailOpen) closeDetail();
    }
  });
}

/* ---- Boot ---- */

function boot() {
  updateGreeting();
  initMoodGrid();
  renderSearchTags();
  setStageView(state.stageView);
  bindEvents();
  realtime.start();
  loadLibrary();
  apiRequest('/api/info').then(info => {
    const showApk = Boolean(info?.apk_available) && !NATIVE_SHELL;
    if (el.settingsApkLink) el.settingsApkLink.hidden = !showApk;
    if (el.qrApkLink) el.qrApkLink.hidden = !showApk;
  }).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensureTicker();
  });
  ensureTicker();

  if (new URLSearchParams(location.search).get('qr') === '1') {
    openSheet('qr');
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

boot();
