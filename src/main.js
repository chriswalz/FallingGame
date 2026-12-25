import { initGPU } from './gpu.js';
import { Sim } from './sim.js';
import { Renderer } from './renderer.js';
import { MATERIALS, ID } from './materials.js';
import { SCENES } from './scenes.js';
import { DEVICES, DeviceLayer, MAX_DEVICES, art, pourable } from './devices.js';
import { Sound, WATERS } from './sound.js';
import { listSaves, putSave, dropSave } from './saves.js';

const $ = (id) => document.getElementById(id);
const canvas = $('view'), stage = $('stage'), ring = $('ring');

const QUALITY = {
  low: { name: 'Light', cells: 42000, substeps: 12, pixels: 1.1e6 },
  medium: { name: 'Standard', cells: 83000, substeps: 16, pixels: 2.1e6 },
  high: { name: 'Fine', cells: 150000, substeps: 22, pixels: 3.2e6 },
  ultra: { name: 'Ultra', cells: 240000, substeps: 28, pixels: 4.6e6 },
};
// tool codes match the T_* constants in shaders-sim.js
const TOOLS = [
  { id: 'torch', name: 'Torch', tool: 8, colors: ['#fff1c4', '#ff9a2e', '#7d1c06'], key: 't' },
  { id: 'heat', name: 'Heat ray', tool: 3, colors: ['#ffffff', '#ff6a3c', '#4c0f08'], key: 'h' },
  { id: 'chill', name: 'Chill', tool: 4, colors: ['#ffffff', '#8fd0ea', '#1f5a78'], key: 'c' },
  { id: 'grab', name: 'Grab', tool: 5, colors: ['#efe0cb', '#b18f68', '#5d432b'], key: 'g' },
  { id: 'wind', name: 'Wind', tool: 6, colors: ['#eef2ef', '#a9bbb8', '#5b6f70'], key: 'w' },
  { id: 'wall', name: 'Bedrock', tool: 7, colors: ['#8d8076', '#5c534c', '#2c2724'], key: 'b' },
  { id: 'erase', name: 'Erase', tool: 2, colors: ['#e9e4da', '#cfc8bb', '#b9b0a1'], key: 'e' },
];
const GROUPS = [
  { name: 'Powders', items: ['SAND', 'SOIL', 'SNOW', 'SEEDS', 'COAL', 'POWDER', 'THERMITE'] },
  { name: 'Liquids', items: ['WATER', 'OIL', 'LAVA', 'ACID', 'NITROGEN', 'MERCURY', 'WET_CONCRETE'] },
  { name: 'Solids', items: ['STONE', 'WOOD', 'GLASS', 'METAL', 'CONCRETE', 'ICE', 'WAX', 'RUBBER', 'GEL', 'C4'] },
  { name: 'Machines', items: DEVICES.map((d) => d.id) },
  { name: 'Tools', items: TOOLS.map((t) => t.id) },
];
const PAINT = GROUPS.slice(0, 3).flatMap((g) => g.items);
const POUR = { WATER: 0.4, OIL: 0.4, LAVA: 0.4, ACID: 0.4, NITROGEN: 0.4, MERCURY: 0.4, WET_CONCRETE: 0.4, SAND: 0.22, SOIL: 0.22, POWDER: 0.22, COAL: 0.2, THERMITE: 0.22, SEEDS: 0.03, SNOW: 0.3 };
const LIGHTS = { front: 'In front', top: 'Overhead', side: 'Follows the sun' };
const VIEWS = ['Natural', 'Heat', 'Structure'];
const VIEW_TIPS = ['', 'Blue is freezing, purple is warm, white is over 1,500 °C.', 'Green is well supported. Red is close to falling.'];
const SPEEDS = { 1: 'Normal', 0.5: 'Half', 0.25: 'Quarter', 0.1: 'Tenth' };

