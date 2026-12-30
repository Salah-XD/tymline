import { parse, years, pickYear, findHome, findTrips, fillGaps, localMoves, countPlaces, Places } from './data.js';
import { Scene, PALETTES, merc } from './scene.js';
import { Land, needsLand, keepOnLand } from './land.js';
import { TileMap, LOOKS } from './map.js';
import { Painter, FONT_LIST } from './draw.js';

const REPO = 'https://github.com/Salah-XD/tymline';
const $ = id => document.getElementById(id);
const VEHICLES = { auto: 'Auto', MOTORCYCLING: 'Motorbike', IN_PASSENGER_VEHICLE: 'Car', IN_BUS: 'Bus', IN_TRAIN: 'Train', FLYING: 'Plane', IN_FERRY: 'Boat', WALKING: 'Dot' };
const defaults = () => ({
  hookOn: true, hook: '', punch: 'So I mapped every KM', counterOn: true, counterTitle: '', tripOn: true, datesOn: true, labelsOn: true,
  homeOn: true, homeName: '', cardOn: true, cardTitle: '', unit: 'km', handle: '', palette: 'Neon', color: '#ffd21f', accent: '#ffd21f',
  look: 'Satellite', vehicleOn: true, bordersOn: true, lineWidth: 1, glow: 1, vehicleSize: 1, brightness: file?.sample ? 1.4 : 1, tilt: 33, zoom: 1, motion: 'Cinematic', format: '9:16', seconds: 30,
});
let file = null;  // { all, sample }
let opt = defaults(), photo = null, map, places, borderIndex = [], painter = null;
let set = null;   // { tl, home, centre, trips }
const borders = new Map(), view = $('view'), ctx = view.getContext('2d', { alpha: false });
const player = { t: 0, on: !matchMedia('(prefers-reduced-motion: reduce)').matches, last: 0, dirty: true, busy: false };

for (const a of document.querySelectorAll('[data-repo]')) { a.href = REPO; a.target = '_blank'; a.rel = 'noopener'; }
for (const k of Object.keys(LOOKS)) $('look').append(new Option(k));

let hush;
function say(text, bad = false) {
  $('msg').textContent = text;
  $('msg').classList.toggle('bad', bad);
  clearTimeout(hush);
  // On phones the message floats over the editor, so it must not stay.
  if (phone.matches && document.body.classList.contains('editing')) hush = setTimeout(() => { $('msg').textContent = ''; }, bad ? 12000 : 6000);
}

// ---------- layout ----------
const phone = matchMedia('(max-width: 820px)'), panels = [...document.querySelectorAll('.controls > details')], tabs = [...document.querySelectorAll('[data-tab]')];
function openTab(i) {
  tabs.forEach((b, k) => b.setAttribute('aria-pressed', k === i));
  panels.forEach((d, k) => { d.classList.toggle('active', k === i); if (phone.matches && k === i) d.open = true; });
}
tabs.forEach((b, i) => { b.onclick = () => { openTab(i); if (phone.matches) scrollTo({ top: 0 }); }; });
openTab(0);
function edit(refresh = true) {
  if (document.body.classList.contains('editing')) return;
  document.body.classList.add('editing');
  if (phone.matches) scrollTo({ top: 0 });
  if (refresh && set) rebuild(); // the first screen uses a lighter map
}
$('try').onclick = () => edit();

// Load a module again if the network drops it. A new address avoids a remembered failure.
async function load(path) {
  for (let i = 0; ; i++) {
    try { return await import(i ? `${path}?again=${Date.now()}` : path); } catch (e) {
      if (i === 3) throw e;
      await new Promise(r => setTimeout(r, 400 * 2 ** i));
    }
  }
}
let maker = null;
function getMaker() {
  maker ??= Promise.all([load('./export.js'), load('../vendor/mediabunny.min.mjs')]);
  maker.catch(() => { maker = null; });
  return maker;
}
let land = null;
async function getLand() {
  land ??= fetch('data/land.txt').then(r => { if (!r.ok) throw new Error(r.status); return r.text(); }).then(t => new Land(t));
  try { return await land; } catch { land = null; return null; }
}
function loading(text) { $('loading').hidden = !text; if (text) $('loadtext').textContent = text; }

// ---------- data ----------
function openTimeline(text, sample) {
  const all = parse(text), list = years(all);
  const plain = defaults().brightness;
  file = { all, sample };
  if (opt.brightness === plain) opt.brightness = defaults().brightness; // the made-up traveller's map is brighter
  if (!sample) edit(false);
  $('year').replaceChildren(...list.map(y => new Option(y)));
  $('samplenote').hidden = !sample;
  analyse(list[0]);
}

