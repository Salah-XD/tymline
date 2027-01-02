// Reads a Timeline export and finds trips. Everything here runs in the browser;
// nothing is uploaded. Port of timeline_animator/data.py.
const RAD = Math.PI / 180;
export const HOUR = 3600e3;

export function km(a, b) {
  const s1 = Math.sin((b[0] - a[0]) * RAD / 2), s2 = Math.sin((b[1] - a[1]) * RAD / 2);
  const x = s1 * s1 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * s2 * s2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, x)));
}

function point(v) {
  if (v && typeof v === 'object') v = v.latLng;
  if (!v) return null;
  const [a, b] = v.replace('geo:', '').replaceAll('°', '').split(',').map(Number);
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

// Minutes to add to UTC to get the clock time where it happened.
function offset(s, ms) {
  const m = /([+-])(\d\d):?(\d\d)$/.exec(s);
  if (m) return (m[1] === '-' ? -1 : 1) * (m[2] * 60 + +m[3]);
  return -new Date(ms).getTimezoneOffset();
}

const NOT_TIMELINE = 'This is not a Timeline export. Export it from your phone with the steps on this page. The older Google Takeout file does not work.';

export function parse(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new Error('This file could not be read as JSON. Choose the file your phone exported, unchanged.'); }
  const segs = Array.isArray(raw) ? raw : raw?.semanticSegments;
  if (!Array.isArray(segs) || !segs.length) throw new Error(NOT_TIMELINE);
  const tl = { points: [], moves: [], visits: [] };
  const add = (t, off, p) => { if (p && Number.isFinite(t)) tl.points.push({ t, off, p }); };
  for (const s of segs) {
    if (!s.startTime || !s.endTime) continue;
    const a = Date.parse(s.startTime), b = Date.parse(s.endTime);
    const off = s.startTimeTimezoneUtcOffsetMinutes ?? offset(s.startTime, a);
    for (const q of s.timelinePath ?? []) {
      add(q.time ? Date.parse(q.time) : a + 60e3 * (+q.durationMinutesOffsetFromStartTime || 0), off, point(q.point));
    }
    if (s.activity) {
      const mode = (s.activity.topCandidate?.type || 'UNKNOWN').toUpperCase().replaceAll(' ', '_');
      tl.moves.push({ a, b, off, km: (+s.activity.distanceMeters || 0) / 1000, mode });
      add(a, off, point(s.activity.start));
      add(b, off, point(s.activity.end));
    }
    if (s.visit) {
      const top = s.visit.topCandidate ?? {}, p = point(top.placeLocation);
      if (p) {
        tl.visits.push({ a, b, off, p, kind: (top.semanticType || '').toUpperCase().replace('INFERRED_', '') });
        add(a, off, p);
        add(b, off, p);
      }
    }
  }
  if (!tl.points.length) throw new Error(NOT_TIMELINE);
  return tl;
}

const yearOf = (t, off) => new Date(t + off * 60e3).getUTCFullYear();

export function years(tl) {
  return [...new Set(tl.points.map(q => yearOf(q.t, q.off)))].sort((a, b) => b - a);
}

// The year to open first: the newest, unless it has only just begun and there is an earlier one.
export function bestYear(tl) {
  const list = years(tl), last = tl.points.reduce((a, q) => Math.max(a, q.t + q.off * 60e3), -Infinity);
  return list.length > 1 && new Date(last).getUTCMonth() < 2 ? list[1] : list[0];
}

export function pickYear(tl, year) {
  return {
    points: tl.points.filter(q => yearOf(q.t, q.off) === year).sort((x, y) => x.t - y.t),
    moves: tl.moves.filter(m => yearOf(m.a, m.off) === year).sort((x, y) => x.a - y.a),
    visits: tl.visits.filter(v => yearOf(v.a, v.off) === year).sort((x, y) => x.a - y.a),
  };
}

export function findHome(tl) {
  const marked = new Map(), dwell = new Map(), seen = new Map();
  const cell = p => p.map(v => v.toFixed(2)).join();
  const inc = (m, k, n) => m.set(k, (m.get(k) || 0) + n);
  for (const v of tl.visits) {
    inc(dwell, cell(v.p), v.b - v.a);
    if (v.kind === 'HOME') inc(marked, cell(v.p), 1);
  }
  for (const q of tl.points) inc(seen, cell(q.p), 1);
  const m = [marked, dwell, seen].find(x => x.size);
  return [...m].reduce((x, y) => (y[1] > x[1] ? y : x))[0].split(',').map(Number);
}

