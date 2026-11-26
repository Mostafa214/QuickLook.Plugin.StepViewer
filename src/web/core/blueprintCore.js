/**
 * Shared pure-JS HLR + SVG blueprint generator (ES module, v4).
 * ISO 128-30 First-Angle / ASME Y14.3 Third-Angle layout, orthonormal isometric,
 * segment-splitting hidden-line removal via MeshBVH, optional section-plane clipping.
 *
 * Fixes vs. legacy blueprintWorker.js / blueprintSvgEngine.js:
 *  - exact ISO 128-30 first-angle symbol (truncated-cone trapezoid, wide LEFT, narrow RIGHT facing circles)
 *  - BVH hit distances compared in WORLD space (not local) and grazing hits continue the ray instead of
 *    skipping the whole body
 *  - active section plane clips projected edges (and clipped-away geometry never occludes)
 *  - title block shows the app version (v4.0), not a hardcoded REV 3.0
 */
import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { weldMeshVertices, buildEdgeTable } from './meshTopology.js';
import { escapeXml } from './sanitize.js';
import { APP_CURRENT_VERSION } from './cadStore.js';

export const A3_WIDTH_MM = 420.0;
export const A3_HEIGHT_MM = 297.0;
export const SVG_WIDTH = 1200;
export const SVG_HEIGHT = 848;
export const PX_PER_MM = SVG_WIDTH / A3_WIDTH_MM;
export const INV_SQRT2 = 1.0 / Math.SQRT2;
export const INV_SQRT6 = 1.0 / Math.sqrt(6.0);
/** Short version label for the title block, e.g. "v4.0". */
export const TITLE_BLOCK_VERSION = APP_CURRENT_VERSION.replace(/^(v?\d+\.\d+).*$/, '$1');

export const STANDARD_SCALES = [
  { val: 10.0, str: '10:1' }, { val: 5.0, str: '5:1' }, { val: 2.0, str: '2:1' }, { val: 1.0, str: '1:1' },
  { val: 0.5, str: '1:2' }, { val: 0.2, str: '1:5' }, { val: 0.1, str: '1:10' }, { val: 0.05, str: '1:20' },
  { val: 0.02, str: '1:50' }, { val: 0.01, str: '1:100' }, { val: 0.005, str: '1:200' },
  { val: 0.002, str: '1:500' }, { val: 0.001, str: '1:1000' }
];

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
 * Clip segment to the kept half-space of plane. Returns null if fully removed.
 * @param {THREE.Vector3} a @param {THREE.Vector3} b @param {THREE.Plane|null} plane
 * @returns {THREE.Vector3[]|null}
 */
