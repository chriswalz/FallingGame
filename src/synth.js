// Every sound is computed here from a small physical model; there are no audio files.
// Liquids are swarms of ringing bubbles, struck objects are sums of decaying resonant modes, grains are clouds of tiny ticks.

let seed = 7;
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
const pick = (a, b) => a + (b - a) * rnd(), logPick = (a, b) => a * Math.pow(b / a, rnd());
const TAU = Math.PI * 2;

const noise = (n) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = rnd() * 2 - 1; return o; };

// State variable filter. `loop` runs it twice so the end of the buffer flows into the start.
function filter(x, sr, type, freq, q = 0.7, loop = false) {
  let a = 0, b = 0; const n = x.length, k = 1 / q, y = new Float32Array(n);
  for (let pass = loop ? 0 : 1; pass < 2; pass++) for (let i = 0; i < n; i++) {
    const f = Math.min(typeof freq === 'function' ? freq(i / sr) : freq, sr * 0.45), g = Math.tan((Math.PI * f) / sr), a1 = 1 / (1 + g * (g + k));
    const v3 = x[i] - b, v1 = a1 * a + g * a1 * v3, v2 = b + g * v1; a = 2 * v1 - a; b = 2 * v2 - b;
    y[i] = type === 'low' ? v2 : type === 'band' ? v1 * k : x[i] - k * v1 - v2;
  }
  return y;
}
const mix = (out, x, g) => { for (let i = 0; i < out.length; i++) out[i] += x[i] * g; return out; };

function level(x, rms) {                                       // loops share a loudness
  let s = 0; for (const v of x) s += v * v; const g = rms / Math.sqrt(s / x.length + 1e-12);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * g); return x;
}
function peak(x, top = 0.9) { let m = 1e-9; for (const v of x) m = Math.max(m, Math.abs(v)); const n = x.length, fade = Math.min(400, n); for (let i = 0; i < n; i++) x[i] *= top / m * Math.min(1, (n - i) / fade); return x; }

// A bubble rings at a pitch set by its radius (3 / f metres), decays by radiation and heat loss, and rises in pitch as it nears the surface.
function bubble(out, sr, t, f, amp, rise) {
  const r = 3 / f, d = 0.13 / r + 0.0072 * Math.pow(r, -1.5), n = Math.min(out.length, Math.floor((6 / d) * sr)); let ph = 0; const at = Math.floor(t * sr);
  for (let i = 0; i < n; i++) { const s = i / sr; ph += (TAU * f * (1 + rise * d * s)) / sr; out[(at + i) % out.length] += amp * Math.sin(ph) * Math.exp(-d * s) * Math.min(1, i / 24); }
}
function mode(out, sr, t, f, amp, decay, wrap = false) {
  if (f > sr * 0.45) return; const n = Math.floor((7 / decay) * sr), at = Math.floor(t * sr), ph = rnd() * TAU;
  for (let i = 0; i < n; i++) { let k = at + i; if (k >= out.length) { if (!wrap) return; k %= out.length; } out[k] += amp * Math.sin(ph + (TAU * f * i) / sr) * Math.exp((-decay * i) / sr) * Math.min(1, i / 8); }
}
function tick(out, sr, t, amp, len) { const n = Math.max(2, Math.floor(len * sr)), at = Math.floor(t * sr); for (let i = 0; i < n; i++) out[(at + i) % out.length] += amp * (rnd() * 2 - 1) * (1 - i / n) ** 2; }
const burst = (n, sr, decay) => { const o = noise(n); for (let i = 0; i < n; i++) o[i] *= Math.exp((-decay * i) / sr); return o; };

