import { Pass, run } from './gpu.js';
import * as W from './shaders-sim.js';
import { MATERIALS, MODEL, packMaterials } from './materials.js';

const U_FLOATS = 44, MAX_DEV = 16, JOB = 256;
export const DEVICE = { TAP: 1, DRAIN: 2, FAN: 3, HEATER: 4, COOLER: 5 };
const RIGID_EVERY = 4, SUPPORT_ITERS = 12, PORE_ITERS = 8, HEAT_ITERS = 4, PRESSURE_ITERS = 28;

export class Sim {
  constructor(device, { W: w, H: h, substeps }) {
    this.device = device; this.W = w; this.H = h;
    this.rigidEvery = RIGID_EVERY; this.substeps = substeps;                       // per 1/60 s
    this.dt = 1 / 60 / substeps;
    this.cap = Math.min(Math.ceil((w * h * 2.3) / 256) * 256, 900000);
    this.gravity = 1.48 * h;                        // the scene is roughly 6.5 m tall whatever the grid size
    this.uData = new ArrayBuffer(U_FLOATS * 4);
    this.f = new Float32Array(this.uData); this.i = new Uint32Array(this.uData);
    this.frame = 0; this.flip = 0; this.undoStack = []; this.alive = 0; this.probe = { mat: 0, temp: 20 };

    const B = GPUBufferUsage, n = w * h;
    const buf = (size, usage = B.STORAGE | B.COPY_DST | B.COPY_SRC) => device.createBuffer({ size, usage });
    const tex = (format) => device.createTexture({
      size: [w, h], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
    this.u = buf(U_FLOATS * 4, B.UNIFORM | B.COPY_DST);
    this.mats = buf(4096, B.UNIFORM | B.COPY_DST);
    device.queue.writeBuffer(this.mats, 0, packMaterials());
    this.pa = buf(this.cap * 32); this.pb = buf(this.cap * 32);
    this.grid = buf(n * 12); this.gv = buf(n * 16); this.impact = buf(n * 4);
    this.chem = buf(n * 4 * W.NCH); this.wall = buf(n * 4);
    this.F0 = buf(n * 16); this.F1 = buf(n * 16); this.F2 = buf(n * 16); this.TC = buf(n * 8);
    this.Ta = buf(n * 4); this.Tb = buf(n * 4); this.src = buf(n * 16);
    this.fib = buf(n * 4); this.pore = buf(n * 4);
    this.devs = buf(MAX_DEV * 32, B.UNIFORM | B.COPY_DST); this.jobs = buf(JOB * (MAX_DEV + 1), B.UNIFORM | B.COPY_DST);
    this.devices = [];                              // { kind, x, y (cells), dx, dy, mat }
    this.restSum = buf(n * 16); this.cellRest = buf(n * 16); this.root = buf(n * 4); this.piece = buf(this.cap * 8); this.total = buf(n * 32); this.body = buf(n * 48);
    this.ear = buf(this.cap * 8); this.heard = buf(W.SOUND_COUNT * 8);
    this.mics = [0, 1, 2, 3].map(() => ({ buf: buf(W.SOUND_COUNT * 8, B.MAP_READ | B.COPY_DST), busy: false }));
    this.noise = new Float32Array(W.SOUND_COUNT * 2); this.noiseFrames = 0; this.unheard = 0;
    this.free = buf(this.cap * 4 + 8); this.stats = buf(16);
    this.staging = [0, 1, 2].map(() => ({ buf: buf(16, B.MAP_READ | B.COPY_DST), busy: false }));
    this.V = [tex('rgba16float'), tex('rgba16float')];
    this.S = [tex('rgba16float'), tex('rgba16float')];
    this.P = [tex('r32float'), tex('r32float')];
    this.D = tex('rgba16float');
    this.samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    const pass = (name, code) => new Pass(device, name, code);
    const p = (this.p = Object.fromEntries(['P2G', 'GRID', 'G2P', 'SCATTER', 'RESOLVE', 'NORMALS', 'SUPPORT', 'PORE', 'THERMAL', 'REACT',
      'FREELIST', 'EMIT', 'GROW', 'CONDENSE', 'GAS_VEL', 'GAS_SCALAR', 'DIVERGENCE', 'PRESSURE', 'PROJECT', 'LISTEN',
      'LINK_SCATTER', 'LINK_INIT', 'LINK_UNION', 'LINK_FLATTEN', 'LINK_ASSIGN', 'RIGID_SUM', 'RIGID_MEAN', 'RIGID_TURN', 'RIGID_SOLVE', 'RIGID_APPLY'].map((k) => [k, pass(k, W[k])])));
    const g = (pass, extra) => pass.bind({ ...this, ...extra });
    const { V, S, P, Ta, Tb } = this;
    this.g = {
      p2g: g(p.P2G), grid: g(p.GRID), g2p: g(p.G2P), scatter: g(p.SCATTER), normals: g(p.NORMALS), support: g(p.SUPPORT), pore: g(p.PORE),
      link: ['LINK_SCATTER', 'LINK_INIT', 'LINK_UNION', 'LINK_FLATTEN', 'LINK_ASSIGN'].map((k) => [p[k], g(p[k])]), rigid: ['RIGID_SUM', 'RIGID_MEAN', 'RIGID_TURN', 'RIGID_SOLVE', 'RIGID_APPLY'].map((k) => [p[k], g(p[k])]),
      listen: g(p.LISTEN), freelist: g(p.FREELIST), grow: g(p.GROW),
      emit: [...Array(MAX_DEV + 1).keys()].map((k) => g(p.EMIT, { job: { buffer: this.jobs, offset: k * JOB, size: 48 } })),
      thermal: [0, 1].map((k) => [0, 1].map((s) => g(p.THERMAL, { Tin: k ? Tb : Ta, Tout: k ? Ta : Tb, S: S[s] }))),
      resolve: [0, 1].map((s) => g(p.RESOLVE, { S: S[s] })),
      react: [0, 1].map((s) => g(p.REACT, { V: V[0], S: S[s] })),
      condense: [0, 1].map((s) => g(p.CONDENSE, { S: S[s] })),
      scalar: [0, 1].map((s) => g(p.GAS_SCALAR, { V: V[0], S: S[s], outTex: S[1 - s] })),
      vel: [0, 1].map((s) => g(p.GAS_VEL, { V: V[0], S: S[s], outTex: V[1] })),
      div: [0, 1].map((s) => g(p.DIVERGENCE, { V: V[1], S: S[s], outTex: this.D })),
      pressure: [0, 1].map((s) => g(p.PRESSURE, { Pin: P[s], outTex: P[1 - s] })),
      project: g(p.PROJECT, { V: V[1], Pin: P[0], outTex: V[0] }),
    };
    this.clear();
  }

  get gasTexture() { return this.S[this.flip]; }

  clear() {
    const q = this.device.queue, enc = this.device.createCommandEncoder();
    for (const b of [this.pa, this.pb, this.grid, this.gv, this.impact, this.chem, this.wall, this.F1, this.src, this.F0, this.fib, this.pore, this.ear, this.heard, this.restSum, this.piece, this.total]) enc.clearBuffer(b);
    q.submit([enc.finish()]);
    const n = this.W * this.H, cold = new Uint16Array(n * 4);
    for (let i = 0; i < n; i++) cold[i * 4 + 3] = 0x4d00;            // half float 20.0
    const layout = { bytesPerRow: this.W * 8 }, size = [this.W, this.H];
    for (const t of this.S) q.writeTexture({ texture: t }, cold, layout, size);
    for (const t of this.V) q.writeTexture({ texture: t }, new Uint16Array(n * 4), layout, size);
    for (const t of this.P) q.writeTexture({ texture: t }, new Float32Array(n), { bytesPerRow: this.W * 4 }, size);
  }

  // Build a scene on the CPU. `draw` receives fill(mat, test, box, opts) and wall(test, box), in 0..1 height units.
  load(draw) {
    this.clear();
    const { W: w, H: h, cap } = this, s = h, aspect = w / h;
    const A = new Float32Array(cap * 8), Bf = new Float32Array(cap * 8), Bi = new Uint32Array(Bf.buffer);
    const walls = new Uint32Array(w * h), used = new Uint8Array(w * h * 4);
    let n = 0;
    this.devices = [];
    const clampBox = (b) => b ?? [0, 0, aspect, 1];
    draw({
      aspect,
      device: (kind, x, y, dx = 0, dy = 1, mat = 2) => this.devices.push({ kind, x: x * s, y: y * s, dx, dy, mat }),
      wall: (test, box) => {
        const [x0, y0, x1, y1] = clampBox(box).map((v) => v * s);
        for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y++)
          for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) if (test(x / s, y / s)) walls[y * w + x] = 1;
      },
      fill: (mat, test, box, { temp, vel = [0, 0], wet = 0 } = {}) => {
        const [x0, y0, x1, y1] = clampBox(box).map((v) => v * s), m = MATERIALS[mat];
        const solid = m.model === MODEL.SOLID || m.model === MODEL.GEL, jit = solid ? 0.12 : 0.42;
        for (let j = Math.max(8, Math.floor(y0 * 2)); j < Math.min(h * 2 - 7, y1 * 2); j++)
          for (let i = Math.max(8, Math.floor(x0 * 2)); i < Math.min(w * 2 - 9, x1 * 2); i++) {
            const k = j * w * 2 + i;
            if (n >= cap - 4096 || used[k] || !test((i + 0.5) / 2 / s, (j + 0.5) / 2 / s)) continue;
            const x = i / 2 + 0.25 + (Math.random() - 0.5) * jit, y = j / 2 + 0.25 + (Math.random() - 0.5) * jit;
            if (walls[Math.round(y) * w + Math.round(x)]) continue;
            used[k] = 1;
            A.set([x, y, vel[0] * s, vel[1] * s], n * 8);
            Bf.set([1, 1, 0, 0, temp ?? m.T], n * 8);
            Bi[n * 8 + 5] = mat | (m.model === MODEL.SOLID ? 256 : 0) | (Math.floor(Math.random() * 65536) << 16);
            Bi[n * 8 + 6] = solid ? Math.round((x / 1024) * 65535) | (Math.round((y / 1024) * 65535) << 16) : wet ? half(wet) : 0;
            n++;
          }
      },
    });
    const q = this.device.queue;
    q.writeBuffer(this.pa, 0, A); q.writeBuffer(this.pb, 0, Bf); q.writeBuffer(this.wall, 0, walls);
    this.settle = 40;                                // let structural support propagate before anything may fall
  }

