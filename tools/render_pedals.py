#!/usr/bin/env python3
"""Renders the pedal tray's tuner and looper (src/pedals/*.webp).

A small physically based renderer for things seen straight from above. The scene is a height
field in millimetres with a material per pixel: a bare die-cast aluminium box (a 1590BB for the
tuner, a 1590A for the looper), a 3PDT footswitch with its nut and washer, jacks and a power
socket, a black knurled knob, an LED in a chrome bezel and the tuner's window. Light comes from a
studio: softboxes at real distances over a dark floor, so flat faces get gradients the way they
do in a photograph. Reflections are importance-sampled (GGX); shadows on the pedal and the
occlusion of reflections come from horizon maps of the height field, and the shadow on the floor
(the page under the pedal) is a soft drop shadow of its silhouette. Rendered at twice the asset resolution
and averaged down. Noise is tied to the pixel, so the cut-outs for the pressed switch and the lit
LED match the full render around them.

  python3 tools/render_pedals.py [--fast]

Writes the images and prints the positions (CSS pixels) that app.css uses.
"""
import json, math, os, sys
import numpy as np
from PIL import Image
from scipy import ndimage

FAST = '--fast' in sys.argv
OUT_PX_MM = 4.8            # asset pixels per mm; the page shows them at half size, 2.4 CSS px per mm
CSS_PX_MM = OUT_PX_MM / 2
SS = 2                     # supersampling
RES = OUT_PX_MM * SS       # render pixels per mm
KS, KD = (8, 6) if FAST else (28, 14)
DEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'pedals')

FLOOR, ALU, ALU_EDGE, NICKEL, NICKEL_POL, ZINC, CHROME, BLACK, ACRYLIC, LENS, GAP = range(11)
METALS = [ALU, ALU_EDGE, NICKEL, NICKEL_POL, ZINC, CHROME]
# F0 for metals, diffuse albedo for the rest (linear RGB), and GGX roughness
BASE = {FLOOR: (0, 0, 0), ALU: (0.905, 0.91, 0.915), ALU_EDGE: (0.93, 0.935, 0.94), NICKEL: (0.70, 0.67, 0.61),
        NICKEL_POL: (0.74, 0.71, 0.65), ZINC: (0.72, 0.74, 0.76), CHROME: (0.58, 0.59, 0.60), BLACK: (0.016, 0.016, 0.018),
        ACRYLIC: (0.004, 0.004, 0.005), LENS: (0.62, 0.62, 0.64), GAP: (0.008, 0.008, 0.008)}
ROUGH = {FLOOR: 1, ALU: 0.55, ALU_EDGE: 0.2, NICKEL: 0.1, NICKEL_POL: 0.05, ZINC: 0.3, CHROME: 0.07, BLACK: 0.34,
         ACRYLIC: 0.04, LENS: 0.12, GAP: 0.6}


# ---------------------------------------------------------------- the scene: a height field
class Scene:
    def __init__(self, ext):
        x0, x1, y0, y1 = ext
        self.ext = ext
        self.w, self.h = int(round((x1 - x0) * RES)), int(round((y1 - y0) * RES))
        self.xs = (x0 + (np.arange(self.w) + 0.5) / RES).astype(np.float32)
        self.ys = (y0 + (np.arange(self.h) + 0.5) / RES).astype(np.float32)
        self.H = np.zeros((self.h, self.w), np.float32)
        self.M = np.zeros((self.h, self.w), np.int8)

    def window(self, bx0, bx1, by0, by1):
        i0, i1 = max(0, int((bx0 - self.ext[0]) * RES)), min(self.w, int(math.ceil((bx1 - self.ext[0]) * RES)) + 1)
        j0, j1 = max(0, int((by0 - self.ext[2]) * RES)), min(self.h, int(math.ceil((by1 - self.ext[2]) * RES)) + 1)
        X, Y = np.meshgrid(self.xs[i0:i1], self.ys[j0:j1])
        return (slice(j0, j1), slice(i0, i1)), X, Y

    def put(self, box, fn, mat):  # add a part: higher wins
        sl, X, Y = self.window(*box)
        h, m = fn(X, Y)
        Hs, Ms = self.H[sl], self.M[sl]
        top = m & (h > Hs)
        Hs[top] = h[top]
        Ms[top] = mat

    def cut(self, box, fn):  # carve: overwrite
        sl, X, Y = self.window(*box)
        h, m, mats = fn(X, Y)
        Hs, Ms = self.H[sl], self.M[sl]
        Hs[m] = h[m]
        Ms[m] = mats[m]

    def px(self, x, y):  # mm -> CSS px from the image's top left
        return round(float((x - self.ext[0]) * CSS_PX_MM), 1), round(float((y - self.ext[2]) * CSS_PX_MM), 1)


