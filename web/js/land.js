// Keeps drawn road trips on land where GPS dropped out near a coast.
import { km } from './data.js';

const STEP = .05, TOP = 80, ROWS = 2800, COLS = 7200;

export class Land {
  constructor(text) {
    // Per row, the columns where sea and land swap; an odd count of swaps to the left means land.
    this.rows = text.split('\n').map(line => {
      let at = 0;
      return line ? Uint16Array.from(line.split(' '), n => (at += +n)) : new Uint16Array();
    });
  }

  at(row, col) {
    const cuts = this.rows[row];
    if (!cuts) return false;
    col = (col + COLS) % COLS;
    let lo = 0, hi = cuts.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cuts[m] <= col) lo = m + 1; else hi = m; }
    return lo % 2 === 1;
  }

  cell(p) { return [Math.floor((TOP - p[0]) / STEP), Math.floor((p[1] + 180) / STEP)]; }

  // Kilometres of a straight line that lie over the sea.
  seaKm(a, b) {
    const d = km(a, b), n = Math.max(2, Math.ceil(d / 2));
    let wet = 0;
    for (let i = 0; i <= n; i++) if (!this.at(...this.cell([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]))) wet++;
    return wet / (n + 1) * d;
  }

  // Points between a and b that go round the sea, or [] when there is no sensible way.
  route(a, b, known) {
    const [r0, c0] = this.cell(a), [r1, c1] = this.cell(b), pad = 24 + Math.round(.6 * Math.max(Math.abs(r1 - r0), Math.abs(c1 - c0)));
    const top = Math.max(0, Math.min(r0, r1) - pad), left = Math.min(c0, c1) - pad;
    const h = Math.min(ROWS, Math.max(r0, r1) + pad) - top, w = Math.abs(c1 - c0) + 2 * pad + 1;
    if (w * h > 1e6 || Math.min(r0, r1) < 0 || Math.max(r0, r1) >= ROWS) return [];
    const dry = new Uint8Array(w * h), price = new Float32Array(w * h);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) dry[r * w + c] = this.at(top + r, left + c);
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      let sea = 0;
      for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) if (r + y >= 0 && r + y < h && c + x >= 0 && c + x < w && !dry[(r + y) * w + c + x]) sea++;
      // Stay a little inland; cross water only where it is narrow, such as at a bridge.
      price[r * w + c] = dry[r * w + c] ? 1 + sea / 12 : 12;
    }
    for (const p of known) {
      const [r, c] = this.cell(p), y = r - top, x = c - left;
      if (y >= 0 && y < h && x >= 0 && x < w && dry[y * w + x]) price[y * w + x] = .6;
    }
    const start = (r0 - top) * w + c0 - left, goal = (r1 - top) * w + c1 - left, squash = Math.cos((a[0] + b[0]) / 2 * Math.PI / 180);
    const cost = new Float32Array(w * h).fill(Infinity), back = new Int32Array(w * h).fill(-1), buckets = [[start]];
    cost[start] = 0;
    // Costs are small and bounded, so buckets do the work of a heap.
    search: for (let k = 0; k < buckets.length; k++) {
      for (const i of buckets[k] ?? []) {
        if (Math.floor(cost[i] * 4) !== k) continue;
        if (i === goal) break search;
        const r = Math.floor(i / w), c = i % w;
        for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
          if ((!x && !y) || r + y < 0 || r + y >= h || c + x < 0 || c + x >= w) continue;
          const j = i + y * w + x, d = cost[i] + Math.hypot(y, x * squash) * (price[i] + price[j]) / 2;
          if (d < cost[j]) { cost[j] = d; back[j] = i; (buckets[Math.floor(d * 4)] ??= []).push(j); }
        }
      }
    }
    if (back[goal] < 0) return [];
    let path = [];
    for (let i = goal; i >= 0; i = back[i]) path.push([TOP - (top + Math.floor(i / w) + .5) * STEP, (left + i % w + .5) * STEP - 180]);
    path = [a, ...path.reverse().slice(1, -1), b];
    // Round off the grid steps.
    for (let n = 0; n < 6; n++) path = path.map((p, i) => (i && i < path.length - 1 ? [0, 1].map(d => (path[i - 1][d] + 2 * p[d] + path[i + 1][d]) / 4) : p));
    let len = 0, wet = 0;
    for (let i = 1; i < path.length; i++) { len += km(path[i - 1], path[i]); wet += this.seaKm(path[i - 1], path[i]); }
    // Much longer than the line, or still wet: it was probably a ferry.
    return len > 2.6 * km(a, b) || wet > .5 * this.seaKm(a, b) ? [] : path.slice(1, -1);
  }
}

const BY_WATER = ['FLYING', 'IN_FERRY', 'SAILING', 'KAYAKING', 'BOATING'];
const long = (t, gap) => !t.modes.some(m => BY_WATER.includes(m[1])) && t.route.some((p, i) => i && km(t.route[i - 1], p) > gap);

export const needsLand = (trips, gap = 12) => trips.some(t => long(t, gap));

export function keepOnLand(trips, land, gap = 12) {
  const known = trips.flatMap(t => t.points.map(q => q.p));
  for (const t of trips) {
    if (!long(t, gap)) continue;
    const out = [t.route[0]];
    for (let i = 1; i < t.route.length; i++) {
      const a = t.route[i - 1], b = t.route[i];
      if (km(a, b) > gap && land.seaKm(a, b) > 6) out.push(...land.route(a, b, known));
      out.push(b);
    }
    t.route = out;
  }
}
