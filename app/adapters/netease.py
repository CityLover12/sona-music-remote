"""NetEase Cloud Music adapter with persistent loopback CDP, safe non-destructive play,
in-memory DPAPI cookie reader, v6 full playlists, and SMTC fallback.

Safety guarantees:
- NEVER launches or restarts cloudmusic.exe.
- NEVER invokes orpheus:// shell protocol (prevents BetterNCM / InfLink-rs multi-instance crashes).
- Loopback CDP (127.0.0.1:9223) only; gracefully degrades to Windows SMTC when unavailable.
"""

from __future__ import annotations

import base64
import ctypes
import json
import os
import sqlite3
import sys
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Literal

import psutil
import websocket
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.adapters.base import PlayerAdapter
from app.config import DEFAULT_CDP_PORT
from app.core.covers import CoverProxy
from app.core.lyrics import LyricsService
from app.core.models import Capabilities, PlayerState, QueueItem, TrackInfo, VolumeTarget
from app.core.smtc_manager import SMTCManager
from app.core.volume import VolumeController

SEARCH_ENDPOINT = "https://music.163.com/api/search/get"
SONG_DETAIL_ENDPOINT = "https://music.163.com/api/song/detail"

PLAY_MODES = {
    "order": "playOrder",
    "list_loop": "playCycle",
    "single_loop": "playOneCycle",
    "shuffle": "playRandom",
}
INVERSE_PLAY_MODES = {v: k for k, v in PLAY_MODES.items()}

_LOCAL_URL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_ENSURE_HANDLE_JS = (
    "if(!window.__ncm_handle||typeof window.__ncm_handle.getStore!=='function'){"
    "if(!window.__gpt_cm_require__&&typeof webpackJsonp!=='undefined'){"
    "webpackJsonp.push([[987660],{987660:function(m,e,r){window.__gpt_cm_require__=r;}},[[987660]]]);"
    "}"
    "var req=window.__gpt_cm_require__;"
    "if(typeof req!=='function'){throw new Error('NetEase webpack runtime unavailable');}"
    "var h=null,c=req.c||{},ids=Object.keys(c);"
    "for(var i=0;i<ids.length&&!h;i++){"
    "var mod=c[ids[i]];if(!mod||!mod.exports)continue;"
    "try{var ks=Object.keys(mod.exports);"
    "for(var j=0;j<ks.length;j++){var v=mod.exports[ks[j]];"
    "if(v&&typeof v.getStore==='function'&&typeof v.getDispatch==='function'){h=v;break;}}"
    "}catch(_){}}"
    "if(!h){try{var leg=req(12);if(leg&&leg.a&&typeof leg.a.getStore==='function'){h=leg.a;}}catch(_){}}"
    "if(!h){throw new Error('NetEase player store handle not found');}"
    "window.__ncm_handle=h;}"
)


def parse_netease_playing_flag(raw_status: Any) -> bool:
    """In NetEase 3.1.40, playingState 2=playing and 1=paused."""
    return str(raw_status or "").casefold() in {"playing", "play", "2"}


