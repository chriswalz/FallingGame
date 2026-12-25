// Physics shaders.
//
// Matter   : MLS-MPM (moving least squares material point method). Every particle carries mass, momentum
//            and strain; a background grid resolves contact, pressure and friction between them.
// Gas      : incompressible Eulerian flow (smoke, steam, fuel vapour, flame) with buoyancy and combustion.
// Heat     : conduction on the grid, latent heat on the particles, exchange with the gas.
// Units    : 1 grid cell = 1 length unit, seconds, Celsius. y points down.

export const COMMON = /* wgsl */`
struct U {
  dim: vec2f, dt: f32, fdt: f32,
  g: vec2f, time: f32, frame: u32,
  ba: vec2f, bb: vec2f,
  bv: vec2f, br: f32, spare0: u32,
  tool: u32, maxP: u32, hold: u32, power: f32,
  sunDir: vec2f, day: f32, exposure: f32,
  sunCol: vec4f,
  skyCol: vec4f,
  res: vec2f, probes: vec2f,
  ambient: f32, spare1: u32, spare2: u32, vs: f32,   // vs: velocity scale, 1 at the reference grid height of 216
  view: u32, ndev: u32, front: f32, pad: f32,       // front: 1 when the key light hangs in front of the scene
}
const T_SPAWN = 1u; const T_ERASE = 2u; const T_HEAT = 3u; const T_COOL = 4u;
const T_GRAB = 5u; const T_WIND = 6u; const T_WALL = 7u; const T_TORCH = 8u;

struct Job { a: vec2f, b: vec2f, v: vec2f, r: f32, fill: f32, mat: u32, w: u32, h: u32, seed: u32 }   // one stroke or tap
struct Dev { pos: vec2f, dir: vec2f, r: f32, kind: f32, power: f32, pad: f32 }
const D_DRAIN = 2.0; const D_FAN = 3.0; const D_HEAT = 4.0; const D_COOL = 5.0;
struct PA { pos: vec2f, vel: vec2f, Q: vec4f }          // Q: affine momentum + stress, ready to scatter
struct PB { b: vec3f, aux: f32, temp: f32, id: u32, rest: u32, lat: f32 }
struct Mat {
  rho: f32, model: f32, stiff: f32, fric: f32,
  visc: f32, cap: f32, cond: f32, T0: f32,
  hiT: f32, hiTo: f32, hiLat: f32, strength: f32,
  loT: f32, loTo: f32, loLat: f32, breakStrain: f32,
  burnT: f32, burnRate: f32, drag: f32, yieldS: f32,
  colA: vec3f, cls: f32,
  colB: vec3f, gloss: f32,
  sigma: f32, trans: f32, size: f32, opacity: f32,
}
const V0 = 0.25;                 // particle volume: four per cell
const ANCHOR = 256u; const BROKEN = 512u; const TIP = 1024u; const LEAF = 2048u; const FLOWER = 4096u;
const M_WATER = 2u; const M_ACID = 10u; const M_GLASS = 12u; const M_BLAST = 16u; const M_BLAST_HE = 20u; const M_ASH = 17u; const M_SAND = 1u; const M_SOIL = 18u;
const M_ICE = 8u; const M_SEEDS = 21u; const M_PLANT = 22u; const M_COAL = 23u; const M_THERMITE = 26u; const M_NITROGEN = 27u; const M_WETCON = 29u; const M_CONCRETE = 30u; const M_RUBBER = 31u;

fn hash(p: vec2u) -> f32 {
  var v = p * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> vec2u(16u);
  v.x += v.y * 1664525u; v.y += v.x * 1664525u; v ^= v >> vec2u(16u);
  return f32(v.x & 0xffffffu) / 16777216.0;
}
fn segDist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let ab = b - a; let t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return distance(p, a + ab * t);
}
fn weights(fx: vec2f) -> array<vec2f, 3> {
  return array<vec2f, 3>(0.5 * (1.5 - fx) * (1.5 - fx), 0.75 - (fx - 1.0) * (fx - 1.0), 0.5 * (fx - 0.5) * (fx - 0.5));
}
fn noise2(p: vec2f) -> f32 {
  let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f);
  let k = vec2u(vec2i(i) + 4096);
  return mix(mix(hash(k), hash(k + vec2u(1u, 0u)), u.x), mix(hash(k + vec2u(0u, 1u)), hash(k + vec2u(1u, 1u)), u.x), u.y);
}
fn fbm(p: vec2f) -> f32 {
  return noise2(p) * 0.5 + noise2(p * 2.03 + 17.1) * 0.27 + noise2(p * 4.1 + 5.3) * 0.15 + noise2(p * 8.3 + 1.7) * 0.08;
}
// Voronoi edge distance: solids are weakest along these seams, so they break into chunks.
fn seam(p: vec2f) -> f32 {
  let c = floor(p); var d1 = 9.0; var d2 = 9.0;
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    let q = c + vec2f(f32(i), f32(j)); let k = vec2u(vec2i(q) + 4096);
    let d = distance(p, q + vec2f(hash(k), hash(k + 77u)));
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  } }
  return d2 - d1;
}
`;

// ---------- substep: particle -> grid ----------
export const P2G = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> grid: array<atomic<i32>>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  let id = pb[i].id; let m = id & 255u;
  if (m == 0u || (id & ANCHOR) != 0u) { return; }
  let p = pa[i];
  let mass = mats[m].rho * V0;
  let base = floor(p.pos - 0.5); let fx = p.pos - base; var w = weights(fx);
  let Q = mat2x2f(p.Q.xy, p.Q.zw); let W = i32(u.dim.x);
  for (var y = 0; y < 3; y++) { for (var x = 0; x < 3; x++) {
    let wt = w[x].x * w[y].y;
    let mom = wt * (mass * p.vel + Q * (vec2f(f32(x), f32(y)) - fx));
    let k = 3 * ((i32(base.y) + y) * W + i32(base.x) + x);
    atomicAdd(&grid[k], i32(mom.x * 131072.0));
    atomicAdd(&grid[k + 1], i32(mom.y * 131072.0));
    atomicAdd(&grid[k + 2], i32(wt * mass * 1048576.0));
  } }
}`;

// ---------- substep: grid forces and contact ----------
export const GRID = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> grid: array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> gv: array<vec4f>;
@group(0) @binding(3) var<storage, read> F1: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> impact: array<f32>;
@group(0) @binding(5) var<storage, read> F2: array<vec4f>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y);
  if (gid.x >= W || gid.y >= H) { return; }
  let k = gid.y * W + gid.x;
  let mx = f32(atomicExchange(&grid[3u * k], 0)) / 131072.0;
  let my = f32(atomicExchange(&grid[3u * k + 1u], 0)) / 131072.0;
  let m = f32(atomicExchange(&grid[3u * k + 2u], 0)) / 1048576.0;
  if (m < 1e-5) { gv[k] = vec4f(0.0); return; }
  var v = vec2f(mx, my) / m + u.dt * u.g;
  let p = vec2f(gid.xy);
  if (u.tool == T_GRAB) {
    let d = distance(p, u.bb);
    if (d < u.br) {
      let pull = (u.bb - p) * 4.0 * (1.0 - smoothstep(0.55, 0.95, m));   // gathers loose matter, never squeezes packed matter
      v = mix(v, u.bv + pull, (1.0 - smoothstep(0.55, 1.0, d / u.br)) * min(1.0, u.dt * 90.0));
    }
  }
  let s = F1[k];
  let shock = 1.0 + 24.0 * smoothstep(360.0, 640.0, length(v) / u.vs);   // nothing falls this fast: only blast waves
  if (s.x > 0.5) {                                        // Coulomb contact with fixed solids
    let nl = length(s.yz);
    if (nl < 0.1) { impact[k] = max(impact[k], m * length(v) * 0.5 * shock); v = vec2f(0.0); }
    else {
      let n = s.yz / nl; let vn = dot(v, n);
      if (vn < 0.0) {
        impact[k] = max(impact[k], -vn * m * shock);
        let vt = v - vn * n; let l = length(vt);
        let wetted = max(max(F2[k].y, F2[k - W].y), max(F2[k - 1u].y, F2[k + 1u].y));    // liquids glide along walls, grains and blocks grip
        v = vt * max(0.0, 1.0 + mix(0.68, 0.03, smoothstep(0.3, 0.7, wetted)) * vn / max(l, 1e-4));
      }
    }
  }
  let vmax = 0.6 / u.dt; let l = length(v);
  if (l > vmax) { v *= vmax / l; }
  gv[k] = vec4f(v, m, 0.0);
}`;

// ---------- substep: grid -> particle, constitutive models ----------
export const G2P = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read_write> pa: array<PA>;
@group(0) @binding(3) var<storage, read_write> pb: array<PB>;
@group(0) @binding(4) var<storage, read> gv: array<vec4f>;
@group(0) @binding(5) var<storage, read> F1: array<vec4f>;
@group(0) @binding(6) var<storage, read> pore: array<f32>;
@group(0) @binding(7) var<storage, read> cellRest: array<vec4f>;    // z counts loose solid particles in the cell
@group(0) @binding(8) var<storage, read> F0: array<vec4f>;
const SQUEEZE = 60.0; const RUNOFF = 1.0;