const LOOPS = {
  lava(sr) {
    const n = sr * 6, o = new Float32Array(n); for (let k = 0; k < 85; k++) { const t = rnd() * 6, f = logPick(65, 240); bubble(o, sr, t, f, pick(0.3, 1), pick(0.15, 0.5)); if (rnd() < 0.5) tick(o, sr, t + 0.03, 0.12, 0.012); }
    level(o, 0.12); return level(mix(filter(o, sr, 'low', 700, 0.7, true), filter(noise(n), sr, 'low', 90, 0.9, true), 0.5), 0.14);
  },
  sand(sr) {
    const n = sr * 4, o = new Float32Array(n); for (let k = 0; k < 26000; k++) tick(o, sr, rnd() * 4, Math.pow(rnd(), 4), pick(0.0002, 0.0009));
    const h = filter(filter(o, sr, 'high', 1700, 0.7, true), sr, 'low', 9500, 0.6, true); return level(mix(h, filter(noise(n), sr, 'band', 3400, 0.5, true), 0.012), 0.10);
  },
  rubble(sr) {
    const o = new Float32Array(sr * 5);
    for (let k = 0; k < 420; k++) { const t = rnd() * 5, f = logPick(350, 2600), a = Math.pow(rnd(), 3); for (const [r, g] of [[1, 1], [1.72, 0.6], [2.61, 0.35]]) mode(o, sr, t, f * r, a * g, pick(110, 260), true); tick(o, sr, t, a * 1.2, 0.002); }
    return level(o, 0.11);
  },
  snow(sr) {
    const o = new Float32Array(sr * 4); for (let k = 0; k < 900; k++) { const t = rnd() * 4, a = Math.pow(rnd(), 2); for (let j = 0; j < 7; j++) tick(o, sr, (t + j * pick(0.001, 0.004)) % 4, a * pick(0.3, 1), pick(0.0006, 0.002)); }
    return level(filter(filter(o, sr, 'band', 1500, 0.7, true), sr, 'low', 3600, 0.7, true), 0.10);
  },
  crackle(sr) {
    const o = new Float32Array(sr * 6); let t = 0;
    while (t < 6) { t += -Math.log(rnd()) * 0.06; const c = 1 + Math.floor(rnd() * rnd() * 7), a = Math.pow(rnd(), 3); for (let j = 0; j < c; j++) { const s = (t + j * pick(0.002, 0.02)) % 6; tick(o, sr, s, a * pick(0.4, 1), pick(0.0004, 0.003)); mode(o, sr, s, logPick(700, 5200), a * 0.35, pick(250, 700), true); } }
    return level(o, 0.07);
  },
  roar(sr) {
    const n = sr * 6, o = filter(filter(noise(n), sr, 'low', 330, 0.6, true), sr, 'low', 700, 0.6, true), slow = level(filter(noise(n), sr, 'low', 5, 0.7, true), 0.5);
    for (let i = 0; i < n; i++) o[i] *= 0.7 + 0.6 * slow[i]; return level(o, 0.14);
  },
  steam(sr) {
    const n = sr * 4, o = filter(noise(n), sr, 'high', 3600, 0.7, true), f = filter(noise(n), sr, 'low', 28, 0.7, true); level(f, 0.4); for (let i = 0; i < n; i++) o[i] *= 0.75 + 0.7 * f[i];
    const b = new Float32Array(n); for (let k = 0; k < 520; k++) bubble(b, sr, rnd() * 4, logPick(350, 1500), Math.pow(rnd(), 2), 0.1); level(b, 0.1); level(o, 0.1); return level(mix(o, b, 0.8), 0.09);
  },
  fizz(sr) { const n = sr * 3, o = new Float32Array(n); for (let k = 0; k < 6500; k++) bubble(o, sr, rnd() * 3, logPick(2600, 9500), Math.pow(rnd(), 3), 0.02); return level(o, 0.07); },
  wind(sr) {
    const n = sr * 8, a = filter(noise(n), sr, 'band', 420, 0.9, true), b = filter(noise(n), sr, 'band', 1100, 1.4, true), s1 = level(filter(noise(n), sr, 'low', 0.7, 0.7, true), 0.45), s2 = level(filter(noise(n), sr, 'low', 1.3, 0.7, true), 0.45), o = new Float32Array(n);
    level(a, 0.2); level(b, 0.2); for (let i = 0; i < n; i++) o[i] = a[i] * (0.75 + 0.5 * s1[i]) + b[i] * 0.35 * (0.6 + 0.8 * s2[i]); return level(o, 0.13);
  },
  fan(sr) {
    const n = sr * 2, o = new Float32Array(n); for (let h = 1; h < 9; h++) for (let i = 0; i < n; i++) o[i] += (Math.sin((TAU * 58 * h * i) / sr + h * h) / (h * h)) * (h % 3 ? 0.5 : 1);
    level(o, 0.12); return level(mix(o, filter(noise(n), sr, 'band', 700, 0.5, true), 0.35), 0.10);
  },
  flame(sr) { const n = sr * 3, o = filter(filter(noise(n), sr, 'band', 1500, 0.35, true), sr, 'low', 5200, 0.6, true), s = level(filter(noise(n), sr, 'low', 14, 0.7, true), 0.4); for (let i = 0; i < n; i++) o[i] *= 0.8 + 0.5 * s[i]; return level(o, 0.10); },
};

