"""Read a Timeline export and work out trips, stops, distances and transport."""
import bisect
import collections
import heapq
import json
import math
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timedelta

import geonamescache

FLY = "FLYING"


def plain(name):
    """Drop transliteration marks (Manāli -> Manali) but keep é, ü, ñ and so on."""
    s = unicodedata.normalize("NFD", name)
    return unicodedata.normalize("NFC", s.replace("\u0304", "").replace("\u0323", ""))


def haversine(a, b):
    """Distance in km between two (lat, lng) points."""
    la, lo, lb, lp = map(math.radians, (a[0], a[1], b[0], b[1]))
    x = math.sin((lb - la) / 2) ** 2 + math.cos(la) * math.cos(lb) * math.sin((lp - lo) / 2) ** 2
    return 12742 * math.asin(math.sqrt(min(1, x)))


def _time(s):
    t = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return t if t.tzinfo else t.astimezone()


def _point(v):
    """Accepts '9.1°, 78.2°', 'geo:9.1,78.2' and {'latLng': ...}."""
    if isinstance(v, dict):
        v = v.get("latLng")
    if not v:
        return None
    a, b = v.replace("geo:", "").replace("°", "").split(",")[:2]
    return float(a), float(b)


@dataclass
class Timeline:
    points: list = field(default_factory=list)  # (time, (lat, lng))
    moves: list = field(default_factory=list)   # (start, end, km, mode)
    visits: list = field(default_factory=list)  # (start, end, (lat, lng), kind)


def load(path, year=None):
    """Load an Android (Timeline.json) or iPhone (location-history.json) export."""
    with open(path, encoding="utf-8") as f:
        raw = json.load(f)
    segments = raw.get("semanticSegments") if isinstance(raw, dict) else raw
    if not isinstance(segments, list) or not segments:
        raise ValueError(
            "This does not look like a Timeline export. Export it from the phone "
            "(see the README); the older Google Takeout format is not supported.")
    tl = Timeline()
    for s in segments:
        if "startTime" not in s or "endTime" not in s:
            continue
        a, b = _time(s["startTime"]), _time(s["endTime"])
        for q in s.get("timelinePath", []):
            p = _point(q.get("point"))
            if p:
                t = _time(q["time"]) if "time" in q else a + timedelta(
                    minutes=float(q.get("durationMinutesOffsetFromStartTime", 0)))
                tl.points.append((t, p))
        if "activity" in s:
            act = s["activity"]
            u, v = _point(act.get("start")), _point(act.get("end"))
            mode = (act.get("topCandidate") or {}).get("type") or "UNKNOWN"
            mode = mode.upper().replace(" ", "_")
            tl.moves.append((a, b, float(act.get("distanceMeters") or 0) / 1000, mode))
            tl.points += [(t, p) for t, p in ((a, u), (b, v)) if p]
        if "visit" in s:
            top = s["visit"].get("topCandidate") or {}
            p = _point(top.get("placeLocation"))
            if p:
                kind = (top.get("semanticType") or "").upper().replace("INFERRED_", "")
                tl.visits.append((a, b, p, kind))
                tl.points += [(a, p), (b, p)]
    if not tl.points:
        raise ValueError("No location points found in this file.")
    if not year:
        # The newest year, unless it has only just begun and there is an earlier one.
        last, seen = max(t for t, _ in tl.points), sorted({t.year for t, _ in tl.points})
        year = seen[-2] if last.month < 3 and len(seen) > 1 else seen[-1]
    tl.points = sorted((q for q in tl.points if q[0].year == year), key=lambda q: q[0])
    tl.moves = sorted((m for m in tl.moves if m[0].year == year), key=lambda m: m[0])
    tl.visits = sorted((v for v in tl.visits if v[0].year == year), key=lambda v: v[0])
    if not tl.points:
        raise ValueError(f"No location points found for {year}.")
    return tl, year


def find_home(tl):
    """The most visited place marked as home, or else where most time was spent."""
    marked = collections.Counter()
    dwell = collections.Counter()
    for a, b, p, kind in tl.visits:
        cell = (round(p[0], 2), round(p[1], 2))
        dwell[cell] += (b - a).total_seconds()
        if kind == "HOME":
            marked[cell] += 1
    if marked:
        return marked.most_common(1)[0][0]
    if dwell:
        return dwell.most_common(1)[0][0]
    cells = collections.Counter((round(p[0], 2), round(p[1], 2)) for _, p in tl.points)
    return cells.most_common(1)[0][0]