const store = { get(k, d) { try { return localStorage.getItem('silt.' + k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('silt.' + k, v); } catch { /* private mode */ } } };
const state = {
  light: LIGHTS[store.get('light')] ? store.get('light') : 'front', view: 0, gravity: 1, air: 20, speed: 1, pour: ID.WATER, sound: store.get('sound', '1') === '1', water: WATERS[store.get('water')] ? store.get('water') : 'brook', volume: Math.min(100, Math.max(0, +store.get('volume', 70) || 0)), saved: null, scene: 'quarry', hour: 16.2, quality: QUALITY[store.get('quality')] ? store.get('quality') : 'medium',
  brush: store.get('brush', 'SAND'), size: +store.get('size', 22), paused: false, single: false, scale: 1,
};
const pointer = { machine: null, x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, down: false, inside: false };

let device, sim, renderer, sound = null;
const layer = new DeviceLayer($('machines'));

function look() {
  const mode = state.light;
  const h = state.hour, e = Math.sin(((h - 6) / 12) * Math.PI), day = Math.min(1, Math.max(0, (e + 0.12) / 0.42));
  const a = Math.min(Math.max(((h - 6) / 12) * Math.PI, 0.3), Math.PI - 0.3), low = 1 - Math.min(1, Math.max(0, e) / 0.75);
  const sunUp = Math.min(1, Math.max(0, (e + 0.05) / 0.18));
  const mix = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);
  const sun = mix(mix([3.5, 3.2, 2.75], [4.3, 2.35, 1.05], low * low), [0, 0, 0], 1 - sunUp);
  const sky = mix([0.060, 0.082, 0.135], mix([0.86, 1.02, 1.22], [0.72, 0.60, 0.62], low), day);
  const night = sunUp <= 0;
  return { sunDir: mode !== 'side' ? [-0.10, -0.995] : night ? [0.42, -0.907] : [-Math.cos(a), -Math.sin(a)], front: mode === 'front' ? 1 : 0, view: state.view, gravity: state.gravity, air: state.air, sun: sun.map((v, i) => Math.max(v, (mode === 'side' ? [0.24, 0.31, 0.46] : [0.74, 0.76, 0.86])[i])), sky, day,
    exposure: (1.05 + (1 - day) * 0.75) * (mode === 'front' ? 1.15 : 1), res: renderer.res, probes: renderer.probes };
}

function layout(rebuild) {
  const q = QUALITY[state.quality], bw = stage.clientWidth, bh = stage.clientHeight;
  if (bw < 40 || bh < 40) return;
  if ((rebuild || !sim) && state.saved) {                    // a save keeps the grid it was made on
    const { W, H, substeps } = state.saved;
    sim?.destroy(); sim = new Sim(device, { W, H, substeps }); sim.restore(state.saved);
  } else if (rebuild || !sim) {
    const aspect = Math.min(2.6, Math.max(0.5, bw / bh)), H = Math.round(Math.sqrt(q.cells / aspect) / 8) * 8, W = Math.round((H * aspect) / 8) * 8;
    sim?.destroy(); sim = new Sim(device, { W, H, substeps: Math.round(q.substeps * Math.max(1, H / 260)) });
    sim.load(SCENES[state.scene].draw);
  }
  const a = sim.W / sim.H, w = Math.min(bw, bh * a), h = w / a, dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
  const px = Math.min(1, Math.sqrt(q.pixels / (w * h * dpr * dpr))) * dpr * state.scale;
  renderer.resize(sim, Math.round((w * px) / 2) * 2, Math.round((h * px) / 2) * 2);
}

function loadScene(id, saved = null) {
  if (id !== state.scene || saved !== state.saved) setWorld(saved ? saved.world : { gravity: 1, air: SCENES[id].air ?? 20, speed: 1, hour: SCENES[id].hour });
  state.scene = id; state.saved = saved; $('scene').value = saved ? '' : id;
  sim.undoStack.splice(0).flat().forEach((b) => b.destroy());
  layout(true);
}
function setWorld(w) {
  Object.assign(state, w);
  $('hour').value = state.hour; $('gravity').value = state.gravity; $('air').value = state.air; $('speed').value = state.speed; $('light').value = state.light;
  const m = Math.round(state.hour * 60) % 1440;
  $('clock').textContent = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  $('gravityOut').textContent = `${state.gravity.toFixed(1)} g`; $('airOut').textContent = `${state.air} °C`;
}

const brushCells = () => (0.6 + Math.pow(state.size / 100, 1.5) * 34) * (sim.H / 216);

const machineBrush = () => DEVICES.find((d) => d.id === state.brush);

