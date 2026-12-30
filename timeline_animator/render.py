"""Draw the video: tilted map camera, glowing routes, vehicle, counter, labels."""
import math
import multiprocessing as mp
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import gaussian_filter1d

from . import basemap
from .basemap import merc
from .data import FLY

VW, VH, FPS = 1080, 1920, 30
CY, TILT, DIST = 850, math.radians(33), 2300.0
OUTRO, GAP = 5.2, .34
COLORS = ["FF8A1F", "19E3FF", "FF3DA5", "9BFF3C", "FFD21F", "2BFFB0", "B58CFF", "FF5C5C",
          "4DA8FF", "F4FF61", "FF7AF0", "3DFFE0", "FFA766", "7DFF8A", "C77DFF", "FF4D7E"]
COLORS = [tuple(int(c[i:i + 2], 16) for i in (0, 2, 4)) for c in COLORS]
WHITE = (255, 255, 255)
FONTS = Path(__file__).parent / "fonts"


def font(name, size):
    return ImageFont.truetype(str(FONTS / f"{name}.otf"), size)


def ease(x):
    x = min(max(x, 0), 1)
    return x * x * (3 - 2 * x)


def homography(cam):
    """Mercator metres -> tilted screen pixels, for a camera (x, y, view width)."""
    s, ct, sn = VW / cam[2], math.cos(TILT), math.sin(TILT)
    a = np.array([[s, 0, -cam[0] * s], [0, -s, cam[1] * s], [0, 0, 1]])
    b = np.array([[DIST, -540 * sn, 540 * DIST], [0, DIST * ct - CY * sn, CY * DIST], [0, -sn, DIST]])
    return b @ a


def project(H, p):
    q = np.c_[p, np.ones(len(p))] @ H.T
    return q[:, :2] / q[:, 2:]


def fit(xy, safe, min_width):
    """Camera that places all points inside the safe rectangle (x0, y0, x1, y1)."""
    lo, hi = xy.min(0), xy.max(0)
    cam = np.array([*(lo + hi) / 2, max(hi[0] - lo[0], hi[1] - lo[1], min_width)])
    for _ in range(60):
        p = project(homography(cam), xy)
        a, b = p.min(0), p.max(0)
        px = cam[2] / VW
        cam[0] += ((a[0] + b[0]) - (safe[0] + safe[2])) / 2 * px * .8
        cam[1] -= ((a[1] + b[1]) - (safe[1] + safe[3])) / 2 * px * .8
        k = max((b[0] - a[0]) / (safe[2] - safe[0]), (b[1] - a[1]) / (safe[3] - safe[1]))
        cam[2] = max(cam[2] * (1 + (k - 1) * .5), min_width)
    return cam


