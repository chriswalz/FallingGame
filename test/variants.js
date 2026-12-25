// Dev only. Rebuilds one compute pass with edited shader text, to compare ideas without touching the source.
import { Pass } from '/src/gpu.js';
import * as W from '/src/shaders-sim.js';
export function patch(name, edits) {
  const { sim } = silt; let code = W[name]; for (const [a, b] of edits) { if (!code.includes(a)) throw new Error('not found: ' + a); code = code.replace(a, b); }
  const p = new Pass(sim.device, name, code), old = sim.p[name]; old.pipeline = p.pipeline;
  const key = { G2P: 'g2p', GRID: 'grid', PORE: 'pore' }[name]; if (key) sim.g[key] = p.bind(sim); else if (name.startsWith('RIGID')) { const at = sim.g.rigid.findIndex(([ps]) => ps === old); sim.g.rigid[at] = [old, p.bind(sim)]; } else if (name === 'REACT') sim.g.react = [0, 1].map((s) => p.bind({ ...sim, V: sim.V[0], S: sim.S[s] }));
}
