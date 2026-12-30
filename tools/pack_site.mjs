// Copies web/ to dist/ for hosting, with map tiles packed in groups of four.
// Fewer requests load faster and are less likely to trip a host's traffic limits.
// Pack layout: four little-endian uint32 sizes, then the four WebP files (0 = no tile).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), web = join(root, 'web'), dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
cpSync(web, dist, { recursive: true, filter: f => !/[\\/]tiles([\\/]|$)/.test(f.slice(web.length)) });
const index = JSON.parse(readFileSync(join(web, 'tiles/index.json'), 'utf8'));
let packs = 0;
for (const [z, list] of Object.entries(index)) {
  const groups = new Map();
  for (const k of list) {
    const [x, y] = k.split('/').map(Number), g = `${x >> 1}/${y >> 1}`;
    if (!groups.has(g)) groups.set(g, [null, null, null, null]);
    groups.get(g)[(x & 1) + 2 * (y & 1)] = readFileSync(join(web, `tiles/${z}/${k}.webp`));
  }
  for (const [g, four] of groups) {
    const head = Buffer.alloc(16), file = join(dist, `tiles/${z}/${g}.bin`);
    four.forEach((b, i) => head.writeUInt32LE(b?.length ?? 0, i * 4));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.concat([head, ...four.filter(Boolean)]));
    packs++;
  }
}
writeFileSync(join(dist, 'tiles/index.json'), JSON.stringify({ packed: 1, ...index }));
console.log(`dist/ ready: ${packs} map packs`);
