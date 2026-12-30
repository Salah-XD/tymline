"""Build the website's satellite map tiles (512 px WebP) from open data.

  python tools/build_tiles.py fetch   WORK     # imagery, about 18,000 one-degree squares
  python tools/build_tiles.py tiles   WORK Z   # Z = 8 (South Asia only), then 7 (world)
  python tools/build_tiles.py pyramid WORK     # zooms 6..2 and tiles/index.json

Imagery: ESA WorldCover 2021 / Copernicus Sentinel-2. Terrain: Mapzen. Coast: Natural Earth.
"""
import io
import json
import math
import multiprocessing as mp
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import requests
from PIL import Image
from shapely.geometry import box, shape
from shapely.strtree import STRtree

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from timeline_animator import basemap as B  # noqa: E402

OUT = ROOT / "web/tiles"
SA = (5, 38, 66, 99)  # lat, lat, lng, lng with extra detail
PAD, T = 48, 512
LO, HI = np.array([250, 420, 300], "f4")[:, None, None], np.array([1900, 1750, 1450], "f4")[:, None, None]


def land_index():
    geo = []
    for f in B.natural_earth("ne_10m_land")["features"]:
        g = shape(f["geometry"]).buffer(0)
        geo += list(getattr(g, "geoms", [g]))
    return geo, STRtree(geo)


def in_sa(a, o):
    return SA[0] <= a < SA[1] and SA[2] <= o < SA[3]


def fetch(work):
    import rasterio
    from rasterio.warp import Resampling
    os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="1")
    geo, tree = land_index()
    out = work / "deg"
    out.mkdir(parents=True, exist_ok=True)

    def near(a, o):
        b = box(o - .05, a - .05, o + 1.05, a + 1.05)
        return any(geo[i].intersects(b) for i in tree.query(b))

    def get(c):
        a, o = c
        f = out / f"{a}_{o}.npy"
        if f.exists() or Path(f"{f}.none").exists():
            return
        ns, ew = f"{'N' if a >= 0 else 'S'}{abs(a):02d}", f"{'E' if o >= 0 else 'W'}{abs(o):03d}"
        s = 400 if in_sa(a, o) else 200
        for attempt in range(3):
            try:
                with rasterio.open(f"/vsicurl/{B.ESA}{ns}/ESA_WorldCover_10m_2021_v200_{ns}{ew}_S2RGBNIR.tif") as d:
                    x = d.read([1, 2, 3], out_shape=(3, s, s), resampling=Resampling.average).astype("f4")
                have = x.sum(0) > 0
                y = np.clip((x - LO) / (HI - LO), 0, 1) ** .85
                g = y.mean(0)
                y = g + (y - g) * .9
                flags = (have * 1 + (have & (x[0] > x[2] * 1.12)) * 2).astype("u1")
                tmp = Path(f"{f}.t.npy")
                np.save(tmp, np.concatenate([(y * 255).astype("u1"), flags[None]]))
                tmp.replace(f)
                return
            except Exception as e:
                if any(k in str(e) for k in ("404", "403", "does not exist")):
                    Path(f"{f}.none").touch()
                    return
                if attempt == 2:
                    print("failed", c, str(e)[:100], flush=True)

    cells = [(a, o) for a in range(-56, 76) for o in range(-180, 180) if near(a, o)]
    with ThreadPoolExecutor(36) as ex:
        list(ex.map(get, cells))


def tile_box(z, x, y):
    s = B.WORLD / 2 ** z
    return x * s - B.WORLD / 2, B.WORLD / 2 - (y + 1) * s, (x + 1) * s - B.WORLD / 2, B.WORLD / 2 - y * s


_session = None


