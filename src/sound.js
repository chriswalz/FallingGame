// Turns what the simulation reports (sim.takeNoise) into sound: beds that swell with activity, and single hits for events.
import { SOUND as N } from './shaders-sim.js';
import { build, buildWater } from './synth.js';

// Energy spans many orders of magnitude, so loudness follows its logarithm: silent at 10^lo, full at 10^hi.
const loud = (e, lo, hi) => (e > 0 ? Math.min(1, Math.max(0, (Math.log10(e) - lo) / (hi - lo))) : 0);
// name, sources, lo, hi, gain, curve, seconds to die away
const BEDS = [
  ['trickle', [N.WATER], 2.2, 4.8, 1.0, 1.3, 0.25], ['rush', [N.WATER], 4.5, 6.8, 1.0, 1.5, 0.30],
  ['lava', [N.THICK], 2.6, 6.6, 1.0, 1.2, 0.35], ['sand', [N.GRAIN], 2.6, 6.2, 0.75, 1.5, 0.10],
  ['rubble', [N.RUBBLE], 3.0, 6.2, 0.75, 1.5, 0.12], ['snow', [N.SNOW], 2.8, 6.2, 0.8, 1.4, 0.12],
  ['crackle', [N.FIRE], 0.7, 3.3, 0.95, 1.0, 0.4], ['roar', [N.FIRE], 1.9, 4.2, 0.9, 1.4, 0.5],
  ['steam', [N.BOIL], 0.6, 3.7, 0.7, 1.2, 0.35], ['fizz', [N.FIZZ], 0.3, 2.8, 0.6, 1.1, 0.3],
];
// sample set, source, lo, hi, gain, shortest gap in seconds, how far above the recent average counts as a new hit
const EVENTS = [
  ['splash', N.WATER, 4.6, 6.8, 1.0, 0.22, 2.6], ['stone', N.STONE, 3.4, 6.5, 0.8, 0.06, 1.7], ['stone', N.RUBBLE, 4.4, 6.8, 0.5, 0.05, 1.5],
  ['wood', N.WOOD, 2.9, 5.9, 0.75, 0.06, 1.7], ['metal', N.METAL, 3.2, 6.2, 0.5, 0.09, 2.0], ['glass', N.GLASS, 2.8, 5.8, 0.4, 0.05, 1.6], ['soft', N.SOFT, 3.3, 6.0, 0.9, 0.12, 2.2],
  ['crackStone', N.BREAK_STONE, 0.9, 3.9, 0.85, 0.07, 1.2], ['crackGlass', N.BREAK_GLASS, 0.9, 3.6, 0.7, 0.08, 1.2], ['crackWood', N.BREAK_WOOD, 0.9, 3.5, 0.8, 0.07, 1.2],
  ['creak', N.CREAK, 1.6, 4.6, 0.45, 0.5, 2.0], ['puff', N.BLAST, 1.0, 3.2, 0.7, 0.09, 1.2], ['boom', N.BLAST, 2.7, 4.3, 1.5, 0.30, 1.6],
];
const VOICES = 26, MAKEUP = 1.6;
// The choices for how water sounds. Name, loudness of a little water, a lot of water, a splash and a drip, then how often stray drips fall.
export const WATERS = { brook: ['Brook', 0.5, 0.95, 0.8, 0.7, 0.02], deep: ['Deep', 0.55, 0.85, 0.8, 0.8, 0.015], surf: ['Surf', 0.7, 0.9, 0.7, 0.4, 0.015], drops: ['Droplets', 0.65, 0.8, 0.6, 0.8, 0.09], first: ['Original', 0.5, 1, 0.8, 1, 0.1] };
const WET = { trickle: 1, rush: 2, splash: 3, drop: 4 };

