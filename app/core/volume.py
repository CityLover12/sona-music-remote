"""Thread-safe Windows Core Audio volume controller (system master + per-app).

Runs all COM operations on a single dedicated STA worker thread so pycaw / comtypes
never collide across FastAPI worker threads or leak COM apartments.
"""

from __future__ import annotations

import concurrent.futures
import queue
import threading
from dataclasses import dataclass
from typing import Any, Callable

try:
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume
except Exception:  # pragma: no cover
    AudioUtilities = None
    IAudioEndpointVolume = None


_APP_PROCESS_NAMES: dict[str, set[str]] = {
    "spotify": {"spotify.exe", "spotifylauncher.exe"},
    "netease": {"cloudmusic.exe", "neteasecloudmusic.exe"},
}


@dataclass(frozen=True)
class VolumeSnapshot:
    system_percent: int | None
    system_muted: bool
    app_percent: int | None
    app_muted: bool


class VolumeController:
    """Dedicated-thread Windows volume engine for master and per-app audio."""

    def __init__(self) -> None:
        self._tasks: queue.Queue[tuple[Callable[[], Any], concurrent.futures.Future] | None] = queue.Queue()
        self._thread: threading.Thread | None = None
        self._started = False
        self._lock = threading.Lock()
        self._endpoint: Any = None

    def start(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
            self._thread = threading.Thread(
                target=self._worker_loop,
                name="VolumeCOMWorker",
                daemon=True,
            )
            self._thread.start()

    def stop(self) -> None:
        with self._lock:
            if not self._started:
                return
            self._started = False
            self._tasks.put(None)

    def _worker_loop(self) -> None:
        com_initialized = False
        try:
            try:
                import comtypes
                comtypes.CoInitialize()
                com_initialized = True
            except Exception:
                pass

            while True:
                item = self._tasks.get()
                if item is None:
                    break
                fn, fut = item
                if fut.cancelled():
                    continue
                try:
                    fut.set_result(fn())
                except Exception as exc:
                    fut.set_exception(exc)
        finally:
            self._endpoint = None
            if com_initialized:
                try:
                    import comtypes
                    comtypes.CoUninitialize()
                except Exception:
                    pass

    def _run(self, fn: Callable[[], Any], timeout: float = 2.5) -> Any:
        if AudioUtilities is None:
            return None
        self.start()
        fut: concurrent.futures.Future = concurrent.futures.Future()
        self._tasks.put((fn, fut))
        try:
            return fut.result(timeout=timeout)
        except Exception:
            return None

    def _get_master_endpoint(self) -> Any:
        if AudioUtilities is None:
            return None
        if self._endpoint is not None:
            return self._endpoint
        try:
            speakers = AudioUtilities.GetSpeakers()
            if speakers is None:
                return None
            # Newer pycaw exposes .EndpointVolume directly; older uses .Activate
            endpoint = getattr(speakers, "EndpointVolume", None)
            if endpoint is None and hasattr(speakers, "Activate") and IAudioEndpointVolume is not None:
                from ctypes import POINTER, cast
                from comtypes import CLSCTX_ALL

                interface = speakers.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None)
                endpoint = cast(interface, POINTER(IAudioEndpointVolume))
            self._endpoint = endpoint
            return endpoint
        except Exception:
            self._endpoint = None
            return None

    def _read_system(self) -> tuple[int | None, bool]:
        endpoint = self._get_master_endpoint()
        if endpoint is None:
            return None, False
        try:
            percent = int(round(float(endpoint.GetMasterVolumeLevelScalar()) * 100))
            muted = bool(endpoint.GetMute())
            return max(0, min(100, percent)), muted
        except Exception:
            # Output audio device might have changed (e.g., headphones plugged in)
            self._endpoint = None
            endpoint = self._get_master_endpoint()
            if endpoint is None:
                return None, False
            try:
                percent = int(round(float(endpoint.GetMasterVolumeLevelScalar()) * 100))
                muted = bool(endpoint.GetMute())
                return max(0, min(100, percent)), muted
            except Exception:
                return None, False

    def _find_app_volume_interface(self, source: str) -> Any:
        if AudioUtilities is None:
            return None
        targets = _APP_PROCESS_NAMES.get(source, set())
        if not targets:
            return None
        try:
            for session in AudioUtilities.GetAllSessions():
                proc = getattr(session, "Process", None)
                if not proc:
                    continue
                try:
                    if proc.name().casefold() in targets:
                        return session.SimpleAudioVolume
                except Exception:
                    continue
        except Exception:
            return None
        return None

    def snapshot(self, source: str) -> VolumeSnapshot:
        def _op() -> VolumeSnapshot:
            sys_pct, sys_muted = self._read_system()
            app_pct: int | None = None
            app_muted = False
            app_vol = self._find_app_volume_interface(source)
            if app_vol is not None:
                try:
                    app_pct = max(0, min(100, int(round(float(app_vol.GetMasterVolume()) * 100))))
                    app_muted = bool(app_vol.GetMute())
                except Exception:
                    app_pct = None
            return VolumeSnapshot(
                system_percent=sys_pct,
                system_muted=sys_muted,
                app_percent=app_pct,
                app_muted=app_muted,
            )

        res = self._run(_op)
        if isinstance(res, VolumeSnapshot):
            return res
        return VolumeSnapshot(None, False, None, False)

    def set_system_volume(self, percent: int) -> int | None:
        clamped = max(0, min(100, int(percent)))

        def _op() -> int | None:
            endpoint = self._get_master_endpoint()
            if endpoint is None:
                return None
            try:
                if clamped > 0 and bool(endpoint.GetMute()):
                    endpoint.SetMute(0, None)
                endpoint.SetMasterVolumeLevelScalar(clamped / 100.0, None)
                return int(round(float(endpoint.GetMasterVolumeLevelScalar()) * 100))
            except Exception:
                self._endpoint = None
                return None

        return self._run(_op)

    def set_system_mute(self, muted: bool) -> bool | None:
        def _op() -> bool | None:
            endpoint = self._get_master_endpoint()
            if endpoint is None:
                return None
            try:
                endpoint.SetMute(1 if muted else 0, None)
                return bool(endpoint.GetMute())
            except Exception:
                self._endpoint = None
                return None

        return self._run(_op)

    def set_app_volume(self, source: str, percent: int) -> int | None:
        clamped = max(0, min(100, int(percent)))

        def _op() -> int | None:
            app_vol = self._find_app_volume_interface(source)
            if app_vol is None:
                return None
            try:
                if clamped > 0 and bool(app_vol.GetMute()):
                    app_vol.SetMute(0, None)
                app_vol.SetMasterVolume(clamped / 100.0, None)
                return int(round(float(app_vol.GetMasterVolume()) * 100))
            except Exception:
                return None

        return self._run(_op)

    def set_app_mute(self, source: str, muted: bool) -> bool | None:
        def _op() -> bool | None:
            app_vol = self._find_app_volume_interface(source)
            if app_vol is None:
                return None
            try:
                app_vol.SetMute(1 if muted else 0, None)
                return bool(app_vol.GetMute())
            except Exception:
                return None

        return self._run(_op)
