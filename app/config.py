"""Configuration, smart LAN IP discovery, and QR code generation."""

from __future__ import annotations

import io
import ipaddress
import re
import socket
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8780
DEFAULT_CDP_PORT = 9223

# Substrings in adapter names that strongly indicate virtual/VPN/tunnel NICs.
_VIRTUAL_ADAPTER_PATTERNS = re.compile(
    r"(virtualbox|vmware|hyper-v|vethernet|wsl|flclash|clash|mihomo|sing-box|"
    r"vgate|tailscale|zerotier|wireguard|openvpn|wintun|utun|tap-windows|"
    r"loopback|bluetooth|teredo|isatap|npcap|docker|radmin|hamachi|nordlynx)",
    re.IGNORECASE,
)

# Adapter names that strongly indicate physical Wi-Fi or LAN connections.
_WIFI_LAN_PATTERNS = re.compile(
    r"(wi-?fi|wlan|wireless|无线|以太网|ethernet|local area|本地连接)",
    re.IGNORECASE,
)

# Virtual / benchmark / special-use subnets to exclude even if adapter name is unknown.
_EXCLUDED_NETWORKS = (
    ipaddress.ip_network("198.18.0.0/15"),   # Clash / Fake-IP / RFC2544
    ipaddress.ip_network("169.254.0.0/16"),  # APIPA link-local
    ipaddress.ip_network("100.64.0.0/10"),   # CGNAT / Tailscale
    ipaddress.ip_network("192.168.56.0/24"), # VirtualBox Host-Only default
    ipaddress.ip_network("127.0.0.0/8"),     # Loopback
)


@dataclass(frozen=True)
class LanEndpoint:
    ip: str
    label: str
    url: str
    primary: bool
    is_virtual: bool = False

    def to_dict(self) -> dict:
        return {
            "ip": self.ip,
            "label": self.label,
            "url": self.url,
            "primary": self.primary,
            "is_virtual": self.is_virtual,
        }


def is_usable_lan_ip(ip_str: str) -> bool:
    """Return True if ip_str is a private IPv4 outside virtual/special ranges."""
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if addr.version != 4 or not addr.is_private:
        return False
    return not any(addr in net for net in _EXCLUDED_NETWORKS)


def _udp_outbound_ip() -> str | None:
    """Detect the OS default outbound IPv4 without sending any packets."""
    for target in ("223.5.5.5", "192.168.1.1", "10.0.0.1"):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.settimeout(0.2)
            sock.connect((target, 80))
            ip = sock.getsockname()[0]
            if is_usable_lan_ip(ip):
                return ip
        except OSError:
            continue
        finally:
            sock.close()
    return None


def _windows_adapter_ips() -> list[tuple[str, str]]:
    """Return (adapter_name, ipv4) pairs parsed from Windows `ipconfig`."""
    if sys.platform != "win32":
        return []
    try:
        completed = subprocess.run(
            ["ipconfig"],
            capture_output=True,
            timeout=3,
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        raw = completed.stdout
        text = None
        for encoding in ("gbk", "utf-8", "mbcs"):
            try:
                text = raw.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        if not text:
            return []
    except Exception:
        return []

    pairs: list[tuple[str, str]] = []
    current_adapter = ""
    for line in text.splitlines():
        if not line.strip():
            continue
        if not line.startswith(" ") and line.rstrip().endswith(":"):
            header = line.rstrip().rstrip(":")
            # Strip localized prefixes like "无线局域网适配器 " / "Ethernet adapter "
            header = re.sub(
                r"^(无线局域网适配器|以太网适配器|未知适配器|隧道适配器|"
                r"Wireless LAN adapter|Ethernet adapter|Unknown adapter|Tunnel adapter)\s+",
                "",
                header,
                flags=re.IGNORECASE,
            ).strip()
            current_adapter = header
            continue
        if current_adapter and ("IPv4" in line or "IP Address" in line):
            match = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", line)
            if match:
                pairs.append((current_adapter, match.group(1)))
    return pairs


def rank_lan_candidates(
    adapter_ips: list[tuple[str, str]],
    outbound_ip: str | None = None,
    port: int = DEFAULT_PORT,
) -> list[LanEndpoint]:
    """Filter, deduplicate, and rank LAN IPs so real Wi-Fi/LAN always come first."""
    seen: dict[str, tuple[str, bool]] = {}
    for label, ip in adapter_ips:
        if not is_usable_lan_ip(ip):
            continue
        is_virt = bool(_VIRTUAL_ADAPTER_PATTERNS.search(label))
        if ip not in seen or (seen[ip][1] and not is_virt):
            seen[ip] = (label or "局域网", is_virt)

    if outbound_ip and is_usable_lan_ip(outbound_ip) and outbound_ip not in seen:
        seen[outbound_ip] = ("当前网络", False)

    # Prefer physical interfaces over virtual; Wi-Fi/WLAN over Ethernet; 192.168.* over 10.*/172.*
    def score(item: tuple[str, tuple[str, bool]]) -> tuple[int, int, int, int, str]:
        ip, (label, is_virt) = item
        is_wifi = bool(re.search(r"(wi-?fi|wlan|无线)", label, re.IGNORECASE))
        is_physical = bool(_WIFI_LAN_PATTERNS.search(label)) and not is_virt
        is_outbound = ip == outbound_ip
        is_192 = ip.startswith("192.168.")
        return (
            1 if is_virt else 0,
            0 if is_wifi else (1 if is_physical else 2),
            0 if is_outbound else 1,
            0 if is_192 else 1,
            ip,
        )

    physical = [(ip, meta) for ip, meta in seen.items() if not meta[1]]
    chosen = physical if physical else list(seen.items())
    chosen.sort(key=score)

    endpoints: list[LanEndpoint] = []
    for idx, (ip, (label, is_virt)) in enumerate(chosen):
        endpoints.append(
            LanEndpoint(
                ip=ip,
                label=label,
                url=f"http://{ip}:{port}",
                primary=(idx == 0),
                is_virtual=is_virt,
            )
        )
    return endpoints


def discover_lan_endpoints(port: int = DEFAULT_PORT) -> list[LanEndpoint]:
    """Discover real LAN endpoints suitable for mobile QR code connection."""
    adapter_ips = _windows_adapter_ips()
    if not adapter_ips:
        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                adapter_ips.append(("局域网", info[4][0]))
        except OSError:
            pass
    outbound = _udp_outbound_ip()
    return rank_lan_candidates(adapter_ips, outbound_ip=outbound, port=port)


def make_qr_svg(content: str) -> str:
    """Generate a crisp, self-contained inline SVG QR code."""
    try:
        import qrcode
        from qrcode.image.svg import SvgPathImage

        qr = qrcode.QRCode(
            version=None,
            error_correction=qrcode.constants.ERROR_CORRECT_M,
            box_size=8,
            border=2,
        )
        qr.add_data(content)
        qr.make(fit=True)
        img = qr.make_image(image_factory=SvgPathImage)
        buf = io.BytesIO()
        img.save(buf)
        svg = buf.getvalue().decode("utf-8")
        # Ensure responsive sizing and crisp foreground color
        svg = re.sub(r'width="[^"]*"', 'width="100%"', svg, count=1)
        svg = re.sub(r'height="[^"]*"', 'height="100%"', svg, count=1)
        return svg
    except Exception:
        return ""
