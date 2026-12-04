"""Windows system tray companion for SONA / PulseRemote.

Handles pythonw.exe (where sys.stdout/sys.stderr are None) safely by redirecting
streams before starting Uvicorn and logging diagnostics to logs/tray.log.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import webbrowser
from pathlib import Path

from PIL import Image, ImageDraw

from app.config import DEFAULT_HOST, DEFAULT_PORT, ROOT_DIR, discover_lan_endpoints


def _ensure_stdio_for_pythonw() -> None:
    """Prevent Uvicorn/logging crashes when launched via pythonw.exe without a console."""
    log_dir = ROOT_DIR / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "tray.log"
    if sys.stdout is None:
        sys.stdout = open(log_file, "a", encoding="utf-8", buffering=1)
    if sys.stderr is None:
        sys.stderr = open(log_file, "a", encoding="utf-8", buffering=1)


def _make_tray_icon_image() -> Image.Image:
    """Draw a minimal dark vinyl disc with warm gold/emerald center label."""
    size = 64
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    # Outer anodized ring + vinyl body
    draw.ellipse((2, 2, size - 2, size - 2), fill=(15, 16, 20, 255), outline=(232, 184, 120, 255), width=3)
    draw.ellipse((11, 11, size - 11, size - 11), outline=(255, 255, 255, 48), width=1)
    draw.ellipse((17, 17, size - 17, size - 17), outline=(255, 255, 255, 36), width=1)
    # Warm center label + spindle hole
    draw.ellipse((22, 22, size - 22, size - 22), fill=(232, 184, 120, 255))
    draw.ellipse((29, 29, size - 29, size - 29), fill=(15, 16, 20, 255))
    return img


def _copy_to_clipboard(text: str) -> None:
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["clip"],
                input=text.encode("utf-16-le"),
                check=False,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
        except Exception:
            pass


def run_with_tray(host: str = DEFAULT_HOST, port: int = DEFAULT_PORT, open_browser: bool = True) -> None:
    _ensure_stdio_for_pythonw()
    import pystray
    import uvicorn
    from app.main import create_app

    fastapi_app = create_app(port=port)
    config = uvicorn.Config(
        fastapi_app,
        host=host,
        port=port,
        log_level="warning",
        log_config=None,
        access_log=False,
    )
    server = uvicorn.Server(config)
    server_thread = threading.Thread(target=server.run, name="UvicornTrayServer", daemon=True)
    server_thread.start()

    def primary_url() -> str:
        eps = discover_lan_endpoints(port)
        return eps[0].url if eps else f"http://127.0.0.1:{port}"

    def on_open_qr(_icon, _item) -> None:
        webbrowser.open(f"http://127.0.0.1:{port}/?qr=1")

    def on_open_web(_icon, _item) -> None:
        webbrowser.open(f"http://127.0.0.1:{port}/")

    def on_copy_url(_icon, _item) -> None:
        _copy_to_clipboard(primary_url())

    def on_quit(icon, _item) -> None:
        server.should_exit = True
        icon.stop()

    lan_url = primary_url()
    menu = pystray.Menu(
        pystray.MenuItem(f"手机直连: {lan_url}", on_copy_url),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("打开 SONA 控制台", on_open_web, default=True),
        pystray.MenuItem("打开手机扫码连接", on_open_qr),
        pystray.MenuItem("复制局域网地址", on_copy_url),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("退出服务", on_quit),
    )

    if open_browser:
        threading.Timer(1.0, lambda: webbrowser.open(f"http://127.0.0.1:{port}/")).start()

    icon = pystray.Icon("SONA", _make_tray_icon_image(), f"SONA · {lan_url}", menu)
    try:
        icon.run()
    finally:
        server.should_exit = True
        server_thread.join(timeout=3.0)
