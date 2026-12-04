"""Tests for SMTC mode transitions (Spotify shuffle fix) and lyric matching."""

import asyncio
from types import SimpleNamespace

from app.core.lyrics import clean_track_title, parse_lrc, score_candidate
from app.core.smtc_manager import _apply_smtc_mode, match_source


class FakeSMTCSession:
    def __init__(self):
        self.calls: list[tuple[str, object]] = []

    async def try_change_shuffle_active_async(self, value: bool) -> bool:
        self.calls.append(("shuffle", value))
        return True

    async def try_change_auto_repeat_mode_async(self, mode) -> bool:
        self.calls.append(("repeat", mode))
        return True


def test_match_source_ids():
    assert match_source("Spotify.exe") == "spotify"
    assert match_source("SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify") == "spotify"
    assert match_source("cloudmusic.exe") == "netease"
    assert match_source("Chrome.exe") is None


def test_spotify_leaving_shuffle_explicitly_disables_shuffle(monkeypatch):
    fake_enum = SimpleNamespace(NONE="none", LIST="list", TRACK="track")
    monkeypatch.setattr("app.core.smtc_manager.MediaPlaybackAutoRepeatMode", fake_enum)

    session = FakeSMTCSession()
    ok = asyncio.run(_apply_smtc_mode(session, "spotify", "list_loop"))
    assert ok is True
    assert session.calls == [("shuffle", False), ("repeat", "list")]

    session2 = FakeSMTCSession()
    ok2 = asyncio.run(_apply_smtc_mode(session2, "spotify", "shuffle"))
    assert ok2 is True
    assert session2.calls == [("shuffle", True)]


def test_netease_inflink_mode_sends_single_call(monkeypatch):
    fake_enum = SimpleNamespace(NONE="none", LIST="list", TRACK="track")
    monkeypatch.setattr("app.core.smtc_manager.MediaPlaybackAutoRepeatMode", fake_enum)

    session = FakeSMTCSession()
    ok = asyncio.run(_apply_smtc_mode(session, "netease", "single_loop"))
    assert ok is True
    assert session.calls == [("repeat", "track")]


def test_clean_title_and_fuzzy_spotify_lyric_matching():
    assert clean_track_title("Cruel Summer (Live) - Remastered 2023") == "Cruel Summer"
    assert clean_track_title("七里香 (feat. 周杰伦)") == "七里香"

    good = {"name": "Cruel Summer", "artists": ["Taylor Swift"]}
    cover = {"name": "Cruel Summer", "artists": ["Random Cover Band"]}
    assert score_candidate("Cruel Summer - Remastered", "Taylor Swift", good) >= 85
    assert score_candidate("Cruel Summer", "Taylor Swift", cover) < 50


def test_parse_lrc_multi_timestamp_and_translation_tolerance():
    raw = "[00:10.00][01:05.50]Hello world\n[00:15.20]Second line"
    trans = "[00:10.04]你好世界\n[01:05.48]你好世界"
    lines = parse_lrc(raw, trans)
    assert len(lines) == 3
    assert lines[0].time_ms == 10000
    assert lines[0].translation == "你好世界"
    assert lines[2].time_ms == 65500
    assert lines[2].translation == "你好世界"
