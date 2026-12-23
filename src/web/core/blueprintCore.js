/**
 * Shared pure-JS HLR + SVG blueprint generator and Vector Drawing IR (ES module, v4.5).
 * ISO 128-30 First-Angle / ASME Y14.3 Third-Angle layout, multi-paper (A4/A3/A2),
 * up-axis/front-direction aware projections, circular hole centermarks & callouts,
 * Hybrid RealView isometric inset, ISO 7200 editable title block + QR/logo, and structured Vector IR.
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weldMeshVertices, buildEdgeTable } from './meshTopology.js';
import { escapeXml } from './sanitize.js';
import { APP_CURRENT_VERSION, formatMass } from './cadStore.js';
import { buildPartPassportPayload, getQrRectangles, renderQrToSvgGroup } from './qrEncoder.js';

export const A3_WIDTH_MM = 420.0;
export const A3_HEIGHT_MM = 297.0;
export const SVG_WIDTH = 1200;
export const SVG_HEIGHT = 848;
export const PX_PER_MM = SVG_WIDTH / A3_WIDTH_MM;
export const INV_SQRT2 = 1.0 / Math.SQRT2;
export const INV_SQRT6 = 1.0 / Math.sqrt(6.0);
/** Short version label for the title block, e.g. "v4.0". */
export const TITLE_BLOCK_VERSION = APP_CURRENT_VERSION.replace(/^(v?\d+\.\d+).*$/, '$1');
export const TITLE_BLOCK_HEIGHT = 154;

export const PAPER_SIZES = Object.freeze({
  A4: Object.freeze({
    id: 'A4',
    landscape: Object.freeze({ wMm: 297.0, hMm: 210.0, svgWidth: 1122, svgHeight: 794 }),
    portrait: Object.freeze({ wMm: 210.0, hMm: 297.0, svgWidth: 794, svgHeight: 1122 })
  }),
  A3: Object.freeze({
    id: 'A3',
    landscape: Object.freeze({ wMm: 420.0, hMm: 297.0, svgWidth: 1200, svgHeight: 848 }),
    portrait: Object.freeze({ wMm: 297.0, hMm: 420.0, svgWidth: 848, svgHeight: 1200 })
  }),
  A2: Object.freeze({
    id: 'A2',
    landscape: Object.freeze({ wMm: 594.0, hMm: 420.0, svgWidth: 1414, svgHeight: 1000 }),
    portrait: Object.freeze({ wMm: 420.0, hMm: 594.0, svgWidth: 1000, svgHeight: 1414 })
  })
});

export const SHEET_THEMES = Object.freeze({
  paper: Object.freeze({
    id: 'paper',
    bg: '#ffffff',
    tbBg: '#f8fafc',
    fg: '#0f172a',
    muted: '#64748b',
    hidden: '#94a3b8',
    centerline: '#94a3b8',
    border: '#0f172a',
    borderInner: '#475569',
    accent: '#0284c7',
    statusOk: '#15803d',
    dimBoxBg: '#ffffff',
    dimBoxStroke: '#cbd5e1'
  }),
  blueprint: Object.freeze({
    id: 'blueprint',
    bg: '#0D1B2A',
    tbBg: '#13263B',
    fg: '#F8FAFC',
    muted: '#93C5FD',
    hidden: '#60A5FA',
    centerline: '#38BDF8',
    border: '#E2E8F0',
    borderInner: '#60A5FA',
    accent: '#F97316',
    statusOk: '#4ADE80',
    dimBoxBg: '#0D1B2A',
    dimBoxStroke: '#38BDF8'
  }),
  dark: Object.freeze({
    id: 'dark',
    bg: '#111317',
    tbBg: '#15181E',
    fg: '#F8FAFC',
    muted: '#94A3B8',
    hidden: '#64748B',
    centerline: '#F97316',
    border: '#CBD5E1',
    borderInner: '#475569',
    accent: '#EA580C',
    statusOk: '#34D399',
    dimBoxBg: '#15181E',
    dimBoxStroke: '#334155'
  })
});

export const LINE_WEIGHT_PRESETS = Object.freeze({
  iso: Object.freeze({ id: 'iso', visible: 1.3, hidden: 0.65, centerline: 0.75, dimension: 0.9, border: 2.4, borderInner: 0.8 }),
  bold: Object.freeze({ id: 'bold', visible: 1.8, hidden: 0.8, centerline: 0.9, dimension: 1.05, border: 2.8, borderInner: 1.0 }),
  hairline: Object.freeze({ id: 'hairline', visible: 0.85, hidden: 0.45, centerline: 0.55, dimension: 0.7, border: 1.8, borderInner: 0.6 })
});

export const STANDARD_SCALES = [
  { val: 10.0, str: '10:1' }, { val: 5.0, str: '5:1' }, { val: 2.0, str: '2:1' }, { val: 1.0, str: '1:1' },
  { val: 0.5, str: '1:2' }, { val: 0.2, str: '1:5' }, { val: 0.1, str: '1:10' }, { val: 0.05, str: '1:20' },
  { val: 0.02, str: '1:50' }, { val: 0.01, str: '1:100' }, { val: 0.005, str: '1:200' },
  { val: 0.002, str: '1:500' }, { val: 0.001, str: '1:1000' }
];

const BASIS_PRESETS = Object.freeze({
  Y: { up: [0, 1, 0], front: [0, 0, 1], right: [1, 0, 0] },
  Z: { up: [0, 0, 1], front: [0, -1, 0], right: [1, 0, 0] },
  X: { up: [1, 0, 0], front: [0, 1, 0], right: [0, 0, 1] },
  '-Y': { up: [0, -1, 0], front: [0, 0, 1], right: [-1, 0, 0] },
  '-Z': { up: [0, 0, -1], front: [0, -1, 0], right: [-1, 0, 0] },
  '-X': { up: [-1, 0, 0], front: [0, 1, 0], right: [0, 0, -1] }
});

const DIR_VECTORS = Object.freeze({
  '+X': [1, 0, 0], '-X': [-1, 0, 0],
  '+Y': [0, 1, 0], '-Y': [0, -1, 0],
  '+Z': [0, 0, 1], '-Z': [0, 0, -1]
});

/**
 * Resolve paper dimensions and pixel-to-millimetre ratio.
 * @param {string} [paperSize]
 * @param {string} [orientation]
 */
export function resolvePaperSpec(paperSize, orientation) {
  const key = typeof paperSize === 'string' ? paperSize.trim().toUpperCase() : 'A3';
  const entry = PAPER_SIZES[/** @type {'A4'|'A3'|'A2'} */ (key)] || PAPER_SIZES.A3;
  const orient = typeof orientation === 'string' && orientation.trim().toLowerCase() === 'portrait'
    ? 'portrait'
    : 'landscape';
  const dim = entry[orient];
  return {
    id: /** @type {'A4'|'A3'|'A2'} */ (entry.id),
    orientation: /** @type {'landscape'|'portrait'} */ (orient),
    wMm: dim.wMm,
    hMm: dim.hMm,
    widthMm: dim.wMm,
    heightMm: dim.hMm,
    svgWidth: dim.svgWidth,
    svgHeight: dim.svgHeight,
    pxPerMm: dim.svgWidth / dim.wMm
  };
}

/** @param {string} [themeId] */
export function resolveSheetTheme(themeId) {
  const key = typeof themeId === 'string' ? themeId.trim().toLowerCase() : 'paper';
  return SHEET_THEMES[/** @type {'paper'|'blueprint'|'dark'} */ (key)] || SHEET_THEMES.paper;
}

/** @param {string} [presetId] */
export function resolveLineWeightPreset(presetId) {
  const key = typeof presetId === 'string' ? presetId.trim().toLowerCase() : 'iso';
  return LINE_WEIGHT_PRESETS[/** @type {'iso'|'bold'|'hairline'} */ (key)] || LINE_WEIGHT_PRESETS.iso;
}

/**
 * Build an orthonormal right-handed drafting basis `(rightVec, upVec, frontVec)`
 * satisfying `right = up x front` from `upAxis` and optional `frontDir`.
 * @param {string} [upAxis]
 * @param {string} [frontDir]
 */
export function resolveDraftingBasis(upAxis, frontDir) {
  const upKey = typeof upAxis === 'string' ? upAxis.trim().toUpperCase() : 'Y';
  const preset = BASIS_PRESETS[/** @type {keyof typeof BASIS_PRESETS} */ (upKey)] || BASIS_PRESETS.Y;
  const upVec = new THREE.Vector3(preset.up[0], preset.up[1], preset.up[2]).normalize();
  let frontVec = new THREE.Vector3(preset.front[0], preset.front[1], preset.front[2]).normalize();

  if (typeof frontDir === 'string') {
    const fKey = frontDir.trim().toUpperCase();
    const rawF = DIR_VECTORS[/** @type {keyof typeof DIR_VECTORS} */ (fKey)];
    if (rawF) {
      const candidate = new THREE.Vector3(rawF[0], rawF[1], rawF[2]).normalize();
      // Reject front directions parallel to upAxis so view projection remains non-degenerate.
      if (Math.abs(candidate.dot(upVec)) < 0.99) {
        frontVec = candidate;
      }
    }
  }

  const rightVec = new THREE.Vector3().crossVectors(upVec, frontVec).normalize();
  return { upVec, frontVec, rightVec };
}

/** @param {string|null|undefined} scaleOverride */
function parseScaleOverride(scaleOverride) {
  if (!scaleOverride || typeof scaleOverride !== 'string') return null;
  const s = scaleOverride.trim();
  if (!s || s.toLowerCase() === 'auto') return null;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const num = parseFloat(m[1]);
  const den = parseFloat(m[2]);
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return null;
  return { val: num / den, str: `${m[1]}:${m[2]}` };
}

/** @param {number} maxPhysicalRatio */
export function determineStandardScale(maxPhysicalRatio) {
  for (const s of STANDARD_SCALES) if (s.val <= maxPhysicalRatio) return s;
  return STANDARD_SCALES[STANDARD_SCALES.length - 1];
}

/**
 * @typedef {Object} SectionPlaneSpec
 * @property {{x:number,y:number,z:number}|number[]} normal
 * @property {number} constant  points with n·p + constant >= 0 are KEPT (three.js Plane convention)
 */

/**
 * @typedef {Object} BodyContext
 * @property {THREE.Mesh} mesh
 * @property {MeshBVH|null} bvh
 * @property {THREE.Matrix4} invMatrixWorld
 */

/** @param {SectionPlaneSpec|null|undefined} spec @returns {THREE.Plane|null} */
export function normalizeSectionPlane(spec) {
  if (!spec || spec.normal === undefined || spec.normal === null) return null;
  const n = Array.isArray(spec.normal)
    ? new THREE.Vector3(spec.normal[0], spec.normal[1], spec.normal[2])
    : new THREE.Vector3(spec.normal.x, spec.normal.y, spec.normal.z);
  const len = n.length();
  if (!isFinite(len) || len < 1e-12) return null;
  const c = Number(spec.constant) || 0;
  return new THREE.Plane(n.divideScalar(len), c / len);
}

/**
 * Clip segment to the kept half-spaces of one or more planes. Returns null if fully removed.
 * @param {THREE.Vector3} a
 * @param {THREE.Vector3} b
 * @param {THREE.Plane | THREE.Plane[] | null | undefined} clip
 * @returns {THREE.Vector3[]|null}
 */
export function clipSegmentToPlane(a, b, clip) {
  if (!clip) return [a, b];
  if (Array.isArray(clip)) {
    let curA = a;
    let curB = b;
    for (let i = 0; i < clip.length; i++) {
      const p = clip[i];
      if (!p) continue;
      const next = clipSegmentToPlane(curA, curB, p);
      if (!next) return null;
      curA = next[0];
      curB = next[1];
    }
    return [curA, curB];
  }
  const da = clip.distanceToPoint(a);
  const db = clip.distanceToPoint(b);
  if (da >= 0 && db >= 0) return [a, b];
  if (da < 0 && db < 0) return null;
  const t = da / (da - db);
  const p = a.clone().lerp(b, t);
  return da >= 0 ? [a, p] : [p, b];
}

