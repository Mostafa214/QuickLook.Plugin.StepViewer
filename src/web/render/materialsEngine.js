/**
 * QuickLook CAD Studio v4 - Engineering Materials, Triplanar Micro-Surface & Mass Engine (Three.js 0.187.0)
 *
 * Fixes over legacy materialsEngine.js:
 * - Transforms triplanar micro-surface normal perturbations cleanly into view space via normalMatrix
 *   and scales uTriScale relative to model bounding radius.
 * - Routes ALL mass/volume/area/density formatting & unit conversion through ../core/cadStore.js
 *   (convertFromMm, getUnitMeta, formatLength, formatArea, formatVolume, formatMass, formatDensity),
 *   fixing the cm/m imperial fallback and 27.6x mass under-reporting bug.
 */

import * as THREE from 'three';
import {
  cadStore,
  convertFromMm,
  convertToMm,
  getUnitMeta,
  formatLength,
  formatArea,
  formatVolume,
  formatMass,
  formatDensity
} from '../core/cadStore.js';

/**
 * @typedef {Object} MaterialDef
 * @property {string} id
 * @property {string} name
 * @property {string[]} [aliases]
 * @property {string} std
 * @property {number} density  Canonical density in g/cm^3
 * @property {string} [category]
 * @property {string} color
 * @property {number} metalness
 * @property {number} roughness
 * @property {number} clearcoat
 * @property {number} clearcoatRoughness
 * @property {number} opacity
 * @property {boolean} transparent
 * @property {string | null} [microSurface]
 * @property {boolean} [isCustom]
 * @property {boolean} [isResin]
 */

