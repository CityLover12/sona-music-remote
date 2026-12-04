"""Tests for smart LAN IP filtering and QR SVG generation."""

from app.config import is_usable_lan_ip, make_qr_svg, rank_lan_candidates


def test_virtual_and_fake_ips_excluded():
    assert is_usable_lan_ip("192.168.1.100") is True
    assert is_usable_lan_ip("10.0.0.20") is True
    assert is_usable_lan_ip("198.18.0.1") is False     # Clash Fake-IP
    assert is_usable_lan_ip("192.168.56.1") is False   # VirtualBox Host-Only
    assert is_usable_lan_ip("169.254.12.34") is False  # Link-local
    assert is_usable_lan_ip("127.0.0.1") is False      # Loopback
    assert is_usable_lan_ip("100.64.0.5") is False     # Tailscale/CGNAT


def test_rank_lan_prefers_wifi_over_virtual_and_ethernet():
    candidates = [
        ("VirtualBox Host-Only Network", "192.168.56.1"),
        ("FlClash", "198.18.0.1"),
        ("vgate0", "172.16.10.5"),
        ("以太网", "10.0.0.20"),
        ("WLAN", "192.168.1.100"),
    ]
    ranked = rank_lan_candidates(candidates, outbound_ip="192.168.1.100", port=8780)
    assert len(ranked) == 2
    assert ranked[0].ip == "192.168.1.100"
    assert ranked[0].label == "WLAN"
    assert ranked[0].primary is True
    assert ranked[0].url == "http://192.168.1.100:8780"
    assert ranked[1].ip == "10.0.0.20"
    assert ranked[1].primary is False


def test_qr_svg_generated():
    svg = make_qr_svg("http://192.168.1.100:8780")
    assert "<svg" in svg
    assert "<path" in svg
