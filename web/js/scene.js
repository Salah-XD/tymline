// Timing, camera and label layout. Port of the Scene class in timeline_animator/render.py.
const R = 6378137;
export const WORLD = 2 * Math.PI * R;
export const merc = p => {
  const lat = Math.max(-85, Math.min(85, p[0])) * Math.PI / 180;
  return [p[1] * Math.PI / 180 * R, Math.log(Math.tan(Math.PI / 4 + lat / 2)) * R];
};
export const ease = x => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
export const GAP = .34;
const DIST = 2300;

export const FORMATS = {
  '9:16': { w: 1080, h: 1920, top: 0, foot: 0, card: 1180, credit: 1850, cy: 850 },
  '4:5': { w: 1080, h: 1350, top: -160, foot: -322, card: 880, credit: 1326, cy: 640 },
  '1:1': { w: 1080, h: 1080, top: -165, foot: -572, card: 634, credit: 1062, cy: 520 },
};

export const PALETTES = {
  Neon: ['#FF8A1F', '#19E3FF', '#FF3DA5', '#9BFF3C', '#FFD21F', '#2BFFB0', '#B58CFF', '#FF5C5C', '#4DA8FF', '#F4FF61', '#FF7AF0', '#3DFFE0', '#FFA766', '#7DFF8A', '#C77DFF', '#FF4D7E'],
  Sunset: ['#FFD166', '#FF9F45', '#FF6B4A', '#F9476B', '#D93B8C', '#FFB3A0'],
  Ocean: ['#5CE1E6', '#3AA8FF', '#7C9CFF', '#46F0C0', '#B8F2FF', '#2F7BFF'],
  Forest: ['#C6F24E', '#7ED957', '#36C98D', '#E8D36A', '#A3E4B0', '#F2A65A'],
};
export const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));

export function homography(cam, fmt, tilt) {
  const s = fmt.w / cam[2], ct = Math.cos(tilt), sn = Math.sin(tilt), cx = fmt.w / 2, cy = fmt.cy;
  // Rows map (x, y, 1) in Mercator metres to homogeneous screen pixels.
  const f = (a, b, c) => [a * s, -b * s, (-a * cam[0] + b * cam[1]) * s + c];
  return [f(DIST, -cx * sn, cx * DIST), f(0, DIST * ct - cy * sn, cy * DIST), f(0, -sn, DIST)];
}

export function project(H, p) {
  const w = H[2][0] * p[0] + H[2][1] * p[1] + H[2][2];
  return [(H[0][0] * p[0] + H[0][1] * p[1] + H[0][2]) / w, (H[1][0] * p[0] + H[1][1] * p[1] + H[1][2]) / w, w];
}

// Point on the ground under a screen pixel.
export function ground(cam, fmt, tilt, u, v) {
  const s = fmt.w / cam[2], y0 = v - fmt.cy;
  const y = y0 * DIST / (DIST * Math.cos(tilt) + y0 * Math.sin(tilt));
  const x = (u - fmt.w / 2) * (DIST - y * Math.sin(tilt)) / DIST;
  return [cam[0] + x / s, cam[1] - y / s];
}

function thin(xy, tol) {
  const out = [xy[0]];
  for (let i = 1; i < xy.length - 1; i++) {
    const q = out[out.length - 1];
    if (Math.hypot(xy[i][0] - q[0], xy[i][1] - q[1]) > tol) out.push(xy[i]);
  }
  out.push(xy[xy.length - 1]);
  return out;
}