def sd_rrect(X, Y, hw, hh, r):
    qx, qy = np.abs(X) - (hw - r), np.abs(Y) - (hh - r)
    return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r


def enclosure(sc, W, L, Ht, rc, rf=3.0, draft=2.0):
    dw = (Ht - rf) * math.tan(math.radians(draft))

    def fn(X, Y):
        d = sd_rrect(X, Y, W / 2, L / 2, rc)
        t = np.clip(d + rf, 0, rf)
        h = np.where(d <= 0, Ht - rf + np.sqrt(np.maximum(rf * rf - t * t, 0)), (Ht - rf) * (1 - d / dw))
        return h.astype(np.float32), d <= dw
    sc.put((-W / 2 - dw - 1, W / 2 + dw + 1, -L / 2 - dw - 1, L / 2 + dw + 1), fn, ALU)
    return dw


def window(sc, cx, cy, ww, wl, r, Ht, depth=1.6, ch=0.5):
    def fn(X, Y):
        d = sd_rrect(X - cx, Y - cy, ww / 2, wl / 2, r)
        inside, cham = d <= 0, (d > 0) & (d < ch)
        h = np.where(inside, Ht - depth, Ht - (ch - d)).astype(np.float32)
        return h, inside | cham, np.where(inside, ACRYLIC, ALU_EDGE).astype(np.int8)
    sc.cut((cx - ww / 2 - 1, cx + ww / 2 + 1, cy - wl / 2 - 1, cy + wl / 2 + 1), fn)


def footswitch(sc, cx, cy, Ht, down=0.0, rot=11.0):
    zw = Ht + 0.8; zn = zw + 2.8; zb = zn + 2.2; za = zb + 4.4 - down
    th = [math.radians(rot + 60 * k) for k in range(3)]
    box = (cx - 9.8, cx + 9.8, cy - 9.8, cy + 9.8)

    def polar(X, Y):
        return np.hypot(X - cx, Y - cy)

    def washer(X, Y):  # flat washer with a rounded rim
        R = polar(X, Y)
        e = np.clip(R - 9.15, 0, 0.35)
        return (zw - 0.35 + np.sqrt(np.maximum(0.1225 - e * e, 0))).astype(np.float32), (R >= 6.1) & (R <= 9.5)

    def nut(X, Y):  # 14 mm hex nut, 30° chamfer on top
        dx, dy = X - cx, Y - cy
        R = np.hypot(dx, dy)
        hx = np.maximum.reduce([np.abs(dx * math.cos(t) + dy * math.sin(t)) for t in th])
        h = np.maximum(zn - np.maximum(R - 6.55, 0) * math.tan(math.radians(30)), zw + 0.05)
        return h.astype(np.float32), (hx <= 7.0) & (R >= 6.1)

    def bushing(X, Y):  # threaded bushing, 45° chamfer on its rim
        R = polar(X, Y)
        return (zb - np.maximum(R - 5.75, 0)).astype(np.float32), (R > 5.12) & (R <= 6.1)

    def gap(X, Y):  # the clearance between plunger and bushing
        R = polar(X, Y)
        return np.full(X.shape, zb - 1.2, np.float32), (R > 4.85) & (R <= 5.12)

    def actuator(X, Y):  # nickel plunger cap, slightly domed, rounded rim
        R = polar(X, Y)
        dome = za + 0.6 * np.clip(1 - (R / 3.75) ** 2, 0, 1)
        t = np.clip(R - 3.75, 0, 1.1)
        fil = za - 1.1 + np.sqrt(np.maximum(1.21 - t * t, 0))
        return np.where(R <= 3.75, dome, fil).astype(np.float32), R <= 4.85

    for fn, mat in [(washer, ZINC), (nut, NICKEL), (bushing, NICKEL), (gap, GAP), (actuator, NICKEL_POL)]:
        sc.put(box, fn, mat)


