"""Event-driven, serialized Windows SMTC (GlobalSystemMediaTransportControls) manager.

Replaces the fragile per-request thread + busy-lock pattern with a single long-lived
asyncio loop thread that:
- Subscribes to WinRT session/playback/media/timeline change events for instant push.
- Executes user control commands cleanly without ever rejecting them due to an in-flight poll.
- Correctly handles Spotify shuffle + repeat combinations without leaving shuffle stuck on.
"""

from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

try:
    from winrt.windows.media import MediaPlaybackAutoRepeatMode
    from winrt.windows.media.control import GlobalSystemMediaTransportControlsSessionManager
    from winrt.windows.storage.streams import DataReader
except ImportError:  # pragma: no cover
    MediaPlaybackAutoRepeatMode = None
    GlobalSystemMediaTransportControlsSessionManager = None
    DataReader = None


_SOURCE_MATCHERS: dict[str, tuple[str, ...]] = {
    "spotify": ("spotify",),
    "netease": ("netease", "cloudmusic", "orpheus", "music.163"),
}


def match_source(app_id: str) -> str | None:
    lowered = str(app_id or "").casefold()
    for source, terms in _SOURCE_MATCHERS.items():
        if any(term in lowered for term in terms):
            return source
    return None


def _enum_name(value: Any) -> str:
    return str(getattr(value, "name", value)).rsplit(".", 1)[-1].lower()


def _seconds(value: Any) -> float:
    if value is None:
        return 0.0
    total_seconds = getattr(value, "total_seconds", None)
    if callable(total_seconds):
        return max(0.0, float(total_seconds()))
    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return 0.0


def playback_mode_from_info(playback: Any) -> str:
    if not playback:
        return "order"
    if bool(getattr(playback, "is_shuffle_active", False)):
        return "shuffle"
    repeat = _enum_name(getattr(playback, "auto_repeat_mode", "none"))
    if repeat == "track":
        return "single_loop"
    if repeat == "list":
        return "list_loop"
    return "order"


@dataclass
class SessionSnapshot:
    source: str
    app_id: str
    title: str
    artist: str
    album: str
    status: str  # "playing" | "paused" | "stopped" | "closed" | "unknown"
    mode: str
    mode_supported: bool
    position_seconds: float
    duration_seconds: float
    start_seconds: float
    thumbnail: str
    captured_at: float

    @property
    def is_playing(self) -> bool:
        return self.status == "playing"

    def current_position(self, now: float | None = None) -> float:
        pos = self.position_seconds
        if self.is_playing:
            ref = time.monotonic() if now is None else now
            pos += max(0.0, ref - self.captured_at)
        if self.duration_seconds > 0:
            return min(pos, self.duration_seconds)
        return max(0.0, pos)

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "app_id": self.app_id,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "status": self.status,
            "mode": self.mode,
            "mode_supported": self.mode_supported,
            "position_seconds": self.current_position(),
            "duration_seconds": self.duration_seconds,
            "start_seconds": self.start_seconds,
            "thumbnail": self.thumbnail,
        }


async def _read_thumbnail(thumbnail: Any) -> str:
    if not thumbnail or DataReader is None:
        return ""
    try:
        stream = await asyncio.wait_for(thumbnail.open_read_async(), timeout=1.5)
        size = int(stream.size)
        if not 0 < size <= 2_500_000:
            return ""
        reader = DataReader(stream.get_input_stream_at(0))
        await asyncio.wait_for(reader.load_async(size), timeout=1.5)
        buf = bytearray(size)
        reader.read_bytes(buf)
        reader.close()
        mime = str(getattr(stream, "content_type", "image/jpeg") or "image/jpeg")
        return f"data:{mime};base64,{base64.b64encode(buf).decode('ascii')}"
    except Exception:
        return ""


