// Dev only. Load in the page with: await import('/test/sheet.js'). Renders several moments of a scenario into one contact sheet.
const R = (x0, y0, x1, y1) => [(x, y) => x >= x0 && x < x1 && y >= y0 && y < y1, [x0, y0, x1, y1]];
export async function sheet(jobs, cols = 3) {
  silt.setPaused(true); document.getElementById('sheet')?.remove();
  const src = document.getElementById('view'), w = 1500 / cols, h = Math.round((w * src.height) / src.width);
  const out = document.createElement('canvas'), c = out.getContext('2d'); out.id = 'sheet'; out.width = 1500; out.height = h * Math.ceil(jobs.length / cols);
  out.style.cssText = 'position:fixed;left:0;top:0;width:100vw;z-index:9'; const log = [];
  for (let k = 0; k < jobs.length; k++) {
    const j = jobs[k];
    if (j.scene) silt.loadScene(j.scene);
    if (j.draw) silt.sim.load((x) => j.draw({ ...x, R }));
    Object.assign(silt.state, j.state ?? {});
    const { W, H } = silt.sim, i = j.input ?? {}, at = i.at ? { x: i.at[0] * H, y: i.at[1] * H, px: i.at[0] * H, py: i.at[1] * H, r: 0.05 * H } : {};
    if (j.settle) await silt.advance(j.settle, {}, false);
    const ms = await silt.advance(j.frames, { ...at, ...i }, false);
    log.push(+ms.toFixed(1));
    for (let n = 0; n < 6; n++) { const enc = silt.sim.device.createCommandEncoder(); silt.renderer.draw(enc); silt.sim.device.queue.submit([enc.finish()]); }
    c.drawImage(src, (k % cols) * w, Math.floor(k / cols) * h, w, h);
  }
  document.body.append(out); return log;
}
