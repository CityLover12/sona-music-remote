"""FastAPI + WebSocket real-time hub for PulseRemote LAN Music Remote."""

from __future__ import annotations

import argparse
import asyncio
import mimetypes
import threading
import time
import webbrowser
from contextlib import asynccontextmanager
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from app import __version__
from app.adapters.netease import NetEaseAdapter
from app.adapters.spotify import SpotifyAdapter
from app.config import (
    DEFAULT_HOST,
    DEFAULT_PORT,
    ROOT_DIR,
    WEB_DIR,
    discover_lan_endpoints,
    make_qr_svg,
)
from app.core.covers import CoverProxy
from app.core.models import PlayerSource, PlayerState, VolumeTarget
from app.core.smtc_manager import SMTCManager
from app.core.volume import VolumeController


class SourceRequest(BaseModel):
    source: PlayerSource | None = None
    auto_follow: bool | None = None


class SettingsRequest(BaseModel):
    auto_follow: bool | None = None
    volume_target: VolumeTarget | None = None


class ControlRequest(BaseModel):
    action: str
    value: Any = None
    target: VolumeTarget | None = None


class PlayRequest(BaseModel):
    kind: Literal["song", "playlist"] = "song"
    id: int = Field(gt=0)
    mode: Literal["insert", "next", "replace"] = "insert"
    start_id: int = 0


class QueueRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=1000)
    start_id: int = 0


class LikeRequest(BaseModel):
    id: int = Field(gt=0)
    liked: bool = True


