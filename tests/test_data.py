import json
import sys
from datetime import timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "examples"))
import make_sample  # noqa: E402

from timeline_animator import data  # noqa: E402


@pytest.fixture(scope="module")
def places():
    return data.Places()


def load(tmp_path, content):
    f = tmp_path / "t.json"
    f.write_text(json.dumps(content))
    return data.load(f)


@pytest.mark.parametrize("ios", [False, True])
def test_sample_trips(tmp_path, places, ios):
    tl, year = load(tmp_path, make_sample.build(ios))
    home = data.find_home(tl)
    trips, skipped = data.find_trips(tl, home, places)
    assert year == 2026 and not skipped
    assert data.haversine(home, make_sample.HOME) < 2
    assert len(trips) == len(make_sample.TRIPS)
    assert "Mumbai" in trips[1].name
    assert any(m == data.FLY for _, m in trips[3].modes)


def test_routes_do_not_show_the_exact_home(tmp_path, places):
    tl, _ = load(tmp_path, make_sample.build())
    home = data.find_home(tl)
    trips, _ = data.find_trips(tl, home, places)
    centre = places.near(home)[1:3]
    data.fill_gaps(trips, centre)
    for t in trips:
        assert t.route[0] == t.route[-1] == centre
        assert all(data.haversine(p, centre) > 3.9 for p in t.route[1:-1])


def test_ongoing_trip_is_left_out(tmp_path, places):
    tl, _ = load(tmp_path, make_sample.build())
    home = data.find_home(tl)
    trips, _ = data.find_trips(tl, home, places)
    cut = trips[-1].start + timedelta(hours=10)
    tl.points = [q for q in tl.points if q[0] < cut]
    now, skipped = data.find_trips(tl, home, places)
    assert skipped and len(now) == len(trips) - 1
    now, skipped = data.find_trips(tl, home, places, include_latest=True)
    assert not skipped and len(now) == len(trips)


def test_despike_drops_glitches_but_keeps_flights(tmp_path):
    tl, _ = load(tmp_path, make_sample.build())
    t0 = tl.points[0][0]

    def at(m, p):
        return t0 + timedelta(minutes=m), p

    pts = [at(0, (10, 78)), at(5, (12, 80)), at(10, (10.05, 78))]
    assert len(data.despike(pts, [])) == 2
    assert len(data.despike(pts, [(t0, t0 + timedelta(minutes=10), 600, data.FLY)])) == 3


def test_hill_town_is_not_swallowed_by_the_city(places):
    assert places.near((17.924, 73.658))[0] == "Mahabaleshwar"
    assert places.near((19.055, 72.84))[0] == "Mumbai"


def test_old_takeout_is_refused(tmp_path):
    with pytest.raises(ValueError, match="Timeline export"):
        load(tmp_path, {"locations": []})


def test_via_bends_the_longest_gap():
    t = data.Trip(None, None, [], 0, "", [], [], [(10, 78), (10.1, 78), (12, 80)])
    data.add_via(t, [(11.5, 79.9), (10.5, 79)])
    assert t.route == [(10, 78), (10.1, 78), (10.5, 79), (11.5, 79.9), (12, 80)]


@pytest.mark.parametrize("day, expected", [("2027-01-01T02:00:00.000+05:30", 2026), ("2027-03-02T12:00:00.000+05:30", 2027)])
def test_january_opens_the_year_that_just_ended(tmp_path, day, expected):
    content = make_sample.build()
    content["semanticSegments"].append(
        {"startTime": day, "endTime": day, "visit": {"topCandidate": {"placeLocation": {"latLng": "18.5204°, 73.8567°"}}}})
    assert load(tmp_path, content)[1] == expected