function currentInput() {
  const t = TOOLS.find((x) => x.id === state.brush), p = pointer, active = p.down && !machineBrush();
  const mat = t || !active ? 0 : ID[state.brush];
  return { ...p, r: brushCells(), mat, tool: active ? (t ? t.tool : 1) : 0, hold: active && !t, power: t ? 1 : POUR[state.brush] ?? 1 };
}

// ---- frame loop ----
let thumb = null;                                            // runs right after a frame is drawn, while the canvas still holds it
let last = 0, acc = 0, ema = 16.7, slow = 0, fps = 0, shown = 0, gpuMs = 8, timing = false;
function frame(now) {
  requestAnimationFrame(frame);
  const ms = Math.min(100, now - last || 16.7); last = now;
  ema += (ms - ema) * 0.05; fps = 1000 / ema;
  const N = sim.substeps;
  acc = Math.min(acc + (ms / (1000 / 60)) * N * state.speed, N * 1.5);
  let n = Math.floor(acc + 0.25); acc -= n;
  if (state.paused) { n = state.single ? N : 0; acc = 0; state.single = false; }
  const k = Math.min(1, (ms / 1000) * 25), sec = Math.max(ms / 1000, 0.004);
  pointer.vx += ((pointer.x - pointer.px) / sec - pointer.vx) * k; pointer.vy += ((pointer.y - pointer.py) / sec - pointer.vy) * k;
  const enc = device.createCommandEncoder();
  sim.step(enc, n, currentInput(), look());
  renderer.draw(enc);
  device.queue.submit([enc.finish()]);
  sim.afterSubmit(); layer.draw(sim, canvas);
  playSound(ms);
  if (thumb) { thumb(canvas); thumb = null; }
  if (!timing) { timing = true; const t = performance.now(); device.queue.onSubmittedWorkDone().then(() => { gpuMs += (performance.now() - t - gpuMs) * 0.1; timing = false; }); }
  if (n > 0) { pointer.px = pointer.x; pointer.py = pointer.y; }

  // Trade resolution for frame rate when the GPU falls behind.
  slow = ema > 19 && gpuMs > 15 ? slow + 1 : 0;
  if (slow > 90 && state.scale > 0.55) { state.scale *= 0.85; slow = 0; ema = 16.7; layout(false); }
  if (now - shown > 250) {
    shown = now;
    $('stats').textContent = `${sim.alive.toLocaleString('en')} particles, ${Math.round(fps)} fps`;
    const { mat, temp } = sim.probe;
    const tip = machineBrush()?.hint ?? VIEW_TIPS[state.view];
    $('readout').textContent = pointer.inside && mat && !machineBrush() ? `${MATERIALS[mat].name}, ${temp} °C` : tip;
    $('machines').style.setProperty('--glow', (0.45 + 0.55 * look().day).toFixed(2));
  }
}

// ---- sound ----
// Browsers only allow audio after a click or key press, so the engine starts on the first one.
const audible = () => state.sound && state.volume > 0;
function wakeSound() {
  if (!audible()) return;
  if (!sound) { try { sound = new Sound(new AudioContext({ latencyHint: 'interactive' }), Math.pow(state.volume / 100, 1.6), state.water); sound.loading = sound.load().catch((e) => console.error(e)); } catch (e) { console.error(e); state.sound = false; showSound(); return; } }
  if (sound.ctx.state === 'suspended' && !document.hidden) sound.ctx.resume();
}
function showSound() { $('sound').setAttribute('aria-pressed', state.sound); $('volume').value = state.volume; $('volumeOut').textContent = `${state.volume}%`; }
function setSound(on, volume = state.volume) {
  state.sound = on; state.volume = volume; store.set('sound', on ? 1 : 0); store.set('volume', volume); showSound();
  if (sound) sound.volume = audible() ? Math.pow(volume / 100, 1.6) : 0;
  wakeSound();
}
// Choosing a water sound plays it, so the choices can be compared without waiting for a wave.
async function pickWater(id) {
  const fresh = id !== state.water; state.water = id; store.set('water', id); if (!audible()) setSound(true, state.volume || 70); wakeSound(); if (!sound) return;
  await sound.loading; if (state.water !== id) return; if (sound.water !== id || fresh) { if (!(await sound.setWater(id))) return; } sound.sample();
}
let gust = 0;
function playSound(ms) {
  if (state.recording) return;                             // test/listen.js is reading the noise itself
  sim.listening = !!sound?.ready && audible(); if (!sound?.ready) return;
  const using = (id) => pointer.down && state.brush === id, fans = sim.devices.filter((d) => d.kind === 3), x = pointer.x / sim.W, vs = sim.H / 216;
  gust += ((using('wind') ? Math.min(1, Math.hypot(pointer.vx, pointer.vy) / (420 * vs)) : 0) - gust) * Math.min(1, ms / 120);
  sound.update(sim.takeNoise(), { paused: state.paused, speed: state.speed, air: { wind: gust, windX: x, torch: using('torch') ? 1 : 0, torchX: x, fans: fans.length, fanX: fans.length ? fans.reduce((a, d) => a + d.x, 0) / fans.length / sim.W : 0.5 } });
}

