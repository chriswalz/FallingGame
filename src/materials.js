// Material table. Physical quantities use real-world ratios where a game allows it:
// density relative to water, volumetric heat capacity relative to air-free solids (MJ/m3K),
// temperatures in Celsius, latent heat in "degrees of sensible heat" (L / c).

export const MODEL = { LIQUID: 1, GRANULAR: 2, SOLID: 3, GEL: 4, SNOW: 5, BLAST: 6 };
export const CLASS = { NONE: 0, GRAIN: 1, SOLID: 2, LIQUID: 3 };

const d = {
  rho: 1, model: 1, stiff: 0.5, fric: 0.5,       // stiff = elastic wave speed as a fraction of the grid CFL limit
  visc: 0, cap: 2, cond: 0.2, T: 20,
  hiT: 0, hiTo: 0, hiLat: 0, strength: 1e9,      // melt / boil; strength = impulse needed to break a fixed solid
  loT: 0, loTo: 0, loLat: 0, breakStrain: 900,   // freeze / solidify; breakStrain = impact speed that cracks a loose piece
  burnT: 0, burnRate: 0, drag: 0, yield: 0,
  a: [1, 1, 1], b: [1, 1, 1], cls: 1, gloss: 0.1,
  sigma: 0.9, trans: 0, size: 0.42, opacity: 1,
};

const L = MODEL.LIQUID, G = MODEL.GRANULAR, S = MODEL.SOLID;
export const ID = {
  SAND: 1, WATER: 2, STONE: 3, WOOD: 4, OIL: 5, LAVA: 6, SNOW: 7, ICE: 8, POWDER: 9, ACID: 10,
  GEL: 11, GLASS: 12, MOLTEN_GLASS: 13, METAL: 14, MOLTEN_METAL: 15, BLAST: 16, ASH: 17, SOIL: 18, C4: 19, BLAST_HE: 20,
  SEEDS: 21, PLANT: 22, COAL: 23, WAX: 24, MOLTEN_WAX: 25, THERMITE: 26, NITROGEN: 27, MERCURY: 28, WET_CONCRETE: 29, CONCRETE: 30, RUBBER: 31,
};

