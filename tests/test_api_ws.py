"""Integration tests for FastAPI REST endpoints and real-time WebSocket push."""

import time
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

from app.core.covers import CoverProxy
from app.core.smtc_manager import SessionSnapshot
from app.core.volume import VolumeSnapshot
from app.main import RemoteHub, create_app


def _make_test_hub() -> RemoteHub:
    smtc = MagicMock()
    smtc.available = True
    snap_spotify = SessionSnapshot(
        source="spotify",
        app_id="Spotify.exe",
        title="Midnight City",
        artist="M83",
        album="Hurry Up, We're Dreaming",
        status="playing",
        mode="shuffle",
        mode_supported=True,
        position_seconds=42.0,
        duration_seconds=243.0,
        start_seconds=0.0,
        thumbnail="",
        captured_at=time.monotonic(),
    )
    smtc.get_all_snapshots.return_value = {"spotify": snap_spotify}
    smtc.get_snapshot.side_effect = lambda src: snap_spotify if src == "spotify" else None
    smtc.detect_active_source.return_value = "spotify"
    smtc.control.return_value = True

    volume = MagicMock()
    volume.snapshot.return_value = VolumeSnapshot(
        system_percent=65,
        system_muted=False,
        app_percent=80,
        app_muted=False,
    )
    volume.set_system_volume.return_value = 50
    volume.set_app_volume.return_value = 72
    volume.set_system_mute.return_value = True

    hub = RemoteHub(port=8780, smtc=smtc, volume=volume, covers=CoverProxy())
    hub.netease.is_running = MagicMock(return_value=False)
    hub.netease.cdp.is_ready = MagicMock(return_value=False)
    hub.netease.lyrics.get_for_session = MagicMock(return_value=([], {}, False))
    return hub


def test_info_state_settings_and_control():
    hub = _make_test_hub()
    app = create_app(hub=hub)
    with TestClient(app) as client:
        info = client.get("/api/info").json()
        assert info["name"] == "SONA"
        assert info["source"] == "spotify"
        assert "<svg" in info["qr_svg"]
        assert info["apk_available"] is True

        apk_resp = client.get("/api/apk")
        assert apk_resp.status_code == 200
        assert apk_resp.content[:2] == b"PK"

        st = client.get("/api/state").json()
        assert st["connected"] is True
        assert st["source"] == "spotify"
        assert st["current"]["title"] == "Midnight City"
        assert st["volume_target"] == "system"
        assert st["volume_percent"] == 65

        # Switch volume target to app
        r = client.post("/api/settings", json={"volume_target": "app"})
        assert r.status_code == 200
        st2 = client.get("/api/state?fresh=1").json()
        assert st2["volume_target"] == "app"
        assert st2["volume_percent"] == 80

        # Control Spotify mode & volume
        r_mode = client.post("/api/control", json={"action": "mode", "value": "list_loop"})
        assert r_mode.status_code == 200
        r_vol = client.post("/api/control", json={"action": "volume", "value": 72})
        assert r_vol.status_code == 200
        assert r_vol.json()["target"] == "app"


def test_websocket_pushes_initial_state_and_handles_ping():
    hub = _make_test_hub()
    app = create_app(hub=hub)
    with TestClient(app) as client:
        with client.websocket_connect("/ws") as ws:
            first = ws.receive_json()
            assert first["type"] == "state"
            assert first["data"]["source"] == "spotify"
            assert first["data"]["current"]["title"] == "Midnight City"

            ws.send_json({"type": "ping"})
            pong = ws.receive_json()
            assert pong["type"] == "pong"


def test_frontend_static_served():
    hub = _make_test_hub()
    app = create_app(hub=hub)
    with TestClient(app) as client:
        resp = client.get("/")
        assert resp.status_code == 200
        assert "SONA" in resp.text
        js = client.get("/js/main.js")
        assert js.status_code == 200
        v1 = client.get("/v1/")
        assert v1.status_code == 200
        assert "PulseRemote" in v1.text