@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  var b = pb[i]; let m = b.id & 255u;
  if (m == 0u || (b.id & ANCHOR) != 0u) { return; }
  let mat = mats[m]; let pos = pa[i].pos;
  let base = floor(pos - 0.5); let fx = pos - base; var w = weights(fx); let W = i32(u.dim.x);
  var v = vec2f(0.0); var c0 = vec2f(0.0); var c1 = vec2f(0.0);
  for (var y = 0; y < 3; y++) { for (var x = 0; x < 3; x++) {
    let wt = w[x].x * w[y].y; let d = vec2f(f32(x), f32(y)) - fx;
    let q = wt * gv[(i32(base.y) + y) * W + i32(base.x) + x].xy;
    v += q; c0 += q * d.x; c1 += q * d.y;
  } }
  c0 *= 4.0; c1 *= 4.0;
  let dt = u.dt; let k = mat.rho * (mat.stiff / dt) * (mat.stiff / dt);
  let tr = c0.x + c1.y; let shear = c0.y + c1.x;
  let model = u32(mat.model); let broken = (b.id & BROKEN) != 0u;
  var tau = vec3f(0.0);                                   // Kirchhoff stress: xx, yy, xy
  var drift = 0.0;

  if (model == 1u) {                                      // weakly compressible Newtonian liquid
    // Pressure comes from squashing. Tracking a slightly smaller volume at depth gives the pressure that depth needs while the real density stays at 1.
    // Only where it really is packed: elsewhere this would hold up froth and never let it settle.
    let here = i32(round(pos.y)) * W + i32(round(pos.x)); let depth = pore[here]; let give = smoothstep(0.88, 0.98, F0[here].x) * min(depth * max(u.g.y, 0.0) * mat.rho / k, 0.12);
    var J = clamp(b.b.x * (1.0 + dt * tr) - 3.6 * dt * give, 0.6, 1.004);     // balances REACT's pull towards the measured volume
    b.b.x = J;
    let r = 1.0 / J; let p = k * (r - 1.0);              // linear, so deep liquid is no stiffer than the time step can follow
    var nu = mat.visc;
    if (mat.loLat > 0.0 && m != M_WATER) { nu *= 1.0 + 3.0 * smoothstep(mat.T0, mat.loT, b.temp); } // stiffens as it cools
    let mu = mat.rho * nu / dt; let bulk = mat.rho * 0.14 / dt * tr;
    let dv = c0.x - c1.y;
    tau = vec3f(mu * dv - p + bulk, -mu * dv - p + bulk, mu * shear);
    drift = unpack2x16float(b.rest).y;
  } else if (model == 6u) {                               // detonation products: expanding ideal gas
    let J = clamp(b.b.x * (1.0 + dt * tr), 0.05, 40.0); b.b.x = J;
    tau = vec3f(vec2f(-k / 1.4 * pow(J, -0.4) * b.aux * b.aux), 0.0);
  } else {
    // left Cauchy-Green update: b <- (I + dt C) b (I + dt C)^T
    let A = mat2x2f(vec2f(1.0, 0.0) + dt * c0, vec2f(0.0, 1.0) + dt * c1);
    let Bn = A * mat2x2f(b.b.xz, b.b.zy) * transpose(A);
    var B = vec3f(Bn[0].x, Bn[1].y, Bn[0].y);
    if (model == 4u) {                                    // neo-Hookean gel
      let J2 = max(B.x * B.y - B.z * B.z, 0.02);
      let lim = max(B.x, B.y); if (lim > 30.0 || J2 < 0.021) { B = mix(B, vec3f(1.0, 1.0, 0.0), 0.2); }
      let taut = smoothstep(1.2, 2.6, lim);                // chains straighten: stretch stiffens it, so landings do not tear it
      let mu = k * mix(0.22, 0.62, taut); let la = k * mix(0.55, 0.40, taut);
      tau = mu * (B - vec3f(1.0, 1.0, 0.0)) + vec3f(vec2f(la * 0.5 * log(J2)), 0.0);
      b.b = B;
    } else {
      let mean = 0.5 * (B.x + B.y); let h = 0.5 * (B.x - B.y); let rr = sqrt(h * h + B.z * B.z);
      let dir = select(vec2f(1.0, 0.0), vec2f(h, B.z) / max(rr, 1e-12), rr > 1e-9);
      let eTr = 0.5 * log(max(vec2f(mean + rr, mean - rr), vec2f(1e-4)));   // Hencky strain
      var e = eTr; let la = k / 3.0; let mu = k / 3.0; var hard = 1.0;
      if (model == 5u) {                                  // snow: critical stretch plasticity with hardening
        e = clamp(eTr, vec2f(-0.035 - 0.4 * smoothstep(-0.16, -0.38, b.aux)), vec2f(0.006));   // locks up once compacted
        b.aux = clamp(b.aux + (eTr.x + eTr.y) - (e.x + e.y), -0.45, 0.12);
        hard = clamp(exp(-7.0 * b.aux), 0.15, 2.6);
      } else if (model == 3u && !broken) {
        if (mat.yieldS > 0.0) {                           // ductile: von Mises return mapping
          let dv = 0.5 * (e.x - e.y); let avg = 0.5 * (e.x + e.y); let nd = min(dv, mat.yieldS);
          e = vec2f(max(avg, -0.15) + nd, max(avg, -0.15) - nd); 
          e = min(e, vec2f(0.12));
        }
      } else {                                            // granular: Drucker-Prager with volume correction
        let wd = select(unpack2x16float(b.rest), vec2f(0.0), model == 3u);
        let wet = wd.x; drift = wd.y;
        let coh = 0.010 * smoothstep(0.02, 0.25, wet) * (1.0 - smoothstep(0.75, 1.0, wet)) + select(0.0, 0.0012, m == M_SOIL);
        let sinp = min(1.25 * mat.fric, 0.9) * (1.0 - 0.08 * smoothstep(0.7, 1.0, wet));
        let alpha = 1.63299 * sinp / (3.0 - sinp);
        e = eTr + 0.5 * b.aux;
        let held = pore[i32(round(pos.y)) * W + i32(round(pos.x))];     // the part of the load carried by water between the grains gives no grip
        if (held > 1.0 && (m == M_SAND || m == M_SOIL || m == M_ASH)) { b.rest = pack2x16float(vec2f(min(wet + 2.0 * dt, 1.0), drift)); }
        let t = e.x + e.y - 2.0 * coh + 1.5 * held * max(u.g.y, 0.0) / k; let dv = 0.5 * (e.x - e.y); let nrm = 1.41421 * abs(dv);
        if (t >= 0.0) { e = vec2f(min(0.5 * (e.x + e.y), coh)); }
        else {
          let dg = nrm + 2.0 * t * alpha;
          if (dg > 0.0) { let s = dv * (1.0 - dg / max(nrm, 1e-9)); e = vec2f(0.5 * (e.x + e.y)) + vec2f(s, -s); }
        }
        b.aux = clamp(b.aux + eTr.x + eTr.y - e.x - e.y, -0.04, 0.10);
      }
      let l = exp(2.0 * e); let lm = 0.5 * (l.x + l.y); let ld = 0.5 * (l.x - l.y);
      b.b = vec3f(lm + ld * dir.x, lm - ld * dir.x, ld * dir.y);
      let t = hard * (2.0 * mu * e + la * (e.x + e.y));
      let tm = 0.5 * (t.x + t.y); let td = 0.5 * (t.x - t.y);
      tau = vec3f(tm + td * dir.x, tm - td * dir.x, td * dir.y);
    }
    let vis = mat.rho * mat.visc / dt;
    tau += vis * vec3f(2.0 * c0.x, 2.0 * c1.y, shear);
    if (model == 2u || broken) { let q = mat.rho / dt; tau += q * 0.15 * tr * vec3f(1.0, 1.0, 0.0) + q * 0.03 * vec3f(2.0 * c0.x, 2.0 * c1.y, shear); }   // grains lose energy at every contact
  }

  let vmax = 0.6 / dt; let sp = length(v); if (sp > vmax) { v *= vmax / sp; }
  var np = pos + dt * (v + vec2f(0.0, drift));
  let s = F1[i32(round(np.y)) * W + i32(round(np.x))];
  if (s.x > 0.8) { np += s.yz * dt * 40.0; }              // nudge out of fixed solids
  if (model == 1u || model == 2u) {                       // loose solids are not sponges: squeeze out anything pressed into them
    let q = i32(round(np.y)) * W + i32(round(np.x));
    if (cellRest[q].z > 2.5) {
      let away = vec2f(cellRest[q - 1].z - cellRest[q + 1].z + cellRest[q - 3].z - cellRest[q + 3].z, cellRest[q - W].z - cellRest[q + W].z + cellRest[q - 3 * W].z - cellRest[q + 3 * W].z);
      np += away / max(length(away), 1.0) * dt * SQUEEZE;
    }
  }
  if (m == M_WATER && u.g.y > 0.0) {                      // a thin sheet shares its grid cells with the piece it lies on and would stick to it; shed it evenly to both edges, as off a slightly domed top
    let q = i32(round(np.y)) * W + i32(round(np.x)); let last = i32(arrayLength(&cellRest)) - 1; var s = min(q + 2 * W, last); if (cellRest[s].z < 2.5) { s = min(s + 2 * W, last); }
    if (pore[q] < 7.0 && cellRest[s].z > 2.5) {
      var l = 0; var r = 0; for (; l < 90; l += 3) { if (cellRest[max(s - l, 0)].z < 0.5) { break; } } for (; r < 90; r += 3) { if (cellRest[min(s + r, last)].z < 0.5) { break; } }
      np.x += clamp(f32(l - r) * 0.5 * RUNOFF, -30.0, 30.0) * dt;
    }
  }
  np = clamp(np, vec2f(1.6), u.dim - 2.6);
  if (!(np.x == np.x) || !(np.y == np.y) || !(tau.x == tau.x)) { pb[i].id = 0u; return; }
  let mass = mat.rho * V0; let f = -4.0 * dt * V0;
  pa[i] = PA(np, v, vec4f(mass * c0 + f * tau.xz, mass * c1 + f * tau.zy));
  pb[i] = b;
}`;

// ---------- per frame: particle fields -> grid ----------
export const NCH = 12;
export const SCATTER = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> chem: array<atomic<i32>>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  let p = pb[i]; let m = p.id & 255u; if (m == 0u) { return; }
  let mat = mats[m]; let pos = pa[i].pos; let W = i32(u.dim.x);
  let base = floor(pos - 0.5); let fx = pos - base; var w = weights(fx);
  let anch = (p.id & ANCHOR) != 0u; let liquid = mat.model == 1.0; let solid = mat.model == 3.0 && (p.id & BROKEN) == 0u;
  let absorb = m == M_SAND || m == M_SOIL || m == M_ASH;
  let wet = select(0.0, unpack2x16float(p.rest).x, absorb);
  for (var y = 0; y < 3; y++) { for (var x = 0; x < 3; x++) {
    let wt = w[x].x * w[y].y * V0;
    let k = ${NCH} * ((i32(base.y) + y) * W + i32(base.x) + x); let q = wt * 65536.0;
    if (mat.model != 6.0) { atomicAdd(&chem[k], i32(q)); atomicAdd(&chem[k + 1], i32(q * mat.rho)); }
    if (m == M_PLANT) { atomicAdd(&chem[k + 11], i32(q)); }
    if (anch) { atomicAdd(&chem[k + 2], i32(q * select(1.0, 0.4, m == M_PLANT))); }   // stems let water and grains through
    atomicAdd(&chem[k + 3], i32(q * mat.cap));
    atomicAdd(&chem[k + 4], i32(wt * mat.cap * (p.temp + 300.0) * 4096.0));
    if (m == M_WATER) { atomicAdd(&chem[k + 5], i32(q)); }
    if (m == M_ACID) { atomicAdd(&chem[k + 6], i32(q)); }
    if (liquid) { atomicAdd(&chem[k + 7], i32(q)); }
    atomicAdd(&chem[k + 8], i32(q * mat.cap * mat.cond));
    if (absorb) { atomicAdd(&chem[k + 9], i32(q)); atomicAdd(&chem[k + 10], i32(q * wet)); }
  } }
}`;