export class Scene {
  // trips: only the ones to show. local: moves outside trips.
  constructor(trips, home, local, stats, opt) {
    Object.assign(this, { opt, stats, fmt: FORMATS[opt.format], tilt: opt.tilt * Math.PI / 180 });
    this.home = merc(home);
    this.intro = opt.hookOn || opt.photo ? 2.8 : 1.2;
    this.outro = opt.cardOn ? 5.2 : 3;
    const colors = opt.palette === 'One colour' ? [opt.color] : PALETTES[opt.palette];
    let done = 0, prev = -Infinity;
    this.trips = trips.map((t, i) => {
      const xy = thin(t.route.map(merc), 500), dist = [0];
      for (let k = 1; k < xy.length; k++) dist.push(dist[k - 1] + Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]));
      const len = dist[dist.length - 1] || 1;
      const start = done + local.reduce((s, m) => s + (m.a < t.t0 && m.a >= prev ? m.km : 0), 0);
      prev = t.t0;
      done = start + t.km;
      const stops = t.stops.map(s => {
        const q = merc(s.p), d = xy.map(p => Math.hypot(p[0] - q[0], p[1] - q[1])), near = Math.max(Math.min(...d) * 1.3, 9000);
        return { name: s.name, q, at: dist[d.findIndex(v => v <= near)] / len };
      });
      return { name: t.name, date: t.date, km: t.km, km0: start, km1: done, xy, dist, len, stops, color: rgb(t.color || colors[i % colors.length]),
        modes: t.vehicle && t.vehicle !== 'auto' ? [[0, t.vehicle]] : t.modes };
    });
    this.total = done + local.reduce((s, m) => s + (m.a >= prev ? m.km : 0), 0);
    const longest = Math.max(...this.trips.map(t => t.len));
    const raw = this.trips.map(t => 1.05 + .85 * Math.sqrt(t.len / longest));
    const room = opt.seconds - this.intro - this.outro - GAP * raw.length;
    const scale = Math.max(.3, room / raw.reduce((a, b) => a + b, 0));
    let now = this.intro;
    this.trips.forEach((t, i) => { t.t0 = now; t.dur = raw[i] * scale; now += t.dur + GAP; });
    this.end = now;
    this.duration = now + this.outro;
    this.cameras();
  }

  fit(points, safe, min) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const cam = [(x0 + x1) / 2, (y0 + y1) / 2, Math.max(x1 - x0, y1 - y0, min)];
    for (let n = 0; n < 60; n++) {
      const H = homography(cam, this.fmt, this.tilt);
      let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
      for (const p of points) { const [u, v] = project(H, p); a0 = Math.min(a0, u); a1 = Math.max(a1, u); b0 = Math.min(b0, v); b1 = Math.max(b1, v); }
      const px = cam[2] / this.fmt.w;
      cam[0] += (a0 + a1 - safe[0] - safe[2]) / 2 * px * .8;
      cam[1] -= (b0 + b1 - safe[1] - safe[3]) / 2 * px * .8;
      const k = Math.max((a1 - a0) / (safe[2] - safe[0]), (b1 - b0) / (safe[3] - safe[1]));
      cam[2] = Math.max(cam[2] * (1 + (k - 1) * .5), min);
    }
    return cam;
  }

  cameras() {
    const { fmt, opt } = this, min = 230e3 / opt.zoom;
    const top = opt.counterOn ? 460 + fmt.top : 150;
    const foot = opt.tripOn ? 1300 + fmt.foot : fmt.h - 150;
    const last = opt.cardOn ? fmt.card - 70 : fmt.h - 160;
    this.final = this.fit(this.trips.flatMap(t => t.xy), [150, Math.max(90, 330 + fmt.top * 1.4), 930, last], min);
    for (const t of this.trips) t.cam = this.fit(t.xy, [130, top, 950, foot], min);
    const open = [this.final[0], this.final[1], this.final[2] * 1.12];
    const STEP = 1 / 30, n = Math.ceil(this.duration / STEP) + 1, raw = [];
    for (let i = 0; i < n; i++) {
      const t = i * STEP;
      let [cur, f] = this.state(t), c;
      if (t > this.end - .2) c = this.final;
      else if (t < this.intro * .45) c = open;
      else {
        if (cur < 0 || (f >= 1 && cur + 1 < this.trips.length)) { cur++; f = 0; }
        const trip = this.trips[cur], p = this.position(trip, f);
        c = [trip.cam[0] * .85 + p[0] * .15, trip.cam[1] * .85 + p[1] * .15, trip.cam[2] * .97];
      }
      raw.push([c[0], c[1], Math.log(c[2])]);
    }
    // Gaussian smoothing makes every move glide.
    const S = 11, K = [];
    for (let k = -40; k <= 40; k++) K.push(Math.exp(-k * k / (2 * S * S)));
    const sum = K.reduce((a, b) => a + b);
    this.cams = raw.map((_, i) => {
      const o = [0, 0, 0];
      for (let k = -40; k <= 40; k++) { const c = raw[Math.max(0, Math.min(n - 1, i + k))]; for (let d = 0; d < 3; d++) o[d] += c[d] * K[k + 40] / sum; }
      return o;
    });
  }

  camera(t) {
    const x = Math.min(Math.max(t, 0) * 30, this.cams.length - 1), i = Math.min(Math.floor(x), this.cams.length - 2), f = x - i;
    const [a, b] = [this.cams[i], this.cams[i + 1]], m = d => a[d] + (b[d] - a[d]) * f;
    return [m(0), m(1), Math.exp(m(2))];
  }

  position(trip, f) {
    const d = f * trip.len, { dist, xy } = trip;
    let lo = 0, hi = dist.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (dist[m] <= d) lo = m; else hi = m; }
    const u = dist[hi] > dist[lo] ? (d - dist[lo]) / (dist[hi] - dist[lo]) : 0;
    return [xy[lo][0] + (xy[hi][0] - xy[lo][0]) * u, xy[lo][1] + (xy[hi][1] - xy[lo][1]) * u, lo];
  }

  state(t) {
    for (let i = 0; i < this.trips.length; i++) {
      const trip = this.trips[i];
      if (t < trip.t0) return [i - 1, 1];
      if (t <= trip.t0 + trip.dur) { const u = (t - trip.t0) / trip.dur; return [i, .55 * u + .45 * ease(u)]; }
    }
    return [this.trips.length - 1, 1];
  }
}
