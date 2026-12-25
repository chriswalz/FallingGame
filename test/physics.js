// Dev only. Measures the simulation against textbook answers. Lengths in cells, unless noted.
const G = 1.48;                                                       // gravity in grid heights per second squared
export async function particles(sim) {
  const [a, b] = await Promise.all([sim.read(sim.pa), sim.read(sim.pb)]), A = new Float32Array(a), I = new Uint32Array(b), F = new Float32Array(b), out = [];
  for (let k = 0; k < sim.cap; k++) { const id = I[k * 8 + 5]; if (id & 255) { const r = I[k * 8 + 6]; out.push({ m: id & 255, x: A[k * 8], y: A[k * 8 + 1], vx: A[k * 8 + 2], vy: A[k * 8 + 3], anchor: !!(id & 256), broken: !!(id & 512), rx: (r & 65535) / 64, ry: (r >>> 16) / 64, b: F[k * 8] }); } }
  return out;
}
const mean = (l, f) => l.reduce((s, p) => s + f(p), 0) / Math.max(1, l.length), only = (l, m) => l.filter((p) => p.m === m);
export function rigid(l) {                                            // best-fit rotation and what is left over
  const cx = mean(l, (p) => p.x), cy = mean(l, (p) => p.y), qx = mean(l, (p) => p.rx), qy = mean(l, (p) => p.ry); let c = 0, s = 0;
  for (const p of l) { const X = p.rx - qx, Y = p.ry - qy, x = p.x - cx, y = p.y - cy; c += X * x + Y * y; s += X * y - Y * x; }
  const a = Math.atan2(s, c), C = Math.cos(a), S = Math.sin(a); let e = 0, worst = 0;
  for (const p of l) { const X = p.rx - qx, Y = p.ry - qy, d = Math.hypot(C * X - S * Y - p.x + cx, S * X + C * Y - p.y + cy); e += d * d; worst = Math.max(worst, d); }
  return { cx, cy, angle: a, rms: Math.sqrt(e / l.length), worst };
}
const top = (l, x0, x1) => { const y = l.filter((p) => p.x > x0 && p.x < x1).map((p) => p.y).sort((a, b) => a - b); return y[Math.floor(y.length * 0.01)]; };
// Surface height without bias: the nth particle from the top of a full column sits n / (4 * width) below the surface.
const surface = (l, x0, x1) => { const y = l.filter((p) => p.x > x0 && p.x < x1).map((p) => p.y).sort((a, b) => a - b), n = Math.min(y.length - 1, Math.round(4 * (x1 - x0) * 3)); return y.length ? y[n] - n / (4 * (x1 - x0)) : 1e9; };
// Area of water sitting inside a solid, in cells.
const overlap = (s, w) => { const c = new Map(), key = (p) => Math.round(p.y) * 4096 + Math.round(p.x); for (const p of s) c.set(key(p), (c.get(key(p)) ?? 0) + 1); return w.filter((p) => c.get(key(p)) >= 3).length / 4; };
const r2 = (v) => +v.toFixed(2);