// F0 = (volume fraction, temperature, water, acid)   F1 = (fixed solid, normal.xy, structural support)
// F2 = (mixture density, liquid fraction, granular volume, mean wetness)   TC = (heat capacity, conductance)
export const RESOLVE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> chem: array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> wall: array<u32>;
@group(0) @binding(3) var<storage, read_write> F0: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> F1: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> F2: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> TC: array<vec2f>;
@group(0) @binding(7) var<storage, read_write> Ta: array<f32>;
@group(0) @binding(8) var S: texture_2d<f32>;
@group(0) @binding(9) var<storage, read_write> fib: array<f32>;
var<private> K: u32;
fn take(c: u32) -> f32 { return f32(atomicExchange(&chem[K + c], 0)); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y); if (gid.x >= W || gid.y >= H) { return; }
  let k = gid.y * W + gid.x; K = ${NCH}u * k; let p = vec2f(gid.xy);
  if (u.tool == T_WALL && segDist(p, u.ba, u.bb) < u.br) { wall[k] = 1u; }
  if (u.tool == T_ERASE && segDist(p, u.ba, u.bb) < u.br) { wall[k] = 0u; }
  let border = gid.x < 3u || gid.y < 2u || gid.x + 4u > W || gid.y + 4u > H;
  let isWall = border || wall[k] != 0u;
  let s = 1.0 / 65536.0;
  let phi = take(0u) * s; let mass = take(1u) * s; let anch = take(2u) * s; let cap = take(3u) * s;
  let heat = take(4u) / 4096.0; let water = take(5u) * s; let acid = take(6u) * s; let liq = take(7u) * s; let cond = take(8u) * s;
  let gran = take(9u) * s; let wet = take(10u) * s; let fibre = take(11u) * s;
  fib[k] = select(fibre, 9.0, fibre > 0.008 && gran > 0.25);     // 9 marks a root held by soil
  let gasT = textureLoad(S, gid.xy, 0).w;
  let T = select(gasT, heat / max(cap, 1e-6) - 300.0, cap > 1e-3);
  F0[k] = vec4f(phi + select(0.0, 1.0, isWall), T, water, acid);
  F1[k].x = select(min(max(anch - 0.4 * fibre, 0.0) + min(0.4 * fibre, 0.3), 1.0), 1.0, isWall);   // foliage alone never blocks a cell
  F2[k] = vec4f(mass / max(phi, 1e-4), liq / max(phi, 1e-4), gran, wet / max(gran, 1e-4));
  TC[k] = vec2f(cap, cond / max(cap, 1e-6));
  Ta[k] = T;
}`;

export const NORMALS = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> F1: array<vec4f>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = i32(u.dim.x); let H = i32(u.dim.y); let p = vec2i(gid.xy); if (p.x >= W || p.y >= H) { return; }
  var n = vec2f(0.0);
  for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
    let q = clamp(p + vec2i(x, y), vec2i(0), vec2i(W - 1, H - 1)); let d = vec2f(f32(x), f32(y));
    n -= F1[q.y * W + q.x].x * d / max(dot(d, d), 1.0);
  } }
  let l = length(n); let k = p.y * W + p.x;
  let nn = select(vec2f(0.0), n / l, l > 0.35);
  F1[k].y = nn.x; F1[k].z = nn.y;
}`;

// Structural support spreads from walls through connected solids and weakens with distance.
// A piece that loses its path to the ground (or overhangs too far) comes loose and falls.
export const SUPPORT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> wall: array<u32>;
@group(0) @binding(2) var<storage, read_write> F1: array<vec4f>;
@group(0) @binding(3) var<storage, read> fib: array<f32>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y); if (gid.x >= W || gid.y >= H) { return; }
  let k = gid.y * W + gid.x;
  if (gid.x < 3u || gid.y < 2u || gid.x + 4u > W || gid.y + 4u > H || wall[k] != 0u) { F1[k].w = 1.0; return; }
  if (fib[k] > 0.008) {                                     // plants hang together by their stems and roots
    if (fib[k] > 5.0) { F1[k].w = 0.6; return; }
    let near = max(max(F1[k + W].w, F1[k - W].w), max(F1[k - 1u].w, F1[k + 1u].w)); let diag = max(max(F1[k + W + 1u].w, F1[k + W - 1u].w), max(F1[k - W + 1u].w, F1[k - W - 1u].w));
    F1[k].w = max(min(max(near, diag), 0.6) - 0.0015, 0.0); return;
  }
  if (F1[k].x < 0.10) { F1[k].w = 0.0; return; }
  let k2 = 2u * W;
  let bulk = (F1[k - 2u].x + F1[k + 2u].x + F1[k - k2].x + F1[k + k2].x + F1[k - k2 - 2u].x + F1[k - k2 + 2u].x + F1[k + k2 - 2u].x + F1[k + k2 + 2u].x) / 8.0;
  let c = (1.0 + 30.0 * (1.0 - smoothstep(0.26, 0.50, bulk))) / u.vs;   // slivers carry almost nothing
  let s = max(max(F1[k + W].w - 0.002 * c, F1[k - W].w - 0.005 * c), max(F1[k - 1u].w, F1[k + 1u].w) - 0.0105 * c);
  F1[k].w = max(s, 0.0);
}`;

// Depth of water standing above each cell, in cells. Water fills the gaps between grains, so it reaches sideways and up
// into sand almost freely, but water trickling down through a heap does not build pressure.
export const PORE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> F0: array<vec4f>;
@group(0) @binding(2) var<storage, read> F1: array<vec4f>;
@group(0) @binding(3) var<storage, read> F2: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> pore: array<f32>;
@group(0) @binding(5) var<storage, read> gv: array<vec4f>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y); if (gid.x < 1u || gid.y < 1u || gid.x + 1u >= W || gid.y + 1u >= H) { return; }
  let k = gid.y * W + gid.x; let phi = F0[k].x;
  if (F1[k].x > 0.5 || phi < 0.35 || u.g.y <= 0.0) { pore[k] = 0.0; return; }
  let liquid = F2[k].y > 0.5; if (liquid && phi < 0.6) { pore[k] = 0.0; return; }
  let side = max(pore[k - 1u], pore[k + 1u]);
  pore[k] = max(0.0, select(max(pore[k - W], max(side - 0.1, pore[k + W] - 1.1)), max(pore[k - W] + 0.98, max(side - 0.02, pore[k + W] - 1.02)), liquid))
    * select(1.0, 1.0 - smoothstep(20.0, 60.0, gv[k].y / u.vs), liquid);     // falling water is weightless: a jet does not press like a deep pool
}`;

