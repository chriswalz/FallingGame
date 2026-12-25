// Rendering shaders: splats -> G-buffer -> 2D global illumination (radiance cascades) -> composite -> bloom -> tone map.
import { COMMON } from './shaders-sim.js';

const R = COMMON + /* wgsl */`
fn bb(T: f32) -> vec3f {                                    // incandescence of hot matter, tuned to blackbody hues
  let x = max(T - 470.0, 0.0) / 1000.0;
  return vec3f(5.2 * pow(x, 1.6), 1.75 * pow(x, 2.5), 0.5 * pow(x, 4.0));
}
fn dir4(i: u32) -> vec2f { let a = (f32(i) + 0.5) * 1.5707963; return vec2f(cos(a), sin(a)); }
`;
const FULL = /* wgsl */`
struct FV { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> FV {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return FV(vec4f(q * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), q);
}
`;

// Material colour in the frame the particle was created in, so wood grain and veins move with the body.
const SURFACE = /* wgsl */`
fn surface(m: u32, mat: Mat, id: u32, rest: u32, lat: f32, temp: f32) -> vec3f {
  let s = f32(id >> 16u) / 65535.0; var t = s;
  if (m == 22u) {
    var p = mix(mat.colA, mat.colB, fract(s * 7.0));
    if ((id & LEAF) != 0u) { p = mix(vec3f(0.17, 0.42, 0.07), vec3f(0.33, 0.50, 0.10), fract(s * 13.0)); }
    if ((id & FLOWER) != 0u) {
      let h = fract(s * 31.0); p = select(select(vec3f(0.86, 0.80, 0.86), vec3f(0.80, 0.16, 0.30), h < 0.66), vec3f(0.42, 0.24, 0.78), h < 0.33);
      if ((id & LEAF) != 0u) { p = vec3f(0.92, 0.62, 0.08); }
    }
    return mix(p, vec3f(0.03, 0.025, 0.02), smoothstep(0.02, 0.35, lat));
  }
  if (mat.model == 3.0 || mat.model == 4.0) {
    let r = unpack2x16unorm(rest) * 1024.0;
    if (m == 4u) { let g = noise2(vec2f(r.x * 0.045, r.y * 0.95)); let k = noise2(vec2f(r.x * 0.02, r.y * 0.16) + 40.0); t = clamp(g * 0.75 + abs(fract(k * 5.0) - 0.5) * 0.7 - 0.05 + s * 0.12, 0.0, 1.0); }
    else if (m == 3u) { t = clamp((fbm(r * 0.11) - 0.3) * 1.7 + (1.0 - smoothstep(0.0, 0.09, seam(r * 0.13))) * 0.45 + s * 0.22, 0.0, 1.0); }
    else if (m == 14u) { t = clamp(noise2(vec2f(r.x * 0.08, r.y * 1.9)) * 0.8 + s * 0.15, 0.0, 1.0); }
    else if (m == 30u) { t = clamp(fbm(r * 0.3) * 0.9 + s * 0.35 - 0.15, 0.0, 1.0); }
    else { t = clamp((fbm(r * 0.08) - 0.25) * 1.6, 0.0, 1.0); }
  }
  var c = mix(mat.colA, mat.colB, t);
  if (m == 1u) { if (s > 0.93) { c = vec3f(0.92, 0.80, 0.62); } else if (s < 0.05) { c = vec3f(0.30, 0.19, 0.12); } }
  if (m == 26u && s > 0.6) { c = vec3f(0.62, 0.62, 0.64); }
  if (m == 18u && s > 0.95) { c = vec3f(0.42, 0.36, 0.29); }
  if (m == 1u || m == 18u || m == 17u) { let w = unpack2x16float(rest).x; c *= 1.0 - 0.42 * smoothstep(0.02, 0.4, w); }
  if (m == 4u) { c = mix(c, vec3f(0.022, 0.02, 0.019), smoothstep(0.03, 0.5, lat + smoothstep(220.0, 420.0, temp) * 0.3)); }
  return c;
}
`;