function analyse(year) {
  const radius = Math.min(500, Math.max(5, +$('radius').value || 35)), tl = pickYear(file.all, +year), home = findHome(tl);
  const trips = findTrips(tl, home, places, radius), town = places.near(home);
  // Only the town centre is used from here on, never the exact home.
  const centre = town?.p ?? home.map(v => Math.round(v * 10) / 10);
  fillGaps(trips, centre);
  const fixed = needsLand(trips) ? getLand().then(l => l && keepOnLand(trips, l)) : null;
  trips.forEach(t => { t.on = !t.ongoing; t.vehicle = 'auto'; t.color = null; });
  set = { fixed, tl, home, centre, trips, radius, year };
  const auto = { hook: `I thought I barely\ntravelled in ${year}…`, counterTitle: `TOTAL DISTANCE ${year}`, cardTitle: `TRAVELLED IN ${year}`, homeName: town?.name ?? '' };
  for (const [k, v] of Object.entries(auto)) if (!opt[k] || opt[k] === lastAuto[k]) opt[k] = v;
  lastAuto = auto;
  opt.seconds = Math.round(Math.min(80, Math.max(26, 12 + 4.5 * trips.filter(t => t.on).length)));
  syncControls();
  listTrips();
  player.t = 0;
  if (!trips.length) say(`No trips further than ${Math.max(60, radius)} km from home in ${year}. Try another year.`, true);
  return rebuild();
}
let lastAuto = {};

function listTrips() {
  const auto = PALETTES[opt.palette] ?? [opt.color];
  let shown = 0;
  $('trips').replaceChildren(...set.trips.map((t, i) => {
    const li = document.createElement('li'), color = t.color ?? auto[(t.on ? shown++ : i) % auto.length];
    li.classList.toggle('off', !t.on);
    const sw = Object.assign(document.createElement('label'), { className: 'switch' }), box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: t.on });
    sw.append(box, Object.assign(document.createElement('span'), { className: 'sr', textContent: `Show ${t.name}` }));
    const pick = Object.assign(document.createElement('input'), { type: 'color', value: color.toLowerCase() });
    pick.setAttribute('aria-label', `Colour of ${t.name}`);
    const name = Object.assign(document.createElement('input'), { type: 'text', value: t.name, maxLength: 60 });
    name.setAttribute('aria-label', 'Trip name');
    const ride = document.createElement('select');
    ride.setAttribute('aria-label', `Vehicle for ${t.name}`);
    for (const [v, label] of Object.entries(VEHICLES)) ride.append(new Option(label, v, false, v === t.vehicle));
    const meta = Object.assign(document.createElement('div'), { className: 'meta', textContent: `${t.date} · ${Math.round(t.km).toLocaleString('en-US')} km` });
    if (t.ongoing) meta.append(Object.assign(document.createElement('span'), { className: 'warn', textContent: ' · Off, because you may still be there' }));
    box.onchange = () => { t.on = box.checked; listTrips(); rebuild(); };
    pick.oninput = () => { t.color = pick.value; rebuildSoon(); };
    name.oninput = () => { t.name = name.value; if (t.stops.length === 1 && name.value.trim()) t.stops[0].name = name.value; rebuildSoon(); };
    ride.onchange = () => { t.vehicle = ride.value; rebuild(); };
    li.append(sw, pick, name, ride, meta);
    return li;
  }));
  $('tripcount').textContent = `${set.trips.filter(t => t.on).length} of ${set.trips.length} shown`;
}

// ---------- scene ----------
let turn = 0, timer;
function rebuildSoon() { clearTimeout(timer); timer = setTimeout(rebuild, 180); }