// Steps the simulation without waiting for the display. Used for the startup benchmark and for testing from the console.
async function advance(frames, over = {}, render = true) {
  const input = { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, r: 5, mat: 0, tool: 0, hold: false, power: 1, ...over }, t = performance.now();
  for (let k = 0; k < frames; k++) {
    const enc = device.createCommandEncoder();
    sim.step(enc, sim.substeps, typeof over === 'function' ? { ...input, ...over(k) } : input, look());
    if (render || k === frames - 1) renderer.draw(enc);
    device.queue.submit([enc.finish()]); sim.afterSubmit();
    if (k % 8 === 7) await device.queue.onSubmittedWorkDone();
  }
  await device.queue.onSubmittedWorkDone();
  return (performance.now() - t) / frames;
}

// ---- input ----
function toCells(e) {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * sim.W - 0.5, ((e.clientY - r.top) / r.height) * sim.H - 0.5];
}
function drawRing(e) {
  if (e) { ring.dataset.x = e.clientX; ring.dataset.y = e.clientY; }
  const r = canvas.getBoundingClientRect(), s = stage.getBoundingClientRect(), d = (2 * brushCells() * r.width) / sim.W;
  ring.style.width = ring.style.height = `${d}px`;
  ring.style.transform = `translate(${ring.dataset.x - s.left - d / 2}px, ${ring.dataset.y - s.top - d / 2}px)`;
}
// Machines: press on empty space to place one and drag to aim it, or press on an existing one to move it.
function grabMachine() {
  const kind = machineBrush(), at = layer.hit(sim, pointer.x, pointer.y);
  if (at) { pointer.machine = { d: at, dx: at.x - pointer.x, dy: at.y - pointer.y, moved: false }; return; }
  if (sim.devices.length >= MAX_DEVICES) { note(`${MAX_DEVICES} machines is the limit. Erase one first.`); return; }
  const d = { kind: kind.kind, x: pointer.x, y: pointer.y, dx: kind.id === 'fan' ? 1 : 0, dy: kind.id === 'fan' ? 0 : 1, mat: state.pour };
  sim.devices.push(d); pointer.machine = { d, aim: kind.aims, dx: 0, dy: 0 };
}
function moveMachine() {
  const m = pointer.machine, { d } = m;
  if (m.aim) { const x = pointer.x - d.x, y = pointer.y - d.y, l = Math.hypot(x, y); if (l > sim.deviceRadius(d) * 0.6) { d.dx = x / l; d.dy = y / l; } return; }
  if (Math.hypot(pointer.x + m.dx - d.x, pointer.y + m.dy - d.y) > 0.5) m.moved = true;
  d.x = Math.min(sim.W - 5, Math.max(4, pointer.x + m.dx)); d.y = Math.min(sim.H - 5, Math.max(4, pointer.y + m.dy));
}
function dropMachine() {
  const m = pointer.machine; pointer.machine = null;
  if (m && m.moved === false && m.d.kind === DEVICES[0].kind) m.d.mat = state.pour;      // a plain click on a tap changes what it pours
}
function eraseMachines() { const r = brushCells(); sim.devices = sim.devices.filter((d) => Math.hypot(d.x - pointer.x, d.y - pointer.y) > r + sim.deviceRadius(d) * 0.5); }
function note(text) { $('readout').textContent = text; shown = performance.now() + 2500; }