export const MATERIALS = [
  { name: 'Empty', model: 0, cls: 0 },
  { name: 'Sand', rho: 1.6, model: G, stiff: 0.45, fric: 0.56, cap: 1.3, cond: 0.15, hiT: 1700, hiTo: ID.MOLTEN_GLASS, hiLat: 60, drag: 0.15,
    a: [0.80, 0.58, 0.33], b: [0.52, 0.33, 0.17], gloss: 0.25, size: 0.44 },
  { name: 'Water', rho: 1, model: L, stiff: 0.66, visc: 0.005, cap: 4.2, cond: 0.35, hiT: 100, hiTo: 0, hiLat: 260, loT: 0, loTo: ID.ICE, loLat: 80, drag: 0.6,
    a: [0.10, 0.36, 0.42], b: [0.08, 0.30, 0.38], cls: 3, gloss: 1, sigma: 0.012, opacity: 0.16 },
  { name: 'Stone', rho: 2.6, model: S, stiff: 0.5, fric: 0.62, visc: 0.03, cap: 2.2, cond: 0.3, hiT: 1150, hiTo: ID.LAVA, hiLat: 120, strength: 620, breakStrain: 260,
    a: [0.40, 0.39, 0.38], b: [0.22, 0.215, 0.22], cls: 2, gloss: 0.2, size: 0.6 },
  { name: 'Wood', rho: 0.62, model: S, stiff: 0.5, fric: 0.5, visc: 0.03, cap: 1.1, cond: 0.06, strength: 420, breakStrain: 450, burnT: 300, burnRate: 0.11,
    a: [0.50, 0.29, 0.145], b: [0.26, 0.135, 0.065], cls: 2, gloss: 0.2, size: 0.55 },
  { name: 'Oil', rho: 0.86, model: L, stiff: 0.5, visc: 0.012, cap: 1.8, cond: 0.12, burnT: 220, burnRate: 0.45, drag: 0.4,
    a: [0.16, 0.10, 0.025], b: [0.10, 0.055, 0.012], cls: 3, gloss: 1, sigma: 0.35, opacity: 0.86 },
  { name: 'Lava', rho: 2.6, model: L, stiff: 0.45, visc: 0.035, cap: 2.9, cond: 0.22, T: 1250, loT: 820, loTo: ID.STONE, loLat: 120,
    a: [0.11, 0.09, 0.085], b: [0.05, 0.04, 0.04], cls: 3, gloss: 0.3, sigma: 1.2, opacity: 1 },
  { name: 'Snow', rho: 0.35, model: MODEL.SNOW, stiff: 0.34, fric: 0.5, cap: 0.9, cond: 0.06, T: -8, hiT: 0, hiTo: ID.WATER, hiLat: 80, drag: 0.8,
    a: [0.92, 0.95, 0.99], b: [0.84, 0.90, 0.97], gloss: 0.45, sigma: 0.16, size: 0.62 },
  { name: 'Ice', rho: 0.92, model: S, stiff: 0.5, fric: 0.1, visc: 0.03, cap: 1.9, cond: 0.5, T: -15, hiT: 0, hiTo: ID.WATER, hiLat: 80, strength: 300, breakStrain: 150,
    a: [0.62, 0.80, 0.88], b: [0.42, 0.64, 0.76], cls: 2, gloss: 0.95, sigma: 0.05, trans: 0.62, size: 0.55 },
  { name: 'Gunpowder', rho: 1.2, model: G, stiff: 0.45, fric: 0.5, cap: 1.0, cond: 0.4, burnT: 210, burnRate: 100, drag: 0.15,
    a: [0.15, 0.145, 0.15], b: [0.055, 0.055, 0.06], gloss: 0.35, size: 0.42 },
  { name: 'Acid', rho: 1.1, model: L, stiff: 0.55, visc: 0.004, cap: 3.6, cond: 0.3, hiT: 180, hiLat: 260, drag: 0.5,
    a: [0.40, 0.66, 0.05], b: [0.30, 0.56, 0.03], cls: 3, gloss: 1, sigma: 0.05, opacity: 0.42 },
  { name: 'Gel', rho: 1.02, model: MODEL.GEL, stiff: 0.48, visc: 0.03, cap: 3.5, cond: 0.15, hiT: 320, hiTo: 0, hiLat: 200,
    a: [0.72, 0.07, 0.16], b: [0.55, 0.035, 0.11], cls: 2, gloss: 1, sigma: 0.1, trans: 0.45 },
  { name: 'Glass', rho: 2.4, model: S, stiff: 0.5, fric: 0.4, visc: 0.03, cap: 2.1, cond: 0.25, hiT: 1000, hiTo: ID.MOLTEN_GLASS, hiLat: 60, strength: 240, breakStrain: 75,
    a: [0.50, 0.68, 0.64], b: [0.44, 0.62, 0.58], cls: 2, gloss: 1, sigma: 0.02, trans: 0.86, size: 0.5 },
  { name: 'Molten glass', rho: 2.4, model: L, stiff: 0.45, visc: 0.06, cap: 2.1, cond: 0.25, T: 1500, loT: 760, loTo: ID.GLASS, loLat: 60,
    a: [0.40, 0.42, 0.34], b: [0.36, 0.38, 0.30], cls: 3, gloss: 1, sigma: 0.2, opacity: 0.6 },
  { name: 'Steel', rho: 4.5, model: S, stiff: 0.5, fric: 0.35, visc: 0.03, cap: 3.6, cond: 1.0, hiT: 1450, hiTo: ID.MOLTEN_METAL, hiLat: 90, strength: 4800, yield: 0.03,
    a: [0.56, 0.57, 0.585], b: [0.44, 0.45, 0.47], cls: 2, gloss: 0.9, size: 0.5 },
  { name: 'Molten steel', rho: 4.5, model: L, stiff: 0.45, visc: 0.006, cap: 3.6, cond: 1.0, T: 1650, loT: 1380, loTo: ID.METAL, loLat: 90,
    a: [0.30, 0.29, 0.28], b: [0.22, 0.21, 0.2], cls: 3, gloss: 1, sigma: 1.2, opacity: 1 },
  { name: 'Powder gas', rho: 2, model: MODEL.BLAST, stiff: 0.75, cap: 0.5, cond: 1.0, T: 2300, cls: 0, sigma: 0 },
  { name: 'Ash', rho: 0.45, model: G, stiff: 0.3, fric: 0.45, cap: 0.6, cond: 0.05, drag: 1.6,
    a: [0.36, 0.35, 0.34], b: [0.18, 0.175, 0.17], gloss: 0.02, size: 0.4 },
  { name: 'Soil', rho: 1.4, model: G, stiff: 0.42, fric: 0.62, cap: 1.6, cond: 0.12, drag: 0.1,
    a: [0.36, 0.225, 0.13], b: [0.17, 0.10, 0.06], gloss: 0.04, size: 0.5 },
  { name: 'C4', rho: 1.6, model: S, stiff: 0.42, fric: 0.5, visc: 0.03, cap: 1.2, cond: 0.3, burnT: 260, burnRate: 100, strength: 1e9, yield: 0.02,
    a: [0.78, 0.74, 0.62], b: [0.70, 0.66, 0.54], cls: 2, gloss: 0.1 },
  // The grid caps how fast gas can move, so a high explosive carries its extra momentum as extra density.
  { name: 'Detonation gas', rho: 9, model: MODEL.BLAST, stiff: 0.75, cap: 0.5, cond: 1.0, T: 2300, cls: 0, sigma: 0 },
  { name: 'Seeds', rho: 1.15, model: G, stiff: 0.42, fric: 0.5, cap: 1.5, cond: 0.1, burnT: 260, burnRate: 0.5, drag: 0.3,
    a: [0.62, 0.42, 0.16], b: [0.34, 0.20, 0.07], gloss: 0.4, size: 0.62 },
  { name: 'Plant', rho: 0.7, model: S, stiff: 0.4, fric: 0.5, visc: 0.03, cap: 2.0, cond: 0.08, strength: 260, breakStrain: 900, burnT: 240, burnRate: 0.55, drag: 0.5,
    a: [0.13, 0.30, 0.06], b: [0.08, 0.19, 0.04], cls: 1, gloss: 0.25, size: 0.66, sigma: 0.4 },
  { name: 'Coal', rho: 1.35, model: G, stiff: 0.45, fric: 0.6, cap: 1.2, cond: 0.15, burnT: 360, burnRate: 0.035, drag: 0.05,
    a: [0.075, 0.072, 0.075], b: [0.022, 0.022, 0.025], gloss: 0.8, size: 0.68 },
  { name: 'Wax', rho: 0.9, model: S, stiff: 0.42, fric: 0.4, visc: 0.03, cap: 1.9, cond: 0.08, hiT: 62, hiTo: ID.MOLTEN_WAX, hiLat: 50, strength: 220, breakStrain: 220,
    a: [0.70, 0.60, 0.40], b: [0.62, 0.50, 0.30], cls: 2, gloss: 0.5, sigma: 0.22, trans: 0.12 },
  { name: 'Molten wax', rho: 0.85, model: L, stiff: 0.5, visc: 0.012, cap: 1.9, cond: 0.1, T: 90, loT: 54, loTo: ID.WAX, loLat: 50, burnT: 230, burnRate: 0.14, drag: 0.2,
    a: [0.62, 0.42, 0.16], b: [0.54, 0.34, 0.12], cls: 3, gloss: 1, sigma: 0.12, opacity: 0.55 },
  { name: 'Thermite', rho: 2.2, model: G, stiff: 0.45, fric: 0.55, cap: 1.6, cond: 0.6, burnT: 700, burnRate: 1.3, drag: 0.03,
    a: [0.36, 0.16, 0.10], b: [0.42, 0.40, 0.39], gloss: 0.6, size: 0.42 },
  { name: 'Liquid nitrogen', rho: 0.81, model: L, stiff: 0.5, visc: 0.002, cap: 1.7, cond: 0.5, T: -196, hiT: -190, hiLat: 130, drag: 0.6,
    a: [0.66, 0.76, 0.84], b: [0.58, 0.70, 0.80], cls: 3, gloss: 1, sigma: 0.02, opacity: 0.12 },
  { name: 'Mercury', rho: 9, model: L, stiff: 0.5, visc: 0.003, cap: 1.9, cond: 0.9, hiT: 357, hiLat: 160,
    a: [0.30, 0.31, 0.33], b: [0.22, 0.23, 0.25], cls: 3, gloss: 1, sigma: 1.4, opacity: 1 },
  { name: 'Wet concrete', rho: 2.2, model: L, stiff: 0.48, visc: 0.05, cap: 2.2, cond: 0.25,
    a: [0.33, 0.325, 0.31], b: [0.25, 0.245, 0.235], cls: 3, gloss: 0.4, sigma: 1, opacity: 1 },
  { name: 'Concrete', rho: 2.4, model: S, stiff: 0.5, fric: 0.6, visc: 0.03, cap: 2.1, cond: 0.25, hiT: 1250, hiTo: ID.LAVA, hiLat: 150, strength: 780, breakStrain: 240,
    a: [0.50, 0.49, 0.465], b: [0.40, 0.39, 0.37], cls: 2, gloss: 0.1, size: 0.6 },
  { name: 'Rubber', rho: 1.1, model: MODEL.GEL, stiff: 0.62, fric: 0.8, visc: 0.012, cap: 2.0, cond: 0.05, burnT: 340, burnRate: 0.16,
    a: [0.075, 0.075, 0.08], b: [0.05, 0.05, 0.055], cls: 2, gloss: 0.5, sigma: 0.9 },
].map((m) => ({ ...d, ...m }));

export const MAT_FLOATS = 32;
export function packMaterials() {
  const f = new Float32Array(32 * MAT_FLOATS);
  MATERIALS.forEach((m, i) => f.set([
    m.rho, m.model, m.stiff, m.fric, m.visc, m.cap, m.cond, m.T,
    m.hiT, m.hiTo, m.hiLat, m.strength, m.loT, m.loTo, m.loLat, m.breakStrain,
    m.burnT, m.burnRate, m.drag, m.yield, ...m.a, m.cls, ...m.b, m.gloss,
    m.sigma, m.trans, m.size, m.opacity], i * MAT_FLOATS));
  return f;
}