/** @type {MaterialDef[]} */
export const STANDARD_MATERIALS = [
  // 3D Printing Filaments & Resins
  { id: 'pla', name: 'PLA (Polylactic Acid)', aliases: ['PLA'], std: 'Polylactic Acid (3D Printing Plastic / FDM)', density: 1.24, category: '3D Printing', color: '#38bdf8', metalness: 0.04, roughness: 0.42, clearcoat: 0.15, clearcoatRoughness: 0.35, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'petg', name: 'PETG Copolyester', aliases: ['PETG'], std: 'PETG Glycol Copolyester (3D Printing / FDM)', density: 1.27, category: '3D Printing', color: '#0ea5e9', metalness: 0.05, roughness: 0.26, clearcoat: 0.40, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'abs', name: 'ABS Polymer', aliases: ['ABS'], std: 'Acrylonitrile Butadiene Styrene (3D Printing / ISO 2580)', density: 1.04, category: '3D Printing', color: '#f97316', metalness: 0.03, roughness: 0.48, clearcoat: 0.08, clearcoatRoughness: 0.45, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'asa', name: 'ASA Weatherproof', aliases: ['ASA'], std: 'Acrylonitrile Styrene Acrylate (3D Printing / FDM)', density: 1.07, category: '3D Printing', color: '#fb923c', metalness: 0.03, roughness: 0.44, clearcoat: 0.10, clearcoatRoughness: 0.40, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'nylon_pa12', name: 'Nylon PA12 (SLS / FDM)', aliases: ['PA12', 'Nylon PA12'], std: 'Polyamide 12 (3D Printing / SLS & FDM)', density: 1.15, category: '3D Printing', color: '#cbd5e1', metalness: 0.02, roughness: 0.56, clearcoat: 0.04, clearcoatRoughness: 0.55, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'tpu', name: 'TPU 95A Flexible', aliases: ['TPU'], std: 'Thermoplastic Polyurethane (3D Printing / Shore 95A)', density: 1.21, category: '3D Printing', color: '#a855f7', metalness: 0.02, roughness: 0.65, clearcoat: 0.05, clearcoatRoughness: 0.60, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'uv_resin_sla', name: 'UV Resin (SLA)', aliases: ['UV Resin', 'SLA Resin'], std: 'UV Photopolymer Resin (SLA / DLP / MSLA)', density: 1.12, category: '3D Printing', color: '#2dd4bf', metalness: 0.04, roughness: 0.14, clearcoat: 0.72, clearcoatRoughness: 0.10, opacity: 0.88, transparent: true, microSurface: null, isResin: true },
  { id: 'resin', name: 'Photopolymer Resin', aliases: ['Standard Resin'], std: 'Standard Photopolymer Resin (SLA / DLP / MSLA)', density: 1.15, category: '3D Printing', color: '#10b981', metalness: 0.04, roughness: 0.16, clearcoat: 0.70, clearcoatRoughness: 0.10, opacity: 0.86, transparent: true, microSurface: null, isResin: true },

  // Steels & Ferrous Metals
  { id: 'steel_1018', name: 'Carbon Steel 1018', aliases: ['Machined Steel', 'Steel'], std: 'AISI 1018 / ASTM A108', density: 7.85, category: 'Steel', color: '#94a3b8', metalness: 0.86, roughness: 0.24, clearcoat: 0.10, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'steel_a36', name: 'Structural Steel A36', aliases: [], std: 'ASTM A36', density: 7.85, category: 'Steel', color: '#7c8798', metalness: 0.82, roughness: 0.34, clearcoat: 0.05, clearcoatRoughness: 0.35, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
  { id: 'steel_4140', name: 'Alloy Steel 4140', aliases: [], std: 'AISI 4140 (Cr-Mo)', density: 7.85, category: 'Steel', color: '#8893a4', metalness: 0.86, roughness: 0.24, clearcoat: 0.12, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'ss_304', name: 'Stainless Steel 304', aliases: ['Stainless Steel'], std: 'AISI 304 / 1.4301', density: 8.00, category: 'Steel', color: '#cbd5e1', metalness: 0.90, roughness: 0.18, clearcoat: 0.15, clearcoatRoughness: 0.15, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'ss_316', name: 'Stainless Steel 316L', aliases: [], std: 'AISI 316L / 1.4404', density: 8.00, category: 'Steel', color: '#d4dde8', metalness: 0.92, roughness: 0.16, clearcoat: 0.18, clearcoatRoughness: 0.14, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'tool_d2', name: 'Tool Steel D2', aliases: [], std: 'ASTM A681', density: 7.70, category: 'Steel', color: '#6e7785', metalness: 0.84, roughness: 0.28, clearcoat: 0.08, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'cast_iron_gray', name: 'Gray Cast Iron', aliases: ['Cast Iron'], std: 'ASTM A48 Class 30', density: 7.15, category: 'Steel', color: '#475569', metalness: 0.72, roughness: 0.62, clearcoat: 0.0, clearcoatRoughness: 0.80, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
  { id: 'cast_iron_ductile', name: 'Ductile Iron', aliases: [], std: 'ASTM A536 65-45-12', density: 7.10, category: 'Steel', color: '#526071', metalness: 0.74, roughness: 0.56, clearcoat: 0.0, clearcoatRoughness: 0.75, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },

  // Aluminum & Light Alloys
  { id: 'al_6061', name: 'Aluminum 6061-T6', aliases: ['Brushed Aluminum', 'Aluminum'], std: 'ASTM B221', density: 2.70, category: 'Aluminum', color: '#d8dee9', metalness: 0.88, roughness: 0.26, clearcoat: 0.12, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'al_7075', name: 'Aluminum 7075-T6', aliases: [], std: 'ASTM B209 (Aerospace)', density: 2.81, category: 'Aluminum', color: '#cfd8e3', metalness: 0.89, roughness: 0.22, clearcoat: 0.15, clearcoatRoughness: 0.20, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'al_5052', name: 'Aluminum 5052-H32', aliases: [], std: 'ASTM B209 (Marine)', density: 2.68, category: 'Aluminum', color: '#d5dce6', metalness: 0.86, roughness: 0.30, clearcoat: 0.10, clearcoatRoughness: 0.28, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'al_2024', name: 'Aluminum 2024-T3', aliases: [], std: 'ASTM B209', density: 2.78, category: 'Aluminum', color: '#cdd6e0', metalness: 0.87, roughness: 0.25, clearcoat: 0.12, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'al_cast_a380', name: 'Cast Aluminum A380', aliases: [], std: 'ASTM B85', density: 2.71, category: 'Aluminum', color: '#b8c2cc', metalness: 0.78, roughness: 0.45, clearcoat: 0.04, clearcoatRoughness: 0.50, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },
  { id: 'ti_gr5', name: 'Titanium Ti-6Al-4V', aliases: ['Titanium'], std: 'Grade 5 / ASTM B348', density: 4.43, category: 'Light Alloy', color: '#9aa3ad', metalness: 0.86, roughness: 0.28, clearcoat: 0.14, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'ti_gr2', name: 'Titanium Pure Gr 2', aliases: [], std: 'Grade 2 / ASTM B348', density: 4.51, category: 'Light Alloy', color: '#a3acb6', metalness: 0.85, roughness: 0.30, clearcoat: 0.12, clearcoatRoughness: 0.26, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'mg_az31b', name: 'Magnesium AZ31B', aliases: [], std: 'ASTM B107', density: 1.77, category: 'Light Alloy', color: '#c2c9d1', metalness: 0.80, roughness: 0.35, clearcoat: 0.08, clearcoatRoughness: 0.32, opacity: 1.0, transparent: false, microSurface: 'cast_grain' },

  // Copper & Brass
  { id: 'cu_c11000', name: 'Copper Pure C11000', aliases: ['Copper'], std: 'ASTM B152 (ETP)', density: 8.96, category: 'Copper/Brass', color: '#d97757', metalness: 0.94, roughness: 0.20, clearcoat: 0.18, clearcoatRoughness: 0.16, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'brass_c360', name: 'Free-Cutting Brass', aliases: ['Brass'], std: 'C36000 / ASTM B16', density: 8.50, category: 'Copper/Brass', color: '#e2b857', metalness: 0.92, roughness: 0.22, clearcoat: 0.16, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },
  { id: 'bronze_c510', name: 'Phosphor Bronze C510', aliases: ['Bronze'], std: 'ASTM B103', density: 8.80, category: 'Copper/Brass', color: '#c68b59', metalness: 0.90, roughness: 0.26, clearcoat: 0.14, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'brushed_metal' },

  // Engineering Plastics & Polymers
  { id: 'nylon_pa6', name: 'Nylon 6 (PA 6)', aliases: ['Nylon'], std: 'ISO 1874', density: 1.14, category: 'Plastic', color: '#f1f5f9', metalness: 0.02, roughness: 0.52, clearcoat: 0.06, clearcoatRoughness: 0.45, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'pom_delrin', name: 'POM / Delrin / Acetal', aliases: ['Delrin', 'POM', 'Acetal'], std: 'ISO 9988', density: 1.41, category: 'Plastic', color: '#f8fafc', metalness: 0.03, roughness: 0.26, clearcoat: 0.30, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'pc_lexan', name: 'Polycarbonate (PC)', aliases: ['Polycarbonate'], std: 'Lexan / ISO 7391', density: 1.20, category: 'Plastic', color: '#e0f2fe', metalness: 0.04, roughness: 0.14, clearcoat: 0.70, clearcoatRoughness: 0.10, opacity: 0.72, transparent: true, microSurface: null },
  { id: 'peek', name: 'PEEK (High-Temp)', aliases: ['PEEK'], std: 'Polyether ether ketone', density: 1.30, category: 'Plastic', color: '#c2a878', metalness: 0.04, roughness: 0.36, clearcoat: 0.18, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'ptfe_teflon', name: 'PTFE / Teflon', aliases: ['PTFE', 'Teflon'], std: 'ASTM D4894', density: 2.20, category: 'Plastic', color: '#ffffff', metalness: 0.02, roughness: 0.32, clearcoat: 0.22, clearcoatRoughness: 0.25, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'pp', name: 'Polypropylene (PP)', aliases: [], std: 'ISO 19069', density: 0.90, category: 'Plastic', color: '#e2e8f0', metalness: 0.02, roughness: 0.48, clearcoat: 0.10, clearcoatRoughness: 0.40, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'hdpe', name: 'HDPE Polyethylene', aliases: ['HDPE'], std: 'ASTM D4976', density: 0.95, category: 'Plastic', color: '#f1f5f9', metalness: 0.02, roughness: 0.45, clearcoat: 0.12, clearcoatRoughness: 0.38, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'pmma_acrylic', name: 'Acrylic / PMMA', aliases: ['Acrylic/PMMA', 'Acrylic', 'PMMA'], std: 'Plexiglass / ISO 8257', density: 1.18, category: 'Plastic', color: '#bae6fd', metalness: 0.04, roughness: 0.08, clearcoat: 0.90, clearcoatRoughness: 0.05, opacity: 0.62, transparent: true, microSurface: null },

  // Composites & Elastomers
  { id: 'cfrp', name: 'Carbon Fiber (CFRP)', aliases: ['Carbon Fiber', 'CFRP'], std: 'Quasi-isotropic laminate', density: 1.55, category: 'Composite', color: '#1e293b', metalness: 0.35, roughness: 0.28, clearcoat: 0.75, clearcoatRoughness: 0.14, opacity: 1.0, transparent: false, microSurface: 'carbon_weave' },
  { id: 'fiberglass_g10', name: 'Fiberglass G10 / FR4', aliases: ['G10'], std: 'NEMA G10', density: 1.85, category: 'Composite', color: '#4ade80', metalness: 0.06, roughness: 0.38, clearcoat: 0.25, clearcoatRoughness: 0.30, opacity: 1.0, transparent: false, microSurface: 'carbon_weave' },
  { id: 'nbr_rubber', name: 'Nitrile Rubber (NBR)', aliases: [], std: 'ASTM D2000', density: 1.20, category: 'Elastomer', color: '#1f2937', metalness: 0.01, roughness: 0.78, clearcoat: 0.0, clearcoatRoughness: 0.90, opacity: 1.0, transparent: false, microSurface: 'matte_polymer' },
  { id: 'silicone', name: 'Silicone Rubber', aliases: [], std: 'FDA 21 CFR 177.2600', density: 1.25, category: 'Elastomer', color: '#fb7185', metalness: 0.02, roughness: 0.65, clearcoat: 0.08, clearcoatRoughness: 0.55, opacity: 0.92, transparent: true, microSurface: 'matte_polymer' }
];

export const TRIPLANAR_SURFACE_CONFIG = Object.freeze({
  brushed_metal: { scale: 0.085, normalStrength: 0.24, roughnessStrength: 0.22, bumpScale: 1.8 },
  cast_grain: { scale: 0.14, normalStrength: 0.42, roughnessStrength: 0.30, bumpScale: 2.6 },
  carbon_weave: { scale: 0.18, normalStrength: 0.38, roughnessStrength: 0.34, bumpScale: 2.4 },
  matte_polymer: { scale: 0.16, normalStrength: 0.18, roughnessStrength: 0.20, bumpScale: 1.4 }
});

export const TRIPLANAR_SURFACE_TYPES = Object.freeze(Object.keys(TRIPLANAR_SURFACE_CONFIG));
const TRIPLANAR_REFERENCE_RADIUS = 50.0;

/** @type {Record<string, any>} */
const _triplanarTextureCache = Object.create(null);

function tileableHash2D(x, y, period, seed) {
  const ix = ((x % period) + period) % period;
  const iy = ((y % period) + period) % period;
  let n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  n = (n ^ (n >>> 16)) >>> 0;
  return n / 4294967295.0;
}

function tileableValueNoise(u, v, freq, seed) {
  const fx = u * freq;
  const fy = v * freq;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3.0 - 2.0 * tx);
  const sy = ty * ty * (3.0 - 2.0 * ty);

  const n00 = tileableHash2D(x0, y0, freq, seed);
  const n10 = tileableHash2D(x0 + 1, y0, freq, seed);
  const n01 = tileableHash2D(x0, y0 + 1, freq, seed);
  const n11 = tileableHash2D(x0 + 1, y0 + 1, freq, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function generateMicroSurfaceHeightAndRoughness(surfaceType, size) {
  const count = size * size;
  const height = new Float32Array(count);
  const rough = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      let h = 0.5;
      let r = 0.5;

      if (surfaceType === 'brushed_metal') {
        const streakLow = tileableValueNoise(u * 0.25, v * 4.0, 16, 11);
        const streakHigh = tileableValueNoise(u * 0.5, v * 8.0, 32, 23);
        const microGroove = 0.5 + 0.5 * Math.sin((v * 48.0 + streakLow * 1.4) * Math.PI * 2.0);
        h = streakLow * 0.45 + streakHigh * 0.35 + microGroove * 0.20;
        r = 0.38 + (streakHigh - 0.5) * 0.35 + (1.0 - microGroove) * 0.14;
      } else if (surfaceType === 'cast_grain') {
        const n1 = tileableValueNoise(u, v, 16, 31);
        const n2 = tileableValueNoise(u, v, 32, 47);
        const n3 = tileableValueNoise(u, v, 64, 67);
        const pit = Math.min(1.0, Math.pow(n1 * 0.5 + n2 * 0.35 + n3 * 0.15, 1.35));
        h = pit;
        r = 0.45 + (1.0 - pit) * 0.42;
      } else if (surfaceType === 'carbon_weave') {
        const cells = 8;
        const gx = u * cells;
        const gy = v * cells;
        const ix = Math.floor(gx);
        const iy = Math.floor(gy);
        const fx = gx - ix;
        const fy = gy - iy;
        const phase = ((ix + iy) % 4 + 4) % 4;
        const isWarp = phase < 2;
        const arch = isWarp
          ? Math.sin(fx * Math.PI) * (0.72 + 0.28 * Math.sin(fy * Math.PI))
          : Math.sin(fy * Math.PI) * (0.72 + 0.28 * Math.sin(fx * Math.PI));
        const fiberSub = isWarp
          ? 0.5 + 0.5 * Math.sin(fy * 6.0 * Math.PI)
          : 0.5 + 0.5 * Math.sin(fx * 6.0 * Math.PI);
        h = arch * 0.85 + fiberSub * 0.15;
        r = isWarp ? (0.30 + (1.0 - arch) * 0.35) : (0.52 + (1.0 - arch) * 0.30);
      } else {
        const n1 = tileableValueNoise(u, v, 24, 79);
        const n2 = tileableValueNoise(u, v, 48, 97);
        h = n1 * 0.6 + n2 * 0.4;
        r = 0.48 + (n2 - 0.5) * 0.28;
      }

      height[idx] = Math.max(0.0, Math.min(1.0, h));
      rough[idx] = Math.max(0.0, Math.min(1.0, r));
    }
  }

  return { height, rough };
}

/**
 * Compute uTriScale relative to model bounding radius so micro-surface detail scales
 * consistently across tiny (5 mm) and large (5000 mm) CAD models.
 *
 * @param {string} surfaceType
 * @param {number} [modelRadius=50]
 */
export function computeTriplanarScale(surfaceType, modelRadius = TRIPLANAR_REFERENCE_RADIUS) {
  const cfg = TRIPLANAR_SURFACE_CONFIG[surfaceType] || TRIPLANAR_SURFACE_CONFIG.brushed_metal;
  const r = (typeof modelRadius === 'number' && Number.isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : TRIPLANAR_REFERENCE_RADIUS;
  return cfg.scale * (TRIPLANAR_REFERENCE_RADIUS / Math.max(r, 0.5));
}

/**
 * Generate or retrieve cached procedural triplanar micro-surface normal & roughness DataTextures.
 * @param {string} surfaceType
 * @param {number} [size=128]
 */
export function getTriplanarMicroSurfaceMaps(surfaceType, size = 128) {
  if (!surfaceType || !TRIPLANAR_SURFACE_CONFIG[surfaceType]) return null;
  const cacheKey = `${surfaceType}_${size}`;
  if (_triplanarTextureCache[cacheKey]) return _triplanarTextureCache[cacheKey];

  const cfg = TRIPLANAR_SURFACE_CONFIG[surfaceType];
  const { height, rough } = generateMicroSurfaceHeightAndRoughness(surfaceType, size);
  const normalBytes = new Uint8Array(size * size * 4);
  const roughBytes = new Uint8Array(size * size * 4);
  const bump = cfg.bumpScale;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const tl = height[ym * size + xm];
      const t = height[ym * size + x];
      const tr = height[ym * size + xp];
      const l = height[y * size + xm];
      const r = height[y * size + xp];
      const bl = height[yp * size + xm];
      const b = height[yp * size + x];
      const br = height[yp * size + xp];

      const dx = ((tr + 2.0 * r + br) - (tl + 2.0 * l + bl)) * bump;
      const dy = ((bl + 2.0 * b + br) - (tl + 2.0 * t + tr)) * bump;
      const dz = 1.0;
      const invLen = 1.0 / Math.hypot(dx, dy, dz);

      const nx = -dx * invLen;
      const ny = -dy * invLen;
      const nz = dz * invLen;

      const idx = (y * size + x) * 4;
      normalBytes[idx] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      normalBytes[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      normalBytes[idx + 2] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      normalBytes[idx + 3] = 255;

      const rv = Math.max(0, Math.min(255, Math.round(rough[y * size + x] * 255)));
      roughBytes[idx] = rv;
      roughBytes[idx + 1] = rv;
      roughBytes[idx + 2] = rv;
      roughBytes[idx + 3] = 255;
    }
  }

  const normalMap = new THREE.DataTexture(normalBytes, size, size, THREE.RGBAFormat);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.magFilter = THREE.LinearFilter;
  normalMap.minFilter = THREE.LinearMipmapLinearFilter;
  normalMap.generateMipmaps = true;
  normalMap.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughBytes, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.magFilter = THREE.LinearFilter;
  roughnessMap.minFilter = THREE.LinearMipmapLinearFilter;
  roughnessMap.generateMipmaps = true;
  roughnessMap.needsUpdate = true;

  const bundle = {
    surfaceType,
    size,
    config: cfg,
    normalMap,
    roughnessMap,
    normalBytes,
    roughBytes
  };
  _triplanarTextureCache[cacheKey] = bundle;
  return bundle;
}

/**
 * Attach procedural triplanar micro-surface shader injection to a PBR material.
 * Transforms object-space triplanar normal perturbations cleanly into view space via normalMatrix,
 * and scales uTriScale relative to model bounding radius.
 *
 * @param {THREE.Material | any} material
 * @param {string | null} surfaceType
 * @param {{ size?: number, scale?: number, modelRadius?: number, normalStrength?: number, roughnessStrength?: number }} [options]
 */
export function attachTriplanarMicroSurface(material, surfaceType, options = {}) {
  if (!material) return false;
  if (!material.userData) material.userData = {};

  if (!surfaceType || !TRIPLANAR_SURFACE_CONFIG[surfaceType]) {
    if (material.userData.triplanarMicroSurface) {
      delete material.userData.triplanarMicroSurface;
      delete material.userData.triplanarMaps;
      delete material.userData.triplanarShader;
      material.onBeforeCompile = function () {};
      material.customProgramCacheKey = function () { return 'cad_standard_default'; };
      material.needsUpdate = true;
    }
    return false;
  }

  const bundle = getTriplanarMicroSurfaceMaps(surfaceType, options.size || 128);
  if (!bundle) return false;

  const scale = typeof options.scale === 'number'
    ? options.scale
    : computeTriplanarScale(surfaceType, options.modelRadius);
  const normalStrength = typeof options.normalStrength === 'number' ? options.normalStrength : bundle.config.normalStrength;
  const roughnessStrength = typeof options.roughnessStrength === 'number' ? options.roughnessStrength : bundle.config.roughnessStrength;

  material.userData.triplanarMicroSurface = surfaceType;
  material.userData.triplanarMaps = bundle;
  material.userData.triplanarParams = { scale, normalStrength, roughnessStrength, modelRadius: options.modelRadius || TRIPLANAR_REFERENCE_RADIUS };

  material.customProgramCacheKey = function () {
    return `cad_triplanar_v4_${surfaceType}`;
  };

  material.onBeforeCompile = function (shader) {
    shader.uniforms.uTriNormalMap = { value: bundle.normalMap };
    shader.uniforms.uTriRoughnessMap = { value: bundle.roughnessMap };
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uTriNormalStrength = { value: normalStrength };
    shader.uniforms.uTriRoughnessStrength = { value: roughnessStrength };
    material.userData.triplanarShader = shader;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nvarying vec3 vTriObjPos;\nvarying vec3 vTriObjNormal;\nvarying mat3 vTriNormalMatrix;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvTriObjPos = position;\nvTriObjNormal = normalize(objectNormal);\nvTriNormalMatrix = normalMatrix;'
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        [
          '#include <common>',
          'uniform sampler2D uTriNormalMap;',
          'uniform sampler2D uTriRoughnessMap;',
          'uniform float uTriScale;',
          'uniform float uTriNormalStrength;',
          'uniform float uTriRoughnessStrength;',
          'varying vec3 vTriObjPos;',
          'varying vec3 vTriObjNormal;',
          'varying mat3 vTriNormalMatrix;',
          'vec3 cadTriplanarBlendWeights(vec3 n) {',
          '  vec3 w = pow(abs(normalize(n)), vec3(4.0));',
          '  return w / max(w.x + w.y + w.z, 1e-5);',
          '}'
        ].join('\n')
      )
      .replace(
        '#include <roughnessmap_fragment>',
        [
          '#include <roughnessmap_fragment>',
          '{',
          '  vec3 triW = cadTriplanarBlendWeights(vTriObjNormal);',
          '  float rX = texture2D(uTriRoughnessMap, vTriObjPos.zy * uTriScale).g;',
          '  float rY = texture2D(uTriRoughnessMap, vTriObjPos.xz * uTriScale).g;',
          '  float rZ = texture2D(uTriRoughnessMap, vTriObjPos.xy * uTriScale).g;',
          '  float triRough = rX * triW.x + rY * triW.y + rZ * triW.z;',
          '  roughnessFactor = clamp(roughnessFactor + (triRough - 0.5) * uTriRoughnessStrength, 0.04, 1.0);',
          '}'
        ].join('\n')
      )
      .replace(
        '#include <normal_fragment_maps>',
        [
          '#include <normal_fragment_maps>',
          '{',
          '  vec3 triW = cadTriplanarBlendWeights(vTriObjNormal);',
          '  vec2 tX = (texture2D(uTriNormalMap, vTriObjPos.zy * uTriScale).xy * 2.0 - 1.0);',
          '  vec2 tY = (texture2D(uTriNormalMap, vTriObjPos.xz * uTriScale).xy * 2.0 - 1.0);',
          '  vec2 tZ = (texture2D(uTriNormalMap, vTriObjPos.xy * uTriScale).xy * 2.0 - 1.0);',
          '  vec3 objPerturbX = vec3(0.0, tX.y, tX.x) * triW.x;',
          '  vec3 objPerturbY = vec3(tY.x, 0.0, tY.y) * triW.y;',
          '  vec3 objPerturbZ = vec3(tZ.x, tZ.y, 0.0) * triW.z;',
          '  vec3 objPerturb = (objPerturbX + objPerturbY + objPerturbZ) * uTriNormalStrength;',
          '  vec3 viewPerturb = vTriNormalMatrix * objPerturb;',
          '  normal = normalize(normal + viewPerturb);',
          '}'
        ].join('\n')
      );
  };

  material.needsUpdate = true;
  return true;
}