class SMTCManager:
    """Dedicated single-loop SMTC engine with event subscriptions & priority controls."""

    def __init__(self, on_change: Callable[[], None] | None = None) -> None:
        self._on_change = on_change
        self._lock = threading.Lock()
        self._snapshots: dict[str, SessionSnapshot] = {}
        self._thumb_cache: dict[tuple[str, str, str, str], tuple[float, str]] = {}
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._ready = threading.Event()
        self._stop_event: asyncio.Event | None = None
        self._dirty_event: asyncio.Event | None = None
        self._manager: Any = None
        self._subscribed_ids: set[int] = set()
        self._available = GlobalSystemMediaTransportControlsSessionManager is not None

    @property
    def available(self) -> bool:
        return self._available

    def start(self) -> None:
        if not self._available:
            return
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._ready.clear()
            self._thread = threading.Thread(
                target=self._run_loop,
                name="SMTCManagerLoop",
                daemon=True,
            )
            self._thread.start()
        self._ready.wait(timeout=4.0)

    def stop(self) -> None:
        loop = self._loop
        stop_ev = self._stop_event
        if loop and stop_ev and not loop.is_closed():
            loop.call_soon_threadsafe(stop_ev.set)

    def _run_loop(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        self._stop_event = asyncio.Event()
        self._dirty_event = asyncio.Event()
        self._ready.set()
        try:
            loop.run_until_complete(self._main())
        except Exception:
            pass
        finally:
            try:
                loop.close()
            except Exception:
                pass
            self._loop = None

    def _mark_dirty_threadsafe(self) -> None:
        loop = self._loop
        ev = self._dirty_event
        if loop and ev and not loop.is_closed():
            loop.call_soon_threadsafe(ev.set)

    def _notify_change(self) -> None:
        if self._on_change is not None:
            try:
                self._on_change()
            except Exception:
                pass

    async def _ensure_manager(self) -> Any:
        if self._manager is not None:
            return self._manager
        if GlobalSystemMediaTransportControlsSessionManager is None:
            return None
        try:
            mgr = await asyncio.wait_for(
                GlobalSystemMediaTransportControlsSessionManager.request_async(),
                timeout=3.5,
            )
            try:
                mgr.add_sessions_changed(lambda *_: self._mark_dirty_threadsafe())
            except Exception:
                pass
            self._manager = mgr
            return mgr
        except Exception:
            return None

    def _attach_session_events(self, session: Any) -> None:
        sid = id(session)
        if sid in self._subscribed_ids:
            return
        self._subscribed_ids.add(sid)
        for adder_name in (
            "add_media_properties_changed",
            "add_playback_info_changed",
            "add_timeline_properties_changed",
        ):
            adder = getattr(session, adder_name, None)
            if callable(adder):
                try:
                    adder(lambda *_: self._mark_dirty_threadsafe())
                except Exception:
                    pass

    async def _capture_session(self, session: Any, source: str) -> SessionSnapshot:
        media = None
        playback = None
        timeline = None
        try:
            media = await asyncio.wait_for(session.try_get_media_properties_async(), timeout=2.0)
        except Exception:
            pass
        try:
            playback = session.get_playback_info()
        except Exception:
            pass
        try:
            timeline = session.get_timeline_properties()
        except Exception:
            pass

        app_id = str(getattr(session, "source_app_user_model_id", "") or "")
        title = str(getattr(media, "title", "") or "") if media else ""
        artist = str(getattr(media, "artist", "") or "") if media else ""
        album = str(getattr(media, "album_title", "") or "") if media else ""

        cache_key = (app_id.casefold(), title, artist, album)
        thumbnail = ""
        cached = self._thumb_cache.get(cache_key)
        if cached and time.monotonic() - cached[0] < 900:
            thumbnail = cached[1]
        elif media:
            thumbnail = await _read_thumbnail(getattr(media, "thumbnail", None))
            if thumbnail:
                self._thumb_cache[cache_key] = (time.monotonic(), thumbnail)
                if len(self._thumb_cache) > 24:
                    oldest = min(self._thumb_cache, key=lambda k: self._thumb_cache[k][0])
                    self._thumb_cache.pop(oldest, None)

        start_s = _seconds(getattr(timeline, "start_time", None))
        end_s = _seconds(getattr(timeline, "end_time", None))
        pos_s = _seconds(getattr(timeline, "position", None))
        status = _enum_name(getattr(playback, "playback_status", "unknown"))
        mode = playback_mode_from_info(playback)
        controls = getattr(playback, "controls", None)
        mode_supported = bool(
            getattr(controls, "is_shuffle_enabled", False)
            and getattr(controls, "is_repeat_enabled", False)
        )

        return SessionSnapshot(
            source=source,
            app_id=app_id,
            title=title,
            artist=artist,
            album=album,
            status=status,
            mode=mode,
            mode_supported=mode_supported,
            position_seconds=max(0.0, pos_s - start_s),
            duration_seconds=max(0.0, end_s - start_s),
            start_seconds=start_s,
            thumbnail=thumbnail,
            captured_at=time.monotonic(),
        )

    async def _refresh_all(self) -> bool:
        mgr = await self._ensure_manager()
        if mgr is None:
            return False
        try:
            sessions = list(mgr.get_sessions())
        except Exception:
            self._manager = None
            return False

        fresh: dict[str, SessionSnapshot] = {}
        for session in sessions:
            app_id = str(getattr(session, "source_app_user_model_id", "") or "")
            source = match_source(app_id)
            if not source:
                continue
            self._attach_session_events(session)
            try:
                snap = await asyncio.wait_for(self._capture_session(session, source), timeout=3.0)
            except Exception:
                continue
            # Prefer a playing session if multiple match the same source
            existing = fresh.get(source)
            if existing is None or (snap.is_playing and not existing.is_playing):
                fresh[source] = snap

        changed = self._diff_snapshots(fresh)
        with self._lock:
            self._snapshots = fresh
        return changed

    def _diff_snapshots(self, fresh: dict[str, SessionSnapshot]) -> bool:
        with self._lock:
            old = self._snapshots
            if set(old.keys()) != set(fresh.keys()):
                return True
            for k, new_s in fresh.items():
                old_s = old[k]
                if (
                    old_s.title != new_s.title
                    or old_s.artist != new_s.artist
                    or old_s.album != new_s.album
                    or old_s.status != new_s.status
                    or old_s.mode != new_s.mode
                    or abs(old_s.duration_seconds - new_s.duration_seconds) > 0.5
                    or abs(old_s.current_position() - new_s.position_seconds) > 1.2
                ):
                    return True
        return False

    async def _main(self) -> None:
        assert self._stop_event is not None and self._dirty_event is not None
        await self._refresh_all()
        self._notify_change()

        while not self._stop_event.is_set():
            try:
                # Wait for either an event-driven change or a gentle 1.2s heartbeat
                await asyncio.wait_for(self._dirty_event.wait(), timeout=1.2)
                self._dirty_event.clear()
                # Small coalesce window so bursts of WinRT events merge into one refresh
                await asyncio.sleep(0.06)
                self._dirty_event.clear()
            except asyncio.TimeoutError:
                pass
            if self._stop_event.is_set():
                break
            changed = await self._refresh_all()
            if changed:
                self._notify_change()

    def get_snapshot(self, source: str) -> SessionSnapshot | None:
        with self._lock:
            return self._snapshots.get(source)

    def get_all_snapshots(self) -> dict[str, SessionSnapshot]:
        with self._lock:
            return dict(self._snapshots)

    def detect_active_source(self, preferred: str = "netease") -> str | None:
        with self._lock:
            snaps = dict(self._snapshots)
        for src, snap in snaps.items():
            if snap.is_playing:
                return src
        if preferred in snaps:
            return preferred
        if snaps:
            return next(iter(snaps))
        return None

    async def _execute_control_async(self, source: str, action: str, value: Any = None) -> bool:
        mgr = await self._ensure_manager()
        if mgr is None:
            raise RuntimeError("Windows 媒体会话服务不可用")
        sessions = list(mgr.get_sessions())
        matching = [
            s for s in sessions
            if match_source(str(getattr(s, "source_app_user_model_id", "") or "")) == source
        ]
        if not matching:
            label = "Spotify" if source == "spotify" else "网易云音乐"
            raise RuntimeError(f"未检测到正在运行的 {label} 媒体会话，请先在电脑上打开并播放一次。")
        # Pick playing session first if there are multiple
        session = matching[0]
        for candidate in matching:
            try:
                if _enum_name(getattr(candidate.get_playback_info(), "playback_status", "")) == "playing":
                    session = candidate
                    break
            except Exception:
                continue

        ok = False
        if action == "play_pause":
            ok = bool(await asyncio.wait_for(session.try_toggle_play_pause_async(), timeout=4.0))
        elif action == "play":
            ok = bool(await asyncio.wait_for(session.try_play_async(), timeout=4.0))
        elif action == "pause":
            ok = bool(await asyncio.wait_for(session.try_pause_async(), timeout=4.0))
        elif action == "next":
            ok = bool(await asyncio.wait_for(session.try_skip_next_async(), timeout=4.0))
        elif action == "previous":
            ok = bool(await asyncio.wait_for(session.try_skip_previous_async(), timeout=4.0))
        elif action == "seek":
            position = max(0.0, float(value or 0.0))
            timeline = session.get_timeline_properties()
            start = _seconds(getattr(timeline, "start_time", None))
            ticks = round((start + position) * 10_000_000)
            ok = bool(await asyncio.wait_for(session.try_change_playback_position_async(ticks), timeout=4.0))
        elif action == "mode":
            if MediaPlaybackAutoRepeatMode is None:
                raise RuntimeError("当前环境不支持播放模式控制")
            mode = str(value or "order")
            if mode not in {"order", "list_loop", "single_loop", "shuffle"}:
                raise ValueError(f"不支持的播放模式: {mode}")
            ok = await _apply_smtc_mode(session, source, mode)
        else:
            raise ValueError(f"不支持的控制动作: {action}")

        # Refresh immediately so clients receive updated state within ~100ms
        await asyncio.sleep(0.08)
        await self._refresh_all()
        self._notify_change()
        return ok

    def control(self, source: str, action: str, value: Any = None, timeout: float = 6.0) -> bool:
        """Execute a control command on the dedicated SMTC loop (never fails with busy lock)."""
        if not self._available:
            raise RuntimeError("Windows 媒体控制组件未安装")
        self.start()
        loop = self._loop
        if loop is None or loop.is_closed():
            raise RuntimeError("Windows 媒体控制循环未就绪")
        future: concurrent.futures.Future = asyncio.run_coroutine_threadsafe(
            self._execute_control_async(source, action, value),
            loop,
        )
        try:
            return bool(future.result(timeout=timeout))
        except concurrent.futures.TimeoutError as exc:
            future.cancel()
            raise RuntimeError("播放器响应超时，请稍后重试") from exc

    def force_refresh(self, timeout: float = 3.0) -> None:
        if not self._available:
            return
        self.start()
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        future = asyncio.run_coroutine_threadsafe(self._refresh_all(), loop)
        try:
            future.result(timeout=timeout)
        except Exception:
            pass


async def _apply_smtc_mode(session: Any, source: str, mode: str) -> bool:
    """Apply repeat/shuffle mode cleanly for Spotify vs NetEase (InfLink-rs)."""
    repeat_map = {
        "single_loop": MediaPlaybackAutoRepeatMode.TRACK,
        "list_loop": MediaPlaybackAutoRepeatMode.LIST,
        "order": MediaPlaybackAutoRepeatMode.NONE,
        "shuffle": MediaPlaybackAutoRepeatMode.NONE,
    }
    if source == "spotify":
        # Spotify treats shuffle and repeat independently: turning shuffle off is
        # required when moving from shuffle -> order / list_loop / single_loop!
        if mode == "shuffle":
            r1 = bool(await asyncio.wait_for(session.try_change_shuffle_active_async(True), timeout=4.0))
            return r1
        ok_shuffle = True
        try:
            ok_shuffle = bool(await asyncio.wait_for(session.try_change_shuffle_active_async(False), timeout=4.0))
        except Exception:
            pass
        ok_repeat = bool(
            await asyncio.wait_for(
                session.try_change_auto_repeat_mode_async(repeat_map[mode]),
                timeout=4.0,
            )
        )
        return ok_repeat or ok_shuffle

    # NetEase with InfLink-rs maps each SMTC repeat/shuffle call to an internal mode;
    # sending both back-to-back can race, so send only the authoritative call.
    if mode == "shuffle":
        return bool(await asyncio.wait_for(session.try_change_shuffle_active_async(True), timeout=4.0))
    return bool(
        await asyncio.wait_for(
            session.try_change_auto_repeat_mode_async(repeat_map[mode]),
            timeout=4.0,
        )
    )