// Struck bodies: [frequency ratio, loudness, damping ratio]
const strike = (sr, sec, base, modes, damp, click) => { const o = new Float32Array(Math.floor(sr * sec)); for (const [r, a, d] of modes) mode(o, sr, 0, base * r * pick(0.97, 1.03), a, damp * d); tick(o, sr, 0, click, 0.003); return o; };
const HITS = {
  stone: [5, (sr) => peak(mix(strike(sr, 0.35, logPick(170, 300), [[1, 1, 1], [2.3, 0.6, 1.5], [3.9, 0.45, 2], [6.8, 0.3, 3], [9.7, 0.18, 4]], 34, 0.9), filter(burst(Math.floor(sr * 0.35), sr, 45), sr, 'low', 260, 0.8), 1.6))],
  wood: [5, (sr) => peak(strike(sr, 0.4, logPick(190, 380), [[1, 1, 1], [2.57, 0.55, 1.4], [4.1, 0.35, 2], [6.2, 0.2, 2.6]], 30, 0.5))],
  metal: [5, (sr) => peak(strike(sr, 2.6, logPick(260, 520), [[1, 0.8, 1], [2.76, 1, 1.3], [5.4, 0.8, 2.2], [8.93, 0.5, 4], [13.3, 0.35, 7], [2.81, 0.5, 1.4]], 2.2, 0.8))],
  glass: [5, (sr) => peak(strike(sr, 0.6, logPick(2100, 4200), [[1, 1, 1], [1.53, 0.7, 1.2], [2.32, 0.5, 1.7], [3.1, 0.3, 2.4]], 16, 0.3))],
  soft: [4, (sr) => { const n = Math.floor(sr * 0.4), o = new Float32Array(n), f0 = pick(75, 120); let ph = 0; for (let i = 0; i < n; i++) { const t = i / sr; ph += (TAU * f0 * (1 + 0.9 * Math.exp(-t * 28))) / sr; o[i] = Math.sin(ph) * Math.exp(-t * 15) * Math.min(1, i / 60); } return peak(mix(o, filter(burst(n, sr, 70), sr, 'low', 800, 0.7), 0.5)); }],
  crackStone: [4, (sr) => { const n = Math.floor(sr * 0.9), o = mix(new Float32Array(n), filter(burst(n, sr, 28), sr, 'low', 1500, 0.8), 1.2); mix(o, burst(n, sr, 260), 0.8); for (let k = 0; k < 26; k++) { const t = Math.pow(rnd(), 2) * 0.55; mode(o, sr, t, logPick(300, 2400), 0.35 * Math.exp(-t * 4) * rnd(), pick(90, 220)); } return peak(o); }],
  crackGlass: [4, (sr) => { const n = Math.floor(sr * 1.5), o = mix(new Float32Array(n), filter(burst(n, sr, 40), sr, 'high', 2600, 0.7), 0.9); for (let k = 0; k < 60; k++) { const t = Math.pow(rnd(), 2) * 0.9, f = logPick(1900, 9500), a = 0.4 * Math.exp(-t * 3) * rnd(); mode(o, sr, t, f, a, pick(14, 60)); mode(o, sr, t, f * 1.51, a * 0.5, pick(20, 80)); } return peak(o); }],
  crackWood: [5, (sr) => { const n = Math.floor(sr * 0.7), o = new Float32Array(n); let t = 0; for (let k = 0; k < 9; k++) { const a = k ? 0.6 * rnd() : 1; tick(o, sr, t, a, 0.004); for (const r of [1, 2.3, 3.7]) mode(o, sr, t, logPick(320, 700) * r, a * 0.5 / r, pick(50, 110)); t += pick(0.008, 0.06); } return peak(o); }],
  creak: [4, (sr) => { const n = Math.floor(sr * 0.75), o = new Float32Array(n), f1 = pick(300, 520); let t = 0.01; while (t < 0.6) { const a = Math.sin((Math.PI * t) / 0.62) * pick(0.6, 1); for (const r of [1, 2.1, 3.4]) mode(o, sr, t, f1 * r, a / r, 95); t += 1 / (38 + 70 * Math.sin((Math.PI * t) / 0.7)) * pick(0.85, 1.15); } return peak(o); }],
  puff: [3, (sr) => { const n = Math.floor(sr * 0.6), w = filter(noise(n), sr, 'low', (t) => 180 + 1500 * Math.exp(-t * 14), 0.7); for (let i = 0; i < n; i++) { const t = i / sr; w[i] *= Math.min(1, t / 0.012) * Math.exp(-t * 9); } return peak(w); }],
  boom: [3, (sr) => {
    const n = Math.floor(sr * 3.4), w = filter(filter(noise(n), sr, 'low', (t) => 70 + 5200 * Math.exp(-t * 9), 0.7), sr, 'low', (t) => 160 + 7000 * Math.exp(-t * 7), 0.7), o = new Float32Array(n), rum = level(filter(noise(n), sr, 'low', 85, 0.9), 0.3); let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / sr; ph += (TAU * (30 + 62 * Math.exp(-t * 7))) / sr; o[i] = w[i] * 2.6 * Math.min(1, t / 0.002) * Math.exp(-t * 3.4) + Math.sin(ph) * 0.9 * Math.min(1, t / 0.004) * Math.exp(-t * 3.6) + rum[i] * 0.9 * Math.min(1, t / 0.08) * Math.exp(-t * 1.5); }
    peak(o, 2.2); for (let i = 0; i < n; i++) o[i] = Math.tanh(o[i]); return peak(o, 0.95);
  }],
};