export const SPLAT = R + SURFACE + /* wgsl */`
override CLS: f32 = 2.0;
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
struct O { @builtin(position) p: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) c: vec4f, @location(2) @interpolate(flat) d: vec4f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> O {
  var o: O; o.p = vec4f(2.0, 2.0, 2.0, 1.0);
  let b = pb[i]; let m = b.id & 255u; let mat = mats[m];
  if (m == 0u || mat.cls != CLS || (b.id & BROKEN) != 0u) { return o; }
  let a = pa[i]; let q = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
  let r = select(1.15, 1.45, CLS == 3.0);
  let s = (a.pos + q * r + 0.5) / u.dim;
  o.p = vec4f(s * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0); o.q = q;
  let nrm = 3.0 / (12.566 * r * r);
  o.c = vec4f(surface(m, mat, b.id, b.rest, b.lat, b.temp), nrm);
  if (CLS == 3.0) {
    let sp = length(a.vel);
    let foam = select(0.0, smoothstep(150.0, 480.0, sp / u.vs), m == 2u);
    let sd = f32(b.id >> 16u) / 65535.0;
    o.d = vec4f(b.temp * (1.0 - 0.10 * sd) / 1000.0, mat.opacity, foam, mat.sigma);
  } else { o.d = vec4f(b.temp / 1000.0, mat.gloss, mat.trans, mat.sigma); }
  return o;
}
struct T { @location(0) a: vec4f, @location(1) b: vec4f }
@fragment fn fs(v: O) -> T {
  let r = 1.0 - dot(v.q, v.q); if (r <= 0.0) { discard; }
  let w = r * r * v.c.a;
  return T(vec4f(v.c.rgb * w, w), v.d * w);
}`;

