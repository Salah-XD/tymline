// Timing, camera and label layout. Port of the Scene class in timeline_animator/render.py.
const R = 6378137;
export const WORLD = 2 * Math.PI * R;
export const merc = p => {
  const lat = Math.max(-85, Math.min(85, p[0])) * Math.PI / 180;
  return [p[1] * Math.PI / 180 * R, Math.log(Math.tan(Math.PI / 4 + lat / 2)) * R];
};
export const ease = x => { x = Math.min(Math.max(x, 0), 1); return x * x * (3 - 2 * x); };
const DIST = 2300;
const FPS = 30;

// How much the camera takes part. follow: share of its aim given to the vehicle. push: zoom while
// it moves. yaw: sway in degrees. breath: extra pull-back between trips.
export const MOTIONS = {
  Cinematic: { follow: .5, push: .74, yaw: 6, breath: .2 },
  Gentle: { follow: .25, push: .88, yaw: 2.5, breath: .08 },
  Still: { follow: 0, push: .97, yaw: 0, breath: 0 },
};
const mix = (a, b, f) => a + (b - a) * f;

// Gaussian blur of a list along time or distance; the ends are held.
function smooth(list, sigma) {
  const r = Math.ceil(sigma * 3), K = [], n = list.length;
  for (let k = -r; k <= r; k++) K.push(Math.exp(-k * k / (2 * sigma * sigma)));
  const sum = K.reduce((a, b) => a + b);
  return list.map((_, i) => {
    let o = 0;
    for (let k = -r; k <= r; k++) o += list[Math.max(0, Math.min(n - 1, i + k))] * K[k + r];
    return o / sum;
  });
}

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

// cam: [x, y, width, yaw, tilt]; the last two are optional.
export function homography(cam, fmt, tilt) {
  tilt = cam[4] ?? tilt;
  const cy1 = Math.cos(cam[3] ?? 0), sy1 = Math.sin(cam[3] ?? 0);
  const s = fmt.w / cam[2], ct = Math.cos(tilt), sn = Math.sin(tilt), cx = fmt.w / 2, cy = fmt.cy;
  // Rows map (x, y, 1) in Mercator metres to homogeneous screen pixels.
  const f = (a, b, c) => { const A = s * (a * cy1 + b * sy1), B = s * (a * sy1 - b * cy1); return [A, B, c - A * cam[0] - B * cam[1]]; };
  return [f(DIST, -cx * sn, cx * DIST), f(0, DIST * ct - cy * sn, cy * DIST), f(0, -sn, DIST)];
}

export function project(H, p) {
  const w = H[2][0] * p[0] + H[2][1] * p[1] + H[2][2];
  return [(H[0][0] * p[0] + H[0][1] * p[1] + H[0][2]) / w, (H[1][0] * p[0] + H[1][1] * p[1] + H[1][2]) / w, w];
}

