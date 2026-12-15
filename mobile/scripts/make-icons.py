"""Draw the Boardroom Chaos icon set (PWA + Android launcher/adaptive layers) with Pillow.

    python3 mobile/scripts/make-icons.py

Writes public/icons/*.png and mobile/resources/android/res/**. Re-run after changing the design.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
NAVY, NAVY2 = (11, 16, 32), (30, 42, 84)
GOLD, GOLD_DARK, GOLD_LIGHT = (251, 191, 36), (180, 110, 10), (253, 230, 138)
GREEN = (52, 211, 153)
SS = 4  # supersampling


def glyph(size, scale=1.0):
    """Coin stack with a rising trend arrow, on a transparent canvas."""
    S = size * SS
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = S / 100 * scale
    cx, cy = S / 2, S / 2

    def P(x, y):
        return (cx + x * u, cy + y * u)

    # coins: three stacked, bottom first
    for i, y in enumerate([22, 12, 2]):
        x0, y0 = P(-30, y - 9)
        x1, y1 = P(10, y + 9)
        d.rounded_rectangle([x0, y0 + 9 * u, x1, y1 + 4 * u], radius=4 * u, fill=GOLD_DARK)
        d.ellipse([x0, y0 + 4 * u, x1, y1 + 4 * u], fill=GOLD_DARK)
        d.ellipse([x0, y0, x1, y1], fill=GOLD)
        d.ellipse([x0 + 7 * u, y0 + 3 * u, x1 - 7 * u, y1 - 3 * u], outline=GOLD_LIGHT, width=int(1.6 * u))
    # trend arrow
    pts = [P(-34, 30), P(-12, 4), P(4, 14), P(30, -22)]
    d.line(pts, fill=GREEN, width=int(7 * u), joint="curve")
    for p in pts[:-1]:
        r = 3.5 * u
        d.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=GREEN)
    tip = P(36, -30)
    d.polygon([tip, P(16, -26), P(31, -10)], fill=GREEN)
    return img.resize((size, size), Image.LANCZOS)


def background(size, rounded=False):
    S = size * SS
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        t = y / S
        gd.line([(0, y), (S, y)], fill=tuple(int(NAVY2[i] * (1 - t) + NAVY[i] * t) for i in range(3)) + (255,))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22) if rounded else 0, fill=255)
    img.paste(grad, (0, 0), mask)
    return img.resize((size, size), Image.LANCZOS)


def compose(size, rounded=False, glyph_scale=1.0, circle=False):
    img = background(size, rounded)
    if circle:
        mask = Image.new("L", (size * SS, size * SS), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, size * SS - 1, size * SS - 1], fill=255)
        img.putalpha(mask.resize((size, size), Image.LANCZOS))
    g = glyph(size, glyph_scale)
    shadow = g.split()[3].filter(ImageFilter.GaussianBlur(size / 60))
    dark = Image.new("RGBA", (size, size), (0, 0, 0, 120))
    img.alpha_composite(Image.composite(dark, Image.new("RGBA", (size, size), (0, 0, 0, 0)), shadow), (0, int(size / 80)))
    img.alpha_composite(g)
    return img


def save(img, path):
    path = ROOT / path
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, optimize=True)
    print("wrote", path.relative_to(ROOT))


# PWA: rounded "any" icons, and full-bleed maskable ones (glyph inside the 80% safe zone)
save(compose(192, rounded=True), "public/icons/icon-192.png")
save(compose(512, rounded=True), "public/icons/icon-512.png")
save(compose(512, glyph_scale=0.8), "public/icons/maskable-512.png")
save(compose(180, glyph_scale=0.9).convert("RGB"), "public/icons/apple-touch-icon.png")

# Android legacy launcher icons and adaptive-icon foregrounds (108dp, content within the central 66dp)
res = "mobile/resources/android/res"
for density, launcher, fg in [("mdpi", 48, 108), ("hdpi", 72, 162), ("xhdpi", 96, 216), ("xxhdpi", 144, 324), ("xxxhdpi", 192, 432)]:
    save(compose(launcher, rounded=True, glyph_scale=0.95), f"{res}/mipmap-{density}/ic_launcher.png")
    save(compose(launcher, circle=True, glyph_scale=0.85), f"{res}/mipmap-{density}/ic_launcher_round.png")
    save(glyph(fg, 0.62), f"{res}/mipmap-{density}/ic_launcher_foreground.png")
