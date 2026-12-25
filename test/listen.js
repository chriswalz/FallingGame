// Dev only. Runs scenes frame by frame and records what the simulation reports to the sound engine.
const yielded = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
export async function listen(scene, segments, { draw, at, ...input } = {}) {
  silt.state.recording = true; silt.setPaused(true); silt.loadScene(scene); if (draw) silt.sim.load(draw);
  const { sim } = silt, H = sim.H, out = []; sim.listening = true; sim.takeNoise();
  const p = at ? { x: at[0] * H, y: at[1] * H, px: at[0] * H, py: at[1] * H, r: 0.05 * H } : {};
  for (const frames of segments) {
    const seg = [];
    for (let f = 0; f < frames; f++) { await silt.advance(1, { ...p, ...input }, false); let n; for (let w = 0; w < 400 && !(n = sim.takeNoise()); w++) await yielded(); if (n) seg.push(n); }
    out.push(seg);
  }
  return out;
}
const NAMES = 'water grain rubble snow thick stone wood metal glass soft bStone bGlass bWood fire boil blast fizz creak'.split(' ');
export const summary = (segs) => segs.map((s) => NAMES.map((n, k) => { const v = s.map((a) => a[2 * k]), m = Math.max(...v); return m > 0 ? `${n} ${Math.round(v.reduce((a, b) => a + b, 0) / v.length)}/${Math.round(m)}` : ''; }).filter(Boolean).join(', '));

// Plays recorded noise through the real mixer without a speaker, and returns the finished audio.
export async function render(frames, opts = {}, water) {
  const { Sound } = await import('/src/sound.js'), sr = 44100, ctx = new OfflineAudioContext(2, Math.ceil((frames.length / 60 + 0.6) * sr), sr), s = new Sound(ctx, 0.56, water), names = {};
  await s.load(); const hit = s.hit.bind(s); s.hit = (n, l, x, t) => { names[n] = (names[n] ?? 0) + 1; hit(n, l, x, t); };
  frames.forEach((n, k) => ctx.suspend(k / 60 + 0.001).then(() => { s.update(n, typeof opts === 'function' ? opts(k) : opts); ctx.resume(); }));
  const audio = await ctx.startRendering(); return { audio, names };
}
export async function preview(water) {                     // the "Play water sound" button, without a speaker
  const { Sound } = await import('/src/sound.js'), ctx = new OfflineAudioContext(2, 7 * 44100, 44100), s = new Sound(ctx, 0.56, water); await s.load(); s.sample(); return { audio: await ctx.startRendering(), names: {} };
}
export function meter({ audio, names }, step = 0.5) {
  const l = audio.getChannelData(0), r = audio.getChannelData(1), n = Math.floor(step * audio.sampleRate), db = []; let peak = 0, clip = 0;
  for (let i = 0; i + n <= l.length; i += n) { let s = 0; for (let k = i; k < i + n; k++) { s += (l[k] * l[k] + r[k] * r[k]) / 2; const a = Math.max(Math.abs(l[k]), Math.abs(r[k])); peak = Math.max(peak, a); if (a > 1) clip++; } db.push(Math.round(10 * Math.log10(s / n + 1e-9))); }
  return `${db.join(' ')} dB, peak ${peak.toFixed(2)}, clipped ${clip}, hits ${JSON.stringify(names)}`;
}
export function spectrogram(list) {                         // time across, 40 Hz to 16 kHz upwards on a log scale
  const c = document.createElement('canvas'), W = 600, H = 200, cols = 2; c.id = 'spec'; c.width = W * cols; c.height = H * Math.ceil(list.length / cols); const x = c.getContext('2d'), N = 2048; x.fillStyle = '#000'; x.fillRect(0, 0, c.width, c.height);
  list.forEach(([name, { audio }], j) => {
    const d = audio.getChannelData(0), img = x.createImageData(W - 4, H - 4);
    for (let u = 0; u < W - 4; u++) {
      const at = Math.floor((u / (W - 4)) * (d.length - N)), re = new Float32Array(N), im = new Float32Array(N);
      for (let i = 0; i < N; i++) { let k = 0; for (let b = 0; b < 11; b++) k |= ((i >> b) & 1) << (10 - b); re[k] = d[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); }
      for (let s = 2; s <= N; s *= 2) for (let i = 0; i < N; i += s) for (let k = 0; k < s / 2; k++) { const a = (-2 * Math.PI * k) / s, cr = Math.cos(a), ci = Math.sin(a), p = i + k, q = p + s / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr; re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; }
      for (let v = 0; v < H - 4; v++) { const f = 40 * Math.pow(400, 1 - v / (H - 4)), k = Math.max(1, Math.round((f * N) / audio.sampleRate)), m = Math.min(1, Math.max(0, (20 * Math.log10(Math.hypot(re[k], im[k]) / 200 + 1e-9) + 75) / 70)), o = 4 * (v * (W - 4) + u); img.data[o] = 255 * Math.min(1, m * 2); img.data[o + 1] = 255 * Math.max(0, m * 1.6 - 0.5); img.data[o + 2] = 255 * Math.max(0.12, Math.min(0.6, m) - Math.max(0, m - 0.6)); img.data[o + 3] = 255; }
    }
    const X = (j % cols) * W, Y = Math.floor(j / cols) * H; x.putImageData(img, X, Y); x.fillStyle = '#fff'; x.font = '15px sans-serif'; x.fillText(`${name}, ${audio.duration.toFixed(1)} s`, X + 8, Y + 18);
  });
  c.style.cssText = 'position:fixed;left:0;top:0;width:100vw;z-index:9'; document.getElementById('spec')?.remove(); document.body.append(c);
}