class Scene:
    """Everything that is needed to draw any frame."""

    def __init__(self, trips, home, home_name, local, stats, year, hook, seconds):
        self.year, self.hook, self.stats, self.home_name = str(year), hook, stats, home_name
        self.home = np.array(merc(home))
        self.intro = 2.8 if hook else 1.2
        self.trips = []
        done, prev = 0, None
        for i, t in enumerate(trips):
            xy = np.array([merc(p) for p in t.route])
            dist = np.r_[0, np.cumsum(np.hypot(*np.diff(xy, axis=0).T))]
            t0 = t.points[0][0]
            start = done + sum(k for when, k in local if when < t0 and (prev is None or when >= prev))
            prev, done = t0, start + t.km
            stops = []
            for name, p in t.stops:
                q = np.array(merc(p))
                d = np.hypot(*(xy - q).T)
                k = int(np.argmax(d <= max(d.min() * 1.3, 9000)))
                stops.append((dist[k] / dist[-1], name, tuple(q)))
            a, b = t.start, t.end
            da, db = f"{a.day} {a:%b}", f"{b.day} {b:%b}"
            date = db if da == db else (f"{a.day}–{db}" if a.month == b.month else f"{da} – {db}")
            self.trips.append(dict(name=t.name, date=date, xy=xy, dist=dist, km0=start, km1=done,
                                   km=t.km, stops=stops, modes=t.modes, color=COLORS[i % len(COLORS)]))
        self.total = done + sum(k for when, k in local if when >= prev)
        longest = max(t["dist"][-1] for t in self.trips)
        raw = [1.05 + .85 * (t["dist"][-1] / longest) ** .5 for t in self.trips]
        scale = 1.0
        if seconds:
            room = seconds - self.intro - OUTRO - GAP * len(raw)
            scale = max(.35, room / sum(raw))
        now = self.intro
        for t, r in zip(self.trips, raw):
            t["t0"], t["dur"] = now, r * scale
            now += t["dur"] + GAP
        self.end = now
        self.frames = int((now + OUTRO) * FPS)
        self.min_width = 0
        self._cameras()

    def set_resolution(self, res):
        """Never zoom in so far that the map turns to mush."""
        self.min_width = max(self.min_width, res * VW / 1.7)
        self._cameras()

    def _cameras(self):
        floor = max(150e3, self.min_width)
        every = np.vstack([t["xy"] for t in self.trips])
        self.final = fit(every, (150, 330, 930, 1110), floor)
        for t in self.trips:
            t["cam"] = fit(t["xy"], (130, 460, 950, 1300), floor)
        opening = self.final * [1, 1, 1.12]
        cams = []
        for i in range(self.frames):
            t = i / FPS
            cur, f = self.state(t)
            if t > self.end - .2:
                cams.append(self.final)
                continue
            if t < self.intro * .45:
                cams.append(opening)
                continue
            if f >= 1 and cur + 1 < len(self.trips) or cur < 0:
                cur, f = cur + 1, 0
            trip = self.trips[cur]
            c = trip["cam"].copy()
            c[:2] = c[:2] * .85 + self.position(trip, f) * .15
            cams.append(c * [1, 1, .97])
        cams = np.array(cams)
        cams[:, 2] = np.log(cams[:, 2])
        cams = gaussian_filter1d(cams, 11, axis=0, mode="nearest")
        cams[:, 2] = np.exp(cams[:, 2])
        self.cams = cams
        self._place_final_labels()

    def bounds(self):
        """Ground area seen by any frame, in Mercator metres."""
        corners = np.array([[0, 0], [VW, 0], [0, VH], [VW, VH]], float)
        pts = np.vstack([project(np.linalg.inv(homography(c)), corners) for c in self.cams[::5]])
        lim = basemap.WORLD / 2
        x0, y0 = np.maximum(pts.min(0), -lim * .98)
        x1, y1 = np.minimum(pts.max(0), lim * .98)
        return float(x0), float(y0), float(x1), float(y1)

    @staticmethod
    def position(trip, f):
        d = f * trip["dist"][-1]
        return np.array([np.interp(d, trip["dist"], trip["xy"][:, k]) for k in (0, 1)])

    def state(self, t):
        """(trip index, progress 0..1) at a time; index -1 before the first trip."""
        for i, trip in enumerate(self.trips):
            if t < trip["t0"]:
                return i - 1, 1.0
            if t <= trip["t0"] + trip["dur"]:
                u = (t - trip["t0"]) / trip["dur"]
                return i, .55 * u + .45 * ease(u)
        return len(self.trips) - 1, 1.0

    def _place_final_labels(self):
        """Choose label positions for the last shot so that they do not overlap."""
        H, f = homography(self.cams[-1]), font("Inter-SemiBold", 28)
        items = {}
        if self.home_name:
            items[self.home_name] = (tuple(self.home), WHITE)
        for t in sorted(self.trips, key=lambda t: -t["km"]):
            for _, name, q in t["stops"]:
                items.setdefault(name, (q, t["color"]))
        dots = [project(H, np.array([q]))[0] for q, _ in items.values()]
        boxes, self.final_labels = [(x - 9, y - 9, x + 9, y + 9) for x, y in dots], {}
        for name, (q, color) in items.items():
            x, y = project(H, np.array([q]))[0]
            w = f.getlength(name) + 32
            for side in "rldu":
                b = self.label_box(side, x, y, w)
                if b[0] < 14 or b[2] > VW - 14 or b[1] < 60 or b[3] > 1165:
                    continue
                if all(b[2] < o[0] - 4 or b[0] > o[2] + 4 or b[3] < o[1] - 4 or b[1] > o[3] + 4 for o in boxes):
                    boxes.append(b)
                    self.final_labels[name] = (q, color, side)
                    break

    @staticmethod
    def label_box(side, x, y, w):
        bx, by = {"r": (x + 20, y - 23), "l": (x - 20 - w, y - 23),
                  "d": (x - w / 2, y + 20), "u": (x - w / 2, y - 66)}[side]
        return bx, by, bx + w, by + 46