def toggle(sc, cx, cy, Ht, lever=None, tilt=17.0, rot=4.0):
    """A mini toggle switch: keyed washer, hex nut, threaded bushing, and its nickel bat lever thrown left (-1) or
    right (+1); without one, only what stays put."""
    zw = Ht + 0.5; zn = zw + 1.8; zb = zn + 1.4
    th = [math.radians(rot + 60 * k) for k in range(3)]
    box = (cx - 7.5, cx + 7.5, cy - 7.5, cy + 7.5)

    def washer(X, Y):
        R = np.hypot(X - cx, Y - cy)
        return np.full(X.shape, zw, np.float32), (R >= 3.3) & (R <= 5.6)

    def nut(X, Y):
        dx, dy = X - cx, Y - cy
        R = np.hypot(dx, dy)
        hx = np.maximum.reduce([np.abs(dx * math.cos(t) + dy * math.sin(t)) for t in th])
        h = np.maximum(zn - np.maximum(R - 4.05, 0) * math.tan(math.radians(30)), zw + 0.05)
        return h.astype(np.float32), (hx <= 4.3) & (R >= 3.25)

    def bushing(X, Y):
        R = np.hypot(X - cx, Y - cy)
        return (zb - np.maximum(R - 2.95, 0)).astype(np.float32), (R > 2.1) & (R <= 3.25)

    def bore(X, Y):
        R = np.hypot(X - cx, Y - cy)
        return np.full(X.shape, zb - 1.0, np.float32), R <= 2.1
    for fn, mat in [(washer, ZINC), (nut, NICKEL), (bushing, NICKEL), (bore, GAP)]:
        sc.put(box, fn, mat)
    if lever:
        a = math.radians(tilt)
        B = np.array([cx, cy, zb - 0.6])
        D = np.array([lever * math.sin(a), 0.0, math.cos(a)])

        def bat(X, Y):  # a slightly flared shaft with a rounded end, as a run of spheres
            h = np.full(X.shape, -np.inf, np.float32)
            for t in np.linspace(0, 1, 80):
                P = B + D * 10.5 * t
                r = 1.4 + 0.25 * t
                d2 = (X - P[0]) ** 2 + (Y - P[1]) ** 2
                h = np.maximum(h, np.where(d2 < r * r, P[2] + np.sqrt(np.maximum(r * r - d2, 0)), -np.inf))
            return h.astype(np.float32), np.isfinite(h)
        sc.put(box, bat, NICKEL_POL)


def knob(sc, cx, cy, Ht, R0=7.6, Hk=14.0, n=32, depth=0.16, rf=1.7):
    zk = Ht + Hk

    def fn(X, Y):  # a smooth rounded top; the knurling only shows in the outline
        dx, dy = X - cx, Y - cy
        R = np.hypot(dx, dy)
        t = (np.arctan2(dy, dx) / (2 * np.pi) * n) % 1.0
        Rk = R0 - depth * np.abs(2 * t - 1)
        e = np.clip(R - (R0 - rf), 0, rf)
        rim = zk - rf + np.sqrt(np.maximum(rf * rf - e * e, 0))
        top = zk + 0.45 * np.clip(1 - (R / (R0 - rf)) ** 2, 0, 1)
        return np.where(R < R0 - rf, top, rim).astype(np.float32), R <= Rk
    sc.put((cx - R0 - .3, cx + R0 + .3, cy - R0 - .3, cy + R0 + .3), fn, BLACK)


def led(sc, cx, cy, Ht):
    box = (cx - 4.5, cx + 4.5, cy - 4.5, cy + 4.5)

    def bezel(X, Y):
        R = np.hypot(X - cx, Y - cy)
        u = (R - 3.45) / 0.8
        return (Ht + 0.2 + 1.3 * np.sqrt(np.maximum(1 - u * u, 0))).astype(np.float32), (R >= 2.65) & (R <= 4.25)

    def gap(X, Y):
        R = np.hypot(X - cx, Y - cy)
        return np.full(X.shape, Ht + 0.3, np.float32), (R > 2.5) & (R < 2.65)

    def lens(X, Y):
        R = np.hypot(X - cx, Y - cy)
        return (Ht + 0.9 + 0.8 * np.sqrt(np.maximum(6.25 - R * R, 0))).astype(np.float32), R <= 2.5
    for fn, mat in [(bezel, CHROME), (gap, GAP), (lens, LENS)]:
        sc.put(box, fn, mat)


def side_jack(sc, xwall, side, cy, cz):
    """A 1/4" jack through a side wall: washer, hex nut (flat on top), threaded sleeve."""
    def span(a, b, r):
        lo, hi = sorted([xwall + side * a, xwall + side * b])
        return (lo - .2, hi + .2, cy - r - .3, cy + r + .3)

    def cyl(a, b, r, thread=0.0, pitch=0.8):
        def fn(X, Y):
            dy, u = Y - cy, (X - xwall) * side
            rr = r + thread * np.sin(2 * np.pi * u / pitch) if thread else r
            return (cz + np.sqrt(np.maximum(rr * rr - dy * dy, 0))).astype(np.float32), (u >= a) & (u <= b) & (np.abs(dy) < rr)
        return fn

    def nut(a, b, af):
        s, rc = af / (2 * math.sqrt(3)), af / math.sqrt(3)

        def fn(X, Y):
            dy, u = np.abs(Y - cy), (X - xwall) * side
            h = np.where(dy <= s, af / 2, af / 2 - (dy - s) * math.tan(math.radians(60)))
            e = np.minimum(u - a, b - u)
            h = h - np.maximum(0.35 - e, 0) * 1.2
            return (cz + h).astype(np.float32), (u >= a) & (u <= b) & (dy <= rc)
        return fn
    sc.put(span(-0.5, 0.9, 8.0), cyl(-0.5, 0.9, 8.0), ZINC)
    sc.put(span(0.9, 3.9, 7.4), nut(0.9, 3.9, 12.7), NICKEL)
    sc.put(span(3.9, 8.4, 4.9), cyl(3.9, 8.4, 4.75, thread=0.09), NICKEL)