def despike(points, moves):
    """Drop GPS glitches: points that need an impossible speed (flights are kept)."""
    flights = [(m[0], m[1]) for m in moves if m[3] == FLY]

    def flying(a, b):
        return any(x <= b and y >= a for x, y in flights)

    def speed(a, b):
        return haversine(a[1], b[1]) / max((b[0] - a[0]).total_seconds() / 3600, 1 / 60)

    out = []
    for q in points:
        if out and q[1] == out[-1][1]:
            continue
        out.append(q)
        while len(out) >= 3:
            a, m, b = out[-3:]
            detour = haversine(a[1], m[1]) + haversine(m[1], b[1]) - haversine(a[1], b[1])
            if detour > 1 and (speed(a, m) > 130 or speed(m, b) > 130) and not flying(a[0], b[0]):
                del out[-2]
            else:
                break
    return out


class Places:
    """Offline town lookup (GeoNames)."""

    def __init__(self):
        gc = geonamescache.GeonamesCache(min_city_population=1000)
        self.grid = collections.defaultdict(list)
        self.cache = {}
        for c in gc.get_cities().values():
            t = (plain(c["name"]), c["latitude"], c["longitude"], max(c["population"], 1000),
                 c["countrycode"], c["admin1code"])
            self.grid[(math.floor(t[1]), math.floor(t[2]))].append(t)

    def near(self, p):
        """(name, lat, lng, population, country, region), or None in the wild."""
        key = (round(p[0], 2), round(p[1], 2))
        if key not in self.cache:
            y, x = math.floor(p[0]), math.floor(p[1])
            near = [(haversine(p, t[1:3]), t) for a in (-1, 0, 1) for b in (-1, 0, 1)
                    for t in self.grid[(y + a, x + b)]]
            best = None
            if near:
                d, best = min(near, key=lambda n: n[0] / n[1][3] ** .25)
                # Suburbs belong to the big city whose reach covers them.
                big = [t for k, t in near if t[3] >= 2 * best[3]
                       and k < 5 * (t[3] / 1e5) ** .45]
                if big:
                    best = max(big, key=lambda t: t[3])
                elif d > 60:
                    best = None
            self.cache[key] = best
        return self.cache[key]


@dataclass
class Trip:
    start: datetime
    end: datetime
    points: list
    km: float
    name: str
    stops: list           # [(name, (lat, lng))]
    modes: list           # [(route fraction, mode)]
    route: list = None    # drawn route, with GPS gaps filled


def _split(points, home, radius):
    runs, cur = [], []
    for i, q in enumerate(points):
        if haversine(home, q[1]) > radius:
            cur.append(i)
        elif cur:
            runs.append((cur[0], cur[-1]))
            cur = []
    if cur:
        runs.append((cur[0], cur[-1]))
    last = -1
    for i, j in runs:
        far = (points[i][0], points[j][0])
        while i > max(last, 0) and haversine(home, points[i][1]) > 6:
            i -= 1
        while j < len(points) - 1 and haversine(home, points[j][1]) > 6:
            j += 1
        if i < last:
            continue
        last = j
        yield far, points[i:j + 1]


def find_trips(tl, home, places, radius=35, min_distance=60, include_latest=False):
    """Split the year into trips away from home. Returns (trips, skipped_latest)."""
    pts = despike(tl.points, tl.moves)
    trips, skipped = [], False
    newest = tl.points[-1][0]
    for (start, end), seg in _split(pts, home, radius):
        reach = max(haversine(home, q[1]) for q in seg)
        if reach < min_distance or (end - start) < timedelta(minutes=30):
            continue
        # A trip still running when the file was exported reveals a live location.
        if newest - end < timedelta(hours=12) and haversine(home, seg[-1][1]) > 6 and not include_latest:
            skipped = True
            continue
        dist = [0]
        for u, v in zip(seg, seg[1:]):
            dist.append(dist[-1] + haversine(u[1], v[1]))
        t0, t1 = seg[0][0], seg[-1][0]
        times = [q[0] for q in seg]
        modes = [(dist[min(bisect.bisect_left(times, m[0]), len(dist) - 1)] / dist[-1], m[3])
                 for m in tl.moves if m[0] >= t0 and m[1] <= t1 and m[2] > 8]
        hours, where = collections.Counter(), {}  # `where` keeps visiting order
        for a, b, p, _ in tl.visits:
            if a < t1 and b > t0 and haversine(home, p) > radius * .7:
                c = places.near(p)
                if c:
                    hours[c[0]] += (min(b, t1) - max(a, t0)).total_seconds() / 3600
                    where[c[0]] = c[1:3]
        far = max(seg, key=lambda q: haversine(home, q[1]))[1]
        top = hours.most_common(2)
        if not top or top[0][1] < .75:
            c = places.near(far)
            top = [(c[0] if c else "Off the map", 1)]
            where[top[0][0]] = c[1:3] if c else far
        names = [n for n, x in top if x >= .15 * top[0][1] and (x >= 2 or n == top[0][0])]
        names.sort(key=list(where).index)
        trips.append(Trip(start, end, seg, dist[-1], " & ".join(names),
                          [(n, tuple(where[n])) for n in names], modes))
    return trips, skipped


