"""Build a satellite basemap for a region from free, open data (cached on disk)."""
import hashlib
import io
import json
import math
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import requests
from PIL import Image

R = 6378137.0
WORLD = 2 * math.pi * R
NE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/"
ESA = "https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com/rgbnir/2021/"
DEM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/"
MAX_PX = 9000
MAX_TILES = 2600
SEA = np.array([.018, .05, .095], "f4")

CREDIT = {
    "satellite": "Imagery © ESA WorldCover 2021, contains modified Copernicus Sentinel data · Terrain: Mapzen",
    "terrain": "Terrain: Mapzen / AWS Terrain Tiles · Coastline: Natural Earth",
}


def merc(p):
    """(lat, lng) -> Web Mercator metres."""
    lat = max(min(p[0], 85), -85)
    return math.radians(p[1]) * R, math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)) * R


def unmerc(x, y):
    return math.degrees(2 * math.atan(math.exp(y / R)) - math.pi / 2), math.degrees(x / R)


def cache_dir():
    d = Path(os.environ.get("TIMELINE_ANIMATOR_CACHE", Path.home() / ".cache" / "timeline-animator"))
    d.mkdir(parents=True, exist_ok=True)
    return d


def natural_earth(name):
    f = cache_dir() / f"{name}.json"
    if not f.exists():
        r = requests.get(NE + name + ".geojson", timeout=120)
        r.raise_for_status()
        tmp = f.with_suffix(".tmp")
        tmp.write_bytes(r.content)
        tmp.replace(f)
    return json.loads(f.read_text(encoding="utf-8"))


def _elevation(box, w, h):
    west, south, east, north = box
    z = max(1, min(11, round(math.log2(WORLD / 256 / ((east - west) / w)))))
    ts = WORLD / 2 ** z
    x0, x1 = int((west + WORLD / 2) // ts), int((east + WORLD / 2) // ts)
    y0, y1 = int((WORLD / 2 - north) // ts), int((WORLD / 2 - south) // ts)
    out = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), "f4")

    def get(t):
        for attempt in range(4):
            try:
                r = requests.get(f"{DEM}{z}/{t[0] % 2 ** z}/{t[1]}.png", timeout=30)
                if r.ok:
                    b = np.asarray(Image.open(io.BytesIO(r.content)).convert("RGB"), "f4")
                    return t, b[..., 0] * 256 + b[..., 1] + b[..., 2] / 256 - 32768
            except requests.RequestException:
                pass
        raise RuntimeError(f"Could not download terrain tile {z}/{t[0]}/{t[1]}. Check your connection.")

    tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(max(y0, 0), min(y1, 2 ** z - 1) + 1)]
    with ThreadPoolExecutor(16) as ex:
        for (x, y), v in ex.map(get, tiles):
            out[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256] = v
    res = ts / 256
    cols = ((west + (np.arange(w) + .5) * (east - west) / w + WORLD / 2) / res - x0 * 256).astype("f4")
    rows = ((WORLD / 2 - north + (np.arange(h) + .5) * (north - south) / h) / res - y0 * 256).astype("f4")
    mx, my = np.meshgrid(cols, rows)
    return cv2.remap(np.maximum(out, 0), mx, my, cv2.INTER_LINEAR)


def _hillshade(dem, res):
    dem = cv2.GaussianBlur(dem, (0, 0), 1)
    # Exaggerate more when zoomed out, or mountains vanish at country scale.
    k = 5 * max(1, (res / 150) ** .6)
    gx = cv2.Sobel(dem, cv2.CV_32F, 1, 0, scale=k / (8 * res))
    gy = cv2.Sobel(dem, cv2.CV_32F, 0, 1, scale=k / (8 * res))
    nz = 1 / np.sqrt(gx * gx + gy * gy + 1)
    return ((gx + gy) * .55 + .63) * nz


def _land(box, w, h):
    from rasterio.features import rasterize
    from rasterio.transform import from_bounds
    from shapely.geometry import box as rect, mapping, shape
    west, south, east, north = box
    s, a = unmerc(west, south)
    n, b = unmerc(east, north)
    frame = rect(a - .5, s - .5, b + .5, n + .5)

    def ring(r):
        return [merc((q[1], q[0])) for q in r]

    shapes = []
    for f in natural_earth("ne_10m_land")["features"]:
        g = shape(f["geometry"]).buffer(0).intersection(frame)
        for poly in getattr(g, "geoms", [g]):
            if poly.geom_type == "Polygon" and not poly.is_empty:
                m = mapping(poly)
                shapes.append(({"type": "Polygon", "coordinates": [ring(r) for r in m["coordinates"]]}, 1))
    if not shapes:
        return np.zeros((h, w), "f4")
    return rasterize(shapes, out_shape=(h, w), transform=from_bounds(west, south, east, north, w, h)).astype("f4")


def _tiles(box):
    s, w = unmerc(box[0], box[1])
    n, e = unmerc(box[2], box[3])
    return [(la, lo) for la in range(math.floor(s), math.floor(n) + 1)
            for lo in range(math.floor(w), math.floor(e) + 1)]