export function despike(points, moves) {
  const flights = moves.filter(m => m.mode === 'FLYING');
  const flying = (a, b) => flights.some(f => f.a <= b && f.b >= a);
  const speed = (x, y) => km(x.p, y.p) / Math.max((y.t - x.t) / HOUR, 1 / 60);
  const out = [];
  for (const q of points) {
    const last = out[out.length - 1];
    if (last && last.p[0] === q.p[0] && last.p[1] === q.p[1]) continue;
    out.push(q);
    while (out.length >= 3) {
      const [a, m, b] = out.slice(-3);
      const detour = km(a.p, m.p) + km(m.p, b.p) - km(a.p, b.p);
      if (detour > 1 && (speed(a, m) > 130 || speed(m, b) > 130) && !flying(a.t, b.t)) out.splice(-2, 1);
      else break;
    }
  }
  return out;
}

export class Places {
  constructor(text) {
    this.grid = new Map();
    this.cache = new Map();
    for (const line of text.split('\n')) {
      const [name, lat, lng, pop, cc, region] = line.split('|');
      const t = { name, p: [+lat, +lng], pop: Math.max(+pop, 1000), cc, region };
      const k = Math.floor(t.p[0]) + ',' + Math.floor(t.p[1]);
      if (!this.grid.has(k)) this.grid.set(k, []);
      this.grid.get(k).push(t);
    }
  }

  near(p) {
    const key = p[0].toFixed(2) + ',' + p[1].toFixed(2);
    if (this.cache.has(key)) return this.cache.get(key);
    const y = Math.floor(p[0]), x = Math.floor(p[1]), near = [];
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const t of this.grid.get((y + a) + ',' + (x + b)) ?? []) near.push([km(p, t.p), t]);
    }
    let best = null, d = Infinity, score = Infinity;
    for (const [k, t] of near) {
      const s = k / t.pop ** .25;
      if (s < score) { score = s; best = t; d = k; }
    }
    if (best) {
      // Suburbs belong to the big city whose reach covers them.
      const big = near.filter(([k, t]) => t.pop >= 2 * best.pop && k < 5 * (t.pop / 1e5) ** .45).map(n => n[1]);
      if (big.length) best = big.reduce((u, v) => (v.pop > u.pop ? v : u));
      else if (d > 60) best = null;
    }
    this.cache.set(key, best);
    return best;
  }
}