canvas.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  canvas.setPointerCapture(e.pointerId); sim.snapshot();
  [pointer.x, pointer.y] = toCells(e); pointer.px = pointer.x; pointer.py = pointer.y; pointer.vx = pointer.vy = 0;
  pointer.down = pointer.inside = true; ring.hidden = !!machineBrush(); drawRing(e);
  if (machineBrush()) grabMachine(); else if (state.brush === 'erase') eraseMachines();
});
canvas.addEventListener('pointermove', (e) => {
  [pointer.x, pointer.y] = toCells(e); pointer.inside = true; ring.hidden = !!machineBrush(); drawRing(e);
  if (pointer.machine) moveMachine(); else if (pointer.down && state.brush === 'erase') eraseMachines();
});
const release = () => { if (pointer.down) { pointer.down = false; dropMachine(); sim.settle = 30; } };
for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(t, release);
canvas.addEventListener('pointerleave', () => { if (!pointer.down) { ring.hidden = true; pointer.inside = false; } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => { e.preventDefault(); setSize(state.size - Math.sign(e.deltaY) * Math.min(6, Math.abs(e.deltaY) * 0.12 + 0.4)); drawRing(); }, { passive: false });

function setSize(v) { state.size = Math.min(100, Math.max(1, v)); $('size').value = state.size; store.set('size', Math.round(state.size)); }
function setBrush(id) {
  state.brush = id; store.set('brush', id); if (pourable(ID[id])) state.pour = ID[id];
  showGroup(GROUPS.find((g) => g.items.includes(id))); canvas.style.cursor = machineBrush() ? 'copy' : 'none';
  for (const b of $('palette').querySelectorAll('button')) b.setAttribute('aria-pressed', b.dataset.id === id);
}
function setPaused(v) { state.paused = v; $('pause').setAttribute('aria-pressed', v); $('pause').textContent = v ? 'Play' : 'Pause'; stage.classList.toggle('paused', v); }

function swatch(c1, c2, kind) {
  const c = document.createElement('canvas'), w = (c.width = 64), h = (c.height = 34), x = c.getContext('2d');
  const css = (v) => (Array.isArray(v) ? `rgb(${v.map((k) => Math.round(255 * Math.pow(Math.min(1, k * 1.25), 1 / 2.2))).join(' ')})` : v);
  if (kind === 'grain') {
    x.fillStyle = css(c2); x.fillRect(0, 0, w, h);
    for (let i = 0; i < 900; i++) { x.fillStyle = css(c1.map((v, k) => v + (c2[k] - v) * Math.random())); x.beginPath(); x.arc(Math.random() * w, Math.random() * h, 1.5, 0, 7); x.fill(); }
  } else if (kind === 'liquid') {
    const g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, css(c1.map((v) => v * 1.7 + 0.12))); g.addColorStop(0.25, css(c1)); g.addColorStop(1, css(c2.map((v) => v * 0.5)));
    x.fillStyle = g; x.fillRect(0, 0, w, h);
  } else if (kind === 'wood') {
    x.fillStyle = css(c1); x.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 2) { x.strokeStyle = css(c2); x.globalAlpha = 0.2 + Math.random() * 0.6; x.beginPath(); for (let i = 0; i <= w; i += 4) x.lineTo(i, y + Math.sin(i * 0.08 + y * 0.1) * 2); x.stroke(); }
  } else if (kind === 'solid') {
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, css(c1.map((v) => v * 1.35))); g.addColorStop(0.45, css(c1)); g.addColorStop(0.5, css(c2)); g.addColorStop(1, css(c2.map((v) => v * 0.8)));
    x.fillStyle = g; x.fillRect(0, 0, w, h);
  } else {
    const g = x.createRadialGradient(w / 2, h / 2, 1, w / 2, h / 2, 36); kind.forEach((v, i) => g.addColorStop(i / 2.2, v)); x.fillStyle = g; x.fillRect(0, 0, w, h);
  }
  return c;
}