def dem(work, z, x, y):
    global _session
    n = 2 ** z
    if not 0 <= y < n:
        return np.zeros((256, 256), "f4")
    x %= n
    f = work / f"dem/{z}_{x}_{y}.npy"
    if f.exists():
        try:
            return np.load(f).astype("f4")
        except (ValueError, EOFError):
            pass
    _session = _session or requests.Session()
    for attempt in range(5):
        try:
            r = _session.get(f"{B.DEM}{z}/{x}/{y}.png", timeout=30)
            if r.ok:
                b = np.asarray(Image.open(io.BytesIO(r.content)).convert("RGB"), "f4")
                v = np.maximum(b[..., 0] * 256 + b[..., 1] + b[..., 2] / 256 - 32768, 0)
                tmp = work / f"dem/{os.getpid()}-{z}_{x}_{y}.npy"
                np.save(tmp, v.astype("i2"))
                tmp.replace(f)
                return v
        except requests.RequestException:
            time.sleep(1)
    raise RuntimeError(f"terrain tile {z}/{x}/{y} failed")


def save(z, x, y, im):
    f = OUT / f"{z}/{x}/{y}.webp"
    f.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(im).save(f, quality=42 if z == 7 else 62, method=5)


def make(args):
    work, z, x, y = args
    raw = work / f"raw/{z}_{x}_{y}.npy"
    if raw.exists():
        return
    from rasterio.features import rasterize
    from rasterio.transform import from_bounds
    cv2.setNumThreads(1)
    w, s, e, n = tile_box(z, x, y)
    res, size = (e - w) / T, T + 2 * PAD
    px = w + (np.arange(size) - PAD + .5) * res
    py = n - (np.arange(size) - PAD + .5) * res
    lng = np.degrees(px / B.R)
    lat = np.degrees(2 * np.arctan(np.exp(py / B.R)) - math.pi / 2)
    a0, a1, o0, o1 = math.floor(lat[-1]), math.floor(lat[0]), math.floor(lng[0]), math.floor(lng[-1])
    k = 400 if z >= 8 else 200
    mos = np.zeros(((a1 - a0 + 1) * k, (o1 - o0 + 1) * k, 4), "u1")
    for a in range(a0, a1 + 1):
        for o in range(o0, o1 + 1):
            f = work / f"deg/{a}_{(o + 180) % 360 - 180}.npy"
            if f.exists():
                c = np.load(f).transpose(1, 2, 0)
                if c.shape[0] != k:
                    rgb = cv2.resize(c[..., :3], (k, k), interpolation=cv2.INTER_AREA if c.shape[0] > k else cv2.INTER_LINEAR)
                    c = np.dstack([rgb, cv2.resize(c[..., 3], (k, k), interpolation=cv2.INTER_NEAREST)])
                r = (a1 - a) * k
                mos[r:r + k, (o - o0) * k:(o - o0 + 1) * k] = c
    mx, my = np.meshgrid(((lng - o0) * k - .5).astype("f4"), ((a1 + 1 - lat) * k - .5).astype("f4"))
    rgb = cv2.remap(mos[..., :3], mx, my, cv2.INTER_LINEAR).astype("f4") / 255
    flags = cv2.remap(mos[..., 3], mx, my, cv2.INTER_NEAREST)
    have = flags > 0

    d = np.block([[dem(work, z + 1, 2 * x + i, 2 * y + j) for i in range(-1, 3)] for j in range(-1, 3)])
    d = d[256 - PAD:256 + T + PAD, 256 - PAD:256 + T + PAD]
    shade = np.clip(.35 + B._hillshade(d, res), .25, 1.5)[..., None]

    geo, tree = make.land
    b = box(lng[0] - .1, lat[-1] - .1, lng[-1] + .1, lat[0] + .1)
    shapes = []
    for i in tree.query(b):
        g = geo[i].intersection(b)
        for p in getattr(g, "geoms", [g]):
            if p.geom_type == "Polygon" and not p.is_empty:
                shapes.append(({"type": "Polygon", "coordinates": [[B.merc((v, u)) for u, v in r.coords]
                                                                    for r in [p.exterior, *p.interiors]]}, 1))
    if not shapes:
        return
    land = rasterize(shapes, out_shape=(size, size), transform=from_bounds(px[0], py[-1], px[-1], py[0], size, size)).astype("u1")
    extra = cv2.morphologyEx(((flags & 2) > 0).astype("u1"), cv2.MORPH_OPEN, np.ones((3, 3), "u1"))
    extra &= cv2.dilate(land, np.ones((13, 13), "u1"))
    # No imagery (polar regions): use plain terrain colours.
    steps = [0, 150, 500, 1200, 2500, 4500, 6500]
    ramp = np.array([[.20, .27, .20], [.29, .33, .22], [.40, .37, .26], [.44, .35, .26], [.55, .55, .56], [.7, .7, .72], [.85, .87, .9]])
    drawn = np.stack([np.interp(d, steps, ramp[:, c]) for c in range(3)], -1).astype("f4")
    gap = cv2.erode((~have).astype("u1"), np.ones((15, 15), "u1")).astype(bool)
    rgb = np.where(gap[..., None], drawn / .78, rgb)
    land = (np.maximum(land, extra) & (have | gap)).astype("f4")
    if not land[PAD:-PAD, PAD:-PAD].any():
        return
    soft = cv2.GaussianBlur(land, (0, 0), 1)[..., None]
    glow = cv2.GaussianBlur(land, (0, 0), 14)[..., None]
    im = np.clip(rgb * .78 * shade * soft + B.SEA * (1 + 2.2 * glow) * (1 - soft), 0, 1)
    im = (im * 255 + .5).astype("u1")[PAD:-PAD, PAD:-PAD]
    np.save(raw, im)
    save(z, x, y, im)