class RemoteHub:
    """Central state coordinator + real-time WebSocket broadcaster."""

    def __init__(
        self,
        *,
        port: int = DEFAULT_PORT,
        smtc: SMTCManager | None = None,
        volume: VolumeController | None = None,
        covers: CoverProxy | None = None,
        netease: NetEaseAdapter | None = None,
        spotify: SpotifyAdapter | None = None,
    ) -> None:
        self.port = port
        self._lock = threading.Lock()
        self.active_source: PlayerSource = "netease"
        self.auto_follow: bool = True
        self.volume_target: VolumeTarget = "system"

        self.covers = covers or CoverProxy()
        self.volume = volume or VolumeController()
        self.smtc = smtc or SMTCManager(on_change=self.schedule_broadcast)
        self.netease = netease or NetEaseAdapter(
            self.smtc, self.volume, self.covers, on_change=self.schedule_broadcast
        )
        self.spotify = spotify or SpotifyAdapter(
            self.smtc, self.volume, self.covers, self.netease.lyrics
        )

        self._loop: asyncio.AbstractEventLoop | None = None
        self._ws_clients: set[WebSocket] = set()
        self._broadcast_event: asyncio.Event | None = None
        self._broadcaster_task: asyncio.Task | None = None
        self._last_state: tuple[float, dict[str, Any]] | None = None
        self._endpoints_cache: tuple[float, list[dict[str, Any]]] | None = None

    def start_background(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop
        self._broadcast_event = asyncio.Event()
        self.volume.start()
        self.smtc.start()
        self._broadcaster_task = loop.create_task(self._broadcast_loop())

    async def stop_background(self) -> None:
        if self._broadcaster_task:
            self._broadcaster_task.cancel()
            try:
                await self._broadcaster_task
            except asyncio.CancelledError:
                pass
            self._broadcaster_task = None
        self.netease.cdp.close()
        self.smtc.stop()
        self.volume.stop()

    def invalidate_state(self) -> None:
        with self._lock:
            self._last_state = None

    def schedule_broadcast(self) -> None:
        self.invalidate_state()
        loop = self._loop
        ev = self._broadcast_event
        if loop and ev and not loop.is_closed():
            loop.call_soon_threadsafe(ev.set)

    def _resolve_source(self) -> tuple[PlayerSource, list[str]]:
        snaps = self.smtc.get_all_snapshots()
        available: list[str] = []
        if "netease" in snaps or self.netease.is_running() or self.netease.cdp.is_ready():
            available.append("netease")
        if "spotify" in snaps:
            available.append("spotify")

        with self._lock:
            current_src = self.active_source
            follow = self.auto_follow

        if follow:
            detected = self.smtc.detect_active_source(preferred=current_src)
            if detected in ("netease", "spotify") and detected != current_src:
                with self._lock:
                    self.active_source = detected  # type: ignore[assignment]
                current_src = detected  # type: ignore[assignment]

        return current_src, available

    def get_state_dict(self, *, fresh: bool = False) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            if not fresh and self._last_state and now - self._last_state[0] < 0.25:
                return self._last_state[1]
            vol_target = self.volume_target
            follow = self.auto_follow

        source, available = self._resolve_source()
        adapter = self.spotify if source == "spotify" else self.netease
        state: PlayerState = adapter.get_state(
            volume_target=vol_target,
            auto_follow=follow,
            available_sources=available,
        )
        payload = state.to_dict()
        with self._lock:
            self._last_state = (time.monotonic(), payload)
        return payload

    def get_endpoints(self, refresh: bool = False) -> list[dict[str, Any]]:
        now = time.monotonic()
        with self._lock:
            if not refresh and self._endpoints_cache and now - self._endpoints_cache[0] < 15.0:
                return list(self._endpoints_cache[1])
        eps = [ep.to_dict() for ep in discover_lan_endpoints(self.port)]
        with self._lock:
            self._endpoints_cache = (time.monotonic(), eps)
        return eps

    def get_info(self, refresh: bool = False) -> dict[str, Any]:
        endpoints = self.get_endpoints(refresh=refresh)
        primary_url = endpoints[0]["url"] if endpoints else f"http://127.0.0.1:{self.port}"
        source, available = self._resolve_source()
        with self._lock:
            follow = self.auto_follow
            vol_target = self.volume_target
        apk_path = ROOT_DIR / "android" / "dist" / "SONA-2.0.apk"
        return {
            "name": "SONA",
            "version": __version__,
            "port": self.port,
            "source": source,
            "auto_follow": follow,
            "volume_target": vol_target,
            "available_sources": available,
            "endpoints": endpoints,
            "primary_url": primary_url,
            "qr_svg": make_qr_svg(primary_url),
            "smtc_available": self.smtc.available,
            "apk_available": apk_path.is_file(),
            "apk_url": "/api/apk" if apk_path.is_file() else "",
        }

    def set_source(self, source: PlayerSource | None, auto_follow: bool | None = None) -> dict[str, Any]:
        with self._lock:
            if source is not None:
                self.active_source = source
                # Manually picking a source turns off auto-follow unless explicitly enabled
                if auto_follow is None:
                    self.auto_follow = False
            if auto_follow is not None:
                self.auto_follow = bool(auto_follow)
            res = {"success": True, "source": self.active_source, "auto_follow": self.auto_follow}
        self.schedule_broadcast()
        return res

    def set_settings(self, auto_follow: bool | None = None, volume_target: VolumeTarget | None = None) -> dict[str, Any]:
        with self._lock:
            if auto_follow is not None:
                self.auto_follow = bool(auto_follow)
            if volume_target is not None:
                self.volume_target = volume_target
            res = {
                "success": True,
                "auto_follow": self.auto_follow,
                "volume_target": self.volume_target,
            }
        self.schedule_broadcast()
        return res

    def control(self, action: str, value: Any = None, target: VolumeTarget | None = None) -> dict[str, Any]:
        source, _ = self._resolve_source()
        with self._lock:
            vol_target = target or self.volume_target
        adapter = self.spotify if source == "spotify" else self.netease
        res = adapter.control(action, value=value, volume_target=vol_target)
        self.schedule_broadcast()
        return res

    async def register_ws(self, ws: WebSocket) -> None:
        await ws.accept()
        self._ws_clients.add(ws)
        try:
            state = await asyncio.to_thread(self.get_state_dict, fresh=True)
            await ws.send_json({"type": "state", "data": state})
        except Exception:
            self._ws_clients.discard(ws)

    def unregister_ws(self, ws: WebSocket) -> None:
        self._ws_clients.discard(ws)

    async def _broadcast_loop(self) -> None:
        assert self._broadcast_event is not None
        while True:
            try:
                timeout = 1.5 if self._ws_clients else 5.0
                try:
                    await asyncio.wait_for(self._broadcast_event.wait(), timeout=timeout)
                    self._broadcast_event.clear()
                    # Short coalesce window so rapid bursts (e.g., slider drag) merge cleanly
                    await asyncio.sleep(0.05)
                    self._broadcast_event.clear()
                except asyncio.TimeoutError:
                    pass

                if not self._ws_clients:
                    continue

                state = await asyncio.to_thread(self.get_state_dict, fresh=True)
                message = {"type": "state", "data": state}
                dead: list[WebSocket] = []
                for ws in list(self._ws_clients):
                    try:
                        await ws.send_json(message)
                    except Exception:
                        dead.append(ws)
                for ws in dead:
                    self._ws_clients.discard(ws)
            except asyncio.CancelledError:
                raise
            except Exception:
                await asyncio.sleep(0.5)


def _http_error(exc: Exception) -> HTTPException:
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, (RuntimeError, FileNotFoundError)):
        return HTTPException(status_code=503, detail=str(exc))
    return HTTPException(status_code=500, detail=str(exc) or "请求处理失败")