function* split(points, home, radius) {
  const runs = [];
  let cur = null;
  points.forEach((q, i) => {
    if (km(home, q.p) > radius) cur = cur ? [cur[0], i] : [i, i];
    else if (cur) { runs.push(cur); cur = null; }
  });
  if (cur) runs.push(cur);
  let last = -1;
  for (let [i, j] of runs) {
    const far = [points[i], points[j]];
    while (i > Math.max(last, 0) && km(home, points[i].p) > 6) i--;
    while (j < points.length - 1 && km(home, points[j].p) > 6) j++;
    if (i < last) continue;
    last = j;
    yield [far, points.slice(i, j + 1)];
  }
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

function dateLabel(a, b) {
  const f = q => {
    const d = new Date(q.t + q.off * 60e3);
    return [d.getUTCDate(), MONTHS[d.getUTCMonth()]];
  };
  const [d1, m1] = f(a), [d2, m2] = f(b);
  if (m1 === m2) return d1 === d2 ? `${d2} ${m2}` : `${d1}–${d2} ${m2}`;
  return `${d1} ${m1} – ${d2} ${m2}`;
}

export function findTrips(tl, home, places, radius = 35) {
  const pts = despike(tl.points, tl.moves), trips = [];
  const newest = tl.points[tl.points.length - 1].t;
  for (const [[start, end], seg] of split(pts, home, radius)) {
    let far = seg[0].p, reach = 0;
    for (const q of seg) { const d = km(home, q.p); if (d > reach) { reach = d; far = q.p; } }
    if (reach < Math.max(60, radius) || end.t - start.t < HOUR / 2) continue;
    const t0 = seg[0].t, t1 = seg[seg.length - 1].t, dist = [0];
    for (let i = 1; i < seg.length; i++) dist.push(dist[i - 1] + km(seg[i - 1].p, seg[i].p));
    const total = dist[dist.length - 1];
    const modes = tl.moves.filter(m => m.a >= t0 && m.b <= t1 && m.km > 8).map(m => {
      const i = seg.findIndex(q => q.t >= m.a);
      return [dist[i < 0 ? dist.length - 1 : i] / total, m.mode];
    });
    const stay = new Map(); // keeps visiting order
    for (const v of tl.visits) {
      if (v.a >= t1 || v.b <= t0 || km(home, v.p) <= radius * .7) continue;
      const c = places.near(v.p);
      if (!c) continue;
      const s = stay.get(c.name) ?? { hours: 0, p: c.p };
      s.hours += (Math.min(v.b, t1) - Math.max(v.a, t0)) / HOUR;
      stay.set(c.name, s);
    }
    let top = [...stay].sort((x, y) => y[1].hours - x[1].hours).slice(0, 2);
    if (!top.length || top[0][1].hours < .75) {
      const c = places.near(far);
      top = [[c?.name ?? 'Off the map', { hours: 1, p: c?.p ?? far }]];
    }
    const max = top[0];
    const order = [...stay.keys()];
    const stops = top.filter(s => s[1].hours >= .15 * max[1].hours && (s[1].hours >= 2 || s === max))
      .sort((x, y) => order.indexOf(x[0]) - order.indexOf(y[0])).map(([name, s]) => ({ name, p: s.p }));
    trips.push({
      points: seg, t0, t1, km: total, modes, stops, name: stops.map(s => s.name).join(' & '), date: dateLabel(start, end),
      // Still away from home at the end of the file: showing it could reveal where you are now.
      ongoing: newest - end.t < 12 * HOUR && km(home, seg[seg.length - 1].p) > 6,
    });
  }
  return trips;
}

// Where GPS dropped out, borrow the road recorded on another trip.
export function fillGaps(trips, home, gap = 28) {
  const nodes = [], adj = [], grid = new Map();
  const link = (i, j, w) => { adj[i].set(j, w); adj[j].set(i, w); };
  for (const t of trips) {
    let prev = -1;
    for (const { p } of t.points) {
      const i = nodes.push(p) - 1, y = Math.trunc(p[0] * 25), x = Math.trunc(p[1] * 25);
      adj.push(new Map());
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        for (const j of grid.get((y + a) + ',' + (x + b)) ?? []) {
          const d = km(nodes[j], p);
          if (d < 4) link(i, j, d * 1.3 + .3);
        }
      }
      const k = y + ',' + x;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
      if (prev >= 0) { const d = km(nodes[prev], p); if (d < 22) link(i, prev, d); }
      prev = i;
    }
  }
  const find = (a, b) => {
    const cost = new Map(), back = new Map(), goal = new Set(), heap = [];
    const limit = 1.7 * km(a, b);
    const push = (d, i) => {
      let c = heap.push([d, i]) - 1;
      while (c) { const q = (c - 1) >> 1; if (heap[q][0] <= heap[c][0]) break; [heap[q], heap[c]] = [heap[c], heap[q]]; c = q; }
    };
    const pop = () => {
      const top = heap[0], end = heap.pop();
      if (heap.length) {
        heap[0] = end;
        for (let c = 0; ;) {
          let m = c;
          for (const q of [2 * c + 1, 2 * c + 2]) if (q < heap.length && heap[q][0] < heap[m][0]) m = q;
          if (m === c) break;
          [heap[m], heap[c]] = [heap[c], heap[m]];
          c = m;
        }
      }
      return top;
    };
    nodes.forEach((n, i) => {
      const d = km(n, a);
      if (d < 8) { cost.set(i, d); push(d, i); }
      if (km(n, b) < 12) goal.add(i);
    });
    if (!goal.size) return [];
    while (heap.length) {
      const [d, i] = pop();
      if (d > cost.get(i)) continue;
      if (d > limit) return [];
      if (goal.has(i)) {
        const out = [nodes[i]];
        for (let k = i; back.has(k);) { k = back.get(k); out.push(nodes[k]); }
        return out.reverse();
      }
      for (const [j, w] of adj[i]) {
        if (d + w < (cost.get(j) ?? Infinity)) { cost.set(j, d + w); back.set(j, i); push(d + w, j); }
      }
    }
    return [];
  };
  for (const t of trips) {
    const flew = t.modes.some(m => m[1] === 'FLYING');
    // The exact home is never drawn: routes start at `home`, a town centre.
    const pts = [home, ...t.points.map(q => q.p).filter(p => km(home, p) > 4), home];
    t.route = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      if (!flew && km(pts[i - 1], pts[i]) > gap) t.route.push(...find(pts[i - 1], pts[i]));
      t.route.push(pts[i]);
    }
  }
}

export function localMoves(tl, trips) {
  return tl.moves.filter(m => !trips.some(t => t.t0 <= m.a && m.a <= t.t1));
}

export function countPlaces(tl, trips, home, places, radius = 35) {
  const hours = new Map(), regions = new Set(), countries = new Set();
  const note = c => { regions.add(c.cc + c.region); countries.add(c.cc); };
  for (const t of trips) for (const v of tl.visits) {
    if (v.a >= t.t1 || v.b <= t.t0 || km(home, v.p) <= radius * .7) continue;
    const c = places.near(v.p);
    if (!c) continue;
    hours.set(c, (hours.get(c) || 0) + (Math.min(v.b, t.t1) - Math.max(v.a, t.t0)) / HOUR);
    note(c);
  }
  const h = places.near(home);
  if (h) note(h);
  return { places: [...hours.values()].filter(v => v >= 1).length, regions: regions.size, countries: [...countries] };
}