// ---- water ----
// Running water is mostly noise whose colour flickers: each band swells and fades at random on its own, faster for higher bands.
function burble(sr, sec, bands, depth) {
  const n = Math.floor(sr * sec), out = new Float32Array(n);
  for (const [f, gain, rate, q = 1.6] of bands) {
    const x = level(filter(noise(n), sr, 'band', f, q, true), 0.2), e = level(filter(noise(n), sr, 'low', rate, 0.6, true), 0.5);
    for (let i = 0; i < n; i++) out[i] += gain * x[i] * Math.exp(depth * 2.2 * e[i] - depth);
  }
  return out;
}
const bubbles = (sr, sec, count, lo, hi, rise = [0.02, 0.1], curve = 2) => { const o = new Float32Array(Math.floor(sr * sec)); for (let k = 0; k < count; k++) bubble(o, sr, rnd() * sec, logPick(lo, hi), Math.pow(rnd(), curve), pick(...rise)); return o; };
const plop = (sr, sec, lo, hi, rise, soft) => { const o = new Float32Array(Math.floor(sr * sec)); bubble(o, sr, 0.004, logPick(lo, hi), 1, pick(...rise)); return peak(soft ? filter(o, sr, 'low', soft, 0.6) : o); };
// A splash: a slap that darkens as it dies, then droplets and bubbles falling back in.
function splash(sr, { sec, from, to, attack, decay, q = 0.45, count, lo, hi, amount, late = 1.6 }) {
  const n = Math.floor(sr * sec), w = filter(noise(n), sr, 'band', (t) => to + (from - to) * Math.exp(-t * 6), q), e = level(filter(noise(n), sr, 'low', 22, 0.6), 0.35), o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / sr; o[i] = w[i] * Math.min(1, t / attack) * Math.exp(-t * decay) * (1 + 0.8 * e[i]); }
  peak(o, 0.7); for (let k = 0; k < count; k++) { const t = Math.pow(rnd(), late) * sec * 0.75; bubble(o, sr, t, logPick(lo, hi), amount * Math.exp((-1.6 * t) / sec) * rnd(), pick(0.02, 0.12)); } return peak(o);
}
// Each set has two loops (a little water moving, a lot of water moving) and two single sounds.
export const WATER = {
  brook: {
    trickle: (sr) => level(mix(filter(burble(sr, 6, [[420, 0.5, 6], [760, 1, 9], [1250, 0.8, 13], [2100, 0.4, 19], [3400, 0.14, 26]], 0.9), sr, 'low', 4200, 0.6, true), level(bubbles(sr, 6, 130, 380, 1300, [0, 0.05]), 0.1), 0.55), 0.09),
    rush: (sr) => level(burble(sr, 6, [[190, 0.7, 4], [360, 1, 6], [680, 1, 9], [1200, 0.65, 13], [2200, 0.32, 18], [4200, 0.10, 26]], 0.5), 0.13),
    splash: (sr) => splash(sr, { sec: 1.3, from: 1700, to: 420, attack: 0.018, decay: 5, count: 45, lo: 300, hi: 1100, amount: 0.16 }),
    drop: (sr) => plop(sr, 0.3, 420, 950, [0.02, 0.09], 2200),
  },
  deep: {
    trickle: (sr) => level(mix(filter(burble(sr, 6, [[130, 0.8, 4], [230, 1, 6], [390, 0.7, 8], [640, 0.25, 11]], 0.9), sr, 'low', 900, 0.6, true), level(bubbles(sr, 6, 60, 130, 420, [0.02, 0.12]), 0.1), 0.6), 0.10),
    rush: (sr) => level(filter(burble(sr, 7, [[75, 0.9, 2], [140, 1, 3], [260, 0.9, 5], [470, 0.45, 7], [850, 0.14, 10]], 0.55), sr, 'low', 1300, 0.6, true), 0.15),
    splash: (sr) => { const o = splash(sr, { sec: 1.6, from: 700, to: 150, attack: 0.03, decay: 3.6, count: 26, lo: 120, hi: 460, amount: 0.3 }); let ph = 0; for (let i = 0; i < o.length; i++) { const t = i / sr; ph += (TAU * (62 + 80 * Math.exp(-t * 16))) / sr; o[i] += 0.8 * Math.sin(ph) * Math.min(1, t / 0.008) * Math.exp(-t * 9); } return peak(o); },
    drop: (sr) => plop(sr, 0.45, 190, 420, [0.03, 0.14], 1200),
  },
  surf: {
    trickle: (sr) => { const n = sr * 6, o = filter(filter(noise(n), sr, 'high', 900, 0.6, true), sr, 'low', 5200, 0.6, true), e = level(filter(noise(n), sr, 'low', 3, 0.6, true), 0.5); for (let i = 0; i < n; i++) o[i] *= Math.exp(0.9 * e[i]); return level(o, 0.055); },
    rush: (sr) => { const n = sr * 8, o = level(filter(noise(n), sr, 'low', 700, 0.5, true), 0.12), hiss = level(filter(filter(noise(n), sr, 'high', 1200, 0.6, true), sr, 'low', 6500, 0.6, true), 0.12), e = level(filter(noise(n), sr, 'low', 0.6, 0.6, true), 0.5); for (let i = 0; i < n; i++) o[i] = o[i] * (1 + 0.5 * e[i]) + 0.45 * hiss[i] * Math.exp(1.1 * e[i]); return level(o, 0.13); },
    splash: (sr) => splash(sr, { sec: 1.9, from: 3200, to: 900, attack: 0.035, decay: 2.8, q: 0.3, count: 0, lo: 400, hi: 900, amount: 0 }),
    drop: (sr) => { const n = Math.floor(sr * 0.12), o = filter(burst(n, sr, 60), sr, 'band', logPick(1100, 2400), 0.8); return peak(o); },
  },
  drops: {
    trickle: (sr) => { const o = new Float32Array(sr * 7); for (let k = 0; k < 34; k++) { const t = rnd() * 7, f = logPick(520, 1900), a = pick(0.25, 1); bubble(o, sr, t, f, a, pick(0.05, 0.2)); if (rnd() < 0.5) bubble(o, sr, t + pick(0.05, 0.11), f * pick(1.1, 1.5), a * 0.45, pick(0.05, 0.2)); } return level(o, 0.05); },
    rush: (sr) => level(mix(level(burble(sr, 7, [[300, 1, 6], [560, 0.9, 9], [980, 0.4, 13]], 0.8), 0.07), level(bubbles(sr, 7, 260, 420, 2000, [0.04, 0.16], 1.6), 0.1), 0.9), 0.09),
    splash: (sr) => splash(sr, { sec: 1.2, from: 900, to: 350, attack: 0.02, decay: 8, count: 34, lo: 380, hi: 1900, amount: 0.5, late: 1.2 }),
    drop: (sr) => plop(sr, 0.35, 600, 1800, [0.08, 0.25], 0),
  },
  first: {
    trickle: (sr) => level(bubbles(sr, 5, 420, 520, 3800, [0.02, 0.14], 2.2), 0.09),
    rush: (sr) => { const n = sr * 5, o = level(bubbles(sr, 5, 2600, 300, 3200, [0, 0.06], 3), 0.12); return level(mix(mix(o, filter(noise(n), sr, 'band', 900, 0.4, true), 0.10), filter(noise(n), sr, 'high', 3800, 0.6, true), 0.018), 0.13); },
    splash: (sr) => {
      const n = Math.floor(sr * 1.3), o = new Float32Array(n), w = filter(noise(n), sr, 'band', (t) => 500 + 1900 * Math.exp(-t * 5), 0.45); for (let i = 0; i < n; i++) { const t = i / sr; o[i] = w[i] * Math.min(1, t / 0.025) * Math.exp(-t * 5); }
      peak(o, 0.6); for (let k = 0; k < 90; k++) { const t = Math.pow(rnd(), 1.6) * 0.95; bubble(o, sr, t, logPick(350, 2600), 0.22 * Math.exp(-t * 2) * rnd(), pick(0.02, 0.15)); } return peak(o);
    },
    drop: (sr) => { const o = new Float32Array(Math.floor(sr * 0.35)); bubble(o, sr, 0, logPick(480, 1500), 1, pick(0.08, 0.3)); if (rnd() < 0.6) bubble(o, sr, pick(0.02, 0.07), logPick(900, 2600), 0.5, 0.15); return peak(o); },
  },
};
export function buildWater(sr, name) { seed = 7; const w = WATER[name]; return { loops: { trickle: w.trickle(sr), rush: w.rush(sr) }, hits: { splash: Array.from({ length: 5 }, () => w.splash(sr)), drop: Array.from({ length: 8 }, () => w.drop(sr)) } }; }

