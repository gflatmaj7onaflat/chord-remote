# Draws the app icons: ink-blue enclosure, lit red LED, cream footswitch cap.
# usage: python3 tools/make-icons.py  -> src/pwa/icon-*.png (web app), desktop/icon.png and desktop/build/icon.png
import os
from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'pwa')
S = 1024  # draw large, downsample for clean edges


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def hexc(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def draw(maskable):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    # enclosure: vertical gradient, rounded unless maskable (the launcher applies its own mask)
    grad = Image.new('RGBA', (S, S))
    gd = ImageDraw.Draw(grad)
    top, bot = hexc('#26386a'), hexc('#15213f')
    for y in range(S):
        gd.line([(0, y), (S, y)], fill=lerp(top, bot, y / (S - 1)) + (255,))
    mask = Image.new('L', (S, S), 0)
    md = ImageDraw.Draw(mask)
    if maskable:
        md.rectangle([0, 0, S, S], fill=255)
    else:
        pad = round(S * 0.06)
        md.rounded_rectangle([pad, pad, S - pad, S - pad], radius=round(S * 0.2), fill=255)
    img.paste(grad, (0, 0), mask)

    k = 0.78 if maskable else 1.0  # keep the artwork inside the maskable safe zone
    cx = S / 2

    def sc(v):
        return S / 2 + (v - S / 2) * k

    # LED glow + LED
    led_y, led_r = sc(S * 0.27), S * 0.062 * k
    glow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse([cx - led_r * 2.6, led_y - led_r * 2.6, cx + led_r * 2.6, led_y + led_r * 2.6], fill=(255, 75, 62, 120))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.035))
    img = Image.alpha_composite(img, Image.composite(glow, Image.new('RGBA', (S, S), (0, 0, 0, 0)), mask))
    d = ImageDraw.Draw(img)
    d.ellipse([cx - led_r, led_y - led_r, cx + led_r, led_y + led_r], fill=hexc('#ff4b3e') + (255,))
    hr = led_r * 0.38
    d.ellipse([cx - led_r * 0.35 - hr, led_y - led_r * 0.35 - hr, cx - led_r * 0.35 + hr, led_y - led_r * 0.35 + hr], fill=(255, 190, 180, 200))

    # footswitch: shadow, dark ring, metal cap with a radial highlight
    cap_y, cap_r = sc(S * 0.62), S * 0.21 * k
    sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).ellipse([cx - cap_r * 1.05, cap_y - cap_r * 0.85 + S * 0.05 * k, cx + cap_r * 1.05, cap_y + cap_r * 1.15 + S * 0.05 * k], fill=(5, 9, 22, 170))
    sh = sh.filter(ImageFilter.GaussianBlur(S * 0.03))
    img = Image.alpha_composite(img, Image.composite(sh, Image.new('RGBA', (S, S), (0, 0, 0, 0)), mask))
    d = ImageDraw.Draw(img)
    ring = cap_r * 1.12
    d.ellipse([cx - ring, cap_y - ring, cx + ring, cap_y + ring], fill=hexc('#0c1327') + (255,))
    cap = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    cp = cap.load()
    hx, hy = cx - cap_r * 0.3, cap_y - cap_r * 0.35
    c0, c1, c2 = hexc('#f7f3ea'), hexc('#bdb8ac'), hexc('#6f6b65')
    x0, x1, y0, y1 = int(cx - cap_r) - 1, int(cx + cap_r) + 2, int(cap_y - cap_r) - 1, int(cap_y + cap_r) + 2
    for y in range(y0, y1):
        for x in range(x0, x1):
            if (x - cx) ** 2 + (y - cap_y) ** 2 <= cap_r ** 2:
                t = min(1.0, (((x - hx) ** 2 + (y - hy) ** 2) ** 0.5) / (cap_r * 1.55))
                col = lerp(c0, c1, t / 0.52) if t < 0.52 else lerp(c1, c2, (t - 0.52) / 0.48)
                cp[x, y] = col + (255,)
    img = Image.alpha_composite(img, cap)
    return img


os.makedirs(OUT, exist_ok=True)
base = draw(False)
base.resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, 'icon-512.png'))
base.resize((192, 192), Image.LANCZOS).save(os.path.join(OUT, 'icon-192.png'))
draw(True).resize((512, 512), Image.LANCZOS).save(os.path.join(OUT, 'icon-maskable-512.png'))
# desktop app: window icon, and the 1024 px source electron-builder turns into .ico / .icns / Linux sizes
DESK = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'desktop')
os.makedirs(os.path.join(DESK, 'build'), exist_ok=True)
base.resize((512, 512), Image.LANCZOS).save(os.path.join(DESK, 'icon.png'))
base.save(os.path.join(DESK, 'build', 'icon.png'))
# Linux launchers look icons up in the hicolor theme's standard sizes (it has no 1024 px folder)
os.makedirs(os.path.join(DESK, 'build', 'icons'), exist_ok=True)
for n in (16, 24, 32, 48, 64, 128, 256, 512):
    base.resize((n, n), Image.LANCZOS).save(os.path.join(DESK, 'build', 'icons', f'{n}x{n}.png'))
print('icons written to', os.path.normpath(OUT), 'and', os.path.normpath(DESK))
