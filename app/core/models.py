"""Unified strongly-typed domain models shared across adapters and API."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal

PlayerSource = Literal["netease", "spotify"]
PlayMode = Literal["order", "list_loop", "single_loop", "shuffle"]
VolumeTarget = Literal["system", "app"]


@dataclass
class TrackInfo:
    id: int | str = ""
    title: str = ""
    artists: list[str] = field(default_factory=list)
    album: str = ""
    cover_url: str = ""
    duration_seconds: float = 0.0
    position_seconds: float = 0.0
    playing: bool = False
    liked: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class QueueItem:
    id: int | str
    name: str
    artists: list[str] = field(default_factory=list)
    album: str = ""
    cover_url: str = ""
    duration_seconds: float = 0.0
    liked: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class LyricLine:
    time_ms: int
    text: str
    translation: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Capabilities:
    play_pause: bool = False
    skip: bool = False
    seek: bool = False
    mode: bool = False
    queue: bool = False
    point_play: bool = False
    like: bool = False
    search: bool = False
    library: bool = False
    system_volume: bool = False
    app_volume: bool = False
    desktop_lyrics: bool = False

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class PlayerState:
    source: PlayerSource
    auto_follow: bool = True
    connected: bool = False
    limited: bool = False
    status_message: str = ""
    current: TrackInfo | None = None
    queue: list[QueueItem] = field(default_factory=list)
    mode: str = "order"
    volume_target: VolumeTarget = "system"
    volume_percent: int | None = None
    volume_muted: bool = False
    app_volume_percent: int | None = None
    system_volume_percent: int | None = None
    desktop_lyrics_visible: bool = False
    lyrics: list[LyricLine] = field(default_factory=list)
    lyrics_loading: bool = False
    available_sources: list[str] = field(default_factory=list)
    capabilities: Capabilities = field(default_factory=Capabilities)
    server_time_ms: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "auto_follow": self.auto_follow,
            "connected": self.connected,
            "limited": self.limited,
            "status_message": self.status_message,
            "current": self.current.to_dict() if self.current else None,
            "queue": [item.to_dict() for item in self.queue],
            "mode": self.mode,
            "volume_target": self.volume_target,
            "volume_percent": self.volume_percent,
            "volume_muted": self.volume_muted,
            "app_volume_percent": self.app_volume_percent,
            "system_volume_percent": self.system_volume_percent,
            "desktop_lyrics_visible": self.desktop_lyrics_visible,
            "lyrics": [line.to_dict() for line in self.lyrics],
            "lyrics_loading": self.lyrics_loading,
            "available_sources": list(self.available_sources),
            "capabilities": self.capabilities.to_dict(),
            "server_time_ms": self.server_time_ms,
        }