def _satellite(box, w, h, log):
    import rasterio
    from rasterio.transform import from_bounds
    from rasterio.warp import Resampling, reproject, transform_bounds
    west, south, east, north = box
    dst = from_bounds(west, south, east, north, w, h)
    res = (east - west) / w
    size = int(min(2400, max(64, 111320 / res * 1.35)))
    tiles = _tiles(box)
    log(f"  downloading satellite imagery ({len(tiles)} squares, sea squares are skipped)")

    def get(t):
        la, lo = t
        ns, ew = f"{'N' if la >= 0 else 'S'}{abs(la):02d}", f"{'E' if lo >= 0 else 'W'}{abs(lo):03d}"
        url = f"{ESA}{ns}/ESA_WorldCover_10m_2021_v200_{ns}{ew}_S2RGBNIR.tif"
        r = None
        for attempt in range(4):
            try:
                r = requests.head(url, timeout=30)
                break
            except requests.RequestException:
                pass
        if r is None:
            raise RuntimeError("Could not reach the satellite imagery server. Check your connection.")
        if r.status_code in (403, 404):
            return None  # open sea: no file exists
        r.raise_for_status()
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MAX_RETRY="4",
                          GDAL_HTTP_RETRY_DELAY="1"):
            with rasterio.open("/vsicurl/" + url) as d:
                a = d.read([1, 2, 3], out_shape=(3, size, size), resampling=Resampling.average)
                return a.astype("f4"), tuple(d.bounds), d.crs

    out = np.zeros((3, h, w), "f4")
    with ThreadPoolExecutor(12) as ex:
        for got in ex.map(get, tiles):
            if got is None:
                continue
            a, b, crs = got
            bb = transform_bounds(crs, "EPSG:3857", *b)
            c0, c1 = max(0, int((bb[0] - west) / res) - 2), min(w, int((bb[2] - west) / res) + 3)
            r0, r1 = max(0, int((north - bb[3]) / res) - 2), min(h, int((north - bb[1]) / res) + 3)
            if c0 >= c1 or r0 >= r1:
                continue
            tmp = np.zeros((3, r1 - r0, c1 - c0), "f4")
            reproject(a, tmp, src_transform=from_bounds(*b, size, size), src_crs=crs,
                      dst_transform=dst * dst.translation(c0, r0), dst_crs="EPSG:3857",
                      src_nodata=0, dst_nodata=0, resampling=Resampling.bilinear)
            m = tmp.sum(0) > 0
            out[:, r0:r1, c0:c1][:, m] = tmp[:, m]
    return out


def build(box, style="auto", log=print):
    """Return (npy mip-level paths, box, metres per pixel, style used)."""
    west, south, east, north = box
    if style == "auto":
        style = "satellite" if len(_tiles(box)) <= MAX_TILES else "terrain"
    res = max(100.0, (east - west) / MAX_PX, (north - south) / MAX_PX)
    w, h = int((east - west) / res), int((north - south) / res)
    east, south = west + w * res, north - h * res
    box = (west, south, east, north)
    key = hashlib.sha1(repr(("v1", style, [round(v) for v in box], round(res, 2))).encode()).hexdigest()[:16]
    files = [cache_dir() / f"base-{key}-{i}.npy" for i in range(4)]
    if all(f.exists() for f in files):
        log("  using the cached map")
        return files, box, res, style

    log("  downloading terrain")
    dem = _elevation(box, w, h)
    shade = np.clip(.35 + _hillshade(dem, res), .25, 1.5)[..., None]
    land = _land(box, w, h)
    if style == "satellite":
        a = _satellite(box, w, h, log)
        have = a.sum(0) > 0
        # Land-coloured pixels just off the simplified coastline are land too.
        extra = cv2.morphologyEx((have & (a[0] > a[2] * 1.12)).astype("u1"), cv2.MORPH_OPEN, np.ones((3, 3), "u1"))
        land = np.maximum(land, extra * cv2.dilate((land > 0).astype("u1"), np.ones((25, 25), "u1"))) * have
        lo, hi = np.array([250, 420, 300], "f4"), np.array([1900, 1750, 1450], "f4")
        x = np.clip((a.transpose(1, 2, 0) - lo) / (hi - lo), 0, 1) ** .85
        grey = x.mean(2, keepdims=True)
        x = (grey + (x - grey) * .9) * .78
    else:
        steps = [0, 150, 500, 1200, 2500, 4500, 6500]
        ramp = np.array([[.20, .27, .20], [.29, .33, .22], [.40, .37, .26], [.44, .35, .26],
                         [.42, .36, .32], [.66, .66, .68], [.85, .87, .9]])
        x = np.stack([np.interp(dem, steps, ramp[:, c]) for c in range(3)], -1).astype("f4")
    x = x * shade
    land = land.astype("f4")
    soft = cv2.GaussianBlur(land, (0, 0), 1.2)[..., None]
    small = cv2.resize(land, (max(1, w // 8), max(1, h // 8)), interpolation=cv2.INTER_AREA)
    glow = cv2.resize(cv2.GaussianBlur(small, (0, 0), 9), (w, h))[..., None]
    im = (np.clip(x * soft + SEA * (1 + 2.2 * glow) * (1 - soft), 0, 1) * 255).astype("u1")
    for f in files:
        tmp = f.with_name("tmp-" + f.name)
        np.save(tmp, im)
        tmp.replace(f)
        im = cv2.resize(im, (max(1, im.shape[1] // 2), max(1, im.shape[0] // 2)), interpolation=cv2.INTER_AREA)
    return files, box, res, style
