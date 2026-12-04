"""Tests for NetEase playingState mapping and non-destructive insert playback."""

from unittest.mock import MagicMock

from app.adapters.netease import NetEaseAdapter, parse_netease_playing_flag
from app.core.covers import CoverProxy


def test_netease_playing_state_3140():
    # NetEase 3.1.40 uses 2 for playing and 1 for paused!
    assert parse_netease_playing_flag(2) is True
    assert parse_netease_playing_flag("2") is True
    assert parse_netease_playing_flag("playing") is True
    assert parse_netease_playing_flag(1) is False
    assert parse_netease_playing_flag("1") is False
    assert parse_netease_playing_flag("paused") is False


def test_play_song_insert_does_not_clear_existing_queue():
    smtc = MagicMock()
    vol = MagicMock()
    covers = CoverProxy()
    adapter = NetEaseAdapter(smtc, vol, covers)

    adapter.is_running = MagicMock(return_value=True)
    adapter.cdp.is_ready = MagicMock(return_value=True)
    adapter.fetch_tracks = MagicMock(return_value=[{"id": 999, "name": "New Song"}])
    adapter._cdp_client_state = MagicMock(
        return_value={
            "current": {"id": 100, "name": "Current"},
            "queue": [{"id": 100, "name": "Current"}, {"id": 200, "name": "Later"}],
        }
    )
    captured_js = []
    adapter.cdp.evaluate = MagicMock(side_effect=lambda js, **kw: captured_js.append(js) or True)

    res = adapter.play_song(999, mode="insert")
    assert res["success"] is True
    assert len(captured_js) == 1
    assert "playingList/addItemToCurPlayingList" in captured_js[0]
    assert '"clear":false' in captured_js[0]
    assert '"play":true' in captured_js[0]
    assert '"offset":0' in captured_js[0]


def test_play_song_insert_when_queue_empty_uses_clear_play():
    smtc = MagicMock()
    vol = MagicMock()
    covers = CoverProxy()
    adapter = NetEaseAdapter(smtc, vol, covers)

    adapter.is_running = MagicMock(return_value=True)
    adapter.cdp.is_ready = MagicMock(return_value=True)
    adapter.fetch_tracks = MagicMock(return_value=[{"id": 999, "name": "First Song"}])
    adapter._cdp_client_state = MagicMock(return_value={"current": None, "queue": []})
    captured_js = []
    adapter.cdp.evaluate = MagicMock(side_effect=lambda js, **kw: captured_js.append(js) or True)

    adapter.play_song(999, mode="insert")
    assert "playing/play" in captured_js[0]
    assert '"clear":true' in captured_js[0]