export const THERMAL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> TC: array<vec2f>;
@group(0) @binding(2) var<storage, read> F0: array<vec4f>;
@group(0) @binding(3) var<storage, read> Tin: array<f32>;
@group(0) @binding(4) var<storage, read_write> Tout: array<f32>;
@group(0) @binding(5) var S: texture_2d<f32>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y); if (gid.x >= W || gid.y >= H) { return; }
  let k = gid.y * W + gid.x; let T = Tin[k]; let c = TC[k];
  if (c.x < 1e-3 || gid.x == 0u || gid.y == 0u || gid.x + 1u == W || gid.y + 1u == H) { Tout[k] = T; return; }
  var q = 0.0;
  let nb = array<u32, 4>(k - 1u, k + 1u, k - W, k + W);
  for (var i = 0; i < 4; i++) {
    let n = nb[i]; let cn = TC[n];
    if (cn.x > 1e-3) {
      let g = 2.0 * c.y * cn.y / max(c.y + cn.y, 1e-5) * min(c.x, cn.x);
      q += clamp(g * 14.0 * u.fdt, 0.0, 0.2 * min(c.x, cn.x)) * (Tin[n] - T);
    }
  }
  // Surfaces trade heat with the surrounding gas and radiate when hot.
  let open = smoothstep(1.0, 0.55, F0[k].x);
  let gasT = textureLoad(S, gid.xy, 0).w; let Tk = (T + 273.0) / 1000.0;
  q += open * u.fdt * (clamp((gasT - T) * (0.12 + 1.1 * smoothstep(80.0, 450.0, abs(gasT - T)) + 1.6 * smoothstep(8.0, 60.0, abs(u.ambient - 20.0))), -600.0, 1500.0) - 5.0 * Tk * Tk * Tk * Tk);
  Tout[k] = T + q / max(c.x, 0.15);
}`;

// ---------- per frame: chemistry, phase change, anchoring ----------
export const REACT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read_write> pa: array<PA>;
@group(0) @binding(3) var<storage, read_write> pb: array<PB>;
@group(0) @binding(4) var<storage, read> F0: array<vec4f>;
@group(0) @binding(5) var<storage, read> F1: array<vec4f>;
@group(0) @binding(6) var<storage, read> F2: array<vec4f>;
@group(0) @binding(7) var<storage, read> Ta: array<f32>;
@group(0) @binding(8) var<storage, read> impact: array<f32>;
@group(0) @binding(9) var<storage, read_write> src: array<atomic<i32>>;
@group(0) @binding(10) var V: texture_2d<f32>;
@group(0) @binding(11) var S: texture_2d<f32>;
@group(0) @binding(12) var samp: sampler;
@group(0) @binding(13) var<uniform> devs: array<Dev, 16>;
fn emit(k: i32, c: i32, a: f32) { atomicAdd(&src[4 * k + c], i32(a * 65536.0)); }

@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  var b = pb[i]; var m = b.id & 255u; if (m == 0u) { return; }
  var a = pa[i]; var mat = mats[m]; let W = i32(u.dim.x); let seed = b.id >> 16u;
  let rnd = hash(vec2u(i, u.frame)); let rnd2 = hash(vec2u(i + 7919u, u.frame));
  let base = floor(a.pos - 0.5); let fx = a.pos - base; var w = weights(fx);
  var f0 = vec4f(0.0); var f2 = vec4f(0.0); var Tn = 0.0; var imp = 0.0; var sup = 0.0;
  for (var y = 0; y < 3; y++) { for (var x = 0; x < 3; x++) {
    let n = (i32(base.y) + y) * W + i32(base.x) + x; let wt = w[x].x * w[y].y;
    f0 += wt * F0[n]; f2 += wt * F2[n]; Tn += wt * Ta[n]; imp = max(imp, impact[n]); sup = max(sup, F1[n].w);
  } }
  let k = i32(round(a.pos.y)) * W + i32(round(a.pos.x)); let phi = f0.x;
  let uv = (a.pos + 0.5) / u.dim; let gas = textureSampleLevel(S, samp, uv, 0.0);
  b.temp = mix(b.temp + (Tn - f0.y), Tn, 0.12);
  var hit = segDist(a.pos, u.ba, u.bb) < u.br;
  if (hit) {
    if (u.tool == T_ERASE) { pb[i].id = 0u; return; }
    if (u.tool == T_HEAT) { b.temp = min(b.temp + 2600.0 * u.fdt * u.power, 2600.0); }
    if (u.tool == T_COOL) { b.temp = max(b.temp - 1500.0 * u.fdt * u.power, -120.0); }
  }
  for (var d = 0u; d < u.ndev; d++) {
    let q = devs[d]; let l = distance(a.pos, q.pos);
    if (q.kind == D_DRAIN && l < q.r) { pb[i].id = 0u; return; }
    if (q.kind == D_HEAT && l < q.r * 1.7) { b.temp += max(0.0, 1500.0 - b.temp) * min(1.0, 1.5 * u.fdt * q.power); }
    if (q.kind == D_COOL && l < q.r * 1.7) { b.temp += min(0.0, -120.0 - b.temp) * min(1.0, 1.5 * u.fdt * q.power); }
  }
  let model = u32(mat.model);

  // combustion: the surface burns, buried fuel is starved of oxygen
  let explosive = mat.burnRate > 50.0;
  var shock = false;
  if (explosive) {                                        // detonation front: hot products nearby set off the charge
    let reach = select(2.2, 5.0, m == 19u); let hi = vec2i(u.dim) - 1;
    for (var j = 0; j < 12; j++) {
      let an = f32(j) * 0.5236; let q = clamp(vec2i(round(a.pos + vec2f(cos(an), sin(an)) * reach * select(0.5, 1.0, (j & 1) == 0))), vec2i(0), hi);
      shock = shock || Ta[q.y * W + q.x] > 850.0;
    }
    shock = shock || (gas.w > 420.0 && rnd < 0.35);
  }
  if (mat.burnT > 0.0 && (b.temp > mat.burnT || shock)) {
    if (explosive) {
      b.id = select(M_BLAST, M_BLAST_HE, m == 19u) | (seed << 16u); b.b = vec3f(1.0, 1.0, 0.0); b.aux = 1.0; b.temp = 2300.0; b.lat = select(0.0, 1.0, m == 19u);
      b.b.x = select(0.45, 0.16, m == 19u);
      emit(k, 2, 0.35); pa[i] = a; pb[i] = b; return;
    }
    let thermite = m == M_THERMITE;                       // carries its own oxygen, so it burns buried or under water
    let air = select(clamp((1.12 - phi) * 4.0, 0.03, 1.0) * (1.0 - clamp(f0.z * 2.0, 0.0, 1.0)), 1.0, thermite);
    let r = mat.burnRate * air * u.fdt * (0.6 + 0.8 * rnd);
    b.lat += r; emit(k, 0, r * select(0.9, 0.55, m == 5u)); emit(k, 2, r * select(0.10, 0.9, m == M_RUBBER));
    var hot = 820.0; if (m == M_COAL) { hot = 1180.0; } if (thermite) { hot = 2500.0; }
    b.temp += (hot - b.temp) * min(1.0, select(1.6, 9.0, thermite) * u.fdt * air);
    if (b.lat > 1.0) {
      if (thermite) { b.id = 15u | (seed << 16u); b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0; b.lat = 0.0; b.rest = 0u; b.temp = 2450.0; pa[i] = a; pb[i] = b; return; }
      if ((m == 4u || m == M_PLANT || m == M_COAL) && rnd < 0.35) { b.id = M_ASH | (seed << 16u); b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0; b.lat = 0.0; b.rest = 0u; m = M_ASH; mat = mats[m]; }
      else { pb[i].id = 0u; return; }
    }
  }
  if (model == 6u) {
    let life = u.fdt / select(0.14, 0.20, b.lat > 0.5);
    b.aux -= life; emit(k, 0, life * 0.30); emit(k, 2, life * 0.30); emit(k, 3, life * 1.0);
    b.temp = max(b.temp - 3500.0 * u.fdt, 700.0);
    if (b.aux <= 0.0) { pb[i].id = 0u; return; }
  }

  // phase change with latent heat
  var to = 0u; var boiled = false;
  if (m == M_WETCON) {                                    // concrete cures on its own clock, even under water
    b.lat += u.fdt / 11.0 * (0.6 + 0.8 * rnd); if (b.lat > 1.0) { to = M_CONCRETE; }
  } else if (mat.burnT == 0.0 || b.temp < mat.burnT) {
    if (mat.hiLat > 0.0 && b.temp > mat.hiT) {
      b.lat += b.temp - mat.hiT; b.temp = mat.hiT;
      if (b.lat > mat.hiLat * (0.8 + 0.4 * rnd)) { if (mat.hiTo == 0.0) { boiled = true; } else { to = u32(mat.hiTo); } }
    } else if (mat.loLat > 0.0 && b.temp < mat.loT) {
      b.lat -= mat.loT - b.temp; b.temp = mat.loT;
      if (b.lat < -mat.loLat * (0.8 + 0.4 * rnd)) { to = u32(mat.loTo); }
    } else if (b.lat != 0.0) {                            // give stored latent heat back
      let give = clamp(b.lat, -30.0 * u.fdt * 60.0, 30.0 * u.fdt * 60.0) * 0.1; b.lat -= give; b.temp += give;
    }
  }
  if (boiled) {
    if (m == M_NITROGEN) { emit(k, 1, 0.30); emit(k, 3, -0.11); } else { emit(k, 1, select(1.0, 0.5, m == M_ACID)); emit(k, 3, 0.02); }
    pb[i].id = 0u; return; }
  if (to != 0u) {
    m = to; mat = mats[m]; b.id = m | (seed << 16u); b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0; b.lat = 0.0;
    b.rest = select(0u, pack2x16unorm(a.pos / 1024.0), mat.model == 3.0 || mat.model == 4.0);
    a.Q = vec4f(0.0);
  }
  let md = u32(mat.model);

  // acid eats what it touches, and is used up doing it
  if (f0.w > 0.04 && m != M_ACID && m != M_GLASS && m != 13u && md != 1u && md != 6u) {
    if (rnd2 < f0.w * 1.6 * u.fdt * select(1.0, 0.3, m == 14u)) { emit(k, 1, 0.25); emit(k, 2, 0.05); pb[i].id = 0u; return; }
  }
  if (m == M_ACID) {
    let prey = phi - f0.w - f0.z; if (prey > 0.12 && F1[k].x < 0.99 && rnd2 < prey * 0.35 * u.fdt) { pb[i].id = 0u; return; }
  }

  // seeds sprout where there is moist soil or standing water, and the sprout's vigour depends on it
  if (m == M_SEEDS && b.temp > 4.0 && b.temp < 50.0) {
    let moist = clamp(f2.w * select(0.0, 1.0, f2.z > 0.15) + f0.z * 2.0, 0.0, 1.0);
    let crowd = F1[k].x;                                    // seeds under an existing plant or on a slab stay dormant
    if (moist > 0.05 && crowd < 0.04 && rnd2 < u.fdt * 0.35 * moist) {
      b.id = M_PLANT | ANCHOR | TIP | (seed << 16u); b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0; b.lat = 0.0;
      b.rest = pack2x16float(vec2f(-1.5708 + (rnd - 0.5) * 0.5, 16.0 + 84.0 * moist * (0.3 + 0.7 * rnd))); a.vel = vec2f(0.0); a.Q = vec4f(0.0);
      pa[i] = a; pb[i] = b; return;
    }
  }

  // wetting: dry grains soak up water, wetness creeps between grains
  let absorb = m == M_SAND || m == M_SOIL || m == M_ASH;
  var wd = unpack2x16float(b.rest);
  if (absorb) {
    wd.x = mix(wd.x, f2.w, 0.06) + f0.z * u.fdt * 2.2;
    if (b.temp > 70.0) { wd.x -= u.fdt * 0.9; if (wd.x > 0.0) { emit(k, 1, 0.012); b.temp -= 60.0 * u.fdt * 6.0; } }
    wd.x = clamp(wd.x - u.fdt * 0.004, 0.0, 1.0);
  }
  if (m == M_WATER && f2.z > 0.05) {
    let dry = f2.z * (1.0 - clamp(f2.w, 0.0, 1.0)); if (rnd2 < dry * u.fdt * 1.6) { pb[i].id = 0u; return; }
  }

  // buoyant separation of mixed phases (grains sink through liquid, oil rises through water)
  if (md == 1u || md == 2u || md == 5u) {
    let rel = clamp((mat.rho - f2.x) / max(f2.x, 0.3), -1.0, 1.0);
    let sp = select(70.0, 34.0, md == 1u) * u.vs * smoothstep(0.12, 0.6, f2.y);
    wd.y = rel * sp * sign(u.g.y + 1e-6);
    b.rest = pack2x16float(wd);
  }
  if (md == 1u && phi > 0.85 && f2.y > 0.8) { a.vel *= 1.0 - 0.09 * u.fdt * (1.0 - smoothstep(50.0, 120.0, length(a.vel) / u.vs)); }    // standing liquid drags on the tank's front and back
  if ((md == 2u || (b.id & BROKEN) != 0u) && phi > 0.8) { a.vel *= 1.0 - min(8.0 * u.fdt, 0.5) * (1.0 - smoothstep(2.0, 10.0, length(a.vel) / u.vs)); }   // a heap at rest stays at rest
  if (md == 1u) {                                         // pull tracked volume towards the grid's measurement
    b.b.x = mix(b.b.x, clamp(1.0 / max(phi, 0.01), 0.72, 1.0), 0.06);
  } else if (md == 2u || ((b.id & BROKEN) != 0u)) {
    if (phi > 1.25) { b.aux -= (phi - 1.25) * 0.02; }
  }

  // fixed <-> loose solids
  if (md == 3u) {
    for (var j = 0; j < 8; j++) {                          // the shock carries on into the body, fading with depth
      let an = f32(j) * 0.7854 + 0.2; let hi = vec2i(u.dim) - 1;
      let q1 = clamp(vec2i(round(a.pos + vec2f(cos(an), sin(an)) * 3.0)), vec2i(0), hi); let q2 = clamp(vec2i(round(a.pos + vec2f(cos(an), sin(an)) * 6.5)), vec2i(0), hi);
      imp = max(imp, max(impact[q1.y * W + q1.x] * 0.22, impact[q2.y * W + q2.x] * 0.07));
    }
    if ((b.id & ANCHOR) != 0u) {
      a.vel = vec2f(0.0); a.Q = vec4f(0.0);
      let rest = select(unpack2x16unorm(b.rest) * 1024.0, vec2f(3.0), m == M_PLANT);
      let tough = mat.strength * u.vs * (0.55 + 0.9 * smoothstep(0.0, 0.3, seam(rest * 0.13)));
      if (imp > tough) {
        b.id &= ~ANCHOR; b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0;
        if (mat.yieldS == 0.0 && m != M_PLANT && (rnd < 0.35 || imp > tough * 2.0)) { b.id |= BROKEN; }
      } else if (sup <= 0.0 && u.hold == 0u && (m != M_PLANT || rnd < 0.08)) { b.id &= ~(ANCHOR | TIP); b.b = vec3f(1.0, 1.0, 0.0); }
    }
  }

  // light or airborne material is carried by the air
  if (mat.drag > 0.0 && phi < 0.9) {
    var vg = textureSampleLevel(V, samp, uv, 0.0).xy;
    let over = textureSampleLevel(V, samp, uv - vec2f(0.0, 3.0) / u.dim, 0.0).xy;      // wind shearing across a surface lifts loose grains
    let gust = smoothstep(90.0, 260.0, length(over) / u.vs); vg = mix(vg, over + vec2f(0.0, -0.22 * length(over)), gust);
    a.vel = mix(a.vel, vg, clamp(mat.drag * u.fdt * (1.0 - phi) * (0.4 + 0.02 * length(vg - a.vel)) * (1.0 + 2.0 * gust), 0.0, 0.5));
  }
  pa[i] = a; pb[i] = b;
}`;