/**
 * Normalize an optional list of section plane specs (primary + secondary dual plane).
 * @param {Record<string, any>} meta
 * @returns {THREE.Plane[]}
 */
function normalizeSectionPlanesFromMeta(meta) {
  /** @type {THREE.Plane[]} */
  const out = [];
  if (Array.isArray(meta?.sectionPlanes)) {
    for (let i = 0; i < meta.sectionPlanes.length; i++) {
      const pl = normalizeSectionPlane(meta.sectionPlanes[i]);
      if (pl) out.push(pl);
    }
  }
  if (out.length === 0 && meta?.sectionPlane) {
    const single = normalizeSectionPlane(meta.sectionPlane);
    if (single) out.push(single);
  }
  return out;
}

/**
 * @param {THREE.Vector3} pt
 * @param {THREE.Plane | THREE.Plane[] | null | undefined} clip
 * @param {number} [tol]
 */
function isPointClippedOut(pt, clip, tol = -1e-6) {
  if (!clip) return false;
  if (Array.isArray(clip)) {
    for (let i = 0; i < clip.length; i++) {
      const p = clip[i];
      if (p && p.distanceToPoint(pt) < tol) return true;
    }
    return false;
  }
  return clip.distanceToPoint(pt) < tol;
}

/**
 * View-dependent silhouette + dihedral crease + boundary edge extractor (world space).
 * @param {THREE.Mesh} mesh @param {THREE.Vector3} viewDir
 * @returns {THREE.Vector3[][]}
 */
export function extractViewSilhouetteAndCreaseEdges(mesh, viewDir) {
  const geom = mesh.geometry;
  if (!geom || !geom.attributes || !geom.attributes.position) return [];
  const posAttr = geom.attributes.position;
  const index = geom.index;
  const idxCount = index ? index.count : posAttr.count;
  const triCount = Math.floor(idxCount / 3);
  if (triCount <= 0) return [];

  const world = new Float64Array(posAttr.count * 3);
  const p = new THREE.Vector3();
  mesh.updateWorldMatrix?.(true, false);
  for (let i = 0; i < posAttr.count; i++) {
    p.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i)).applyMatrix4(mesh.matrixWorld);
    world[i * 3] = p.x; world[i * 3 + 1] = p.y; world[i * 3 + 2] = p.z;
  }
  const idxArr = index ? index.array : null;
  const weld = weldMeshVertices(world, idxArr, 1000);
  const triV = weld.triVertexIds;
  const wc = weld.weldedPositions;

  const faceNormals = new Float32Array(triCount * 3);
  const faceFront = new Uint8Array(triCount);
  const faceValid = new Uint8Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = triV[t * 3], b = triV[t * 3 + 1], c = triV[t * 3 + 2];
    if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) continue;
    const e1x = wc[b * 3] - wc[a * 3], e1y = wc[b * 3 + 1] - wc[a * 3 + 1], e1z = wc[b * 3 + 2] - wc[a * 3 + 2];
    const e2x = wc[c * 3] - wc[a * 3], e2y = wc[c * 3 + 1] - wc[a * 3 + 1], e2z = wc[c * 3 + 2] - wc[a * 3 + 2];
    const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len < 1e-10) continue;
    faceNormals[t * 3] = nx / len; faceNormals[t * 3 + 1] = ny / len; faceNormals[t * 3 + 2] = nz / len;
    faceFront[t] = (nx * viewDir.x + ny * viewDir.y + nz * viewDir.z) / len > 0.0001 ? 1 : 0;
    faceValid[t] = 1;
  }

  const et = buildEdgeTable(triV, triCount, faceValid);
  const CREASE = Math.cos(25 * (Math.PI / 180));
  /** @type {THREE.Vector3[][]} */
  const out = [];
  for (let e = 0; e < et.edgeCount; e++) {
    const cnt = et.eCount[e];
    let keep = false;
    if (cnt === 1 || cnt > 2) keep = true;
    else if (cnt === 2) {
      const t1 = et.eT1[e], t2 = et.eT2[e];
      const dot = faceNormals[t1 * 3] * faceNormals[t2 * 3] + faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] + faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2];
      keep = dot < CREASE || faceFront[t1] !== faceFront[t2];
    }
    if (keep) {
      const u3 = et.eU[e] * 3, v3 = et.eV[e] * 3;
      out.push([new THREE.Vector3(wc[u3], wc[u3 + 1], wc[u3 + 2]), new THREE.Vector3(wc[v3], wc[v3 + 1], wc[v3 + 2])]);
    }
  }
  return out;
}

/** @param {THREE.BufferGeometry} geometry */
export function getOrBuildMeshBVH(geometry) {
  if (!geometry) return null;
  if (/** @type {any} */ (geometry).boundsTree) return /** @type {any} */ (geometry).boundsTree;
  try {
    const bvh = new MeshBVH(geometry);
    /** @type {any} */ (geometry).boundsTree = bvh;
    return bvh;
  } catch (_) {
    return null;
  }
}

const MAX_RAY_CONTINUATIONS = 16;

/**
 * Does `ctx` occlude the world-space ray (origin + t*viewDir)? All distances are WORLD-space.
 * Grazing / self / clipped-away hits advance the ray and keep searching the same body.
 * @param {BodyContext} ctx @param {THREE.Vector3} worldOrigin @param {THREE.Vector3} viewDir
 * @param {number} eps @param {number} maxDist @param {any} scratch @param {THREE.Plane|null} clip
 */
function bodyOccludes(ctx, worldOrigin, viewDir, eps, maxDist, scratch, clip) {
  if (!ctx.bvh) return false;
  const o = scratch.curOrigin.copy(worldOrigin);
  let travelled = 0;
  scratch.localDir.copy(viewDir).transformDirection(ctx.invMatrixWorld).normalize();
  for (let iter = 0; iter < MAX_RAY_CONTINUATIONS; iter++) {
    scratch.localRay.origin.copy(o).applyMatrix4(ctx.invMatrixWorld);
    scratch.localRay.direction.copy(scratch.localDir);
    const hit = ctx.bvh.raycastFirst(scratch.localRay, THREE.DoubleSide);
    if (!hit) return false;
    scratch.hitWorld.copy(hit.point).applyMatrix4(ctx.mesh.matrixWorld);
    const dist = scratch.tmp.copy(scratch.hitWorld).sub(o).dot(viewDir);
    if (travelled + dist >= maxDist) return false;
    let skip = dist <= eps * 0.25;
    if (!skip && hit.face && hit.face.normal) {
      scratch.worldNormal.copy(hit.face.normal).transformDirection(ctx.mesh.matrixWorld);
      if (Math.abs(scratch.worldNormal.dot(viewDir)) < 0.02) skip = true;
    }
    if (!skip && isPointClippedOut(scratch.hitWorld, clip, -1e-6)) skip = true;
    if (!skip) return true;
    const adv = Math.max(dist, 0) + eps;
    o.addScaledVector(viewDir, adv);
    travelled += adv;
  }
  return false;
}

/** @param {THREE.Vector3} pt */
function isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, scratch, clip) {
  scratch.worldOrigin.set(pt.x + viewDir.x * eps, pt.y + viewDir.y * eps, pt.z + viewDir.z * eps);
  for (let i = 0; i < bodyContexts.length; i++) {
    if (bodyOccludes(bodyContexts[i], scratch.worldOrigin, viewDir, eps, maxDist, scratch, clip)) return true;
  }
  return false;
}

/**
 * Segment-splitting HLR: returns visible/hidden [tA,tB] spans in edge parameter space.
 * @returns {{visible:number[][], hidden:number[][]}}
 */
export function splitEdgeByVisibility(v0, v1, len2D, viewDir, bodyContexts, eps, maxDist, scratch, clip = null) {
  if (!bodyContexts || bodyContexts.length === 0) return { visible: [[0, 1]], hidden: [] };
  const samples = Math.max(2, Math.min(24, Math.ceil(len2D / 8)));
  const pt = scratch.samplePt;
  const testAt = (/** @type {number} */ t) => {
    pt.set(v0.x + (v1.x - v0.x) * t, v0.y + (v1.y - v0.y) * t, v0.z + (v1.z - v0.z) * t);
    return isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, scratch, clip);
  };
  const states = new Uint8Array(samples);
  let anyHidden = false, anyVisible = false;
  for (let k = 0; k < samples; k++) {
    const hid = testAt((k + 0.5) / samples);
    states[k] = hid ? 1 : 0;
    if (hid) anyHidden = true; else anyVisible = true;
  }
  if (!anyHidden) return { visible: [[0, 1]], hidden: [] };
  if (!anyVisible) return { visible: [], hidden: [[0, 1]] };
  const visible = [], hidden = [];
  let segStart = 0.0, curState = states[0];
  for (let k = 1; k < samples; k++) {
    if (states[k] !== curState) {
      let lo = (k - 0.5) / samples, hi = (k + 0.5) / samples;
      for (let iter = 0; iter < 5; iter++) {
        const mid = 0.5 * (lo + hi);
        if ((testAt(mid) ? 1 : 0) === curState) lo = mid; else hi = mid;
      }
      const split = 0.5 * (lo + hi);
      (curState === 1 ? hidden : visible).push([segStart, split]);
      segStart = split;
      curState = states[k];
    }
  }
  (curState === 1 ? hidden : visible).push([segStart, 1.0]);
  return { visible, hidden };
}

/** @param {THREE.Vector3} vec */
function dominantAxisLabel(vec) {
  const ax = Math.abs(vec.x), ay = Math.abs(vec.y), az = Math.abs(vec.z);
  if (ax >= ay && ax >= az) return 'X';
  if (ay >= ax && ay >= az) return 'Y';
  return 'Z';
}

/** @param {THREE.Vector3} dir @param {THREE.Vector3} size */
function projectedSpanMm(dir, size) {
  return Math.abs(dir.x) * size.x + Math.abs(dir.y) * size.y + Math.abs(dir.z) * size.z;
}

/**
 * Compute cell centers & sizes for A4/A3/A2 (landscape & portrait) and 4-view/5-view layouts.
 * @param {'first'|'third'} projection
 * @param {{ id: string, orientation: string, svgWidth: number, svgHeight: number }} paperSpec
 * @param {boolean} showLeft
 * @param {number} tbY
 */
function computeViewPositions(projection, paperSpec, showLeft, tbY) {
  const third = projection === 'third';
  const W = paperSpec.svgWidth;
  const H = paperSpec.svgHeight;

  if (!showLeft && paperSpec.id === 'A3' && paperSpec.orientation === 'landscape') {
    return {
      front: third ? { cx: 260, cy: 575, w: 330, h: 280 } : { cx: 590, cy: 225, w: 330, h: 280 },
      top: third ? { cx: 260, cy: 220, w: 330, h: 280 } : { cx: 590, cy: 575, w: 330, h: 280 },
      right: third ? { cx: 615, cy: 575, w: 330, h: 280 } : { cx: 230, cy: 225, w: 330, h: 280 },
      left: { cx: 230, cy: 225, w: 330, h: 280 },
      iso: third ? { cx: 615, cy: 220, w: 340, h: 280 } : { cx: 230, cy: 575, w: 340, h: 280 }
    };
  }

  const marginX = 46;
  const marginTop = 48;
  const draftBottom = tbY - 16;
  const availW = Math.max(300, W - marginX * 2);
  const availH = Math.max(300, draftBottom - marginTop);

  if (showLeft) {
    const colW = Math.floor(availW / 3);
    const rowH = Math.floor(availH / 2);
    const col0 = Math.round(marginX + colW * 0.5);
    const col1 = Math.round(marginX + colW * 1.5);
    const col2 = Math.round(marginX + colW * 2.5);
    const row0 = Math.round(marginTop + rowH * 0.5);
    const row1 = Math.round(marginTop + rowH * 1.5);
    const cellW = Math.max(180, colW - 22);
    const cellH = Math.max(180, rowH - 22);

    return third
      ? {
          top: { cx: col1, cy: row0, w: cellW, h: cellH },
          iso: { cx: col2, cy: row0, w: cellW, h: cellH },
          left: { cx: col0, cy: row1, w: cellW, h: cellH },
          front: { cx: col1, cy: row1, w: cellW, h: cellH },
          right: { cx: col2, cy: row1, w: cellW, h: cellH }
        }
      : {
          right: { cx: col0, cy: row0, w: cellW, h: cellH },
          front: { cx: col1, cy: row0, w: cellW, h: cellH },
          left: { cx: col2, cy: row0, w: cellW, h: cellH },
          iso: { cx: col0, cy: row1, w: cellW, h: cellH },
          top: { cx: col1, cy: row1, w: cellW, h: cellH }
        };
  }

  // Portrait or non-A3 landscape 2x2 grid
  const effW = paperSpec.orientation === 'landscape' ? Math.max(480, W - 46 - 440) : availW;
  const effH = paperSpec.orientation === 'landscape' ? Math.max(360, H - 92) : availH;
  const colW = Math.floor(effW / 2);
  const rowH = Math.floor(effH / 2);
  const col0 = Math.round(marginX + colW * 0.5);
  const col1 = Math.round(marginX + colW * 1.5);
  const row0 = Math.round(marginTop + rowH * 0.5);
  const row1 = Math.round(marginTop + rowH * 1.5);
  const cellW = Math.max(200, colW - 24);
  const cellH = Math.max(200, rowH - 24);

  return third
    ? {
        top: { cx: col0, cy: row0, w: cellW, h: cellH },
        iso: { cx: col1, cy: row0, w: cellW, h: cellH },
        front: { cx: col0, cy: row1, w: cellW, h: cellH },
        right: { cx: col1, cy: row1, w: cellW, h: cellH },
        left: { cx: col0, cy: row1, w: cellW, h: cellH }
      }
    : {
        right: { cx: col0, cy: row0, w: cellW, h: cellH },
        front: { cx: col1, cy: row0, w: cellW, h: cellH },
        iso: { cx: col0, cy: row1, w: cellW, h: cellH },
        top: { cx: col1, cy: row1, w: cellW, h: cellH },
        left: { cx: col1, cy: row0, w: cellW, h: cellH }
      };
}

