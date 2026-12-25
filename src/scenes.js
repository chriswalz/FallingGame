// Scenes are drawn in units of scene height: y runs 0 (top) to 1 (floor), x runs 0 to `aspect`.
import { ID } from './materials.js';

const box = (x0, y0, x1, y1) => [(x, y) => x >= x0 && x < x1 && y >= y0 && y < y1, [x0, y0, x1, y1]];
const disc = (cx, cy, r) => [(x, y) => Math.hypot(x - cx, y - cy) < r, [cx - r, cy - r, cx + r, cy + r]];
const heap = (cx, base, w, h) => [(x, y) => y < base && y > base - h * (1 - Math.abs(x - cx) / w), [cx - w, base - h, cx + w, base]];
const wave = (x, s) => Math.sin(x * 7 + s) * 0.5 + Math.sin(x * 17 + s * 2.3) * 0.3 + Math.sin(x * 41 + s) * 0.12;

export const SCENES = {
  quarry: { name: 'Quarry', hour: 16.2, draw({ aspect: a, wall, fill }) {
    const ground = (x) => {
      const t = x / a;
      return t < 0.34 ? 0.60 + t * 0.35 + wave(x, 1) * 0.014 : t < 0.42 ? 0.72 + ((t - 0.34) / 0.08) * 0.20 : t < 0.80 ? 0.925 + wave(x, 4) * 0.012 : 0.925 - Math.min(1, (t - 0.80) / 0.05) * 0.26 + wave(x, 2) * 0.012;
    };
    wall((x, y) => y > ground(x));
    wall((x, y) => x < a * 0.15 && y > 0.36 + wave(x, 3) * 0.01 && y < 0.40 + 0.03 * Math.sin(x * 9), [0, 0.3, a * 0.15, 0.5]);
    wall((x, y) => x < 0.03 + 0.02 * Math.sin(y * 22) && y > 0.2, [0, 0, 0.1, 1]);
    fill(ID.LAVA, (x, y) => x < a * 0.112 && y > 0.21 && y < 0.35, [0.05, 0.2, a * 0.13, 0.4]);
    fill(ID.STONE, ...box(a * 0.112, 0.288, a * 0.142, 0.352));
    fill(ID.SAND, (x, y) => y < ground(x) - 0.008 && y > ground(x) - 0.17 * (1 - Math.abs(x - a * 0.25) / (a * 0.085)), [a * 0.15, 0.3, a * 0.34, 0.9]);
    // jetty, hut and barrels on the right bank
    const g = ground(a * 0.9);
    fill(ID.WOOD, ...box(a * 0.655, g - 0.025, a * 0.835, g + 0.005));
    fill(ID.WOOD, ...box(a * 0.685, g - 0.02, a * 0.697, 0.93)); fill(ID.WOOD, ...box(a * 0.752, g - 0.02, a * 0.764, 0.93));
    fill(ID.STONE, ...box(a * 0.852, g - 0.19, a * 0.872, g)); fill(ID.STONE, ...box(a * 0.950, g - 0.19, a * 0.970, g));
    fill(ID.WOOD, (x, y) => y < g - 0.19 && y > g - 0.31 + Math.abs(x - a * 0.911) * 0.95 / (a / 1.78) && y > 0, [a * 0.835, 0.2, a * 0.987, 0.9]);
    fill(ID.POWDER, ...heap(a * 0.911, g - 0.004, 0.055, 0.075));
    fill(ID.GEL, ...disc(a * 0.72, g - 0.075, 0.044));
    fill(ID.WATER, (x, y) => y > 0.755 && y < ground(x) - 0.01, [a * 0.33, 0.7, a * 0.82, 1]);
  } },
  dam: { name: 'Dam break', hour: 10, draw({ aspect: a, wall, fill }) {
    wall((x, y) => y > 0.93 + wave(x, 2) * 0.01);
    fill(ID.WATER, ...box(0.02, 0.22, a * 0.27, 0.925));
    fill(ID.GLASS, ...box(a * 0.273, 0.12, a * 0.288, 0.94));
    fill(ID.C4, ...disc(a * 0.303, 0.82, 0.026));
    for (let k = 0; k < 3; k++) {
      const x = a * (0.52 + k * 0.15), top = 0.93 - 0.2 - 0.08 * k;
      fill(ID.STONE, ...box(x - 0.055, top, x - 0.035, 0.94)); fill(ID.STONE, ...box(x + 0.035, top, x + 0.055, 0.94));
      fill(ID.WOOD, ...box(x - 0.075, top - 0.03, x + 0.075, top - 0.002)); fill(ID.SAND, ...heap(x, top - 0.032, 0.06, 0.05));
    }
    fill(ID.SOIL, ...heap(a * 0.93, 0.925, 0.12, 0.16));
  } },
  volcano: { name: 'Volcano', hour: 18.6, draw({ aspect: a, wall, fill }) {
    const c = a / 2, cone = (x) => 0.30 + Math.pow(Math.abs(x - c), 0.82) * 0.78 + wave(x, 6) * 0.012;
    wall((x, y) => y > Math.min(cone(x), 0.95) && !(Math.abs(x - c) < 0.085 - Math.max(0, y - 0.42) * 0.12 && y < 0.80));
    fill(ID.C4, (x, y) => Math.abs(x - c) < 0.026 && y > 0.74 && y < 0.79, [c - 0.1, 0.7, c + 0.1, 0.8]);
    fill(ID.LAVA, (x, y) => Math.abs(x - c) < 0.078 - Math.max(0, y - 0.42) * 0.12 && y > 0.36 && y < 0.79, [c - 0.1, 0.3, c + 0.1, 0.8], { temp: 1380 });
    fill(ID.SNOW, (x, y) => y < Math.min(cone(x), 0.95) - 0.01 && y > cone(x) - 0.045 && Math.abs(x - c) > 0.12 && Math.abs(x - c) < 0.42);
    fill(ID.WATER, (x, y) => y > 0.86 && y < Math.min(cone(x), 0.95) - 0.01);
    for (const s of [-1, 1]) for (let k = 0; k < 3; k++) { const x = c + s * (0.52 + k * 0.075), y = cone(x); fill(ID.WOOD, (px, py) => py < y + 0.02 && py > y - 0.17 && Math.abs(px - x) < 0.028 * (py - y + 0.18) / 0.18 + 0.004, [x - 0.05, 0.2, x + 0.05, 1]); }
  } },
  hourglass: { name: 'Hourglass', hour: 14, draw({ aspect: a, wall, fill }) {
    const c = a / 2, r = (y) => 0.014 + 0.25 * Math.pow(Math.min(1, Math.abs(y - 0.5) / 0.36), 1.25);
    wall((x, y) => y > 0.95 || (y < 0.075 && y > 0.045 && Math.abs(x - c) < 0.32) );
    fill(ID.GLASS, (x, y) => y > 0.076 && y < 0.955 && Math.abs(Math.abs(x - c) - r(y) - 0.015) < 0.013, [c - 0.4, 0.05, c + 0.4, 1]);
    fill(ID.SAND, (x, y) => y > 0.17 && y < 0.46 && Math.abs(x - c) < r(y) - 0.006, [c - 0.4, 0, c + 0.4, 0.5]);
    fill(ID.WATER, (x, y) => y > 0.87 && y < 0.944 && Math.abs(x - c) < r(y) - 0.006, [c - 0.4, 0.5, c + 0.4, 1]);
  } },
  demolition: { name: 'Demolition', hour: 17.2, draw({ aspect: a, wall, fill }) {
    wall((x, y) => y > 0.93);
    const tower = (x, floors, w, mat) => { for (let k = 0; k < floors; k++) {
      const y = 0.93 - k * 0.15;
      fill(mat, ...box(x - w, y - 0.128, x - w + 0.022, y + 0.004)); fill(mat, ...box(x + w - 0.022, y - 0.128, x + w, y + 0.004)); fill(mat, ...box(x - 0.011, y - 0.128, x + 0.011, y + 0.004));
      fill(k % 2 ? ID.WOOD : mat, ...box(x - w - 0.012, y - 0.15, x + w + 0.012, y - 0.126));
      if (k % 2 === 0) fill(ID.GLASS, ...box(x - w + 0.004, y - 0.126, x - w + 0.012, y));
    } };
    tower(a * 0.24, 4, 0.13, ID.STONE); tower(a * 0.55, 5, 0.115, ID.STONE); tower(a * 0.82, 3, 0.12, ID.WOOD);
    for (const x of [a * 0.24 - 0.06, a * 0.55 + 0.05]) fill(ID.C4, ...disc(x, 0.897, 0.033));
    fill(ID.POWDER, ...box(a * 0.24 - 0.05, 0.918, a * 0.55 - 0.1, 0.93)); fill(ID.OIL, ...box(a * 0.82 - 0.09, 0.885, a * 0.82 - 0.015, 0.93));
  } },
  winter: { name: 'Thaw', hour: 8.6, draw({ aspect: a, wall, fill }) {
    const ground = (x) => 0.42 + (x / a) * 0.62 - 0.05 * Math.sin((x / a) * 9) + wave(x, 5) * 0.008;
    const g = (x) => Math.min(ground(x), 0.94);
    wall((x, y) => y > g(x));
    fill(ID.SNOW, (x, y) => y < g(x) - 0.006 && y > g(x) - 0.13 - 0.02 * wave(x, 1) && x < a * 0.62 && x > 0.03);
    fill(ID.WATER, (x, y) => y > 0.86 && y < g(x) - 0.01, [a * 0.6, 0.6, a, 1]);
    fill(ID.ICE, (x, y) => y > 0.835 && y <= 0.86 && y < g(x) + 0.01, [a * 0.6, 0.6, a, 1]);
    const x = a * 0.74; fill(ID.WOOD, ...box(x - 0.09, 0.62, x - 0.07, 0.86)); fill(ID.WOOD, ...box(x + 0.07, 0.62, x + 0.09, 0.86)); fill(ID.WOOD, ...box(x - 0.11, 0.6, x + 0.11, 0.625));
    fill(ID.SNOW, ...heap(x, 0.598, 0.1, 0.06));
  } },
  garden: { name: 'Garden', hour: 10.5, draw({ aspect: a, wall, fill, device }) {
    const beds = [[0.10, 0.44, 0.42], [0.36, 0.72, 0.62], [0.66, 0.985, 0.80]];
    wall((x, y) => y > 0.95);
    for (const [x0, x1, y] of beds) {
      wall((px, py) => px > a * x0 && px < a * x1 && py > y + 0.085 && py < y + 0.125 + 0.02 * wave(px, 3));
      wall((px, py) => px > a * x0 && px < a * x0 + 0.03 && py > y - 0.015 && py < y + 0.1); wall((px, py) => px > a * x1 - 0.03 && px < a * x1 && py > y + 0.022 && py < y + 0.1);
      fill(ID.SOIL, (px, py) => px > a * x0 + 0.03 && px < a * x1 - 0.03 && py > y + 0.012 && py < y + 0.086, undefined, { wet: 0.3 });
      fill(ID.SEEDS, (px, py) => Math.abs(((px * 9) % 1) - 0.5) < 0.09 && px > a * x0 + 0.05 && px < a * x1 - 0.05 && py > y + 0.001 && py < y + 0.012);
    }
    device(1, a * 0.135, 0.08, 0.35, 0.94, ID.WATER); device(2, a * 0.95, 0.925);
  } },
  still: { name: 'Still', hour: 16.5, draw({ aspect: a, wall, fill, device }) {
    const roof = (x) => 0.13 + (x / a) * 0.17;
    wall((x, y) => y > 0.93 || (y > roof(x) - 0.035 && y < roof(x) && x > a * 0.12 && x < a * 0.93));
    wall((x, y) => y > 0.55 && ((x > a * 0.12 && x < a * 0.12 + 0.03) || (x > a * 0.46 && x < a * 0.46 + 0.03)));
    wall((x, y) => x > a * 0.12 && x < a * 0.12 + 0.03 && y > 0.13); wall((x, y) => x > a * 0.93 && x < a * 0.93 + 0.03 && y > 0.28);
    fill(ID.WATER, ...box(a * 0.12 + 0.035, 0.68, a * 0.46 - 0.005, 0.925), { temp: 85 });
    fill(ID.WOOD, ...box(a * 0.66, 0.80, a * 0.80, 0.825)); fill(ID.WOOD, ...box(a * 0.67, 0.80, a * 0.685, 0.935)); fill(ID.WOOD, ...box(a * 0.775, 0.80, a * 0.79, 0.935));
    fill(ID.SOIL, ...box(a * 0.67, 0.755, a * 0.79, 0.798), { wet: 0.2 }); fill(ID.SEEDS, ...box(a * 0.72, 0.745, a * 0.74, 0.755));
    for (const k of [0.23, 0.36]) device(4, a * k, 0.885);
    device(5, a * 0.70, 0.30); device(5, a * 0.80, 0.32); device(5, a * 0.89, 0.34);
  } },
  foundry: { name: 'Foundry', hour: 19.5, draw({ aspect: a, wall, fill, device }) {
    wall((x, y) => y > 0.94);
    const c = a * 0.3;                                                     // hopper of thermite over a sand mould
    wall((x, y) => y > 0.16 && y < 0.46 && Math.abs(Math.abs(x - c) - (0.035 + Math.max(0, 0.38 - y) * 0.75)) < 0.018);
    fill(ID.THERMITE, (x, y) => y > 0.21 && y < 0.43 && Math.abs(x - c) < 0.012 + Math.max(0, 0.38 - y) * 0.75, [c - 0.3, 0.1, c + 0.3, 0.5]);
    fill(ID.WAX, ...box(c - 0.05, 0.462, c + 0.05, 0.485)); wall((x, y) => y > 0.462 && y < 0.485 && Math.abs(Math.abs(x - c) - 0.062) < 0.012);
    const cup = (x, y) => Math.abs(x - c) < 0.05 && y > 0.70 && y < 0.88 || Math.abs(x - c) < 0.15 && y > 0.80 && y < 0.86;
    fill(ID.CONCRETE, (x, y) => Math.abs(x - c) < 0.23 && y > 0.70 && y < 0.945 && !cup(x, y));
    fill(ID.GLASS, ...box(a * 0.62, 0.55, a * 0.635, 0.945)); fill(ID.GLASS, ...box(a * 0.80, 0.55, a * 0.815, 0.945));
    fill(ID.NITROGEN, ...box(a * 0.637, 0.72, a * 0.798, 0.94)); fill(ID.RUBBER, ...disc(a * 0.72, 0.42, 0.045));
    fill(ID.COAL, ...heap(a * 0.91, 0.939, 0.12, 0.10)); fill(ID.METAL, ...box(a * 0.45, 0.60, a * 0.47, 0.945)); fill(ID.METAL, (x, y) => x > a * 0.41 && x < a * 0.51 && y < 0.602 && (y > 0.58 || (y > 0.53 && (x < a * 0.41 + 0.018 || x > a * 0.51 - 0.018))));
    fill(ID.MERCURY, ...box(a * 0.41 + 0.02, 0.548, a * 0.51 - 0.02, 0.578));
  } },
  empty: { name: 'Empty', hour: 13, draw() {} },
};