  // Runs `n` substeps of physics plus one pass of chemistry, heat and gas.
  step(enc, n, input, look) {
    const { f, i, g, p } = this, fdt = n * this.dt;
    this.frame++;
    const hold = input.hold || this.settle > 0 ? 1 : 0;
    if (this.settle > 0) this.settle--;
    const R = input.r;
    f.set([this.W, this.H, this.dt, fdt, 0, this.gravity * (look.gravity ?? 1), this.frame / 60], 0); i[7] = this.frame;
    f.set([input.px, input.py, input.x, input.y, input.vx, input.vy, R], 8);
    i[16] = input.tool; i[17] = this.cap; i[18] = hold; f[19] = input.power;
    f.set([...look.sunDir, look.day, look.exposure, ...look.sun, 0, ...look.sky, 0, ...look.res, ...look.probes, look.air ?? 20], 20);
    f[39] = this.H / 216; i[40] = look.view ?? 0; i[41] = this.devices.length; f[42] = look.front ?? 0;
    this.device.queue.writeBuffer(this.u, 0, this.uData);
    if (n === 0) return;
    const jobs = this.writeJobs(input, n / this.substeps);

    const cx = Math.ceil(this.W / 8), cy = Math.ceil(this.H / 8), cp = Math.ceil(this.cap / 256);
    enc.clearBuffer(this.free, 0, 4); enc.clearBuffer(this.stats);
    let c = enc.beginComputePass({ label: 'fields' });
    let s = this.flip;
    run(c, p.SCATTER, g.scatter, cp);
    run(c, p.RESOLVE, g.resolve[s], cx, cy);
    run(c, p.NORMALS, g.normals, cx, cy);
    for (let k = 0; k < SUPPORT_ITERS; k++) run(c, p.SUPPORT, g.support, cx, cy);
    for (let k = 0; k < PORE_ITERS; k++) run(c, p.PORE, g.pore, cx, cy);
    for (let k = 0; k < HEAT_ITERS; k++) run(c, p.THERMAL, g.thermal[k & 1][s], cx, cy);
    run(c, p.REACT, g.react[s], cp);
    run(c, p.FREELIST, g.freelist, cp);
    for (const j of jobs) run(c, p.EMIT, g.emit[j.slot], Math.ceil(j.w / 8), Math.ceil(j.h / 8));
    run(c, p.GROW, g.grow, cp);
    run(c, p.CONDENSE, g.condense[s], cx, cy);
    run(c, p.GAS_SCALAR, g.scalar[s], cx, cy);
    s = this.flip = 1 - s;
    run(c, p.GAS_VEL, g.vel[s], cx, cy);
    run(c, p.DIVERGENCE, g.div[s], cx, cy);
    for (let k = 0; k < PRESSURE_ITERS; k++) run(c, p.PRESSURE, g.pressure[k & 1], cx, cy);
    run(c, p.PROJECT, g.project, cx, cy);
    c.end();
    enc.clearBuffer(this.impact);
    c = enc.beginComputePass({ label: 'mpm' });
    const chain = (list) => list.forEach(([ps, gr]) => (ps.name.match(/INIT|UNION|FLATTEN|MEAN|SOLVE/) ? run(c, ps, gr, cx, cy) : run(c, ps, gr, cp)));
    chain(g.link);
    for (let k = 0; k < n; k++) {
      run(c, p.P2G, g.p2g, cp); run(c, p.GRID, g.grid, cx, cy); run(c, p.G2P, g.g2p, cp);
      if (k % this.rigidEvery === this.rigidEvery - 1 || k === n - 1) chain(g.rigid);
    }
    if (this.listening) run(c, p.LISTEN, g.listen, cp);
    c.end();
    if (this.listening) {
      this.unheard++;
      const mic = this.mics.find((x) => !x.busy);          // if every readback is in flight the totals simply keep adding up
      if (mic) { enc.copyBufferToBuffer(this.heard, 0, mic.buf, 0, mic.buf.size); enc.clearBuffer(this.heard); mic.busy = true; mic.frames = this.unheard; this.unheard = 0; this.pendingMic = mic; }
    }
    const slot = this.staging.find((x) => !x.busy);
    if (slot && this.frame % 6 === 0) { enc.copyBufferToBuffer(this.stats, 0, slot.buf, 0, 16); this.pendingRead = slot; slot.busy = true; }
  }

