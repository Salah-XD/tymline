import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as D from '../../web/js/data.js';
import { Land, needsLand, keepOnLand } from '../../web/js/land.js';
import { Scene, homography, ground, project } from '../../web/js/scene.js';

const root = new URL('../../', import.meta.url).pathname;
const places = new D.Places(readFileSync(root + 'web/data/cities.txt', 'utf8'));
const sample = readFileSync(root + 'web/data/sample.json', 'utf8');
const analyse = text => {
  const all = D.parse(text), tl = D.pickYear(all, D.years(all)[0]), home = D.findHome(tl);
  return { tl, home, trips: D.findTrips(tl, home, places) };
};
const OPT = { format: '9:16', tilt: 33, hookOn: true, cardOn: true, counterOn: true, tripOn: true, palette: 'Neon', seconds: 30, zoom: 1 };

test('finds the sample trips', () => {
  const { trips } = analyse(sample);
  assert.deepEqual(trips.map(t => t.name), ['Mahabaleshwar', 'Mumbai', 'Panjim & Hosapete', 'Delhi & Manali', 'Aurangabad', 'Hyderabad', 'Ratnagiri', 'Kochi & Munnar']);
  assert.equal(trips[0].date, '24–25 Jan');
});

test('iPhone export gives the same trips', () => {
  const f = join(tmpdir(), `ios-${process.pid}.json`);
  execFileSync('python3', [root + 'examples/make_sample.py', f, '--ios']);
  const a = analyse(readFileSync(f, 'utf8')).trips, b = analyse(sample).trips;
  assert.deepEqual(a.map(t => [t.name, Math.round(t.km)]), b.map(t => [t.name, Math.round(t.km)]));
});

test('the exact home is never in a drawn route', () => {
  const { home, trips } = analyse(sample), centre = places.near(home).p;
  D.fillGaps(trips, centre);
  for (const t of trips) {
    assert.deepEqual(t.route[0], centre);
    assert.ok(t.route.slice(1, -1).every(p => D.km(p, centre) > 3.9));
  }
});

test('a trip still going on is flagged', () => {
  const all = D.parse(sample), tl = D.pickYear(all, 2026), home = D.findHome(tl);
  const full = D.findTrips(tl, home, places), cut = (full.at(-1).t0 + full.at(-1).t1) / 2;
  assert.ok(full.every(t => !t.ongoing));
  tl.points = tl.points.filter(q => q.t < cut);
  assert.equal(D.findTrips(tl, home, places).at(-1).ongoing, true);
});

test('scene: opening can be switched off, totals add up, camera maths is consistent', () => {
  const { tl, home, trips } = analyse(sample), centre = places.near(home).p;
  D.fillGaps(trips, centre);
  const local = D.localMoves(tl, trips);
  const a = new Scene(trips, centre, local, [], OPT), b = new Scene(trips, centre, local, [], { ...OPT, hookOn: false });
  assert.ok(b.intro < a.intro);
  const sum = trips.reduce((s, t) => s + t.km, 0) + local.reduce((s, m) => s + m.km, 0);
  assert.ok(Math.abs(a.total - sum) < 1e-6);
  const cam = a.camera(12), g = ground(cam, a.fmt, a.tilt, 200, 1500), p = project(homography(cam, a.fmt, a.tilt), g);
  assert.ok(Math.hypot(p[0] - 200, p[1] - 1500) < .01);
});

test('refuses files that are not a Timeline export', () => {
  assert.throws(() => D.parse('{"locations":[]}'), /not a Timeline export/);
  assert.throws(() => D.parse('hello'), /JSON/);
});

test('a gap across the sea is led along the coast, unless it was a boat or a flight', () => {
  const land = new Land(readFileSync(root + 'web/data/land.txt', 'utf8')), a = [9.92, 78.12], b = [8.76, 78.13], c = [10.77, 79.84], d = [9.29, 79.31];
  const sea = r => r.slice(1).reduce((s, p, i) => s + land.seaKm(r[i], p), 0);
  const trip = (mode, ...route) => ({ route, points: [], modes: [[0, mode]] });
  assert.ok(sea([c, d]) > 60);
  const car = trip('IN_PASSENGER_VEHICLE', c, d), boat = trip('IN_FERRY', c, d), inland = trip('IN_BUS', a, b);
  assert.ok(needsLand([car]) && !needsLand([boat]));
  keepOnLand([car, boat, inland], land);
  assert.ok(sea(car.route) < .3 * sea([c, d]));
  assert.deepEqual([car.route[0], car.route.at(-1)], [c, d]);
  assert.equal(boat.route.length, 2);
  assert.equal(inland.route.length, 2);
});

test('the world samples are read as real trips abroad', () => {
  const dir = root + 'examples/world/', count = {};
  for (const f of readdirSync(dir)) {
    const { tl, home, trips } = analyse(readFileSync(dir + f, 'utf8'));
    assert.equal(trips.length, 8, f);
    count[f] = D.countPlaces(tl, trips, home, places).countries.length;
  }
  assert.deepEqual(count, { 'americas-from-new-york.json': 6, 'asia-pacific-africa-from-singapore.json': 11, 'europe-from-london.json': 8 });
});

test('motion is smooth and the vehicle stays in frame', () => {
  for (const f of ['web/data/sample.json', ...readdirSync(root + 'examples/world').map(n => 'examples/world/' + n)]) {
    const { tl, home, trips } = analyse(readFileSync(root + f, 'utf8')), centre = places.near(home).p;
    D.fillGaps(trips, centre);
    for (const motion of ['Cinematic', 'Gentle', 'Still']) {
      const s = new Scene(trips, centre, D.localMoves(tl, trips), [], { ...OPT, seconds: 48, motion });
      let was = null;
      for (let t = s.intro; t < s.end - .3; t += 1 / 30) {
        const [k, share] = s.state(t);
        if (k < 0) continue;
        const [x, y] = project(homography(s.camera(t), s.fmt, s.tilt), s.position(s.trips[k], share)), turn = s.heading(s.trips[k], t);
        assert.ok(x > 40 && x < 1040 && y > 330 && y < 1400, `${f} ${motion} ${t.toFixed(1)} s: ${x | 0},${y | 0}`);
        if (was?.k === k) {
          assert.ok(Math.hypot(x - was.x, y - was.y) < 80, `${f} ${motion} jumps at ${t.toFixed(1)} s`);
          assert.ok(Math.abs(turn - was.turn) < .35, `${f} ${motion} flips at ${t.toFixed(1)} s`);
        }
        was = { k, x, y, turn };
      }
    }
  }
});

test('in January the year that just ended opens first', () => {
  const at = iso => JSON.stringify({ semanticSegments: [...JSON.parse(sample).semanticSegments,
    { startTime: iso, endTime: iso, visit: { topCandidate: { placeLocation: { latLng: '18.5204°, 73.8567°' } } } }] });
  assert.equal(D.bestYear(D.parse(sample)), 2026);
  assert.equal(D.bestYear(D.parse(at('2027-01-01T02:00:00.000+05:30'))), 2026); // still 2026 in UTC
  assert.equal(D.bestYear(D.parse(at('2027-02-20T12:00:00.000+05:30'))), 2026);
  assert.equal(D.bestYear(D.parse(at('2027-03-02T12:00:00.000+05:30'))), 2027);
  assert.deepEqual(D.years(D.parse(at('2027-01-01T02:00:00.000+05:30'))), [2027, 2026]);
});