/**
 * Multi-view orthographic + isometric layout spec.
 * Backwards-compatible with 4-argument calls `(projection, center, size, unitMeta)`.
 * @param {'first'|'third'} projection
 * @param {THREE.Vector3} center
 * @param {THREE.Vector3} size
 * @param {Record<string, any>} unitMeta
 * @param {Record<string, any>} [layoutOpts]
 */
export function buildViewsSpec(projection, center, size, unitMeta, layoutOpts = {}) {
  const third = projection === 'third';
  const paperSpec = layoutOpts.paperSpec || resolvePaperSpec('A3', 'landscape');
  const enabledViews = {
    front: true,
    top: true,
    right: true,
    left: false,
    iso: true,
    ...(layoutOpts.enabledViews || {})
  };
  const showLeft = enabledViews.left === true;
  const tbH = TITLE_BLOCK_HEIGHT;
  const tbY = paperSpec.svgHeight - 25 - tbH;
  const pos = computeViewPositions(projection, paperSpec, showLeft, tbY);
  const basis = resolveDraftingBasis(layoutOpts.upAxis, layoutOpts.frontDir);
  const fmt = (/** @type {number} */ mm) => `${(mm * unitMeta.factor).toFixed(unitMeta.decimals)} ${unitMeta.label}`;

  const { upVec, frontVec, rightVec } = basis;
  const makeProj = (/** @type {THREE.Vector3} */ rAxis, /** @type {THREE.Vector3} */ dAxis) =>
    (/** @type {THREE.Vector3} */ p) => {
      const dx = p.x - center.x, dy = p.y - center.y, dz = p.z - center.z;
      return {
        x: dx * rAxis.x + dy * rAxis.y + dz * rAxis.z,
        y: dx * dAxis.x + dy * dAxis.y + dz * dAxis.z
      };
    };

  const topR = rightVec.clone();
  const topD = frontVec.clone();
  const frontR = rightVec.clone();
  const frontD = upVec.clone().negate();
  const rightR = frontVec.clone().negate();
  const rightD = upVec.clone().negate();
  const leftR = frontVec.clone();
  const leftD = upVec.clone().negate();
  const isoDir = rightVec.clone().add(upVec).add(frontVec).normalize();
  const isoR = rightVec.clone().sub(frontVec).multiplyScalar(INV_SQRT2);
  const isoD = rightVec.clone().add(frontVec).addScaledVector(upVec, -2.0).multiplyScalar(INV_SQRT6);

  const planeTag = (/** @type {THREE.Vector3} */ rAxis, /** @type {THREE.Vector3} */ dAxis) =>
    `${dominantAxisLabel(rAxis)}-${dominantAxisLabel(dAxis)}`;

  const allViews = [
    {
      id: 'top',
      title: `TOP VIEW (${planeTag(topR, topD)})`,
      ...pos.top,
      dimXLabel: fmt(projectedSpanMm(topR, size)),
      dimYLabel: fmt(projectedSpanMm(topD, size)),
      spanXMm: projectedSpanMm(topR, size),
      spanYMm: projectedSpanMm(topD, size),
      hasDimensions: true,
      isOrtho: true,
      viewDir: upVec.clone(),
      proj: makeProj(topR, topD)
    },
    {
      id: 'front',
      title: `FRONT VIEW (${planeTag(frontR, frontD)})`,
      ...pos.front,
      dimXLabel: fmt(projectedSpanMm(frontR, size)),
      dimYLabel: fmt(projectedSpanMm(frontD, size)),
      spanXMm: projectedSpanMm(frontR, size),
      spanYMm: projectedSpanMm(frontD, size),
      hasDimensions: true,
      isOrtho: true,
      viewDir: frontVec.clone(),
      proj: makeProj(frontR, frontD)
    },
    {
      id: 'right',
      title: `${third ? 'RIGHT SIDE VIEW' : 'RIGHT VIEW'} (${planeTag(rightR, rightD)})`,
      ...pos.right,
      dimXLabel: fmt(projectedSpanMm(rightR, size)),
      dimYLabel: fmt(projectedSpanMm(rightD, size)),
      spanXMm: projectedSpanMm(rightR, size),
      spanYMm: projectedSpanMm(rightD, size),
      hasDimensions: true,
      isOrtho: true,
      viewDir: rightVec.clone(),
      proj: makeProj(rightR, rightD)
    },
    {
      id: 'left',
      title: `LEFT VIEW (${planeTag(leftR, leftD)})`,
      ...pos.left,
      dimXLabel: fmt(projectedSpanMm(leftR, size)),
      dimYLabel: fmt(projectedSpanMm(leftD, size)),
      spanXMm: projectedSpanMm(leftR, size),
      spanYMm: projectedSpanMm(leftD, size),
      hasDimensions: true,
      isOrtho: true,
      viewDir: rightVec.clone().negate(),
      proj: makeProj(leftR, leftD)
    },
    {
      id: 'iso',
      title: layoutOpts.isoRealView ? 'ISOMETRIC (3D REALVIEW)' : 'ISOMETRIC (3D)',
      ...pos.iso,
      dimXLabel: '',
      dimYLabel: '',
      spanXMm: Math.max((projectedSpanMm(rightR, size) + projectedSpanMm(rightD, size)) * INV_SQRT2, 1),
      spanYMm: Math.max(size.x, size.y, size.z, 1),
      hasDimensions: false,
      isOrtho: false,
      viewDir: isoDir,
      proj: makeProj(isoR, isoD)
    }
  ];

  return allViews.filter((v) => enabledViews[/** @type {keyof typeof enabledViews} */ (v.id)] !== false);
}

/**
 * ISO 128-30 projection symbols (drawn in a 40x28 box).
 * @param {boolean} third
 * @param {number} [tx]
 * @param {number} [ty]
 * @param {Record<string, any>} [theme]
 */
export function buildProjectionSymbolSvg(third, tx = 330, ty = 8, theme = SHEET_THEMES.paper) {
  const fg = escapeXml(theme.fg || '#0f172a');
  const cl = escapeXml(theme.centerline || '#94a3b8');
  if (third) {
    return `<g id="projection-symbol-third" transform="translate(${tx}, ${ty})" stroke="${fg}" stroke-width="1" fill="none">
      <circle cx="10" cy="14" r="3.5"/>
      <circle cx="10" cy="14" r="6.5"/>
      <line x1="0" y1="14" x2="20" y2="14" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="10" y1="4" x2="10" y2="24" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <polygon points="22,10.5 34,7.5 34,20.5 22,17.5"/>
      <line x1="20" y1="14" x2="38" y2="14" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`;
  }
  return `<g id="projection-symbol-first" transform="translate(${tx}, ${ty})" stroke="${fg}" stroke-width="1" fill="none">
      <polygon points="2,7.5 14,10.5 14,17.5 2,20.5"/>
      <line x1="0" y1="14" x2="18" y2="14" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <circle cx="28" cy="14" r="3.5"/>
      <circle cx="28" cy="14" r="6.5"/>
      <line x1="18" y1="14" x2="38" y2="14" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="28" y1="4" x2="28" y2="24" stroke="${cl}" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`;
}

/**
 * Extract deduplicated face-on circular holes for an orthographic view.
 * Strictly requires `f.isHole === true` and rejects partial arcs (`isFullCircle === false` or `isClosed === false`).
 * When `bodyContexts` are supplied and `excludeOccluded` is true, back-face blind holes occluded by solid
 * geometry are omitted so Clean HLR views do not emit phantom hole callouts.
 * @param {any[]} edgeFeatures
 * @param {any} view
 * @param {number} viewScale
 * @param {THREE.Plane | THREE.Plane[] | null} clip
 * @param {{ bodyContexts?: BodyContext[], eps?: number, maxDist?: number, scratch?: any, excludeOccluded?: boolean }} [hlrOpts]
 */
export function extractViewHoles(edgeFeatures, view, viewScale, clip, hlrOpts = undefined) {
  if (!Array.isArray(edgeFeatures) || edgeFeatures.length === 0 || !view.isOrtho) return [];
  /** @type {Array<{ cx: number, cy: number, rPx: number, diameter: number }>} */
  const raw = [];
  const tmpPt = new THREE.Vector3();
  const tmpN = new THREE.Vector3();
  const bodyContexts = hlrOpts?.bodyContexts;
  const excludeOccluded = Boolean(hlrOpts?.excludeOccluded && Array.isArray(bodyContexts) && bodyContexts.length > 0);
  const eps = hlrOpts?.eps ?? 1e-2;
  const maxDist = hlrOpts?.maxDist ?? 1e4;
  const scratch = hlrOpts?.scratch || {
    worldOrigin: new THREE.Vector3(), curOrigin: new THREE.Vector3(), hitWorld: new THREE.Vector3(), tmp: new THREE.Vector3(),
    localRay: new THREE.Ray(), localDir: new THREE.Vector3(), worldNormal: new THREE.Vector3(), samplePt: new THREE.Vector3()
  };

  for (let i = 0; i < edgeFeatures.length; i++) {
    const f = edgeFeatures[i];
    if (!f || f.type !== 'circle') continue;
    if (f.isHole !== true || f.isClosed === false || f.isFullCircle === false) continue;
    const diameter = Number(f.diameter) > 0 ? Number(f.diameter) : (Number(f.radius) > 0 ? Number(f.radius) * 2 : 0);
    if (!(diameter > 0.05) || !Array.isArray(f.center) || f.center.length < 3 || !Array.isArray(f.normal) || f.normal.length < 3) {
      continue;
    }
    tmpN.set(Number(f.normal[0]) || 0, Number(f.normal[1]) || 0, Number(f.normal[2]) || 0);
    const nLen = tmpN.length();
    if (nLen < 1e-6) continue;
    tmpN.divideScalar(nLen);
    if (Math.abs(tmpN.dot(view.viewDir)) <= 0.96) continue;

    tmpPt.set(Number(f.center[0]) || 0, Number(f.center[1]) || 0, Number(f.center[2]) || 0);
    if (!Number.isFinite(tmpPt.x) || !Number.isFinite(tmpPt.y) || !Number.isFinite(tmpPt.z)) continue;
    if (isPointClippedOut(tmpPt, clip, -1e-3)) continue;

    // In Clean HLR mode (no hidden lines), drop blind holes whose center is occluded by solid geometry.
    if (excludeOccluded && isPointHidden(tmpPt, view.viewDir, bodyContexts, eps, maxDist, scratch, clip)) {
      continue;
    }

    const p2 = view.proj(tmpPt);
    const cx = view.cx + p2.x * viewScale;
    const cy = view.cy + p2.y * viewScale;
    const rPx = (diameter * 0.5) * viewScale;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rPx) || rPx < 0.2) continue;

    // Deduplicate coaxial rings (e.g. top and bottom rims of a single through-hole).
    let duplicate = false;
    for (let j = 0; j < raw.length; j++) {
      if (Math.hypot(raw[j].cx - cx, raw[j].cy - cy) <= 1.2 && Math.abs(raw[j].diameter - diameter) <= 0.05) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      raw.push({ cx, cy, rPx, diameter });
    }
  }
  return raw;
}