export const GRAIN = R + SURFACE + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> mats: array<Mat, 32>;
@group(0) @binding(2) var<storage, read> pa: array<PA>;
@group(0) @binding(3) var<storage, read> pb: array<PB>;
struct O { @builtin(position) p: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) c: vec4f, @location(2) @interpolate(flat) d: vec4f, @location(3) @interpolate(flat) s: f32 }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> O {
  var o: O; o.p = vec4f(2.0, 2.0, 2.0, 1.0);
  let b = pb[i]; let m = b.id & 255u; let mat = mats[m]; o.s = mat.sigma; let broken = (b.id & BROKEN) != 0u;
  if (m == 0u || !(mat.cls == 1.0 || (broken && mat.cls == 2.0))) { return o; }
  let q = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0; let s = f32(b.id >> 16u) / 65535.0;
  let px = u.res.y / u.dim.y; let r = mat.size * (0.82 + 0.4 * fract(s * 7.0));
  o.q = q * (1.0 + 0.7 / (r * px));
  let c = (pa[i].pos + o.q * r + 0.5) / u.dim;
  o.p = vec4f(c * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
  o.c = vec4f(surface(m, mat, b.id, b.rest, b.lat, b.temp), r * px);
  let tilt = fract(s * 53.0) * 6.2832;
  o.d = vec4f(cos(tilt) * 0.35, sin(tilt) * 0.35, mat.gloss + select(0.0, 0.7, s > 0.965), b.temp);
  return o;
}
struct T { @location(0) a: vec4f, @location(1) b: vec4f, @location(2) c: vec4f }
@fragment fn fs(v: O) -> T {
  let l = length(v.q); let al = clamp((1.0 - l) * v.c.a + 0.5, 0.0, 1.0); if (al <= 0.0) { discard; }
  let n = clamp(v.q * 0.75 + v.d.xy, vec2f(-1.0), vec2f(1.0));
  let edge = 1.0 - 0.38 * smoothstep(0.45, 1.05, l);
  return T(vec4f(v.c.rgb * edge, al), vec4f(n * 0.5 + 0.5, v.d.z, al), vec4f(clamp(v.d.w / 3000.0, 0.0, 1.0), 0.0, v.s, al));
}`;

// Back wall and rock: generated once per resize.
export const BAKE = R + FULL + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
struct T { @location(0) a: vec4f, @location(1) b: vec4f }
@fragment fn fs(v: FV) -> T {
  let p = v.uv * u.dim * (216.0 / u.dim.y);
  // cast plaster: broad mottling and trowel streaks
  let m = fbm(p * 0.018 + 3.0); let s = fbm(vec2f(p.x * 0.03, p.y * 0.14) + 9.0); let f = fbm(p * 0.55);
  let hgt = m * 0.45 + s * 0.3 + f * 0.25;
  let c = mix(vec3f(0.215, 0.20, 0.185), vec3f(0.33, 0.31, 0.285), clamp(hgt * 1.5 - 0.2, 0.0, 1.0));
  // stratified bedrock
  let wv = p + vec2f(fbm(p * 0.05) * 8.0, fbm(p * 0.05 + 70.0) * 8.0);
  let e = seam(vec2f(wv.x * 0.055, wv.y * 0.10)); let l = fbm(vec2f(wv.x * 0.02, wv.y * 0.28)); let g = fbm(p * 0.7 + 8.0);
  let crack = 1.0 - smoothstep(0.0, 0.10, e);
  let rh = l * 0.5 + g * 0.4 + smoothstep(0.0, 0.4, e) * 0.5;
  let rc = mix(vec3f(0.145, 0.135, 0.13), vec3f(0.37, 0.33, 0.295), clamp(l * 0.8 + g * 0.6 - 0.25, 0.0, 1.0)) * (1.0 - 0.6 * crack);
  return T(vec4f(c, hgt), vec4f(rc, clamp(rh * 0.7, 0.0, 1.0)));
}`;

export const WALLTEX = COMMON + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<storage, read> wall: array<u32>;
@group(0) @binding(2) var outTex: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var<storage, read> F0: array<vec4f>;
@group(0) @binding(4) var<storage, read> F1: array<vec4f>;
fn solid(p: vec2i) -> f32 {
  let d = vec2i(u.dim); if (p.y >= d.y - 3) { return 1.0; }
  let q = clamp(p, vec2i(0), d - 1); return f32(wall[u32(q.y) * u32(d.x) + u32(q.x)]);
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy); if (any(p >= vec2i(u.dim))) { return; }
  var s = 0.0; var n = 0.0;
  for (var y = -2; y <= 2; y++) { for (var x = -2; x <= 2; x++) {
    let w = exp(-f32(x * x + y * y) * 0.42); s += w * solid(p + vec2i(x, y)); n += w;
  } }
  let k = gid.y * u32(u.dim.x) + gid.x;                   // also carries temperature, fill and support for the data views
  textureStore(outTex, p, vec4f(s / n, F0[k].y, F0[k].x, F1[k].w));
}`;

const CUBIC = /* wgsl */`
fn cubic(t: texture_2d<f32>, uv: vec2f, d: vec2f) -> vec4f {   // smooth B-spline upsampling in four taps
  let p = uv * d - 0.5; let i = floor(p); let f = p - i; let f2 = f * f; let f3 = f2 * f;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0; let w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0; let w3 = f3 / 6.0;
  let g0 = w0 + w1; let g1 = 1.0 - g0; let h0 = (i - 0.5 + w1 / g0) / d; let h1 = (i + 1.5 + w3 / g1) / d;
  return (textureSampleLevel(t, samp, h0, 0.0) * g0.x + textureSampleLevel(t, samp, vec2f(h1.x, h0.y), 0.0) * g1.x) * g0.y
    + (textureSampleLevel(t, samp, vec2f(h0.x, h1.y), 0.0) * g0.x + textureSampleLevel(t, samp, h1, 0.0) * g1.x) * g1.y;
}
`;

// G-buffer: A = albedo, coverage   B = normal.xy, gloss, coverage   C = temperature/3000, translucency, light extinction
export const GBUFFER = R + FULL + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var solid0: texture_2d<f32>;
@group(0) @binding(3) var solid1: texture_2d<f32>;
@group(0) @binding(4) var wallTex: texture_2d<f32>;
@group(0) @binding(5) var rock: texture_2d<f32>;
${CUBIC}
struct T { @location(0) a: vec4f, @location(1) b: vec4f, @location(2) c: vec4f }
@fragment fn fs(v: FV) -> T {
  let px = 1.0 / u.res; let cell = 1.0 / u.dim;
  let s = textureSampleLevel(solid0, samp, v.uv, 0.0);
  let e = 1.6 * px;
  let gs = vec2f(textureSampleLevel(solid0, samp, v.uv + vec2f(e.x * 2.0, 0.0), 0.0).a - textureSampleLevel(solid0, samp, v.uv - vec2f(e.x * 2.0, 0.0), 0.0).a,
                 textureSampleLevel(solid0, samp, v.uv + vec2f(0.0, e.y * 2.0), 0.0).a - textureSampleLevel(solid0, samp, v.uv - vec2f(0.0, e.y * 2.0), 0.0).a);
  let sw = fwidth(s.a) + 0.03; let sc = smoothstep(0.42 - sw, 0.42 + sw, s.a);
  var o = T(vec4f(0.0), vec4f(0.5, 0.5, 0.0, 0.0), vec4f(0.0));
  let r = textureSampleLevel(rock, samp, v.uv, 0.0);
  let w0 = cubic(wallTex, v.uv, u.dim).x; let wv = w0 + (r.a - 0.4) * 0.12;
  let ww = fwidth(wv) + 0.02; let wc = smoothstep(0.40 - ww, 0.40 + ww, wv);
  if (sc > 0.0) {
    let p = textureSampleLevel(solid1, samp, v.uv, 0.0) / max(s.a, 1e-3); let c = s.rgb / max(s.a, 1e-3);
    let lum = dot(textureSampleLevel(solid0, samp, v.uv + px * 2.0, 0.0).rgb - textureSampleLevel(solid0, samp, v.uv - px * 2.0, 0.0).rgb, vec3f(0.6));
    let n = clamp(-gs * 3.4 * (1.0 - smoothstep(0.55, 0.85, s.a)) - vec2f(lum) * 0.8, vec2f(-1.0), vec2f(1.0));
    o = T(vec4f(c * (0.72 + 0.28 * smoothstep(0.42, 0.75, s.a)), sc), vec4f(n * 0.5 + 0.5, p.y, sc), vec4f(p.x / 3.0, p.z, p.w, sc));
  }
  if (wc > 0.0) {
    let gx = cubic(wallTex, v.uv + vec2f(cell.x, 0.0), u.dim).x - cubic(wallTex, v.uv - vec2f(cell.x, 0.0), u.dim).x;
    let gy = cubic(wallTex, v.uv + vec2f(0.0, cell.y), u.dim).x - cubic(wallTex, v.uv - vec2f(0.0, cell.y), u.dim).x;
    let bump = vec2f(textureSampleLevel(rock, samp, v.uv + vec2f(px.x * 1.5, 0.0), 0.0).a - textureSampleLevel(rock, samp, v.uv - vec2f(px.x * 1.5, 0.0), 0.0).a,
                     textureSampleLevel(rock, samp, v.uv + vec2f(0.0, px.y * 1.5), 0.0).a - textureSampleLevel(rock, samp, v.uv - vec2f(0.0, px.y * 1.5), 0.0).a);
    let n = clamp(-vec2f(gx, gy) * 1.6 - bump * 3.0, vec2f(-1.0), vec2f(1.0));
    o.a = mix(o.a, vec4f(r.rgb, 1.0), wc); o.b = mix(o.b, vec4f(n * 0.5 + 0.5, 0.12, 1.0), wc); o.c = mix(o.c, vec4f(0.0, 0.0, 0.9, 1.0), wc);
  }
  return o;
}`;