// ---------- particle allocation ----------
export const FREELIST = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> pa: array<PA>;
@group(0) @binding(2) var<storage, read> pb: array<PB>;
@group(0) @binding(3) var<storage, read_write> free: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> stats: array<atomic<i32>>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  let m = pb[i].id & 255u;
  if (m == 0u) { let n = atomicAdd(&free[0], 1); atomicStore(&free[n + 1], i32(i)); atomicAdd(&stats[0], 1); return; }
  if (distance(pa[i].pos, u.bb) < 0.75) { atomicStore(&stats[1], i32(m)); atomicStore(&stats[2], i32(pb[i].temp)); }
}`;

export const EMIT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read_write> pa: array<PA>;
@group(0) @binding(3) var<storage, read_write> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> free: array<atomic<i32>>;
@group(0) @binding(5) var<storage, read> F0: array<vec4f>;
@group(0) @binding(6) var<uniform> job: Job;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= job.w || gid.y >= job.h) { return; }
  let r1 = hash(gid.xy + vec2u(u.frame * 131u + job.seed, u.frame * 17u)); let r2 = hash(gid.yx + vec2u(u.frame * 57u, 911u)); let r3 = hash(gid.xy + vec2u(31u, u.frame * 7u));
  let mat = mats[job.mat]; let solid = mat.model == 3.0 || mat.model == 4.0;
  let lo = floor((min(job.a, job.b) - job.r) * 2.0) * 0.5;
  let p = lo + 0.25 + 0.5 * vec2f(gid.xy) + (vec2f(r1, r2) - 0.5) * select(0.42, 0.12, solid);
  if (segDist(p, job.a, job.b) > job.r || any(p < vec2f(3.5)) || any(p > u.dim - 3.9)) { return; }
  if (F0[u32(round(p.y)) * u32(u.dim.x) + u32(round(p.x))].x > select(0.62, 0.5, solid)) { return; }
  if (!solid && r3 > job.fill) { return; }
  let n = atomicSub(&free[0], 1); if (n <= 0) { atomicAdd(&free[0], 1); return; }
  let i = u32(atomicLoad(&free[n]));
  let v = select(clamp(job.v, vec2f(-260.0), vec2f(260.0)) + u.vs * vec2f((r1 - 0.5) * 8.0, (r2 - 0.5) * 8.0), vec2f(0.0), solid);
  pa[i] = PA(p, v, vec4f(0.0));
  pb[i] = PB(vec3f(1.0, 1.0, 0.0), 0.0, mat.T0, job.mat | select(0u, ANCHOR, mat.model == 3.0) | (u32(r3 * 65535.0) << 16u),
    select(0u, pack2x16unorm(p / 1024.0), solid), 0.0);
}`;

export const CONDENSE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> pa: array<PA>;
@group(0) @binding(2) var<storage, read_write> pb: array<PB>;
@group(0) @binding(3) var<storage, read_write> free: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read> F0: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> src: array<atomic<i32>>;
@group(0) @binding(6) var S: texture_2d<f32>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); let H = u32(u.dim.y); if (gid.x < 5u || gid.y < 4u || gid.x + 6u > W || gid.y + 6u > H) { return; }
  let s = textureLoad(S, gid.xy, 0); let k = gid.y * W + gid.x;
  if (s.z < 0.30 || s.w > 80.0 || s.w < 4.0 || F0[k].x > 0.6) { return; }
  let r = hash(gid.xy + vec2u(u.frame * 91u, 5u)); if (r > (s.z - 0.25) * u.fdt * 0.9) { return; }
  let n = atomicSub(&free[0], 1); if (n <= 0) { atomicAdd(&free[0], 1); return; }
  let i = u32(atomicLoad(&free[n]));
  pa[i] = PA(vec2f(gid.xy), vec2f(0.0), vec4f(0.0));
  pb[i] = PB(vec3f(1.0, 1.0, 0.0), 0.0, 55.0, M_WATER | (u32(r * 6e6) << 16u), 0u, 0.0);
  atomicAdd(&src[4u * k + 1u], -65536);
}`;

// ---------- gas ----------
const CELL = /* wgsl */`
fn cell(p: vec2i) -> u32 { let q = clamp(p, vec2i(0), vec2i(u.dim) - 1); return u32(q.y) * u32(u.dim.x) + u32(q.x); }
`;
const BURN = /* wgsl */`
fn burned(s: vec4f) -> f32 { return min(s.y, u.fdt * 5.0 * smoothstep(180.0, 700.0, s.w) * (0.15 + s.y)); }
`;
export const GAS_VEL = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var V: texture_2d<f32>;
@group(0) @binding(2) var S: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var<storage, read> F0: array<vec4f>;
@group(0) @binding(5) var<storage, read> gv: array<vec4f>;
@group(0) @binding(6) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var<uniform> devs: array<Dev, 16>;
${CELL}
fn vel(p: vec2i) -> vec2f { return textureLoad(V, clamp(p, vec2i(0), vec2i(u.dim) - 1), 0).xy; }
fn curl(p: vec2i) -> f32 { return 0.5 * (vel(p + vec2i(1, 0)).y - vel(p - vec2i(1, 0)).y - vel(p + vec2i(0, 1)).x + vel(p - vec2i(0, 1)).x); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); if (any(p >= vec2i(u.dim))) { return; }
  let k = cell(p); let m = gv[k]; let phi = F0[k].x;
  if (phi > 0.75) { textureStore(outTex, p, vec4f(m.xy, 0.0, 0.0)); return; }
  let c = vec2f(p) + 0.5; let v0 = vel(p);
  let mid = textureSampleLevel(V, samp, (c - 0.5 * u.fdt * v0) / u.dim, 0.0).xy;
  var v = textureSampleLevel(V, samp, (c - u.fdt * mid) / u.dim, 0.0).xy;
  let s = textureLoad(S, p, 0);
  let lift = (s.w - u.ambient) / (s.w + 273.0) * 1.35 + s.z * 0.35 * smoothstep(-20.0, 60.0, s.w) - s.x * 0.05;
  v -= u.g * lift * u.fdt;
  // vorticity confinement keeps the small eddies the grid would otherwise blur away
  let w = curl(p);
  let g = vec2f(abs(curl(p + vec2i(1, 0))) - abs(curl(p - vec2i(1, 0))), abs(curl(p + vec2i(0, 1))) - abs(curl(p - vec2i(0, 1))));
  let n = g / (length(g) + 1e-3);
  v += vec2f(n.y, -n.x) * w * 14.0 * u.fdt;
  if (u.tool == T_WIND) {
    let d = distance(vec2f(p), u.bb); let r = u.br * 1.6;
    v = mix(v, u.bv * 1.4, exp(-d * d / (r * r)) * min(1.0, length(u.bv) * 0.02));
  }
  for (var d = 0u; d < u.ndev; d++) {
    let q = devs[d]; if (q.kind != D_FAN) { continue; }
    let o = vec2f(p) - q.pos; let ax = dot(o, q.dir); let side = abs(o.x * q.dir.y - o.y * q.dir.x);
    if (ax > -q.r * 0.6 && ax < q.r * 2.2 && side < q.r) { v = mix(v, q.dir * 330.0 * u.vs * q.power, 0.55 * (1.0 - smoothstep(0.7, 1.0, side / q.r))); }
  }
  if (u.tool == T_TORCH && distance(vec2f(p), u.bb) < u.br * 0.6) { v = mix(v, vec2f(u.bv.x * 0.4, -60.0), 0.15); }
  v = mix(v, m.xy, clamp(m.z * 1.2, 0.0, 1.0));            // dragged along by falling matter
  v *= 1.0 - 0.12 * u.fdt;
  let l = length(v); if (l > 700.0) { v *= 700.0 / l; }
  textureStore(outTex, p, vec4f(v, 0.0, 0.0));
}`;

