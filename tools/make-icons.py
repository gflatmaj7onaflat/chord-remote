#!/usr/bin/env python3
"""Draws the app icons: the handwritten character, in MPC2000XL mint on MPC2000XL cream.

The character was traced from a photo of it written in green felt pen: centre lines found from the ink, then each stroke
redrawn here as a smooth curve through the traced points (coordinates are in the 2048 px photo), stroked at one
width with round ends the way the pen left them. Every size is rendered from the same vector with rsvg-convert, so
small icons stay crisp.

  python3 tools/make-icons.py  -> src/pwa/icon-*.png and icon.svg (web app), desktop/icon.png, desktop/build/icon.png
                                  and desktop/build/icons/NxN.png (Linux launchers)
"""
import os, subprocess, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
PWA = os.path.join(HERE, '..', 'src', 'pwa')
DESK = os.path.join(HERE, '..', 'desktop')

CREAM_TOP, CREAM_BOT, CREAM_EDGE = '#f1ecdf', '#e7e0cd', '#d6ceb8'   # MPC2000XL cream
MINT = '#5fb394'                                                    # MPC2000XL mint

# the strokes, in the order and direction they were written; a stroke that turns a corner is split there, so the
# smoothing below keeps the corner as sharp as the pen made it
STROKES = [
    [[(663, 255), (740, 266), (821, 276), (881, 258), (950, 222), (1013, 181), (1040, 178)]],             # arc over the top
    [[(864, 357), (875, 470), (886, 578), (884, 650), (873, 692)]],                                       # upright
    [[(1118, 298), (1128, 318), (1132, 370), (1131, 405)], [(1131, 405), (1110, 423), (1080, 421)]],      # tick, top right
    [[(602, 491), (606, 535), (617, 568)], [(617, 568), (650, 565), (690, 543), (730, 508)], [(730, 508), (748, 522)]],  # check
    [[(930, 655), (873, 692), (801, 742), (736, 756), (686, 786), (637, 818), (597, 843), (551, 874)]],   # sweep down left
    [[(438, 806), (420, 860), (395, 925), (378, 990), (382, 1012)], [(382, 1012), (440, 975), (480, 940), (530, 914)]],  # レ
    [[(556, 967), (607, 1001), (662, 1005), (702, 1018)], [(702, 1018), (688, 1062), (676, 1100), (657, 1150), (634, 1190)]],  # zigzag
    [[(1239, 608), (1254, 618), (1303, 613), (1348, 632), (1395, 665), (1418, 700), (1409, 741), (1376, 772),
      (1330, 795), (1287, 815), (1265, 822)]],                                                            # hook, right
    [[(1166, 897), (1225, 911), (1260, 950), (1322, 977), (1339, 997)],
     [(1339, 997), (1308, 1028), (1255, 1036), (1200, 1056), (1146, 1085), (1071, 1100), (1000, 1125), (940, 1162),
      (880, 1180), (800, 1205), (745, 1240), (690, 1262), (640, 1290), (590, 1313), (545, 1328)],
     [(545, 1328), (528, 1360), (523, 1378)]],                                                            # turn, the long sweep
    [[(1250, 922), (1252, 990), (1256, 1063), (1265, 1200), (1270, 1350), (1278, 1480), (1282, 1600), (1280, 1700), (1274, 1728)],
     [(1274, 1728), (1180, 1731), (1111, 1732), (1040, 1720), (967, 1686)]],                              # long upright, foot
    [[(813, 1321), (860, 1360), (888, 1410), (912, 1428)], [(912, 1428), (960, 1412), (1000, 1395), (1025, 1350), (1055, 1300), (1084, 1247)]],  # check, below
]
PEN = 56  # stroke width in photo pixels: bolder than the pen, so the strokes hold up at launcher sizes


def smooth(seg, spacing=10, sigma=3.0):
    """Even out the tracing's wobble: resample along the line, blur the coordinates, keep both ends where they are."""
    pts, out = [seg[0]], []
    for a, b in zip(seg, seg[1:]):
        L = ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5
        n = max(1, int(L / spacing))
        pts += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
    if len(pts) < 4:
        return pts
    r = int(3 * sigma)
    w = [2.718281828 ** (-(i * i) / (2 * sigma * sigma)) for i in range(-r, r + 1)]
    for i, p in enumerate(pts):
        if i in (0, len(pts) - 1):
            out.append(p)
            continue
        k = min(r, i, len(pts) - 1 - i)          # a narrower window near the ends, so they stay put
        ws = w[r - k:r + k + 1]
        sx = sum(wi * pts[i + j - k][0] for j, wi in enumerate(ws)) / sum(ws)
        sy = sum(wi * pts[i + j - k][1] for j, wi in enumerate(ws)) / sum(ws)
        out.append((sx, sy))
    return out[::3] + ([out[-1]] if (len(out) - 1) % 3 else [])