// Everything that blocks, scatters or emits light, at lighting resolution: rgb = emission density, a = extinction per cell.
export const LIGHT_SCENE = R + FULL + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var gA: texture_2d<f32>;
@group(0) @binding(3) var gC: texture_2d<f32>;
@group(0) @binding(4) var liq0: texture_2d<f32>;
@group(0) @binding(5) var liq1: texture_2d<f32>;
@group(0) @binding(6) var S: texture_2d<f32>;
@group(0) @binding(7) var c0: texture_2d<f32>;
@group(0) @binding(8) var sun: texture_2d<f32>;
@fragment fn fs(v: FV) -> @location(0) vec4f {
  let h = 0.25 / (u.probes * 2.0);
  var a = vec4f(0.0); var c = vec4f(0.0);
  for (var i = 0; i < 4; i++) {
    let o = v.uv + h * vec2f(f32(i & 1) * 2.0 - 1.0, f32(i >> 1) * 2.0 - 1.0);
    let k = textureSampleLevel(gA, samp, o, 0.0); a += vec4f(k.rgb * k.a, k.a) * 0.25; c += textureSampleLevel(gC, samp, o, 0.0) * 0.25;
  }
  var E = vec3f(0.0); var ext = 0.0;
  let hp = 0.5 / (u.probes * 2.0); let q = clamp(v.uv * 0.5, hp, 0.5 - hp);
  let flu = 0.25 * (textureSampleLevel(c0, samp, q, 0.0) + textureSampleLevel(c0, samp, q + vec2f(0.5, 0.0), 0.0)
    + textureSampleLevel(c0, samp, q + vec2f(0.0, 0.5), 0.0) + textureSampleLevel(c0, samp, q + 0.5, 0.0)).rgb;
  let lit = flu + u.sunCol.rgb * mix(textureSampleLevel(sun, samp, v.uv, 0.0).r, 0.55, u.front) * 0.32;
  if (a.a > 0.01) { let s = c.b * a.a; ext += s; E += s * ((a.rgb / a.a) * lit * 0.85 + bb(c.r * 3000.0) * 0.8); }
  let l = textureSampleLevel(liq0, samp, v.uv, 0.0);
  let lc = smoothstep(0.25, 0.55, l.a) * (1.0 - a.a * 0.6);
  if (lc > 0.0) {
    let p = textureSampleLevel(liq1, samp, v.uv, 0.0) / max(l.a, 1e-3); let s = p.w * lc + p.z * 0.2 * lc;
    ext += s; E += s * ((l.rgb / max(l.a, 1e-3)) * lit * 1.2 + p.z * 0.3 * lit) + max(s, 0.5) * bb(p.x * 1000.0) * 0.8 * lc;
  }
  let g = textureSampleLevel(S, samp, v.uv, 0.0); let gs = g.x * 0.10 + g.z * 0.02;
  ext += gs; E += gs * lit * vec3f(0.35) + g.z * 0.02 * lit * 0.5;
  E += bb(g.w) * 0.05 * smoothstep(420.0, 900.0, g.w) * (1.0 - a.a);
  return vec4f(min(E, vec3f(40.0)), min(ext, 4.0));
}`;

export const MIP = FULL + /* wgsl */`
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@fragment fn fs(v: FV) -> @location(0) vec4f { return textureSampleLevel(t, samp, v.uv, 0.0); }`;

// Direct sun or moon light: optical depth marched towards the light, with a small penumbra.
export const SUN = R + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var scene: texture_2d<f32>;
@group(0) @binding(3) var outTex: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let d = u.probes * 2.0; if (any(vec2f(gid.xy) >= d)) { return; }
  let p0 = (vec2f(gid.xy) + 0.5) / d * u.dim; let cell = d.y / u.dim.y;
  var od = 0.0; var t = 1.3; let j = hash(gid.xy);
  t += j * 0.4;
  for (var i = 0; i < 90; i++) {
    let ds = 0.55 + t * 0.022; let p = p0 + u.sunDir * t;
    if (p.y < 0.0 || p.x < 0.0 || p.x > u.dim.x) { break; }
    od += ds * textureSampleLevel(scene, samp, p / u.dim, max(0.0, log2(ds * cell) - 0.3)).a;
    if (od > 7.0) { break; }
    t += ds;
  }
  textureStore(outTex, gid.xy, vec4f(exp(-od * 0.8), 0.0, 0.0, 1.0));
}`;

