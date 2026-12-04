"""Generate SONA Atelier brand assets: Windows .ico, Android launcher icon & splash art."""

from __future__ import annotations

import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = ROOT / "assets"
ANDROID_RES = ROOT / "android" / "res"


def _load_font(candidates: list[str], size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in candidates:
        p = Path(path)
        if p.is_file():
            try:
                return ImageFont.truetype(str(p), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def draw_vinyl_emblem(size: int, *, with_backdrop: bool = True) -> Image.Image:
    """Draw a 2x supersampled anodized obsidian & champagne-gold SONA vinyl emblem."""
    hi = size * 2
    img = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    cx = cy = hi // 2

    if with_backdrop:
        # Deep obsidian rounded tile with subtle champagne ambient halo
        pad = int(hi * 0.04)
        radius = int(hi * 0.23)
        draw.rounded_rectangle((pad, pad, hi - pad, hi - pad), radius=radius, fill=(9, 10, 15, 255))

        glow = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        gr = int(hi * 0.44)
        gd.ellipse((cx - gr, cy - gr, cx + gr, cy + gr), fill=(232, 184, 120, 48))
        glow = glow.filter(ImageFilter.GaussianBlur(radius=int(hi * 0.1)))
        img.alpha_composite(glow)
        draw = ImageDraw.Draw(img, "RGBA")
        draw.rounded_rectangle(
            (pad, pad, hi - pad, hi - pad),
            radius=radius,
            outline=(255, 255, 255, 36),
            width=max(2, hi // 160),
        )

    # Outer platter rim (opaque dark anodized grey so RGBA never punches transparent holes)
    disc_r = int(hi * (0.37 if with_backdrop else 0.44))
    draw = ImageDraw.Draw(img)
    draw.ellipse(
        (cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r),
        fill=(13, 14, 19, 255),
        outline=(68, 72, 84, 255),
        width=max(2, hi // 140),
    )

    # Concentric micro-grooves using opaque deep charcoal tones for razor-sharp Hi-Fi depth
    inner_r = int(disc_r * 0.46)
    step = max(4, (disc_r - inner_r) // 14)
    for r in range(inner_r + step, disc_r - step // 2, step):
        col = (34, 36, 44, 255) if ((r - inner_r) // step) % 2 == 0 else (21, 22, 29, 255)
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=col, width=max(1, hi // 320))

    # Diagonal anisotropic light sheen across the vinyl grooves
    sheen = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sheen)
    for angle_deg in (-38, 142):
        rad1 = math.radians(angle_deg - 16)
        rad2 = math.radians(angle_deg + 16)
        pts = [
            (cx, cy),
            (cx + int(disc_r * math.cos(rad1)), cy + int(disc_r * math.sin(rad1))),
            (cx + int(disc_r * math.cos(rad2)), cy + int(disc_r * math.sin(rad2))),
        ]
        sd.polygon(pts, fill=(255, 255, 255, 32))
    sheen = sheen.filter(ImageFilter.GaussianBlur(radius=max(4, hi // 50)))
    # Mask sheen strictly to disc circle and alpha-composite WITHOUT overwriting the dark vinyl!
    mask = Image.new("L", (hi, hi), 0)
    ImageDraw.Draw(mask).ellipse((cx - disc_r, cy - disc_r, cx + disc_r, cy + disc_r), fill=255)
    sheen_clipped = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    sheen_clipped.paste(sheen, (0, 0), mask)
    img.alpha_composite(sheen_clipped)
    draw = ImageDraw.Draw(img)

    # Champagne-gold center label (warm metallic gradient feel)
    label_r = int(disc_r * 0.44)
    draw.ellipse(
        (cx - label_r - 3, cy - label_r - 3, cx + label_r + 3, cy + label_r + 3),
        fill=(10, 11, 15, 255),
    )
    for i in range(label_r, 0, -1):
        t = i / label_r
        r_col = int(248 * (1 - 0.14 * t))
        g_col = int(214 * (1 - 0.18 * t))
        b_col = int(156 * (1 - 0.25 * t))
        draw.ellipse((cx - i, cy - i, cx + i, cy + i), fill=(r_col, g_col, b_col, 255))

    # Fine inner engraved ring on label
    ring_r = int(label_r * 0.72)
    draw.ellipse(
        (cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r),
        outline=(24, 18, 10, 88),
        width=max(1, hi // 300),
    )

    # Brushed spindle center hole
    spin_r = max(4, int(disc_r * 0.1))
    draw.ellipse((cx - spin_r, cy - spin_r, cx + spin_r, cy + spin_r), fill=(11, 12, 16, 255))
    pin_r = max(2, int(spin_r * 0.52))
    draw.ellipse((cx - pin_r, cy - pin_r, cx + pin_r, cy + pin_r), fill=(235, 238, 244, 255))

    # Minimal tonearm accent on top-right
    arm_x0 = cx + int(disc_r * 0.78)
    arm_y0 = cy - int(disc_r * 0.78)
    arm_x1 = cx + int(disc_r * 0.56)
    arm_y1 = cy + int(disc_r * 0.24)
    piv_r = max(6, int(disc_r * 0.14))
    draw.ellipse(
        (arm_x0 - piv_r, arm_y0 - piv_r, arm_x0 + piv_r, arm_y0 + piv_r),
        fill=(26, 29, 38, 255),
        outline=(255, 255, 255, 90),
        width=max(2, hi // 200),
    )
    draw.line((arm_x0, arm_y0, arm_x1, arm_y1), fill=(236, 238, 244, 230), width=max(4, hi // 85))
    tip_r = max(4, int(disc_r * 0.08))
    draw.ellipse((arm_x1 - tip_r, arm_y1 - tip_r, arm_x1 + tip_r, arm_y1 + tip_r), fill=(232, 184, 120, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def draw_splash_screen() -> Image.Image:
    w, h = 1080, 1920
    img = Image.new("RGBA", (w, h), (7, 8, 12, 255))

    # Soft two-tone ambient Studio glow (champagne gold + twilight indigo)
    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((140, 320, 940, 1120), fill=(96, 68, 148, 72))
    gd.ellipse((240, 560, 860, 1180), fill=(232, 184, 120, 56))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=160))
    img.alpha_composite(glow)

    # Centerpiece Vinyl Emblem
    emblem = draw_vinyl_emblem(440, with_backdrop=False)
    img.alpha_composite(emblem, ((w - 440) // 2, 560))

    # Editorial Wordmark
    draw = ImageDraw.Draw(img)
    serif = _load_font(
        [
            r"C:\Windows\Fonts\georgia.ttf",
            r"C:\Windows\Fonts\times.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
        ],
        84,
    )
    sub_font = _load_font(
        [
            r"C:\Windows\Fonts\segoeuil.ttf",
            r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arial.ttf",
        ],
        28,
    )

    title = "S O N A"
    tb = draw.textbbox((0, 0), title, font=serif)
    tw = tb[2] - tb[0]
    draw.text(((w - tw) // 2, 1080), title, fill=(245, 245, 247, 255), font=serif)

    subtitle = "ATELIER AUDIO REMOTE"
    sb = draw.textbbox((0, 0), subtitle, font=sub_font)
    sw = sb[2] - sb[0]
    draw.text(((w - sw) // 2, 1192), subtitle, fill=(232, 184, 120, 200), font=sub_font)

    return img.convert("RGB")


def main() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    (ANDROID_RES / "mipmap-xxxhdpi").mkdir(parents=True, exist_ok=True)
    (ANDROID_RES / "drawable-nodpi").mkdir(parents=True, exist_ok=True)

    # 1. Windows multi-size .ico + PNG preview
    icon_512 = draw_vinyl_emblem(512, with_backdrop=True)
    icon_512.save(ASSETS_DIR / "sona-icon-512.png")
    icon_512.save(
        ASSETS_DIR / "sona.ico",
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )

    # 2. Android launcher icon & splash assets
    icon_512.save(ANDROID_RES / "mipmap-xxxhdpi" / "ic_launcher.png")
    splash_mark = draw_vinyl_emblem(512, with_backdrop=False)
    splash_mark.save(ANDROID_RES / "drawable-nodpi" / "splash_mark.png")
    splash_screen = draw_splash_screen()
    splash_screen.save(ANDROID_RES / "drawable-nodpi" / "splash_screen.png", quality=92)

    print("ASSETS_GENERATED_OK")


if __name__ == "__main__":
    main()
