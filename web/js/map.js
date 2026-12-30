// WebGL satellite map: draws our own static tiles through the tilted camera.
import { WORLD, homography, ground } from './scene.js';

const VS = `attribute vec2 a; uniform vec3 c[4]; varying vec2 uv;
void main(){ uv=a; vec3 p=mix(mix(c[0],c[1],a.x),mix(c[2],c[3],a.x),a.y); gl_Position=vec4(p.x,p.y,0.,p.z); }`;
const FS = `precision mediump float; uniform sampler2D t; uniform vec2 size; uniform float bright, look, shadeOn, topPx, footPx; uniform vec3 tint; varying vec2 uv;
void main(){
  vec3 k=texture2D(t,uv).rgb; float g=dot(k,vec3(.3,.5,.2));
  if(look>.5) k=mix(vec3(.012,.018,.03),tint,pow(g*1.25,1.15));
  float x=gl_FragCoord.x/size.x*2.-1., y=(1.-gl_FragCoord.y/size.y);
  float s=(1.-.82*pow(clamp(1.-y/topPx,0.,1.),1.1))*(1.-.8*clamp((y-footPx)/.17,0.,1.))*(1.-.22*x*x);
  gl_FragColor=vec4(k*bright*mix(1.,s,shadeOn),1.);
}`;
export const LOOKS = {
  Satellite: null, 'Midnight blue': [.36, .55, .95], Mono: [.86, .88, .9], Sepia: [.95, .74, .5], Emerald: [.35, .85, .62],
};
const SEA = [.018, .05, .095];

