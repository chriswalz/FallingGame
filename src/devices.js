// Placeable machines. The simulation owns the list (sim.devices); this file draws them over the canvas and edits them.
import { MATERIALS, MODEL } from './materials.js';
import { DEVICE } from './sim.js';

export const MAX_DEVICES = 16;
export const DEVICES = [
  { id: 'tap', name: 'Tap', kind: DEVICE.TAP, aims: true, hint: 'Pours the last powder or liquid you picked. Drag to aim.' },
  { id: 'fan', name: 'Fan', kind: DEVICE.FAN, aims: true, hint: 'Drag to aim.' },
  { id: 'heater', name: 'Heater', kind: DEVICE.HEATER, hint: 'Warms whatever touches it.' },
  { id: 'cooler', name: 'Cooler', kind: DEVICE.COOLER, hint: 'Freezes water and condenses steam.' },
  { id: 'drain', name: 'Drain', kind: DEVICE.DRAIN, hint: 'Swallows anything that reaches it.' },
];
export const pourable = (mat) => [MODEL.LIQUID, MODEL.GRANULAR, MODEL.SNOW].includes(MATERIALS[mat]?.model);
const rgb = (c) => `rgb(${c.map((v) => Math.round(255 * Math.pow(Math.min(1, v * 1.3), 1 / 2.2))).join(' ')})`;

// Every machine is drawn in a 100 x 100 box, pointing right.
const STEEL = '#8b8f92', DARK = '#33363a', LIGHT = '#c9ccce';
const ART = {
  [DEVICE.TAP]: (d) => `<path d="M14 34h44v32H14z" fill="${STEEL}"/><path d="M14 34h44v8H14z" fill="${LIGHT}"/><path d="M58 26h14v48H58z" fill="${DARK}"/><path d="M72 32h16v36H72z" fill="${STEEL}"/><path d="M72 32h16v8H72z" fill="${LIGHT}"/><circle cx="36" cy="50" r="13" fill="${DARK}"/><circle cx="36" cy="50" r="9" fill="${d.mat === 6 ? '#f2701d' : rgb(MATERIALS[d.mat].a)}"/>`,
  [DEVICE.FAN]: () => `<rect x="30" y="4" width="40" height="92" rx="6" fill="${DARK}"/><rect x="30" y="4" width="40" height="8" rx="4" fill="${STEEL}"/><rect x="30" y="88" width="40" height="8" rx="4" fill="${STEEL}"/><g class="spin"><path d="M46 14h8v72h-8z" fill="${LIGHT}"/></g><path d="M70 16v68M76 24v52" stroke="${STEEL}" stroke-width="3"/><path d="M82 40l12 10-12 10z" fill="${LIGHT}"/>`,
  [DEVICE.HEATER]: () => `<circle cx="50" cy="50" r="44" fill="${DARK}"/><path d="M50 50a7 7 0 0 1 14 0a14 14 0 0 1-28 0a21 21 0 0 1 42 0a28 28 0 0 1-56 0" fill="none" stroke="#ff7a32" stroke-width="6" stroke-linecap="round"/><circle cx="50" cy="50" r="44" fill="none" stroke="${STEEL}" stroke-width="5"/>`,
  [DEVICE.COOLER]: () => `<circle cx="50" cy="50" r="44" fill="${DARK}"/><path d="M50 18v64M22 34l56 32M22 66l56-32" stroke="#a5dcf2" stroke-width="7" stroke-linecap="round"/><circle cx="50" cy="50" r="44" fill="none" stroke="${STEEL}" stroke-width="5"/>`,
  [DEVICE.DRAIN]: () => `<circle cx="50" cy="50" r="46" fill="${STEEL}"/><circle cx="50" cy="50" r="38" fill="#0c0b0b"/><path d="M14 38h72M12 50h76M14 62h72" stroke="${STEEL}" stroke-width="5"/>`,
};
export const art = (kind, mat = 2) => `<svg viewBox="0 0 100 100" aria-hidden="true">${ART[kind]({ mat })}</svg>`;

export class DeviceLayer {
  constructor(root) { this.root = root; this.key = ''; }

  hit(sim, x, y, pad = 1.35) { return sim.devices.findLast((d) => Math.hypot(d.x - x, d.y - y) < sim.deviceRadius(d) * pad); }

  // Redraws only when something changed.
  draw(sim, canvas) {
    const key = JSON.stringify(sim.devices) + canvas.style.width + canvas.style.height + sim.W;
    if (key === this.key) return; this.key = key;
    this.root.style.width = canvas.style.width; this.root.style.height = canvas.style.height;
    this.root.replaceChildren(...sim.devices.map((d) => {
      const el = document.createElement('div'), s = (sim.deviceRadius(d) * (d.kind === DEVICE.TAP ? 3.6 : 2.3) * 100) / sim.W;
      el.innerHTML = art(d.kind, d.mat);
      const turn = [DEVICE.TAP, DEVICE.FAN].includes(d.kind) ? Math.atan2(d.dy, d.dx) : 0;
      el.style.cssText = `width:${s}%;left:${((d.x + 0.5) / sim.W) * 100}%;top:${((d.y + 0.5) / sim.H) * 100}%;transform:translate(-50%,-50%) rotate(${turn}rad)`;
      return el;
    }));
  }
}