def create_app(hub: RemoteHub | None = None, *, port: int = DEFAULT_PORT) -> FastAPI:
    remote_hub = hub or RemoteHub(port=port)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        loop = asyncio.get_running_loop()
        remote_hub.start_background(loop)
        try:
            yield
        finally:
            await remote_hub.stop_background()

    app = FastAPI(title="PulseRemote LAN Music Remote", version=__version__, lifespan=lifespan)
    app.state.hub = remote_hub

    @app.get("/api/info")
    async def api_info(refresh: int = Query(default=0)):
        return await asyncio.to_thread(remote_hub.get_info, refresh == 1)

    @app.get("/api/qr")
    async def api_qr(url: str = Query(default="")):
        target = url.strip()
        if not target:
            info = await asyncio.to_thread(remote_hub.get_info, False)
            target = info["primary_url"]
        svg = make_qr_svg(target)
        return Response(content=svg, media_type="image/svg+xml", headers={"Cache-Control": "no-store"})

    @app.get("/api/state")
    async def api_state(fresh: int = Query(default=0)):
        try:
            return await asyncio.to_thread(remote_hub.get_state_dict, fresh=fresh == 1)
        except Exception as exc:
            raise _http_error(exc)

    @app.post("/api/source")
    async def api_source(body: SourceRequest):
        return remote_hub.set_source(body.source, body.auto_follow)

    @app.post("/api/settings")
    async def api_settings(body: SettingsRequest):
        return remote_hub.set_settings(body.auto_follow, body.volume_target)

    @app.post("/api/control")
    async def api_control(body: ControlRequest):
        try:
            return await asyncio.to_thread(remote_hub.control, body.action, body.value, body.target)
        except Exception as exc:
            raise _http_error(exc)

    @app.get("/api/search")
    async def api_search(
        q: str = Query(default=""),
        kind: Literal["all", "song", "playlist"] = Query(default="all"),
    ):
        text = q.strip()
        if remote_hub.active_source == "spotify":
            return JSONResponse(
                status_code=501,
                content={"error": "Spotify 曲库搜索需要 Web API 授权；可切换到网易云音乐搜索点播，或直接遥控 Spotify 正在播放的内容。"},
            )
        if not text:
            return {"query": "", "kind": kind, "matches": [], "playlists": []}
        if len(text) > 100:
            raise HTTPException(status_code=400, detail="搜索词不能超过 100 个字符")
        try:
            if kind == "all":
                songs = await asyncio.to_thread(remote_hub.netease.search, text, "song", 12)
                try:
                    playlists = await asyncio.to_thread(remote_hub.netease.search, text, "playlist", 8)
                except Exception:
                    playlists = []
                return {"query": text, "kind": "all", "matches": songs, "playlists": playlists}
            items = await asyncio.to_thread(remote_hub.netease.search, text, kind, 12)
            return {"query": text, "kind": kind, "matches": items}
        except Exception as exc:
            raise _http_error(exc)

    @app.post("/api/play")
    async def api_play(body: PlayRequest):
        if remote_hub.active_source != "netease":
            raise HTTPException(status_code=501, detail="Spotify 桌面端暂不支持远程指定点歌，请切换到网易云音乐。")
        try:
            if body.kind == "playlist":
                return await asyncio.to_thread(remote_hub.netease.play_playlist, body.id, body.start_id)
            return await asyncio.to_thread(remote_hub.netease.play_song, body.id, body.mode)
        except Exception as exc:
            raise _http_error(exc)

    @app.post("/api/queue")
    async def api_queue(body: QueueRequest):
        if remote_hub.active_source != "netease":
            raise HTTPException(status_code=501, detail="Spotify 桌面端暂不支持远程修改播放队列。")
        try:
            return await asyncio.to_thread(remote_hub.netease.replay_queue, body.ids, body.start_id)
        except Exception as exc:
            raise _http_error(exc)

    @app.post("/api/like")
    async def api_like(body: LikeRequest):
        if remote_hub.active_source != "netease":
            raise HTTPException(status_code=501, detail="Spotify 喜欢操作需要 Spotify Web API 授权。")
        try:
            return await asyncio.to_thread(remote_hub.netease.set_liked, body.id, body.liked)
        except Exception as exc:
            raise _http_error(exc)

    @app.get("/api/library")
    async def api_library(refresh: int = Query(default=0)):
        return await asyncio.to_thread(remote_hub.netease.get_library, refresh == 1)

    @app.get("/api/library/playlist")
    async def api_library_playlist(id: int = Query(gt=0)):
        try:
            return await asyncio.to_thread(remote_hub.netease.get_playlist_detail, id)
        except Exception as exc:
            raise _http_error(exc)

    @app.get("/api/apk")
    async def api_apk():
        apk_path = ROOT_DIR / "android" / "dist" / "SONA-2.0.apk"
        if not apk_path.is_file():
            raise HTTPException(status_code=404, detail="APK 尚未构建")
        return FileResponse(
            apk_path,
            media_type="application/vnd.android.package-archive",
            filename="SONA-2.0.apk",
            headers={"Cache-Control": "no-cache"},
        )

    @app.get("/covers/{digest}")
    async def api_cover(digest: str):
        image = await asyncio.to_thread(remote_hub.covers.fetch, digest)
        if not image:
            raise HTTPException(status_code=404, detail="Cover not found")
        mime, data = image
        return Response(content=data, media_type=mime, headers={"Cache-Control": "public, max-age=86400"})

    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket):
        await remote_hub.register_ws(ws)
        try:
            while True:
                msg = await ws.receive_json()
                mtype = msg.get("type") if isinstance(msg, dict) else ""
                if mtype == "ping":
                    await ws.send_json({"type": "pong", "t": int(time.time() * 1000)})
                elif mtype == "refresh":
                    state = await asyncio.to_thread(remote_hub.get_state_dict, fresh=True)
                    await ws.send_json({"type": "state", "data": state})
        except WebSocketDisconnect:
            pass
        except Exception:
            pass
        finally:
            remote_hub.unregister_ws(ws)

    def _serve_dir(base_dir, full_path: str):
        rel = "index.html" if not full_path or full_path == "/" else full_path.lstrip("/")
        root_resolved = base_dir.resolve()
        candidate = (root_resolved / rel).resolve()
        if root_resolved not in candidate.parents and candidate != root_resolved:
            raise HTTPException(status_code=404, detail="Not found")
        if not candidate.is_file():
            raise HTTPException(status_code=404, detail="Not found")
        media_type, _ = mimetypes.guess_type(candidate.name)
        if candidate.suffix == ".webmanifest":
            media_type = "application/manifest+json"
        elif candidate.suffix == ".js":
            media_type = "application/javascript; charset=utf-8"
        elif candidate.suffix == ".css":
            media_type = "text/css; charset=utf-8"
        return FileResponse(
            candidate,
            media_type=media_type,
            headers={
                "Cache-Control": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )

    v1_dir = ROOT_DIR / "web_v1"

    @app.get("/v1")
    async def redirect_v1():
        return RedirectResponse(url="/v1/")

    @app.get("/v1/{full_path:path}")
    async def serve_v1(full_path: str):
        return _serve_dir(v1_dir, full_path)

    # Static frontend serving with safe path resolution & no stale cache
    @app.get("/{full_path:path}")
    async def serve_frontend(full_path: str):
        return _serve_dir(WEB_DIR, full_path)

    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="PulseRemote — LAN music remote for NetEase & Spotify")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind interface (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"HTTP port (default: {DEFAULT_PORT})")
    parser.add_argument("--tray", action="store_true", help="Run with Windows system tray icon")
    parser.add_argument("--no-browser", action="store_true", help="Do not auto-open browser on startup")
    args = parser.parse_args()

    if args.tray:
        from app.tray import run_with_tray

        run_with_tray(host=args.host, port=args.port, open_browser=not args.no_browser)
        return

    import uvicorn

    endpoints = discover_lan_endpoints(args.port)
    print(f"\nPulseRemote v{__version__} 局域网音乐遥控已启动")
    print(f"本机控制台：http://127.0.0.1:{args.port}")
    for ep in endpoints:
        tag = " [推荐 Wi-Fi/局域网]" if ep.primary else ""
        print(f"手机访问 ({ep.label})：{ep.url}{tag}")
    print("提示：打开本机页面右上角可随时显示扫码连接二维码。按 Ctrl+C 停止服务。\n")

    if not args.no_browser:
        threading.Timer(0.9, lambda: webbrowser.open(f"http://127.0.0.1:{args.port}/?qr=1")).start()

    fastapi_app = create_app(port=args.port)
    uvicorn.run(fastapi_app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