export const GAS_SCALAR = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var V: texture_2d<f32>;
@group(0) @binding(2) var S: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var<storage, read> F0: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> src: array<atomic<i32>>;
@group(0) @binding(6) var<storage, read> Ta: array<f32>;
@group(0) @binding(7) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(8) var<uniform> devs: array<Dev, 16>;
${CELL}${BURN}
fn catmull(uv: vec2f) -> vec4f {                           // sharp advection, clamped so it cannot overshoot
  let p = uv * u.dim - 0.5; let i = floor(p); let f = p - i;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f)); let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f)); let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2; let t0 = (i - 0.5) / u.dim; let t3 = (i + 2.5) / u.dim; let t12 = (i + 0.5 + w2 / w12) / u.dim;
  var r = textureSampleLevel(S, samp, vec2f(t12.x, t0.y), 0.0) * w12.x * w0.y + textureSampleLevel(S, samp, vec2f(t0.x, t12.y), 0.0) * w0.x * w12.y
    + textureSampleLevel(S, samp, t12, 0.0) * w12.x * w12.y + textureSampleLevel(S, samp, vec2f(t3.x, t12.y), 0.0) * w3.x * w12.y
    + textureSampleLevel(S, samp, vec2f(t12.x, t3.y), 0.0) * w12.x * w3.y;
  r /= w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  let q = vec2i(i); let hi = vec2i(u.dim) - 1;
  let a = textureLoad(S, clamp(q, vec2i(0), hi), 0); let b = textureLoad(S, clamp(q + vec2i(1, 0), vec2i(0), hi), 0);
  let c = textureLoad(S, clamp(q + vec2i(0, 1), vec2i(0), hi), 0); let d = textureLoad(S, clamp(q + 1, vec2i(0), hi), 0);
  return clamp(r, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); if (any(p >= vec2i(u.dim))) { return; }
  let k = cell(p); let c = vec2f(p) + 0.5; let v0 = textureLoad(V, p, 0).xy;
  let mid = textureSampleLevel(V, samp, (c - 0.5 * u.fdt * v0) / u.dim, 0.0).xy;
  var s = catmull((c - u.fdt * mid) / u.dim);
  let e = vec4f(f32(atomicExchange(&src[4u * k], 0)), f32(atomicExchange(&src[4u * k + 1u], 0)), f32(atomicExchange(&src[4u * k + 2u], 0)), f32(atomicExchange(&src[4u * k + 3u], 0))) / 65536.0;
  s.y += e.x; s.z += e.y; s.x += e.z; s.w = min(s.w + e.w * 900.0, 2300.0);
  if (e.y > 0.0 && e.w >= 0.0) { s.w = max(s.w, min(105.0, s.w + e.y * 90.0)); }
  for (var d = 0u; d < u.ndev; d++) {
    let q = devs[d]; let l = distance(vec2f(p), q.pos) / q.r;
    if (q.kind == D_HEAT && l < 1.6) { s.w = max(s.w, mix(s.w, 640.0, 0.25 * smoothstep(1.6, 0.8, l))); }
    if (q.kind == D_COOL && l < 1.6) { s.w = min(s.w, mix(s.w, -60.0, 0.25 * smoothstep(1.6, 0.8, l))); }
    if (q.kind == D_DRAIN && l < 1.2) { s = vec4f(s.xyz * 0.6, s.w); }
  }
  if (u.tool == T_TORCH) {
    let d = distance(vec2f(p), u.bb) / u.br;
    if (d < 1.0) { s.y += u.fdt * 5.0 * (1.0 - d) * (0.4 + hash(vec2u(gid.xy) + u.frame)); s.w = max(s.w, 1250.0 * smoothstep(1.0, 0.4, d)); }
  }
  if (u.tool == T_COOL && distance(vec2f(p), u.bb) < u.br) { s.w = max(s.w - 1500.0 * u.fdt, -60.0); s.y *= 0.9; }
  if (u.tool == T_ERASE && segDist(vec2f(p), u.ba, u.bb) < u.br) { s = vec4f(0.0, 0.0, 0.0, u.ambient); }
  let bn = burned(s);
  s.y -= bn; s.w += bn * 3300.0; s.x += bn * 0.16;
  let hot = (s.w + 273.0) / 1000.0;
  s.w -= u.fdt * ((s.w - u.ambient) * 0.55 + 170.0 * (hot * hot * hot * hot - 0.0074));   // mixing and radiation
  let phi = F0[k].x;
  s.w = mix(s.w, Ta[k], clamp(phi * 3.0 * u.fdt, 0.0, 0.3));
  s.x *= 1.0 - 0.16 * u.fdt; s.z *= 1.0 - select(0.05, 0.45, s.w < 6.0) * u.fdt; s.y *= 1.0 - 0.3 * u.fdt;
  if (phi > 0.9) { s = vec4f(s.xyz * (1.0 - 6.0 * u.fdt), s.w); }
  if (p.y < 2) { s = vec4f(s.xyz * 0.8, mix(s.w, u.ambient, 0.2)); }
  textureStore(outTex, p, vec4f(clamp(s.xyz, vec3f(0.0), vec3f(6.0)), clamp(s.w, -190.0, 2300.0)));
}`;

export const DIVERGENCE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var V: texture_2d<f32>;
@group(0) @binding(2) var S: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> F0: array<vec4f>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;
${CELL}${BURN}
fn vel(p: vec2i) -> vec2f {
  if (p.x < 1 || p.x >= i32(u.dim.x) - 1 || p.y >= i32(u.dim.y) - 1) { return vec2f(0.0); }
  return textureLoad(V, clamp(p, vec2i(0), vec2i(u.dim) - 1), 0).xy;
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); if (any(p >= vec2i(u.dim))) { return; }
  let d = 0.5 * (vel(p + vec2i(1, 0)).x - vel(p - vec2i(1, 0)).x + vel(p + vec2i(0, 1)).y - vel(p - vec2i(0, 1)).y);
  let s = textureLoad(S, p, 0);
  let blocked = select(0.0, 1.0, F0[cell(p)].x > 0.75);
  textureStore(outTex, p, vec4f(d - burned(s) / u.fdt * 5.0, blocked, 0.0, 0.0));
}`;

export const PRESSURE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var D: texture_2d<f32>;
@group(0) @binding(2) var Pin: texture_2d<f32>;
@group(0) @binding(3) var outTex: texture_storage_2d<r32float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); let hi = vec2i(u.dim) - 1; if (any(p > hi)) { return; }
  let d = textureLoad(D, p, 0); let c = textureLoad(Pin, p, 0).x;
  if (d.y > 0.5) { textureStore(outTex, p, vec4f(c * 0.9)); return; }
  var s = 0.0;
  let o = array<vec2i, 4>(vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1));
  for (var i = 0; i < 4; i++) {
    let q = p + o[i];
    if (q.y < 0) { continue; }                             // open sky
    if (any(q > hi) || q.x < 0 || textureLoad(D, q, 0).y > 0.5) { s += c; } else { s += textureLoad(Pin, q, 0).x; }
  }
  textureStore(outTex, p, vec4f((s - d.x) * 0.25));
}`;

export const PROJECT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var V: texture_2d<f32>;
@group(0) @binding(2) var D: texture_2d<f32>;
@group(0) @binding(3) var Pin: texture_2d<f32>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;
fn pr(q: vec2i, c: f32) -> f32 {
  let hi = vec2i(u.dim) - 1; if (q.y < 0) { return 0.0; }
  if (any(q > hi) || q.x < 0 || textureLoad(D, q, 0).y > 0.5) { return c; }
  return textureLoad(Pin, q, 0).x;
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); if (any(p >= vec2i(u.dim))) { return; }
  var v = textureLoad(V, p, 0).xy;
  if (textureLoad(D, p, 0).y < 0.5) {
    let c = textureLoad(Pin, p, 0).x;
    v -= 0.5 * vec2f(pr(p + vec2i(1, 0), c) - pr(p - vec2i(1, 0), c), pr(p + vec2i(0, 1), c) - pr(p - vec2i(0, 1), c));
  }
  textureStore(outTex, p, vec4f(v, 0.0, 0.0));
}`;