const swatches = {};
function chipArt(id) {
  const t = TOOLS.find((x) => x.id === id), d = DEVICES.find((x) => x.id === id);
  if (d) { const box = document.createElement('div'); box.innerHTML = art(d.kind, state.pour); return box.firstChild; }
  if (swatches[id]) return swatches[id];
  const m = t ? null : MATERIALS[ID[id]];
  return (swatches[id] = t ? swatch(0, 0, t.colors) : id === 'LAVA' ? swatch(0, 0, ['#ffe08a', '#f2590f', '#3a0d05'])
    : swatch(m.a, m.b, id === 'WOOD' ? 'wood' : m.cls === 3 ? 'liquid' : m.cls === 2 ? 'solid' : 'grain'));
}
let group = null;
function showGroup(g) {
  if (g === group && g.name !== 'Machines') return; group = g;
  for (const b of $('groups').children) b.setAttribute('aria-pressed', b.textContent === g.name);
  $('palette').replaceChildren(...g.items.map((id) => {
    const b = document.createElement('button'), named = [...TOOLS, ...DEVICES].find((x) => x.id === id);
    b.dataset.id = id; b.append(chipArt(id), id === 'POWDER' ? 'Powder' : named?.name ?? MATERIALS[ID[id]].name);
    b.setAttribute('aria-pressed', id === state.brush); b.addEventListener('click', () => setBrush(id)); return b;
  }));
}

// ---- saves ----
const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const says = (text) => { $('saveNote').textContent = text; };
async function showSaves() {
  let all = [];
  try { all = await listSaves(); says(all.length ? '' : 'Nothing saved yet. Saves stay in this browser.'); } catch { says('This browser is blocking storage on this page, so saves are unavailable.'); $('saveNow').disabled = true; }
  $('saveList').replaceChildren(...all.map((s) => {
    const li = document.createElement('li'), go = document.createElement('button'), del = document.createElement('button'), img = new Image();
    go.className = 'open'; img.src = s.image; img.alt = ''; go.append(img, `${s.name}, ${when(s.id)}`); del.textContent = 'Delete';
    go.addEventListener('click', () => loadScene(state.scene, s));
    del.addEventListener('click', async () => { if (del.textContent === 'Delete') { del.textContent = 'Sure?'; setTimeout(() => (del.textContent = 'Delete'), 2500); return; } await dropSave(s.id); showSaves(); });
    li.append(go, del); return li;
  }));
}
async function saveNow() {
  $('saveNow').disabled = true; says('Saving');
  try {
    const image = await new Promise((ok) => { thumb = (c) => { const t = document.createElement('canvas'); t.width = 360; t.height = Math.round((360 * c.height) / c.width); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); ok(t.toDataURL('image/jpeg', 0.8)); }; });
    const { gravity, air, speed, hour } = state;
    await putSave({ id: Date.now(), name: SCENES[state.scene].name, image, world: { gravity, air, speed, hour }, ...(await sim.save()) });
    await showSaves();
  } catch (e) { console.error(e); says('That didn’t save. The browser may be out of storage space.'); }
  $('saveNow').disabled = false;
}
function openPanel(id) {
  for (const [p, b] of [['world', 'worldBtn'], ['saves', 'savesBtn']]) { const on = p === id && $(p).hidden; $(p).hidden = !on; $(b).setAttribute('aria-expanded', on); }
  if (id === 'saves' && !$('saves').hidden) showSaves();
}