def dc_jack(sc, ywall, cx, cz):
    """A panel-mount power socket through the top wall: knurled plastic nut, barrel."""
    def body(X, Y):
        dx, u = X - cx, ywall - Y
        phi = np.arcsin(np.clip(dx / 5.6, -1, 1))
        r = 5.5 + 0.1 * np.abs(np.sin(14 * phi))
        return (cz + np.sqrt(np.maximum(r * r - dx * dx, 0))).astype(np.float32), (u >= -0.5) & (u <= 4.0) & (np.abs(dx) < r)

    def barrel(X, Y):
        dx, u = X - cx, ywall - Y
        return (cz + np.sqrt(np.maximum(17.6 - dx * dx, 0))).astype(np.float32), (u > 4.0) & (u <= 6.6) & (np.abs(dx) < 4.2)
    box = (cx - 6, cx + 6, ywall - 7, ywall + 0.6)
    sc.put(box, body, BLACK)
    sc.put(box, barrel, BLACK)


# ---------------------------------------------------------------- the pedals
def tuner_scene(down=0.0, lever=None):
    W, L, Ht, rc = 94.0, 119.5, 34.0, 6.0
    sc = Scene((-W / 2 - 13, W / 2 + 21, -L / 2 - 9, L / 2 + 19))
    dw = enclosure(sc, W, L, Ht, rc)
    win = dict(cx=0.0, cy=-25.0, ww=74.0, wl=46.0, r=3.0)
    window(sc, win['cx'], win['cy'], win['ww'], win['wl'], win['r'], Ht)
    footswitch(sc, 0.0, 32.0, Ht, down=down, rot=8)
    toggle(sc, 0.0, 10.5, Ht, lever=lever)              # poly / mono
    side_jack(sc, W / 2 + dw * 0.5, 1, -22.0, 17.0)
    side_jack(sc, -W / 2 - dw * 0.5, -1, -22.0, 17.0)
    dc_jack(sc, -L / 2 - dw * 0.5, 0.0, 20.0)
    sc.meta = dict(W=W, L=L, Ht=Ht, switch=(0.0, 32.0), window=win, toggle=(0.0, 10.5))
    return sc


def looper_scene(down=0.0):
    W, L, Ht, rc = 38.5, 92.6, 31.0, 4.5
    sc = Scene((-W / 2 - 13, W / 2 + 21, -L / 2 - 9, L / 2 + 19))
    dw = enclosure(sc, W, L, Ht, rc, rf=2.8)
    led(sc, 0.0, -35.0, Ht)
    knob(sc, 0.0, -15.5, Ht)
    footswitch(sc, 0.0, 24.5, Ht, down=down, rot=17)
    side_jack(sc, W / 2 + dw * 0.5, 1, -13.0, 15.5)
    side_jack(sc, -W / 2 - dw * 0.5, -1, -13.0, 15.5)
    dc_jack(sc, -L / 2 - dw * 0.5, 0.0, 18.5)
    sc.meta = dict(W=W, L=L, Ht=Ht, switch=(0.0, 24.5), knob=(0.0, -15.5, 7.6), led=(0.0, -35.0))
    return sc


def finish(sc, seed):
    """Surface texture: the raw casting's grain and mottling, a little on everything else."""
    rng = np.random.default_rng(seed)
    fine = ndimage.gaussian_filter(rng.standard_normal(sc.H.shape).astype(np.float32), 1.3)
    fine /= fine.std()
    low = ndimage.gaussian_filter(rng.standard_normal(sc.H.shape).astype(np.float32), 14)
    low /= low.std()
    alu = sc.M == ALU
    gy, gx = np.gradient(sc.H, 1 / RES)
    flat = np.clip((1 / np.sqrt(1 + gx * gx + gy * gy) - 0.8) / 0.15, 0, 1)   # grain on the faces, not the rounded rim
    sc.H += np.where(alu, (0.0011 * fine + 0.0012 * low) * flat, np.where(sc.M == ACRYLIC, 0, 0.0004 * fine)).astype(np.float32)
    sc.rough = np.array([ROUGH[m] for m in range(11)], np.float32)[sc.M] + np.where(alu, 0.02 * low, 0).astype(np.float32)
    sc.tint = (1 + np.where(alu, 0.008 * low, 0)).astype(np.float32)