export class Sound {
  constructor(ctx, volume = 0.7, water = 'brook') {
    this.ctx = ctx; this.water = water; this.voices = 0; this.ready = false; this.pace = 1; this.slow = new Float32Array(EVENTS.length); this.last = new Float64Array(EVENTS.length).fill(-9);
    const gain = (v, to) => { const g = ctx.createGain(); g.gain.value = v; g.connect(to); return g; };
    const squash = ctx.createDynamicsCompressor(); squash.threshold.value = -16; squash.ratio.value = 5; squash.attack.value = 0.004; squash.release.value = 0.22;
    this.master = gain(volume, ctx.destination); squash.connect(this.master);
    this.world = gain(MAKEUP, squash); this.front = gain(MAKEUP, squash); this.send = ctx.createConvolver(); const wet = gain(0.35, this.world); this.send.connect(wet);
  }

  async load() {
    const { ctx } = this, [set, wet] = await Promise.all([this.make(), this.make(this.water)]);
    this.send.buffer = this.wrap(...set.room); this.hits = {}; this.beds = {}; this.adopt(set); this.adopt(wet); this.ready = true;
  }

  // Synthesises everything but the water, or one water set, in a worker where the page allows it.
  async make(water) {
    const sr = this.ctx.sampleRate;
    try {
      return await new Promise((ok, no) => { const w = new Worker(new URL('./synth.js', import.meta.url), { type: 'module' }); w.onmessage = (e) => { ok(e.data); w.terminate(); }; w.onerror = no; w.postMessage({ sr, water }); });
    } catch { return water ? buildWater(sr, water) : build(sr, () => new Promise((r) => setTimeout(r, 30))); }
  }

  wrap(...ch) { const b = this.ctx.createBuffer(ch.length, ch[0].length, this.ctx.sampleRate); ch.forEach((x, k) => b.copyToChannel(x, k)); return b; }

  adopt(set) {
    const { ctx } = this, wrap = (x) => this.wrap(x);
    for (const [k, v] of Object.entries(set.hits)) this.hits[k] = v.map(wrap);
    for (const [k, x] of Object.entries(set.loops)) {
      const old = this.beds[k]; if (old) { old.g.gain.setTargetAtTime(0, ctx.currentTime, 0.05); old.src.stop(ctx.currentTime + 0.4); }
      const src = ctx.createBufferSource(), g = ctx.createGain(), pan = ctx.createStereoPanner(), wet = ctx.createGain();
      src.buffer = wrap(x); src.loop = true; g.gain.value = 0; wet.gain.value = 0.25; src.playbackRate.value = this.pace; src.connect(g).connect(pan).connect(this.world); pan.connect(wet).connect(this.send); src.start(0, Math.random() * x.length / ctx.sampleRate);
      this.beds[k] = { src, g, pan };
    }
  }

  async setWater(name) { this.water = name; const set = await this.make(name); if (this.ready && this.water === name) { this.adopt(set); return true; } return false; }

  // Plays the current water set by itself, even while paused: drips, a trickle, a splash, a rush.
  sample() {
    if (!this.ready) return; const { ctx } = this, t = ctx.currentTime + 0.05, [, a, b, c, d] = WATERS[this.water];
    if (this.demo) { const old = this.demo; old.gain.setTargetAtTime(0, ctx.currentTime, 0.04); setTimeout(() => old.disconnect(), 400); }
    const out = (this.demo = ctx.createGain()), wet = ctx.createGain(); wet.gain.value = 0.3; out.connect(this.front); out.connect(wet).connect(this.send);
    const loop = (name, top, from, rise, to, fall) => { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = this.beds[name].src.buffer; s.loop = true; g.gain.setValueAtTime(0, t + from); g.gain.linearRampToValueAtTime(top, t + from + rise); g.gain.setValueAtTime(top, t + to); g.gain.linearRampToValueAtTime(0, t + to + fall); s.connect(g).connect(out); s.start(t + from); s.stop(t + to + fall + 0.05); };
    const one = (name, level, at) => { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = this.hits[name][Math.floor(Math.random() * this.hits[name].length)]; g.gain.value = level; s.connect(g).connect(out); s.start(t + at); };
    for (const at of [0, 0.35, 0.8]) one('drop', 0.4 * d, at); loop('trickle', a, 1.0, 0.4, 2.8, 0.6); one('splash', c, 3.0); loop('rush', b * 0.8, 3.1, 0.5, 5.2, 1.0);
  }