/**
 * Update uTriScale uniform in-place on materials when model bounding radius changes.
 * @param {Array<any>} materialsOrBodies
 * @param {number} modelRadius
 */
export function updateTriplanarModelScale(materialsOrBodies, modelRadius) {
  if (!Array.isArray(materialsOrBodies)) return;
  for (const item of materialsOrBodies) {
    const mats = item && item.mesh
      ? (Array.isArray(item.mesh.material) ? item.mesh.material : [item.mesh.material])
      : [item];
    for (const mat of mats) {
      if (!mat || !mat.userData || !mat.userData.triplanarMicroSurface) continue;
      const newScale = computeTriplanarScale(mat.userData.triplanarMicroSurface, modelRadius);
      if (mat.userData.triplanarParams) {
        mat.userData.triplanarParams.scale = newScale;
        mat.userData.triplanarParams.modelRadius = modelRadius;
      }
      if (mat.userData.triplanarShader && mat.userData.triplanarShader.uniforms.uTriScale) {
        mat.userData.triplanarShader.uniforms.uTriScale.value = newScale;
      }
    }
  }
}

export function disposeTriplanarMicroSurfaceCache() {
  for (const key of Object.keys(_triplanarTextureCache)) {
    const entry = _triplanarTextureCache[key];
    if (entry) {
      if (entry.normalMap) entry.normalMap.dispose();
      if (entry.roughnessMap) entry.roughnessMap.dispose();
    }
    delete _triplanarTextureCache[key];
  }
}

// =============================================================
// Canonical Mass, Volume, Area, Density & Unit Formatting (via cadStore.js)
// =============================================================

/**
 * Clamp 3D print infill percentage to [5, 100].
 * @param {unknown} p
 */
export function clampInfill(p) {
  const val = Number(p);
  if (!Number.isFinite(val) || val <= 0) return 5;
  return Math.max(5, Math.min(100, Math.round(val)));
}

/**
 * Compute exact canonical mass & physical properties (zero 27.6x unit mismatch!).
 * Canonical inputs: volume in mm^3, area in mm^2, density in g/cm^3.
 *
 * @param {{
 *   volumeMm3: number,
 *   areaMm2?: number,
 *   bboxMm?: { x: number, y: number, z: number },
 *   densityGPerCm3: number,
 *   infillPercent?: number,
 *   unit?: string
 * }} params
 */
export function computePhysicalProperties(params) {
  const unitMeta = getUnitMeta(params.unit || cadStore.get('currentUnit'));
  const volMm3 = Math.max(0, Number.isFinite(Number(params.volumeMm3)) ? Number(params.volumeMm3) : 0);
  const areaMm2 = Math.max(0, Number.isFinite(Number(params.areaMm2)) ? Number(params.areaMm2) : 0);
  const density = Math.max(0, Number.isFinite(Number(params.densityGPerCm3)) ? Number(params.densityGPerCm3) : 0);
  const infill = params.infillPercent !== undefined ? clampInfill(params.infillPercent) : 100;
  const infillFactor = infill / 100.0;

  // Canonical mass: volumeCm3 (mm^3 / 1000) * density (g/cm^3) = grams (independent of display unit!)
  const effectiveVolMm3 = volMm3 * infillFactor;
  const effectiveVolCm3 = effectiveVolMm3 / 1000.0;
  const massGrams = effectiveVolCm3 * density;
  const massKg = massGrams / 1000.0;

  const filamentAreaMm2 = Math.PI * Math.pow(1.75 / 2.0, 2);
  const filamentConstant = filamentAreaMm2 * 1000.0;
  const filamentLengthMeters = effectiveVolMm3 > 0 ? effectiveVolMm3 / filamentConstant : 0;
  const spoolFractionPercent = (massGrams / 1000.0) * 100.0;

  const bb = params.bboxMm || { x: 0, y: 0, z: 0 };
  const bboxFormatted =
    `${convertFromMm(bb.x, unitMeta.id).toFixed(unitMeta.decimals)} × ` +
    `${convertFromMm(bb.y, unitMeta.id).toFixed(unitMeta.decimals)} × ` +
    `${convertFromMm(bb.z, unitMeta.id).toFixed(unitMeta.decimals)} ${unitMeta.label}`;

  return {
    unit: unitMeta.id,
    system: unitMeta.system,
    volumeMm3: volMm3,
    effectiveVolMm3,
    effectiveVolCm3,
    areaMm2,
    densityGPerCm3: density,
    infillPercent: infill,
    massGrams,
    massKg,
    filamentLengthMeters,
    spoolFractionPercent,
    formatted: {
      mass: formatMass(massGrams, unitMeta.id),
      density: formatDensity(density, unitMeta.id),
      volume: formatVolume(volMm3, unitMeta.id),
      area: formatArea(areaMm2, unitMeta.id),
      bbox: bboxFormatted
    }
  };
}

/**
 * Format mass given in grams using cadStore (mm/cm/m -> g/kg; in/ft -> oz/lb).
 * @param {number} grams
 * @param {string} [unit]
 */
export function formatWeightValue(grams, unit) {
  return formatMass(grams, unit || cadStore.get('currentUnit'));
}

/**
 * Format density given in g/cm^3 using cadStore (mm/cm/m -> g/cm^3; in/ft -> lb/in^3).
 * @param {number} gPerCm3
 * @param {string} [unit]
 */
export function formatDensityValue(gPerCm3, unit) {
  return formatDensity(gPerCm3, unit || cadStore.get('currentUnit'));
}