export async function check(which) {
  const { ID } = await import('/src/materials.js'), out = {}; silt.state.recording = true; silt.setPaused(true); if (silt.state.scene !== 'empty') silt.loadScene('empty');
  const { sim } = silt, H = sim.H, W = sim.W, A = W / H, g = G * H, floor = ({ wall }) => wall((x, y) => y > 0.94), run = (n) => silt.advance(n, {}, false);
  const loose = async () => { const b = await sim.read(sim.pb), I = new Uint32Array(b); for (let k = 0; k < sim.cap; k++) I[k * 8 + 5] &= ~256; sim.device.queue.writeBuffer(sim.pb, 0, I); };
  let bad = null; sim.device.addEventListener('uncapturederror', (e) => { bad ??= e.error.message.slice(0, 400); });
  const tests = {
    async fall() {                                                    // a block and loose sand dropped side by side
      sim.load(({ fill }) => { fill(ID.STONE, (x, y) => x > 0.3 && x < 0.4 && y > 0.1 && y < 0.2); fill(ID.SAND, (x, y) => x > 0.7 && x < 0.8 && y > 0.1 && y < 0.2); fill(ID.WATER, (x, y) => x > 1.1 && x < 1.2 && y > 0.1 && y < 0.2); }); await loose();
      const p0 = await particles(sim); await run(40); const p1 = await particles(sim), want = 0.5 * g * (40 / 60) ** 2;
      return { want: r2(want), stone: r2(mean(only(p1, 3), (p) => p.y) - mean(only(p0, 3), (p) => p.y)), sand: r2(mean(only(p1, 1), (p) => p.y) - mean(only(p0, 1), (p) => p.y)), water: r2(mean(only(p1, 2), (p) => p.y) - mean(only(p0, 2), (p) => p.y)) };
    },
    async spin() {                                                    // weightless block given a spin: angular speed and shape should hold
      sim.load(({ fill }) => fill(ID.STONE, (x, y) => x > 0.8 && x < 1.1 && y > 0.45 && y < 0.55)); await loose(); sim.settle = 0;
      const a = new Float32Array(await sim.read(sim.pa)), I = new Uint32Array(await sim.read(sim.pb)), w = 5; let n = 0, cx = 0, cy = 0;
      for (let k = 0; k < sim.cap; k++) if (I[k * 8 + 5] & 255) { cx += a[k * 8]; cy += a[k * 8 + 1]; n++; } cx /= n; cy /= n;
      for (let k = 0; k < sim.cap; k++) if (I[k * 8 + 5] & 255) { a[k * 8 + 2] = -w * (a[k * 8 + 1] - cy); a[k * 8 + 3] = w * (a[k * 8] - cx); a[k * 8 + 5] = 2.6 * 0.25 * w; a[k * 8 + 6] = -2.6 * 0.25 * w; }
      sim.device.queue.writeBuffer(sim.pa, 0, a); silt.state.gravity = 0; await run(1); let l = await particles(sim); const s0 = rigid(l); await run(60); l = await particles(sim); const s1 = rigid(l); silt.state.gravity = 1;
      let d = s1.angle - s0.angle; while (d < 0) d += 2 * Math.PI; return { wantTurn: r2(w), turn: r2(d), rms: r2(s1.rms), broken: l.filter((p) => p.broken).length, drift: r2(Math.hypot(s1.cx - s0.cx, s1.cy - s0.cy)) };
    },
    async roll() {                                                    // blocks tumbling down a slope keep their edges: a block should stay one piece
      sim.load((o) => { o.wall((x, y) => y > 0.94 - 0.5 * Math.max(0, 0.6 - x)); o.fill(ID.STONE, (x, y) => { const c = Math.cos(0.2), s = Math.sin(0.2), X = (x - 0.18) * c + (y - 0.3) * s, Y = -(x - 0.18) * s + (y - 0.3) * c; return Math.abs(X) < 0.07 && Math.abs(Y) < 0.07; }); o.fill(ID.STONE, (x, y) => Math.hypot(x - 0.35, y - 0.15) < 0.06); });
      const res = []; for (const n of [80, 30, 60, 200]) { await run(n); const l = await particles(sim), P = new Uint32Array(await sim.read(sim.piece)), c = {}; for (let k = 0; k < P.length; k += 2) if (P[k]) c[P[k]] = (c[P[k]] ?? 0) + 1; res.push(`pieces ${Object.values(c).sort((a, b) => b - a).slice(0, 5)}, broken ${r2(100 * mean(l, (p) => p.broken))}%, fixed ${r2(100 * mean(l, (p) => p.anchor))}%`); } return res;
    },
    async freeze() {                                                  // a pool in deep cold should become one sheet of ice, not grains
      sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > 0.8); }); const was = silt.state.air; silt.state.air = -60; const res = []; for (let k = 0; k < 3; k++) { await run(300); const l = await particles(sim), i = only(l, 8); res.push(`ice ${r2(100 * i.length / l.length)}%, of it broken ${r2(100 * mean(i, (p) => p.broken))}%, fixed ${r2(100 * mean(i, (p) => p.anchor))}%`); } silt.state.air = was; return res;
    },
    async drop() {                                                    // tilted beam lands on its corner
      const c = Math.cos(0.5), s = Math.sin(0.5); sim.load((o) => { floor(o); o.fill(ID.WOOD, (x, y) => { const X = (x - 1) * c + (y - 0.6) * s, Y = -(x - 1) * s + (y - 0.6) * c; return Math.abs(X) < 0.22 && Math.abs(Y) < 0.045; }); });
      const res = {}; for (const [n, k] of [[30, 'hit'], [30, 'after'], [200, 'rest']]) { await run(n); const l = only(await particles(sim), 4), u = l.filter((p) => !p.broken), r = rigid(u); res[k] = { rms: r2(r.rms), worst: r2(r.worst), brokenPct: r2(100 * (1 - u.length / l.length)), deg: r2(r.angle * 57.3) }; } return res;
    },
    async float() {                                                   // floating depth equals the density ratio
      sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > 0.5 && !(x > 0.6 && x < 0.9 && y < 0.62) && !(x > 1.3 && x < 1.6 && y < 0.62), null, { temp: 1 }); o.fill(ID.WOOD, (x, y) => x > 0.6 && x < 0.9 && y > 0.45 && y < 0.6); o.fill(ID.ICE, (x, y) => x > 1.3 && x < 1.6 && y > 0.45 && y < 0.6, null, { temp: -1 }); }); const air = silt.state.air; silt.state.air = 0;     // near freezing, so nothing melts
      await run(700); silt.state.air = air; const l = await particles(sim), { MATERIALS } = await import('/src/materials.js'), res = {};
      for (const [n, m] of [['wood', 4], ['ice', 8]]) { const s = only(l, m), w = only(l, 2), cx = mean(s, (p) => p.x), level = (surface(w, cx - 0.3 * H, cx - 0.2 * H) + surface(w, cx + 0.2 * H, cx + 0.3 * H)) / 2, onTop = w.filter((p) => Math.abs(p.x - cx) < 0.12 * H && p.y < mean(s, (q) => q.y)).length; res[n] = { want: MATERIALS[m].rho, under: r2(s.filter((p) => p.y > level).length / s.length), rms: r2(rigid(s).rms), waterOnTop: r2(onTop / s.length), cellsLow: r2((s.filter((p) => p.y > level).length / s.length - MATERIALS[m].rho) * 0.15 * H), overlap: r2(overlap(s, w) / (0.3 * H)) }; } return res;
    },
    async hover() {                                                   // a block exactly as dense as water, let go under water, should neither rise nor sink (speeds in cells per second, + is down)
      const res = {}, { MATERIALS, packMaterials } = await import('/src/materials.js'), rho = MATERIALS[4].rho; MATERIALS[4].rho = 1; sim.device.queue.writeBuffer(sim.mats, 0, packMaterials());
      for (const [name, w, h] of [['wide thin', 0.3, 0.06], ['wide thick', 0.3, 0.22], ['square', 0.12, 0.12], ['tall', 0.07, 0.3]]) {
        const box = (x, y) => Math.abs(x - 1) < w / 2 && Math.abs(y - 0.68) < h / 2; sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > 0.45 && !box(x, y)); o.fill(ID.WOOD, box); }); await loose(); sim.settle = 0; const y = [], c = async () => mean(only(await particles(sim), 4), (p) => p.y);
        await run(30); y.push(await c()); for (let k = 0; k < 3; k++) { await run(20); y.push(await c()); } res[name] = `${r2((y[3] - y[0]) / 1)} (moved ${y.slice(1).map((v, k) => r2(v - y[k]))})`;
      }
      MATERIALS[4].rho = rho; sim.device.queue.writeBuffer(sim.mats, 0, packMaterials()); return res;
    },
    async sizes() {                                                   // blocks of several sizes: cells too low (+) or too high (-), averaged over four seconds of bobbing once it has had time to drain, with the range seen
      const res = {}, air = silt.state.air; silt.state.air = 0;
      for (const [name, m, rho, h, from] of (window.quick ? (a) => a.filter((r) => window.quick.includes(r[0])) : (a) => a)([['wood 6%', 'WOOD', 0.62, 0.06, 0.42], ['wood 15%', 'WOOD', 0.62, 0.15, 0.42], ['wood 22%', 'WOOD', 0.62, 0.22, 0.42], ['ice 6%', 'ICE', 0.92, 0.06, 0.42], ['ice 15%', 'ICE', 0.92, 0.15, 0.42], ['ice 22%', 'ICE', 0.92, 0.22, 0.42], ['wood from below', 'WOOD', 0.62, 0.12, 0.7]])) {
        const box = (x, y) => Math.abs(x - 1) < 0.17 && y > from && y < from + h; sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > 0.4 && !box(x, y), null, { temp: 1 }); o.fill(ID[m], box, null, { temp: -1 }); }); await loose(); sim.settle = 0;
        await run(window.settle ?? 420); const low = []; let deg = 0, wetIn = 0;
        for (let k = 0; k < 12; k++) { await run(20); const l = await particles(sim), s = only(l, ID[m]), w = only(l, 2), cx = mean(s, (p) => p.x), level = (surface(w, cx - 0.35 * H, cx - 0.25 * H) + surface(w, cx + 0.25 * H, cx + 0.35 * H)) / 2; low.push((s.filter((p) => p.y > level).length / s.length - rho) * h * H); deg = rigid(s).angle * 57.3; wetIn = overlap(s, w) / (0.34 * H); }
        res[name] = `${r2(low.reduce((a, b) => a + b) / low.length)} (${r2(Math.min(...low))} to ${r2(Math.max(...low))}), tilt ${r2(deg)}, water inside ${r2(wetIn)}`;
      }
      silt.state.air = air; return res;
    },
    async level() {                                                   // water keeps its volume and connected columns share a level
      sim.load((o) => { floor(o); o.wall((x, y) => Math.abs(x - 1) < 0.02 && y > 0.1 && y < 0.88); o.fill(ID.WATER, (x, y) => x < 0.98 && y > 0.25 && y < 0.94); }); const n0 = only(await particles(sim), 2).length;
      await run(1300); const l = only(await particles(sim), 2), a = surface(l, 0.3 * H, 0.7 * H), b = surface(l, 1.3 * H, 1.7 * H), area = l.length / 4, floorY = 0.94 * H, width = W - 8 - 0.04 * H;
      return { left: r2(floorY - a), right: r2(floorY - b), want: r2(area / width), lostPct: r2(100 * (1 - l.length / n0)), speed: r2(mean(l, (p) => Math.hypot(p.vx, p.vy))) };
    },
    async squash() {                                                  // still water: density at three depths should all be 1, and the surface where the volume puts it
      sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > 0.45); }); const p0 = await particles(sim), n0 = p0.length, s0 = surface(p0, 0.3 * H, 1.6 * H), box = (l, a, b) => l.filter((p) => p.x > 0.3 * H && p.x < 1.3 * H && p.y > a * H && p.y < b * H), d0 = r2(box(p0, 0.6, 0.9).length / (4 * H * 0.3 * H)); await run(500); const l = await particles(sim), s = surface(l, 0.3 * H, 1.6 * H);
      const at = (a, b) => r2(box(l, a, b).length / (4 * H * (b - a) * H)), bands = [[0.5, 0.6], [0.65, 0.75], [0.82, 0.92]]; return { atStart: d0, density: bands.map(([a, b]) => at(a, b)), tracked: bands.map(([a, b]) => r2(1 / mean(box(l, a, b), (p) => p.b))), topAt: [r2(s0 / H), r2(s / H)], sankPct: r2(100 * (s - s0) / (0.49 * H)), speed: r2(mean(l, (p) => Math.hypot(p.vx, p.vy))), lost: n0 - l.length };
    },
    async calm() {                                                    // how quickly sloshing water comes to rest, and whether what is left is a wave or jitter
      sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => y > (x < 1 ? 0.45 : 0.6)); }); const res = [];
      for (let k = 0; k < 6; k++) { await run(200); const l = await particles(sim), cell = new Map(); for (const p of l) { const q = Math.floor(p.x / 6) * 1000 + Math.floor(p.y / 6), c = cell.get(q) ?? [0, 0, 0, 0]; c[0]++; c[1] += p.vx; c[2] += p.vy; c[3] += p.vx ** 2 + p.vy ** 2; cell.set(q, c); }
        let all = 0, flow = 0; for (const c of cell.values()) { all += c[3]; flow += (c[1] ** 2 + c[2] ** 2) / c[0]; } res.push(`${((k + 1) * 200 / 60).toFixed(0)}s flow ${r2(Math.sqrt(flow / l.length))} jitter ${r2(Math.sqrt((all - flow) / l.length))}`); }
      return res;
    },
    async pile() {                                                    // slope of a settled heap
      sim.load(floor); await silt.advance(900, { tool: 1, mat: ID.SAND, power: 0.05, x: H, px: H, y: 0.45 * H, py: 0.45 * H, r: 0.02 * H }, false); await run(200); const l = only(await particles(sim), 1), h = []; for (let k = 1; k < 12; k++) h.push([k * 0.05 * H, 0.94 * H - top(l, (1 + k * 0.05 - 0.02) * H, (1 + k * 0.05 + 0.02) * H)]);
      const u = h.filter((p) => p[1] > 6); return { deg: r2(Math.atan((u[0][1] - u.at(-1)[1]) / (u.at(-1)[0] - u[0][0])) * 57.3), want: '30 to 34', speed: r2(mean(l, (p) => Math.hypot(p.vx, p.vy))) };
    },
    async sunk() {                                                    // a sand column under water slumps into a cone, as it does in air
      const res = {}; for (const wet of [0, 1]) { sim.load((o) => { floor(o); if (wet) o.fill(ID.WATER, (x, y) => y > 0.5 && Math.abs(x - 1) > 0.15); o.fill(ID.SAND, (x, y) => Math.abs(x - 1) < 0.15 && y > 0.54); });
        await run(600); const l = only(await particles(sim), 1), at = (d) => 0.94 * H - top(l, (1 + d - 0.02) * H, (1 + d + 0.02) * H); let d = 0.1; while (at(d + 0.05) > 6) d += 0.05; res[wet ? 'water' : 'air'] = `${r2(Math.atan((at(0.05) - at(d)) / (d - 0.05) / H) * 57.3)} deg, height ${r2(at(0) / H)}, reach ${r2(d)}`; } return res;
    },
    async slope() {                                                   // a heap built at 30 degrees should stay put
      sim.load((o) => { floor(o); o.fill(ID.SAND, (x, y) => y > 0.94 - Math.max(0, 0.32 - Math.abs(x - 0.95) * 0.577)); }); const res = [], T = Math.tan;
      for (const n of [60, 180, 360]) { await run(n); const l = await particles(sim), at = (d) => 0.94 * H - top(l, (0.95 + d - 0.02) * H, (0.95 + d + 0.02) * H); const deep = l.filter((p) => p.y > 0.85 * H && Math.abs(p.x - 0.95 * H) < 0.2 * H); res.push(`deep ${r2(mean(deep, (p) => Math.hypot(p.vx, p.vy)))}, ${r2(Math.atan((at(0.08) - at(0.4)) / 0.32 / H) * 57.3)} deg, speed ${r2(mean(l, (p) => Math.hypot(p.vx, p.vy)))}`); } return res;
    },
    async dam() {                                                     // front speed of a collapsing column: between 1.2 and 2 times sqrt(g h)
      sim.load((o) => { floor(o); o.fill(ID.WATER, (x, y) => x < 0.4 && y > 0.54 && y < 0.94); }); const at = async () => Math.max(...only(await particles(sim), 2).map((p) => p.x).sort((a, b) => a - b).slice(0, -20)); await run(24); const a = await at(); await run(18); const b = await at();
      return { ratio: r2((b - a) / 0.3 / Math.sqrt(g * 0.4 * H)), want: '1.2 to 2' };
    },
    async bounce() { sim.load((o) => { floor(o); o.fill(ID.RUBBER, (x, y) => Math.hypot(x - 1, y - 0.3) < 0.07); }); let low = 0, high = 1e9, hit = false; for (let k = 0; k < 90; k++) { await run(2); const y = mean(await particles(sim), (p) => p.y); if (y > low) low = y; if (y < low - 3) hit = true; if (hit) high = Math.min(high, y); } return { returnPct: r2(100 * (low - high) / (low - 0.3 * H)), want: '50 to 75' }; },
    async stack() { sim.load((o) => { floor(o); for (let k = 0; k < 4; k++) o.fill(ID.STONE, (x, y) => Math.abs(x - 1 - 0.012 * (k % 2)) < 0.07 && y > 0.94 - 0.1 * (k + 1) - 0.012 * k && y < 0.94 - 0.1 * k - 0.012 * k); }); await run(400); const l = await particles(sim); return { height: r2((0.94 * H - top(l, 0.9 * H, 1.1 * H)) / H), want: 0.4, brokenPct: r2(100 * l.filter((p) => p.broken).length / l.length) }; },
  };
  for (const k of which ?? Object.keys(tests)) { out[k] = await tests[k](); await sim.device.queue.onSubmittedWorkDone(); if (bad) throw new Error(bad); }
  return out;
}