def init():
    make.land = land_index()


def tiles(work, z):
    for d in ("dem", "raw"):
        (work / d).mkdir(exist_ok=True)
    geo, tree = land_index()
    n, todo = 2 ** z, []
    for x in range(n):
        for y in range(n):
            w, s, e, t = tile_box(z, x, y)
            (la0, lo0), (la1, lo1) = B.unmerc(w, s), B.unmerc(e, t)
            if la0 > 82 or la1 < -57 or (z >= 8 and not (la1 > SA[0] and la0 < SA[1] and lo1 > SA[2] and lo0 < SA[3])):
                continue
            b = box(lo0, la0, lo1, la1)
            if any(geo[i].intersects(b) for i in tree.query(b)):
                todo.append((work, z, x, y))
    print(z, len(todo), "tiles", flush=True)
    with mp.Pool(12, init) as pool:
        for i, _ in enumerate(pool.imap_unordered(make, todo, chunksize=4)):
            if i % 500 == 0:
                print(i, flush=True)


def pyramid(work):
    sea = (B.SEA * 255 + .5).astype("u1")
    for z in range(6, 1, -1):
        for x in range(2 ** z):
            for y in range(2 ** z):
                im = np.empty((2 * T, 2 * T, 3), "u1")
                im[:] = sea
                found = False
                for i in (0, 1):
                    for j in (0, 1):
                        f = work / f"raw/{z + 1}_{2 * x + i}_{2 * y + j}.npy"
                        if f.exists():
                            im[j * T:(j + 1) * T, i * T:(i + 1) * T] = np.load(f)
                            found = True
                if found:
                    im = cv2.resize(im, (T, T), interpolation=cv2.INTER_AREA)
                    np.save(work / f"raw/{z}_{x}_{y}.npy", im)
                    save(z, x, y, im)
    index = {}
    for f in sorted(OUT.glob("*/*/*.webp")):
        index.setdefault(f.parent.parent.name, []).append(f"{f.parent.name}/{f.stem}")
    (OUT / "index.json").write_text(json.dumps(index, separators=(",", ":")))
    print({z: len(v) for z, v in index.items()})


if __name__ == "__main__":
    step, work = sys.argv[1], Path(sys.argv[2])
    {"fetch": lambda: fetch(work), "tiles": lambda: tiles(work, int(sys.argv[3])), "pyramid": lambda: pyramid(work)}[step]()