def icon(mode, color):
    s = 4
    im = Image.new("RGBA", (120 * s, 120 * s))
    d = ImageDraw.Draw(im)
    dark, white, tint = (18, 24, 34, 255), (255, 255, 255, 255), color + (255,)

    def box(x0, y0, x1, y1, r, fill):
        d.rounded_rectangle([v * s for v in (x0, y0, x1, y1)], r * s, fill=fill)

    if mode == FLY:
        d.polygon([(v[0] * s, v[1] * s) for v in ((60, 40), (106, 72), (106, 80), (60, 68), (14, 80), (14, 72))], fill=white)
        d.polygon([(v[0] * s, v[1] * s) for v in ((60, 86), (78, 100), (78, 106), (60, 101), (42, 106), (42, 100))], fill=white)
        box(53, 10, 67, 106, 7, white)
        box(56, 20, 64, 26, 2, dark)
        box(57, 36, 63, 84, 2, tint)
    elif mode in ("IN_TRAIN", "IN_SUBWAY", "IN_TRAM"):
        for y in (8, 44, 80):
            box(46, y, 74, y + 32, 7 if y == 8 else 4, white)
            box(51, y + 8, 69, y + 13, 2, dark)
            box(58, y + 18, 62, y + 28, 1, tint)
    elif mode == "IN_BUS":
        box(43, 18, 77, 102, 8, white)
        box(47, 24, 73, 35, 3, dark)
        box(50, 44, 70, 56, 2, tint)
        box(50, 64, 70, 76, 2, tint)
        box(47, 93, 73, 97, 2, dark)
    elif mode in ("IN_FERRY", "SAILING", "KAYAKING"):
        d.polygon([(v[0] * s, v[1] * s) for v in ((60, 10), (80, 42), (80, 104), (40, 104), (40, 42))], fill=white)
        box(48, 50, 72, 90, 4, tint)
        box(48, 44, 72, 52, 3, dark)
    elif mode in ("MOTORCYCLING", "CYCLING"):
        box(56, 20, 64, 46, 4, dark)
        box(56, 76, 64, 102, 4, dark)
        box(40, 42, 80, 47, 2, white)
        box(52, 40, 68, 86, 8, white)
        d.ellipse([49 * s, 52 * s, 71 * s, 74 * s], fill=tint)
        box(54, 56, 66, 61, 2, dark)
    elif mode in ("WALKING", "RUNNING", "HIKING"):
        d.ellipse([38 * s, 38 * s, 82 * s, 82 * s], fill=white)
        d.ellipse([47 * s, 47 * s, 73 * s, 73 * s], fill=tint)
    else:
        box(43, 28, 77, 94, 12, white)
        box(48, 44, 72, 56, 4, dark)
        box(49, 60, 71, 76, 3, tint)
        box(48, 80, 72, 87, 3, dark)
    return im.resize((120, 120), Image.LANCZOS)