/**
 * Returns true if a projected 2D edge segment is a chord belonging to an emitted hole circle rim.
 * Used to avoid emitting duplicate polygonal LINE edges alongside a clean CIRCLE entity.
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {Array<{ cx: number, cy: number, rPx: number }>} holes
 */
function isEdgeOnHoleCircle(x1, y1, x2, y2, holes) {
  if (!holes || holes.length === 0) return false;
  const segLen = Math.hypot(x2 - x1, y2 - y1);
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i];
    if (segLen > h.rPx * 1.15) continue;
    const tol = Math.max(1.2, h.rPx * 0.08);
    const d1 = Math.abs(Math.hypot(x1 - h.cx, y1 - h.cy) - h.rPx);
    const d2 = Math.abs(Math.hypot(x2 - h.cx, y2 - h.cy) - h.rPx);
    if (d1 <= tol && d2 <= tol) return true;
  }
  return false;
}

const HOLE_CALLOUT_SECTOR_ANGLES_DEG = [-135, -45, 135, 45, -155, -25];

/**
 * Group identical-diameter holes (within 0.05 mm) and place non-overlapping leader callouts.
 * Concentric or nearby hole groups fan out across distinct angular sectors, and labels on
 * the same horizontal side are separated vertically by at least 16px inside the view box.
 * @param {Array<{ cx: number, cy: number, rPx: number, diameter: number }>} holes
 * @param {{ minPx: number, maxPx: number, minPy: number, maxPy: number, midX: number, midY: number }} bounds
 * @param {any} view
 * @param {Record<string, any>} unitMeta
 */
export function buildHoleCalloutGroups(holes, bounds, view, unitMeta) {
  /** @type {Array<{ diameter: number, holes: typeof holes }>} */
  const groups = [];
  for (let i = 0; i < holes.length; i++) {
    const h = holes[i];
    let target = groups.find((g) => Math.abs(g.diameter - h.diameter) <= 0.05);
    if (!target) {
      target = { diameter: h.diameter, holes: [] };
      groups.push(target);
    }
    target.holes.push(h);
  }

  groups.sort((a, b) => (b.holes.length - a.holes.length) || (b.diameter - a.diameter));
  const selected = groups.slice(0, 6);
  const halfW = view.w * 0.5;
  const halfH = view.h * 0.5;
  const boxLeft = view.cx - halfW + 18;
  const boxRight = view.cx + halfW - 18;
  const boxTop = view.cy - halfH + 28;
  const boxBottom = view.cy + halfH - 22;
  const labelMinY = Math.min(boxTop + 10, boxBottom - 10);
  const labelMaxY = Math.max(boxTop + 10, boxBottom - 10);
  const minLabelGapY = 16;

  // Prefer a hole biased toward top-left per group, then cluster concentric / nearby centers.
  const items = selected.map((g, idx) => {
    const rep = g.holes.slice().sort((a, b) => (a.cx + a.cy) - (b.cx + b.cy))[0];
    return { g, idx, rep, clusterIndex: -1, clusterSlot: 0 };
  });

  /** @type {Array<{ cx: number, cy: number, count: number }>} */
  const clusters = [];
  const nearbyCenterRadius = 14;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let match = -1;
    for (let c = 0; c < clusters.length; c++) {
      if (Math.hypot(it.rep.cx - clusters[c].cx, it.rep.cy - clusters[c].cy) <= nearbyCenterRadius) {
        match = c;
        break;
      }
    }
    if (match === -1) {
      match = clusters.length;
      clusters.push({ cx: it.rep.cx, cy: it.rep.cy, count: 0 });
    }
    it.clusterIndex = match;
    it.clusterSlot = clusters[match].count;
    clusters[match].count += 1;
  }

  /** @type {{ left: number[], right: number[] }} */
  const placedYBySide = { left: [], right: [] };

  /**
   * Shift colliding callout labels vertically by at least minLabelGapY inside [labelMinY, labelMaxY].
   * @param {number} desiredY
   * @param {number[]} placed
   * @param {number} prefDir
   */
  const resolveNonOverlappingY = (desiredY, placed, prefDir) => {
    const clamped = Math.max(labelMinY, Math.min(labelMaxY, desiredY));
    const isClear = (/** @type {number} */ cand) => {
      for (let j = 0; j < placed.length; j++) {
        if (Math.abs(cand - placed[j]) < minLabelGapY - 1e-6) return false;
      }
      return true;
    };
    if (isClear(clamped)) return clamped;

    /** @type {number[]} */
    const candidates = [];
    for (let step = 1; step <= 16; step++) {
      candidates.push(clamped + prefDir * step * minLabelGapY);
      candidates.push(clamped - prefDir * step * minLabelGapY);
    }
    for (let j = 0; j < placed.length; j++) {
      candidates.push(placed[j] + prefDir * minLabelGapY);
      candidates.push(placed[j] - prefDir * minLabelGapY);
    }

    /** @type {number | null} */
    let bestY = null;
    let bestDist = Infinity;
    for (let k = 0; k < candidates.length; k++) {
      const cand = candidates[k];
      if (cand < labelMinY - 1e-6 || cand > labelMaxY + 1e-6) continue;
      const y = Math.max(labelMinY, Math.min(labelMaxY, cand));
      if (!isClear(y)) continue;
      const d = Math.abs(y - clamped);
      if (d < bestDist - 1e-6 || (Math.abs(d - bestDist) <= 1e-6 && (y - clamped) * prefDir > 0)) {
        bestDist = d;
        bestY = y;
      }
    }
    if (bestY !== null) return bestY;

    let fallbackY = clamped;
    let bestMinSep = -1;
    for (let s = 0; s <= 24; s++) {
      const y = labelMinY + ((labelMaxY - labelMinY) * s) / 24;
      let minSep = Infinity;
      for (let j = 0; j < placed.length; j++) {
        minSep = Math.min(minSep, Math.abs(y - placed[j]));
      }
      if (minSep > bestMinSep) {
        bestMinSep = minSep;
        fallbackY = y;
      }
    }
    return fallbackY;
  };

  return items.map(({ g, idx, rep, clusterIndex, clusterSlot }) => {
    const clusterSize = clusters[clusterIndex].count;
    let ux;
    let uy;

    if (clusterSize > 1) {
      const deg = HOLE_CALLOUT_SECTOR_ANGLES_DEG[clusterSlot % HOLE_CALLOUT_SECTOR_ANGLES_DEG.length];
      const rad = (deg * Math.PI) / 180;
      ux = Math.cos(rad);
      uy = Math.sin(rad);
    } else {
      let dx = rep.cx - bounds.midX;
      let dy = rep.cy - bounds.midY;
      if (Math.hypot(dx, dy) < 2) {
        const deg = HOLE_CALLOUT_SECTOR_ANGLES_DEG[idx % HOLE_CALLOUT_SECTOR_ANGLES_DEG.length];
        const rad = (deg * Math.PI) / 180;
        ux = Math.cos(rad);
        uy = Math.sin(rad);
      } else {
        // Bias away from bottom/right dimension bars when near center.
        if (dx > 0 && rep.cx < bounds.maxPx - (bounds.maxPx - bounds.minPx) * 0.25) dx = -Math.abs(dx);
        if (dy > 0 && rep.cy < bounds.maxPy - (bounds.maxPy - bounds.minPy) * 0.25) dy = -Math.abs(dy);
        const len = Math.hypot(dx, dy) || 1;
        ux = dx / len;
        uy = dy / len;
      }
    }

    const startX = rep.cx + ux * rep.rPx;
    const startY = rep.cy + uy * rep.rPx;

    const ringStep = clusterSize > 1 ? Math.floor(clusterSlot / 2) * 8 : idx * 10;
    const clearDist = Math.max(rep.rPx + 20, Math.min(48, Math.max(halfW, halfH) * 0.35)) + ringStep;
    let elbowX = rep.cx + ux * clearDist;
    let elbowY = rep.cy + uy * clearDist;

    // Push outside silhouette bounds vertically if still inside box interior.
    if (elbowY >= bounds.minPy - 8 && elbowY <= bounds.maxPy + 8 && elbowX >= bounds.minPx - 8 && elbowX <= bounds.maxPx + 8) {
      const outOffset = 16 + (clusterSize > 1 ? Math.floor(clusterSlot / 2) * minLabelGapY : Math.floor(idx / 2) * minLabelGapY);
      elbowY = uy <= 0 ? bounds.minPy - outOffset : bounds.maxPy + outOffset;
    }
    elbowX = Math.max(boxLeft + 34, Math.min(boxRight - 34, elbowX));

    const dirSign = elbowX >= bounds.midX ? 1 : -1;
    const sideKey = dirSign > 0 ? 'right' : 'left';
    const prefDir = uy <= 0 ? -1 : 1;
    elbowY = resolveNonOverlappingY(elbowY, placedYBySide[sideKey], prefDir);
    placedYBySide[sideKey].push(elbowY);

    const shoulderX = Math.max(boxLeft + 8, Math.min(boxRight - 8, elbowX + dirSign * 14));
    const diaStr = (g.diameter * unitMeta.factor).toFixed(unitMeta.decimals);
    const unitSuffix = unitMeta.id === 'mm' ? '' : ` ${unitMeta.label}`;
    const label = g.holes.length > 1 ? `${g.holes.length}× Ø${diaStr}${unitSuffix}` : `Ø${diaStr}${unitSuffix}`;

    return {
      startX,
      startY,
      elbowX,
      elbowY,
      shoulderX,
      dirSign,
      label
    };
  });
}

/**
 * Core HLR + SVG + Vector Drawing IR assembly.
 * @param {BodyContext[]} bodyContexts
 * @param {Record<string, any>} [meta]
 */