/**
 * Format length given in mm using cadStore.
 * @param {number} mmVal
 * @param {string} [unit]
 */
export function formatDim(mmVal, unit) {
  return formatLength(mmVal, unit || cadStore.get('currentUnit'));
}

/**
 * Format area given in mm^2 using cadStore.
 * @param {number} areaMm2
 * @param {string} [unit]
 */
export function formatAreaValue(areaMm2, unit) {
  return formatArea(areaMm2, unit || cadStore.get('currentUnit'));
}

/**
 * Format volume given in mm^3 using cadStore.
 * @param {number} volMm3
 * @param {string} [unit]
 */
export function formatVolumeValue(volMm3, unit) {
  return formatVolume(volMm3, unit || cadStore.get('currentUnit'));
}

const STORAGE_CUSTOM_MATERIALS_KEY = 'quicklook_custom_materials_v1';
const STORAGE_INFILL_KEY = 'quicklook_infill_v1';
const STORAGE_FILAMENT_PRICE_KEY = 'quicklook_filament_price_per_kg_v1';

/** @param {number} fallback */
function loadPersistedFilamentPrice(fallback = 25.0) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return fallback;
    const raw = localStorage.getItem(STORAGE_FILAMENT_PRICE_KEY);
    if (raw === null || raw === '') return fallback;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  } catch (_) {
    return fallback;
  }
}

/** @param {number} price */
function savePersistedFilamentPrice(price) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(STORAGE_FILAMENT_PRICE_KEY, String(price));
  } catch (_) {
    // Ignore storage quota / sandbox errors
  }
}

/** @returns {MaterialDef[]} */
function loadPersistedCustomMaterials() {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return [];
    const raw = localStorage.getItem(STORAGE_CUSTOM_MATERIALS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m) => m && typeof m.id === 'string' && typeof m.name === 'string' && Number.isFinite(Number(m.density)) && Number(m.density) > 0);
  } catch (_) {
    return [];
  }
}

/** @param {MaterialDef[]} list */
function savePersistedCustomMaterials(list) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(STORAGE_CUSTOM_MATERIALS_KEY, JSON.stringify(list));
  } catch (_) {
    // Ignore storage quota / sandbox errors
  }
}

/** @param {number} fallback */
function loadPersistedInfill(fallback = 20) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return fallback;
    const raw = localStorage.getItem(STORAGE_INFILL_KEY);
    if (raw === null || raw === '') return fallback;
    const num = Number(raw);
    return Number.isFinite(num) ? clampInfill(num) : fallback;
  } catch (_) {
    return fallback;
  }
}

/** @param {number} pct */
function savePersistedInfill(pct) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(STORAGE_INFILL_KEY, String(clampInfill(pct)));
  } catch (_) {
    // Ignore storage quota / sandbox errors
  }
}

/**
 * Shell-aware 3D Printing estimator supporting both FDM Filament and SLA/DLP Resin.
 * @param {{
 *   volMm3: number,
 *   areaMm2?: number,
 *   densityGcm3?: number,
 *   processMode?: 'fdm' | 'sla',
 *   fdmWallMm?: number,
 *   infillPercent?: number,
 *   filamentDiameterMm?: number,
 *   resinMode?: 'solid' | 'hollowed',
 *   resinWallMm?: number,
 *   pricePerKg?: number,
 *   pricePerLiter?: number
 * }} params
 */
export function compute3DPrintEstimate(params) {
  const volMm3 = Math.max(0, Number.isFinite(Number(params.volMm3)) ? Number(params.volMm3) : 0);
  const areaMm2 = Math.max(0, Number.isFinite(Number(params.areaMm2)) ? Number(params.areaMm2) : 0);
  const densityGcm3 = Math.max(0, Number.isFinite(Number(params.densityGcm3)) ? Number(params.densityGcm3) : 1.24);
  const processMode = params.processMode === 'sla' ? 'sla' : 'fdm';
  const infillPercent = params.infillPercent !== undefined ? clampInfill(params.infillPercent) : 20;

  if (processMode === 'sla') {
    const resinMode = params.resinMode === 'hollowed' ? 'hollowed' : 'solid';
    const rawWall = Number(params.resinWallMm);
    const resinWallMm = Number.isFinite(rawWall) ? Math.max(0.8, Math.min(8.0, rawWall)) : 2.0;
    const effectiveVolMm3 = resinMode === 'hollowed'
      ? (areaMm2 > 0 ? Math.min(volMm3, areaMm2 * resinWallMm) : volMm3 * 0.5)
      : volMm3;
    const resinMl = effectiveVolMm3 / 1000.0;
    const massGrams = resinMl * densityGcm3;
    const bottlePercent = (resinMl / 1000.0) * 100.0;
    const pricePerLiter = Number.isFinite(Number(params.pricePerLiter)) && Number(params.pricePerLiter) >= 0
      ? Number(params.pricePerLiter)
      : 45.0;
    const costUsd = (resinMl / 1000.0) * pricePerLiter;
    return {
      processMode: /** @type {'sla'} */ ('sla'),
      resinMode,
      resinWallMm,
      shellVolMm3: effectiveVolMm3,
      coreVolMm3: 0,
      effectiveVolMm3,
      effectiveVolCm3: resinMl,
      resinMl,
      filamentMeters: 0,
      massGrams,
      massKg: massGrams / 1000.0,
      spoolPercent: bottlePercent,
      bottlePercent,
      costUsd,
      pricePerLiter
    };
  }

  const rawFdmWall = Number(params.fdmWallMm);
  const wallMm = Number.isFinite(rawFdmWall) ? Math.max(0.4, Math.min(6.0, rawFdmWall)) : 1.2;
  const shellVolMm3 = areaMm2 > 0 ? Math.min(volMm3, areaMm2 * wallMm) : volMm3 * 0.35;
  const coreVolMm3 = Math.max(0, volMm3 - shellVolMm3);
  const effectiveVolMm3 = shellVolMm3 + coreVolMm3 * (infillPercent / 100.0);
  const effectiveVolCm3 = effectiveVolMm3 / 1000.0;
  const massGrams = effectiveVolCm3 * densityGcm3;
  const diamMm = Number(params.filamentDiameterMm) === 2.85 ? 2.85 : 1.75;
  const filamentAreaMm2 = Math.PI * Math.pow(diamMm / 2.0, 2);
  const filamentMeters = effectiveVolMm3 > 0 ? effectiveVolMm3 / (filamentAreaMm2 * 1000.0) : 0;
  const spoolPercent = (massGrams / 1000.0) * 100.0;
  const pricePerKg = Number.isFinite(Number(params.pricePerKg)) && Number(params.pricePerKg) >= 0
    ? Number(params.pricePerKg)
    : 25.0;
  const costUsd = (massGrams / 1000.0) * pricePerKg;

  return {
    processMode: /** @type {'fdm'} */ ('fdm'),
    wallMm,
    infillPercent,
    filamentDiameterMm: diamMm,
    shellVolMm3,
    coreVolMm3,
    effectiveVolMm3,
    effectiveVolCm3,
    resinMl: 0,
    filamentMeters,
    massGrams,
    massKg: massGrams / 1000.0,
    spoolPercent,
    bottlePercent: 0,
    costUsd,
    pricePerKg
  };
}

/**
 * Create a stateful Materials Engine instance bound to cadStore.
 * @param {{ store?: typeof cadStore, materialPipeline?: any, requestRender?: (frames?: number) => void }} [deps]
 */