function buildUI() {
  for (const g of GROUPS) { const b = document.createElement('button'); b.textContent = g.name; b.addEventListener('click', () => showGroup(g)); $('groups').append(b); }
  VIEWS.forEach((v, i) => $('viewmode').add(new Option(v, i)));
  for (const [id, n] of Object.entries(LIGHTS)) $('light').add(new Option(n, id));
  for (const id of ['1', '0.5', '0.25', '0.1']) $('speed').add(new Option(SPEEDS[id], id));
  for (const [id, s] of Object.entries(SCENES)) $('scene').add(new Option(s.name, id));
  for (const [id, q] of Object.entries(QUALITY)) $('quality').add(new Option(q.name, id));
  $('quality').value = state.quality; setSize(state.size); setWorld({}); showSound();
  setBrush(PAINT.includes(state.brush) || [...TOOLS, ...DEVICES].some((t) => t.id === state.brush) ? state.brush : 'SAND');

  $('scene').addEventListener('change', (e) => loadScene(e.target.value));
  for (const id of ['hour', 'gravity', 'air', 'speed']) $(id).addEventListener('input', (e) => setWorld({ [id]: +e.target.value }));
  $('light').addEventListener('change', (e) => { setWorld({ light: e.target.value }); store.set('light', state.light); });
  $('normal').addEventListener('click', () => setWorld({ gravity: 1, air: 20, speed: 1, hour: SCENES[state.scene].hour }));
  $('viewmode').addEventListener('change', (e) => { state.view = +e.target.value; });
  for (const [id, [name]] of Object.entries(WATERS)) $('water').add(new Option(name, id)); $('water').value = state.water;
  $('water').addEventListener('change', (e) => pickWater(e.target.value)); $('playWater').addEventListener('click', () => pickWater(state.water));
  $('sound').addEventListener('click', () => setSound(!state.sound, state.sound || state.volume ? state.volume : 70));
  $('volume').addEventListener('input', (e) => setSound(true, +e.target.value));
  for (const t of ['pointerdown', 'keydown']) addEventListener(t, wakeSound, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) sound?.ctx.suspend(); else wakeSound(); });
  $('worldBtn').addEventListener('click', () => openPanel('world')); $('savesBtn').addEventListener('click', () => openPanel('saves')); $('saveNow').addEventListener('click', saveNow);
  $('size').addEventListener('input', (e) => setSize(+e.target.value));
  $('quality').addEventListener('change', (e) => { state.quality = e.target.value; state.scale = 1; store.set('quality', state.quality); layout(true); });
  $('pause').addEventListener('click', () => setPaused(!state.paused));
  $('step').addEventListener('click', () => { setPaused(true); state.single = true; });
  $('undo').addEventListener('click', () => sim.undo());
  $('reset').addEventListener('click', () => loadScene(state.scene, state.saved));
  addEventListener('keydown', (e) => {
    if (e.target.matches('select') || e.repeat && e.key === ' ') return;
    if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); sim.undo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tool = TOOLS.find((t) => t.key === e.key), n = '1234567890'.indexOf(e.key);
    if (e.key === ' ') { e.preventDefault(); setPaused(!state.paused); }
    else if (e.key === '.') { setPaused(true); state.single = true; }
    else if (e.key === 'r') loadScene(state.scene, state.saved);
    else if (e.key === 'm') setSound(!state.sound);
    else if (e.key === 'v') { state.view = (state.view + 1) % VIEWS.length; $('viewmode').value = state.view; }
    else if (e.key === 'Escape') openPanel(null);
    else if (e.key === '[') { setSize(state.size - 5); drawRing(); } else if (e.key === ']') { setSize(state.size + 5); drawRing(); }
    else if (tool) setBrush(tool.id); else if (group.items[n]) setBrush(group.items[n]);
  });
  let timer; new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => sim && layout(false), 120); }).observe(stage);
}

function fail(title, text) {
  const box = $('fail'), h = document.createElement('h2'), p = document.createElement('p');
  h.textContent = title; p.textContent = text; p.style.margin = 0; box.replaceChildren(h, p); box.hidden = false;
}

buildUI();
try {
  ({ device } = await initGPU());
  device.lost.then((i) => i.reason !== 'destroyed' && fail('The graphics device was reset', 'Reload the page to start again. A lower Detail setting may help if this repeats.'));
  renderer = new Renderer(device, canvas);
  layout(true);
  if (!store.get('quality')) {                               // first visit: pick the detail level this GPU can hold
    await advance(6);                                        // compiles the shaders, so it does not count
    const ms = Math.min(await advance(8), await advance(8), await advance(8));
    state.quality = ms < 5.5 ? 'high' : ms < 14 ? 'medium' : 'low'; $('quality').value = state.quality; layout(true);
  }
  Object.assign(window, { silt: { get sound() { return sound; }, advance, look, get sim() { return sim; }, renderer, state, pointer, loadScene, setBrush, setPaused, QUALITY } });   // handy in the console
  requestAnimationFrame(frame);
} catch (e) {
  console.error(e);
  fail('This browser can’t run the simulation', 'Silt computes its physics on the graphics card through WebGPU. Open it in a current version of Chrome, Edge or Safari with hardware acceleration switched on.');
}