// Point on the ground under a screen pixel.
export function ground(cam, fmt, tilt, u, v) {
  tilt = cam[4] ?? tilt;
  const s = fmt.w / cam[2], y0 = v - fmt.cy;
  const y = y0 * DIST / (DIST * Math.cos(tilt) + y0 * Math.sin(tilt));
  const x = (u - fmt.w / 2) * (DIST - y * Math.sin(tilt)) / DIST;
  const c = Math.cos(cam[3] ?? 0), n = Math.sin(cam[3] ?? 0);
  return [cam[0] + (x * c + y * n) / s, cam[1] + (x * n - y * c) / s];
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

// Even steps along the route with corners rounded, so nothing on it moves in jerks.
function round(xy) {
  const dist = [0];
  for (let k = 1; k < xy.length; k++) dist.push(dist[k - 1] + Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]));
  const len = dist[dist.length - 1], n = Math.round(Math.max(60, Math.min(900, len / 1200))), even = [];
  if (!len) return xy;
  for (let i = 0, k = 1; i <= n; i++) {
    const d = i / n * len;
    while (k < xy.length - 1 && dist[k] < d) k++;
    const u = (d - dist[k - 1]) / (dist[k] - dist[k - 1] || 1);
    even.push([mix(xy[k - 1][0], xy[k][0], u), mix(xy[k - 1][1], xy[k][1], u)]);
  }
  const s = n * .0045, x = smooth(even.map(p => p[0]), s), y = smooth(even.map(p => p[1]), s);
  return even.map((p, i) => (i && i < n ? [x[i], y[i]] : p));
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
      const xy = round(thin(t.route.map(merc), 500)), dist = [0];
      for (let k = 1; k < xy.length; k++) dist.push(dist[k - 1] + Math.hypot(xy[k][0] - xy[k - 1][0], xy[k][1] - xy[k - 1][1]));
      const len = dist[dist.length - 1] || 1;
      const start = done + local.reduce((s, m) => s + (m.a < t.t0 && m.a >= prev ? m.km : 0), 0);
      prev = t.t0;
      done = start + t.km;
      const stops = t.stops.map(s => {
        const q = merc(s.p), d = xy.map(p => Math.hypot(p[0] - q[0], p[1] - q[1])), least = Math.min(...d), near = Math.max(least * 1.3, 9000);
        return { name: s.name, q, at: dist[d.findIndex(v => v <= near)] / len, rest: dist[d.indexOf(least)] / len };
      });
      return { name: t.name, date: t.date, km: t.km, km0: start, km1: done, xy, dist, len, stops, color: rgb(t.color || colors[i % colors.length]),
        modes: t.vehicle && t.vehicle !== 'auto' ? [[0, t.vehicle]] : t.modes };
    });
    this.total = done + local.reduce((s, m) => s + (m.a >= prev ? m.km : 0), 0);
    const longest = Math.max(...this.trips.map(t => t.len));
    const raw = this.trips.map(t => 1.15 + .85 * Math.sqrt(t.len / longest)), free = opt.seconds - this.intro - this.outro;
    this.gap = Math.max(.25, Math.min(.8, .24 * free / raw.length));
    const room = free - this.gap * raw.length;
    const scale = Math.max(.3, room / raw.reduce((a, b) => a + b, 0));
    let now = this.intro;
    this.trips.forEach((t, i) => { t.t0 = now; t.dur = raw[i] * scale; now += t.dur + this.gap; this.pace(t); });
    this.end = now;
    this.duration = now + this.outro;
    this.cameras();
  }

  // Speed along one trip: pull away, brake into each stop, rest, and head home a little quicker.
  pace(trip) {
    const N = 400, rests = trip.stops.map(s => s.rest).filter(r => r > .03 && r < .97), last = Math.max(0, ...rests), time = [0];
    const speed = d => Math.max(.25, Math.min(1, ...[0, ...rests, 1].map(a => Math.sqrt(Math.abs(d - a) / .1)))) * (last && d > last ? 1.15 : 1);
    for (let i = 1; i <= N; i++) time.push(time[i - 1] + 1 / speed((i - .5) / N));
    for (const r of rests) { const i = Math.round(r * N), wait = .1 * N; for (let k = i; k <= N; k++) time[k] += wait; }
    const all = time[N], n = Math.max(8, Math.round(trip.dur * 60)), f = [];
    for (let i = 0, k = 1; i <= n; i++) {
      const at = i / n * all;
      while (k < N && time[k] < at) k++;
      f.push((k - 1 + (at - time[k - 1]) / (time[k] - time[k - 1])) / N);
    }
    const s = smooth(f, n * .03);
    trip.f = s.map(v => (v - s[0]) / (s[n] - s[0]));
    for (const p of trip.stops) p.t = trip.t0 + Math.max(0, trip.f.findIndex(v => v >= p.at - .001)) / n * trip.dur;
    // Heading of the vehicle, turning over time rather than flipping.
    const xs = trip.xy.map(p => p[0]), ys = trip.xy.map(p => p[1]);
    const reach = .012 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / trip.len, turn = [];
    for (const v of trip.f) {
      const a = this.position(trip, Math.max(0, v - reach)), b = this.position(trip, Math.min(1, v + reach)), was = turn[turn.length - 1];
      let h = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (was !== undefined) {
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < reach * trip.len * .5) h = was;
        h = was + Math.atan2(Math.sin(h - was), Math.cos(h - was));
      }
      turn.push(h);
    }
    trip.heading = smooth(turn, 17);
  }

  heading(trip, t) {
    const x = Math.max(0, Math.min(1, (t - trip.t0) / trip.dur)) * (trip.heading.length - 1), i = Math.min(Math.floor(x), trip.heading.length - 2);
    return mix(trip.heading[i], trip.heading[i + 1], x - i);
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
    const how = MOTIONS[opt.motion] ?? MOTIONS.Cinematic, yaw = how.yaw * Math.PI / 180, n = Math.ceil(this.duration * FPS) + 1;
    const wide = Math.min(this.final[2] * (how.follow ? 1.75 : 1.12), Math.max(this.final[2], WORLD * .8)), raw = [];
    for (let i = 0; i < n; i++) {
      const t = i / FPS;
      let c;
      if (t > this.end - .15) {
        // The closing view keeps drifting out, just enough not to look frozen.
        c = [this.final[0], this.final[1], this.final[2] * (how.follow ? mix(.965, 1, (t - this.end) / this.outro) : 1), 0];
      } else if (t < this.intro * .7) {
        c = [this.final[0], this.final[1], wide * (this.final[2] * 1.08 / wide) ** ease(t / this.intro), -yaw * .8];
      } else {
        let k = this.trips.findIndex(v => t < v.t0 + v.dur + this.gap / 2);
        if (k < 0) k = this.trips.length - 1;
        const trip = this.trips[k], u = Math.max(0, Math.min(1, (t - trip.t0) / trip.dur)), p = this.position(trip, this.along(trip, t));
        const on = ease(u / .22) * ease((1 - u) / .22), follow = how.follow * on, mid = trip.t0 - this.gap / 2;
        const apart = k ? Math.exp(-(((t - mid) / .55) ** 2)) : 0;
        c = [mix(trip.cam[0], p[0], follow), mix(trip.cam[1], p[1], follow),
          Math.max(min * .9, trip.cam[2] * mix(.97, how.push, on)) * (1 + how.breath * apart), yaw * (2 * u - 1) * (k % 2 ? -1 : 1)];
      }
      // Start looking straight down, then lean into the tilted view.
      raw.push([c[0], c[1], Math.log(c[2]), c[3], how.follow ? this.tilt * mix(.25, 1, ease((t - .3) / this.intro)) : this.tilt]);
    }
    const glide = () => {
      const tracks = [0, 1, 2, 3, 4].map(d => smooth(raw.map(r => r[d]), how.follow ? 17 : 12));
      this.cams = raw.map((_, i) => tracks.map(v => v[i]));
    };
    glide();
    // Wherever the vehicle, or a stop it has just reached, would leave the frame, aim nearer to it and glide again.
    const box = [130, top - 60, 950, foot + 20];
    for (let pass = 0; pass < 6; pass++) {
      let off = 0;
      for (let i = 0; i < n; i++) {
        const t = i / FPS, [k, f] = this.state(t);
        if (k < 0 || t > this.end - .3) continue;
        const trip = this.trips[k], cam = this.camera(t), H = homography(cam, fmt, this.tilt);
        const outside = p => {
          const [x, y] = project(H, p), u = Math.max(box[0], Math.min(box[2], x)), v = Math.max(box[1], Math.min(box[3], y));
          return x === u && y === v ? null : [x, y, u, v];
        };
        const car = outside(this.position(trip, f));
        if (car) {
          const a = ground(cam, fmt, this.tilt, car[0], car[1]), b = ground(cam, fmt, this.tilt, car[2], car[3]);
          raw[i][0] += (a[0] - b[0]) * 1.3; raw[i][1] += (a[1] - b[1]) * 1.3;
          off++;
        }
        // Make room for the stop by pulling back, so the two never tug at the camera.
        for (const p of trip.stops) {
          const o = t > p.t && t < p.t + 1.4 && outside(p.q);
          if (o) { raw[i][2] += Math.min(.12, Math.hypot(o[0] - o[2], o[1] - o[3]) / 700); off++; }
        }
      }
      if (!off) break;
      glide();
    }
  }

  camera(t) {
    const x = Math.min(Math.max(t, 0) * FPS, this.cams.length - 1), i = Math.min(Math.floor(x), this.cams.length - 2), f = x - i;
    const [a, b] = [this.cams[i], this.cams[i + 1]], m = d => mix(a[d], b[d], f);
    return [m(0), m(1), Math.exp(m(2)), m(3), m(4)];
  }

  // Share of the trip's route covered at time t.
  along(trip, t) {
    const x = Math.max(0, Math.min(1, (t - trip.t0) / trip.dur)) * (trip.f.length - 1), i = Math.min(Math.floor(x), trip.f.length - 2);
    return mix(trip.f[i], trip.f[i + 1], x - i);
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
      if (t <= trip.t0 + trip.dur) return [i, this.along(trip, t)];
    }
    return [this.trips.length - 1, 1];
  }
}