export function assembleBlueprintDocument(bodyContexts, meta = {}) {
  meta = meta || {};
  const projection = meta.projection === 'third' ? 'third' : 'first';
  const isThird = projection === 'third';
  const showHidden = meta.showHiddenLines !== false;
  const showCenterlines = meta.showCenterlines !== false;
  const showDimensions = meta.showDimensions !== false;
  const showHoleCallouts = meta.showHoleCallouts !== false;
  const includeQR = meta.includeQR === true;
  const unitMeta = meta.unitMeta || { id: 'mm', label: 'mm', fullName: 'MILLIMETERS', factor: 1, decimals: 2 };
  const clipPlanes = normalizeSectionPlanesFromMeta(meta);
  const clip = clipPlanes.length > 0 ? clipPlanes : null;

  const paperSpec = resolvePaperSpec(meta.paperSize, meta.orientation);
  const theme = resolveSheetTheme(meta.sheetTheme);
  const lw = resolveLineWeightPreset(meta.lineWeightPreset);
  const isoRealView = meta.isoMode === 'realview' && typeof meta.isoRenderDataUrl === 'string' && meta.isoRenderDataUrl.startsWith('data:image/');

  const totalBox = new THREE.Box3();
  for (const c of bodyContexts) totalBox.union(new THREE.Box3().setFromObject(c.mesh));
  if (totalBox.isEmpty()) return null;
  const center = totalBox.getCenter(new THREE.Vector3());
  const size = totalBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 1.0);
  const isoSpan = Math.max((size.x + size.z) * INV_SQRT2, (size.x + size.z + 2.0 * size.y) * INV_SQRT6, maxDim);
  const hlrEps = Math.max(maxDim * 0.002, 1e-3);
  const hlrMaxDist = maxDim * 10;

  const views = buildViewsSpec(projection, center, size, unitMeta, {
    paperSpec,
    upAxis: meta.upAxis || 'Y',
    frontDir: meta.frontDir || 'auto',
    enabledViews: meta.enabledViews,
    isoRealView
  });

  // Compute physical scale ratio from smallest view box span unless overridden.
  let minCellSpanPx = 205;
  if (views.length > 0) {
    minCellSpanPx = Math.max(80, Math.min(...views.map((v) => Math.min(v.w - 125, v.h - 75))));
  }
  const maxViewSpanMm = minCellSpanPx / paperSpec.pxPerMm;
  const autoScaleInfo = determineStandardScale(maxViewSpanMm / Math.max(isoSpan, 1e-3));
  const scaleInfo = parseScaleOverride(meta.scaleOverride) || autoScaleInfo;
  const viewScale = scaleInfo.val * paperSpec.pxPerMm;
  const scaleStr = scaleInfo.str;

  const scratch = {
    worldOrigin: new THREE.Vector3(), curOrigin: new THREE.Vector3(), hitWorld: new THREE.Vector3(), tmp: new THREE.Vector3(),
    localRay: new THREE.Ray(), localDir: new THREE.Vector3(), worldNormal: new THREE.Vector3(), samplePt: new THREE.Vector3()
  };

  const W = paperSpec.svgWidth;
  const H = paperSpec.svgHeight;

  /** @type {{
   *   border: Array<{ x1: number, y1: number, x2: number, y2: number, w: number, color?: string }>,
   *   visible: Array<{ x1: number, y1: number, x2: number, y2: number, w: number, color?: string }>,
   *   hidden: Array<{ x1: number, y1: number, x2: number, y2: number, w: number, color?: string }>,
   *   centerline: Array<{ x1: number, y1: number, x2: number, y2: number, w: number, color?: string }>,
   *   dimensions: Array<{ x1: number, y1: number, x2: number, y2: number, w: number, color?: string, arrowStart?: boolean, arrowEnd?: boolean }>,
   *   circles: Array<{ cx: number, cy: number, r: number, w?: number, layer: string, color?: string }>,
   *   texts: Array<{ x: number, y: number, text: string, size: number, bold?: boolean, align?: 'start'|'middle'|'end', color?: string, layer: string }>,
   *   rects: Array<{ x: number, y: number, w: number, h: number, fill?: string, stroke?: string, strokeWidth?: number, layer: string, isDimMask?: boolean }>,
   *   qrRects: Array<{ x: number, y: number, w: number, h: number }>,
   *   images: Array<{ x: number, y: number, w: number, h: number, dataUrl: string, role: 'iso_realview' | 'logo' }>
   * }} */
  const layers = {
    border: [],
    visible: [],
    hidden: [],
    centerline: [],
    dimensions: [],
    circles: [],
    texts: [],
    rects: [],
    qrRects: [],
    images: []
  };

  const pushBorder = (/** @type {number} */ x1, /** @type {number} */ y1, /** @type {number} */ x2, /** @type {number} */ y2, /** @type {number} */ w, /** @type {string} */ color = theme.border) => {
    layers.border.push({ x1, y1, x2, y2, w, color });
  };
  const pushBorderRectLines = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ sw, /** @type {string} */ color) => {
    pushBorder(x, y, x + w, y, sw, color);
    pushBorder(x + w, y, x + w, y + h, sw, color);
    pushBorder(x + w, y + h, x, y + h, sw, color);
    pushBorder(x, y + h, x, y, sw, color);
  };

  // Sheet border + ISO 5457 zone grid (1..6, A..D) + fold marks
  pushBorderRectLines(20, 20, W - 40, H - 40, lw.border, theme.border);
  pushBorderRectLines(25, 25, W - 50, H - 50, lw.borderInner, theme.borderInner);
  pushBorder(W / 2, 15, W / 2, 35, 1.5, theme.border);
  pushBorder(W / 2, H - 35, W / 2, H - 15, 1.5, theme.border);
  pushBorder(15, H / 2, 35, H / 2, 1.5, theme.border);
  pushBorder(W - 35, H / 2, W - 15, H / 2, 1.5, theme.border);

  const zoneColW = (W - 50) / 6;
  const zoneRowH = (H - 50) / 4;
  const zoneLabelsSvg = [];
  for (let i = 0; i < 6; i++) {
    const zx = 25 + (i + 0.5) * zoneColW;
    const lbl = String(i + 1);
    zoneLabelsSvg.push(`<text x="${zx.toFixed(1)}" y="22.5">${lbl}</text><text x="${zx.toFixed(1)}" y="${(H - 22.5).toFixed(1)}">${lbl}</text>`);
    layers.texts.push({ x: zx, y: 22.5, text: lbl, size: 9, bold: true, align: 'middle', color: theme.muted, layer: 'border' });
    layers.texts.push({ x: zx, y: H - 22.5, text: lbl, size: 9, bold: true, align: 'middle', color: theme.muted, layer: 'border' });
    if (i > 0) {
      const tickX = 25 + i * zoneColW;
      pushBorder(tickX, 20, tickX, 25, 0.7, theme.borderInner);
      pushBorder(tickX, H - 25, tickX, H - 20, 0.7, theme.borderInner);
    }
  }
  const rowLetters = ['A', 'B', 'C', 'D'];
  for (let r = 0; r < 4; r++) {
    const zy = 25 + (r + 0.5) * zoneRowH;
    const lbl = rowLetters[r];
    zoneLabelsSvg.push(`<text x="22.5" y="${zy.toFixed(1)}">${lbl}</text><text x="${(W - 22.5).toFixed(1)}" y="${zy.toFixed(1)}">${lbl}</text>`);
    layers.texts.push({ x: 22.5, y: zy, text: lbl, size: 9, bold: true, align: 'middle', color: theme.muted, layer: 'border' });
    layers.texts.push({ x: W - 22.5, y: zy, text: lbl, size: 9, bold: true, align: 'middle', color: theme.muted, layer: 'border' });
    if (r > 0) {
      const tickY = 25 + r * zoneRowH;
      pushBorder(20, tickY, 25, tickY, 0.7, theme.borderInner);
      pushBorder(W - 25, tickY, W - 20, tickY, 0.7, theme.borderInner);
    }
  }

  const svg = [];
  svg.push(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-paper="${paperSpec.id}" data-orientation="${paperSpec.orientation}" data-theme="${theme.id}" data-px-per-mm="${paperSpec.pxPerMm.toFixed(6)}" data-scale="${escapeXml(scaleStr)}" data-scale-ratio="${scaleInfo.val}" data-projection="${projection}"${clip ? ' data-section="true"' : ''} style="background:${theme.bg}; font-family:'Segoe UI',Roboto,-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">
  <defs>
    <marker id="arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 10 2 L 0 5 L 10 8 z" fill="${escapeXml(theme.fg)}"/></marker>
    <marker id="arrow-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 2 L 10 5 L 0 8 z" fill="${escapeXml(theme.fg)}"/></marker>
  </defs>
  <rect width="${W}" height="${H}" fill="${theme.bg}" />
  <rect x="20" y="20" width="${W - 40}" height="${H - 40}" fill="none" stroke="${theme.border}" stroke-width="${lw.border}" />
  <rect x="25" y="25" width="${W - 50}" height="${H - 50}" fill="none" stroke="${theme.borderInner}" stroke-width="${lw.borderInner}" />
  <g font-size="9" font-weight="700" fill="${theme.muted}" text-anchor="middle" dominant-baseline="middle">
    ${zoneLabelsSvg.join('')}
  </g>
  <line x1="${W / 2}" y1="15" x2="${W / 2}" y2="35" stroke="${theme.border}" stroke-width="1.5" />
  <line x1="${W / 2}" y1="${H - 35}" x2="${W / 2}" y2="${H - 15}" stroke="${theme.border}" stroke-width="1.5" />
  <line x1="15" y1="${H / 2}" x2="35" y2="${H / 2}" stroke="${theme.border}" stroke-width="1.5" />
  <line x1="${W - 35}" y1="${H / 2}" x2="${W - 15}" y2="${H / 2}" stroke="${theme.border}" stroke-width="1.5" />
`);

  const seg = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c, /** @type {number} */ d) =>
    `      <line x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}" />\n`;

  for (const v of views) {
    const titleY = Math.round(v.cy - v.h / 2);
    const scaleY = titleY + 13;

    if (v.id === 'iso' && isoRealView) {
      const boxW = Math.max(120, v.w - 36);
      const boxH = Math.max(100, v.h - 46);
      const boxX = v.cx - boxW / 2;
      const boxY = scaleY + 10;
      const imgPad = 4;
      const imgX = boxX + imgPad;
      const imgY = boxY + imgPad;
      const imgW = boxW - imgPad * 2;
      const imgH = boxH - imgPad * 2;

      layers.rects.push({ x: boxX, y: boxY, w: boxW, h: boxH, fill: 'none', stroke: theme.borderInner, strokeWidth: 0.9, layer: 'border' });
      layers.images.push({ x: imgX, y: imgY, w: imgW, h: imgH, dataUrl: meta.isoRenderDataUrl, role: 'iso_realview' });
      layers.texts.push({ x: v.cx, y: titleY, text: v.title, size: 11, bold: true, align: 'middle', color: theme.fg, layer: 'border' });
      layers.texts.push({ x: v.cx, y: scaleY, text: `SCALE ${scaleStr}`, size: 9, bold: true, align: 'middle', color: theme.muted, layer: 'border' });

      svg.push(`
  <g id="view-${v.id}" data-cx="${v.cx}" data-cy="${v.cy}" data-iso-mode="realview">
    <text x="${v.cx}" y="${titleY}" font-size="11" font-weight="700" fill="${theme.fg}" text-anchor="middle" letter-spacing="1">${escapeXml(v.title)}</text>
    <text x="${v.cx}" y="${scaleY}" font-size="9" font-weight="600" fill="${theme.muted}" text-anchor="middle">SCALE ${escapeXml(scaleStr)}</text>
    <rect x="${boxX.toFixed(1)}" y="${boxY.toFixed(1)}" width="${boxW.toFixed(1)}" height="${boxH.toFixed(1)}" fill="none" stroke="${theme.borderInner}" stroke-width="0.9" rx="2"/>
    <image x="${imgX.toFixed(1)}" y="${imgY.toFixed(1)}" width="${imgW.toFixed(1)}" height="${imgH.toFixed(1)}" preserveAspectRatio="xMidYMid meet" href="${escapeXml(meta.isoRenderDataUrl)}"/>
  </g>\n`);
      continue;
    }

    let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
    const visibleParts = [], hiddenParts = [];
    // Resolve clean face-on circular holes before emitting line edges so polygonal rim chords are deduplicated.
    const viewHoles = extractViewHoles(meta.edgeFeatures, v, viewScale, clip, {
      bodyContexts,
      eps: hlrEps,
      maxDist: hlrMaxDist,
      scratch,
      excludeOccluded: !showHidden
    });
    /** @type {THREE.Vector3[][]} */
    const viewEdges = [];
    for (const c of bodyContexts) {
      for (const e of extractViewSilhouetteAndCreaseEdges(c.mesh, v.viewDir)) viewEdges.push(e);
    }

    for (const rawEdge of viewEdges) {
      const edge = clipSegmentToPlane(rawEdge[0], rawEdge[1], clip);
      if (!edge) continue;
      const p0 = v.proj(edge[0]), p1 = v.proj(edge[1]);
      const x1 = v.cx + p0.x * viewScale, y1 = v.cy + p0.y * viewScale;
      const x2 = v.cx + p1.x * viewScale, y2 = v.cy + p1.y * viewScale;
      minPx = Math.min(minPx, x1, x2); maxPx = Math.max(maxPx, x1, x2);
      minPy = Math.min(minPy, y1, y2); maxPy = Math.max(maxPy, y1, y2);
      const len2D = Math.hypot(x2 - x1, y2 - y1);
      if (len2D < 0.05) continue;
      if (viewHoles.length > 0 && isEdgeOnHoleCircle(x1, y1, x2, y2, viewHoles)) continue;
      const split = splitEdgeByVisibility(edge[0], edge[1], len2D, v.viewDir, bodyContexts, hlrEps, hlrMaxDist, scratch, clip);
      const dx = x2 - x1, dy = y2 - y1;
      for (const [tA, tB] of split.visible) {
        if (Math.hypot(dx * (tB - tA), dy * (tB - tA)) < 0.05) continue;
        const sx1 = x1 + dx * tA, sy1 = y1 + dy * tA, sx2 = x1 + dx * tB, sy2 = y1 + dy * tB;
        visibleParts.push(seg(sx1, sy1, sx2, sy2));
        layers.visible.push({ x1: sx1, y1: sy1, x2: sx2, y2: sy2, w: lw.visible, color: theme.fg });
      }
      if (showHidden) {
        for (const [tA, tB] of split.hidden) {
          if (Math.hypot(dx * (tB - tA), dy * (tB - tA)) < 0.05) continue;
          const sx1 = x1 + dx * tA, sy1 = y1 + dy * tA, sx2 = x1 + dx * tB, sy2 = y1 + dy * tB;
          hiddenParts.push(seg(sx1, sy1, sx2, sy2));
          layers.hidden.push({ x1: sx1, y1: sy1, x2: sx2, y2: sy2, w: lw.hidden, color: theme.hidden });
        }
      }
    }

    const hasGeom = isFinite(minPx) && isFinite(maxPx) && minPx < maxPx;
    const midX = hasGeom ? (minPx + maxPx) / 2 : v.cx;
    const midY = hasGeom ? (minPy + maxPy) / 2 : v.cy;
    const clX = hasGeom ? Math.max((maxPx - minPx) / 2 + 22, 42) : 70;
    const clY = hasGeom ? Math.max((maxPy - minPy) / 2 + 22, 42) : 70;

    layers.texts.push({ x: v.cx, y: titleY, text: v.title, size: 11, bold: true, align: 'middle', color: theme.fg, layer: 'border' });
    const subLabel = clip && v.isOrtho ? `SCALE ${scaleStr} | SECTION A-A` : `SCALE ${scaleStr}`;
    layers.texts.push({ x: v.cx, y: scaleY, text: subLabel, size: 9, bold: true, align: 'middle', color: clip && v.isOrtho ? theme.accent : theme.muted, layer: 'border' });

    svg.push(`
  <g id="view-${v.id}" data-cx="${v.cx}" data-cy="${v.cy}">
    <text x="${v.cx}" y="${titleY}" font-size="11" font-weight="700" fill="${theme.fg}" text-anchor="middle" letter-spacing="1">${escapeXml(v.title)}</text>
    <text x="${v.cx}" y="${scaleY}" font-size="9" font-weight="600" fill="${clip && v.isOrtho ? theme.accent : theme.muted}" text-anchor="middle">${escapeXml(subLabel)}</text>
`);

    if (showCenterlines) {
      layers.centerline.push({ x1: midX - clX, y1: midY, x2: midX + clX, y2: midY, w: lw.centerline, color: theme.centerline });
      layers.centerline.push({ x1: midX, y1: midY - clY, x2: midX, y2: midY + clY, w: lw.centerline, color: theme.centerline });
      svg.push(`    <g class="bp-centerlines" stroke="${theme.centerline}" stroke-width="${lw.centerline}" stroke-dasharray="14,3,3,3">
      <line x1="${(midX - clX).toFixed(1)}" y1="${midY.toFixed(1)}" x2="${(midX + clX).toFixed(1)}" y2="${midY.toFixed(1)}" />
      <line x1="${midX.toFixed(1)}" y1="${(midY - clY).toFixed(1)}" x2="${midX.toFixed(1)}" y2="${(midY + clY).toFixed(1)}" />
    </g>
`);
    }

    if (showHidden && hiddenParts.length > 0) {
      svg.push(`    <g class="bp-hidden-edges" stroke="${theme.hidden}" stroke-width="${lw.hidden}" stroke-dasharray="4,3" stroke-linecap="round" stroke-linejoin="round">
${hiddenParts.join('')}    </g>
`);
    }
    svg.push(`    <g class="bp-visible-edges" stroke="${theme.fg}" stroke-width="${lw.visible}" stroke-linecap="round" stroke-linejoin="round">
${visibleParts.join('')}    </g>
`);

    // Circular hole centermarks (+) and deduplicated Ø callouts
    if (viewHoles.length > 0) {
      const centermarkParts = [];
      for (const h of viewHoles) {
        layers.circles.push({ cx: h.cx, cy: h.cy, r: h.rPx, w: lw.visible, layer: 'visible', color: theme.fg });
        if (showCenterlines) {
          const ext = Math.max(4, Math.min(10, h.rPx * 0.35));
          const xL = h.cx - h.rPx - ext, xR = h.cx + h.rPx + ext;
          const yT = h.cy - h.rPx - ext, yB = h.cy + h.rPx + ext;
          centermarkParts.push(seg(xL, h.cy, xR, h.cy));
          centermarkParts.push(seg(h.cx, yT, h.cx, yB));
          layers.centerline.push({ x1: xL, y1: h.cy, x2: xR, y2: h.cy, w: lw.centerline, color: theme.centerline });
          layers.centerline.push({ x1: h.cx, y1: yT, x2: h.cx, y2: yB, w: lw.centerline, color: theme.centerline });
        }
      }
      if (showCenterlines && centermarkParts.length > 0) {
        svg.push(`    <g class="bp-hole-centermarks" stroke="${theme.centerline}" stroke-width="${lw.centerline}">
${centermarkParts.join('')}    </g>
`);
      }

      if (showHoleCallouts) {
        const calloutBounds = hasGeom
          ? { minPx, maxPx, minPy, maxPy, midX, midY }
          : { minPx: v.cx - 40, maxPx: v.cx + 40, minPy: v.cy - 40, maxPy: v.cy + 40, midX: v.cx, midY: v.cy };
        const callouts = buildHoleCalloutGroups(viewHoles, calloutBounds, v, unitMeta);
        if (callouts.length > 0) {
          const calloutSvg = [];
          for (const c of callouts) {
            const textAnchor = c.dirSign > 0 ? 'start' : 'end';
            const textX = c.shoulderX + c.dirSign * 3;
            const textY = c.elbowY + 3;
            layers.dimensions.push({ x1: c.startX, y1: c.startY, x2: c.elbowX, y2: c.elbowY, w: lw.dimension, color: theme.accent, arrowStart: true });
            layers.dimensions.push({ x1: c.elbowX, y1: c.elbowY, x2: c.shoulderX, y2: c.elbowY, w: lw.dimension, color: theme.accent });
            layers.texts.push({ x: textX, y: textY, text: c.label, size: 9.5, bold: true, align: textAnchor, color: theme.fg, layer: 'dimensions' });
            calloutSvg.push(`      <line x1="${c.startX.toFixed(1)}" y1="${c.startY.toFixed(1)}" x2="${c.elbowX.toFixed(1)}" y2="${c.elbowY.toFixed(1)}" stroke="${theme.accent}" stroke-width="${lw.dimension}" marker-start="url(#arrow-start)"/>
      <line x1="${c.elbowX.toFixed(1)}" y1="${c.elbowY.toFixed(1)}" x2="${c.shoulderX.toFixed(1)}" y2="${c.elbowY.toFixed(1)}" stroke="${theme.accent}" stroke-width="${lw.dimension}"/>
      <text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}" font-size="9.5" font-weight="700" fill="${theme.fg}" text-anchor="${textAnchor}">${escapeXml(c.label)}</text>\n`);
          }
          svg.push(`    <g class="bp-hole-callouts">
${calloutSvg.join('')}    </g>
`);
        }
      }
    }

    if (showDimensions && v.hasDimensions && hasGeom && maxPx - minPx > 5 && maxPy - minPy > 5) {
      const dimY = Math.min(maxPy + 22, v.cy + Math.round(v.h / 2) - 5);
      const dimX = Math.min(maxPx + 24, v.cx + Math.round(v.w / 2) - 20);
      const mX = (minPx + maxPx) / 2, mY = (minPy + maxPy) / 2;

      // When section clipping is active, report the clipped silhouette dimensions instead of the unclipped bounding box.
      const effectiveDimXLabel = (clip && viewScale > 0)
        ? `${(((maxPx - minPx) / viewScale) * unitMeta.factor).toFixed(unitMeta.decimals)} ${unitMeta.label}`
        : v.dimXLabel;
      const effectiveDimYLabel = (clip && viewScale > 0)
        ? `${(((maxPy - minPy) / viewScale) * unitMeta.factor).toFixed(unitMeta.decimals)} ${unitMeta.label}`
        : v.dimYLabel;

      layers.dimensions.push({ x1: minPx, y1: maxPy + 3, x2: minPx, y2: dimY + 6, w: 0.7, color: theme.muted });
      layers.dimensions.push({ x1: maxPx, y1: maxPy + 3, x2: maxPx, y2: dimY + 6, w: 0.7, color: theme.muted });
      layers.dimensions.push({ x1: minPx, y1: dimY, x2: maxPx, y2: dimY, w: lw.dimension, color: theme.fg, arrowStart: true, arrowEnd: true });
      layers.rects.push({ x: mX - 32, y: dimY - 8, w: 64, h: 15, fill: theme.dimBoxBg, stroke: theme.dimBoxStroke, strokeWidth: 0.6, layer: 'dimensions', isDimMask: true });
      layers.texts.push({ x: mX, y: dimY + 3.5, text: effectiveDimXLabel, size: 10, bold: true, align: 'middle', color: theme.fg, layer: 'dimensions' });

      layers.dimensions.push({ x1: maxPx + 3, y1: minPy, x2: dimX + 6, y2: minPy, w: 0.7, color: theme.muted });
      layers.dimensions.push({ x1: maxPx + 3, y1: maxPy, x2: dimX + 6, y2: maxPy, w: 0.7, color: theme.muted });
      layers.dimensions.push({ x1: dimX, y1: minPy, x2: dimX, y2: maxPy, w: lw.dimension, color: theme.fg, arrowStart: true, arrowEnd: true });
      layers.rects.push({ x: dimX - 32, y: mY - 8, w: 64, h: 15, fill: theme.dimBoxBg, stroke: theme.dimBoxStroke, strokeWidth: 0.6, layer: 'dimensions', isDimMask: true });
      layers.texts.push({ x: dimX, y: mY + 3.5, text: effectiveDimYLabel, size: 10, bold: true, align: 'middle', color: theme.fg, layer: 'dimensions' });

      svg.push(`    <g class="dim-callout" stroke="${theme.fg}" stroke-width="${lw.dimension}">
      <line x1="${minPx.toFixed(1)}" y1="${(maxPy + 3).toFixed(1)}" x2="${minPx.toFixed(1)}" y2="${(dimY + 6).toFixed(1)}" stroke="${theme.muted}" stroke-width="0.7"/>
      <line x1="${maxPx.toFixed(1)}" y1="${(maxPy + 3).toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${(dimY + 6).toFixed(1)}" stroke="${theme.muted}" stroke-width="0.7"/>
      <line x1="${minPx.toFixed(1)}" y1="${dimY.toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${dimY.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(mX - 32).toFixed(1)}" y="${(dimY - 8).toFixed(1)}" width="64" height="15" fill="${theme.dimBoxBg}" stroke="${theme.dimBoxStroke}" stroke-width="0.6" rx="2"/>
    <text x="${mX.toFixed(1)}" y="${(dimY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="${theme.fg}" text-anchor="middle">${escapeXml(effectiveDimXLabel)}</text>
    <g class="dim-callout" stroke="${theme.fg}" stroke-width="${lw.dimension}">
      <line x1="${(maxPx + 3).toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${(dimX + 6).toFixed(1)}" y2="${minPy.toFixed(1)}" stroke="${theme.muted}" stroke-width="0.7"/>
      <line x1="${(maxPx + 3).toFixed(1)}" y1="${maxPy.toFixed(1)}" x2="${(dimX + 6).toFixed(1)}" y2="${maxPy.toFixed(1)}" stroke="${theme.muted}" stroke-width="0.7"/>
      <line x1="${dimX.toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${dimX.toFixed(1)}" y2="${maxPy.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(dimX - 32).toFixed(1)}" y="${(mY - 8).toFixed(1)}" width="64" height="15" fill="${theme.dimBoxBg}" stroke="${theme.dimBoxStroke}" stroke-width="0.6" rx="2"/>
    <text x="${dimX.toFixed(1)}" y="${(mY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="${theme.fg}" text-anchor="middle">${escapeXml(effectiveDimYLabel)}</text>
`);
    }
    svg.push('  </g>\n');
  }

  // ISO 7200 Editable Title Block + optional QR + optional Company Logo
  const tbInput = meta.titleBlock && typeof meta.titleBlock === 'object' ? meta.titleBlock : {};
  const rawTitle = tbInput.title || meta.partName || 'CAD Component';
  const rawDrawingNo = tbInput.drawingNo || 'STP-DWG-01';
  const rawRevision = tbInput.revision || TITLE_BLOCK_VERSION;
  const rawCompany = tbInput.company || 'QUICKLOOK CAD STUDIO';
  const rawDrawnBy = tbInput.drawnBy || '-';
  const rawCheckedBy = tbInput.checkedBy || '-';
  const rawMaterial = tbInput.material || meta.materialText || 'Structural Steel / As-Machined';
  const rawFinishRa = tbInput.finishRa || 'Ra 1.6 µm';
  const rawTolerance = tbInput.tolerance || 'ISO 2768-mK';
  const rawNotes = tbInput.notes || '';
  const rawStatus = tbInput.status || (clip ? 'SECTIONED CAD' : 'VERIFIED CAD');
  let rawMassText = typeof meta.totalMassText === 'string' && meta.totalMassText.trim()
    ? meta.totalMassText.trim()
    : '';
  if (!rawMassText) {
    const massG = typeof meta.massGrams === 'number' && Number.isFinite(meta.massGrams)
      ? meta.massGrams
      : (typeof meta.massKg === 'number' && Number.isFinite(meta.massKg)
          ? meta.massKg * 1000
          : (typeof meta.totalMassKg === 'number' && Number.isFinite(meta.totalMassKg)
              ? meta.totalMassKg * 1000
              : 0));
    rawMassText = formatMass(Math.max(0, massG), unitMeta.id);
  }
  const rawDateStr = meta.dateStr || new Date().toISOString().split('T')[0];

  const f = (/** @type {number} */ mm) => (mm * unitMeta.factor).toFixed(unitMeta.decimals);
  const boundsText = `${f(size.x)} × ${f(size.y)} × ${f(size.z)} ${unitMeta.label}`;

  const qrColW = includeQR ? 86 : 0;
  const tbW = includeQR ? Math.min(466, W - 56) : Math.min(390, W - 56);
  const tbH = TITLE_BLOCK_HEIGHT;
  const tbX = W - 25 - tbW;
  const tbY = H - 25 - tbH;
  const contentW = tbW - qrColW;
  const hasLogo = typeof meta.companyLogoDataUrl === 'string' && meta.companyLogoDataUrl.startsWith('data:image/');
  const colSplit = Math.round(contentW * 0.54);
  const scaleSplit = Math.min(contentW - 64, colSplit + 112);
  const symX = Math.max(colSplit + 106, contentW - 44);
  const botCol1 = Math.round(contentW * 0.36);
  const botCol2 = Math.round(contentW * 0.68);
  const tbRow1 = 32;
  const tbRow2 = 64;
  const tbRow3 = 96;
  const tbRow4 = 128;
  const tbCompanyY = 21;
  const tbDwgNoY = 12;
  const tbProjY = 25;
  const tbSymY = 2;
  const tbRow2LblY = 44;
  const tbRow2ValY = 58;
  const tbRow3LblY = 76;
  const tbRow3ValY = 90;
  const tbRow4LblY = 107;
  const tbRow4ValY = 121;
  const tbRow5Y = 143;

  layers.rects.push({ x: tbX, y: tbY, w: tbW, h: tbH, fill: theme.tbBg, stroke: theme.border, strokeWidth: 1.8, layer: 'titleblock' });
  const pushTbLine = (/** @type {number} */ lx1, /** @type {number} */ ly1, /** @type {number} */ lx2, /** @type {number} */ ly2) => {
    pushBorder(tbX + lx1, tbY + ly1, tbX + lx2, tbY + ly2, 1.1, theme.border);
  };
  pushTbLine(0, tbRow1, contentW, tbRow1);
  pushTbLine(0, tbRow2, contentW, tbRow2);
  pushTbLine(0, tbRow3, contentW, tbRow3);
  pushTbLine(0, tbRow4, contentW, tbRow4);
  pushTbLine(colSplit, 0, colSplit, tbRow3);
  pushTbLine(scaleSplit, tbRow2, scaleSplit, tbRow3);
  pushTbLine(botCol1, tbRow3, botCol1, tbH);
  pushTbLine(botCol2, tbRow3, botCol2, tbH);
  if (includeQR) {
    pushTbLine(contentW, 0, contentW, tbH);
  }

  const pushTbText = (/** @type {number} */ lx, /** @type {number} */ ly, /** @type {string} */ text, /** @type {number} */ fontSize, /** @type {boolean} */ bold, /** @type {string} */ color, /** @type {'start'|'middle'|'end'} */ align = 'start') => {
    layers.texts.push({ x: tbX + lx, y: tbY + ly, text, size: fontSize, bold, align, color, layer: 'titleblock' });
  };

  const isContrastSheet = theme.id === 'dark' || theme.id === 'blueprint';
  const logoX = 6;
  const logoY = 3;
  const logoW = 36;
  const logoH = 26;
  let logoSvg = '';
  const companyX = hasLogo ? (logoX + logoW + 8) : 12;
  if (hasLogo) {
    if (isContrastSheet) {
      const padX = 2;
      const padY = 1;
      const backX = logoX - padX;
      const backY = logoY - padY;
      const backW = logoW + padX * 2;
      const backH = logoH + padY * 2;
      layers.rects.push({ x: tbX + backX, y: tbY + backY, w: backW, h: backH, fill: 'none', stroke: theme.borderInner, strokeWidth: 0.6, layer: 'titleblock' });
      logoSvg += `<rect class="bp-logo-backing" x="${backX}" y="${backY}" width="${backW}" height="${backH}" rx="3" fill="#ffffff" fill-opacity="0.96" stroke="${theme.borderInner}" stroke-width="0.6" />`;
    }
    layers.images.push({ x: tbX + logoX, y: tbY + logoY, w: logoW, h: logoH, dataUrl: meta.companyLogoDataUrl, role: 'logo' });
    logoSvg += `<image x="${logoX}" y="${logoY}" width="${logoW}" height="${logoH}" preserveAspectRatio="xMidYMid meet" href="${escapeXml(meta.companyLogoDataUrl)}"/>`;
  }

  /**
   * Auto-fit font size inside a title-block cell width so text never clips borders or truncates.
   * @param {string} text
   * @param {number} availPx
   * @param {number} baseSize
   * @param {number} [minSize]
   */
  const fitTbFontSize = (text, availPx, baseSize, minSize = 6.2) => {
    const len = Math.max(1, String(text || '').length);
    const estWidth = len * baseSize * 0.62;
    if (estWidth <= availPx) return baseSize;
    return Math.max(minSize, Number((availPx / (len * 0.62)).toFixed(2)));
  };

  const projText = `PROJECTION: ${isThird ? '3rd ANGLE' : '1st ANGLE'}`;
  const dwgNoText = `DWG NO: ${rawDrawingNo}`;
  const dateRevText = `${rawDateStr} / ${rawRevision}`;
  const drawnChkText = `${rawDrawnBy} / ${rawCheckedBy}`;
  const finishTolText = `${rawFinishRa} | ${rawTolerance}`;
  const notesDisplay = rawNotes ? rawNotes : 'ISO 2768-mK | DO NOT SCALE';
  const unitsText = unitMeta.fullName || 'MILLIMETERS';

  const companyFontSize = fitTbFontSize(rawCompany, colSplit - companyX - 6, 12, 8);
  const dwgNoFontSize = fitTbFontSize(dwgNoText, symX - (colSplit + 8) - 4, 8.2, 6.2);
  const projFontSize = fitTbFontSize(projText, symX - (colSplit + 8) - 4, 8.2, 6.2);
  const titleFontSize = fitTbFontSize(rawTitle, colSplit - 18, 10.5, 6.8);
  const boundsFontSize = fitTbFontSize(boundsText, contentW - (colSplit + 8) - 6, 9.5, 6.0);
  const matFontSize = fitTbFontSize(rawMaterial, colSplit - 18, 9.5, 6.5);
  const massFontSize = fitTbFontSize(rawMassText, scaleSplit - (colSplit + 8) - 6, 9.5, 6.5);
  const scaleFontSize = fitTbFontSize(scaleStr, contentW - (scaleSplit + 8) - 6, 9.5, 6.5);
  const dateRevFontSize = fitTbFontSize(dateRevText, botCol1 - 18, 8.5, 6.2);
  const drawnChkFontSize = fitTbFontSize(drawnChkText, botCol2 - (botCol1 + 8) - 6, 8.5, 6.2);
  const finishTolFontSize = fitTbFontSize(finishTolText, contentW - (botCol2 + 8) - 6, 8.2, 6.2);
  const notesFontSize = fitTbFontSize(notesDisplay, botCol2 - (botCol1 + 42) - 6, 8, 6.0);
  const unitsFontSize = fitTbFontSize(unitsText, contentW - (botCol2 + 40) - 6, 8.2, 6.2);

  pushTbText(companyX, tbCompanyY, rawCompany, companyFontSize, true, theme.fg);
  pushTbText(colSplit + 8, tbDwgNoY, dwgNoText, dwgNoFontSize, true, theme.muted);
  pushTbText(colSplit + 8, tbProjY, projText, projFontSize, true, theme.muted);
  pushTbText(12, tbRow2LblY, 'PART TITLE / DESIGNATION:', 7.5, true, theme.muted);
  pushTbText(12, tbRow2ValY, rawTitle, titleFontSize, true, theme.accent);
  pushTbText(colSplit + 8, tbRow2LblY, 'BOUNDS (X × Y × Z):', 7.5, true, theme.muted);
  pushTbText(colSplit + 8, tbRow2ValY, boundsText, boundsFontSize, true, theme.fg);
  pushTbText(12, tbRow3LblY, 'MATERIAL / SPECIFICATION:', 7.5, true, theme.muted);
  pushTbText(12, tbRow3ValY, rawMaterial, matFontSize, true, theme.fg);
  pushTbText(colSplit + 8, tbRow3LblY, 'EST. MASS:', 7.5, true, theme.muted);
  pushTbText(colSplit + 8, tbRow3ValY, rawMassText, massFontSize, true, theme.fg);
  pushTbText(scaleSplit + 8, tbRow3LblY, 'SCALE:', 7.5, true, theme.muted);
  pushTbText(scaleSplit + 8, tbRow3ValY, scaleStr, scaleFontSize, true, theme.fg);
  pushTbText(12, tbRow4LblY, 'DATE / REVISION:', 7.2, true, theme.muted);
  pushTbText(12, tbRow4ValY, dateRevText, dateRevFontSize, true, theme.fg);
  pushTbText(botCol1 + 8, tbRow4LblY, 'DRAWN / CHECKED:', 7.2, true, theme.muted);
  pushTbText(botCol1 + 8, tbRow4ValY, drawnChkText, drawnChkFontSize, false, theme.fg);
  pushTbText(botCol2 + 8, tbRow4LblY, 'FINISH / TOLERANCE:', 7.2, true, theme.muted);
  pushTbText(botCol2 + 8, tbRow4ValY, finishTolText, finishTolFontSize, false, theme.fg);
  pushTbText(12, tbRow5Y, 'STATUS:', 7.5, true, theme.muted);
  pushTbText(52, tbRow5Y, rawStatus, 8.5, true, theme.statusOk);
  pushTbText(botCol1 + 8, tbRow5Y, 'NOTES:', 7.5, true, theme.muted);
  pushTbText(botCol1 + 42, tbRow5Y, notesDisplay, notesFontSize, false, theme.fg);
  pushTbText(botCol2 + 8, tbRow5Y, 'UNITS:', 7.5, true, theme.muted);
  pushTbText(botCol2 + 40, tbRow5Y, unitsText, unitsFontSize, true, theme.fg);

  // Projection symbol circles & centerlines into Vector IR
  const symCy = tbY + tbSymY + 14;
  if (isThird) {
    layers.circles.push({ cx: tbX + symX + 10, cy: symCy, r: 3.5, w: 1.0, layer: 'border', color: theme.fg });
    layers.circles.push({ cx: tbX + symX + 10, cy: symCy, r: 6.5, w: 1.0, layer: 'border', color: theme.fg });
    pushBorder(tbX + symX + 22, tbY + tbSymY + 10.5, tbX + symX + 34, tbY + tbSymY + 7.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 34, tbY + tbSymY + 7.5, tbX + symX + 34, tbY + tbSymY + 20.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 34, tbY + tbSymY + 20.5, tbX + symX + 22, tbY + tbSymY + 17.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 22, tbY + tbSymY + 17.5, tbX + symX + 22, tbY + tbSymY + 10.5, 1.0, theme.fg);
  } else {
    layers.circles.push({ cx: tbX + symX + 28, cy: symCy, r: 3.5, w: 1.0, layer: 'border', color: theme.fg });
    layers.circles.push({ cx: tbX + symX + 28, cy: symCy, r: 6.5, w: 1.0, layer: 'border', color: theme.fg });
    pushBorder(tbX + symX + 2, tbY + tbSymY + 7.5, tbX + symX + 14, tbY + tbSymY + 10.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 14, tbY + tbSymY + 10.5, tbX + symX + 14, tbY + tbSymY + 17.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 14, tbY + tbSymY + 17.5, tbX + symX + 2, tbY + tbSymY + 20.5, 1.0, theme.fg);
    pushBorder(tbX + symX + 2, tbY + tbSymY + 20.5, tbX + symX + 2, tbY + tbSymY + 7.5, 1.0, theme.fg);
  }

  let qrSvg = '';
  if (includeQR) {
    const qrSize = 72;
    const qrX = contentW + Math.round((qrColW - qrSize) / 2);
    const qrY = 22;
    const qrPayload = buildPartPassportPayload({
      customText: meta.qrText,
      partName: rawTitle,
      format: meta.format || 'CAD',
      envelope: boundsText,
      mass: rawMassText,
      date: rawDateStr
    });
    qrSvg = `<line x1="${contentW}" y1="0" x2="${contentW}" y2="${tbH}" stroke="${theme.border}" stroke-width="1.2" />
    ${renderQrToSvgGroup(qrPayload, qrX, qrY, qrSize, { fgColor: '#0f172a', bgColor: '#ffffff', borderColor: theme.borderInner, borderWidth: 0.6 })}
    <text x="${contentW + qrColW / 2}" y="${qrY + qrSize + 18}" font-size="7.5" font-weight="700" fill="${theme.muted}" text-anchor="middle">PART QR</text>`;
    layers.rects.push({ x: tbX + qrX, y: tbY + qrY, w: qrSize, h: qrSize, fill: '#ffffff', stroke: theme.borderInner, strokeWidth: 0.6, layer: 'titleblock' });
    for (const r of getQrRectangles(qrPayload, tbX + qrX, tbY + qrY, qrSize)) {
      layers.qrRects.push(r);
    }
    pushTbText(contentW + qrColW / 2, qrY + qrSize + 18, 'PART QR', 7.5, true, theme.muted, 'middle');
  }

  svg.push(`  <g id="iso-title-block" transform="translate(${tbX}, ${tbY})">
    <rect width="${tbW}" height="${tbH}" fill="${theme.tbBg}" stroke="${theme.border}" stroke-width="1.8" />
    <line x1="0" y1="${tbRow1}" x2="${contentW}" y2="${tbRow1}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="0" y1="${tbRow2}" x2="${contentW}" y2="${tbRow2}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="0" y1="${tbRow3}" x2="${contentW}" y2="${tbRow3}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="0" y1="${tbRow4}" x2="${contentW}" y2="${tbRow4}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="${colSplit}" y1="0" x2="${colSplit}" y2="${tbRow3}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="${scaleSplit}" y1="${tbRow2}" x2="${scaleSplit}" y2="${tbRow3}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="${botCol1}" y1="${tbRow3}" x2="${botCol1}" y2="${tbH}" stroke="${theme.border}" stroke-width="1.2" />
    <line x1="${botCol2}" y1="${tbRow3}" x2="${botCol2}" y2="${tbH}" stroke="${theme.border}" stroke-width="1.2" />
    ${logoSvg}
    <text x="${companyX}" y="${tbCompanyY}" font-size="${companyFontSize}" font-weight="800" fill="${theme.fg}" letter-spacing="0.4">${escapeXml(rawCompany)}</text>
    <text x="${colSplit + 8}" y="${tbDwgNoY}" font-size="${dwgNoFontSize}" font-weight="600" fill="${theme.muted}">${escapeXml(dwgNoText)}</text>
    <text x="${colSplit + 8}" y="${tbProjY}" font-size="${projFontSize}" font-weight="600" fill="${theme.muted}">${escapeXml(projText)}</text>
    ${buildProjectionSymbolSvg(isThird, symX, tbSymY, theme)}
    <text x="12" y="${tbRow2LblY}" font-size="7.5" font-weight="700" fill="${theme.muted}">PART TITLE / DESIGNATION:</text>
    <text x="12" y="${tbRow2ValY}" font-size="${titleFontSize}" font-weight="700" fill="${theme.accent}">${escapeXml(rawTitle)}</text>
    <text x="${colSplit + 8}" y="${tbRow2LblY}" font-size="7.5" font-weight="700" fill="${theme.muted}">BOUNDS (X × Y × Z):</text>
    <text x="${colSplit + 8}" y="${tbRow2ValY}" font-size="${boundsFontSize}" font-weight="700" fill="${theme.fg}">${escapeXml(boundsText)}</text>
    <text x="12" y="${tbRow3LblY}" font-size="7.5" font-weight="700" fill="${theme.muted}">MATERIAL / SPECIFICATION:</text>
    <text x="12" y="${tbRow3ValY}" font-size="${matFontSize}" font-weight="700" fill="${theme.fg}">${escapeXml(rawMaterial)}</text>
    <text x="${colSplit + 8}" y="${tbRow3LblY}" font-size="7.5" font-weight="700" fill="${theme.muted}">EST. MASS:</text>
    <text x="${colSplit + 8}" y="${tbRow3ValY}" font-size="${massFontSize}" font-weight="700" fill="${theme.fg}">${escapeXml(rawMassText)}</text>
    <text x="${scaleSplit + 8}" y="${tbRow3LblY}" font-size="7.5" font-weight="700" fill="${theme.muted}">SCALE:</text>
    <text x="${scaleSplit + 8}" y="${tbRow3ValY}" font-size="${scaleFontSize}" font-weight="700" fill="${theme.fg}">${escapeXml(scaleStr)}</text>
    <text x="12" y="${tbRow4LblY}" font-size="7.2" font-weight="700" fill="${theme.muted}">DATE / REVISION:</text>
    <text x="12" y="${tbRow4ValY}" font-size="${dateRevFontSize}" font-weight="600" fill="${theme.fg}">${escapeXml(dateRevText)}</text>
    <text x="${botCol1 + 8}" y="${tbRow4LblY}" font-size="7.2" font-weight="700" fill="${theme.muted}">DRAWN / CHECKED:</text>
    <text x="${botCol1 + 8}" y="${tbRow4ValY}" font-size="${drawnChkFontSize}" font-weight="600" fill="${theme.fg}">${escapeXml(drawnChkText)}</text>
    <text x="${botCol2 + 8}" y="${tbRow4LblY}" font-size="7.2" font-weight="700" fill="${theme.muted}">FINISH / TOLERANCE:</text>
    <text x="${botCol2 + 8}" y="${tbRow4ValY}" font-size="${finishTolFontSize}" font-weight="600" fill="${theme.fg}">${escapeXml(finishTolText)}</text>
    <text x="12" y="${tbRow5Y}" font-size="7.5" font-weight="700" fill="${theme.muted}">STATUS:</text>
    <text x="52" y="${tbRow5Y}" font-size="8.5" font-weight="800" fill="${theme.statusOk}">${escapeXml(rawStatus)}</text>
    <text x="${botCol1 + 8}" y="${tbRow5Y}" font-size="7.5" font-weight="700" fill="${theme.muted}">NOTES:</text>
    <text x="${botCol1 + 42}" y="${tbRow5Y}" font-size="${notesFontSize}" font-weight="600" fill="${theme.fg}">${escapeXml(notesDisplay)}</text>
    <text x="${botCol2 + 8}" y="${tbRow5Y}" font-size="7.5" font-weight="700" fill="${theme.muted}">UNITS:</text>
    <text x="${botCol2 + 40}" y="${tbRow5Y}" font-size="${unitsFontSize}" font-weight="700" fill="${theme.fg}">${escapeXml(unitsText)}</text>
    ${qrSvg}
  </g>
</svg>
`);

  return {
    svg: svg.join(''),
    doc: {
      paper: {
        id: paperSpec.id,
        orientation: paperSpec.orientation,
        widthMm: paperSpec.widthMm,
        heightMm: paperSpec.heightMm,
        svgWidth: paperSpec.svgWidth,
        svgHeight: paperSpec.svgHeight,
        pxPerMm: paperSpec.pxPerMm
      },
      theme: {
        id: theme.id,
        bg: theme.bg,
        fg: theme.fg,
        hidden: theme.hidden,
        centerline: theme.centerline,
        border: theme.border,
        accent: theme.accent
      },
      scaleStr,
      scaleRatio: scaleInfo.val,
      projection,
      unit: unitMeta.id,
      unitMeta: {
        id: unitMeta.id,
        label: unitMeta.label,
        factor: unitMeta.factor,
        decimals: unitMeta.decimals
      },
      layers
    }
  };
}