export class TileMap {
  constructor({ packed, ...index }, base = 'tiles/') {
    this.packed = packed; // the hosted site groups tiles in fours, see tools/pack_site.mjs
    this.packs = new Map();
    this.base = base;
    this.have = new Set();
    this.maxZ = 0;
    this.budget = matchMedia('(pointer: coarse)').matches ? 100 : 170; // phones have less graphics memory
    for (const [z, list] of Object.entries(index)) {
      this.maxZ = Math.max(this.maxZ, +z);
      for (const k of list) this.have.add(z + '/' + k);
    }
    this.canvas = document.createElement('canvas');
    this.textures = new Map();
    this.canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); this.gl = null; });
    this.canvas.addEventListener('webglcontextrestored', () => { this.setup(); this.textures.clear(); this.onrestore?.(); });
    this.setup();
  }

  setup() {
    const gl = this.canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: true, alpha: false });
    if (!gl) throw new Error('This browser cannot draw the map (WebGL is off). Try the latest Chrome, Edge or Safari.');
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(prog, s);
    }
    gl.linkProgram(prog);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.bindAttribLocation(prog, 0, 'a');
    const a = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    this.u = Object.fromEntries(['c', 'size', 'bright', 'look', 'shadeOn', 'topPx', 'footPx', 'tint'].map(n => [n, gl.getUniformLocation(prog, n)]));
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.sea = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sea);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([...SEA.map(v => Math.round(v * 255)), 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    this.gl = gl;
  }

  // Tiles to draw for a camera, coarse first so finer ones cover them.
  visible(cam, fmt, tilt, sharp = 700) {
    const c = [[0, 0], [fmt.w, 0], [0, fmt.h], [fmt.w, fmt.h]].map(([u, v]) => ground(cam, fmt, tilt, u, v));
    const x0 = Math.min(...c.map(p => p[0])), x1 = Math.max(...c.map(p => p[0]));
    const y0 = Math.min(...c.map(p => p[1])), y1 = Math.max(...c.map(p => p[1]));
    const s = fmt.w / cam[2], out = [], W = homography(cam, fmt, tilt)[2], clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const visit = (z, x, y, turn) => {
      const key = `${z}/${x}/${y}`;
      if (!this.have.has(key)) return;
      const size = WORLD / 2 ** z, w = x * size - WORLD / 2 + turn * WORLD, n = WORLD / 2 - y * size;
      if (w > x1 || w + size < x0 || n < y0 || n - size > y1) return;
      out.push([z, x, y, key, turn]);
      // Distance shrinks tiles towards the horizon.
      let near = Infinity;
      for (const X of [clamp(w, x0, x1), clamp(w + size, x0, x1)]) for (const Y of [clamp(n, y0, y1), clamp(n - size, y0, y1)]) near = Math.min(near, W[0] * X + W[1] * Y + W[2]);
      if (z < this.maxZ && size * s * 2300 / Math.max(near, 800) > sharp) {
        for (let i = 0; i < 4; i++) visit(z + 1, 2 * x + (i & 1), 2 * y + (i >> 1), turn);
      }
    };
    // The world repeats sideways, so wide views have no edge.
    for (const turn of [-1, 0, 1]) for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) visit(2, x, y, turn);
    return out.sort((a, b) => a[0] - b[0]);
  }

  // `sharp`: largest tile size on screen, in video pixels. Bigger is blurrier and lighter.
  async load(scene, onprogress, sharp = 700) {
    const need = sharp => {
      const keys = new Set();
      for (let t = 0; t <= scene.duration; t += .1) for (const v of this.visible(scene.camera(t), scene.fmt, scene.tilt, sharp)) keys.add(v[3]);
      return keys;
    };
    let keys;
    for (this.sharp = sharp; ; this.sharp *= 1.3) { keys = need(this.sharp); if (keys.size <= this.budget || this.sharp > 4000) break; }
    for (const [k, tex] of this.textures) if (!keys.has(k)) { this.gl?.deleteTexture(tex); this.textures.delete(k); }
    const todo = [...keys].filter(k => !this.textures.has(k)).sort((a, b) => a[0] - b[0]);
    let done = 0, failed = 0;
    const worker = async () => {
      for (let k; (k = todo.shift());) {
        const ok = await this.fetchTile(k);
        if (!ok) failed++;
        onprogress?.(++done / (done + todo.length));
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    this.packs.clear();
    return failed;
  }

  // Address of one tile's image, from its own file or cut out of a pack.
  async source(key) {
    if (!this.packed) return this.base + key + '.webp';
    const [z, x, y] = key.split('/').map(Number), name = `${z}/${x >> 1}/${y >> 1}.bin`;
    if (!this.packs.has(name)) {
      this.packs.set(name, fetch(this.base + name).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }));
      this.packs.get(name).catch(() => this.packs.delete(name));
    }
    const data = await this.packs.get(name), sizes = new Uint32Array(data, 0, 4), i = (x & 1) + 2 * (y & 1);
    const start = 16 + sizes.slice(0, i).reduce((a, b) => a + b, 0);
    return URL.createObjectURL(new Blob([new Uint8Array(data, start, sizes[i])], { type: 'image/webp' }));
  }

  async fetchTile(key, tries = 4) {
    for (let i = 0; i < tries; i++) {
      let src = '';
      try {
        const img = new Image();
        img.src = src = await this.source(key);
        await img.decode();
        const gl = this.gl;
        if (!gl) return false;
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
        this.textures.set(key, tex);
        return true;
      } catch { await new Promise(r => setTimeout(r, 500 * 3 ** i)); } finally { if (src.startsWith('blob:')) URL.revokeObjectURL(src); }
    }
    return false;
  }

  draw(cam, scene, w, h) {
    const { gl, u, canvas } = this, { fmt, tilt, opt } = scene;
    if (!gl) return canvas;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    const tint = LOOKS[opt.look], b = opt.brightness;
    const sea = tint ? [.012 + tint[0] * .02, .018 + tint[1] * .02, .03 + tint[2] * .02] : SEA;
    gl.clearColor(sea[0] * b, sea[1] * b, sea[2] * b, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(u.size, w, h);
    gl.uniform1f(u.bright, b);
    gl.uniform1f(u.look, tint ? 1 : 0);
    gl.uniform3fv(u.tint, tint ?? [1, 1, 1]);
    gl.uniform1f(u.shadeOn, 1);
    gl.uniform1f(u.topPx, opt.counterOn ? .27 : .12);
    gl.uniform1f(u.footPx, opt.tripOn || opt.cardOn ? (1180 + fmt.foot) / fmt.h : .86);
    const H = homography(cam, fmt, tilt), c = new Float32Array(12);
    // Open sea has no tiles: fill the whole frame first, with the same shading.
    gl.uniform3fv(u.c, [-1, 1, 1, 1, 1, 1, -1, -1, 1, 1, -1, 1]);
    gl.bindTexture(gl.TEXTURE_2D, this.sea);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    for (const [z, x, y, key, turn] of this.visible(cam, fmt, tilt, this.sharp)) {
      const tex = this.textures.get(key);
      if (!tex) continue;
      const size = WORLD / 2 ** z;
      for (let i = 0; i < 4; i++) {
        const X = (x + (i & 1)) * size - WORLD / 2 + turn * WORLD, Y = WORLD / 2 - (y + (i >> 1)) * size;
        const [p, q, r] = H.map(m => m[0] * X + m[1] * Y + m[2]);
        c[i * 3] = (2 * p / fmt.w - r) / 2300;
        c[i * 3 + 1] = (r - 2 * q / fmt.h) / 2300;
        c[i * 3 + 2] = r / 2300;
      }
      gl.uniform3fv(u.c, c);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    return canvas;
  }
}