// Radiance cascades: each level traces 4x more directions from 4x fewer probes over a 4x longer interval,
// then merges with the level above. Soft shadows, sky light and glowing matter, with no noise.
export const CASCADE = R + /* wgsl */`
override N: u32 = 0u;
override LAST: u32 = 5u;
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var scene: texture_2d<f32>;
@group(0) @binding(3) var upper: texture_2d<f32>;
@group(0) @binding(4) var outTex: texture_storage_2d<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let size = vec2u(u.probes) * 2u; if (any(gid.xy >= size)) { return; }
  let side = 2u << N; let np = size / side;                 // directions are tiled, probes are contiguous
  let tile = gid.xy / np; let probe = gid.xy - tile * np;
  let di = tile.y * side + tile.x; let ang = (f32(di) + 0.5) / f32(side * side) * 6.2831853;
  let dir = vec2f(cos(ang), sin(ang));
  let puv = (vec2f(probe) + 0.5) / vec2f(np); let p0 = puv * u.dim;
  let f4 = pow(4.0, f32(N)); let t0 = (f4 - 1.0) / 3.0 * 0.9; let len = f4 * 0.9;
  let steps = min(3u + N * 3u, 14u); let ds = len / f32(steps); let lod = max(0.0, log2(ds * u.probes.y * 2.0 / u.dim.y) - 0.5);
  var L = vec3f(0.0); var T = 1.0;
  for (var i = 0u; i < steps; i++) {
    let uv = (p0 + dir * (t0 + (f32(i) + 0.5) * ds)) / u.dim;
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { break; }
    let s = textureSampleLevel(scene, samp, uv, lod);
    let a = exp(-s.a * ds); L += T * s.rgb * select((1.0 - a) / max(s.a, 1e-4), ds, s.a < 1e-3); T *= a;
    if (T < 0.004) { T = 0.0; break; }
  }
  if (N == LAST) {
    let up = -dir.y;
    L += T * mix(u.skyCol.rgb * 0.10, u.skyCol.rgb, smoothstep(-0.25, 0.5, up));
  } else {
    let s2 = side * 2u; let n2 = vec2f(size / s2); var far = vec3f(0.0);
    let c = clamp(puv * n2, vec2f(0.5), n2 - 0.5);
    for (var j = 0u; j < 4u; j++) {
      let k = di * 4u + j; let t = vec2f(vec2u(k % s2, k / s2));
      far += textureSampleLevel(upper, samp, (t * n2 + c) / vec2f(size), 0.0).rgb;
    }
    L += T * far * 0.25;
  }
  textureStore(outTex, gid.xy, vec4f(L, 1.0));
}`;