// ---------- living matter ----------
// Each growing tip lays down stem particles behind it, leans towards the light, branches, leafs and finally flowers.
export const GROW = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> pa: array<PA>;
@group(0) @binding(2) var<storage, read_write> pb: array<PB>;
@group(0) @binding(3) var<storage, read_write> free: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read> F0: array<vec4f>;
@group(0) @binding(5) var<storage, read> F2: array<vec4f>;
fn put(p: vec2f, id: u32, g: vec2f) {
  if (any(p < vec2f(4.0)) || any(p > u.dim - 5.0)) { return; }
  let n = atomicSub(&free[0], 1); if (n <= 0) { atomicAdd(&free[0], 1); return; }
  let i = u32(atomicLoad(&free[n]));
  pa[i] = PA(p, vec2f(0.0), vec4f(0.0));
  pb[i] = PB(vec3f(1.0, 1.0, 0.0), 0.0, 20.0, id, pack2x16float(g), 0.0);
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  let id = pb[i].id; if ((id & 255u) != M_PLANT || (id & TIP) == 0u) { return; }
  let r = hash(vec2u(i, u.frame * 3u)); let T = pb[i].temp;
  if (T < 3.0 || T > 60.0 || r > u.fdt * 26.0) { return; }
  let r1 = hash(vec2u(i + 11u, u.frame)); let r2 = hash(vec2u(i + 29u, u.frame)); let r3 = hash(vec2u(i + 71u, u.frame));
  let g = unpack2x16float(pb[i].rest); let p = pa[i].pos; let sd = id & 0xffff0000u; let base = M_PLANT | ANCHOR | sd;
  var ang = g.x + (r1 - 0.5) * 0.75; ang = mix(ang, -1.5708, 0.09);
  let dir = vec2f(cos(ang), sin(ang)); let look = p + dir * 2.0; let W = u32(u.dim.x);
  let k = u32(clamp(look.y, 0.0, u.dim.y - 1.0)) * W + u32(clamp(look.x, 0.0, u.dim.x - 1.0));
  if (F0[k].x > 0.85 && F2[k].z < 0.3 && F0[k].z < 0.3) {  // something solid ahead: feel along it
    pb[i].rest = pack2x16float(vec2f(g.x + select(-0.7, 0.7, r2 > 0.5), g.y - 0.3)); return;
  }
  pb[i].id = id & ~TIP;
  let side = vec2f(-dir.y, dir.x) * select(-1.0, 1.0, r2 > 0.5); let np = p + dir * 0.55;
  if (g.y <= 0.5) {                                        // done growing: open a flower, or a last leaf
    if (((id >> 16u) & 3u) != 0u) {
      for (var j = 0; j < 9; j++) { let a = f32(j) * 0.785; put(np + select(vec2f(cos(a), sin(a)) * 1.25, vec2f(0.0), j == 8), base | FLOWER | select(0u, LEAF, j == 8), vec2f(0.0)); }
    }
    return;
  }
  put(np, base | TIP, vec2f(ang, g.y - 0.55));
  if (g.y > 26.0) { put(np + side * 0.5, base, vec2f(0.0)); }
  if (r3 < 0.13 && F2[k].z < 0.3) {                        // leaf blade
    let ld = normalize(side + dir * 0.55 + vec2f(0.0, 0.15)); let len = 3 + i32(r1 * 4.0);
    for (var j = 1; j <= len; j++) { let t = f32(j); put(np + ld * t * 0.6 + vec2f(0.0, t * t * 0.018), base | LEAF, vec2f(0.0)); if (j > 1 && j < len) { put(np + ld * t * 0.6 + vec2f(-ld.y, ld.x) * 0.5, base | LEAF, vec2f(0.0)); } }
  } else if (r3 > 0.975 && g.y > 14.0) { put(np + side * 0.4, base | TIP, vec2f(ang + select(-0.75, 0.75, r2 > 0.5), g.y * 0.55)); }
}`;

// ---------- listening ----------
// What would this make noise? Matter at rest keeps its velocity and matter in free fall gains exactly g, so any other
// change of velocity is a collision, scrape or splash. Breaking, boiling and detonating show up as changes of state.
export const SOUND = { WATER: 0, GRAIN: 1, RUBBLE: 2, SNOW: 3, THICK: 4, STONE: 5, WOOD: 6, METAL: 7, GLASS: 8, SOFT: 9,
  BREAK_STONE: 10, BREAK_GLASS: 11, BREAK_WOOD: 12, FIRE: 13, BOIL: 14, BLAST: 15, FIZZ: 16, CREAK: 17 };
export const SOUND_COUNT = 18;
//               -  sand wat sto woo oil lav sno ice pow aci gel gla mgl met mme bla ash soi c4 he see pla coa wax mwx the nit mer wco con rub
const HIT =   [99, 1, 0, 5, 6, 0, 4, 3, 5, 1, 0, 9, 8, 4, 7, 4, 99, 1, 1, 9, 99, 1, 99, 2, 9, 0, 1, 0, 0, 4, 5, 9];
const BREAK = [99, 99, 99, 10, 12, 99, 99, 99, 11, 99, 99, 99, 11, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 10, 99, 99, 99, 99, 99, 10, 99];
export const LISTEN = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> ear: array<vec2u>;      // last frame's velocity and id
@group(0) @binding(5) var<storage, read_write> heard: array<atomic<i32>>;
const HIT = array<u32, 32>(${HIT.map((v) => v + 'u').join(', ')});
const BREAK = array<u32, 32>(${BREAK.map((v) => v + 'u').join(', ')});
var<workgroup> acc: array<atomic<i32>, ${SOUND_COUNT * 2}>;            // summed per workgroup, so the shared totals see little traffic
fn hear(c: u32, e: f32, x: f32) { atomicAdd(&acc[2u * c], i32(e * 4.0)); atomicAdd(&acc[2u * c + 1u], i32(e * 4.0 * x)); }
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(local_invocation_index) li: u32) {
  let i = gid.x;
  if (i < u.maxP) {
    let id = pb[i].id; let old = ear[i]; let was = old.y; let m = id & 255u; let wm = was & 255u; let v = pa[i].vel; let x = clamp(pa[i].pos.x / u.dim.x, 0.0, 1.0);
    if (id != 0u || was != 0u) { ear[i] = vec2u(pack2x16float(v / 8.0), id); }
    let n = 1.0 / (u.vs * u.vs);                          // the same splash holds more particles on a finer grid
    if (wm != 0u && m == 0u && u.tool != T_ERASE) {
      if (mats[wm].hiLat > 0.0 && mats[wm].hiTo == 0.0 && pb[i].temp > mats[wm].hiT - 5.0) { hear(14u, 10.0 * n, x); } else if (wm == M_ACID) { hear(16u, 10.0 * n, x); }
    }
    if ((m == M_BLAST || m == M_BLAST_HE) && m != wm) { hear(15u, select(10.0, 30.0, m == M_BLAST_HE) * n, x); }
    if (m != 0u && m == wm) {
      let mat = mats[m];
      if (mat.burnT > 0.0 && mat.burnRate < 50.0 && pb[i].temp > mat.burnT) { hear(13u, 10.0 * n * min(1.0, 0.3 + mat.burnRate), x); }
      if ((id & BROKEN) != 0u && (was & BROKEN) == 0u && BREAK[m] < 99u) { hear(BREAK[m], 10.0 * n, x); }
      if ((id & ANCHOR) == 0u && (was & ANCHOR) != 0u && u.tool != T_ERASE && m == 4u) { hear(17u, 10.0 * n, x); }
      if ((id & ANCHOR) == 0u && (was & ANCHOR) == 0u && (i & 3u) == 0u && HIT[m] < 99u) {
        let dv = v - unpack2x16float(old.x) * 8.0; let pace = max(u.fdt * 60.0, 0.05);
        let jolt = max(min(length(dv), length(dv - u.g * u.fdt)) / u.vs - 2.5 * pace, 0.0);
        if (jolt > 0.0) {
          var c = HIT[m]; if ((id & BROKEN) != 0u && c == 5u) { c = 2u; }
          hear(c, min(jolt * jolt / pace, 2500.0) * mat.rho * 4.0 * n, x);
        }
      }
    }
  }
  workgroupBarrier();
  if (li < ${SOUND_COUNT * 2}u) { let t = atomicLoad(&acc[li]); if (t != 0) { atomicAdd(&heard[li], t); } }
}`;

