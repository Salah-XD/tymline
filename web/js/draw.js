// Draws one frame: map, routes, vehicle, labels, counter and cards.
import { ease, homography, project } from './scene.js';

const F = {
  small: '600 30px Inter', num: '700 118px "Inter Display"', unit: '700 54px "Inter Display"', tag: '700 32px Inter',
  title: '700 74px "Inter Display"', date: '500 36px Inter', pill: '600 28px Inter', hook: '700 70px "Inter Display"',
  stat: '700 64px "Inter Display"', tiny: '600 26px Inter', credit: '500 19px Inter', handle: '600 32px Inter',
};
export const FONT_LIST = [...new Set(Object.values(F))];
const WHITE = [255, 255, 255];
const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const CREDIT = 'Imagery © ESA WorldCover 2021, contains modified Copernicus Sentinel data · Terrain: Mapzen';
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

function rr(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function vehicle(g, mode, color) {
  const dark = '#121822', white = '#fff', tint = css(color);
  const box = (x0, y0, x1, y1, r, f) => { rr(g, x0, y0, x1 - x0, y1 - y0, r); g.fillStyle = f; g.fill(); };
  const poly = (...p) => { g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fillStyle = white; g.fill(); };
  const dot = (r, f) => { g.beginPath(); g.arc(60, 60, r, 0, 7); g.fillStyle = f; g.fill(); };
  if (mode === 'FLYING') {
    poly([60, 40], [106, 72], [106, 80], [60, 68], [14, 80], [14, 72]);
    poly([60, 86], [78, 100], [78, 106], [60, 101], [42, 106], [42, 100]);
    box(53, 10, 67, 106, 7, white); box(56, 20, 64, 26, 2, dark); box(57, 36, 63, 84, 2, tint);
  } else if (['IN_TRAIN', 'IN_SUBWAY', 'IN_TRAM'].includes(mode)) {
    for (const y of [8, 44, 80]) { box(46, y, 74, y + 32, y === 8 ? 7 : 4, white); box(51, y + 8, 69, y + 13, 2, dark); box(58, y + 18, 62, y + 28, 1, tint); }
  } else if (mode === 'IN_BUS') {
    box(43, 18, 77, 102, 8, white); box(47, 24, 73, 35, 3, dark); box(50, 44, 70, 56, 2, tint); box(50, 64, 70, 76, 2, tint); box(47, 93, 73, 97, 2, dark);
  } else if (['IN_FERRY', 'SAILING', 'KAYAKING'].includes(mode)) {
    poly([60, 10], [80, 42], [80, 104], [40, 104], [40, 42]); box(48, 50, 72, 90, 4, tint); box(48, 44, 72, 52, 3, dark);
  } else if (['MOTORCYCLING', 'CYCLING'].includes(mode)) {
    box(56, 20, 64, 46, 4, dark); box(56, 76, 64, 102, 4, dark); box(40, 42, 80, 47, 2, white); box(52, 40, 68, 86, 8, white);
    g.save(); g.translate(0, 3); dot(11, tint); g.restore(); box(54, 56, 66, 61, 2, dark);
  } else if (['WALKING', 'RUNNING', 'HIKING'].includes(mode)) { dot(22, white); dot(13, tint); }
  else { box(43, 28, 77, 94, 12, white); box(48, 44, 72, 56, 4, dark); box(49, 60, 71, 76, 3, tint); box(48, 80, 72, 87, 3, dark); }
}

export class Painter {
  constructor(map, scene, extras) {
    Object.assign(this, { map, scene, borders: extras.borders ?? [], photo: extras.photo });
    this.finalLabels = null;
  }

  // A canvas of any size; everything is laid out in 1080-wide units.
  frame(g, t) {
    const s = this.scene, { fmt, opt } = s, W = g.canvas.width, H = g.canvas.height;
    t = Math.min(t, s.duration - .001);
    const cam = s.camera(t), M = homography(cam, fmt, s.tilt), [cur, f] = s.state(t);
    const final = t >= s.end, out = 1 - ease((t - s.end) / .3);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.drawImage(this.map.draw(cam, s, W, H), 0, 0);
    g.setTransform(W / fmt.w, 0, 0, H / fmt.h, 0, 0);
    g.lineJoin = g.lineCap = 'round';
    g.textBaseline = 'alphabetic';
    if (opt.bordersOn) this.drawBorders(g, M);
    this.routes(g, M, cur, f, t, final);
    this.scrims(g, out);
    if (opt.labelsOn) this.labels(g, M, cur, f, t, final);
    if (cur >= 0 && !final && opt.vehicleOn) this.car(g, M, s.trips[cur], f, t);
    if (t < s.intro + .1) this.opening(g, t);
    if (opt.counterOn) this.counter(g, t, cur, f, out);
    if (opt.tripOn && cur >= 0 && out > 0) this.footer(g, t, cur, f, out);
    if (opt.handle) this.text(g, fmt.w / 2, final ? (!opt.cardOn ? fmt.h - 90 : fmt.top ? 50 : fmt.card + 448) : opt.tripOn ? 1626 + fmt.foot : fmt.h - 90, opt.handle, F.handle, WHITE, .8 * ease((t - s.intro + .3) / .4), 'center');
    if (final) {
      if (opt.cardOn) this.card(g, t);
      this.text(g, fmt.w / 2, fmt.credit, CREDIT, F.credit, WHITE, .5 * ease((t - s.end - .3) / .5), 'center');
    }
  }

  path(g, M, pts, n = pts.length, tail) {
    const far = -8000, clamp = v => Math.max(far, Math.min(9000, v));
    g.beginPath();
    let pen = false;
    for (let i = 0; i <= n; i++) {
      const p = i < n ? pts[i] : tail;
      if (!p) break;
      const [x, y, w] = project(M, p);
      if (w < 230) { pen = false; continue; }
      if (pen) g.lineTo(clamp(x), clamp(y)); else g.moveTo(clamp(x), clamp(y));
      pen = true;
    }
  }

  drawBorders(g, M) {
    g.strokeStyle = 'rgba(255,255,255,.16)';
    g.lineWidth = 2;
    for (const b of this.borders) { this.path(g, M, b); g.stroke(); }
  }

  routes(g, M, cur, f, t, final) {
    const s = this.scene, k = s.opt.lineWidth, glow = s.opt.glow;
    for (let j = 0; j <= cur; j++) {
      const trip = s.trips[j], age = t - trip.t0 - trip.dur, live = 1 - ease(age / (s.gap + .5));
      const rest = .45 + .4 * ease((t - s.end + .2) / .9), fade = rest + (1 - rest) * live;
      if (j === cur && f < 1) { const p = s.position(trip, f); this.path(g, M, trip.xy, p[2] + 1, p); }
      else this.path(g, M, trip.xy);
      g.globalCompositeOperation = 'lighter';
      const strokes = (list, a) => { if (a > .01) for (const [w, b] of list) { g.lineWidth = w * k; g.strokeStyle = css(trip.color, b * a * glow); g.stroke(); } };
      strokes([[64, .035], [46, .05], [32, .08], [20, .15], [13, .25]], live);
      strokes([[26, .06], [15, .13]], (1 - live) * fade);
      g.globalCompositeOperation = 'source-over';
      g.lineWidth = (5 + 3 * live) * k;
      g.strokeStyle = css(trip.color, fade);
      g.stroke();
      if (live > .01) { g.lineWidth = 3 * k; g.strokeStyle = css(trip.color.map(v => v * .35 + 166), live); g.stroke(); }
    }
  }

  // Darken behind text so that bright routes never hide it.
  scrims(g, out) {
    const { fmt, opt } = this.scene, w = fmt.w;
    const fill = (y0, y1, a) => {
      const q = g.createLinearGradient(0, y0, 0, y1);
      q.addColorStop(0, `rgba(3,7,14,${a})`);
      q.addColorStop(1, 'rgba(3,7,14,0)');
      g.fillStyle = q;
      g.fillRect(0, Math.min(y0, y1), w, Math.abs(y1 - y0));
    };
    if (opt.counterOn && out > 0) fill(0, 480 + fmt.top, .5 * out);
    if (opt.tripOn && out > 0) fill(fmt.h, 1300 + fmt.foot, .62 * out);
  }

  text(g, x, y, s, font, c, a, align = 'left') {
    if (a <= 0) return;
    g.font = font;
    g.textAlign = align;
    g.fillStyle = `rgba(0,0,0,${a * .55})`;
    g.fillText(s, x + 2, y + 3);
    g.fillStyle = css(c, a);
    g.fillText(s, x, y);
  }

  labelBox(side, x, y, w) {
    const [a, b] = { r: [x + 20, y - 23], l: [x - 20 - w, y - 23], d: [x - w / 2, y + 20], u: [x - w / 2, y - 66] }[side];
    return [a, b, a + w, b + 46];
  }

  place(g) {
    const s = this.scene, { fmt, opt } = s, M = homography(s.camera(s.duration), fmt, s.tilt), items = new Map();
    if (opt.homeOn && opt.homeName) items.set(opt.homeName, [s.home, WHITE]);
    for (const t of [...s.trips].sort((a, b) => b.km - a.km)) for (const p of t.stops) if (!items.has(p.name)) items.set(p.name, [p.q, t.color]);
    const at = [...items].map(([name, [q, c]]) => [name, q, c, project(M, q)]);
    const taken = at.map(v => [v[3][0] - 9, v[3][1] - 9, v[3][0] + 9, v[3][1] + 9]);
    g.font = F.pill;
    this.finalLabels = [];
    for (const [name, q, c, [x, y]] of at) {
      const w = g.measureText(name).width + 32;
      for (const side of 'rldu') {
        const b = this.labelBox(side, x, y, w);
        if (b[0] < 14 || b[2] > fmt.w - 14 || b[1] < 50 || b[3] > (opt.cardOn ? fmt.card - 14 : fmt.h - 60)) continue;
        if (taken.some(o => !(b[2] < o[0] - 4 || b[0] > o[2] + 4 || b[3] < o[1] - 4 || b[1] > o[3] + 4))) continue;
        taken.push(b);
        this.finalLabels.push([name, q, c, side]);
        break;
      }
    }
  }

  label(g, M, name, q, c, a, side) {
    const { fmt, opt } = this.scene, [x, y] = project(M, q);
    if (a <= 0) return;
    if (!side) {
      if (x < 0 || x > fmt.w || y < (opt.counterOn ? 405 + fmt.top : 40) || y > (opt.tripOn ? 1335 + fmt.foot : fmt.h - 60)) return;
      side = x > 700 ? 'l' : 'r';
      // Close neighbours take another side.
      g.font = F.pill;
      const w = g.measureText(name).width + 32, clear = s => { const b = this.labelBox(s, x, y, w); return !this.boxes.some(o => !(b[2] < o[0] || b[0] > o[2] || b[3] < o[1] || b[1] > o[3])); };
      side = [side, side === 'l' ? 'r' : 'l', 'u', 'd'].find(clear) ?? side;
      this.boxes.push(this.labelBox(side, x, y, w));
    }
    const disc = (r, f) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = f; g.fill(); };
    disc(13, css(c, .35 * a)); disc(8, css(c, a)); disc(5, css(WHITE, a));
    g.font = F.pill;
    const w = g.measureText(name).width + 32;
    let [bx, by] = this.labelBox(side, x, y, w);
    bx = Math.min(Math.max(bx, 14), fmt.w - 14 - w);
    rr(g, bx, by, w, 46, 12);
    g.fillStyle = `rgba(8,14,24,${.84 * a})`;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = css(c, .6 * a);
    g.stroke();
    g.fillStyle = css(WHITE, a);
    g.textAlign = 'left';
    g.fillText(name, bx + 16, by + 33);
  }

  labels(g, M, cur, f, t, final) {
    const s = this.scene, { opt } = s;
    if (final) {
      if (!this.finalLabels) this.place(g);
      for (const [name, q, c, side] of this.finalLabels) this.label(g, M, name, q, c, ease((t - s.end) / .5), side);
      return;
    }
    this.boxes = [];
    if (opt.homeOn && opt.homeName) this.label(g, M, opt.homeName, s.home, WHITE, ease((t - s.intro + .9) / .4));
    if (cur < 0) return;
    const trip = s.trips[cur], leave = 1 - ease((t - trip.t0 - trip.dur) / s.gap);
    for (const p of trip.stops) {
      if (t < p.t) continue;
      const u = (t - p.t) / .9;
      if (u < 1) { // a ring spreads out on arrival
        const [x, y] = project(M, p.q);
        g.beginPath(); g.arc(x, y, 12 + 62 * (1 - (1 - u) ** 3), 0, 7);
        g.lineWidth = 4 * (1 - u) + 1; g.strokeStyle = css(trip.color, .8 * (1 - u)); g.stroke();
      }
      this.label(g, M, p.name, p.q, trip.color, ease((t - p.t) / .45) * leave);
    }
  }

  car(g, M, trip, f, t) {
    const s = this.scene, shown = ease((t - trip.t0) / .3) * ease((trip.t0 + trip.dur + .1 - t) / .3);
    if (shown < .02) return;
    let mode = trip.modes[0]?.[1] ?? 'IN_PASSENGER_VEHICLE';
    for (const [at, m] of trip.modes) if (at <= f) mode = m;
    const p = s.position(trip, f), h = s.heading(trip, t), far = s.camera(t)[2] * .02, k = s.opt.vehicleSize * shown;
    const [x, y] = project(M, p), b = project(M, [p[0] + Math.cos(h) * far, p[1] + Math.sin(h) * far]);
    g.save();
    g.translate(x, y);
    g.scale(k, k);
    g.rotate(Math.atan2(b[0] - x, y - b[1]));
    g.translate(-60, -60);
    g.shadowColor = 'rgba(0,0,0,.6)';
    g.shadowBlur = 10;
    vehicle(g, mode, trip.color);
    g.restore();
  }

  opening(g, t) {
    const { intro, opt, fmt } = this.scene, gone = 1 - ease((t - intro + .4) / .4), cx = fmt.w / 2, mid = fmt.h * .49;
    if (this.photo) {
      const a = 1 - ease((t - intro + .9) / .6), p = this.photo;
      if (a > 0) {
        const k = Math.max(fmt.w / p.width, fmt.h / p.height) * (1 + .05 * t), w = p.width * k, h = p.height * k;
        g.globalAlpha = a;
        g.drawImage(p, (fmt.w - w) / 2, (fmt.h - h) / 2, w, h);
        g.fillStyle = 'rgba(3,7,14,.28)';
        g.fillRect(0, 0, fmt.w, fmt.h);
        g.globalAlpha = 1;
      }
    }
    if (!opt.hookOn) return;
    const fitText = (s, max) => { g.font = F.hook; const w = g.measureText(s).width; return w > max ? F.hook.replace('70px', `${70 * max / w}px`) : F.hook; };
    const lines = opt.hook.split('\n').map(s => s.trim()).filter(Boolean);
    lines.forEach((s, i) => this.text(g, cx, mid - 70 - 90 * (lines.length - 1 - i), s, fitText(s, 960), WHITE, ease((t - .1) / .35) * gone, 'center'));
    const punch = opt.punch.trim(), a = ease((t - 1.15) / .35) * gone;
    if (punch && a > 0) {
      const font = fitText(punch, 890);
      g.font = font;
      const w = g.measureText(punch).width + 68;
      rr(g, cx - w / 2, mid - 3, w, 102, 22);
      g.fillStyle = opt.accent;
      g.globalAlpha = a;
      g.fill();
      g.fillStyle = '#0c1018';
      g.textAlign = 'center';
      g.fillText(punch, cx, mid + 71);
      g.globalAlpha = 1;
    }
  }

  dist(km) { return this.scene.opt.unit === 'mi' ? km * .621371 : km; }

  number(g, y, km, c, a) {
    const n = nf.format(this.dist(km)), unit = ' ' + this.scene.opt.unit, cx = this.scene.fmt.w / 2;
    g.font = F.num;
    const w = g.measureText(n).width;
    g.font = F.unit;
    const x = cx - (w + g.measureText(unit).width) / 2;
    this.text(g, x, y, n, F.num, c, a);
    this.text(g, x + w, y, unit, F.unit, c, a * .9);
  }

  counter(g, t, cur, f, out) {
    const s = this.scene, { fmt, opt } = s, a = ease((t - s.intro + .3) / .4) * out;
    if (a <= 0) return;
    let km;
    if (cur < 0) km = ease((t - s.intro + .3) / .3) * s.trips[0].km0;
    else {
      const trip = s.trips[cur], next = s.trips[cur + 1];
      km = trip.km0 + f * trip.km;
      if (f >= 1 && next) km += ease((t - trip.t0 - trip.dur) / s.gap) * (next.km0 - trip.km1);
    }
    this.text(g, fmt.w / 2, 268 + fmt.top, opt.counterTitle, F.small, WHITE, a * .8, 'center');
    this.number(g, 384 + fmt.top, km, WHITE, a);
  }

  footer(g, t, cur, f, out) {
    const s = this.scene, trip = s.trips[cur], n = s.trips.length, y = this.scene.fmt.foot;
    const gone = cur + 1 < n ? 1 - ease((t - trip.t0 - trip.dur - s.gap * .45) / (s.gap * .5)) : 1;
    const u = ease((t - trip.t0) / .4), a = u * out * gone, dy = (1 - u) * 18 + y;
    this.text(g, 80, 1392 + dy, `TRIP ${cur + 1} OF ${n}`, F.tag, trip.color, a);
    g.font = F.title;
    const w = g.measureText(trip.name).width;
    this.text(g, 76, 1470 + dy, trip.name, w > 920 ? F.title.replace('74px', `${74 * 920 / w}px`) : F.title, WHITE, a);
    const parts = [s.opt.datesOn && trip.date, `${nf.format(this.dist(trip.km))} ${s.opt.unit}`].filter(Boolean);
    this.text(g, 80, 1524 + dy, parts.join('  ·  '), F.date, WHITE, a * .85);
    const gap = n <= 40 ? 8 : 2, bw = (920 - (n - 1) * gap) / n;
    for (let j = 0; j < n; j++) {
      const x = 80 + j * (bw + gap);
      rr(g, x, 1556 + y, bw, 8, 4); g.fillStyle = css(WHITE, .25 * out); g.fill();
      const p = j < cur ? 1 : j === cur ? f : 0;
      if (p * bw > 1) { rr(g, x, 1556 + y, bw * p, 8, 4); g.fillStyle = css(s.trips[j].color, out); g.fill(); }
    }
  }

  card(g, t) {
    const s = this.scene, { fmt, opt } = s, u = ease((t - s.end - .3) / .5), r = ease((t - s.end - .45) / 1.3);
    if (u <= 0) return;
    const y = fmt.card + (1 - u) * 120, accent = [1, 3, 5].map(i => parseInt(opt.accent.slice(i, i + 2), 16));
    rr(g, 60, y, 960, 400, 44);
    g.fillStyle = `rgba(8,14,24,${.9 * u})`; g.fill();
    g.lineWidth = 2; g.strokeStyle = css(WHITE, .16 * u); g.stroke();
    this.text(g, 540, y + 62, opt.cardTitle, F.small, WHITE, u * .75, 'center');
    this.number(g, y + 182, s.total * r, accent, u);
    g.fillStyle = css(WHITE, .16 * u);
    g.fillRect(110, y + 222, 860, 2);
    s.stats.forEach(([v, name], i) => {
      const x = [220, 540, 860][i];
      this.text(g, x, y + 308, String(Math.round(v * r)), F.stat, WHITE, u, 'center');
      this.text(g, x, y + 356, name, name.length < 10 ? F.small : F.tiny, WHITE, u * .75, 'center');
    });
  }
}