class Painter:
    def __init__(self, scene, files, box, res, style, borders):
        self.s, self.res, self.box, self.style = scene, res, box, style
        self.levels = [np.load(f, mmap_mode="r") for f in files]
        self.borders = borders
        self.fonts = dict(small=font("Inter-SemiBold", 30), num=font("InterDisplay-Bold", 118),
                          unit=font("InterDisplay-Bold", 54), tag=font("Inter-Bold", 32),
                          title=font("InterDisplay-Bold", 74), date=font("Inter-Medium", 36),
                          pill=font("Inter-SemiBold", 28), hook=font("InterDisplay-Bold", 70),
                          stat=font("InterDisplay-Bold", 64), tiny=font("Inter-SemiBold", 26),
                          credit=font("Inter-Medium", 19))
        yy = np.arange(VH)[:, None, None].astype("f4")
        xx = ((np.arange(VW)[None, :, None] - 540) / 540).astype("f4")
        shade = (1 - .82 * np.clip(1 - yy / 520, 0, 1) ** 1.1) * (1 - .8 * np.clip((yy - 1180) / 330, 0, 1))
        self.shade = (shade * (1 - .22 * xx ** 2)).astype("f4")
        self.line_shade = self.shade ** .6

    @staticmethod
    def _line(img, p, color, width):
        p = np.clip(p, -8000, 8000)
        cv2.polylines(img, [np.round(p * 16).astype(np.int32)], False, color, width, cv2.LINE_AA, 4)

    def _map(self, H, cam):
        level = max(0, min(3, int(math.floor(math.log2(max(cam[2] / VW / self.res, 1)) + .35))))
        k = self.res * 2 ** level
        M = np.array([[k, 0, self.box[0]], [0, -k, self.box[3]], [0, 0, 1.0]])
        sea = tuple(float(v) for v in basemap.SEA * 255)
        return cv2.warpPerspective(np.asarray(self.levels[level]), H @ M, (VW, VH), flags=cv2.INTER_LINEAR,
                                   borderMode=cv2.BORDER_CONSTANT, borderValue=sea).astype("f4")

    def _routes(self, img, H, cur, f, t, final):
        glow = np.zeros((VH // 2, VW // 2, 3), "u1")
        core = np.zeros((VH, VW, 3), "u1")
        half = np.diag([.5, .5, 1]) @ H
        for j, trip in enumerate(self.s.trips[:cur + 1]):
            active = j == cur and not final
            fade = 1 if active else .8 if final else max(.42, 1 - (t - trip["t0"] - trip["dur"]) * 1.6)
            xy = trip["xy"]
            if j == cur and f < 1:
                k = max(int(np.searchsorted(trip["dist"], f * trip["dist"][-1])), 1)
                xy = np.vstack([xy[:k], self.s.position(trip, f)])
            color = tuple(int(v * fade) for v in trip["color"])
            p = project(H, xy)
            self._line(glow, project(half, xy), color, 7 if active else 4)
            self._line(core, p, color, 8 if active else 5)
            if active:
                self._line(core, p, tuple(int(v * .35 + 166) for v in color), 3)
        near = cv2.resize(cv2.GaussianBlur(glow, (0, 0), 4).astype("f4"), (VW, VH))
        tiny = cv2.resize(glow, (VW // 8, VH // 8), interpolation=cv2.INTER_AREA)
        wide = cv2.resize(cv2.GaussianBlur(tiny, (0, 0), 5).astype("f4"), (VW, VH))
        a = core.max(2, keepdims=True).astype("f4") / 255
        return img * (1 - a * .85) + (near * .75 + wide + core) * self.line_shade

    def _label(self, d, H, name, q, color, alpha, side=None):
        x, y = project(H, np.array([q]))[0]
        if not (0 < x < VW and 400 < y < 1335) and side is None:
            return
        A = int(255 * alpha)
        d.ellipse([x - 13, y - 13, x + 13, y + 13], fill=color + (int(90 * alpha),))
        d.ellipse([x - 7, y - 7, x + 7, y + 7], fill=WHITE + (A,), outline=color + (A,), width=3)
        w = d.textlength(name, font=self.fonts["pill"]) + 32
        side = side or ("l" if x > 700 else "r")
        bx, by, _, _ = self.s.label_box(side, x, y, w)
        bx = min(max(bx, 14), VW - 14 - w)
        d.rounded_rectangle([bx, by, bx + w, by + 46], 12, fill=(8, 14, 24, int(215 * alpha)),
                            outline=color + (int(150 * alpha),), width=2)
        d.text((bx + 16, by + 23), name, font=self.fonts["pill"], fill=WHITE + (A,), anchor="lm")

    @staticmethod
    def _text(d, xy, s, f, color, alpha, anchor="ls"):
        d.text((xy[0] + 2, xy[1] + 3), s, font=f, fill=(0, 0, 0, int(alpha * .55)), anchor=anchor)
        d.text(xy, s, font=f, fill=color + (int(alpha),), anchor=anchor)

    def _number(self, d, y, km, color, alpha):
        n, F = f"{km:,.0f}", self.fonts
        w = d.textlength(n, font=F["num"])
        x = 540 - (w + d.textlength(" km", font=F["unit"])) / 2
        self._text(d, (x, y), n, F["num"], color, alpha)
        self._text(d, (x + w, y), " km", F["unit"], color, alpha * .9)

    def _vehicle(self, layer, H, trip, f):
        mode = trip["modes"][0][1] if trip["modes"] else "IN_PASSENGER_VEHICLE"
        for at, m in trip["modes"]:
            if at <= f:
                mode = m
        step = 12e3 / trip["dist"][-1]
        pts = [self.s.position(trip, v) for v in (max(f - step, 0), min(f + step, 1), f)]
        a, b, (x, y) = project(H, np.array(pts))
        v = b - a if np.hypot(*(b - a)) > 2 else np.array([0, -1])
        im = icon(mode, trip["color"]).rotate(-math.degrees(math.atan2(v[0], -v[1])), Image.BICUBIC)
        shadow = Image.new("RGBA", im.size)
        shadow.putalpha(im.getchannel("A").point(lambda z: z // 2))
        for part, off in ((shadow, 5), (im, 0)):
            tile = Image.new("RGBA", layer.size)
            tile.paste(part, (int(x - 60 + off), int(y - 60 + 2 * off)))
            layer.alpha_composite(tile)

    def frame(self, i):
        s, F, t = self.s, self.fonts, i / FPS
        cam = s.cams[i]
        H = homography(cam)
        cur, f = s.state(t)
        final, out = t >= s.end, 1 - ease((t - s.end) / .3)
        img = self._map(H, cam)
        if self.borders:
            lines = np.zeros((VH, VW, 3), "u1")
            for b in self.borders:
                self._line(lines, project(H, b), WHITE, 2)
            img += lines * .16
        img = self._routes(img * self.shade, H, cur, f, t, final)
        base = Image.fromarray(np.clip(img, 0, 255).astype("u1")).convert("RGBA")
        top = Image.new("RGBA", base.size)
        d = ImageDraw.Draw(top)

        if final:
            for name, (q, color, side) in s.final_labels.items():
                self._label(d, H, name, q, color, ease((t - s.end) / .5), side)
        else:
            if s.home_name and t > s.intro - .9:
                self._label(d, H, s.home_name, s.home, WHITE, ease((t - s.intro + .9) / .4))
            if cur >= 0:
                trip = s.trips[cur]
                for at, name, q in trip["stops"]:
                    if f >= at - .01:
                        self._label(d, H, name, q, trip["color"], 1)
                if f < 1:
                    self._vehicle(top, H, trip, f)
                    d = ImageDraw.Draw(top)

        if s.hook and t < s.intro + .1:
            gone = 1 - ease((t - s.intro + .4) / .4)
            *plain, punch = s.hook
            for k, line in enumerate(plain):
                a = 255 * ease((t - .1) / .35) * gone
                self._text(d, (540, 870 - 90 * (len(plain) - 1 - k)), line, F["hook"], WHITE, a, "ms")
            a = int(255 * ease((t - 1.15) / .35) * gone)
            w = d.textlength(punch, font=F["hook"]) / 2 + 34
            d.rounded_rectangle([540 - w, 938, 540 + w, 1040], 22, fill=(255, 210, 31, a))
            d.text((540, 1010), punch, font=F["hook"], fill=(12, 16, 24, a), anchor="ms")

        alpha = 255 * ease((t - s.intro + .3) / .4) * out
        if alpha > 0:
            if cur < 0:
                km = ease((t - s.intro + .3) / .3) * s.trips[0]["km0"]
            else:
                trip = s.trips[cur]
                km = trip["km0"] + f * trip["km"]
                if f >= 1 and cur + 1 < len(s.trips):
                    u = ease((t - trip["t0"] - trip["dur"]) / GAP)
                    km += u * (s.trips[cur + 1]["km0"] - trip["km1"])
            self._text(d, (540, 268), f"TOTAL DISTANCE {s.year}", F["small"], WHITE, alpha * .75, "ms")
            self._number(d, 384, km, WHITE, alpha)
        if cur >= 0 and out > 0:
            trip, n = s.trips[cur], len(s.trips)
            a = 255 * ease((t - trip["t0"]) / .2) * out
            dy = (1 - ease((t - trip["t0"]) / .2)) * 18
            self._text(d, (80, 1392 + dy), f"TRIP {cur + 1} OF {n}", F["tag"], trip["color"], a)
            title = F["title"]
            wide = d.textlength(trip["name"], font=title)
            if wide > 920:
                title = font("InterDisplay-Bold", int(74 * 920 / wide))
            self._text(d, (76, 1470 + dy), trip["name"], title, WHITE, a)
            self._text(d, (80, 1524 + dy), f"{trip['date']}  ·  {trip['km']:,.0f} km", F["date"], WHITE, a * .85)
            gap = 8 if n <= 40 else 2
            w = (920 - (n - 1) * gap) / n
            for j in range(n):
                x = 80 + j * (w + gap)
                d.rectangle([x, 1556, x + w, 1563], fill=WHITE + (int(64 * out),))
                if j <= cur:
                    d.rectangle([x, 1556, x + w * (1 if j < cur else f), 1563],
                                fill=s.trips[j]["color"] + (int(255 * out),))
        if final:
            self._card(d, t)
        return np.asarray(Image.alpha_composite(base, top).convert("RGB"))

    def _card(self, d, t):
        s, F = self.s, self.fonts
        u, r = ease((t - s.end - .3) / .5), ease((t - s.end - .45) / 1.3)
        if u <= 0:
            return
        A, y = int(255 * u), 1180 + (1 - u) * 120
        d.rounded_rectangle([60, y, 1020, y + 400], 44, fill=(8, 14, 24, int(228 * u)),
                            outline=WHITE + (int(40 * u),), width=2)
        d.text((540, y + 62), f"TRAVELLED IN {s.year}", font=F["small"], fill=WHITE + (int(A * .7),), anchor="ms")
        self._number(d, y + 182, s.total * r, (255, 210, 31), A)
        d.line([110, y + 222, 970, y + 222], fill=WHITE + (int(40 * u),), width=2)
        for x, (value, name) in zip((220, 540, 860), s.stats):
            d.text((x, y + 308), str(round(value * r)), font=F["stat"], fill=WHITE + (A,), anchor="ms")
            d.text((x, y + 356), name, font=F["small" if len(name) < 10 else "tiny"],
                   fill=WHITE + (int(A * .7),), anchor="ms")
        d.text((540, 1850), basemap.CREDIT[self.style], font=F["credit"], fill=WHITE + (int(A * .45),), anchor="ms")


def state_lines(box, countries):
    """Internal state/province lines of the visited countries (no international borders)."""
    a, b = basemap.unmerc(box[0], box[1]), basemap.unmerc(box[2], box[3])
    out = []
    for f in basemap.natural_earth("ne_10m_admin_1_states_provinces_lines")["features"]:
        if f["properties"].get("ADM0_A3") not in countries or not f["geometry"]:
            continue
        g = f["geometry"]
        for c in [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]:
            if any(a[0] < q[1] < b[0] and a[1] < q[0] < b[1] for q in c):
                out.append(np.array([merc((q[1], q[0])) for q in c]))
    return out


def ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    import imageio_ffmpeg
    return imageio_ffmpeg.get_ffmpeg_exe()


def _chunk(args):
    painter, first, last, path = args
    cv2.setNumThreads(1)
    p = subprocess.Popen(
        [ffmpeg(), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{VW}x{VH}",
         "-r", str(FPS), "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264",
         "-threads", "1", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-colorspace", "bt709",
         "-color_primaries", "bt709", "-color_trc", "bt709", path], stdin=subprocess.PIPE)
    for i in range(first, last):
        p.stdin.write(painter.frame(i).tobytes())
    p.stdin.close()
    if p.wait():
        raise RuntimeError("ffmpeg failed")


def _init(scene, files, box, res, style, borders):
    global _painter
    _painter = Painter(scene, files, box, res, style, borders)


def _work(args):
    _chunk((_painter, *args))


def write_video(painter_args, out, workers=None):
    n = painter_args[0].frames
    # Each worker needs about 700 MB.
    workers = workers or max(1, min(os.cpu_count() or 1, 6))
    with tempfile.TemporaryDirectory() as tmp:
        cuts = np.linspace(0, n, workers + 1).astype(int)
        jobs = [(int(a), int(b), os.path.join(tmp, f"{i}.mp4")) for i, (a, b) in enumerate(zip(cuts, cuts[1:]))]
        with mp.get_context("spawn").Pool(workers, _init, painter_args) as pool:
            pool.map(_work, jobs, chunksize=1)
        listing = Path(tmp) / "list.txt"
        listing.write_text("".join(f"file '{j}.mp4'\n" for j in range(workers)))
        subprocess.run([ffmpeg(), "-y", "-loglevel", "error", "-f", "concat", "-i", str(listing),
                        "-c", "copy", "-movflags", "+faststart", str(out)], check=True)