  // Slot 0 is the brush, the rest are taps. All of them share one emission shader.
  writeJobs(input, pace) {
    const data = new ArrayBuffer(JOB * (MAX_DEV + 1)), f = new Float32Array(data), u = new Uint32Array(data), dev = new Float32Array(MAX_DEV * 8), out = [], vs = this.H / 216;
    const add = (slot, ax, ay, bx, by, vx, vy, r, fill, mat) => {
      const o = (slot * JOB) / 4, w = Math.min(1024, Math.ceil((Math.abs(bx - ax) + 2 * r) * 2) + 2), h = Math.min(1024, Math.ceil((Math.abs(by - ay) + 2 * r) * 2) + 2);
      f.set([ax, ay, bx, by, vx, vy, r, fill], o); u.set([mat, w, h, slot * 7919], o + 8); out.push({ slot, w, h });
    };
    const clamp = (v) => Math.max(-160, Math.min(160, v * 0.35));
    if (input.tool === 1) add(0, input.px, input.py, input.x, input.y, clamp(input.vx), clamp(input.vy) + 35 * vs, input.r, input.power, input.mat);
    this.devices.forEach((d, k) => {
      const r = this.deviceRadius(d);
      dev.set([d.x, d.y, d.dx, d.dy, r, d.kind, 1, 0], k * 8);
      if (d.kind === DEVICE.TAP) { const x = d.x + d.dx * r * 1.5, y = d.y + d.dy * r * 1.5, sp = 95 * vs; add(k + 1, x, y, x, y, d.dx * sp, d.dy * sp, r * 0.62, 0.5 * Math.min(1, pace), d.mat); }
    });
    this.device.queue.writeBuffer(this.jobs, 0, data); this.device.queue.writeBuffer(this.devs, 0, dev);
    return out;
  }