def fill_gaps(trips, home, gap=28):
    """Where GPS dropped out, borrow the road recorded on another trip."""
    nodes, adj, grid = [], collections.defaultdict(dict), collections.defaultdict(list)
    for t in trips:
        prev = None
        for _, p in t.points:
            i = len(nodes)
            nodes.append(p)
            k = (int(p[0] * 25), int(p[1] * 25))
            for a in (-1, 0, 1):
                for b in (-1, 0, 1):
                    for j in grid[(k[0] + a, k[1] + b)]:
                        d = haversine(nodes[j], p)
                        if d < 4:
                            adj[i][j] = adj[j][i] = d * 1.3 + .3
            grid[k].append(i)
            if prev is not None and haversine(nodes[prev], p) < 22:
                adj[i][prev] = adj[prev][i] = haversine(nodes[prev], p)
            prev = i

    def find(a, b):
        cost = {i: haversine(n, a) for i, n in enumerate(nodes) if haversine(n, a) < 8}
        goal = {i for i, n in enumerate(nodes) if haversine(n, b) < 12}
        heap, back = [(d, i) for i, d in cost.items()], {}
        heapq.heapify(heap)
        while heap and goal:
            d, i = heapq.heappop(heap)
            if d > cost[i]:
                continue
            if d > 1.7 * haversine(a, b):
                return []
            if i in goal:
                out = [nodes[i]]
                while i in back:
                    i = back[i]
                    out.append(nodes[i])
                return out[::-1]
            for j, w in adj[i].items():
                if d + w < cost.get(j, 1e9):
                    cost[j], back[j] = d + w, i
                    heapq.heappush(heap, (d + w, j))
        return []

    for t in trips:
        flew = any(m == FLY for _, m in t.modes)
        # Never draw the exact home: routes start at `home`, a town centre.
        pts = [p for _, p in t.points if haversine(home, p) > 4]
        pts = [home] + pts + [home]
        out = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            if not flew and haversine(a, b) > gap:
                out += find(a, b)
            out.append(b)
        t.route = out


def add_via(trip, via):
    """Bend the longest straight stretch of a drawn route through the given points."""
    r = trip.route
    i = max(range(len(r) - 1), key=lambda k: haversine(r[k], r[k + 1]))
    if haversine(r[i], via[0]) > haversine(r[i], via[-1]):
        via = via[::-1]
    r[i + 1:i + 1] = via


def local_km(tl, trips):
    """(time, km) of every move that is not part of a trip."""
    spans = [(t.points[0][0], t.points[-1][0]) for t in trips]
    return [(m[0], m[2]) for m in tl.moves if not any(a <= m[0] <= b for a, b in spans)]


def count_places(tl, trips, home, places, radius=35):
    """Towns with at least an hour's stop on trips, and their regions and countries."""
    hours, info = collections.Counter(), {}
    for t in trips:
        a0, b0 = t.points[0][0], t.points[-1][0]
        for a, b, p, _ in tl.visits:
            if a < b0 and b > a0 and haversine(home, p) > radius * .7:
                c = places.near(p)
                if c:
                    hours[c[:3]] += (min(b, b0) - max(a, a0)).total_seconds() / 3600
                    info[c[:3]] = c
    kept = [info[k] for k, v in hours.items() if v >= 1]
    h = places.near(home)
    regions = {(c[4], c[5]) for c in list(info.values()) + ([h] if h else [])}
    return len(kept), regions, {r[0] for r in regions}