export function createMaterialsEngine(deps = {}) {
  const store = deps.store || cadStore;
  const materialPipeline = deps.materialPipeline || null;
  const requestRender = deps.requestRender || (() => {});

  let selectedMaterialId = 'al_6061';
  let applyMaterialColorTo3D = false;
  let activeCategory = 'All';
  /** @type {'fdm' | 'sla'} */
  let printProcessMode = 'fdm';
  let fdmWallMm = 1.2;
  let filamentDiameterMm = 1.75;
  /** @type {'solid' | 'hollowed'} */
  let resinMode = 'solid';
  let resinWallMm = 2.0;
  let resinPricePerLiter = 45.0;
  /** @type {MaterialDef | null} */
  let matchedSwMaterial = null;

  /** @type {MaterialDef[]} */
  let customMaterials = loadPersistedCustomMaterials();
  let currentInfillPercent = loadPersistedInfill(20);
  let filamentPricePerKg = loadPersistedFilamentPrice(25.0);
  let isMassPanelInitialized = false;
  /** @type {{ onMaterialApplied?: (mat: MaterialDef) => void, showToast?: (msg: string, level?: string) => void }} */
  let panelOpts = {};
  /** @type {Array<() => void>} */
  const panelCleanups = [];

  function getAllMaterials() {
    return [...customMaterials, ...STANDARD_MATERIALS];
  }

  /** @param {string} query */
  function findMaterial(query) {
    if (!query) return null;
    const q = String(query).trim().toLowerCase();
    return getAllMaterials().find((m) =>
      m.id.toLowerCase() === q ||
      m.name.toLowerCase() === q ||
      (Array.isArray(m.aliases) && m.aliases.some((a) => a.toLowerCase() === q))
    ) || null;
  }

  /**
   * Fuzzy-match SolidWorks / CAD metadata material strings (e.g. "AISI 304", "6061 Alloy", "PA12").
   * @param {string} rawName
   * @returns {MaterialDef | null}
   */
  function matchMaterialFromMetadata(rawName) {
    if (typeof rawName !== 'string' || !rawName.trim()) return null;
    const exact = findMaterial(rawName);
    if (exact) return exact;
    const q = rawName.trim().toLowerCase();
    const tokens = [
      { re: /\b316\s*l?\b/, id: 'ss_316' },
      { re: /\b304\b/, id: 'ss_304' },
      { re: /\b1018\b/, id: 'steel_1018' },
      { re: /\b4140\b/, id: 'steel_4140' },
      { re: /\ba36\b/, id: 'steel_a36' },
      { re: /\bd2\b/, id: 'tool_d2' },
      { re: /\b7075\b/, id: 'al_7075' },
      { re: /\b6061\b/, id: 'al_6061' },
      { re: /\b5052\b/, id: 'al_5052' },
      { re: /\b2024\b/, id: 'al_2024' },
      { re: /\ba380\b/, id: 'al_cast_a380' },
      { re: /ti-?6al-?4v|titanium/, id: 'ti_gr5' },
      { re: /\bc360\b|brass/, id: 'brass_c360' },
      { re: /bronze/, id: 'bronze_c510' },
      { re: /copper/, id: 'cu_c11000' },
      { re: /\bpa\s*12\b/, id: 'nylon_pa12' },
      { re: /\bpa\s*6\b|nylon/, id: 'nylon_pa6' },
      { re: /delrin|acetal|\bpom\b/, id: 'pom_delrin' },
      { re: /polycarbonate|lexan/, id: 'pc_lexan' },
      { re: /peek/, id: 'peek' },
      { re: /ptfe|teflon/, id: 'ptfe_teflon' },
      { re: /acrylic|pmma/, id: 'pmma_acrylic' },
      { re: /carbon\s*fiber|cfrp/, id: 'cfrp' },
      { re: /resin|sla/, id: 'uv_resin_sla' },
      { re: /\bpetg\b/, id: 'petg' },
      { re: /\basa\b/, id: 'asa' },
      { re: /\babs\b/, id: 'abs' },
      { re: /\btpu\b/, id: 'tpu' },
      { re: /\bpla\b/, id: 'pla' },
      { re: /stainless/, id: 'ss_304' },
      { re: /cast\s*iron/, id: 'cast_iron_gray' },
      { re: /steel/, id: 'steel_1018' },
      { re: /aluminu?m/, id: 'al_6061' }
    ];
    for (const rule of tokens) {
      if (rule.re.test(q)) {
        const hit = findMaterial(rule.id);
        if (hit) return hit;
      }
    }
    return getAllMaterials().find((m) =>
      q.includes(m.name.toLowerCase()) ||
      m.name.toLowerCase().includes(q) ||
      (m.std && m.std.toLowerCase().includes(q))
    ) || null;
  }

  function getSelectedMaterial() {
    return findMaterial(selectedMaterialId) || STANDARD_MATERIALS[0];
  }

  /**
   * Canonical density lookup (g/cm^3) for a body, shared across Mass, CoM, and Tree.
   * @param {any} body
   * @returns {number}
   */
  function getBodyDensity(body) {
    if (body && typeof body.materialDensity === 'number' && Number.isFinite(body.materialDensity) && body.materialDensity > 0) {
      return body.materialDensity;
    }
    if (body) {
      const matLookup = body.materialId
        ? findMaterial(body.materialId)
        : (body.materialPreset ? findMaterial(body.materialPreset) : null);
      if (matLookup && matLookup.density > 0) return matLookup.density;
    }
    const activeMat = getSelectedMaterial();
    return activeMat && activeMat.density > 0 ? activeMat.density : 2.70;
  }

  /** @param {boolean} enabled */
  function setApplyMaterialColorTo3D(enabled) {
    applyMaterialColorTo3D = Boolean(enabled);
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const chk = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-apply-mat-color'));
      if (chk) chk.checked = applyMaterialColorTo3D;
    }
    return applyMaterialColorTo3D;
  }

  function getApplyMaterialColorTo3D() {
    return applyMaterialColorTo3D;
  }

  function resetToCadNativeColors() {
    const bodies = store.get('modelBodies') || [];
    if (materialPipeline && typeof materialPipeline.resetAllAppearanceOverrides === 'function') {
      materialPipeline.resetAllAppearanceOverrides();
    }
    for (const b of bodies) {
      if (!b) continue;
      b.customColor = null;
      if (b.mesh && b.mesh.userData) b.mesh.userData.hasCustomMaterial = false;
    }
    store.emit('materialsChanged', { resetNativeColors: true });
    if (typeof panelOpts.showToast === 'function') {
      panelOpts.showToast('Restored native CAD colors', 'info');
    }
    requestRender(3);
  }

  /**
   * Select a material for density/mass calculations.
   * Visual 3D color/PBR override is applied ONLY when `options.applyColor ?? applyMaterialColorTo3D` is true.
   * @param {string} id
   * @param {number | { applyColor?: boolean, modelRadius?: number }} [optionsOrRadius]
   */
  function selectMaterial(id, optionsOrRadius) {
    const matched = findMaterial(id);
    if (!matched) return null;
    const isOptsObj = optionsOrRadius && typeof optionsOrRadius === 'object';
    const modelRadius = isOptsObj ? optionsOrRadius.modelRadius : (typeof optionsOrRadius === 'number' ? optionsOrRadius : undefined);
    const shouldApplyColor = isOptsObj && optionsOrRadius.applyColor !== undefined
      ? Boolean(optionsOrRadius.applyColor)
      : applyMaterialColorTo3D;

    selectedMaterialId = matched.id;
    const bodies = store.get('modelBodies') || [];
    const targetIdx = store.get('selectedBodyForProps');
    const isSingleTarget = typeof targetIdx === 'number' && targetIdx >= 0;

    if (isSingleTarget) {
      const target = bodies.find((b) => b && b.id === targetIdx);
      if (target) {
        target.materialId = matched.id;
        target.materialPreset = matched.name;
        target.materialDensity = matched.density;
        if (shouldApplyColor) {
          applyMaterialVisualsToBody(target, matched, modelRadius);
        }
      }
    } else {
      store.set('activeMaterialDensity', matched.density, { silent: true });
      store.set('activeMaterialName', matched.name, { silent: true });
      for (const b of bodies) {
        if (!b) continue;
        b.materialId = matched.id;
        b.materialPreset = matched.name;
        b.materialDensity = matched.density;
        if (shouldApplyColor) {
          applyMaterialVisualsToBody(b, matched, modelRadius);
        }
      }
    }

    if (matched.isResin) {
      printProcessMode = 'sla';
    }

    store.emit('materialsChanged', {
      materialId: matched.id,
      density: matched.density,
      name: matched.name,
      appliedColor: shouldApplyColor
    });
    requestRender(3);
    if (isMassPanelInitialized) {
      updatePhysicalPropertiesCard();
    }
    return matched;
  }

  /**
   * Apply PBR + triplanar micro-surface visuals to a body (routed through MaterialPipeline when available).
   * @param {any} body
   * @param {string | MaterialDef} [matDef]
   * @param {number} [modelRadius]
   */
  function applyMaterialVisualsToBody(body, matDef, modelRadius) {
    const matInfo = typeof matDef === 'string' ? findMaterial(matDef) : (matDef || getSelectedMaterial());
    if (!matInfo || !body || !body.mesh) return false;

    if (materialPipeline && typeof materialPipeline.setAppearanceOverride === 'function') {
      materialPipeline.setAppearanceOverride(body.id !== undefined ? body.id : body, {
        colorHex: matInfo.color,
        metalness: matInfo.metalness,
        roughness: matInfo.roughness,
        opacity: matInfo.opacity,
        clearcoat: matInfo.clearcoat,
        clearcoatRoughness: matInfo.clearcoatRoughness,
        presetName: matInfo.name,
        triplanarParams: matInfo.microSurface ? { surfaceType: matInfo.microSurface, modelRadius } : null
      });
    } else if (body.mesh.material) {
      const mats = Array.isArray(body.mesh.material) ? body.mesh.material : [body.mesh.material];
      for (const m of mats) {
        if (!m || m.isShaderMaterial) continue;
        m.vertexColors = false;
        if (matInfo.color && m.color && typeof m.color.set === 'function') {
          m.color.set(matInfo.color);
        }
        if (typeof matInfo.metalness === 'number') m.metalness = matInfo.metalness;
        if (typeof matInfo.roughness === 'number') m.roughness = matInfo.roughness;
        if (typeof matInfo.clearcoat === 'number') m.clearcoat = matInfo.clearcoat;
        if (typeof matInfo.clearcoatRoughness === 'number') m.clearcoatRoughness = matInfo.clearcoatRoughness;
        if (typeof matInfo.opacity === 'number') {
          m.opacity = matInfo.opacity;
          m.transparent = Boolean(matInfo.transparent || matInfo.opacity < 0.999);
          m.depthWrite = m.opacity > 0.85;
        }
        attachTriplanarMicroSurface(m, matInfo.microSurface || null, { modelRadius });
        m.needsUpdate = true;
      }
    }

    if (body.mesh.userData) body.mesh.userData.hasCustomMaterial = true;
    body.materialId = matInfo.id;
    body.materialPreset = matInfo.name;
    body.materialDensity = matInfo.density;
    body.customColor = matInfo.color;
    requestRender(2);
    return true;
  }

  /** @param {string} name @param {number} densityGPerCm3 */
  function addCustomMaterial(name, densityGPerCm3) {
    const trimmed = String(name || '').trim();
    const dens = Number(densityGPerCm3);
    if (!trimmed || !Number.isFinite(dens) || dens <= 0) return null;
    const dup = getAllMaterials().some((m) => m.name.toLowerCase() === trimmed.toLowerCase());
    if (dup) return null;

    /** @type {MaterialDef} */
    const newMat = {
      id: 'custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      name: trimmed,
      std: 'Custom User Defined',
      category: 'Custom',
      density: dens,
      isCustom: true,
      color: '#94a3b8',
      metalness: 0.45,
      roughness: 0.35,
      clearcoat: 0.10,
      clearcoatRoughness: 0.30,
      opacity: 1.0,
      transparent: false,
      microSurface: null
    };
    customMaterials.unshift(newMat);
    selectedMaterialId = newMat.id;
    savePersistedCustomMaterials(customMaterials);
    return newMat;
  }

  /** @param {string} id */
  function deleteCustomMaterial(id) {
    const before = customMaterials.length;
    customMaterials = customMaterials.filter((m) => m.id !== id);
    if (selectedMaterialId === id) selectedMaterialId = 'al_6061';
    savePersistedCustomMaterials(customMaterials);
    if (isMassPanelInitialized) {
      updatePhysicalPropertiesCard();
    }
    return customMaterials.length < before;
  }

  function syncInfillDomControls() {
    if (typeof document === 'undefined') return;
    const infillSlider = typeof document.getElementById === 'function'
      ? /** @type {HTMLInputElement | null} */ (document.getElementById('infill-slider'))
      : null;
    if (infillSlider) {
      infillSlider.value = String(currentInfillPercent);
    }
    const valEl = typeof document.getElementById === 'function'
      ? document.getElementById('infill-val')
      : null;
    if (valEl) {
      valEl.textContent = `${currentInfillPercent}%`;
    }

    /** @type {Set<any>} */
    const btnSet = new Set();
    if (typeof document.querySelectorAll === 'function') {
      for (const b of Array.from(document.querySelectorAll('.btn-preset-infill'))) {
        if (b) btnSet.add(b);
      }
    }
    const sectionEl = typeof document.getElementById === 'function'
      ? document.getElementById('section-infill')
      : null;
    if (sectionEl && typeof sectionEl.querySelectorAll === 'function') {
      for (const b of Array.from(sectionEl.querySelectorAll('.btn-preset-infill'))) {
        if (b) btnSet.add(b);
      }
    }
    for (const b of btnSet) {
      const bVal = Number(b?.dataset?.infill ?? b?.getAttribute?.('data-infill'));
      const isActive = Number.isFinite(bVal) && bVal === currentInfillPercent;
      if (b?.classList && typeof b.classList.toggle === 'function') {
        b.classList.toggle('active', isActive);
      }
      if (typeof b?.setAttribute === 'function') {
        b.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      }
    }
  }

  /** @param {any} target @param {any} boundaryEl */
  function findInfillPresetButton(target, boundaryEl) {
    if (!target) return null;
    if (typeof target.closest === 'function') {
      const matched = target.closest('.btn-preset-infill');
      if (matched) return matched;
    }
    let cur = target;
    while (cur && cur !== boundaryEl) {
      const hasClass = cur.classList && typeof cur.classList.contains === 'function' && cur.classList.contains('btn-preset-infill');
      const hasAttr = typeof cur.getAttribute === 'function' && cur.getAttribute('data-infill') !== null;
      const hasDataset = Boolean(cur.dataset && cur.dataset.infill !== undefined);
      if (hasClass || hasAttr || hasDataset) return cur;
      cur = cur.parentNode || null;
    }
    return null;
  }

  /** @param {number} pct */
  function setInfill(pct) {
    currentInfillPercent = clampInfill(pct);
    savePersistedInfill(currentInfillPercent);
    syncInfillDomControls();
    if (isMassPanelInitialized) {
      updatePhysicalPropertiesCard();
    }
    return currentInfillPercent;
  }

  function resolveTargetPhysicalInputs() {
    const props = store.get('modelPhysicalProps');
    const bodies = store.get('modelBodies') || [];
    const targetIdx = store.get('selectedBodyForProps');

    if (typeof targetIdx === 'number' && targetIdx >= 0) {
      const body = bodies.find((b) => b && b.id === targetIdx);
      if (body) {
        const volMm3 = typeof body.data?.volumeMm3 === 'number'
          ? Math.abs(body.data.volumeMm3)
          : (typeof body.mesh?.userData?.volumeMm3 === 'number' ? Math.abs(body.mesh.userData.volumeMm3) : 0);
        const areaMm2 = typeof body.data?.areaMm2 === 'number'
          ? body.data.areaMm2
          : (typeof body.mesh?.userData?.areaMm2 === 'number' ? body.mesh.userData.areaMm2 : 0);
        let bboxMm = props ? props.bbox : { x: 0, y: 0, z: 0 };
        let resolvedFromBox = false;
        if (body.mesh) {
          try {
            const box = new THREE.Box3().setFromObject(body.mesh);
            if (!box.isEmpty()) {
              const s = box.getSize(new THREE.Vector3());
              bboxMm = { x: s.x, y: s.y, z: s.z };
              resolvedFromBox = true;
            }
          } catch (_) {
            // fallback to body.data.bbox below
          }
        }
        if (!resolvedFromBox && body.data?.bbox) {
          const b = body.data.bbox;
          if (Array.isArray(b) && b.length >= 3) {
            bboxMm = { x: Number(b[0]) || 0, y: Number(b[1]) || 0, z: Number(b[2]) || 0 };
          } else if (typeof b === 'object' && b.x !== undefined) {
            bboxMm = { x: Number(b.x) || 0, y: Number(b.y) || 0, z: Number(b.z) || 0 };
          }
        }
        return { volMm3, areaMm2, bboxMm };
      }
    }

    return {
      volMm3: props ? Math.abs(Number(props.volumeMm3) || 0) : 0,
      areaMm2: props ? Math.max(0, Number(props.areaMm2) || 0) : 0,
      bboxMm: props && props.bbox ? props.bbox : { x: 0, y: 0, z: 0 }
    };
  }

  /**
   * Canonical Assembly Mass Summary (Single Source of Truth for Mass Banner, Breakdown, CoM, BOM, Capture & Blueprint).
   * @param {{ bodies?: any[], visibleOnly?: boolean, includeInfill?: boolean, selectedBodyId?: any }} [opts]
   */
  function computeAssemblyMassSummary(opts = {}) {
    const rawBodies = Array.isArray(opts.bodies) ? opts.bodies : (store.get('modelBodies') || []);
    const visibleOnly = opts.visibleOnly !== undefined ? Boolean(opts.visibleOnly) : true;
    const activeMat = getSelectedMaterial();
    const fallbackProps = store.get('modelPhysicalProps');
    const selectedId = opts.selectedBodyId !== undefined ? opts.selectedBodyId : store.get('selectedBodyForProps');
    const hasSingleTarget = typeof selectedId === 'number' ? selectedId >= 0 : (selectedId !== null && selectedId !== undefined && selectedId !== -1 && selectedId !== '-1');

    /** @type {Array<{ id: any, bodyId: any, name: string, visible: boolean, isWatertight: boolean, volumeMm3: number, areaMm2: number, densityGcm3: number, density: number, materialName: string, massGrams: number, percentOfTotal: number }>} */
    const bodyRows = [];
    /** @type {Set<string>} */
    const distinctMats = new Set();
    let totalVolumeMm3 = 0;
    let totalAreaMm2 = 0;
    let totalMassGrams = 0;
    let countedBodies = 0;
    let openShellBodyCount = 0;

    if (Array.isArray(rawBodies) && rawBodies.length > 0) {
      for (let i = 0; i < rawBodies.length; i++) {
        const b = rawBodies[i];
        if (!b) continue;
        const bodyId = b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : i);
        if (hasSingleTarget && bodyId !== selectedId) continue;

        const visible = b.visible !== undefined ? Boolean(b.visible) : (b.mesh ? Boolean(b.mesh.visible) : true);
        const isWatertight = !(b.data?.isWatertight === false || b.isWatertight === false);
        const name = String(b.name || b.mesh?.name || `Body ${i + 1}`);

        const matLookup = b.materialId
          ? findMaterial(b.materialId)
          : (b.materialPreset ? findMaterial(b.materialPreset) : null);
        const densityGcm3 = getBodyDensity(b);
        const materialName = String(
          b.materialPreset ||
          (matLookup ? matLookup.name : (activeMat ? activeMat.name : 'Aluminum 6061-T6'))
        );

        let rawArea = typeof b.data?.areaMm2 === 'number'
          ? b.data.areaMm2
          : (typeof b.areaMm2 === 'number'
            ? b.areaMm2
            : (typeof b.mesh?.userData?.areaMm2 === 'number' ? b.mesh.userData.areaMm2 : 0));
        let areaMm2 = Math.max(0, Number.isFinite(Number(rawArea)) ? Number(rawArea) : 0);
        if (areaMm2 === 0 && rawBodies.length === 1 && fallbackProps && typeof fallbackProps.areaMm2 === 'number') {
          areaMm2 = Math.max(0, Number(fallbackProps.areaMm2) || 0);
        }

        let rawVol = typeof b.data?.volumeMm3 === 'number'
          ? b.data.volumeMm3
          : (typeof b.volumeMm3 === 'number'
            ? b.volumeMm3
            : (typeof b.mesh?.userData?.volumeMm3 === 'number' ? b.mesh.userData.volumeMm3 : 0));
        let volumeMm3 = Math.abs(Number.isFinite(Number(rawVol)) ? Number(rawVol) : 0);
        if (volumeMm3 === 0 && isWatertight && rawBodies.length === 1 && fallbackProps && typeof fallbackProps.volumeMm3 === 'number') {
          volumeMm3 = Math.abs(Number(fallbackProps.volumeMm3) || 0);
        }

        const includeInTotals = (!visibleOnly || visible);
        const effVolMm3 = isWatertight ? volumeMm3 : 0;
        const massGrams = includeInTotals ? ((effVolMm3 / 1000.0) * densityGcm3) : 0;

        if (includeInTotals) {
          countedBodies++;
          totalAreaMm2 += areaMm2;
          if (!isWatertight) {
            openShellBodyCount++;
          } else {
            totalVolumeMm3 += effVolMm3;
            totalMassGrams += massGrams;
          }
          distinctMats.add(materialName);
        }

        bodyRows.push({
          id: bodyId,
          bodyId,
          name,
          visible,
          isWatertight,
          volumeMm3: effVolMm3,
          areaMm2,
          densityGcm3,
          density: densityGcm3,
          materialName,
          massGrams,
          percentOfTotal: 0
        });
      }
    } else if (fallbackProps) {
      totalVolumeMm3 = Math.abs(Number(fallbackProps.volumeMm3) || 0);
      totalAreaMm2 = Math.max(0, Number(fallbackProps.areaMm2) || 0);
      totalMassGrams = (totalVolumeMm3 / 1000.0) * (activeMat ? activeMat.density : 2.70);
    }

    for (const r of bodyRows) {
      r.percentOfTotal = (totalMassGrams > 0 && r.massGrams > 0) ? (r.massGrams / totalMassGrams) * 100.0 : 0;
    }

    bodyRows.sort((a, b) => {
      if (a.visible !== b.visible) return a.visible ? -1 : 1;
      if (b.massGrams !== a.massGrams) return b.massGrams - a.massGrams;
      return String(a.name).localeCompare(String(b.name));
    });

    const isOpenShell = countedBodies > 0 && openShellBodyCount === countedBodies;
    let effectiveVolumeMm3 = totalVolumeMm3;
    if (opts.includeInfill && !isOpenShell) {
      const est = compute3DPrintEstimate({
        volMm3: totalVolumeMm3,
        areaMm2: totalAreaMm2,
        densityGcm3: activeMat ? activeMat.density : 1.24,
        processMode: printProcessMode,
        fdmWallMm,
        infillPercent: currentInfillPercent,
        filamentDiameterMm,
        resinMode,
        resinWallMm,
        pricePerKg: filamentPricePerKg,
        pricePerLiter: resinPricePerLiter
      });
      effectiveVolumeMm3 = est.effectiveVolMm3;
    }

    const singleBodyMat = hasSingleTarget && bodyRows.length === 1
      ? (findMaterial(bodyRows[0].materialName) || {
        id: selectedMaterialId,
        name: bodyRows[0].materialName,
        density: bodyRows[0].densityGcm3,
        category: activeMat.category || 'Other',
        color: activeMat.color,
        isResin: Boolean(activeMat.isResin)
      })
      : activeMat;

    return {
      totalVolumeMm3: isOpenShell ? 0 : totalVolumeMm3,
      totalAreaMm2,
      totalMassGrams: isOpenShell ? 0 : totalMassGrams,
      effectiveVolumeMm3: isOpenShell ? 0 : effectiveVolumeMm3,
      isOpenShell,
      openShellBodyCount,
      activeMaterial: {
        id: singleBodyMat.id,
        name: singleBodyMat.name,
        density: singleBodyMat.density,
        category: singleBodyMat.category || 'Other',
        color: singleBodyMat.color,
        isResin: Boolean(singleBodyMat.isResin)
      },
      isMixedMaterials: distinctMats.size > 1,
      bodies: bodyRows
    };
  }

  /**
   * Backwards-compatible category matcher for Mass tab pills.
   * @param {MaterialDef} mat
   * @param {string} category
   */
  function matchesCategory(mat, category) {
    if (!category || category === 'All') return true;
    const c = String(mat.category || '').toLowerCase();
    if (category === '3D Print') return c.includes('3d print');
    if (category === 'Steel') return c.includes('steel');
    if (category === 'Aluminum') return c.includes('aluminum') || c.includes('light alloy');
    if (category === 'Copper') return c.includes('copper') || c.includes('brass');
    if (category === 'Plastic') return c.includes('plastic');
    if (category === 'Other') {
      return !c.includes('3d print') && !c.includes('steel') && !c.includes('aluminum') && !c.includes('light alloy') && !c.includes('copper') && !c.includes('brass') && !c.includes('plastic');
    }
    return true;
  }

  /**
   * Render searchable & categorized material list into #mat-list with keyboard-accessible buttons and delete controls.
   * @param {number} [volCm3]
   */
  function renderMaterialsUI(volCm3) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return [];
    const listEl = document.getElementById('mat-list');
    if (!listEl) return [];

    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('mat-search'));
    const query = searchInput && typeof searchInput.value === 'string'
      ? searchInput.value.trim().toLowerCase()
      : '';

    const effectiveVolCm3 = typeof volCm3 === 'number' && Number.isFinite(volCm3)
      ? Math.max(0, volCm3)
      : (computeAssemblyMassSummary({ visibleOnly: true }).totalVolumeMm3 / 1000.0);

    const unit = store.get('currentUnit') || 'mm';
    const filtered = getAllMaterials().filter((m) => {
      if (!matchesCategory(m, activeCategory)) return false;
      if (!query) return true;
      if (m.name.toLowerCase().includes(query)) return true;
      if (m.id.toLowerCase().includes(query)) return true;
      if (m.std && m.std.toLowerCase().includes(query)) return true;
      if (m.category && m.category.toLowerCase().includes(query)) return true;
      if (Array.isArray(m.aliases) && m.aliases.some((a) => a.toLowerCase().includes(query))) return true;
      return false;
    });

    listEl.innerHTML = '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'mat-empty-state';
      empty.textContent = query ? `No materials matching "${query}"` : 'No materials in this category';
      listEl.appendChild(empty);
      return [];
    }

    for (const mat of filtered) {
      const row = document.createElement('div');
      row.className = mat.id === selectedMaterialId ? 'mat-item-row active' : 'mat-item-row';

      const item = document.createElement('button');
      item.type = 'button';
      item.className = mat.id === selectedMaterialId ? 'mat-item active' : 'mat-item';
      if (item.dataset) item.dataset.matId = mat.id;

      const left = document.createElement('div');
      left.className = 'mat-item-info';
      const title = document.createElement('div');
      title.className = 'mat-item-name';
      title.textContent = mat.name;
      if (mat.isCustom) {
        const badge = document.createElement('span');
        badge.className = 'mat-tag-custom';
        badge.textContent = 'Custom';
        title.appendChild(badge);
      }
      const meta = document.createElement('div');
      meta.className = 'mat-item-std';
      meta.textContent = `${formatDensityValue(mat.density, unit)}${mat.std ? ` | ${mat.std}` : ''}`;
      left.appendChild(title);
      left.appendChild(meta);

      const right = document.createElement('div');
      right.className = 'mat-item-weight';
      right.textContent = formatWeightValue(effectiveVolCm3 * mat.density, unit);

      item.appendChild(left);
      item.appendChild(right);

      if (typeof item.addEventListener === 'function') {
        item.addEventListener('click', () => {
          const applied = selectMaterial(mat.id);
          updatePhysicalPropertiesCard();
          if (applied && typeof panelOpts.onMaterialApplied === 'function') {
            panelOpts.onMaterialApplied(applied);
          }
        });
      }

      row.appendChild(item);

      if (mat.isCustom) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-mat-del';
        delBtn.textContent = '×';
        if (typeof delBtn.setAttribute === 'function') {
          delBtn.setAttribute('aria-label', `Delete custom material ${mat.name}`);
          delBtn.setAttribute('title', 'Delete custom material');
        }
        if (typeof delBtn.addEventListener === 'function') {
          delBtn.addEventListener('click', (/** @type {any} */ e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            deleteCustomMaterial(mat.id);
          });
        }
        row.appendChild(delBtn);
      }

      listEl.appendChild(row);
    }

    return filtered;
  }

  /**
   * Populate physical properties & mass DOM card using canonical computeAssemblyMassSummary.
   */
  function updatePhysicalPropertiesCard() {
    const { bboxMm } = resolveTargetPhysicalInputs();
    const summary = computeAssemblyMassSummary({ visibleOnly: true });
    const activeMat = summary.activeMaterial;
    const density = activeMat ? activeMat.density : 2.70;
    const unit = store.get('currentUnit') || 'mm';
    const unitMeta = getUnitMeta(unit);
    const isImperial = unitMeta.system === 'imperial';

    const volMm3 = summary.totalVolumeMm3;
    const areaMm2 = summary.totalAreaMm2;

    const metrics = computePhysicalProperties({
      volumeMm3: volMm3,
      areaMm2,
      bboxMm,
      densityGPerCm3: density,
      infillPercent: 100,
      unit
    });
    metrics.massGrams = summary.totalMassGrams;
    metrics.massKg = summary.totalMassGrams / 1000.0;
    metrics.formatted.mass = formatMass(summary.totalMassGrams, unit);

    const printEstimate = compute3DPrintEstimate({
      volMm3,
      areaMm2,
      densityGcm3: density,
      processMode: printProcessMode,
      fdmWallMm,
      infillPercent: currentInfillPercent,
      filamentDiameterMm,
      resinMode,
      resinWallMm,
      pricePerKg: filamentPricePerKg,
      pricePerLiter: resinPricePerLiter
    });

    const printMetrics = {
      ...metrics,
      effectiveVolMm3: printEstimate.effectiveVolMm3,
      effectiveVolCm3: printEstimate.effectiveVolCm3,
      massGrams: printEstimate.massGrams,
      massKg: printEstimate.massKg,
      filamentLengthMeters: printEstimate.filamentMeters,
      spoolFractionPercent: printEstimate.processMode === 'sla' ? printEstimate.bottlePercent : printEstimate.spoolPercent,
      resinMl: printEstimate.resinMl,
      costUsd: printEstimate.costUsd,
      processMode: printEstimate.processMode,
      formatted: {
        ...metrics.formatted,
        mass: formatMass(printEstimate.massGrams, unit)
      }
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
      };

      const openShellMsg = 'Open Shell (Volume / Mass N/A)';
      setText('prop-volume', summary.isOpenShell ? openShellMsg : metrics.formatted.volume);
      setText('prop-vol', summary.isOpenShell ? openShellMsg : metrics.formatted.volume);
      setText('prop-area', metrics.formatted.area);
      setText('prop-weight', summary.isOpenShell ? openShellMsg : metrics.formatted.mass);
      setText('active-mat-weight', summary.isOpenShell ? openShellMsg : metrics.formatted.mass);
      setText('prop-dims', metrics.formatted.bbox);
      setText('prop-bbox', metrics.formatted.bbox);
      setText('active-mat-name', summary.isMixedMaterials ? 'Mixed Materials' : (activeMat ? activeMat.name : ''));
      setText('active-mat-density', summary.isMixedMaterials ? 'Per-Body' : metrics.formatted.density);
      setText('infill-val', `${currentInfillPercent}%`);

      setText('print-est-mass', printMetrics.formatted.mass);
      if (printEstimate.processMode === 'sla') {
        setText('print-est-length-label', 'Liquid Resin');
        setText('print-est-spool-label', '1L Bottle');
        setText('print-est-length', `${printEstimate.resinMl.toFixed(2)} mL`);
        setText('print-est-spool', `${printEstimate.bottlePercent.toFixed(1)}% of 1L bottle`);
      } else {
        setText('print-est-length-label', `${filamentDiameterMm.toFixed(2)}mm Filament`);
        setText('print-est-spool-label', '1kg Spool');
        const lenStr = isImperial
          ? `${(printEstimate.filamentMeters * 3.28084).toFixed(2)} ft`
          : `${printEstimate.filamentMeters.toFixed(2)} m`;
        setText('print-est-length', lenStr);
        setText('print-est-spool', `${printEstimate.spoolPercent.toFixed(1)}% of 1kg spool`);
      }
      setText('print-est-cost', `$${printEstimate.costUsd.toFixed(2)}`);

      syncInfillDomControls();
      renderMaterialsUI(volMm3 / 1000.0);
    }

    return { metrics, printMetrics, summary };
  }

  /**
   * Idempotently wire Mass & Materials panel DOM controls (search, infill, custom materials).
   * @param {{ onMaterialApplied?: (mat: MaterialDef) => void, showToast?: (msg: string, level?: string) => void }} [opts]
   */
  function initMassPanel(opts = {}) {
    panelOpts = opts || {};
    if (isMassPanelInitialized) {
      updatePhysicalPropertiesCard();
      return () => {};
    }
    isMassPanelInitialized = true;

    /**
     * @param {EventTarget | null | undefined} el
     * @param {string} type
     * @param {EventListener} handler
     */
    const addListener = (el, type, handler) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener(type, handler);
      panelCleanups.push(() => {
        if (typeof el.removeEventListener === 'function') {
          el.removeEventListener(type, handler);
        }
      });
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('mat-search'));
      addListener(searchInput, 'input', () => {
        renderMaterialsUI();
      });

      const infillSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('infill-slider'));
      const onSliderChanged = () => {
        if (!infillSlider) return;
        setInfill(Number(infillSlider.value));
      };
      addListener(infillSlider, 'input', onSliderChanged);
      addListener(infillSlider, 'change', onSliderChanged);

      /** @param {any} btn @param {any} [evt] */
      const handlePresetActivate = (btn, evt) => {
        if (!btn) return;
        if (evt && typeof evt === 'object') {
          if (evt._v4InfillHandled) return;
          evt._v4InfillHandled = true;
        }
        const val = Number(btn?.dataset?.infill ?? btn?.getAttribute?.('data-infill'));
        if (!Number.isFinite(val)) return;
        setInfill(val);
      };

      const infillSection = document.getElementById('section-infill');
      if (infillSection) {
        addListener(infillSection, 'click', (/** @type {any} */ e) => {
          const btn = findInfillPresetButton(e?.target, infillSection);
          if (btn) handlePresetActivate(btn, e);
        });
      }

      const presetBtns = typeof document.querySelectorAll === 'function'
        ? Array.from(document.querySelectorAll('.btn-preset-infill[data-infill]'))
        : [];
      for (const btn of presetBtns) {
        const b = /** @type {any} */ (btn);
        if (!b._v4InfillBound) {
          b._v4InfillBound = true;
          addListener(b, 'click', (/** @type {any} */ e) => handlePresetActivate(b, e));
          panelCleanups.push(() => {
            b._v4InfillBound = false;
          });
        }
      }

      syncInfillDomControls();

      const customForm = document.getElementById('custom-mat-form');
      const customName = /** @type {HTMLInputElement | null} */ (document.getElementById('custom-mat-name'));
      const customDensity = /** @type {HTMLInputElement | null} */ (document.getElementById('custom-mat-density'));

      addListener(document.getElementById('btn-toggle-custom'), 'click', () => {
        if (!customForm) return;
        const isHidden = !customForm.style || customForm.style.display === 'none' || customForm.style.display === '';
        if (customForm.style) customForm.style.display = isHidden ? 'flex' : 'none';
      });

      addListener(document.getElementById('btn-cancel-custom'), 'click', () => {
        if (customForm && customForm.style) customForm.style.display = 'none';
      });

      const applyColorChk = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-apply-mat-color'));
      if (applyColorChk) {
        applyColorChk.checked = applyMaterialColorTo3D;
        addListener(applyColorChk, 'change', () => {
          setApplyMaterialColorTo3D(applyColorChk.checked);
        });
      }

      const resetColorBtn = document.getElementById('btn-reset-mat-color');
      addListener(resetColorBtn, 'click', () => resetToCadNativeColors());

      if (typeof document.querySelectorAll === 'function') {
        const catBtns = Array.from(document.querySelectorAll('.mat-cat-pill[data-cat]'));
        for (const cBtn of catBtns) {
          addListener(cBtn, 'click', () => {
            const cat = cBtn.getAttribute('data-cat') || 'All';
            activeCategory = cat;
            for (const other of catBtns) {
              other.classList?.toggle('active', other === cBtn);
            }
            renderMaterialsUI();
          });
        }
      }

      const saveCustomHandler = () => {
        const nameVal = customName && typeof customName.value === 'string' ? customName.value.trim() : '';
        const densVal = customDensity ? Number(customDensity.value) : NaN;
        if (!nameVal || !Number.isFinite(densVal) || densVal <= 0) {
          if (typeof panelOpts.showToast === 'function') {
            panelOpts.showToast('Enter a valid material name and positive density (g/cm3).', 'warning');
          }
          return;
        }
        const created = addCustomMaterial(nameVal, densVal);
        if (!created) {
          if (typeof panelOpts.showToast === 'function') {
            panelOpts.showToast(`Material "${nameVal}" already exists.`, 'warning');
          }
          return;
        }
        selectMaterial(created.id);
        if (customName) customName.value = '';
        if (customDensity) customDensity.value = '';
        if (customForm && customForm.style) customForm.style.display = 'none';
        updatePhysicalPropertiesCard();
        if (typeof panelOpts.onMaterialApplied === 'function') {
          panelOpts.onMaterialApplied(created);
        }
        if (typeof panelOpts.showToast === 'function') {
          panelOpts.showToast(`Saved custom material: ${created.name}`, 'success');
        }
      };

      addListener(document.getElementById('btn-save-custom'), 'click', saveCustomHandler);
      if (customForm) {
        addListener(customForm, 'keydown', (/** @type {any} */ e) => {
          if (!e) return;
          if (e.key === 'Enter') {
            e.preventDefault?.();
            saveCustomHandler();
          } else if (e.key === 'Escape') {
            e.preventDefault?.();
            e.stopPropagation?.();
            if (customForm.style) customForm.style.display = 'none';
          }
        });
      }

      const bodySelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('props-body-select'));
      addListener(bodySelect, 'change', () => {
        if (!bodySelect) return;
        const idx = Number(bodySelect.value);
        store.set('selectedBodyForProps', Number.isFinite(idx) ? idx : -1);
        updatePhysicalPropertiesCard();
      });
    }

    const onModelLoadedReset = () => {
      store.set('selectedBodyForProps', -1, { silent: true });
      matchedSwMaterial = null;
      const swMeta = store.get('swMetadata');
      const profile = store.get('formatProfile');
      if (swMeta && typeof swMeta.material === 'string' && swMeta.material.trim()) {
        const matched = matchMaterialFromMetadata(swMeta.material);
        if (matched) {
          matchedSwMaterial = matched;
          selectedMaterialId = matched.id;
          store.set('activeMaterialDensity', matched.density, { silent: true });
          store.set('activeMaterialName', matched.name, { silent: true });
          updatePhysicalPropertiesCard();
          return;
        }
      }
      if (profile && profile.family === 'mesh_print') {
        selectedMaterialId = 'pla';
        printProcessMode = 'fdm';
      } else {
        selectedMaterialId = 'al_6061';
      }
      const defMat = getSelectedMaterial();
      store.set('activeMaterialDensity', defMat.density, { silent: true });
      store.set('activeMaterialName', defMat.name, { silent: true });
      updatePhysicalPropertiesCard();
    };

    panelCleanups.push(store.on('unitChanged', () => updatePhysicalPropertiesCard()));
    panelCleanups.push(store.on('modelLoaded', onModelLoadedReset));
    panelCleanups.push(
      store.on('change', (/** @type {any} */ evt) => {
        if (evt && (evt.key === 'selectedBodyForProps' || evt.key === 'modelPhysicalProps' || evt.key === 'modelBodies')) {
          updatePhysicalPropertiesCard();
        }
      })
    );

    updatePhysicalPropertiesCard();

    return () => {
      while (panelCleanups.length > 0) {
        const fn = panelCleanups.pop();
        if (fn) fn();
      }
      isMassPanelInitialized = false;
    };
  }

  /**
   * Set 3D print filament price per kg (currency units/kg) and persist cleanly.
   * @param {number} price
   */
  function setFilamentPricePerKg(price) {
    const num = Number(price);
    if (!Number.isFinite(num) || num < 0) return filamentPricePerKg;
    filamentPricePerKg = num;
    savePersistedFilamentPrice(filamentPricePerKg);
    store.set('filamentPricePerKg', filamentPricePerKg, { silent: true });
    if (isMassPanelInitialized) {
      updatePhysicalPropertiesCard();
    }
    return filamentPricePerKg;
  }

  function getFilamentPricePerKg() {
    return filamentPricePerKg;
  }

  /**
   * Compute print/mass metrics using canonical g/cm^3 & mm^3, including estimated filament cost.
   * @param {number} [customVolMm3]
   * @param {number} [customDensity]
   * @param {number} [customInfill]
   * @param {string} [unit]
   * @param {number} [customPricePerKg]
   */
  function getPrintMetrics(customVolMm3, customDensity, customInfill, unit, customPricePerKg) {
    const props = store.get('modelPhysicalProps');
    const volMm3 = customVolMm3 !== undefined ? customVolMm3 : (props ? props.volumeMm3 || 0 : 0);
    const activeMat = getSelectedMaterial();
    const density = customDensity !== undefined ? customDensity : (activeMat ? activeMat.density : 1.24);
    const infill = customInfill !== undefined ? clampInfill(customInfill) : currentInfillPercent;
    const base = computePhysicalProperties({
      volumeMm3: volMm3,
      areaMm2: props ? props.areaMm2 || 0 : 0,
      bboxMm: props ? props.bbox : undefined,
      densityGPerCm3: density,
      infillPercent: infill,
      unit: unit || store.get('currentUnit')
    });
    const pricePerKg = customPricePerKg !== undefined && Number.isFinite(Number(customPricePerKg)) && Number(customPricePerKg) >= 0
      ? Number(customPricePerKg)
      : filamentPricePerKg;
    const estimatedCost = base.massKg * pricePerKg;
    return {
      ...base,
      pricePerKg,
      estimatedCost,
      formatted: {
        ...base.formatted,
        cost: `$${estimatedCost.toFixed(2)}`
      }
    };
  }

  /**
   * Compute sorted per-body assembly mass breakdown table (descending by massGrams).
   * Falls back to store.get('modelBodies') when omitted.
   * @param {any[] | { bodies?: any[], includeHidden?: boolean, visibleOnly?: boolean }} [bodiesOrOpts]
   * @returns {Array<{ bodyId: string | number, name: string, materialName: string, density: number, volumeMm3: number, massGrams: number, percentOfTotal: number, visible: boolean }>}
   */
  function getAssemblyMassBreakdown(bodiesOrOpts) {
    let rawBodies;
    let visibleOnly = false;
    if (Array.isArray(bodiesOrOpts)) {
      rawBodies = bodiesOrOpts;
    } else if (bodiesOrOpts && typeof bodiesOrOpts === 'object') {
      rawBodies = Array.isArray(bodiesOrOpts.bodies) ? bodiesOrOpts.bodies : (store.get('modelBodies') || []);
      visibleOnly = Boolean(bodiesOrOpts.visibleOnly || bodiesOrOpts.includeHidden === false);
    } else {
      rawBodies = store.get('modelBodies') || [];
    }
    return computeAssemblyMassSummary({ bodies: rawBodies, visibleOnly }).bodies;
  }

  return {
    STANDARD_MATERIALS,
    TRIPLANAR_SURFACE_TYPES,
    getAllMaterials,
    findMaterial,
    matchMaterialFromMetadata,
    getMatchedSwMaterial: () => matchedSwMaterial,
    getSelectedMaterial,
    getBodyDensity,
    selectMaterial,
    setApplyMaterialColorTo3D,
    getApplyMaterialColorTo3D,
    resetToCadNativeColors,
    applyMaterialVisualsToBody,
    addCustomMaterial,
    deleteCustomMaterial,
    setInfill,
    getInfill: () => currentInfillPercent,
    setPrintProcessMode: (/** @type {'fdm'|'sla'} */ mode) => { printProcessMode = mode === 'sla' ? 'sla' : 'fdm'; if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return printProcessMode; },
    getPrintProcessMode: () => printProcessMode,
    setFdmWallMm: (/** @type {number} */ v) => { const n = Number(v); if (Number.isFinite(n)) fdmWallMm = Math.max(0.4, Math.min(6.0, n)); if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return fdmWallMm; },
    setFilamentDiameterMm: (/** @type {number} */ d) => { filamentDiameterMm = Number(d) === 2.85 ? 2.85 : 1.75; if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return filamentDiameterMm; },
    setResinMode: (/** @type {'solid'|'hollowed'} */ m) => { resinMode = m === 'hollowed' ? 'hollowed' : 'solid'; if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return resinMode; },
    setResinWallMm: (/** @type {number} */ w) => { const n = Number(w); if (Number.isFinite(n)) resinWallMm = Math.max(0.8, Math.min(8.0, n)); if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return resinWallMm; },
    setResinPricePerLiter: (/** @type {number} */ p) => { const n = Number(p); if (Number.isFinite(n) && n >= 0) resinPricePerLiter = n; if (isMassPanelInitialized) updatePhysicalPropertiesCard(); return resinPricePerLiter; },
    setFilamentPricePerKg,
    getFilamentPricePerKg,
    getPrintMetrics,
    compute3DPrintEstimate,
    computeAssemblyMassSummary,
    getAssemblyMassBreakdown,
    updatePhysicalPropertiesCard,
    renderMaterialsUI,
    initMassPanel,
    computePhysicalProperties,
    computeTriplanarScale,
    getTriplanarMicroSurfaceMaps,
    attachTriplanarMicroSurface,
    updateTriplanarModelScale,
    disposeTriplanarMicroSurfaceCache,
    formatWeightValue,
    formatDensityValue,
    formatDim,
    formatAreaValue,
    formatVolumeValue,
    convertFromMm,
    convertToMm,
    getUnitMeta
  };
}