// The echo of a small plaster-walled room: dense decaying noise that loses its treble first.
function room(sr) { const n = Math.floor(sr * 0.9); return [0, 1].map(() => { const x = noise(n); for (let i = 0; i < n; i++) x[i] *= Math.exp((-7.5 * i) / sr) * Math.min(1, i / (0.006 * sr)); return level(filter(filter(x, sr, 'low', (t) => 900 + 5200 * Math.exp(-t * 6), 0.6), sr, 'high', 140, 0.7), 0.05); }); }

// Yields between buffers so building them never stalls a frame for long.
export async function build(sr, pause = () => Promise.resolve()) {
  const loops = {}, hits = {};
  for (const [k, f] of Object.entries(LOOPS)) { loops[k] = f(sr); await pause(); }
  for (const [k, [n, f]] of Object.entries(HITS)) { hits[k] = []; for (let i = 0; i < n; i++) hits[k].push(f(sr)); await pause(); }
  return { loops, hits, room: room(sr) };
}

// Loaded as a worker, this file builds the whole set off the main thread.
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data: { sr, water } }) => { const r = water ? buildWater(sr, water) : await build(sr); self.postMessage(r, [...Object.values(r.loops), ...Object.values(r.hits).flat(), ...(r.room ?? [])].map((x) => x.buffer)); };
}