  deviceRadius(d) { return ({ 1: 4.2, 2: 7, 3: 9, 4: 8, 5: 8 })[d.kind] * (this.H / 216); }

  async read(buffer, size = buffer.size) {
    const t = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(buffer, 0, t, 0, size); this.device.queue.submit([enc.finish()]);
    await t.mapAsync(GPUMapMode.READ); const out = t.getMappedRange().slice(0); t.destroy(); return out;
  }

  // Saves keep live particles, walls and devices. Air (smoke, flame) settles again by itself.
  async save() {
    const [a, b, wall] = await Promise.all([this.read(this.pa), this.read(this.pb), this.read(this.wall)]);
    const A = new Uint32Array(a), Bi = new Uint32Array(b), keep = [];
    for (let k = 0; k < this.cap; k++) if (Bi[k * 8 + 5] & 255) keep.push(k);
    const pa = new Uint32Array(keep.length * 8), pb = new Uint32Array(keep.length * 8);
    keep.forEach((k, n) => { pa.set(A.subarray(k * 8, k * 8 + 8), n * 8); pb.set(Bi.subarray(k * 8, k * 8 + 8), n * 8); });
    return { W: this.W, H: this.H, substeps: this.substeps, pa, pb, wall: Uint8Array.from(new Uint32Array(wall)), devices: structuredClone(this.devices) };
  }