/**
 * Core HLR + SVG assembly (backwards-compatible string return).
 * @param {BodyContext[]} bodyContexts
 * @param {Record<string, any>} [meta]
 * @returns {string|null}
 */
export function assembleBlueprintSvg(bodyContexts, meta) {
  const res = assembleBlueprintDocument(bodyContexts, meta);
  return res ? res.svg : null;
}

/**
 * Rebuild meshes from serialized payload and return `{ svg, doc } | null`.
 * @param {{bodies:any[], meta?:Record<string,any>}} payload
 */
export function generateBlueprintDocumentFromSerialized(payload) {
  if (!payload || !Array.isArray(payload.bodies) || payload.bodies.length === 0) return null;
  /** @type {BodyContext[]} */
  const ctxs = [];
  /** @type {THREE.BufferGeometry[]} */
  const geoms = [];
  try {
    for (const b of payload.bodies) {
      if (!b || !b.positions || b.positions.length < 9) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
      if (b.indices && b.indices.length >= 3) geom.setIndex(new THREE.BufferAttribute(b.indices, 1));
      geoms.push(geom);
      const mesh = new THREE.Mesh(geom);
      if (b.matrixWorld && b.matrixWorld.length === 16) {
        mesh.matrixAutoUpdate = false;
        mesh.matrix.fromArray(b.matrixWorld);
        mesh.matrixWorld.fromArray(b.matrixWorld);
      } else {
        mesh.updateMatrixWorld(true);
      }
      ctxs.push({ mesh, bvh: getOrBuildMeshBVH(geom), invMatrixWorld: new THREE.Matrix4().copy(mesh.matrixWorld).invert() });
    }
    if (ctxs.length === 0) return null;
    return assembleBlueprintDocument(ctxs, payload.meta || {});
  } finally {
    for (const g of geoms) g.dispose();
  }
}

/**
 * Rebuild meshes from serialized payload and generate SVG string (backwards-compatible).
 * @param {{bodies:any[], meta?:Record<string,any>}} payload
 * @returns {string|null}
 */
export function generateBlueprintFromSerialized(payload) {
  const res = generateBlueprintDocumentFromSerialized(payload);
  return res ? res.svg : null;
}