async function rebuild() {
  clearTimeout(timer);
  const mine = ++turn, trips = set.trips.filter(t => t.on);
  $('make').disabled = true;
  if (!trips.length) { loading(set.trips.length ? 'Turn on at least one trip' : 'No trips to show'); return; }
  if (!painter) loading('Loading the map');
  await set.fixed;
  if (mine !== turn) return;
  const c = countPlaces(set.tl, trips, set.home, places, set.radius);
  const region = c.countries.length > 1 ? [c.countries.length, 'COUNTRIES'] : [c.regions, c.countries[0] === 'IN' ? 'STATES & UTs' : 'REGIONS'];
  const stats = [[trips.length, trips.length > 1 ? 'TRIPS' : 'TRIP'], [c.places, 'PLACES'], region];
  // Trips that are switched off count nowhere, not even as local travel.
  const scene = new Scene(trips, set.centre, localMoves(set.tl, set.trips), stats, { ...opt, photo });
  const [failed] = await Promise.all([
    map.load(scene, p => { if (mine === turn && p < 1) loading(`Loading the map ${Math.round(p * 100)}%`); }, document.body.classList.contains('editing') ? 700 : 1500),
    ...c.countries.filter(k => borderIndex.includes(k) && !borders.has(k)).map(async k => {
      const lines = await fetch(`data/borders/${k}.json`).then(r => r.json()).catch(() => []);
      borders.set(k, lines.map(l => l.map(merc)));
    }),
  ]);
  if (mine !== turn) return;
  painter = new Painter(map, scene, { borders: c.countries.flatMap(k => borders.get(k) ?? []), photo });
  const h = Math.round(540 * scene.fmt.h / scene.fmt.w);
  if (view.height !== h) view.height = h;
  $('phone').classList.toggle('wide', opt.format !== '9:16');
  $('phone').style.setProperty('--ar', scene.fmt.w / scene.fmt.h);
  $('lenout').textContent = `${Math.round(scene.duration)} s`;
  showSize();
  loading(null);
  if (failed) say('Part of the map did not load. Check your connection, then change any setting to try again.', true);
  $('make').disabled = false;
  getMaker().catch(() => {});
  player.dirty = true;
}

// ---------- preview ----------
const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min((now - player.last) / 1000, .1);
  player.last = now;
  if (!painter || player.busy || (!player.on && !player.dirty)) return;
  const d = painter.scene.duration;
  if (player.on) player.t = (player.t + dt) % d;
  player.t = Math.min(player.t, d - .01);
  player.dirty = false;
  painter.frame(ctx, player.t);
  if (document.activeElement !== $('seek') || player.on) $('seek').value = 1000 * player.t / d;
  $('clock').textContent = clock(player.t);
}
function play(on) { player.on = on; $('toggle').classList.toggle('paused', !on); $('toggle').setAttribute('aria-label', on ? 'Pause' : 'Play'); }
$('toggle').onclick = () => play(!player.on);
view.onclick = () => play(!player.on);
$('seek').oninput = () => { play(false); if (painter) { player.t = $('seek').value / 1000 * painter.scene.duration; player.dirty = true; } };

// ---------- controls ----------
function syncControls() {
  for (const el of document.querySelectorAll('[data-opt]')) {
    const v = opt[el.dataset.opt];
    if (el.type === 'checkbox') el.checked = v; else if (el.value !== String(v)) el.value = v;
  }
  for (const el of document.querySelectorAll('[data-needs]')) el.hidden = !opt[el.dataset.needs];
  for (const el of document.querySelectorAll('[data-show]')) { const [k, v] = el.dataset.show.split('='); el.hidden = opt[k] !== v; }
  $('nophoto').hidden = !photo;
}
$('controls').addEventListener('input', e => {
  document.body.classList.add('editing');
  const k = e.target.dataset.opt;
  if (!k) return;
  opt[k] = e.target.type === 'checkbox' ? e.target.checked : ['range', 'number'].includes(e.target.type) ? +e.target.value : e.target.value;
  syncControls();
  if (['palette', 'color'].includes(k)) listTrips();
  // Show the part of the video that this setting changes.
  if (painter && !player.on) {
    if (['hook', 'punch', 'hookOn'].includes(k)) player.t = 2;
    if (['cardOn', 'cardTitle'].includes(k)) player.t = painter.scene.duration - 1;
  }
  rebuildSoon();
});
$('controls').onsubmit = e => e.preventDefault();
$('year').onchange = () => analyse($('year').value);
$('radius').onchange = () => analyse($('year').value);
$('photo').onchange = async () => {
  const f = $('photo').files[0];
  if (!f) return;
  try { photo = await createImageBitmap(f); player.t = 0; } catch { say('That photo could not be opened. Try a JPG or PNG.', true); }
  syncControls();
  rebuild();
};
$('nophoto').onclick = () => { photo = null; $('photo').value = ''; syncControls(); rebuild(); };
$('reset').onclick = () => { opt = defaults(); lastAuto = {}; photo = null; $('photo').value = ''; $('radius').value = 35; analyse($('year').value); };