  restore(d) {
    this.clear(); const q = this.device.queue;
    q.writeBuffer(this.pa, 0, d.pa); q.writeBuffer(this.pb, 0, d.pb); q.writeBuffer(this.wall, 0, Uint32Array.from(d.wall));
    this.devices = structuredClone(d.devices); this.settle = 40;
  }

  // Noise since the last call: [energy, energy * x] per source in SOUND, per simulated frame. Null when nothing new arrived.
  takeNoise() {
    if (!this.noiseFrames) return null;
    const out = this.noise.map((v) => v / this.noiseFrames); this.noise.fill(0); this.noiseFrames = 0;
    return out;
  }

  afterSubmit() {
    const mic = this.pendingMic; this.pendingMic = null;
    mic?.buf.mapAsync(GPUMapMode.READ).then(() => {
      const d = new Int32Array(mic.buf.getMappedRange()); for (let k = 0; k < d.length; k++) this.noise[k] += d[k] / 4;
      this.noiseFrames += mic.frames; mic.buf.unmap(); mic.busy = false;
    }, () => {});
    const slot = this.pendingRead; if (!slot) return;
    this.pendingRead = null;
    slot.buf.mapAsync(GPUMapMode.READ).then(() => {
      const [dead, mat, temp] = new Int32Array(slot.buf.getMappedRange());
      this.alive = this.cap - dead; this.probe = { mat, temp };
      slot.buf.unmap(); slot.busy = false;
    }, () => {});
  }

  // Undo: the full material state fits in a few GPU buffers, so snapshots are plain copies.
  snapshot() {
    const parts = [this.pa, this.pb, this.wall], enc = this.device.createCommandEncoder();
    const old = this.undoStack.length >= 6 ? this.undoStack.shift() : null;
    const snap = old ?? parts.map((b) => this.device.createBuffer({ size: b.size, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }));
    parts.forEach((b, k) => enc.copyBufferToBuffer(b, 0, snap[k], 0, b.size));
    this.device.queue.submit([enc.finish()]); snap.devices = structuredClone(this.devices); this.undoStack.push(snap);
  }

  undo() {
    const snap = this.undoStack.pop(); if (!snap) return false;
    const enc = this.device.createCommandEncoder();
    [this.pa, this.pb, this.wall].forEach((b, k) => enc.copyBufferToBuffer(snap[k], 0, b, 0, b.size));
    enc.clearBuffer(this.ear);
    this.device.queue.submit([enc.finish()]); snap.forEach((b) => b.destroy()); this.devices = snap.devices; this.settle = 40;
    return true;
  }

  destroy() {
    this.undoStack.flat().forEach((b) => b.destroy());
    const own = Object.values(this).flat().map((r) => r?.buf ?? r);
    for (const r of own) if (r instanceof GPUBuffer || r instanceof GPUTexture) r.destroy();
  }
}

function half(v) {                                   // small positive number to half float, for packed wetness
  const e = Math.floor(Math.log2(v)); return ((e + 15) << 10) | Math.round((v / 2 ** e - 1) * 1024);
}