# ---------------------------------------------------------------- the studio
def softbox(azim, elev, dist, a, b, rad):
    d = np.array([math.cos(math.radians(elev)) * math.cos(math.radians(azim)),
                  math.cos(math.radians(elev)) * math.sin(math.radians(azim)), math.sin(math.radians(elev))])
    C = d * dist
    F = -d                                   # faces the pedal
    U = np.cross(F, [0, 0, 1.0]); U /= np.linalg.norm(U)
    V = np.cross(U, F)
    return dict(C=C.astype(np.float32), F=F.astype(np.float32), U=U.astype(np.float32), V=V.astype(np.float32),
                a=a, b=b, rad=np.array(rad, np.float32))


# y grows down the image, so the top left is azimuth 225°
LIGHTS = [softbox(228, 66, 320, 170, 130, (0.95, 0.93, 0.9)),     # overhead scrim; its edge crosses the zenith
          softbox(228, 46, 450, 170, 130, (1.5, 1.46, 1.4)),      # key: big softbox, top left
          softbox(8, 28, 460, 70, 170, (0.75, 0.78, 0.82)),       # fill strip, right
          softbox(80, 17, 520, 230, 40, (1.05, 1.03, 1.0)),       # kicker, low at the front
          softbox(270, 24, 480, 210, 38, (0.6, 0.6, 0.62))]       # strip at the back


def environment(P, l):
    up = np.clip(l[:, 2], 0, 1)
    cam = np.clip((np.degrees(np.arccos(np.clip(up, -1, 1))) - 4) / 4, 0, 1)   # the camera, straight overhead
    L = np.where(l[:, 2:3] > 0, ((0.14 + 0.06 * up) * (0.55 + 0.45 * cam))[:, None] * np.array([0.98, 1.0, 1.04], np.float32), 0.17)  # ceiling, walls, a light table
    for sb in LIGHTS:
        dF = l @ sb['F']
        t = ((sb['C'] - P) @ sb['F']) / np.where(dF < -1e-4, dF, -1e-4)
        q = P + t[:, None] * l - sb['C']
        u, v = np.abs(q @ sb['U']), np.abs(q @ sb['V'])
        m = (dF < -1e-4) & (t > 0)
        edge = np.clip((sb['a'] - u) / 25, 0, 1) * np.clip((sb['b'] - v) / 20, 0, 1)
        L = L + (m * edge)[:, None] * sb['rad']
    return L


# ---------------------------------------------------------------- shadows: horizon maps
NA = 32


def horizons(H, down=2):
    h, w = H.shape
    Hd = H[:h // down * down, :w // down * down].reshape(h // down, down, w // down, down).max(axis=(1, 3))
    r = RES / down
    dists = sorted(set(np.round(np.geomspace(1, 85 * r, 70)).astype(int)))
    hor = np.empty((NA,) + Hd.shape, np.float32)
    for a in range(NA):
        ang = 2 * math.pi * a / NA
        dx, dy = math.cos(ang), math.sin(ang)
        best = np.full(Hd.shape, -4.0, np.float32)
        seen = set()
        for s in dists:
            ox, oy = int(round(dx * s)), int(round(dy * s))
            if (ox, oy) in seen or (ox == 0 and oy == 0):
                continue
            seen.add((ox, oy))
            sh = np.zeros_like(Hd)
            ys0, ys1 = max(0, -oy), min(Hd.shape[0], Hd.shape[0] - oy)
            xs0, xs1 = max(0, -ox), min(Hd.shape[1], Hd.shape[1] - ox)
            if ys1 <= ys0 or xs1 <= xs0:
                continue
            sh[ys0:ys1, xs0:xs1] = Hd[ys0 + oy:ys1 + oy, xs0 + ox:xs1 + ox]
            np.maximum(best, (sh - Hd) / (math.hypot(ox, oy) / r), out=best)
        hor[a] = best
    return hor.reshape(NA, -1), Hd.shape, down


def visibility(hz, q, l):
    hor, shape, down = hz
    az = np.arctan2(l[:, 1], l[:, 0]) / (2 * np.pi) * NA % NA
    i0 = np.floor(az).astype(np.int32) % NA
    f = (az - np.floor(az)).astype(np.float32)
    hv = (1 - f) * hor[i0, q] + f * hor[(i0 + 1) % NA, q]
    tanE = l[:, 2] / np.maximum(np.hypot(l[:, 0], l[:, 1]), 1e-5)
    # a ray heading down from a wall meets the table, not the box
    return np.where(l[:, 2] <= 0.02, 1, np.clip((tanE - hv) / 0.07 + 0.5, 0, 1))


# ---------------------------------------------------------------- shading
G2 = 1.32471795724474602596


def seq(k):
    return (0.5 + k / G2) % 1, (0.5 + k / G2 / G2) % 1


def frame(n):
    s = np.where(n[:, 2] >= 0, 1.0, -1.0).astype(np.float32)
    a = -1.0 / (s + n[:, 2])
    b = n[:, 0] * n[:, 1] * a
    t = np.stack([1 + s * n[:, 0] ** 2 * a, s * b, -s * n[:, 0]], 1)
    bt = np.stack([b, s + n[:, 1] ** 2 * a, -n[:, 1]], 1)
    return t, bt


def aces(x):
    return np.clip((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0, 1)


def srgb(x):
    return np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.maximum(x, 0), 1 / 2.4) - 0.055)