async function take(f) {
  if (!f) return;
  say('Reading your timeline');
  try {
    const text = await f.text();
    openTimeline(text, false);
    if (set.trips.length) {
      const found = `Found ${set.trips.length} trips in ${set.year}.`;
      say(phone.matches ? '' : `${found} Rename them, switch them off or change anything below.`);
      $('samplenote').textContent = `${found} Change anything below.`;
      $('samplenote').hidden = !phone.matches;
    }
  } catch (e) { say(e.message, true); }
}
$('file').onchange = () => { take($('file').files[0]); $('file').value = ''; };
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); take(e.dataTransfer.files[0]); });

// ---------- export ----------
// About 7.5 Mbps for 1080p at 30 fps, 10.5 at 60. Apps compress uploads again, so more is wasted.
function bitrate() {
  const w = +$('quality').value, { fmt } = painter.scene;
  return Math.round(w * w * fmt.h / fmt.w * 3.6 * Math.sqrt($('fps').value / 30));
}
function showSize() { if (painter) $('size').textContent = `About ${Math.round(bitrate() * painter.scene.duration / 8e6)} MB.`; }
$('quality').onchange = $('fps').onchange = showSize;
let abort = null, url = null;
$('make').onclick = async () => {
  if (!document.body.classList.contains('editing')) { document.body.classList.add('editing'); await rebuild(); }
  const box = $('export');
  $('working').hidden = false;
  $('ready').hidden = true;
  $('xtitle').textContent = 'Making your video';
  $('bar').value = 0;
  $('eta').textContent = 'Keep this tab open.';
  box.showModal();
  abort = new AbortController();
  player.busy = true;
  const lock = await navigator.wakeLock?.request('screen').catch(() => null), t0 = performance.now();
  try {
    let parts;
    try { parts = await getMaker(); } catch { throw new Error('the video tool did not load. Check your connection, turn off any ad blocker for this page, and press Make my video again.'); }
    abort.signal.throwIfAborted();
    const [{ encode }, lib] = parts;
    const out = await encode(lib, painter, {
      height: +$('quality').value, fps: +$('fps').value, bitrate: bitrate(), signal: abort.signal,
      onprogress: p => {
        $('bar').value = p;
        const left = (performance.now() - t0) / 1000 * (1 - p) / p;
        if (p > .03) $('eta').textContent = left < 60 ? `About ${Math.ceil(left / 5) * 5} seconds left. Keep this tab open.` : `About ${Math.ceil(left / 60)} minutes left. Keep this tab open.`;
      },
    });
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(out.blob);
    const name = `my-${set.year}-travel-map.${out.ext}`, f = new File([out.blob], name, { type: out.blob.type });
    $('result').src = url;
    $('save').href = url;
    $('save').download = name;
    const can = navigator.canShare?.({ files: [f] });
    $('share').hidden = !can;
    $('save').classList.toggle('primary', !can);
    $('share').onclick = () => navigator.share({ files: [f] }).catch(() => {});
    const odd = out.ext !== 'mp4' || !/avc/.test(out.codec);
    $('codecnote').hidden = !odd;
    $('codecnote').textContent = 'This browser cannot make H.264 video, so Instagram may not accept the file. Chrome, Edge or Safari will work better.';
    $('xtitle').textContent = 'Your video is ready';
    $('working').hidden = true;
    $('ready').hidden = false;
    $('result').play().catch(() => {});
  } catch (e) {
    box.close();
    if (e.name !== 'AbortError') { console.error(e); say(`The video could not be made: ${e.message}${/did not load/.test(e.message) ? '' : ' Try 720p, or another browser.'}`, true); }
  } finally {
    lock?.release();
    player.busy = false;
    player.dirty = true;
  }
};
$('cancel').onclick = () => abort?.abort();
$('export').addEventListener('cancel', () => abort?.abort());
$('close').onclick = () => $('export').close();
$('export').addEventListener('close', () => $('result').pause());

// ---------- start ----------
play(player.on);
requestAnimationFrame(tick);
try {
  const get = (u, kind) => fetch(u).then(r => { if (!r.ok) throw new Error('A part of this page did not load. Reload to try again.'); return r[kind](); });
  const [index, cities, lines, sample] = await Promise.all([
    get('tiles/index.json', 'json'), get('data/cities.txt', 'text'), get('data/borders/index.json', 'json'), get('data/sample.json', 'text'),
    ...FONT_LIST.map(f => document.fonts.load(f)),
  ]);
  borderIndex = lines;
  places = new Places(cities);
  map = new TileMap(index);
  map.onrestore = () => { if (painter) rebuild(); };
  if (!file) openTimeline(sample, true);
} catch (e) { loading(null); say(e.message, true); }
