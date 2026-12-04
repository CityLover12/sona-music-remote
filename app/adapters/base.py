"""Abstract player adapter contract."""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from app.core.models import PlayerSource, PlayerState, VolumeTarget


class PlayerAdapter(ABC):
    source: PlayerSource

    @abstractmethod
    def get_state(
        self,
        *,
        volume_target: VolumeTarget,
        auto_follow: bool,
        available_sources: list[str],
    ) -> PlayerState:
        """Build a fresh PlayerState snapshot."""

    @abstractmethod
    def control(self, action: str, value: Any = None, volume_target: VolumeTarget = "system") -> dict[str, Any]:
        """Execute playback/mode/volume/mute control."""
