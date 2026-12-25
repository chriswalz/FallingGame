import { Pass, run } from './gpu.js';
import * as G from './shaders-render.js';

const HDR = 'rgba16float', CASCADES = 6, BLOOM = 6;

export class Renderer {
  constructor(device, canvas) {
    this.device = device; this.canvas = canvas;
    this.ctx = canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.ctx.configure({ device, format: this.format, alphaMode: 'opaque' });
    const add = { srcFactor: 'one', dstFactor: 'one' }, over = { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' };
    const cover = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    const quad = (constants, targets) => (module) => ({ vertex: { module, constants }, fragment: { module, targets }, primitive: { topology: 'triangle-strip' } });
    const full = (...targets) => (module) => ({ vertex: { module }, fragment: { module, targets } });
    const sum = { format: HDR, blend: { color: add, alpha: add } };
    const grain = { format: 'rgba8unorm', blend: { color: over, alpha: cover } };
    const pass = (name, code, desc) => new Pass(device, name, code, desc);
    this.p = {
      solid: pass('solid', G.SPLAT, quad({ CLS: 2 }, [sum, sum])), liquid: pass('liquid', G.SPLAT, quad({ CLS: 3 }, [sum, sum])),
      grain: pass('grain', G.GRAIN, quad({}, [grain, grain, grain])),
      gbuffer: pass('gbuffer', G.GBUFFER, full(...Array(3).fill({ format: 'rgba8unorm' }))),
      bake: pass('bake', G.BAKE, full({ format: 'rgba8unorm' }, { format: 'rgba8unorm' })),
      wall: pass('wall', G.WALLTEX), scene: pass('scene', G.LIGHT_SCENE, full({ format: HDR })), mip: pass('mip', G.MIP, full({ format: HDR })),
      sun: pass('sun', G.SUN),
      cascade: [...Array(CASCADES).keys()].map((n) => new Pass(device, `cascade${n}`, G.CASCADE, null, { N: n, LAST: CASCADES - 1 })),
      composite: pass('composite', G.COMPOSITE, full({ format: HDR })),
      down: pass('down', G.BLOOM_DOWN, full({ format: HDR })),
      up: pass('up', G.BLOOM_UP, full({ format: HDR, blend: { color: over, alpha: add } })),
      final: pass('final', G.FINAL, full({ format: this.format })),
    };
    this.samp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  }

  resize(sim, width, height) {
    this.textures?.forEach((t) => t.destroy());
    this.textures = [];
    this.canvas.width = width; this.canvas.height = height;
    this.sim = sim; this.res = [width, height];
    this.probes = [sim.W, sim.H].map((v) => Math.max(64, Math.round(v / 32) * 32));
    const { TEXTURE_BINDING: TB, RENDER_ATTACHMENT: RA, STORAGE_BINDING: SB } = GPUTextureUsage;
    const tex = (w, h, format, usage = TB | RA, mipLevelCount = 1) => {
      const t = this.device.createTexture({ size: [Math.max(1, w | 0), Math.max(1, h | 0)], format, usage, mipLevelCount });
      this.textures.push(t); return t;
    };
    const hw = Math.min(width, Math.max(width / 2, sim.W * 2.5)), hh = Math.min(height, Math.max(height / 2, sim.H * 2.5));
    this.solid0 = tex(hw, hh, HDR); this.solid1 = tex(hw, hh, HDR); this.liq0 = tex(hw, hh, HDR); this.liq1 = tex(hw, hh, HDR);
    this.gA = tex(width, height, 'rgba8unorm'); this.gB = tex(width, height, 'rgba8unorm'); this.gC = tex(width, height, 'rgba8unorm');
    this.bg = tex(width, height, 'rgba8unorm'); this.rock = tex(width, height, 'rgba8unorm');
    this.wallTex = tex(sim.W, sim.H, HDR, TB | SB);
    const [lw, lh] = this.probes.map((v) => v * 2);
    this.mips = 6; this.sceneT = tex(lw, lh, HDR, TB | RA, this.mips);
    this.scene = this.sceneT.createView();
    this.sceneMip = [...Array(this.mips).keys()].map((k) => this.sceneT.createView({ baseMipLevel: k, mipLevelCount: 1 }));
    this.sun = tex(lw, lh, HDR, TB | SB);
    this.casc = [...Array(CASCADES + 1).keys()].map((k) => tex(k === CASCADES ? 8 : lw, k === CASCADES ? 8 : lh, HDR, TB | SB));
    this.c0 = this.casc[0];
    this.hdr = tex(width, height, HDR);
    this.blooms = [...Array(BLOOM).keys()].map((k) => tex(width >> (k + 1), height >> (k + 1), HDR));
    this.bloom = this.blooms[0];

    const r = { u: sim.u, mats: sim.mats, pa: sim.pa, pb: sim.pb, wall: sim.wall, F0: sim.F0, F1: sim.F1, ...this }, p = this.p;
    this.g = {
      solid: p.solid.bind(r), liquid: p.liquid.bind(r), grain: p.grain.bind(r), gbuffer: p.gbuffer.bind(r), bake: p.bake.bind(r),
      wall: p.wall.bind({ ...r, outTex: this.wallTex }), sun: p.sun.bind({ ...r, outTex: this.sun }),
      scene: sim.S.map((S) => p.scene.bind({ ...r, S })), composite: sim.S.map((S) => p.composite.bind({ ...r, S })),
      mip: this.sceneMip.slice(0, -1).map((t) => p.mip.bind({ ...r, t })),
      cascade: p.cascade.map((c, n) => c.bind({ ...r, upper: this.casc[n + 1], outTex: this.casc[n] })),
      down: this.blooms.map((_, k) => p.down.bind({ ...r, t: k ? this.blooms[k - 1] : this.hdr })),
      up: this.blooms.slice(1).map((t) => p.up.bind({ ...r, t })),
      final: p.final.bind(r),
    };
    this.baked = false;
  }

  draw(enc) {
    const { p, g, sim } = this, s = sim.flip;
    const pass = (views, load = 'clear') => enc.beginRenderPass({ colorAttachments: views.map((v) => ({
      view: v instanceof GPUTexture ? v.createView() : v, loadOp: load, storeOp: 'store', clearValue: [0, 0, 0, 0] })) });
    const draw = (rp, pipe, group, n = 3, inst = 1) => { rp.setPipeline(pipe.pipeline); rp.setBindGroup(0, group); rp.draw(n, inst); };
    const quick = (views, pipe, group, load) => { const rp = pass(views, load); draw(rp, pipe, group); rp.end(); };

    if (!this.baked) { quick([this.bg, this.rock], p.bake, g.bake); this.baked = true; }
    let c = enc.beginComputePass();
    run(c, p.wall, g.wall, Math.ceil(sim.W / 8), Math.ceil(sim.H / 8)); c.end();
    let rp = pass([this.solid0, this.solid1]); draw(rp, p.solid, g.solid, 4, sim.cap); rp.end();
    rp = pass([this.liq0, this.liq1]); draw(rp, p.liquid, g.liquid, 4, sim.cap); rp.end();
    rp = pass([this.gA, this.gB, this.gC]); draw(rp, p.gbuffer, g.gbuffer); draw(rp, p.grain, g.grain, 4, sim.cap); rp.end();

    quick([this.sceneMip[0]], p.scene, g.scene[s]);
    for (let k = 1; k < this.mips; k++) quick([this.sceneMip[k]], p.mip, g.mip[k - 1]);
    const lx = Math.ceil(this.probes[0] / 4), ly = Math.ceil(this.probes[1] / 4);
    c = enc.beginComputePass({ label: 'light' });
    run(c, p.sun, g.sun, lx, ly);
    for (let n = CASCADES - 1; n >= 0; n--) run(c, p.cascade[n], g.cascade[n], lx, ly);
    c.end();

    quick([this.hdr], p.composite, g.composite[s]);
    for (let k = 0; k < BLOOM; k++) quick([this.blooms[k]], p.down, g.down[k]);
    for (let k = BLOOM - 2; k >= 0; k--) quick([this.blooms[k]], p.up, g.up[k], 'load');
    quick([this.ctx.getCurrentTexture()], p.final, g.final);
  }
}