export function clipSegmentToPlane(a, b, plane) {
  if (!plane) return [a, b];
  const da = plane.distanceToPoint(a);
  const db = plane.distanceToPoint(b);
  if (da >= 0 && db >= 0) return [a, b];
  if (da < 0 && db < 0) return null;
  const t = da / (da - db);
  const p = a.clone().lerp(b, t);
  return da >= 0 ? [a, p] : [p, b];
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

  // World-space positions (Float64) of every source vertex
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
    // World-space distance along the (unit) world view direction
    const dist = scratch.tmp.copy(scratch.hitWorld).sub(o).dot(viewDir);
    if (travelled + dist >= maxDist) return false;
    let skip = dist <= eps * 0.25;
    if (!skip && hit.face && hit.face.normal) {
      scratch.worldNormal.copy(hit.face.normal).transformDirection(ctx.mesh.matrixWorld);
      if (Math.abs(scratch.worldNormal.dot(viewDir)) < 0.02) skip = true; // grazing face
    }
    if (!skip && clip && clip.distanceToPoint(scratch.hitWorld) < -1e-6) skip = true; // cut away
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

/**
 * Four-view layout: ASME third-angle (Top above Front, Right right of Front) or
 * ISO first-angle (Top below Front, Right left of Front).
 * @param {'first'|'third'} projection
 */
export function buildViewsSpec(projection, center, size, unitMeta) {
  const third = projection === 'third';
  const fmt = (/** @type {number} */ mm) => `${(mm * unitMeta.factor).toFixed(unitMeta.decimals)} ${unitMeta.label}`;
  const frontPos = third ? { cx: 260, cy: 575 } : { cx: 590, cy: 225 };
  const topPos = third ? { cx: 260, cy: 220 } : { cx: 590, cy: 575 };
  const rightPos = third ? { cx: 615, cy: 575 } : { cx: 230, cy: 225 };
  const isoPos = third ? { cx: 615, cy: 220 } : { cx: 230, cy: 575 };
  return [
    { id: 'top', title: 'TOP VIEW (X-Z)', ...topPos, w: 330, h: 280, dimXLabel: fmt(size.x), dimYLabel: fmt(size.z), hasDimensions: true,
      viewDir: new THREE.Vector3(0, 1, 0), proj: (p) => ({ x: p.x - center.x, y: p.z - center.z }) },
    { id: 'front', title: 'FRONT VIEW (X-Y)', ...frontPos, w: 330, h: 280, dimXLabel: fmt(size.x), dimYLabel: fmt(size.y), hasDimensions: true,
      viewDir: new THREE.Vector3(0, 0, 1), proj: (p) => ({ x: p.x - center.x, y: -(p.y - center.y) }) },
    { id: 'right', title: third ? 'RIGHT SIDE VIEW (Z-Y)' : 'RIGHT VIEW (Z-Y)', ...rightPos, w: 330, h: 280, dimXLabel: fmt(size.z), dimYLabel: fmt(size.y), hasDimensions: true,
      viewDir: new THREE.Vector3(1, 0, 0), proj: (p) => ({ x: -(p.z - center.z), y: -(p.y - center.y) }) },
    { id: 'iso', title: 'ISOMETRIC (3D)', ...isoPos, w: 340, h: 280, dimXLabel: '', dimYLabel: '', hasDimensions: false,
      viewDir: new THREE.Vector3(1, 1, 1).normalize(),
      proj: (p) => {
        const dx = p.x - center.x, dy = p.y - center.y, dz = p.z - center.z;
        return { x: (dx - dz) * INV_SQRT2, y: (dx + dz - 2.0 * dy) * INV_SQRT6 };
      } }
  ];
}

/**
 * ISO 128-30 projection symbols (drawn in a 40x28 box).
 *  First angle: truncated cone seen from the side on the LEFT (wide base LEFT, narrow top RIGHT,
 *  trapezoid) followed by the two concentric circles on the RIGHT.
 *  Third angle: circles on the left, cone on the right with its narrow end facing the circles.
 * @param {boolean} third
 */
export function buildProjectionSymbolSvg(third) {
  if (third) {
    return `<g id="projection-symbol-third" transform="translate(330, 8)" stroke="#0f172a" stroke-width="1" fill="none">
      <circle cx="10" cy="14" r="3.5"/>
      <circle cx="10" cy="14" r="6.5"/>
      <line x1="0" y1="14" x2="20" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="10" y1="4" x2="10" y2="24" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <polygon points="22,10.5 34,7.5 34,20.5 22,17.5"/>
      <line x1="20" y1="14" x2="38" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`;
  }
  return `<g id="projection-symbol-first" transform="translate(330, 8)" stroke="#0f172a" stroke-width="1" fill="none">
      <polygon points="2,7.5 14,10.5 14,17.5 2,20.5"/>
      <line x1="0" y1="14" x2="18" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <circle cx="28" cy="14" r="3.5"/>
      <circle cx="28" cy="14" r="6.5"/>
      <line x1="18" y1="14" x2="38" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="28" y1="4" x2="28" y2="24" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`;
}

/**
 * Core HLR + SVG assembly.
 * @param {BodyContext[]} bodyContexts
 * @param {Record<string, any>} meta { projection, showHiddenLines, unitMeta, sectionPlane, partName, totalMassText, materialText, dateStr }
 * @returns {string|null}
 */
export function assembleBlueprintSvg(bodyContexts, meta) {
  meta = meta || {};
  const projection = meta.projection === 'third' ? 'third' : 'first';
  const isThird = projection === 'third';
  const showHidden = meta.showHiddenLines !== false;
  const unitMeta = meta.unitMeta || { id: 'mm', label: 'mm', fullName: 'MILLIMETERS', factor: 1, decimals: 2 };
  const clip = normalizeSectionPlane(meta.sectionPlane);

  const totalBox = new THREE.Box3();
  for (const c of bodyContexts) totalBox.union(new THREE.Box3().setFromObject(c.mesh));
  if (totalBox.isEmpty()) return null;
  const center = totalBox.getCenter(new THREE.Vector3());
  const size = totalBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 1.0);
  const isoSpan = Math.max((size.x + size.z) * INV_SQRT2, (size.x + size.z + 2.0 * size.y) * INV_SQRT6, maxDim);
  const hlrEps = Math.max(maxDim * 0.002, 1e-3);
  const hlrMaxDist = maxDim * 10;

  const maxViewSpanMm = 205 / PX_PER_MM;
  const scaleInfo = determineStandardScale(maxViewSpanMm / Math.max(isoSpan, 1e-3));
  const viewScale = scaleInfo.val * PX_PER_MM;
  const scaleStr = scaleInfo.str;

  const views = buildViewsSpec(projection, center, size, unitMeta);
  const scratch = {
    worldOrigin: new THREE.Vector3(), curOrigin: new THREE.Vector3(), hitWorld: new THREE.Vector3(), tmp: new THREE.Vector3(),
    localRay: new THREE.Ray(), localDir: new THREE.Vector3(), worldNormal: new THREE.Vector3(), samplePt: new THREE.Vector3()
  };

  const W = SVG_WIDTH, H = SVG_HEIGHT;
  const svg = [];
  svg.push(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" data-paper="A3" data-px-per-mm="${PX_PER_MM.toFixed(6)}" data-scale="${escapeXml(scaleStr)}" data-scale-ratio="${scaleInfo.val}" data-projection="${projection}"${clip ? ' data-section="true"' : ''} style="background:#ffffff; font-family:'Segoe UI',Roboto,-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">
  <defs>
    <marker id="arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 10 2 L 0 5 L 10 8 z" fill="#0f172a"/></marker>
    <marker id="arrow-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 2 L 10 5 L 0 8 z" fill="#0f172a"/></marker>
  </defs>
  <rect width="${W}" height="${H}" fill="#ffffff" />
  <rect x="20" y="20" width="${W - 40}" height="${H - 40}" fill="none" stroke="#0f172a" stroke-width="2.4" />
  <rect x="25" y="25" width="${W - 50}" height="${H - 50}" fill="none" stroke="#475569" stroke-width="0.8" />
  <g font-size="9" font-weight="700" fill="#64748b" text-anchor="middle" dominant-baseline="middle">
    <text x="145" y="22.5">1</text><text x="350" y="22.5">2</text><text x="555" y="22.5">3</text><text x="760" y="22.5">4</text><text x="965" y="22.5">5</text><text x="1145" y="22.5">6</text>
    <text x="145" y="${H - 22.5}">1</text><text x="350" y="${H - 22.5}">2</text><text x="555" y="${H - 22.5}">3</text><text x="760" y="${H - 22.5}">4</text><text x="965" y="${H - 22.5}">5</text><text x="1145" y="${H - 22.5}">6</text>
    <text x="22.5" y="125">A</text><text x="22.5" y="325">B</text><text x="22.5" y="525">C</text><text x="22.5" y="725">D</text>
    <text x="${W - 22.5}" y="125">A</text><text x="${W - 22.5}" y="325">B</text><text x="${W - 22.5}" y="525">C</text><text x="${W - 22.5}" y="725">D</text>
  </g>
  <line x1="${W / 2}" y1="15" x2="${W / 2}" y2="35" stroke="#0f172a" stroke-width="1.5" />
  <line x1="${W / 2}" y1="${H - 35}" x2="${W / 2}" y2="${H - 15}" stroke="#0f172a" stroke-width="1.5" />
  <line x1="15" y1="${H / 2}" x2="35" y2="${H / 2}" stroke="#0f172a" stroke-width="1.5" />
  <line x1="${W - 35}" y1="${H / 2}" x2="${W - 15}" y2="${H / 2}" stroke="#0f172a" stroke-width="1.5" />
`);

  const seg = (/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c, /** @type {number} */ d) =>
    `      <line x1="${a.toFixed(1)}" y1="${b.toFixed(1)}" x2="${c.toFixed(1)}" y2="${d.toFixed(1)}" />\n`;

  for (const v of views) {
    let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
    const visibleParts = [], hiddenParts = [];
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
      const split = splitEdgeByVisibility(edge[0], edge[1], len2D, v.viewDir, bodyContexts, hlrEps, hlrMaxDist, scratch, clip);
      const dx = x2 - x1, dy = y2 - y1;
      for (const [tA, tB] of split.visible) {
        if (Math.hypot(dx * (tB - tA), dy * (tB - tA)) < 0.05) continue;
        visibleParts.push(seg(x1 + dx * tA, y1 + dy * tA, x1 + dx * tB, y1 + dy * tB));
      }
      if (showHidden) {
        for (const [tA, tB] of split.hidden) {
          if (Math.hypot(dx * (tB - tA), dy * (tB - tA)) < 0.05) continue;
          hiddenParts.push(seg(x1 + dx * tA, y1 + dy * tA, x1 + dx * tB, y1 + dy * tB));
        }
      }
    }

    const hasGeom = isFinite(minPx) && isFinite(maxPx) && minPx < maxPx;
    const midX = hasGeom ? (minPx + maxPx) / 2 : v.cx;
    const midY = hasGeom ? (minPy + maxPy) / 2 : v.cy;
    const clX = hasGeom ? Math.max((maxPx - minPx) / 2 + 22, 42) : 70;
    const clY = hasGeom ? Math.max((maxPy - minPy) / 2 + 22, 42) : 70;

    svg.push(`
  <g id="view-${v.id}" data-cx="${v.cx}" data-cy="${v.cy}">
    <text x="${v.cx}" y="${v.cy - 140}" font-size="11" font-weight="700" fill="#0f172a" text-anchor="middle" letter-spacing="1">${escapeXml(v.title)}</text>
    <text x="${v.cx}" y="${v.cy - 127}" font-size="9" font-weight="600" fill="#64748b" text-anchor="middle">SCALE ${escapeXml(scaleStr)}</text>
    <g class="bp-centerlines" stroke="#94a3b8" stroke-width="0.75" stroke-dasharray="14,3,3,3">
      <line x1="${(midX - clX).toFixed(1)}" y1="${midY.toFixed(1)}" x2="${(midX + clX).toFixed(1)}" y2="${midY.toFixed(1)}" />
      <line x1="${midX.toFixed(1)}" y1="${(midY - clY).toFixed(1)}" x2="${midX.toFixed(1)}" y2="${(midY + clY).toFixed(1)}" />
    </g>
`);
    if (showHidden && hiddenParts.length > 0) {
      svg.push(`    <g class="bp-hidden-edges" stroke="#94a3b8" stroke-width="0.65" stroke-dasharray="4,3" stroke-linecap="round" stroke-linejoin="round">
${hiddenParts.join('')}    </g>
`);
    }
    svg.push(`    <g class="bp-visible-edges" stroke="#0f172a" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
${visibleParts.join('')}    </g>
`);

    if (v.hasDimensions && hasGeom && maxPx - minPx > 5 && maxPy - minPy > 5) {
      const dimY = Math.min(maxPy + 22, v.cy + 135);
      const dimX = Math.min(maxPx + 24, v.cx + 145);
      const mX = (minPx + maxPx) / 2, mY = (minPy + maxPy) / 2;
      svg.push(`    <g class="dim-callout" stroke="#0f172a" stroke-width="0.9">
      <line x1="${minPx.toFixed(1)}" y1="${(maxPy + 3).toFixed(1)}" x2="${minPx.toFixed(1)}" y2="${(dimY + 6).toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${maxPx.toFixed(1)}" y1="${(maxPy + 3).toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${(dimY + 6).toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${minPx.toFixed(1)}" y1="${dimY.toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${dimY.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(mX - 32).toFixed(1)}" y="${(dimY - 8).toFixed(1)}" width="64" height="15" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.6" rx="2"/>
    <text x="${mX.toFixed(1)}" y="${(dimY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="#0f172a" text-anchor="middle">${escapeXml(v.dimXLabel)}</text>
    <g class="dim-callout" stroke="#0f172a" stroke-width="0.9">
      <line x1="${(maxPx + 3).toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${(dimX + 6).toFixed(1)}" y2="${minPy.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${(maxPx + 3).toFixed(1)}" y1="${maxPy.toFixed(1)}" x2="${(dimX + 6).toFixed(1)}" y2="${maxPy.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${dimX.toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${dimX.toFixed(1)}" y2="${maxPy.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(dimX - 32).toFixed(1)}" y="${(mY - 8).toFixed(1)}" width="64" height="15" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.6" rx="2"/>
    <text x="${dimX.toFixed(1)}" y="${(mY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="#0f172a" text-anchor="middle">${escapeXml(v.dimYLabel)}</text>
`);
    }
    svg.push('  </g>\n');
  }

  const partName = escapeXml(meta.partName || 'CAD Component');
  const massText = escapeXml(meta.totalMassText || '0.000 kg');
  const materialText = escapeXml(meta.materialText || 'Structural Steel / As-Machined');
  const dateStr = escapeXml(meta.dateStr || new Date().toISOString().split('T')[0]);
  const tbW = 390, tbH = 140, tbX = W - 25 - tbW, tbY = H - 25 - tbH;
  const f = (/** @type {number} */ mm) => (mm * unitMeta.factor).toFixed(unitMeta.decimals);
  const boundsText = `${f(size.x)} × ${f(size.y)} × ${f(size.z)} ${unitMeta.label}`;

  svg.push(`
  <g id="iso-title-block" transform="translate(${tbX}, ${tbY})">
    <rect width="${tbW}" height="${tbH}" fill="#f8fafc" stroke="#0f172a" stroke-width="1.8" />
    <line x1="0" y1="36" x2="${tbW}" y2="36" stroke="#0f172a" stroke-width="1.2" />
    <line x1="0" y1="72" x2="${tbW}" y2="72" stroke="#0f172a" stroke-width="1.2" />
    <line x1="0" y1="106" x2="${tbW}" y2="106" stroke="#0f172a" stroke-width="1.2" />
    <line x1="210" y1="0" x2="210" y2="106" stroke="#0f172a" stroke-width="1.2" />
    <line x1="300" y1="72" x2="300" y2="106" stroke="#0f172a" stroke-width="1.2" />
    <line x1="140" y1="106" x2="140" y2="${tbH}" stroke="#0f172a" stroke-width="1.2" />
    <line x1="260" y1="106" x2="260" y2="${tbH}" stroke="#0f172a" stroke-width="1.2" />
    <text x="12" y="23" font-size="13" font-weight="800" fill="#0f172a" letter-spacing="0.5">QUICKLOOK CAD STUDIO</text>
    <text x="220" y="16" font-size="8.5" font-weight="600" fill="#64748b">DWG NO: STP-DWG-01</text>
    <text x="220" y="28" font-size="8.5" font-weight="600" fill="#64748b">PROJECTION: ${isThird ? '3rd ANGLE' : '1st ANGLE'}</text>
    ${buildProjectionSymbolSvg(isThird)}
    <text x="12" y="50" font-size="8.5" font-weight="700" fill="#64748b">PART TITLE / DESIGNATION:</text>
    <text x="12" y="64" font-size="11" font-weight="700" fill="#0284c7">${partName}</text>
    <text x="220" y="50" font-size="8.5" font-weight="700" fill="#64748b">BOUNDS (X × Y × Z):</text>
    <text x="220" y="64" font-size="10" font-weight="700" fill="#0f172a">${escapeXml(boundsText)}</text>
    <text x="12" y="85" font-size="8.5" font-weight="700" fill="#64748b">MATERIAL / SPECIFICATION:</text>
    <text x="12" y="98" font-size="10" font-weight="700" fill="#0f172a">${materialText}</text>
    <text x="220" y="85" font-size="8.5" font-weight="700" fill="#64748b">EST. MASS:</text>
    <text x="220" y="98" font-size="10" font-weight="700" fill="#0f172a">${massText}</text>
    <text x="310" y="85" font-size="8.5" font-weight="700" fill="#64748b">SCALE:</text>
    <text x="310" y="98" font-size="10" font-weight="700" fill="#0f172a">${escapeXml(scaleStr)}</text>
    <text x="12" y="119" font-size="8.5" font-weight="700" fill="#64748b">DATE / VERSION:</text>
    <text x="12" y="131" font-size="9.5" font-weight="600" fill="#0f172a">${dateStr} / ${escapeXml(TITLE_BLOCK_VERSION)}</text>
    <text x="150" y="119" font-size="8.5" font-weight="700" fill="#64748b">STATUS:</text>
    <text x="150" y="131" font-size="9.5" font-weight="800" fill="#15803d">${clip ? 'SECTIONED CAD' : 'VERIFIED CAD'}</text>
    <text x="270" y="119" font-size="8.5" font-weight="700" fill="#64748b">UNITS:</text>
    <text x="270" y="131" font-size="9.5" font-weight="700" fill="#0f172a">${escapeXml(unitMeta.fullName || 'MILLIMETERS')}</text>
  </g>
</svg>
`);
  return svg.join('');
}

/**
 * Rebuild meshes from a serialized payload ({bodies:[{positions,indices,matrixWorld}], meta}) and generate SVG.
 * @param {{bodies:any[], meta?:Record<string,any>}} payload
 * @returns {string|null}
 */
export function generateBlueprintFromSerialized(payload) {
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
    return assembleBlueprintSvg(ctxs, payload.meta || {});
  } finally {
    for (const g of geoms) g.dispose();
  }
}