  set volume(v) { this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03); }

  bed(name, level, x, t, fade = 0.2) {
    const b = this.beds[name], up = level > (b.level ?? 0); b.level = level;
    b.g.gain.setTargetAtTime(level, t, up ? 0.025 : fade); if (level > 0.002) b.pan.pan.setTargetAtTime(Math.max(-0.8, Math.min(0.8, (x * 2 - 1) * 0.8)), t, 0.08);
  }

  hit(name, level, x, t) {
    if (this.voices >= VOICES || level < 0.01) return;
    const { ctx } = this, set = this.hits[name], src = ctx.createBufferSource(), g = ctx.createGain(), pan = ctx.createStereoPanner(), wet = ctx.createGain();
    src.buffer = set[Math.floor(Math.random() * set.length)]; src.playbackRate.value = this.pace * (1.22 - 0.36 * Math.min(1, level)) * (0.92 + Math.random() * 0.16);  // heavier hits sound lower
    g.gain.value = level; pan.pan.value = Math.max(-0.85, Math.min(0.85, (x * 2 - 1) * 0.8 + (Math.random() - 0.5) * 0.15)); wet.gain.value = 0.45;
    src.connect(g).connect(pan).connect(this.world); pan.connect(wet).connect(this.send);
    this.voices++; src.onended = () => { this.voices--; pan.disconnect(); wet.disconnect(); }; src.start(t);
  }

  // noise: result of sim.takeNoise(), or null when nothing new arrived. air: { fans, fanX, wind, windX, torch, torchX }, each level 0..1.
  update(noise, { paused = false, speed = 1, air = {} } = {}, t = this.ctx.currentTime) {
    if (!this.ready) return;
    const pace = Math.pow(speed, 0.45);                    // slow motion drops the pitch, like slowed tape
    if (pace !== this.pace) { this.pace = pace; for (const b of Object.values(this.beds)) b.src.playbackRate.setTargetAtTime(pace, t, 0.05); }
    if (paused !== this.paused) { this.paused = paused; this.world.gain.setTargetAtTime(paused ? 0 : MAKEUP, t, 0.04); }
    if (paused) return;
    const gust = Math.min(1, air.wind ?? 0); this.bed('wind', 0.9 * gust, air.windX ?? 0.5, t, 0.5);
    this.bed('fan', 0.34 * Math.min(1, Math.sqrt(air.fans ?? 0) * 0.7), air.fanX ?? 0.5, t, 0.2); this.bed('flame', 0.45 * (air.torch ?? 0), air.torchX ?? 0.5, t, 0.08);
    if (!noise) return;
    const tone = WATERS[this.water], wet = (name) => (WET[name] ? tone[WET[name]] : 1), at = (k) => (noise[2 * k] > 0 ? noise[2 * k + 1] / noise[2 * k] : 0.5);
    for (const [name, [k], lo, hi, gain, curve, fade] of BEDS) this.bed(name, gain * wet(name) * Math.pow(loud(noise[2 * k], lo, hi), curve), at(k), t, fade);
    EVENTS.forEach(([name, k, lo, hi, gain, gap, jump], i) => {
      const e = noise[2 * k], v = loud(e, lo, hi), avg = this.slow[i];
      if (v > 0 && e > avg * jump && t - this.last[i] > gap) { this.hit(name, gain * wet(name) * Math.pow(v, 1.3), at(k), t); this.last[i] = t; }
      this.slow[i] = Math.max(e, avg * 0.93);                 // forget a loud moment over a quarter of a second
    });
    const w = noise[0]; if (w > 40 && w < 60000 && Math.random() < tone[5] * loud(w, 1.6, 3.5)) this.hit('drop', wet('drop') * (0.10 + 0.25 * Math.random() * loud(w, 1.6, 4.5)), at(0), t);   // stray drips
  }
}
