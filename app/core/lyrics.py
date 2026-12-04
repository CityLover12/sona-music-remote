"""LRC lyric parser (with translation alignment) and fuzzy track matcher for Spotify/SMTC."""

from __future__ import annotations

import json
import re
import threading
import time
import unicodedata
import urllib.parse
import urllib.request
from typing import Any, Callable

from app.core.models import LyricLine

_TIME_TAG_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_DECORATION_RE = re.compile(
    r"\s*[\(\[（【]"
    r"(?:feat\.?|ft\.?|remaster(?:ed)?|live|ver\.?|version|edit|acoustic|mono|stereo|"
    r"deluxe|radio|explicit|clean|bonus|instrumental|伴奏|纯音乐|完整版|现场版|电影.*?|电视剧.*?)"
    r"[^\)\]）】]*[\)\]）】]",
    re.IGNORECASE,
)
_DASH_SUFFIX_RE = re.compile(
    r"\s+-\s+(?:remaster(?:ed)?|live|single|radio|acoustic|deluxe|mono|stereo|from\b).*$",
    re.IGNORECASE,
)


def clean_track_title(title: str) -> str:
    """Strip common Spotify/streaming metadata suffixes so lyric lookup matches reliably."""
    text = unicodedata.normalize("NFKC", str(title or "")).strip()
    text = _DECORATION_RE.sub("", text)
    text = _DASH_SUFFIX_RE.sub("", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_key(value: str) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).casefold()
    return re.sub(r"[\W_]+", "", text, flags=re.UNICODE)


def parse_lrc(raw: str, translated: str = "") -> list[LyricLine]:
    """Parse standard & multi-timestamp LRC with ±200ms tolerance for translation alignment."""
    trans_entries: list[tuple[int, str]] = []
    for line in (translated or "").splitlines():
        tags = list(_TIME_TAG_RE.finditer(line))
        if not tags:
            continue
        text = line[tags[-1].end():].strip()
        if not text:
            continue
        for match in tags:
            ts = _match_to_ms(match)
            trans_entries.append((ts, text))
    trans_entries.sort(key=lambda item: item[0])

    def find_translation(ts: int) -> str:
        if not trans_entries:
            return ""
        best_text = ""
        best_diff = 220  # ms tolerance
        for t_ts, t_text in trans_entries:
            diff = abs(t_ts - ts)
            if diff <= best_diff:
                best_diff = diff
                best_text = t_text
            elif t_ts > ts + 220:
                break
        return best_text

    result: list[LyricLine] = []
    for line in (raw or "").splitlines():
        tags = list(_TIME_TAG_RE.finditer(line))
        if not tags:
            continue
        text = line[tags[-1].end():].strip()
        if not text:
            continue
        for match in tags:
            ts = _match_to_ms(match)
            result.append(LyricLine(time_ms=ts, text=text, translation=find_translation(ts)))
    result.sort(key=lambda item: item.time_ms)
    return result


def _match_to_ms(match: re.Match[str]) -> int:
    minute = int(match.group(1))
    second = int(match.group(2))
    frac = match.group(3) or "0"
    frac_ms = int(frac.ljust(3, "0")[:3])
    return (minute * 60 + second) * 1000 + frac_ms


def score_candidate(wanted_title: str, wanted_artist: str, candidate: dict[str, Any]) -> int:
    """Return a match confidence score (higher is better; <50 means mismatch)."""
    w_title_raw = normalize_key(wanted_title)
    w_title_clean = normalize_key(clean_track_title(wanted_title))
    c_title_raw = normalize_key(candidate.get("name", ""))
    c_title_clean = normalize_key(clean_track_title(candidate.get("name", "")))

    if not c_title_raw:
        return 0

    score = 0
    if w_title_raw == c_title_raw:
        score += 70
    elif w_title_clean and w_title_clean == c_title_clean:
        score += 62
    elif w_title_clean and (w_title_clean in c_title_clean or c_title_clean in w_title_clean):
        score += 40
    else:
        return 0

    if wanted_artist:
        w_artist = normalize_key(wanted_artist)
        w_artist_parts = [
            normalize_key(part)
            for part in re.split(r"[,/&、;；+]+", wanted_artist)
            if part.strip()
        ]
        c_artists = [normalize_key(a) for a in (candidate.get("artists") or []) if a]
        c_joined = "".join(c_artists)
        if w_artist and (w_artist in c_artists or w_artist == c_joined):
            score += 40
        elif any(p and any(p == ca or p in ca or ca in p for ca in c_artists) for p in w_artist_parts):
            score += 28
        else:
            # Title matched closely but artist completely different (e.g., cover version)
            score -= 25
    return score