EXPOSURE = 1.15


def floor_shadow(sc):
    if not hasattr(sc, 'shadow'):
        sil = (sc.H > 0.3).astype(np.float32)
        near = ndimage.gaussian_filter(sil, 1.0 * RES)
        far = ndimage.gaussian_filter(ndimage.shift(sil, (5.5 * RES, 3.5 * RES), order=0), 5.5 * RES)
        sc.shadow = np.clip(0.55 * near + 0.62 * far, 0, 0.88).astype(np.float32)
    return sc.shadow


BASE_ARR = np.array([BASE[m] for m in range(11)], np.float32)
LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)


def render(sc, sel=None, emit=None, seed=7):
    """RGBA (display-referred colour, coverage or shadow in alpha) for a rectangle of pixels (rows j0:j1, cols i0:i1)."""
    if not hasattr(sc, 'rough'):
        finish(sc, seed)
    H, M = sc.H, sc.M
    hz = horizons(H)
    gy, gx = np.gradient(H, 1 / RES)
    j0, j1, i0, i1 = sel if sel else (0, sc.h, 0, sc.w)
    jj, ii = [a.ravel() for a in np.mgrid[j0:j1, i0:i1]]
    flat = jj * sc.w + ii
    hh, hw = hz[1]
    q_all = (np.minimum(jj // hz[2], hh - 1) * hw + np.minimum(ii // hz[2], hw - 1)).astype(np.int64)
    mat_all = M.ravel()[flat]
    off_all = np.random.default_rng(seed).random((sc.h * sc.w, 2), dtype=np.float32)[flat]
    floor_all, metal_all = mat_all == FLOOR, np.isin(mat_all, METALS)
    col = np.zeros((len(flat), 3), np.float32)
    alpha = np.ones(len(flat), np.float32)
    bounce = np.float32(0.045)

    def gather(idx):
        f = flat[idx]
        n = np.stack([-gx.ravel()[f], -gy.ravel()[f], np.ones(len(f), np.float32)], 1)
        n /= np.linalg.norm(n, axis=1, keepdims=True)
        P = np.stack([sc.xs[ii[idx]], sc.ys[jj[idx]], H.ravel()[f] + 0.02], 1).astype(np.float32)
        return n.astype(np.float32), P, q_all[idx], off_all[idx]

    # reflections, on everything but the floor
    idx = np.nonzero(~floor_all)[0]
    if len(idx):
        n, P, q, off = gather(idx)
        mat = mat_all[idx]
        base = BASE_ARR[mat] * sc.tint.ravel()[flat[idx]][:, None]
        F0 = np.where(metal_all[idx][:, None], base, 0.04).astype(np.float32)
        a = np.maximum(sc.rough.ravel()[flat[idx]] ** 2, 0.0025)
        nv = np.maximum(n[:, 2], 1e-3)
        t, bt = frame(n)

        def G1(x):
            return 2 * x / (x + np.sqrt(a * a + (1 - a * a) * x * x))
        acc = np.zeros((len(idx), 3), np.float32)
        for k in range(KS):
            s1, s2 = seq(k)
            u1, u2 = (off[:, 0] + s1) % 1, (off[:, 1] + s2) % 1
            phi = 2 * np.pi * u1
            ct = np.sqrt((1 - u2) / (1 + (a * a - 1) * u2))
            st = np.sqrt(np.maximum(1 - ct * ct, 0))
            hv = t * (st * np.cos(phi))[:, None] + bt * (st * np.sin(phi))[:, None] + n * ct[:, None]
            vh = np.maximum(hv[:, 2], 1e-4)
            l = 2 * vh[:, None] * hv
            l[:, 2] -= 1
            nl = np.einsum('ij,ij->i', n, l)
            Fr = F0 + (1 - F0) * ((1 - vh) ** 5)[:, None]
            w = Fr * (G1(nv) * G1(np.maximum(nl, 1e-4)) * vh / (np.maximum(ct, 1e-4) * nv))[:, None]
            vis = visibility(hz, q, l)
            Li = environment(P, l) * vis[:, None] + bounce * (1 - vis)[:, None]
            acc += np.where((nl > 0)[:, None], w * Li, 0)
        col[idx] += acc / KS
    # diffuse light on the plastics
    idx = np.nonzero(~metal_all & ~floor_all)[0]
    if len(idx):
        n, P, q, off = gather(idx)
        t, bt = frame(n)
        diff = np.zeros((len(idx), 3), np.float32)
        kd = KD * 3
        for k in range(kd):
            s1, s2 = seq(k + 101)
            u1, u2 = (off[:, 1] + s1) % 1, (off[:, 0] + s2) % 1
            r, phi = np.sqrt(u1), 2 * np.pi * u2
            l = t * (r * np.cos(phi))[:, None] + bt * (r * np.sin(phi))[:, None] + n * np.sqrt(np.maximum(1 - u1, 0))[:, None]
            vis = visibility(hz, q, l)
            Le = environment(P, l)
            diff += Le * vis[:, None] + bounce * (1 - vis)[:, None]
        col[idx] += BASE_ARR[mat_all[idx]] * diff / kd * 0.96
    # the floor: a soft drop shadow from the silhouette, close and dark under the box, wide and light below right
    alpha[floor_all] = floor_shadow(sc).ravel()[flat[floor_all]]
    if emit is not None:
        idx = np.nonzero(~floor_all)[0]
        n, P, q, off = gather(idx)
        col[idx] += emit(P, n, mat_all[idx], hz, q)
    rgb = srgb(aces(col * EXPOSURE))
    if emit is not None:  # the lit lens: its own colour, with a little of the lens's gloss on top
        lens = np.nonzero(mat_all == LENS)[0]
        if len(lens):
            P = np.stack([sc.xs[ii[lens]], sc.ys[jj[lens]]], 1)
            rgb[lens] = np.clip(emit.lens(P) * 0.9 + rgb[lens] * 0.18, 0, 1)
    rgb[floor_all] = 0
    return np.concatenate([rgb, alpha[:, None]], 1).reshape(j1 - j0, i1 - i0, 4).astype(np.float32)


def downsample(img):
    h, w = img.shape[0] // SS * SS, img.shape[1] // SS * SS
    img = img[:h, :w]
    a = img[..., 3:4]
    pm = np.concatenate([img[..., :3] * a, a], 2)
    pm = pm.reshape(h // SS, SS, w // SS, SS, 4).mean(axis=(1, 3))
    rgb = pm[..., :3] / np.maximum(pm[..., 3:4], 1e-6)
    return np.concatenate([rgb, pm[..., 3:4]], 2)


def save(img, name, feather_mm=0.0):
    img = downsample(img)
    if feather_mm:
        h, w = img.shape[:2]
        e = feather_mm * OUT_PX_MM
        yy, xx = np.mgrid[0:h, 0:w]
        d = np.minimum.reduce([xx + 0.5, yy + 0.5, w - xx - 0.5, h - yy - 0.5])
        img[..., 3] *= np.clip(d / e, 0, 1) ** 1.5
    im = Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8), 'RGBA')
    os.makedirs(DEST, exist_ok=True)
    path = os.path.join(DEST, name + '.webp')
    im.save(path, 'WEBP', quality=92, method=6, alpha_quality=100)
    print(f'  {name}.webp {im.size[0]}x{im.size[1]} {os.path.getsize(path) // 1024} KB')
    return im


def edge_fade(sc, img):
    """Let the floor shadow fade out before the image's edge."""
    h, w = img.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.minimum.reduce([xx, yy, w - 1 - xx, h - 1 - yy]) / RES
    img[..., 3] = np.where(sc.M[:h, :w] == FLOOR, img[..., 3] * np.clip(d / 6, 0, 1), img[..., 3])
    return img


def crop_rows(sc, cx, cy, half):
    i0 = int(((cx - half) - sc.ext[0]) * RES) // SS * SS
    j0 = int(((cy - half) - sc.ext[2]) * RES) // SS * SS
    size = int(2 * half * RES) // SS * SS
    return (j0, j0 + size, i0, i0 + size)


def led_light(cx, cy, z, rgb, power, rim, hot):
    """The lit LED: its light on the bezel and the box around it (linear), and the lens itself, set in display
    colour so the tone curve doesn't wash it out: saturated at the rim, hot in the middle."""
    rgb, rim, hot = (np.array(c, np.float32) for c in (rgb, rim, hot))

    def lens_colour(P):
        core = np.clip(1 - ((P[:, 0] - cx) ** 2 + (P[:, 1] - cy) ** 2) / 6.25, 0, 1) ** 1.6
        return rim * (1 - core[:, None]) + hot * core[:, None]

    def emit(P, n, mat, hz, q):
        d = np.array([cx, cy, z], np.float32) - P
        dist2 = np.maximum(np.einsum('ij,ij->i', d, d), 0.3)
        l = d / np.sqrt(dist2)[:, None]
        nl = np.clip(np.einsum('ij,ij->i', n, l), 0, 1)
        h = l + np.array([0, 0, 1], np.float32)
        h /= np.linalg.norm(h, axis=1, keepdims=True)
        nh = np.clip(np.einsum('ij,ij->i', n, h), 0, 1)
        lens = mat == LENS
        spill = rgb * power * (16.0 / dist2[:, None]) * (0.3 * nl + 1.2 * nh ** 16 + 0.12)[:, None]
        return np.where(lens[:, None], 0, spill)
    emit.lens = lens_colour
    return emit


def main():
    geo = {}
    for name, make, extra in [('tuner', tuner_scene, {}), ('looper', looper_scene, {})]:
        print(name)
        sc = make()
        full = edge_fade(sc, render(sc))
        save(full, name)
        m = sc.meta
        g = dict(size=[round(sc.w / RES * CSS_PX_MM, 1), round(sc.h / RES * CSS_PX_MM, 1)],
                 box=[*sc.px(-m['W'] / 2, -m['L'] / 2), round(m['W'] * CSS_PX_MM, 1), round(m['L'] * CSS_PX_MM, 1)])
        # the pressed switch
        sx, sy = m['switch']
        rows = crop_rows(sc, sx, sy, 15)
        save(render(make(down=1.6), sel=rows), name + '-down', feather_mm=3)  # same seed, so the same texture and noise
        g['down'] = [*sc.px(sc.xs[rows[2]] - 0.5 / RES, sc.ys[rows[0]] - 0.5 / RES), round(float((rows[3] - rows[2]) / RES * CSS_PX_MM), 1)]
        g['switch'] = [*sc.px(sx, sy), round(9.5 * CSS_PX_MM, 1)]
        if 'toggle' in m:  # the toggle's lever, each way
            tx, ty = m['toggle']
            rows = crop_rows(sc, tx, ty, 12)
            for side, label in [(-1, 'poly'), (1, 'mono')]:
                save(render(make(lever=side), sel=rows), name + '-toggle-' + label, feather_mm=3)
            g['toggle'] = [*sc.px(sc.xs[rows[2]] - 0.5 / RES, sc.ys[rows[0]] - 0.5 / RES), round(float((rows[3] - rows[2]) / RES * CSS_PX_MM), 1), *sc.px(tx, ty)]
        if 'window' in m:
            w = m['window']
            g['window'] = [*sc.px(w['cx'] - w['ww'] / 2, w['cy'] - w['wl'] / 2), round(w['ww'] * CSS_PX_MM, 1), round(w['wl'] * CSS_PX_MM, 1), round(w['r'] * CSS_PX_MM, 1)]
        if 'knob' in m:
            kx, ky, kr = m['knob']
            g['knob'] = [*sc.px(kx, ky), round(kr * CSS_PX_MM, 1)]
        if 'led' in m:
            lx, ly = m['led']
            rows = crop_rows(sc, lx, ly, 13)
            for colour, rgb, rim, hot in [('violet', (0.42, 0.16, 1.0), (0.55, 0.3, 1.0), (0.93, 0.86, 1.0)),
                                          ('red', (1.0, 0.09, 0.04), (1.0, 0.16, 0.1), (1.0, 0.82, 0.74))]:
                save(render(sc, sel=rows, emit=led_light(lx, ly, m['Ht'] + 2.2, rgb, 1.0, rim, hot)), name + '-led-' + colour, feather_mm=4)
            g['led'] = [*sc.px(sc.xs[rows[2]] - 0.5 / RES, sc.ys[rows[0]] - 0.5 / RES), round(float((rows[3] - rows[2]) / RES * CSS_PX_MM), 1), *sc.px(lx, ly)]
        geo[name] = g
    print(json.dumps(geo))


if __name__ == '__main__':
    main()