// ---------- rigid pieces ----------
// Loose solids are carried by the particle solver like everything else, but each connected piece then has its motion
// projected onto the nearest rigid one: same momentum, same angular momentum, no flexing.
// Two cells belong to one piece when they are neighbours now and were neighbours when the material was made.
const PIECE = /* wgsl */`
fn stiffPiece(id: u32) -> bool { let m = id & 255u; return m != 0u && m != M_PLANT && (id & (ANCHOR | BROKEN)) == 0u && mats[m].model == 3.0; }
fn restOf(r: u32) -> vec2f { return unpack2x16unorm(r) * 1024.0; }`;
export const LINK_SCATTER = COMMON + PIECE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> restSum: array<atomic<i32>>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP || !stiffPiece(pb[i].id)) { return; }
  let c = vec2u(round(pa[i].pos)); let k = c.y * u32(u.dim.x) + c.x; let r = restOf(pb[i].rest);
  atomicAdd(&restSum[4u * k], i32(r.x * 64.0)); atomicAdd(&restSum[4u * k + 1u], i32(r.y * 64.0)); atomicAdd(&restSum[4u * k + 2u], 1);
}`;
export const LINK_INIT = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> restSum: array<atomic<i32>>;
@group(0) @binding(2) var<storage, read_write> cellRest: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> root: array<atomic<u32>>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); if (gid.x >= W || gid.y >= u32(u.dim.y)) { return; } let k = gid.y * W + gid.x;
  let x = atomicExchange(&restSum[4u * k], 0); let y = atomicExchange(&restSum[4u * k + 1u], 0); let n = f32(atomicExchange(&restSum[4u * k + 2u], 0));
  cellRest[k] = vec4f(vec2f(f32(x), f32(y)) / 64.0 / max(n, 1.0), n, 0.0); atomicStore(&root[k], k);
}`;
export const LINK_UNION = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> cellRest: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> root: array<atomic<u32>>;
fn find(k: u32) -> u32 {
  var a = k;
  for (var i = 0; i < 4096; i++) { let p = atomicLoad(&root[a]); if (p == a) { break; } let g = atomicLoad(&root[p]); atomicMin(&root[a], g); a = g; }
  return a;
}
fn join(k: u32, n: u32, reach: f32) {
  if (cellRest[n].z == 0.0 || distance(cellRest[k].xy, cellRest[n].xy) > reach) { return; }
  var a = k; var b = n;
  for (var i = 0; i < 256; i++) {
    a = find(a); b = find(b); if (a == b) { return; }
    let hi = max(a, b); let lo = min(a, b); let was = atomicMin(&root[hi], lo); if (was == hi) { return; } a = was; b = lo;
  }
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); if (gid.x < 1u || gid.x + 1u >= W || gid.y + 1u >= u32(u.dim.y)) { return; } let k = gid.y * W + gid.x;
  if (cellRest[k].z == 0.0) { return; }
  join(k, k + 1u, 2.3); join(k, k + W, 2.3); join(k, k + W + 1u, 2.9); join(k, k + W - 1u, 2.9);    // the furthest apart two particles in neighbouring cells can be, however the piece is turned
}`;
export const LINK_FLATTEN = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read_write> root: array<atomic<u32>>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); if (gid.x >= W || gid.y >= u32(u.dim.y)) { return; } let k = gid.y * W + gid.x;
  var a = atomicLoad(&root[k]); for (var i = 0; i < 4096; i++) { let p = atomicLoad(&root[a]); if (p == a) { break; } a = p; } atomicStore(&root[k], a);
}`;
export const LINK_ASSIGN = COMMON + PIECE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read> cellRest: array<vec4f>;
@group(0) @binding(5) var<storage, read> root: array<u32>;
@group(0) @binding(6) var<storage, read_write> piece: array<vec2u>;    // (root cell + 1, how long the piece has been still)
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; }
  if (!stiffPiece(pb[i].id)) { if (piece[i].x != 0u) { piece[i] = vec2u(0u); } return; }
  let c = vec2u(round(pa[i].pos)); let k = c.y * u32(u.dim.x) + c.x;
  piece[i].x = select(0u, root[k] + 1u, distance(restOf(pb[i].rest), cellRest[k].xy) < 1.9);
}`;
// Totals are fixed-point sums; a random offset before rounding keeps them unbiased however large the piece is.
const TOTAL = /* wgsl */`
fn put(k: u32, c: u32, v: f32, d: f32) { atomicAdd(&total[8u * k + c], i32(floor(v + d))); }
fn origin(k: u32) -> vec2f { let W = u32(u.dim.x); return vec2f(f32(k % W), f32(k / W)); }`;
export const RIGID_SUM = COMMON + PIECE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read> cellRest: array<vec4f>;
@group(0) @binding(5) var<storage, read> piece: array<vec2u>;
@group(0) @binding(6) var<storage, read_write> total: array<atomic<i32>>;
@group(0) @binding(7) var<storage, read> F1: array<vec4f>;
${TOTAL}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; } let id = piece[i].x; if (id == 0u) { return; }
  let k = id - 1u; let p = pa[i]; let m = mats[pb[i].id & 255u].rho * V0; let d = hash(vec2u(i, u.frame)); let e = 1.0 - d;
  let x = p.pos - origin(k); let q = restOf(pb[i].rest) - cellRest[k].xy;
  put(k, 0u, m * 1024.0, d); put(k, 1u, m * x.x * 64.0, d); put(k, 2u, m * x.y * 64.0, e); put(k, 3u, m * p.vel.x * 32.0, d); put(k, 4u, m * p.vel.y * 32.0, e);
  put(k, 5u, m * q.x * 64.0, d); put(k, 6u, m * q.y * 64.0, e);
  let W = i32(u.dim.x); let c = clamp(vec2i(round(p.pos)), vec2i(3), vec2i(u.dim) - 4); let j = c.y * W + c.x;
  if (max(max(F1[j + 2 * W].w, F1[j - 2 * W].w), max(F1[j - 2].w, F1[j + 2].w)) > 0.05) { atomicAdd(&total[8u * k + 7u], 1); }
}`;
export const RIGID_MEAN = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> root: array<u32>;
@group(0) @binding(2) var<storage, read> cellRest: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> total: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> body: array<vec4f>;       // [centre, rest centre] [velocity, spin, mass] [cos, sin, jolt, touching support]
fn take(k: u32, c: u32) -> f32 { return f32(atomicExchange(&total[8u * k + c], 0)); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); if (gid.x >= W || gid.y >= u32(u.dim.y)) { return; } let k = gid.y * W + gid.x;
  if (root[k] != k || cellRest[k].z == 0.0) { return; }
  let M = max(take(k, 0u) / 1024.0, 1e-4); let x = vec2f(take(k, 1u), take(k, 2u)) / (64.0 * M); let v = vec2f(take(k, 3u), take(k, 4u)) / (32.0 * M); let q = vec2f(take(k, 5u), take(k, 6u)) / (64.0 * M);
  body[3u * k] = vec4f(x + vec2f(gid.xy), q + cellRest[k].xy); body[3u * k + 1u] = vec4f(v, 0.0, M); body[3u * k + 2u] = vec4f(1.0, 0.0, 0.0, take(k, 7u));
}`;
export const RIGID_TURN = COMMON + PIECE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
@group(0) @binding(4) var<storage, read> piece: array<vec2u>;
@group(0) @binding(5) var<storage, read_write> total: array<atomic<i32>>;
@group(0) @binding(6) var<storage, read> body: array<vec4f>;
${TOTAL}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; } let id = piece[i].x; if (id == 0u) { return; }
  let k = id - 1u; let p = pa[i]; let m = mats[pb[i].id & 255u].rho * V0; let d = hash(vec2u(i, u.frame)); let e = 1.0 - d;
  let B = body[3u * k]; let V = body[3u * k + 1u]; let f = 1500.0 / V.w; let r = p.pos - B.xy; let q = restOf(pb[i].rest) - B.zw; let v = p.vel - V.xy;
  put(k, 0u, f * (m * (r.x * v.y - r.y * v.x) + 0.25 * (p.Q.y - p.Q.z)), d);         // orbital plus each particle's own spin
  put(k, 1u, f * m * (dot(r, r) + 0.5), e); put(k, 2u, f * m * dot(q, r), d); put(k, 3u, f * m * (q.x * r.y - q.y * r.x), e); put(k, 4u, f * m * dot(v, v), d);
}`;
export const RIGID_SOLVE = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> root: array<u32>;
@group(0) @binding(2) var<storage, read> cellRest: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> total: array<atomic<i32>>;
@group(0) @binding(4) var<storage, read_write> body: array<vec4f>;
fn take(k: u32, c: u32) -> f32 { return f32(atomicExchange(&total[8u * k + c], 0)); }
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(u.dim.x); if (gid.x >= W || gid.y >= u32(u.dim.y)) { return; } let k = gid.y * W + gid.x;
  if (root[k] != k || cellRest[k].z == 0.0) { return; }
  let L = take(k, 0u); let I = max(take(k, 1u), 1.0); let cs = vec2f(take(k, 2u), take(k, 3u)); let E = take(k, 4u); let n = length(cs);
  body[3u * k + 1u].z = L / I;
  body[3u * k + 2u] = vec4f(select(vec2f(1.0, 0.0), cs / max(n, 1e-6), n > 1.0), sqrt(max(E - L * L / I, 0.0) / 1500.0), sqrt(I / 1500.0) * select(-1.0, 1.0, body[3u * k + 2u].w > 0.0));
}`;
export const RIGID_APPLY = COMMON + PIECE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read_write> pa: array<PA>;
@group(0) @binding(3) var<storage, read_write> pb: array<PB>;
@group(0) @binding(4) var<storage, read_write> piece: array<vec2u>;
@group(0) @binding(5) var<storage, read> body: array<vec4f>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= u.maxP) { return; } let id = piece[i].x; if (id == 0u) { return; }
  let k = id - 1u; var p = pa[i]; var b = pb[i]; let mat = mats[b.id & 255u]; let m = mat.rho * V0;
  let B = body[3u * k]; let V = body[3u * k + 1u]; let R = body[3u * k + 2u]; let r = p.pos - B.xy; let rest = restOf(b.rest); let q = rest - B.zw;
  let v = V.xy + V.z * vec2f(-r.y, r.x); let jolt = max(length(p.vel - v), 2.2 * R.z) / u.vs;
  if (mat.yieldS == 0.0) {                                // brittle: large cracks open first, then finer ones, and the chunks between them stay whole
    let weak = min(0.5 + 3.0 * smoothstep(0.03, 0.20, seam(rest * 0.055)), 0.9 + 3.0 * smoothstep(0.03, 0.25, seam(rest * 0.13 + 9.0)));
    if (jolt > mat.breakStrain * weak || (V.w < 6.0 * m && (b.id & 255u) != M_ICE)) { b.id |= BROKEN; b.b = vec3f(1.0, 1.0, 0.0); b.aux = 0.0; pb[i] = b; piece[i] = vec2u(0u); return; }     // splinters too small to be a piece join the rubble
  }
  let goal = B.xy + vec2f(R.x * q.x - R.y * q.y, R.y * q.x + R.x * q.y); let off = goal - p.pos; let far = length(off);
  if (far > select(1.0, 0.35, mat.yieldS > 0.0)) { b.rest = pack2x16unorm((B.zw + vec2f(R.x * r.x + R.y * r.y, R.x * r.y - R.y * r.x)) / 1024.0); }   // bent for good
  else { p.pos += off * 0.25; }
  p.vel = v; p.Q = vec4f(p.Q.x, 0.5 * (p.Q.y + p.Q.z), 0.5 * (p.Q.y + p.Q.z), p.Q.w) + vec4f(0.0, m * V.z, -m * V.z, 0.0);   // keep the stress, replace the spin
  let still = length(V.xy) + abs(V.z) * abs(R.w) < 3.0 * u.vs;
  let rested = select(0u, piece[i].y + 1u, still); piece[i].y = rested;
  if (R.w > 0.0 && f32(rested) * 4.0 * u.dt > 0.5) { b.id |= ANCHOR; p.vel = vec2f(0.0); p.Q = vec4f(0.0); b.b = vec3f(1.0, 1.0, 0.0); piece[i] = vec2u(0u); }
  pa[i] = p; pb[i] = b;
}`;