def _dpapi_unprotect(data: bytes) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("Windows DPAPI is only available on Windows")
    from ctypes import wintypes

    class DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_byte))]

    in_buf = ctypes.create_string_buffer(data)
    in_blob = DataBlob(len(data), ctypes.cast(in_buf, ctypes.POINTER(ctypes.c_byte)))
    out_blob = DataBlob()
    desc = ctypes.c_wchar_p()
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(DataBlob), ctypes.POINTER(ctypes.c_wchar_p), ctypes.POINTER(DataBlob),
        ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob),
    ]
    crypt32.CryptUnprotectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    if not crypt32.CryptUnprotectData(
        ctypes.byref(in_blob), ctypes.byref(desc), None, None, None, 0, ctypes.byref(out_blob)
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        if desc:
            kernel32.LocalFree(ctypes.cast(desc, ctypes.c_void_p))
        kernel32.LocalFree(ctypes.cast(out_blob.pbData, ctypes.c_void_p))


class PersistentCDPClient:
    """Maintains a single reusable loopback WebSocket to NetEase's Chromium debugger."""

    def __init__(self, port: int = DEFAULT_CDP_PORT) -> None:
        self._port = int(os.environ.get("CLOUDMUSIC_CDP_PORT", str(port)))
        self._lock = threading.Lock()
        self._ws: websocket.WebSocket | None = None
        self._ws_url: str = ""
        self._msg_id = 0
        self._last_probe_at = 0.0
        self._last_probe_ok = False

    def _discover_ws_url(self) -> str:
        endpoint = f"http://127.0.0.1:{self._port}/json"
        try:
            with _LOCAL_URL_OPENER.open(endpoint, timeout=0.6) as resp:
                targets = json.load(resp)
        except Exception as exc:
            raise RuntimeError(
                f"未检测到网易云本地调试通道（127.0.0.1:{self._port}）。"
                "基础播放/进度/音量仍可用；点歌与完整队列需要以调试参数启动网易云。"
            ) from exc
        for target in targets:
            if target.get("type") == "page" and str(target.get("url", "")).startswith("orpheus://"):
                ws_url = str(target.get("webSocketDebuggerUrl") or "")
                if ws_url:
                    return ws_url
        raise RuntimeError("未找到网易云主界面调试目标")

    def is_ready(self, refresh: bool = False) -> bool:
        now = time.monotonic()
        with self._lock:
            if self._ws is not None and self._ws.connected:
                return True
            if not refresh and now - self._last_probe_at < 3.0:
                return self._last_probe_ok
        try:
            self._discover_ws_url()
            ok = True
        except RuntimeError:
            ok = False
        with self._lock:
            self._last_probe_at = time.monotonic()
            self._last_probe_ok = ok
        return ok

    def close(self) -> None:
        with self._lock:
            self._close_locked()

    def _close_locked(self) -> None:
        if self._ws is not None:
            try:
                self._ws.close()
            except Exception:
                pass
            self._ws = None
            self._ws_url = ""

    def evaluate(self, expression: str, *, await_promise: bool = False, timeout: float = 12.0) -> Any:
        with self._lock:
            last_error: Exception | None = None
            for attempt in range(2):
                try:
                    if self._ws is None or not self._ws.connected:
                        ws_url = self._discover_ws_url()
                        self._ws = websocket.create_connection(
                            ws_url, timeout=timeout, suppress_origin=True
                        )
                        self._ws_url = ws_url
                        self._last_probe_at = time.monotonic()
                        self._last_probe_ok = True

                    self._msg_id += 1
                    req_id = self._msg_id
                    self._ws.settimeout(timeout)
                    self._ws.send(
                        json.dumps(
                            {
                                "id": req_id,
                                "method": "Runtime.evaluate",
                                "params": {
                                    "expression": expression,
                                    "returnByValue": True,
                                    "awaitPromise": await_promise,
                                },
                            }
                        )
                    )
                    while True:
                        raw = self._ws.recv()
                        msg = json.loads(raw)
                        if msg.get("id") != req_id:
                            continue
                        result = msg.get("result") or {}
                        if result.get("exceptionDetails"):
                            detail = result["exceptionDetails"]
                            desc = (
                                (detail.get("exception") or {}).get("description")
                                or detail.get("text")
                                or "Unknown JS error"
                            )
                            raise RuntimeError(f"网易云内部调用失败：{desc}")
                        return (result.get("result") or {}).get("value")
                except RuntimeError:
                    raise
                except Exception as exc:
                    last_error = exc
                    self._close_locked()
                    self._last_probe_ok = False
                    self._last_probe_at = time.monotonic()
                    if attempt == 1:
                        break
            raise RuntimeError(f"与网易云本地通道通信失败：{last_error}")


class NetEaseAdapter(PlayerAdapter):
    """Full-featured NetEase Cloud Music adapter with persistent CDP + SMTC fallback."""

    source = "netease"

    def __init__(
        self,
        smtc: SMTCManager,
        volume: VolumeController,
        covers: CoverProxy,
        on_change: Any = None,
    ) -> None:
        self._smtc = smtc
        self._volume = volume
        self._covers = covers
        self._on_change = on_change
        self.cdp = PersistentCDPClient()
        self.lyrics = LyricsService(
            search_fn=lambda q, lim: self.search(q, "song", lim),
            detail_fn=self.song_details,
            on_resolved=on_change,
        )

        self._lock = threading.Lock()
        self._proc_cache: tuple[float, bool] = (0.0, False)
        self._metadata_cache: dict[int, dict[str, Any]] = {}
        self._cookie_cache: tuple[float, dict[str, str]] | None = None
        self._library_cache: tuple[float, dict[str, Any]] | None = None
        self._liked_ids: set[int] = set()
        self._mode_override: tuple[str, float] | None = None

    def is_running(self) -> bool:
        now = time.monotonic()
        with self._lock:
            if now - self._proc_cache[0] < 2.0:
                return self._proc_cache[1]
        running = False
        try:
            for proc in psutil.process_iter(["name"]):
                name = (proc.info.get("name") or "").casefold()
                if name in {"cloudmusic.exe", "neteasecloudmusic.exe"}:
                    running = True
                    break
        except Exception:
            running = False
        with self._lock:
            self._proc_cache = (time.monotonic(), running)
        return running

    # --- Public NetEase HTTP helpers ---

    def fetch_tracks(self, song_ids: list[int]) -> list[dict[str, Any]]:
        normalized = [int(sid) for sid in song_ids if int(sid) > 0]
        if not normalized:
            raise ValueError("歌曲 ID 列表不能为空")
        tracks: list[dict[str, Any]] = []
        for offset in range(0, len(normalized), 100):
            batch = normalized[offset : offset + 100]
            params = urllib.parse.urlencode({"ids": json.dumps(batch, separators=(",", ":"))})
            req = urllib.request.Request(
                f"{SONG_DETAIL_ENDPOINT}?{params}",
                headers={"User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/"},
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                payload = json.load(resp)
            by_id = {int(t["id"]): t for t in (payload.get("songs") or []) if t.get("id")}
            for sid in batch:
                if sid in by_id:
                    tracks.append(by_id[sid])
        if not tracks:
            raise RuntimeError("网易云未返回歌曲详情")
        return tracks

    def song_details(self, song_id: int) -> dict[str, Any]:
        with self._lock:
            cached = self._metadata_cache.get(song_id)
            if cached:
                return dict(cached)
        try:
            track = self.fetch_tracks([song_id])[0]
            artists = track.get("ar") or track.get("artists") or []
            album = track.get("al") or track.get("album") or {}
            res = {
                "title": str(track.get("name") or ""),
                "artists": [str(a.get("name")) for a in artists if a.get("name")],
                "album": str(album.get("name") or ""),
                "cover_url": str(album.get("picUrl") or album.get("blurPicUrl") or ""),
                "duration_seconds": max(0.0, float(track.get("dt") or track.get("duration") or 0) / 1000.0),
            }
        except Exception:
            res = {"title": "", "artists": [], "album": "", "cover_url": "", "duration_seconds": 0.0}
        with self._lock:
            if len(self._metadata_cache) > 500:
                self._metadata_cache.clear()
            self._metadata_cache[song_id] = res
        return dict(res)

    def search(self, query: str, kind: Literal["song", "playlist"] = "song", limit: int = 12) -> list[dict[str, Any]]:
        cleaned = query.strip()
        if not cleaned:
            return []
        limit = max(1, min(20, int(limit)))
        search_type = 1 if kind == "song" else 1000
        params = urllib.parse.urlencode(
            {"s": cleaned, "type": search_type, "offset": 0, "total": "true", "limit": limit}
        )
        req = urllib.request.Request(
            SEARCH_ENDPOINT,
            data=params.encode("utf-8"),
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                "Referer": "https://music.163.com/",
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            },
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.load(resp)
        if payload.get("code") != 200:
            raise RuntimeError(f"网易云搜索失败（code={payload.get('code')}）")
        result = payload.get("result") or {}
        if not isinstance(result, dict):
            raise RuntimeError("网易云搜索返回了受限响应，请稍后重试")

        if kind == "playlist":
            return [
                {
                    "id": int(item["id"]),
                    "name": str(item.get("name") or ""),
                    "creator": str((item.get("creator") or {}).get("nickname") or ""),
                    "track_count": int(item.get("trackCount") or 0),
                    "cover_url": self._covers.register(
                        str(item.get("coverImgUrl") or item.get("picUrl") or "")
                    ),
                }
                for item in (result.get("playlists") or [])[:limit]
                if item.get("id")
            ]

        songs = [
            {
                "id": int(item["id"]),
                "name": str(item.get("name") or ""),
                "artists": [str(a.get("name")) for a in (item.get("artists") or []) if a.get("name")],
                "album": str((item.get("album") or {}).get("name") or ""),
                "cover_url": str((item.get("album") or {}).get("picUrl") or ""),
                "duration_seconds": max(0.0, float(item.get("duration") or 0) / 1000.0),
                "liked": int(item["id"]) in self._liked_ids,
            }
            for item in (result.get("songs") or [])[:limit]
            if item.get("id")
        ]
        # Enrich missing covers & accurate metadata via song/detail
        ids = [s["id"] for s in songs]
        if ids:
            try:
                details = self.fetch_tracks(ids)
                by_id = {int(t["id"]): t for t in details}
                for song in songs:
                    d = by_id.get(song["id"])
                    if d:
                        al = d.get("al") or d.get("album") or {}
                        ar = d.get("ar") or d.get("artists") or []
                        song["cover_url"] = self._covers.register(
                            str(al.get("picUrl") or al.get("blurPicUrl") or song["cover_url"])
                        )
                        song["album"] = str(al.get("name") or song["album"])
                        song["duration_seconds"] = max(
                            0.0, float(d.get("dt") or d.get("duration") or 0) / 1000.0
                        ) or song["duration_seconds"]
                        if ar:
                            song["artists"] = [str(a.get("name")) for a in ar if a.get("name")]
                    else:
                        song["cover_url"] = self._covers.register(song["cover_url"])
            except Exception:
                for song in songs:
                    song["cover_url"] = self._covers.register(song["cover_url"])
        return songs

    # --- In-memory Desktop Cookie & Library ---

    def _desktop_cookies(self, refresh: bool = False) -> dict[str, str]:
        now = time.monotonic()
        with self._lock:
            if not refresh and self._cookie_cache and now - self._cookie_cache[0] < 30.0:
                return dict(self._cookie_cache[1])

        local_app_data = os.environ.get("LOCALAPPDATA")
        if not local_app_data:
            return {}
        data_root = Path(local_app_data) / "NetEase" / "CloudMusic"
        profiles = [data_root / "webapp91x64", *sorted(data_root.glob("webapp*"))]
        for profile in dict.fromkeys(profiles):
            cookie_path = profile / "Cookies"
            prefs_path = profile / "LocalPrefs.json"
            if not cookie_path.is_file() or not prefs_path.is_file():
                continue
            try:
                prefs = json.loads(prefs_path.read_text(encoding="utf-8"))
                wrapped = base64.b64decode(prefs["os_crypt"]["encrypted_key"])
                key = _dpapi_unprotect(wrapped[5:] if wrapped.startswith(b"DPAPI") else wrapped)
                conn = sqlite3.connect(cookie_path.as_uri() + "?mode=ro", uri=True, timeout=2)
                try:
                    rows = conn.execute(
                        "SELECT name, value, encrypted_value FROM cookies "
                        "WHERE host_key LIKE '%music.163.com' AND name IN ('MUSIC_U', '__csrf')"
                    ).fetchall()
                finally:
                    conn.close()
                cookies: dict[str, str] = {}
                for name, plain_val, enc_val in rows:
                    enc = bytes(enc_val or b"")
                    if enc.startswith(b"v10"):
                        val = AESGCM(key).decrypt(enc[3:15], enc[15:], None).decode("utf-8")
                    elif enc:
                        val = _dpapi_unprotect(enc).decode("utf-8")
                    else:
                        val = str(plain_val or "")
                    if val:
                        cookies[str(name)] = val
                if cookies.get("MUSIC_U"):
                    with self._lock:
                        self._cookie_cache = (time.monotonic(), dict(cookies))
                    return cookies
            except Exception:
                continue
        with self._lock:
            self._cookie_cache = (time.monotonic(), {})
        return {}

    def _netease_json(self, path: str, cookies: dict[str, str], form: dict[str, Any] | None = None) -> dict[str, Any]:
        cookie_header = "; ".join(f"{k}={v}" for k, v in cookies.items())
        body = urllib.parse.urlencode(form).encode("utf-8") if form is not None else None
        headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
            "Referer": "https://music.163.com/",
            "Cookie": cookie_header,
        }
        if body is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8"
        req = urllib.request.Request("https://music.163.com" + path, data=body, headers=headers)
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.load(resp)
        if not isinstance(payload, dict):
            raise RuntimeError("网易云返回了无效数据")
        return payload

    def get_library(self, refresh: bool = False) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            if not refresh and self._library_cache and now - self._library_cache[0] < 30.0:
                return dict(self._library_cache[1])
        cookies = self._desktop_cookies(refresh=refresh)
        if not cookies.get("MUSIC_U"):
            res = {
                "authenticated": False,
                "error": "未读取到电脑网易云登录状态，请先在桌面端登录账号。",
                "playlists": [],
                "liked_playlist": None,
            }
        else:
            try:
                account = self._netease_json("/api/nuser/account/get", cookies)
                profile = account.get("profile") or {}
                uid = int(profile.get("userId") or 0)
                if account.get("code") != 200 or uid <= 0:
                    raise RuntimeError("网易云登录状态已失效，请在电脑端重新登录。")
                pl_payload = self._netease_json(f"/api/user/playlist?uid={uid}&limit=100&offset=0", cookies)
                like_payload = self._netease_json(f"/api/song/like/get?id={uid}", cookies)
                liked_ids = {int(sid) for sid in (like_payload.get("ids") or []) if int(sid) > 0}
                playlists = []
                liked_playlist = None
                for item in pl_payload.get("playlist") or []:
                    creator = item.get("creator") or {}
                    owned = int(creator.get("userId") or 0) == uid
                    special_type = int(item.get("specialType") or 0)
                    is_liked = owned and (special_type == 5 or str(item.get("name") or "") == "喜欢的音乐")
                    mapped = {
                        "id": int(item.get("id") or 0),
                        "name": str(item.get("name") or "未命名歌单"),
                        "creator": str(creator.get("nickname") or "网易云歌单"),
                        "track_count": int(item.get("trackCount") or 0),
                        "cover_url": self._covers.register(
                            str(item.get("coverImgUrl") or item.get("picUrl") or "")
                        ),
                        "owned": owned,
                        "liked": is_liked,
                    }
                    playlists.append(mapped)
                    if is_liked and liked_playlist is None:
                        liked_playlist = mapped
                playlists.sort(key=lambda x: (not x["liked"], not x["owned"], x["name"].casefold()))
                with self._lock:
                    self._liked_ids = liked_ids
                res = {
                    "authenticated": True,
                    "nickname": str(profile.get("nickname") or ""),
                    "playlists": playlists,
                    "liked_playlist": liked_playlist,
                }
            except Exception as exc:
                msg = str(exc) if isinstance(exc, RuntimeError) else "读取网易云个人歌单失败，请检查网络。"
                res = {"authenticated": False, "error": msg, "playlists": [], "liked_playlist": None}
        with self._lock:
            self._library_cache = (time.monotonic(), dict(res))
        return res

    def get_playlist_detail(self, playlist_id: int) -> dict[str, Any]:
        if playlist_id <= 0:
            raise ValueError("歌单 ID 无效")
        cookies = self._desktop_cookies()
        payload = self._netease_json(f"/api/v6/playlist/detail?id={playlist_id}", cookies)
        playlist = payload.get("playlist") or payload.get("result") or {}
        if not playlist:
            raise RuntimeError("网易云未返回该歌单信息")
        tracks = playlist.get("tracks") or []
        track_ids = [int(t.get("id") or 0) for t in (playlist.get("trackIds") or []) if t.get("id")]
        total = int(playlist.get("trackCount") or len(track_ids) or len(tracks))
        if track_ids:
            try:
                details = self.fetch_tracks(track_ids[:1000])
                by_id = {int(t.get("id") or 0): t for t in details}
                ordered = [by_id[sid] for sid in track_ids if sid in by_id]
                if ordered:
                    tracks = ordered
            except Exception:
                pass
        return {
            "id": playlist_id,
            "name": str(playlist.get("name") or "未命名歌单"),
            "creator": str((playlist.get("creator") or {}).get("nickname") or ""),
            "cover_url": self._covers.register(str(playlist.get("coverImgUrl") or "")),
            "track_count": total or len(tracks),
            "tracks": [
                {
                    "id": int(t.get("id") or 0),
                    "name": str(t.get("name") or "未知歌曲"),
                    "artists": [str(a.get("name")) for a in (t.get("ar") or t.get("artists") or []) if a.get("name")],
                    "album": str((t.get("al") or t.get("album") or {}).get("name") or ""),
                    "cover_url": self._covers.register(
                        str((t.get("al") or t.get("album") or {}).get("picUrl") or "")
                    ),
                    "duration_seconds": round(
                        max(0.0, float(t.get("dt") or t.get("duration") or 0) / 1000.0), 2
                    ),
                    "liked": int(t.get("id") or 0) in self._liked_ids,
                }
                for t in tracks[:1000]
            ],
        }

    def set_liked(self, song_id: int, liked: bool) -> dict[str, Any]:
        if song_id <= 0:
            raise ValueError("无效歌曲 ID")
        cookies = self._desktop_cookies()
        if not cookies.get("MUSIC_U"):
            raise RuntimeError("未读取到电脑网易云登录状态，请先在桌面端登录。")
        lib = self.get_library()
        liked_pl = lib.get("liked_playlist") or {}
        pid = int(liked_pl.get("id") or 0)
        if pid <= 0:
            raise RuntimeError("未找到「我喜欢的音乐」歌单")
        result = self._netease_json(
            "/api/playlist/manipulate/tracks",
            cookies,
            {
                "op": "add" if liked else "del",
                "pid": pid,
                "trackIds": json.dumps([int(song_id)]),
                "csrf_token": cookies.get("__csrf", ""),
                "imme": "true",
            },
        )
        if result.get("code") != 200:
            raise RuntimeError(f"网易云拒绝喜欢操作（{result.get('code')}）")
        with self._lock:
            self._library_cache = None
            if liked:
                self._liked_ids.add(song_id)
            else:
                self._liked_ids.discard(song_id)
        if self._on_change:
            self._on_change()
        return {"success": True, "id": song_id, "liked": liked}

    # --- Persistent CDP State & Queue Operations ---

    def _cdp_client_state(self) -> dict[str, Any]:
        js = (
            f"(()=>{{{_ENSURE_HANDLE_JS}"
            "const s=window.__ncm_handle.getStore();"
            "const cur=s.playing.curPlaying;"
            "const list=(s.playingList&&s.playingList.curPlayingList)||[];"
            "return {mode:s.playing.playingMode,status:s.playing.playingState,"
            "volumePercent:Math.round(Number(s.playing.playingVolume||0)*100),"
            "desktopLyricsVisible:Boolean(s.setting&&s.setting.showLyric),"
            "current:cur?{id:Number(cur.resourceId),name:(cur.track||{}).name||''}:null,"
            "queue:list.map(x=>({id:Number(x.resourceId),"
            "name:(x.track||{}).name||'',"
            "artists:((x.track&&x.track.artists)||[]).map(a=>a.name).filter(Boolean),"
            "album:(x.track&&x.track.album&&x.track.album.name)||'',"
            "durationSeconds:Math.max(0,Number((x.track&&x.track.duration)||0)/1000)}))}})()"
        )
        data = self.cdp.evaluate(js)
        if not isinstance(data, dict):
            raise RuntimeError("网易云返回了异常状态")
        data["mode"] = INVERSE_PLAY_MODES.get(data.get("mode"), str(data.get("mode") or "order"))
        return data

    def _dispatch_queue(
        self,
        song_ids: list[int],
        *,
        clear: bool,
        start_playing: bool,
        position: Literal["next", "end"] = "next",
        start_song_id: int = 0,
    ) -> dict[str, Any]:
        normalized = [int(sid) for sid in song_ids if int(sid) > 0]
        if not normalized:
            raise ValueError("歌曲列表不能为空")
        if len(normalized) > 1000:
            normalized = normalized[:1000]
        tracks = self.fetch_tracks(normalized)
        state = self._cdp_client_state()
        queue = state.get("queue") or []
        selected_id = int(start_song_id) if start_song_id else normalized[0]
        if selected_id not in normalized:
            selected_id = normalized[0]

        # If queue is empty, inserting with clear=False won't auto-play reliably -> use clear=True
        effective_clear = clear or (len(queue) == 0 and start_playing)
        cur_id = (state.get("current") or {}).get("id")
        cur_idx = next((i for i, item in enumerate(queue) if item.get("id") == cur_id), -1)
        offset = max(-1, len(queue) - 1) if position == "end" else cur_idx

        track_from = {
            "text": "PulseRemote",
            "href": "",
            "resourceType": "track",
            "scene": "search",
            "fromInfo": {
                "originalScene": "search",
                "originalResourceType": "track",
                "computeSourceResourceType": "track",
                "sourceData": {},
            },
        }
        options = {
            "clear": effective_clear,
            "play": start_playing,
            "playId": selected_id,
            "offset": offset,
        }
        if effective_clear:
            action_type = "playing/play"
            payload = {
                "tracks": tracks,
                "from": track_from,
                "options": options,
                "triggerScene": "search",
                "triggerAction": "playAll",
            }
        else:
            action_type = "playingList/addItemToCurPlayingList"
            payload = {
                "trackList": tracks,
                "trackFrom": track_from,
                "options": options,
                "triggerScene": "search",
                "triggerAction": "nextPlay" if position == "next" else "addToPlayList",
            }

        serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        js = (
            f"(async()=>{{{_ENSURE_HANDLE_JS}"
            "const d=window.__ncm_handle.getDispatch();"
            f"await d({{type:{json.dumps(action_type)},payload:{serialized}}});"
            "return true})()"
        )
        self.cdp.evaluate(js, await_promise=True, timeout=18.0)
        time.sleep(0.15)
        self._smtc.force_refresh()
        if self._on_change:
            self._on_change()
        return {"success": True, "queued_tracks": len(normalized), "started_id": selected_id}

    def play_song(self, song_id: int, mode: Literal["insert", "next", "replace"] = "insert") -> dict[str, Any]:
        """Play a song without wiping the existing queue by default (`insert`)."""
        if not self.is_running():
            raise RuntimeError("网易云音乐桌面端未运行，请先手动打开网易云音乐。")
        if not self.cdp.is_ready(refresh=True):
            raise RuntimeError("点播歌曲需要网易云开启本地调试端口（127.0.0.1:9223）。")
        if mode == "replace":
            return self._dispatch_queue([song_id], clear=True, start_playing=True, start_song_id=song_id)
        if mode == "next":
            return self._dispatch_queue([song_id], clear=False, start_playing=False, position="next")
        # Default "insert": insert right after current track and play it immediately, keeping the rest of the queue!
        return self._dispatch_queue([song_id], clear=False, start_playing=True, position="next", start_song_id=song_id)

    def play_playlist(self, playlist_id: int, start_song_id: int = 0) -> dict[str, Any]:
        if not self.is_running():
            raise RuntimeError("网易云音乐桌面端未运行，请先手动打开网易云音乐。")
        if not self.cdp.is_ready(refresh=True):
            raise RuntimeError("整张歌单播放需要网易云开启本地调试端口（127.0.0.1:9223）。")
        cookies = self._desktop_cookies()
        payload = self._netease_json(f"/api/v6/playlist/detail?id={int(playlist_id)}", cookies)
        pl = payload.get("playlist") or payload.get("result") or {}
        ids = [int(t["id"]) for t in (pl.get("trackIds") or []) if t.get("id")]
        if not ids:
            ids = [int(t["id"]) for t in (pl.get("tracks") or []) if t.get("id")]
        if not ids:
            raise RuntimeError("歌单内没有可播放的曲目")
        start = start_song_id if start_song_id in ids else ids[0]
        res = self._dispatch_queue(ids[:1000], clear=True, start_playing=True, start_song_id=start)
        res["playlist_id"] = playlist_id
        return res

    def replay_queue(self, song_ids: list[int], start_song_id: int = 0) -> dict[str, Any]:
        if not self.cdp.is_ready(refresh=True):
            raise RuntimeError("队列跳播与排序需要网易云开启本地调试端口（127.0.0.1:9223）。")
        return self._dispatch_queue(song_ids, clear=True, start_playing=True, start_song_id=start_song_id)

    def set_desktop_lyrics(self, visible: bool) -> dict[str, Any]:
        if not self.cdp.is_ready(refresh=True):
            raise RuntimeError("桌面歌词开关需要网易云开启本地调试端口（127.0.0.1:9223）。")
        cur = bool(self.cdp.evaluate(f"(()=>{{{_ENSURE_HANDLE_JS}return Boolean(window.__ncm_handle.getStore().setting.showLyric)}})()"))
        if cur != visible:
            self.cdp.evaluate(
                f"(async()=>{{{_ENSURE_HANDLE_JS}"
                "await window.__ncm_handle.getDispatch()("
                "{type:'async:action/doAction',payload:{actionId:'switchDesktopLyricShowOrHide',data:{}}});return true})()",
                await_promise=True,
            )
        if self._on_change:
            self._on_change()
        return {"success": True, "visible": visible}

    # --- PlayerAdapter Implementation ---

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
        vol = self._volume.snapshot("netease")
        cdp_ready = self.cdp.is_ready()
        smtc_snap = self._smtc.get_snapshot("netease")

        if cdp_ready:
            try:
                cdp_state = self._cdp_client_state()
            except RuntimeError:
                cdp_ready = False
                cdp_state = None
        else:
            cdp_state = None

        if cdp_ready and cdp_state is not None:
            cur_raw = cdp_state.get("current") or {}
            song_id = int(cur_raw.get("id") or 0)
            details = self.song_details(song_id) if song_id > 0 else {}
            pos = smtc_snap.current_position() if smtc_snap else 0.0
            dur = (smtc_snap.duration_seconds if smtc_snap else 0.0) or details.get("duration_seconds", 0.0)
            playing = smtc_snap.is_playing if smtc_snap else parse_netease_playing_flag(cdp_state.get("status"))

            title = details.get("title") or cur_raw.get("name") or (smtc_snap.title if smtc_snap else "")
            artists = details.get("artists") or ([smtc_snap.artist] if (smtc_snap and smtc_snap.artist) else [])
            album = details.get("album") or (smtc_snap.album if smtc_snap else "")
            cover_raw = details.get("cover_url") or (smtc_snap.thumbnail if smtc_snap else "")

            current = TrackInfo(
                id=song_id,
                title=title or "未知歌曲",
                artists=artists,
                album=album,
                cover_url=self._covers.register(cover_raw),
                duration_seconds=dur,
                position_seconds=min(pos, dur) if dur > 0 else pos,
                playing=playing,
                liked=song_id in self._liked_ids,
            ) if song_id else None

            lyrics, lyrics_loading = self.lyrics.get_for_song_id(song_id) if song_id else ([], False)
            queue_items = [
                QueueItem(
                    id=int(q.get("id") or 0),
                    name=str(q.get("name") or "未知歌曲"),
                    artists=list(q.get("artists") or []),
                    album=str(q.get("album") or ""),
                    duration_seconds=float(q.get("durationSeconds") or 0.0),
                    liked=int(q.get("id") or 0) in self._liked_ids,
                )
                for q in (cdp_state.get("queue") or [])
            ]
            app_vol = vol.app_percent if vol.app_percent is not None else cdp_state.get("volumePercent")
            eff_target: VolumeTarget = volume_target
            if eff_target == "app" and app_vol is None and vol.system_percent is not None:
                eff_target = "system"
            elif eff_target == "system" and vol.system_percent is None and app_vol is not None:
                eff_target = "app"

            active_vol = vol.system_percent if eff_target == "system" else app_vol
            active_muted = vol.system_muted if eff_target == "system" else vol.app_muted

            return PlayerState(
                source="netease",
                auto_follow=auto_follow,
                connected=True,
                limited=False,
                status_message="已连接完整控制通道",
                current=current,
                queue=queue_items,
                mode=self._effective_mode(str(cdp_state.get("mode") or "order")),
                volume_target=eff_target,
                volume_percent=active_vol,
                volume_muted=active_muted,
                app_volume_percent=app_vol,
                system_volume_percent=vol.system_percent,
                desktop_lyrics_visible=bool(cdp_state.get("desktopLyricsVisible", False)),
                lyrics=lyrics,
                lyrics_loading=lyrics_loading,
                available_sources=available_sources,
                capabilities=Capabilities(
                    play_pause=True,
                    skip=True,
                    seek=smtc_snap is not None,
                    mode=True,
                    queue=True,
                    point_play=True,
                    like=True,
                    search=True,
                    library=True,
                    system_volume=vol.system_percent is not None,
                    app_volume=app_vol is not None,
                    desktop_lyrics=True,
                ),
                server_time_ms=now_ms,
            )

        # Fallback to Windows SMTC session when 9223 CDP isn't open
        if smtc_snap is not None:
            lyrics, meta, lyrics_loading = self.lyrics.get_for_session(smtc_snap.title, smtc_snap.artist)
            song_id = int(meta.get("id") or 0)
            dur = smtc_snap.duration_seconds or float(meta.get("duration_seconds") or 0.0)
            pos = smtc_snap.current_position()
            current = TrackInfo(
                id=song_id or "",
                title=meta.get("title") or smtc_snap.title or "未知歌曲",
                artists=meta.get("artists") or ([smtc_snap.artist] if smtc_snap.artist else []),
                album=smtc_snap.album or meta.get("album", ""),
                cover_url=self._covers.register(smtc_snap.thumbnail or meta.get("cover_url", "")),
                duration_seconds=dur,
                position_seconds=min(pos, dur) if dur > 0 else pos,
                playing=smtc_snap.is_playing,
                liked=song_id in self._liked_ids if song_id else False,
            )
            eff_target = volume_target
            if eff_target == "app" and vol.app_percent is None and vol.system_percent is not None:
                eff_target = "system"
            active_vol = vol.system_percent if eff_target == "system" else vol.app_percent
            active_muted = vol.system_muted if eff_target == "system" else vol.app_muted
            return PlayerState(
                source="netease",
                auto_follow=auto_follow,
                connected=True,
                limited=True,
                status_message="基础媒体模式（未开启 9223 调试通道，队列与点歌受限）",
                current=current,
                queue=[],
                mode=self._effective_mode(smtc_snap.mode),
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
                    mode=smtc_snap.mode_supported,
                    queue=False,
                    point_play=False,
                    like=song_id > 0,
                    search=True,
                    library=True,
                    system_volume=vol.system_percent is not None,
                    app_volume=vol.app_percent is not None,
                    desktop_lyrics=False,
                ),
                server_time_ms=now_ms,
            )

        running = self.is_running()
        msg = (
            "网易云进程在后台运行，但未检测到播放会话，请先在电脑上播放一首歌。"
            if running
            else "电脑上未运行网易云音乐。为避免多实例异常，请手动打开桌面客户端。"
        )
        return PlayerState(
            source="netease",
            auto_follow=auto_follow,
            connected=False,
            limited=True,
            status_message=msg,
            volume_target=volume_target,
            volume_percent=vol.system_percent,
            volume_muted=vol.system_muted,
            system_volume_percent=vol.system_percent,
            available_sources=available_sources,
            capabilities=Capabilities(
                search=True,
                library=True,
                system_volume=vol.system_percent is not None,
            ),
            server_time_ms=now_ms,
        )

    def control(self, action: str, value: Any = None, volume_target: VolumeTarget = "system") -> dict[str, Any]:
        if action in {"play_pause", "play", "pause", "next", "previous", "seek"}:
            ok = self._smtc.control("netease", action, value)
            if not ok:
                raise RuntimeError("网易云未响应此媒体控制指令")
            return {"success": True, "action": action}

        if action == "volume":
            percent = max(0, min(100, int(value)))
            if volume_target == "app":
                applied = self._volume.set_app_volume("netease", percent)
                if applied is not None:
                    return {"success": True, "volume_percent": applied, "target": "app"}
                if self.cdp.is_ready():
                    self.cdp.evaluate(
                        f"(async()=>{{{_ENSURE_HANDLE_JS}"
                        f"await window.__ncm_handle.getDispatch()({{type:'playing/setVolume',payload:{{volume:{percent / 100.0}}}}});"
                        "return true})()",
                        await_promise=True,
                    )
                    return {"success": True, "volume_percent": percent, "target": "app"}
            applied = self._volume.set_system_volume(percent)
            if applied is None:
                raise RuntimeError("无法调整电脑音量")
            return {"success": True, "volume_percent": applied, "target": "system"}

        if action == "mute":
            muted = bool(value)
            if volume_target == "app":
                res = self._volume.set_app_mute("netease", muted)
                if res is not None:
                    return {"success": True, "muted": res, "target": "app"}
            res = self._volume.set_system_mute(muted)
            if res is None:
                raise RuntimeError("无法切换静音状态")
            return {"success": True, "muted": res, "target": "system"}

        if action == "mode":
            mode = str(value or "order")
            if mode not in PLAY_MODES:
                raise ValueError(f"不支持的播放模式：{mode}")
            if self.cdp.is_ready():
                internal = PLAY_MODES[mode]
                self.cdp.evaluate(
                    f"(async()=>{{{_ENSURE_HANDLE_JS}"
                    "await window.__ncm_handle.getDispatch()({"
                    f"type:'playing/switchPlayingMode',payload:{{playingMode:{json.dumps(internal)},triggerScene:'sysTray',HeartBeatFlage:false}}"
                    "});return true})()",
                    await_promise=True,
                )
            else:
                ok = self._smtc.control("netease", "mode", mode)
                if not ok:
                    raise RuntimeError("网易云未接受此播放模式")
            with self._lock:
                self._mode_override = (mode, time.monotonic())
            return {"success": True, "mode": mode}

        if action == "desktop_lyrics":
            return self.set_desktop_lyrics(bool(value))

        raise ValueError(f"不支持的网易云控制动作：{action}")
