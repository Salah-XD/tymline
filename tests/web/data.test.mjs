import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as D from '../../web/js/data.js';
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
