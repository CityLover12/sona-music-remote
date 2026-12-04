"""Local artwork proxy and in-memory LRU cache so mobile clients load covers fast."""

from __future__ import annotations

import base64
import hashlib
import re
import threading
import time
import urllib.parse
import urllib.request
from collections import OrderedDict


_ALLOWED_HOSTS = (
    "music.163.com",
    "music.126.net",
    "i.scdn.co",
    "image-cdn-ak.spotifycdn.com",
    "image-cdn-fa.spotifycdn.com",
)
_ALLOWED_SUFFIXES = (".music.126.net", ".spotifycdn.com")
_MAX_IMAGE_BYTES = 4 * 1024 * 1024


class CoverProxy:
    """Caches remote cover URLs and data-URI thumbnails behind `/covers/<sha256>`."""

    def __init__(self, max_urls: int = 800, max_blobs: int = 160) -> None:
        self._lock = threading.Lock()
        self._urls: OrderedDict[str, str] = OrderedDict()
        self._blobs: OrderedDict[str, tuple[float, str, bytes]] = OrderedDict()
        self._max_urls = max_urls
        self._max_blobs = max_blobs

    def register(self, value: str) -> str:
        raw_val = str(value or "").strip()
        if not raw_val:
            return ""
        if re.fullmatch(r"/covers/[a-f0-9]{64}", raw_val):
            return raw_val

        if raw_val.startswith("data:image/"):
            header, sep, encoded = raw_val.partition(",")
            if not sep or not re.fullmatch(r"data:image/(?:jpeg|jpg|png|webp|gif);base64", header, re.I):
                return ""
            try:
                raw_bytes = base64.b64decode(encoded, validate=True)
            except Exception:
                return ""
            if not raw_bytes or len(raw_bytes) > _MAX_IMAGE_BYTES:
                return ""
            digest = hashlib.sha256(raw_bytes).hexdigest()
            mime = header[5 : header.index(";")].lower()
            if mime == "image/jpg":
                mime = "image/jpeg"
            with self._lock:
                self._blobs[digest] = (time.monotonic(), mime, raw_bytes)
                self._blobs.move_to_end(digest)
                while len(self._blobs) > self._max_blobs:
                    self._blobs.popitem(last=False)
            return f"/covers/{digest}"

        parsed = urllib.parse.urlparse(raw_val)
        host = (parsed.hostname or "").casefold()
        if parsed.scheme not in {"http", "https"} or not (
            host in _ALLOWED_HOSTS or any(host.endswith(suf) for suf in _ALLOWED_SUFFIXES)
        ):
            return ""
        if parsed.scheme == "http":
            raw_val = urllib.parse.urlunparse(parsed._replace(scheme="https"))
        digest = hashlib.sha256(raw_val.encode("utf-8")).hexdigest()
        with self._lock:
            self._urls[digest] = raw_val
            self._urls.move_to_end(digest)
            while len(self._urls) > self._max_urls:
                self._urls.popitem(last=False)
        return f"/covers/{digest}"

    def fetch(self, digest: str) -> tuple[str, bytes] | None:
        if not re.fullmatch(r"[a-f0-9]{64}", digest):
            return None
        now = time.monotonic()
        with self._lock:
            cached = self._blobs.get(digest)
            if cached and now - cached[0] < 86400:
                self._blobs.move_to_end(digest)
                return cached[1], cached[2]
            url = self._urls.get(digest)
        if not url:
            return None

        try:
            req = urllib.request.Request(
                url,
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36",
                    "Referer": "https://music.163.com/",
                    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
                },
            )
            with urllib.request.urlopen(req, timeout=6) as resp:
                mime = response_mime = (resp.headers.get_content_type() or "image/jpeg").lower()
                data = resp.read(_MAX_IMAGE_BYTES + 1)
            if not response_mime.startswith("image/") or len(data) > _MAX_IMAGE_BYTES:
                return None
        except Exception:
            return None

        with self._lock:
            self._blobs[digest] = (time.monotonic(), mime, data)
            self._blobs.move_to_end(digest)
            while len(self._blobs) > self._max_blobs:
                self._blobs.popitem(last=False)
        return mime, data
