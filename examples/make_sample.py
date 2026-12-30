"""Write a made-up Timeline export (Android or iPhone layout) for demos and tests.

The traveller is fictional: they live in Pune and nothing here comes from a real person.
Usage: python examples/make_sample.py sample.json [--ios]
"""
import json
import random
import sys
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
HOME = (18.5204, 73.8567)
CAR, BUS, TRAIN, BIKE, FLY = "IN_PASSENGER_VEHICLE", "IN_BUS", "IN_TRAIN", "MOTORCYCLING", "FLYING"
SPEED = {CAR: 60, BUS: 45, TRAIN: 65, BIKE: 45, FLY: 600, "IN_FERRY": 35}
MUMBAI = [(18.75, 73.40), (18.99, 73.12), (19.0760, 72.8777)]
GOA = [(17.68, 74.00), (16.85, 74.58), (16.70, 74.24), (15.86, 74.50), (15.4909, 73.8278)]
# (start, [(mode, waypoints, hours to stay at the end)])
TRIPS = [
    ("2026-01-24T06:00", [(BIKE, [(18.28, 73.86), (17.95, 73.80), (17.9237, 73.6586)], 26)]),
    ("2026-02-14T07:00", [(TRAIN, MUMBAI, 30)]),
    ("2026-03-20T05:30", [(CAR, GOA, 60), (CAR, [(15.40, 74.02), (15.45, 75.01), (15.27, 76.39)], 30)]),
    ("2026-05-02T08:00", [(CAR, MUMBAI, 5), (FLY, [(23.8, 74.9), (28.6139, 77.2090)], 20),
                          (BUS, [(29.39, 76.97), (30.73, 76.78), (31.71, 76.93), (32.2396, 77.1887)], 70)]),
    ("2026-07-11T06:30", [(BIKE, [(19.09, 74.74), (19.8762, 75.3433)], 28)]),
    ("2026-09-05T21:00", [(TRAIN, [(17.66, 75.91), (17.33, 76.83), (17.3850, 78.4867)], 40)]),
    ("2026-10-17T05:00", [(CAR, GOA[:3] + [(16.99, 73.31)], 34)]),
    ("2026-12-05T09:00", [(CAR, MUMBAI, 6), (FLY, [(14.0, 74.6), (9.9312, 76.2673)], 24),
                          (CAR, [(10.06, 76.63), (10.0889, 77.0595)], 40)]),
]


def km(a, b):
    from math import cos, hypot, radians
    return 111.2 * hypot(a[0] - b[0], (a[1] - b[1]) * cos(radians((a[0] + b[0]) / 2)))


def build(ios=False, home=HOME, trips=TRIPS, tz=IST, daily=BIKE):
    rng, out = random.Random(7), []

    def pt(p):
        return f"geo:{p[0]:.6f},{p[1]:.6f}" if ios else f"{p[0]:.7f}°, {p[1]:.7f}°"

    def seg(a, b, **body):
        out.append({"startTime": a.isoformat(timespec="milliseconds"),
                    "endTime": b.isoformat(timespec="milliseconds"), **body})

    def visit(a, b, p, kind="UNKNOWN"):
        kind = kind.replace("INFERRED_", "").title() if ios else kind
        seg(a, b, visit={"probability": "0.9", "topCandidate": {
            "semanticType": kind, "placeLocation": pt(p) if ios else {"latLng": pt(p)}}})

    def move(t, stops, mode):
        start, total, path = t, 0, []
        for a, b in zip(stops, stops[1:]):
            d = km(a, b)
            n = max(2, int(d / (90 if mode == FLY else 7)))
            dx = dy = 0
            for i in range(n + 1):
                f = i / n
                if mode != FLY and 0 < i < n:  # wander a little, like a road
                    dx, dy = dx * .8 + rng.gauss(0, .012), dy * .8 + rng.gauss(0, .012)
                    calm = min(1, 4 * f, 4 * (1 - f))
                else:
                    calm = 0
                path.append((t + timedelta(hours=f * d / SPEED[mode]),
                             (a[0] + f * (b[0] - a[0]) + dx * calm, a[1] + f * (b[1] - a[1]) + dy * calm)))
            t += timedelta(hours=d / SPEED[mode])
            total += d
        if ios:
            seg(start, t, timelinePath=[{"point": pt(p), "durationMinutesOffsetFromStartTime":
                                         str(round((w - start).total_seconds() / 60))} for w, p in path])
        else:
            seg(start, t, timelinePath=[{"point": pt(p), "time": w.isoformat(timespec="milliseconds")}
                                        for w, p in path])
        a, b = pt(stops[0]), pt(stops[-1])
        seg(start, t, activity={
            "start": a if ios else {"latLng": a}, "end": b if ios else {"latLng": b},
            "distanceMeters": str(total * 1000) if ios else total * 1000,
            "topCandidate": {"type": mode.lower().replace("_", " ") if ios else mode}})
        return t

    clock = datetime(2026, 1, 1, 8, tzinfo=tz)
    for start, legs in trips:
        begin = datetime.fromisoformat(start).replace(tzinfo=tz)
        while clock + timedelta(days=2) < begin:  # everyday rides around town
            near = (home[0] + rng.uniform(-.08, .08), home[1] + rng.uniform(-.08, .08))
            visit(clock, clock + timedelta(hours=9), home, "INFERRED_HOME")
            t = move(clock + timedelta(hours=9), [home, near], daily)
            move(t + timedelta(hours=2), [near, home], daily)
            clock += timedelta(days=2)
        t, here = begin, home
        for mode, way, stay in legs:
            t = move(t, [here] + way, mode)
            visit(t, t + timedelta(hours=stay), way[-1])
            t, here = t + timedelta(hours=stay), way[-1]
        for mode, way, _ in reversed(legs):
            i = [leg[1] for leg in legs].index(way)
            before = legs[i - 1][1][-1] if i else home
            t = move(t, way[::-1] + [before], mode)
        clock = t + timedelta(hours=1)
        visit(t, clock, home, "INFERRED_HOME")
    end = datetime(2026, 12, 28, 9, tzinfo=tz)
    visit(clock, end, home, "INFERRED_HOME")
    return out if ios else {"semanticSegments": out, "rawSignals": []}


if __name__ == "__main__":
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump(build("--ios" in sys.argv), f, ensure_ascii=False, indent=1)