export const COMPOSITE = R + FULL + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var gA: texture_2d<f32>;
@group(0) @binding(3) var gB: texture_2d<f32>;
@group(0) @binding(4) var gC: texture_2d<f32>;
@group(0) @binding(5) var liq0: texture_2d<f32>;
@group(0) @binding(6) var liq1: texture_2d<f32>;
@group(0) @binding(7) var S: texture_2d<f32>;
@group(0) @binding(8) var c0: texture_2d<f32>;
@group(0) @binding(9) var sun: texture_2d<f32>;
@group(0) @binding(10) var scene: texture_2d<f32>;
@group(0) @binding(11) var bg: texture_2d<f32>;
@group(0) @binding(12) var wallTex: texture_2d<f32>;
${CUBIC}
var<private> rad: array<vec3f, 4>;
fn thermal(T: f32) -> vec3f {
  let base = vec3f(0.035, 0.03, 0.11);
  if (T < 20.0) { return mix(base, vec3f(0.18, 0.62, 1.0), pow(clamp((20.0 - T) / 160.0, 0.0, 1.0), 0.6)); }
  var c = mix(base, vec3f(0.24, 0.03, 0.34), smoothstep(20.0, 100.0, T)); c = mix(c, vec3f(0.78, 0.07, 0.12), smoothstep(100.0, 420.0, T));
  c = mix(c, vec3f(1.25, 0.42, 0.03), smoothstep(420.0, 900.0, T)); return mix(c, vec3f(2.2, 1.9, 0.9), smoothstep(900.0, 1700.0, T));
}
fn gather(uv: vec2f) {
  let h = 0.5 / (u.probes * 2.0); let q = clamp(uv * 0.5, h, 0.5 - h);
  for (var i = 0u; i < 4u; i++) { rad[i] = textureSampleLevel(c0, samp, q + 0.5 * vec2f(f32(i & 1u), f32(i >> 1u)), 0.0).rgb; }
}
fn flat_() -> vec3f { return 0.25 * (rad[0] + rad[1] + rad[2] + rad[3]); }
fn irr(n: vec2f) -> vec3f {
  var e = vec3f(0.0); for (var i = 0u; i < 4u; i++) { e += rad[i] * (0.14 + 0.36 * max(0.0, dot(n, dir4(i)) + 0.25)); } return e;
}
fn spec(n: vec2f, gloss: f32) -> vec3f {
  var e = vec3f(0.0); for (var i = 0u; i < 4u; i++) { e += rad[i] * pow(max(dot(n, dir4(i)), 0.0), 3.0); } return e * gloss * 0.4;
}
@fragment fn fs(v: FV) -> @location(0) vec4f {
  let px = 1.0 / u.res; let cell = 1.0 / u.dim; let pos = v.uv * u.dim;
  // liquid surface shape
  let e = 2.5 * px;
  let l = textureSampleLevel(liq0, samp, v.uv, 0.0);
  let lg = vec2f(textureSampleLevel(liq0, samp, v.uv + vec2f(e.x, 0.0), 0.0).a - textureSampleLevel(liq0, samp, v.uv - vec2f(e.x, 0.0), 0.0).a,
                 textureSampleLevel(liq0, samp, v.uv + vec2f(0.0, e.y), 0.0).a - textureSampleLevel(liq0, samp, v.uv - vec2f(0.0, e.y), 0.0).a);
  let lw = fwidth(l.a) * 0.8 + 0.015; let lc = smoothstep(0.40 - lw, 0.40 + lw, l.a);
  let lp = textureSampleLevel(liq1, samp, v.uv, 0.0) / max(l.a, 1e-3);
  let edge = 1.0 - smoothstep(0.40, 0.85, l.a); let ln = clamp(-lg * 5.0, vec2f(-1.0), vec2f(1.0)) * edge;

  if (u.view > 0u) {                                      // data views: temperature, or how well each solid is held up
    let f = cubic(wallTex, v.uv, u.dim); let a = textureSampleLevel(gA, samp, v.uv, 0.0); let n = textureSampleLevel(gB, samp, v.uv, 0.0).xy * 2.0 - 1.0;
    let body = max(a.a, lc); let relief = 1.0 + dot(n, vec2f(-0.35, -0.6)) * 0.7 * a.a + edge * lc * 0.5;
    if (u.view == 1u) { return vec4f(thermal(mix(textureSampleLevel(S, samp, v.uv, 0.0).w, f.y, clamp(f.z * 1.6, 0.0, 1.0))) * relief * mix(0.75, 1.0, body) + 0.02 * body, 1.0); }
    let sup = f.w; let q = mix(vec3f(0.75, 0.05, 0.03), mix(vec3f(0.85, 0.50, 0.04), vec3f(0.06, 0.42, 0.30), smoothstep(0.35, 0.85, sup)), smoothstep(0.0, 0.30, sup));
    let fixed = smoothstep(0.02, 0.06, sup); let grey = vec3f(0.13) * (dot(a.rgb, vec3f(0.33)) + 0.35);
    return vec4f(mix(vec3f(0.02), mix(grey, q, fixed) * relief, body), 1.0);
  }

  // heat shimmer and refraction bend what lies behind
  let gx = textureSampleLevel(S, samp, v.uv + vec2f(cell.x, 0.0), 0.0).w - textureSampleLevel(S, samp, v.uv - vec2f(cell.x, 0.0), 0.0).w;
  let gy = textureSampleLevel(S, samp, v.uv + vec2f(0.0, cell.y), 0.0).w - textureSampleLevel(S, samp, v.uv - vec2f(0.0, cell.y), 0.0).w;
  var uv = v.uv + clamp(vec2f(gx, gy) * 0.0016, vec2f(-0.8), vec2f(0.8)) * cell * 0.7;
  let wob = vec2f(noise2(pos * 0.16 + vec2f(u.time * 0.7, 3.0)), noise2(pos * 0.16 + vec2f(9.0, u.time * 0.8))) - 0.5;
  uv += (ln * 2.2 + wob * 1.3) * cell * lc * (1.0 - lp.y * 0.8);

  gather(uv);
  // Key light in front of the scene: objects drop a short soft shadow on the wall just behind them.
  let k1 = textureSampleLevel(scene, samp, uv + vec2f(-1.6, -2.4) * cell, 1.6).a; let k2 = textureSampleLevel(scene, samp, uv + vec2f(-3.4, -5.2) * cell, 2.6).a;
  let drop = exp(-(k1 * 0.75 + k2 * 0.75));
  // It is a lamp, not a floodlight: brightest up and left of centre, falling away towards the corners.
  let lq = (v.uv - vec2f(0.44, 0.30)) * vec2f(u.dim.x / u.dim.y, 1.0);
  let key = u.sunCol.rgb * mix(1.0, 0.30 + 0.78 * exp(-dot(lq, lq) * 1.1), u.front);
  let sunT = mix(textureSampleLevel(sun, samp, uv, 0.0).r, drop, u.front);
  let occ = textureSampleLevel(scene, samp, uv, 3.0).a; let ao = mix(mix(0.52, 0.40, u.front), 1.0, exp(-occ * 1.9));
  var caus = 1.0;
  if (lc > 0.01 && lp.y < 0.6) {                          // sunlight focused by ripples
    let q = pos * 0.11 + wob * 1.2; let n1 = noise2(q + vec2f(u.time * 0.5, u.time * 0.2)); let n2 = noise2(q * 1.7 - vec2f(u.time * 0.4, 0.0));
    caus = mix(1.0, mix(0.72, 0.9, u.front) + mix(1.5, 0.7, u.front) * pow(1.0 - abs(n1 + n2 - 1.0), 7.0), lc);
  }

  // back wall, set a little behind the action
  let b = textureSampleLevel(bg, samp, uv, 0.0);
  let bn = vec2f(b.a - textureSampleLevel(bg, samp, uv + vec2f(px.x * 1.5, 0.0), 0.0).a, b.a - textureSampleLevel(bg, samp, uv + vec2f(0.0, px.y * 1.5), 0.0).a) * 5.0;
  let front = u.skyCol.rgb * mix(0.16, 0.07, u.front) + u.sunCol.rgb * mix(0.035, 0.012, u.front);
  var col = b.rgb * mix(1.0, 0.80, u.front) * (irr(bn) * mix(0.95, 0.62, u.front) + key * sunT * caus * mix(0.20 + 0.25 * dot(bn, u.sunDir), 0.21 + 0.22 * dot(bn, vec2f(-0.45, -0.75)), u.front) + front * 0.7) * mix(0.62, 1.0, exp(-occ * 0.9));

  // solids and grains
  let a = textureSampleLevel(gA, samp, uv, 0.0);
  if (a.a > 0.003) {
    let gb = textureSampleLevel(gB, samp, uv, 0.0); let gc = textureSampleLevel(gC, samp, uv, 0.0);
    let n = gb.xy * 2.0 - 1.0; let nl = mix(max(0.0, dot(n, u.sunDir) * 0.75 + 0.42), max(0.0, dot(n, vec2f(-0.35, -0.60)) + 0.62 * sqrt(max(0.0, 1.0 - dot(n, n)))), u.front);
    let sT = mix(max(sunT, textureSampleLevel(sun, samp, uv + (n * 0.8 + u.sunDir * 0.8) * cell, 0.0).r), 0.82, u.front);
    let sunE = key * sT * caus;
    let fr = max(0.0, 1.0 + dot(n, vec2f(-0.35, -0.65)) * 0.6);
    var c = a.rgb * (irr(n) * 1.25 + sunE * nl * 0.75 + front * fr) * ao;
    c += spec(n, gb.z) * (0.35 + 0.65 * ao) + sunE * pow(max(dot(n, u.sunDir), 0.0), 10.0) * gb.z * 0.45;
    if (gc.g > 0.02) {                                    // ice, glass, gel: see through, tinted, bright rims
      let rim = clamp(length(n), 0.0, 1.0); let r2 = uv + n * cell * 2.4; let bh = textureSampleLevel(bg, samp, r2, 0.0).rgb * (flat_() + key * sunT * 0.25 + front);
      let through = bh * mix(vec3f(1.0), a.rgb * 1.35, 0.75);
      c = mix(c, through + a.rgb * flat_() * 0.28 + (flat_() + sunE * 0.4) * rim * rim * 0.42 * gb.z, gc.g);
    }
    c += bb(gc.r * 3000.0) * 0.9;
    col = mix(col, c, a.a);
  }

  // liquids
  if (lc > 0.0) {
    let lit = flat_() + key * mix(sunT, 0.7, u.front) * 0.35;
    let c = l.rgb / max(l.a, 1e-3); let hot = lp.x * 1000.0;
    let tint = mix(vec3f(1.0), c / max(max(c.r, max(c.g, c.b)), 1e-3), 0.62);
    var q = col * tint * (1.0 - lp.y) + c * (lit + front) * lp.y * 1.35;
    q = mix(q, vec3f(0.86, 0.93, 0.95) * (lit + front) * 0.8, clamp(lp.z * 0.55, 0.0, 0.6));
    let up = max(0.0, dot(normalize(ln + vec2f(0.0, -1e-3)), vec2f(0.0, -1.0)));
    let fres = edge * edge * (0.25 + 0.75 * up);
    q += (u.skyCol.rgb * 0.20 * up + spec(ln, 1.0) * 0.55) * fres * (1.0 - 0.6 * smoothstep(500.0, 900.0, hot));
    q += key * sunT * pow(max(dot(ln, u.sunDir), 0.0), 6.0) * 0.8 * edge;
    if (hot > 450.0) {
      let crust = fbm(pos * 0.14 + vec2f(0.0, u.time * 0.05));
      q += bb(hot - 330.0 * smoothstep(0.42, 0.72, crust) * smoothstep(0.45, 0.9, l.a)) * 1.05;
    }
    col = mix(col, q, lc);
  }

  // gas: smoke and steam scatter the light field, flame adds its own
  let gw = (vec2f(noise2(pos * 0.35 + vec2f(0.0, u.time * 5.0)), noise2(pos * 0.35 + vec2f(20.0, u.time * 5.0))) - 0.5) * 2.2;
  let g = cubic(S, v.uv + gw * cell, u.dim);
  gather(v.uv);
  let amb = flat_() + key * mix(textureSampleLevel(sun, samp, v.uv, 0.0).r, 0.6, u.front) * 0.35 + front;
  let sm = 1.0 - exp(-max(g.x - 0.01, 0.0) * 1.5); let st = 1.0 - exp(-max(g.z - 0.01, 0.0) * 0.55);
  col = mix(col, vec3f(0.085, 0.08, 0.078) * amb * 1.5, sm); col = mix(col, vec3f(0.82, 0.85, 0.88) * amb * 0.95, st * 0.8);
  let hidden = (1.0 - a.a * 0.75) * (1.0 - lc * 0.6);
  col += bb(g.w) * 0.62 * smoothstep(430.0, 1000.0, g.w) * hidden;
  return vec4f(min(col * u.exposure, vec3f(60.0)), 1.0);
}`;

export const BLOOM_DOWN = FULL + /* wgsl */`
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@fragment fn fs(v: FV) -> @location(0) vec4f {
  let h = 1.0 / vec2f(textureDimensions(t)); var c = textureSampleLevel(t, samp, v.uv, 0.0) * 4.0;
  c += textureSampleLevel(t, samp, v.uv + h, 0.0) + textureSampleLevel(t, samp, v.uv - h, 0.0)
     + textureSampleLevel(t, samp, v.uv + vec2f(h.x, -h.y), 0.0) + textureSampleLevel(t, samp, v.uv + vec2f(-h.x, h.y), 0.0);
  return c / 8.0;
}`;
export const BLOOM_UP = FULL + /* wgsl */`
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
@fragment fn fs(v: FV) -> @location(0) vec4f {
  let h = 0.5 / vec2f(textureDimensions(t)); var c = vec4f(0.0);
  c += textureSampleLevel(t, samp, v.uv + vec2f(h.x * 2.0, 0.0), 0.0) + textureSampleLevel(t, samp, v.uv - vec2f(h.x * 2.0, 0.0), 0.0);
  c += textureSampleLevel(t, samp, v.uv + vec2f(0.0, h.y * 2.0), 0.0) + textureSampleLevel(t, samp, v.uv - vec2f(0.0, h.y * 2.0), 0.0);
  c += 2.0 * (textureSampleLevel(t, samp, v.uv + h, 0.0) + textureSampleLevel(t, samp, v.uv - h, 0.0)
     + textureSampleLevel(t, samp, v.uv + vec2f(h.x, -h.y), 0.0) + textureSampleLevel(t, samp, v.uv + vec2f(-h.x, h.y), 0.0));
  return vec4f(c.rgb / 12.0, 0.62);
}`;

export const FINAL = R + FULL + /* wgsl */`
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var hdr: texture_2d<f32>;
@group(0) @binding(3) var bloom: texture_2d<f32>;
fn aces(x: vec3f) -> vec3f { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0)); }
@fragment fn fs(v: FV) -> @location(0) vec4f {
  var c = mix(textureSampleLevel(hdr, samp, v.uv, 0.0).rgb, textureSampleLevel(bloom, samp, v.uv, 0.0).rgb, 0.10);
  let q = v.uv - 0.5; c *= 1.0 - dot(q, q) * 0.42;
  let m = mat3x3f(0.90, 0.06, 0.03, 0.07, 0.89, 0.07, 0.03, 0.05, 0.90);   // bright saturated light bleeds towards white
  c = pow(aces(m * c), vec3f(1.0 / 2.2));
  c += (hash(vec2u(v.p.xy) + vec2u(u.frame * 3u, u.frame)) - 0.5) * 0.012;
  return vec4f(c, 1.0);
}`;
