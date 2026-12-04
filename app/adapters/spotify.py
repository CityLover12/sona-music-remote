"""Spotify desktop adapter over Windows SMTC + unified volume & smart lyric enrichment."""

from __future__ import annotations

import threading
import time
from typing import Any

from app.adapters.base import PlayerAdapter
from app.core.covers import CoverProxy
from app.core.lyrics import LyricsService
from app.core.models import Capabilities, PlayerState, TrackInfo, VolumeTarget
from app.core.smtc_manager import SMTCManager
from app.core.volume import VolumeController


class SpotifyAdapter(PlayerAdapter):
    """Controls Spotify desktop playback via SMTC with fixed shuffle/repeat and volume switching."""

    source = "spotify"

    def __init__(
        self,
        smtc: SMTCManager,
        volume: VolumeController,
        covers: CoverProxy,
        lyrics: LyricsService,
    ) -> None:
        self._smtc = smtc
        self._volume = volume
        self._covers = covers
        self._lyrics = lyrics
        self._lock = threading.Lock()
        self._mode_override: tuple[str, float] | None = None

    def _effective_mode(self, reported: str) -> str:
        with self._lock:
            ov = self._mode_override
            if ov:
                mode, ts = ov
                if reported == mode or time.monotonic() - ts > 2.5:
                    self._mode_override = None
                else:
                    return mode
        return reported or "order"

    def get_state(
        self,
        *,
        volume_target: VolumeTarget,
        auto_follow: bool,
        available_sources: list[str],
    ) -> PlayerState:
        now_ms = int(time.time() * 1000)
        vol = self._volume.snapshot("spotify")
        snap = self._smtc.get_snapshot("spotify")

        eff_target: VolumeTarget = volume_target
        if eff_target == "app" and vol.app_percent is None and vol.system_percent is not None:
            eff_target = "system"
        elif eff_target == "system" and vol.system_percent is None and vol.app_percent is not None:
            eff_target = "app"

        active_vol = vol.system_percent if eff_target == "system" else vol.app_percent
        active_muted = vol.system_muted if eff_target == "system" else vol.app_muted

        if snap is None:
            return PlayerState(
                source="spotify",
                auto_follow=auto_follow,
                connected=False,
                limited=True,
                status_message="未检测到 Spotify 桌面端播放会话。请在电脑上打开 Spotify 并播放任意歌曲。",
                volume_target=eff_target,
                volume_percent=active_vol,
                volume_muted=active_muted,
                app_volume_percent=vol.app_percent,
                system_volume_percent=vol.system_percent,
                available_sources=available_sources,
                capabilities=Capabilities(
                    system_volume=vol.system_percent is not None,
                    app_volume=vol.app_percent is not None,
                ),
                server_time_ms=now_ms,
            )

        title = snap.title or "Spotify"
        artist = snap.artist or ""
        lyrics, meta, lyrics_loading = self._lyrics.get_for_session(title, artist)
        dur = snap.duration_seconds or float(meta.get("duration_seconds") or 0.0)
        pos = snap.current_position()

        current = TrackInfo(
            id=meta.get("id") or "",
            title=title,
            artists=[artist] if artist else list(meta.get("artists") or []),
            album=snap.album or str(meta.get("album") or ""),
            cover_url=self._covers.register(snap.thumbnail or str(meta.get("cover_url") or "")),
            duration_seconds=dur,
            position_seconds=min(pos, dur) if dur > 0 else pos,
            playing=snap.is_playing,
            liked=False,
        )

        return PlayerState(
            source="spotify",
            auto_follow=auto_follow,
            connected=True,
            limited=False,
            status_message="已连接 Spotify 桌面端",
            current=current,
            queue=[],
            mode=self._effective_mode(snap.mode),
            volume_target=eff_target,
            volume_percent=active_vol,
            volume_muted=active_muted,
            app_volume_percent=vol.app_percent,
            system_volume_percent=vol.system_percent,
            lyrics=lyrics,
            lyrics_loading=lyrics_loading,
            available_sources=available_sources,
            capabilities=Capabilities(
                play_pause=True,
                skip=True,
                seek=True,
                mode=snap.mode_supported,
                queue=False,
                point_play=False,
                like=False,
                search=False,
                library=False,
                system_volume=vol.system_percent is not None,
                app_volume=vol.app_percent is not None,
                desktop_lyrics=False,
            ),
            server_time_ms=now_ms,
        )

    def control(self, action: str, value: Any = None, volume_target: VolumeTarget = "system") -> dict[str, Any]:
        if action in {"play_pause", "play", "pause", "next", "previous", "seek"}:
            ok = self._smtc.control("spotify", action, value)
            if not ok:
                raise RuntimeError("Spotify 未响应此控制请求")
            return {"success": True, "action": action}

        if action == "mode":
            mode = str(value or "order")
            if mode not in {"order", "list_loop", "single_loop", "shuffle"}:
                raise ValueError(f"无效的播放模式：{mode}")
            ok = self._smtc.control("spotify", "mode", mode)
            if not ok:
                raise RuntimeError("Spotify 桌面端未接受此播放模式")
            with self._lock:
                self._mode_override = (mode, time.monotonic())
            return {"success": True, "mode": mode}

        if action == "volume":
            percent = max(0, min(100, int(value)))
            if volume_target == "app":
                applied = self._volume.set_app_volume("spotify", percent)
                if applied is not None:
                    return {"success": True, "volume_percent": applied, "target": "app"}
            applied = self._volume.set_system_volume(percent)
            if applied is None:
                raise RuntimeError("无法调整音量")
            return {"success": True, "volume_percent": applied, "target": "system"}

        if action == "mute":
            muted = bool(value)
            if volume_target == "app":
                res = self._volume.set_app_mute("spotify", muted)
                if res is not None:
                    return {"success": True, "muted": res, "target": "app"}
            res = self._volume.set_system_mute(muted)
            if res is None:
                raise RuntimeError("无法切换静音状态")
            return {"success": True, "muted": res, "target": "system"}

        raise ValueError(f"Spotify 不支持此操作：{action}")
