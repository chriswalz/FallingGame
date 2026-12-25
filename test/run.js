// Dev only. Runs a list of tests in the page and collects the results on window.out.
export async function run(list, variants = {}, only) {
  while (!window.silt?.sim) await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
  const P = await import('/test/physics.js'), V = await import('/test/variants.js'); window.out = {}; window.fin = false;
  for (const [n, p] of Object.entries({ now: [], ...variants })) for (const t of list) { try { silt.loadScene('empty'); for (const [s, e] of p) typeof s === 'function' ? s(silt.sim) : V.patch(s, e); (out[n] ??= {})[t] = (await P.check([t]))[t]; } catch (e) { (out[n] ??= {})[t] = String(e.stack).slice(0, 300); } }
  window.fin = true;
}