def path_d(segs):
    """Each corner-to-corner piece as a Catmull-Rom curve, drawn as cubic Béziers."""
    d = ''
    for seg in segs:
        pts = smooth(seg)
        p = [pts[0]] + pts + [pts[-1]]
        d += f'M{pts[0][0]:.1f},{pts[0][1]:.1f}'
        for i in range(1, len(p) - 2):
            p0, p1, p2, p3 = p[i - 1], p[i], p[i + 1], p[i + 2]
            c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
            c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
            d += f' C{c1[0]:.1f},{c1[1]:.1f} {c2[0]:.1f},{c2[1]:.1f} {p2[0]:.1f},{p2[1]:.1f}'
    return d


def svg(maskable, small=False):
    """small: for 48 px and under, a heavier pen and less margin, so the strokes don't thin out to a blur"""
    pen = PEN * (1.75 if small else 1)
    S = 1024
    xs = [x for st in STROKES for seg in st for x, _ in seg]
    ys = [y for st in STROKES for seg in st for _, y in seg]
    x0, x1, y0, y1 = min(xs) - pen / 2, max(xs) + pen / 2, min(ys) - pen / 2, max(ys) + pen / 2
    room = 0.56 if maskable else 0.8 if small else 0.7   # the maskable icon keeps to the launcher's safe circle
    k = room * S / max(x1 - x0, y1 - y0)
    tx, ty = S / 2 - k * (x0 + x1) / 2, S / 2 - k * (y0 + y1) / 2
    if maskable:
        plate = f'<rect width="{S}" height="{S}" fill="url(#cream)"/>'
    else:
        pad, r = S * (0.03 if small else 0.06), S * 0.2
        plate = (f'<rect x="{pad}" y="{pad}" width="{S - 2 * pad}" height="{S - 2 * pad}" rx="{r}" fill="url(#cream)"/>'
                 f'<rect x="{pad + 3}" y="{pad + 3}" width="{S - 2 * pad - 6}" height="{S - 2 * pad - 6}" rx="{r - 3}" fill="none" stroke="{CREAM_EDGE}" stroke-width="6"/>')
    strokes = ''.join(f'<path d="{path_d(s)}"/>' for s in STROKES)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}">'
            f'<defs><linearGradient id="cream" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{CREAM_TOP}"/><stop offset="1" stop-color="{CREAM_BOT}"/></linearGradient></defs>'
            f'{plate}<g transform="translate({tx:.2f},{ty:.2f}) scale({k:.5f})" fill="none" stroke="{MINT}" stroke-width="{pen:.1f}" stroke-linecap="round" stroke-linejoin="round">{strokes}</g></svg>')


def render(svg_text, size, out):
    with tempfile.NamedTemporaryFile('w', suffix='.svg', delete=False) as f:
        f.write(svg_text)
    try:
        subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', out, f.name], check=True)
    finally:
        os.unlink(f.name)


os.makedirs(PWA, exist_ok=True)
base, mask, small = svg(False), svg(True), svg(False, small=True)
with open(os.path.join(PWA, 'icon.svg'), 'w') as f:
    f.write(base)
with open(os.path.join(PWA, 'favicon.svg'), 'w') as f:   # the browser tab shows it at 16-32 px
    f.write(small)
render(base, 512, os.path.join(PWA, 'icon-512.png'))
render(base, 192, os.path.join(PWA, 'icon-192.png'))
render(mask, 512, os.path.join(PWA, 'icon-maskable-512.png'))
# desktop app: window icon, and the 1024 px source electron-builder turns into .ico / .icns / Linux sizes
os.makedirs(os.path.join(DESK, 'build', 'icons'), exist_ok=True)
render(base, 512, os.path.join(DESK, 'icon.png'))
render(base, 1024, os.path.join(DESK, 'build', 'icon.png'))
# Linux launchers look icons up in the hicolor theme's standard sizes (it has no 1024 px folder)
for n in (16, 24, 32, 48, 64, 128, 256, 512):
    render(small if n <= 48 else base, n, os.path.join(DESK, 'build', 'icons', f'{n}x{n}.png'))
print('icons written to', os.path.normpath(PWA), 'and', os.path.normpath(DESK))