class LyricsService:
    """Async-friendly cached lyric & metadata resolver for both NetEase IDs and SMTC tracks."""

    def __init__(
        self,
        search_fn: Callable[[str, int], list[dict[str, Any]]],
        detail_fn: Callable[[int], dict[str, Any]],
        on_resolved: Callable[[], None] | None = None,
    ) -> None:
        self._search_fn = search_fn
        self._detail_fn = detail_fn
        self._on_resolved = on_resolved
        self._lock = threading.Lock()
        self._by_id: dict[int, tuple[float, list[LyricLine]]] = {}
        self._loading_ids: set[int] = set()
        self._by_session: dict[tuple[str, str], tuple[float, list[LyricLine], dict[str, Any]]] = {}
        self._loading_sessions: set[tuple[str, str]] = set()

    def fetch_by_song_id_sync(self, song_id: int) -> list[LyricLine]:
        try:
            query = urllib.parse.urlencode({"id": int(song_id), "lv": 1, "kv": 1, "tv": 1})
            req = urllib.request.Request(
                f"https://music.163.com/api/song/lyric?{query}",
                headers={"User-Agent": "Mozilla/5.0", "Referer": "https://music.163.com/"},
            )
            with urllib.request.urlopen(req, timeout=7) as resp:
                payload = json.load(resp)
            return parse_lrc(
                str((payload.get("lrc") or {}).get("lyric", "")),
                str((payload.get("tlyric") or {}).get("lyric", "")),
            )
        except Exception:
            return []

    def get_for_song_id(self, song_id: int) -> tuple[list[LyricLine], bool]:
        if song_id <= 0:
            return [], False
        now = time.monotonic()
        with self._lock:
            cached = self._by_id.get(song_id)
            if cached:
                ts, lines = cached
                if lines or (now - ts < 90):
                    return lines, False
            if song_id in self._loading_ids:
                return [], True
            self._loading_ids.add(song_id)

        def _worker() -> None:
            lines = self.fetch_by_song_id_sync(song_id)
            with self._lock:
                self._by_id[song_id] = (time.monotonic(), lines)
                if len(self._by_id) > 120:
                    oldest = min(self._by_id, key=lambda k: self._by_id[k][0])
                    self._by_id.pop(oldest, None)
                self._loading_ids.discard(song_id)
            if self._on_resolved:
                self._on_resolved()

        threading.Thread(target=_worker, daemon=True, name=f"Lyrics-{song_id}").start()
        return [], True

    def get_for_session(self, title: str, artist: str) -> tuple[list[LyricLine], dict[str, Any], bool]:
        key = (title.strip(), artist.strip())
        if not key[0]:
            return [], {}, False
        now = time.monotonic()
        with self._lock:
            cached = self._by_session.get(key)
            if cached:
                ts, lines, meta = cached
                if lines or meta or (now - ts < 90):
                    return lines, dict(meta), False
            if key in self._loading_sessions:
                return [], {}, True
            self._loading_sessions.add(key)

        def _worker() -> None:
            lines: list[LyricLine] = []
            meta: dict[str, Any] = {}
            try:
                clean_title = clean_track_title(key[0]) or key[0]
                primary_artist = re.split(r"[,/&、;；+]+", key[1])[0].strip() if key[1] else ""
                query = f"{clean_title} {primary_artist}".strip()
                candidates = self._search_fn(query, 8)
                best: dict[str, Any] | None = None
                best_score = 49
                for item in candidates:
                    sc = score_candidate(key[0], key[1], item)
                    if sc > best_score:
                        best_score = sc
                        best = item
                if best and int(best.get("id") or 0) > 0:
                    sid = int(best["id"])
                    details = self._detail_fn(sid) if (
                        not best.get("cover_url") or not best.get("album") or not best.get("duration_seconds")
                    ) else {}
                    meta = {
                        "id": sid,
                        "title": str(details.get("title") or best.get("name") or key[0]),
                        "artists": details.get("artists") or list(best.get("artists") or []),
                        "album": str(details.get("album") or best.get("album") or ""),
                        "cover_url": str(details.get("cover_url") or best.get("cover_url") or ""),
                        "duration_seconds": float(
                            details.get("duration_seconds") or best.get("duration_seconds") or 0.0
                        ),
                    }
                    # Publish metadata first so artwork appears immediately
                    with self._lock:
                        self._by_session[key] = (time.monotonic(), [], dict(meta))
                    if self._on_resolved:
                        self._on_resolved()
                    lines = self.fetch_by_song_id_sync(sid)
            except Exception:
                pass
            finally:
                with self._lock:
                    self._by_session[key] = (time.monotonic(), lines, meta)
                    if len(self._by_session) > 120:
                        oldest = min(self._by_session, key=lambda k: self._by_session[k][0])
                        self._by_session.pop(oldest, None)
                    self._loading_sessions.discard(key)
                if self._on_resolved:
                    self._on_resolved()

        threading.Thread(target=_worker, daemon=True, name="LyricsSession").start()
        return [], {}, True
