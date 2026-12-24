/**
 * Unified analytic CAD features catalog builder.
 * Groups detected holes/bosses, slots, fillets/rounds, chamfers/countersinks,
 * and spherical features across model bodies with SolidWorks history linkage.
 * Pure ES2022 JS with zero external dependencies.
 */

const DEG_TO_RAD = Math.PI / 180;

/**
 * @typedef {[number, number, number]} Vec3
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'holes',
 *   icon: 'holeFeature' | 'cylinderFeature',
 *   isHole: boolean,
 *   diameterMm: number,
 *   radiusMm: number,
 *   depthMm: number,
 *   center: Vec3,
 *   axis: Vec3,
 *   bodyId: string,
 *   bodyName: string,
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   edgeFeature: any | null
 * }} DetectedHoleInstance
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'holes',
 *   icon: 'holeFeature' | 'cylinderFeature',
 *   isHole: boolean,
 *   diameterMm: number,
 *   radiusMm: number,
 *   depthMm: number,
 *   count: number,
 *   instances: DetectedHoleInstance[],
 *   bodyIds: string[],
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   label: string
 * }} DetectedHoleGroup
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'slots',
 *   icon: 'extrudeCut',
 *   radiusMm: number,
 *   widthMm: number,
 *   pitchMm: number,
 *   overallLengthMm: number,
 *   depthMm: number,
 *   isConcave: boolean,
 *   center: Vec3,
 *   axis: Vec3,
 *   bodyId: string,
 *   bodyIds: string[],
 *   bodyName: string,
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   arcFeatures: any[],
 *   endCenters: [Vec3, Vec3],
 *   count: number,
 *   label: string
 * }} DetectedSlotItem
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'fillets',
 *   icon: 'fillet',
 *   isConcave: boolean,
 *   radiusMm: number,
 *   diameterMm: number,
 *   arcSpanDeg: number,
 *   lengthMm: number,
 *   center: Vec3,
 *   axis: Vec3,
 *   bodyId: string,
 *   bodyName: string,
 *   faceIndex: number | null,
 *   faceIndices: number[],
 *   brepFace: any | null,
 *   arcFeature: any | null
 * }} DetectedFilletInstance
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'fillets',
 *   icon: 'fillet',
 *   isConcave: boolean,
 *   radiusMm: number,
 *   diameterMm: number,
 *   arcSpanDeg: number,
 *   count: number,
 *   instances: DetectedFilletInstance[],
 *   bodyIds: string[],
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   label: string
 * }} DetectedFilletGroup
 */

/**
 * @typedef {'planar_chamfer' | 'hole_chamfer_45' | 'countersink' | 'shaft_chamfer_45' | 'taper'} ChamferSubKind
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'chamfers',
 *   icon: 'chamfer' | 'holeWizard',
 *   subKind: ChamferSubKind,
 *   isSymmetric45: boolean,
 *   isHole: boolean,
 *   sizeMm: number,
 *   leg1Mm: number,
 *   leg2Mm: number,
 *   bevelWidthMm: number,
 *   stripLengthMm: number,
 *   angleDeg: number,
 *   chamferLegMm: number,
 *   includedAngleDeg: number,
 *   halfAngleDeg: number,
 *   radiusMaxMm: number,
 *   radiusMinMm: number,
 *   diameterMaxMm: number,
 *   diameterMinMm: number,
 *   heightMm: number,
 *   center: Vec3,
 *   normal: Vec3 | null,
 *   apex: Vec3 | null,
 *   axis: Vec3 | null,
 *   bodyId: string,
 *   bodyName: string,
 *   faceIndex: number,
 *   faceIndices: number[],
 *   brepFace: any
 * }} DetectedChamferInstance
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'chamfers',
 *   icon: 'chamfer' | 'holeWizard',
 *   subKind: ChamferSubKind,
 *   isSymmetric45: boolean,
 *   isHole: boolean,
 *   sizeMm: number,
 *   leg1Mm: number,
 *   leg2Mm: number,
 *   bevelWidthMm: number,
 *   angleDeg: number,
 *   chamferLegMm: number,
 *   includedAngleDeg: number,
 *   halfAngleDeg: number,
 *   radiusMaxMm: number,
 *   radiusMinMm: number,
 *   diameterMaxMm: number,
 *   diameterMinMm: number,
 *   heightMm: number,
 *   count: number,
 *   instances: DetectedChamferInstance[],
 *   bodyIds: string[],
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   label: string
 * }} DetectedChamferGroup
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'spheres',
 *   icon: 'fillet',
 *   isConcave: boolean,
 *   radiusMm: number,
 *   diameterMm: number,
 *   center: Vec3,
 *   bodyId: string,
 *   bodyName: string,
 *   faceIndex: number,
 *   faceIndices: number[],
 *   brepFace: any
 * }} DetectedSphereInstance
 */

/**
 * @typedef {{
 *   id: string,
 *   category: 'spheres',
 *   icon: 'fillet',
 *   isConcave: boolean,
 *   radiusMm: number,
 *   diameterMm: number,
 *   count: number,
 *   instances: DetectedSphereInstance[],
 *   bodyIds: string[],
 *   faceIndices: number[],
 *   brepFaces: any[],
 *   label: string
 * }} DetectedSphereGroup
 */

/**
 * @typedef {{
 *   totalCount: number,
 *   categories: {
 *     holes: DetectedHoleGroup[],
 *     slots: DetectedSlotItem[],
 *     fillets: DetectedFilletGroup[],
 *     chamfers: DetectedChamferGroup[],
 *     spheres: DetectedSphereGroup[]
 *   },
 *   allItemsById: Map<string, any>
 * }} DetectedFeaturesCatalog
 */

/**
 * @typedef {'holes' | 'slots' | 'fillets' | 'chamfers' | 'spheres'} FeatureCategoryKey
 */

/**
 * @typedef {{
 *   interactive: boolean,
 *   mode: 'ref_plane' | 'ref_origin' | 'category_link' | 'history_only',
 *   target?: 'front' | 'top' | 'right' | 'origin',
 *   category?: FeatureCategoryKey,
 *   count?: number,
 *   reason?: string
 * }} SwNodeInteractivity
 */

/**
 * @typedef {{
 *   elements: ArrayLike<number>,
 *   scale: number
 * }} BodyTransform
 */

/**
 * @typedef {{
 *   bodyId: string,
 *   bodyName: string,
 *   sourceKind: 'face' | 'edge',
 *   faceIndex: number,
 *   edgeIndex: number,
 *   radiusMm: number,
 *   depthMm: number,
 *   arcSpanDeg: number,
 *   isConcave: boolean,
 *   center: Vec3,
 *   axis: Vec3,
 *   brepFace: any | null,
 *   arcFeature: any | null
 * }} SlotEndCandidate
 */

/**
 * Normalize tiny floating-point values near zero so -0.0 never leaks into UI or coordinates.
 * @param {number} n
 * @returns {number}
 */
export function cleanZero(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return 0;
  return Math.abs(num) < 1e-6 ? 0 : num;
}

/**
 * Clean a 3D vector array so every component is finite and free of -0.0.
 * @param {ArrayLike<number> | null | undefined} v
 * @param {Vec3} [fallback]
 * @returns {Vec3}
 */
function cleanVec3(v, fallback = [0, 0, 0]) {
  if (!v || v.length < 3) return [cleanZero(fallback[0]), cleanZero(fallback[1]), cleanZero(fallback[2])];
  return [cleanZero(v[0]), cleanZero(v[1]), cleanZero(v[2])];
}

/**
 * @param {Vec3} a
 * @param {Vec3} b
 * @returns {number}
 */
function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/**
 * @param {Vec3} a
 * @param {Vec3} b
 * @returns {Vec3}
 */
function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

/**
 * Euclidean 3D distance between two vectors.
 * @param {Vec3} a
 * @param {Vec3} b
 * @returns {number}
 */
function dist3(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * Normalize a 3D vector, returning fallback if degenerate.
 * @param {ArrayLike<number> | null | undefined} v
 * @param {Vec3} [fallback]
 * @returns {Vec3}
 */
function normalizeVec3(v, fallback = [0, 0, 1]) {
  const x = v && v.length >= 3 ? Number(v[0]) : NaN;
  const y = v && v.length >= 3 ? Number(v[1]) : NaN;
  const z = v && v.length >= 3 ? Number(v[2]) : NaN;
  const len = Math.hypot(x, y, z);
  if (!Number.isFinite(len) || len < 1e-9) {
    return [cleanZero(fallback[0]), cleanZero(fallback[1]), cleanZero(fallback[2])];
  }
  return [cleanZero(x / len), cleanZero(y / len), cleanZero(z / len)];
}

/**
 * Compute perpendicular distance from point `p` to infinite line (`linePt`, unit `lineDir`).
 * @param {Vec3} p
 * @param {Vec3} linePt
 * @param {Vec3} lineDir
 * @returns {number}
 */
function pointToAxisDistance(p, linePt, lineDir) {
  const d = sub3(p, linePt);
  const proj = dot3(d, lineDir);
  const px = d[0] - proj * lineDir[0];
  const py = d[1] - proj * lineDir[1];
  const pz = d[2] - proj * lineDir[2];
  return Math.hypot(px, py, pz);
}

/**
 * Compute perpendicular distance between two points projected onto the plane normal to `axis`.
 * @param {Vec3} a
 * @param {Vec3} b
 * @param {Vec3} axis
 * @returns {number}
 */
function projectedDist2D(a, b, axis) {
  return pointToAxisDistance(a, b, axis);
}

/**
 * Extract an optional column-major 4x4 transform and uniform scale from a body.
 * Returns null for identity or missing matrices.
 * @param {any} body
 * @returns {BodyTransform | null}
 */
function getBodyTransform(body) {
  if (!body) return null;
  if (body.mesh && typeof body.mesh.updateMatrixWorld === 'function') {
    body.mesh.updateMatrixWorld(true);
  }
  const elements = body.mesh?.matrixWorld?.elements
    || body.worldMatrix?.elements
    || (Array.isArray(body.worldMatrix) && body.worldMatrix.length >= 16 ? body.worldMatrix : null);
  if (!elements || elements.length < 16) return null;

  const isIdentity =
    Math.abs(elements[0] - 1) < 1e-9 && Math.abs(elements[5] - 1) < 1e-9 &&
    Math.abs(elements[10] - 1) < 1e-9 && Math.abs(elements[15] - 1) < 1e-9 &&
    Math.abs(elements[1]) < 1e-9 && Math.abs(elements[2]) < 1e-9 && Math.abs(elements[3]) < 1e-9 &&
    Math.abs(elements[4]) < 1e-9 && Math.abs(elements[6]) < 1e-9 && Math.abs(elements[7]) < 1e-9 &&
    Math.abs(elements[8]) < 1e-9 && Math.abs(elements[9]) < 1e-9 && Math.abs(elements[11]) < 1e-9 &&
    Math.abs(elements[12]) < 1e-9 && Math.abs(elements[13]) < 1e-9 && Math.abs(elements[14]) < 1e-9;
  if (isIdentity) return null;

  const sx = Math.hypot(elements[0], elements[1], elements[2]);
  const sy = Math.hypot(elements[4], elements[5], elements[6]);
  const sz = Math.hypot(elements[8], elements[9], elements[10]);
  const avg = (sx + sy + sz) / 3;
  const scale = Number.isFinite(avg) && avg > 1e-6 ? avg : 1;
  return { elements, scale };
}

/**
 * Transform a 3D point by an optional column-major 4x4 matrix.
 * @param {ArrayLike<number> | null | undefined} pt
 * @param {BodyTransform | null} xform
 * @returns {Vec3}
 */
function transformPoint(pt, xform) {
  const p = cleanVec3(pt);
  if (!xform) return p;
  const m = xform.elements;
  return [
    cleanZero(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]),
    cleanZero(m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]),
    cleanZero(m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14])
  ];
}

/**
 * Transform a 3D direction vector by an optional column-major 4x4 matrix and normalize.
 * @param {ArrayLike<number> | null | undefined} dir
 * @param {BodyTransform | null} xform
 * @param {Vec3} [fallback]
 * @returns {Vec3}
 */
function transformDir(dir, xform, fallback = [0, 0, 1]) {
  if (!xform) return normalizeVec3(dir, fallback);
  const d = cleanVec3(dir, fallback);
  const m = xform.elements;
  return normalizeVec3([
    m[0] * d[0] + m[4] * d[1] + m[8] * d[2],
    m[1] * d[0] + m[5] * d[1] + m[9] * d[2],
    m[2] * d[0] + m[6] * d[1] + m[10] * d[2]
  ], fallback);
}

/**
 * Normalize modelBodies input (Array, Map, single body object, or dictionary object) to an array.
 * @param {any} modelBodies
 * @returns {any[]}
 */
function normalizeBodiesInput(modelBodies) {
  if (!modelBodies) return [];
  if (Array.isArray(modelBodies)) return modelBodies;
  if (modelBodies instanceof Map) return Array.from(modelBodies.values());
  if (typeof modelBodies === 'object') {
    if (
      Array.isArray(modelBodies.brepFaces) ||
      Array.isArray(modelBodies.edgeFeatures) ||
      modelBodies.data ||
      modelBodies.mesh
    ) {
      return [modelBodies];
    }
    return Object.values(modelBodies);
  }
  return [];
}

/**
 * Append unique string values into target array.
 * @param {string[]} target
 * @param {string} val
 */
function pushUniqueString(target, val) {
  if (!target.includes(val)) target.push(val);
}

/**
 * Sum feature instance counts in a catalog category array.
 * @param {any[] | undefined} list
 * @returns {number}
 */
function countCategoryItems(list) {
  if (!Array.isArray(list) || list.length === 0) return 0;
  let total = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item) continue;
    const c = Number(item.count);
    total += Number.isFinite(c) && c > 0 ? Math.floor(c) : 1;
  }
  return total;
}

/**
 * Format a concise, unit-aware, emoji-free, em-dash-free engineering label for a feature or group.
 * @param {any} item
 * @param {string} [unitId='mm']
 * @param {((valueMm: number, unit?: string) => number) | undefined} [convertFromMmFn]
 * @returns {string}
 */
export function formatDetectedFeatureSummary(item, unitId = 'mm', convertFromMmFn = undefined) {
  if (!item || typeof item !== 'object') return '';
  const u = (typeof unitId === 'string' && unitId.trim().length > 0) ? unitId.trim() : 'mm';
  const convert = typeof convertFromMmFn === 'function'
    ? /** @param {number} v */ (v) => cleanZero(convertFromMmFn(v, u))
    : /** @param {number} v */ (v) => cleanZero(v);

  /** @param {any} v */
  const fmtLen = (v) => convert(Number(v) || 0).toFixed(2);
  /** @param {any} v */
  const fmtAng = (v) => cleanZero(Number(v) || 0).toFixed(1);
  const count = Number(item.count) > 1 ? Math.floor(Number(item.count)) : 1;
  const countSuffix = count > 1 ? ` \u00D7${count}` : '';

  switch (item.category) {
    case 'holes': {
      const kindLabel = item.isHole !== false ? 'Hole' : 'Boss';
      return `\u00D8 ${fmtLen(item.diameterMm)} ${u} ${kindLabel}${countSuffix}`;
    }
    case 'slots': {
      return `R ${fmtLen(item.radiusMm)} ${u} \u00B7 Pitch ${fmtLen(item.pitchMm)} \u00B7 L ${fmtLen(item.overallLengthMm)} ${u}`;
    }
    case 'fillets': {
      const kindLabel = item.isConcave ? 'Fillet' : 'Round';
      const span = Number(item.arcSpanDeg);
      const spanPart = Number.isFinite(span) && span > 0 ? ` (${Math.round(cleanZero(span))}\u00B0)` : '';
      return `R ${fmtLen(item.radiusMm)} ${u} ${kindLabel}${spanPart}${countSuffix}`;
    }
    case 'chamfers': {
      if (item.subKind === 'planar_chamfer') {
        if (item.isSymmetric45) {
          return `C ${fmtLen(item.sizeMm)} ${u} x 45\u00B0${countSuffix}`;
        }
        return `${fmtLen(item.leg1Mm)} x ${fmtLen(item.leg2Mm)} ${u} (${fmtAng(item.angleDeg)}\u00B0)${countSuffix}`;
      }
      if (item.subKind === 'countersink') {
        return `${fmtAng(item.includedAngleDeg)}\u00B0 CSK \u00D8${fmtLen(item.diameterMaxMm)} / \u00D8${fmtLen(item.diameterMinMm)} ${u}${countSuffix}`;
      }
      if (item.subKind === 'hole_chamfer_45') {
        return `C ${fmtLen(item.chamferLegMm)} ${u} x 45\u00B0 Hole${countSuffix}`;
      }
      if (item.subKind === 'shaft_chamfer_45') {
        return `C ${fmtLen(item.chamferLegMm)} ${u} x 45\u00B0 Shaft${countSuffix}`;
      }
      return `${fmtAng(item.includedAngleDeg)}\u00B0 Taper \u00D8${fmtLen(item.diameterMaxMm)} / \u00D8${fmtLen(item.diameterMinMm)} ${u}${countSuffix}`;
    }
    case 'spheres': {
      const kindLabel = item.isConcave ? 'Ball Fillet' : 'Sphere';
      return `R ${fmtLen(item.radiusMm)} ${u} ${kindLabel}${countSuffix}`;
    }
    default:
      return '';
  }
}

/**
 * Map a SolidWorks history tree node kind/name to a detected feature catalog category.
 * @param {string | null | undefined} swKind
 * @param {string | null | undefined} [swName='']
 * @returns {FeatureCategoryKey | null}
 */
export function matchSwHistoryKindToFeatureCategory(swKind, swName = '') {
  const kind = typeof swKind === 'string' ? swKind.trim() : '';
  const name = typeof swName === 'string' ? swName.trim() : '';

  if (kind === 'fillet') return 'fillets';
  if (kind === 'chamfer') return 'chamfers';
  if (kind === 'holeWizard') return 'holes';
  if (kind === 'extrudeCut' && /slot/i.test(name)) return 'slots';
  return null;
}

/**
 * Determine whether a SolidWorks feature tree node can be interactively linked to
 * a canonical reference datum or a detected analytic feature category.
 * @param {any} node
 * @param {DetectedFeaturesCatalog | null | undefined} catalog
 * @returns {SwNodeInteractivity}
 */
export function isSwNodeDirectlyInteractive(node, catalog) {
  if (!node || typeof node !== 'object') {
    return { interactive: false, mode: 'history_only', reason: 'invalid_node' };
  }

  const kind = typeof node.kind === 'string'
    ? node.kind.trim()
    : (typeof node.swKind === 'string' ? node.swKind.trim() : '');
  const name = typeof node.name === 'string' ? node.name.trim() : '';
  const lower = name.toLowerCase();

  if (lower === 'front plane' || (kind === 'plane' && lower === 'front')) {
    return { interactive: true, mode: 'ref_plane', target: 'front' };
  }
  if (lower === 'top plane' || (kind === 'plane' && lower === 'top')) {
    return { interactive: true, mode: 'ref_plane', target: 'top' };
  }
  if (lower === 'right plane' || (kind === 'plane' && lower === 'right')) {
    return { interactive: true, mode: 'ref_plane', target: 'right' };
  }
  if (kind === 'origin' || lower === 'origin') {
    return { interactive: true, mode: 'ref_origin', target: 'origin' };
  }

  if (node.suppressed === true) {
    return { interactive: false, mode: 'history_only', reason: 'suppressed' };
  }

  const matched = matchSwHistoryKindToFeatureCategory(kind, name);
  if (!matched) {
    const reason = kind === 'sketch'
      ? 'sketch_only'
      : (kind.startsWith('mate') ? 'mate_only' : 'unmapped_history_node');
    return { interactive: false, mode: 'history_only', reason };
  }

  const categories = catalog?.categories;
  const count = countCategoryItems(categories?.[matched]);
  if (count > 0) {
    return { interactive: true, mode: 'category_link', category: matched, count };
  }

  if (kind === 'holeWizard' && Array.isArray(categories?.chamfers)) {
    let cskCount = 0;
    for (let i = 0; i < categories.chamfers.length; i++) {
      const ch = categories.chamfers[i];
      if (!ch) continue;
      if (ch.subKind === 'countersink' || ch.subKind === 'hole_chamfer_45') {
        const c = Number(ch.count);
        cskCount += Number.isFinite(c) && c > 0 ? Math.floor(c) : 1;
      }
    }
    if (cskCount > 0) {
      return { interactive: true, mode: 'category_link', category: 'chamfers', count: cskCount };
    }
  }

  return { interactive: false, mode: 'history_only', reason: 'no_detected_features' };
}

/**
 * Check whether an edge feature arc lies directly on a partial or full cylindrical face.
 * @param {Vec3} arcCenter
 * @param {Vec3} arcAxis
 * @param {number} arcRadius
 * @param {Vec3} cylCenter
 * @param {Vec3} cylAxis
 * @param {number} cylRadius
 * @param {number} cylDepth
 * @returns {boolean}
 */
function isArcOnCylinderFace(arcCenter, arcAxis, arcRadius, cylCenter, cylAxis, cylRadius, cylDepth) {
  if (Math.abs(dot3(arcAxis, cylAxis)) < 0.985) return false;
  const rTol = Math.max(0.05, 0.03 * cylRadius);
  if (Math.abs(arcRadius - cylRadius) > rTol) return false;
  const axisDist = pointToAxisDistance(arcCenter, cylCenter, cylAxis);
  if (axisDist > Math.max(0.2, 0.1 * cylRadius)) return false;
  if (cylDepth > 0) {
    const axialDist = Math.abs(dot3(sub3(arcCenter, cylCenter), cylAxis));
    const maxAxial = cylDepth * 0.6 + Math.max(0.5, 0.25 * cylRadius);
    if (axialDist > maxAxial) return false;
  }
  return true;
}

/**
 * Pair 180-degree slot end candidates belonging to the same body and deduplicate stacked rims.
 * @param {SlotEndCandidate[]} candidates
 * @param {Array<{ radiusMm: number, pitchMm: number, depthMm: number, isConcave: boolean, center: Vec3, originCenter: Vec3, axis: Vec3, bodyId: string, bodyName: string, faceIndices: number[], brepFaces: any[], arcFeatures: any[], endCenters: [Vec3, Vec3], minProj: number, maxProj: number }>} slotAccum
 * @param {Set<number>} consumedFaces
 * @param {Set<number>} consumedEdges
 */
function pairSlotEndCandidates(candidates, slotAccum, consumedFaces, consumedEdges) {
  if (candidates.length < 2) return;

  /** @type {Array<{ i: number, j: number, pitchMm: number, rDiff: number, concavityMismatch: number, mid: Vec3, axis: Vec3, avgR: number, depthMm: number, isConcave: boolean }>} */
  const pairScores = [];

  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    if (a.sourceKind === 'face' && consumedFaces.has(a.faceIndex)) continue;
    if (a.sourceKind === 'edge' && consumedEdges.has(a.edgeIndex)) continue;

    for (let j = i + 1; j < candidates.length; j++) {
      const b = candidates[j];
      if (b.sourceKind === 'face' && consumedFaces.has(b.faceIndex)) continue;
      if (b.sourceKind === 'edge' && consumedEdges.has(b.edgeIndex)) continue;

      const rRef = 0.5 * (a.radiusMm + b.radiusMm);
      const rDiff = Math.abs(a.radiusMm - b.radiusMm);
      if (rDiff > Math.max(0.05, 0.025 * rRef)) continue;

      if (Math.abs(dot3(a.axis, b.axis)) < 0.985) continue;

      const axis = a.axis;
      const diff = sub3(b.center, a.center);
      const axialOffset = Math.abs(dot3(diff, axis));
      if (axialOffset > Math.max(0.5, 0.25 * rRef)) continue;

      const pitchMm = projectedDist2D(b.center, a.center, axis);
      if (pitchMm <= 0.2 * rRef || pitchMm > 50 * rRef) continue;

      /** @type {Vec3} */
      const mid = cleanVec3([
        0.5 * (a.center[0] + b.center[0]),
        0.5 * (a.center[1] + b.center[1]),
        0.5 * (a.center[2] + b.center[2])
      ]);

      pairScores.push({
        i,
        j,
        pitchMm,
        rDiff,
        concavityMismatch: a.isConcave === b.isConcave ? 0 : 1,
        mid,
        axis,
        avgR: rRef,
        depthMm: Math.max(a.depthMm, b.depthMm),
        isConcave: a.isConcave || b.isConcave
      });
    }
  }

  pairScores.sort((p, q) => {
    if (p.concavityMismatch !== q.concavityMismatch) return p.concavityMismatch - q.concavityMismatch;
    if (Math.abs(p.rDiff - q.rDiff) > 1e-4) return p.rDiff - q.rDiff;
    return p.pitchMm - q.pitchMm;
  });

  const usedIdx = new Set();
  for (let k = 0; k < pairScores.length; k++) {
    const ps = pairScores[k];
    if (usedIdx.has(ps.i) || usedIdx.has(ps.j)) continue;
    const a = candidates[ps.i];
    const b = candidates[ps.j];
    if (a.sourceKind === 'face' && consumedFaces.has(a.faceIndex)) continue;
    if (a.sourceKind === 'edge' && consumedEdges.has(a.edgeIndex)) continue;
    if (b.sourceKind === 'face' && consumedFaces.has(b.faceIndex)) continue;
    if (b.sourceKind === 'edge' && consumedEdges.has(b.edgeIndex)) continue;

    usedIdx.add(ps.i);
    usedIdx.add(ps.j);
    if (a.sourceKind === 'face') consumedFaces.add(a.faceIndex);
    else consumedEdges.add(a.edgeIndex);
    if (b.sourceKind === 'face') consumedFaces.add(b.faceIndex);
    else consumedEdges.add(b.edgeIndex);

    /** @type {number[]} */
    const pairFaceIndices = [];
    /** @type {any[]} */
    const pairBrepFaces = [];
    /** @type {any[]} */
    const pairArcs = [];
    if (a.sourceKind === 'face') {
      pairFaceIndices.push(a.faceIndex);
      if (a.brepFace) pairBrepFaces.push(a.brepFace);
    } else if (a.arcFeature) {
      pairArcs.push(a.arcFeature);
    }
    if (b.sourceKind === 'face') {
      pairFaceIndices.push(b.faceIndex);
      if (b.brepFace) pairBrepFaces.push(b.brepFace);
    } else if (b.arcFeature) {
      pairArcs.push(b.arcFeature);
    }

    // Merge top/bottom rim pairs belonging to the same through-slot.
    let merged = false;
    for (let s = 0; s < slotAccum.length; s++) {
      const existing = slotAccum[s];
      if (existing.bodyId !== a.bodyId) continue;
      if (Math.abs(dot3(existing.axis, ps.axis)) < 0.985) continue;
      const rMax = Math.max(existing.radiusMm, ps.avgR);
      if (Math.abs(existing.radiusMm - ps.avgR) > Math.max(0.05, 0.025 * rMax)) continue;

      const centerTol = Math.max(0.25, 0.15 * existing.radiusMm);
      const directMatch =
        projectedDist2D(a.center, existing.endCenters[0], existing.axis) <= centerTol &&
        projectedDist2D(b.center, existing.endCenters[1], existing.axis) <= centerTol;
      const swappedMatch =
        projectedDist2D(a.center, existing.endCenters[1], existing.axis) <= centerTol &&
        projectedDist2D(b.center, existing.endCenters[0], existing.axis) <= centerTol;
      if (!directMatch && !swappedMatch) continue;

      const relProj = dot3(sub3(ps.mid, existing.originCenter), existing.axis);
      if (relProj < existing.minProj) existing.minProj = relProj;
      if (relProj > existing.maxProj) existing.maxProj = relProj;
      existing.depthMm = Math.max(existing.depthMm, ps.depthMm, existing.maxProj - existing.minProj);
      existing.isConcave = existing.isConcave || ps.isConcave;

      const midProj = 0.5 * (existing.minProj + existing.maxProj);
      existing.center = cleanVec3([
        existing.originCenter[0] + existing.axis[0] * midProj,
        existing.originCenter[1] + existing.axis[1] * midProj,
        existing.originCenter[2] + existing.axis[2] * midProj
      ]);

      for (let f = 0; f < pairFaceIndices.length; f++) {
        if (!existing.faceIndices.includes(pairFaceIndices[f])) {
          existing.faceIndices.push(pairFaceIndices[f]);
        }
      }
      for (let f = 0; f < pairBrepFaces.length; f++) {
        existing.brepFaces.push(pairBrepFaces[f]);
      }
      for (let f = 0; f < pairArcs.length; f++) {
        existing.arcFeatures.push(pairArcs[f]);
      }
      merged = true;
      break;
    }

    if (!merged) {
      slotAccum.push({
        radiusMm: cleanZero(ps.avgR),
        pitchMm: cleanZero(ps.pitchMm),
        depthMm: cleanZero(ps.depthMm),
        isConcave: ps.isConcave,
        center: ps.mid,
        originCenter: ps.mid,
        axis: ps.axis,
        bodyId: a.bodyId,
        bodyName: a.bodyName,
        faceIndices: pairFaceIndices,
        brepFaces: pairBrepFaces,
        arcFeatures: pairArcs,
        endCenters: [a.center, b.center],
        minProj: 0,
        maxProj: 0
      });
    }
  }
}

/**
 * Build the unified analytic CAD features catalog from model bodies.
 * @param {any} modelBodies Array, Map, dictionary, or single body object.
 * @param {{ unitId?: string, convertFromMmFn?: (valueMm: number, unit?: string) => number }} [options={}]
 * @returns {DetectedFeaturesCatalog}
 */
export function buildDetectedFeaturesCatalog(modelBodies, options = {}) {
  const bodies = normalizeBodiesInput(modelBodies);
  const unitId = options && typeof options.unitId === 'string' ? options.unitId : 'mm';
  const convertFromMmFn = options && typeof options.convertFromMmFn === 'function'
    ? options.convertFromMmFn
    : undefined;

  /** @type {DetectedHoleInstance[]} */
  const rawHoles = [];
  /** @type {Array<{ radiusMm: number, pitchMm: number, depthMm: number, isConcave: boolean, center: Vec3, originCenter: Vec3, axis: Vec3, bodyId: string, bodyName: string, faceIndices: number[], brepFaces: any[], arcFeatures: any[], endCenters: [Vec3, Vec3], minProj: number, maxProj: number }>} */
  const rawSlots = [];
  /** @type {DetectedFilletInstance[]} */
  const rawFillets = [];
  /** @type {DetectedChamferInstance[]} */
  const rawChamfers = [];
  /** @type {DetectedSphereInstance[]} */
  const rawSpheres = [];

  for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
    const body = bodies[bIdx];
    if (!body || typeof body !== 'object') continue;

    const bodyId = (body.id !== undefined && body.id !== null && String(body.id).length > 0)
      ? String(body.id)
      : (body.name ? String(body.name) : `body-${bIdx + 1}`);
    const bodyName = body.name ? String(body.name) : `Body ${bIdx + 1}`;
    const xform = getBodyTransform(body);
    const scale = xform ? xform.scale : 1;

    const faces = Array.isArray(body.data?.brepFaces)
      ? body.data.brepFaces
      : (Array.isArray(body.mesh?.userData?.brepFaces)
        ? body.mesh.userData.brepFaces
        : (Array.isArray(body.brepFaces) ? body.brepFaces : []));

    const edgeFeatures = Array.isArray(body.data?.edgeFeatures)
      ? body.data.edgeFeatures
      : (Array.isArray(body.mesh?.userData?.edgeFeatures)
        ? body.mesh.userData.edgeFeatures
        : (Array.isArray(body.edgeFeatures) ? body.edgeFeatures : []));

    /** @type {Set<number>} */
    const consumedFaces = new Set();
    /** @type {Set<number>} */
    const consumedEdges = new Set();
    /** @type {DetectedHoleInstance[]} */
    const bodyFullCylinders = [];
    /** @type {SlotEndCandidate[]} */
    const slotFaceCandidates = [];
    /** @type {SlotEndCandidate[]} */
    const slotEdgeCandidates = [];
    /** @type {Array<{ center: Vec3, axis: Vec3, radiusMm: number, depthMm: number }>} */
    const consumedSlotCylinders = [];

    // Pass 1: B-Rep analytic faces (full cylinders, slot-end candidates, chamfers, cones, spheres).
    for (let f = 0; f < faces.length; f++) {
      const bf = faces[f];
      if (!bf || typeof bf !== 'object') continue;

      if (bf.surfaceType === 'cylinder' && bf.cylinder) {
        const cyl = bf.cylinder;
        const rawR = Number(cyl.radius) > 0
          ? Number(cyl.radius)
          : (Number(cyl.diameter) > 0 ? Number(cyl.diameter) * 0.5 : 0);
        if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;

        const rawD = Number(cyl.diameter) > 0 ? Number(cyl.diameter) : rawR * 2;
        const radiusMm = cleanZero(rawR * scale);
        const diameterMm = cleanZero(rawD * scale);
        const depthMm = cleanZero(Math.max(0, (Number(cyl.depth) || 0) * scale));
        const arcSpanDeg = cyl.arcSpanDeg !== undefined ? Number(cyl.arcSpanDeg) : undefined;
        const isFullCircle = arcSpanDeg !== undefined
          ? (cyl.isFullCircle !== false && arcSpanDeg >= 300)
          : (cyl.isFullCircle === true);
        const center = transformPoint(cyl.center, xform);
        const axis = transformDir(cyl.axis, xform);

        if (isFullCircle) {
          const isHole = cyl.isHole !== false;
          /** @type {DetectedHoleInstance} */
          const holeInst = {
            id: `hole-${rawHoles.length + 1}`,
            category: 'holes',
            icon: isHole ? 'holeFeature' : 'cylinderFeature',
            isHole,
            diameterMm,
            radiusMm,
            depthMm,
            center,
            axis,
            bodyId,
            bodyName,
            faceIndices: [f],
            brepFaces: [bf],
            edgeFeature: null
          };
          rawHoles.push(holeInst);
          bodyFullCylinders.push(holeInst);
          consumedFaces.add(f);
        } else if (arcSpanDeg !== undefined && arcSpanDeg >= 165 && arcSpanDeg <= 195) {
          slotFaceCandidates.push({
            bodyId,
            bodyName,
            sourceKind: 'face',
            faceIndex: f,
            edgeIndex: -1,
            radiusMm,
            depthMm,
            arcSpanDeg: cleanZero(arcSpanDeg),
            isConcave: Boolean(cyl.isHole),
            center,
            axis,
            brepFace: bf,
            arcFeature: null
          });
        }
        continue;
      }

      if (bf.surfaceType === 'plane' && bf.chamfer) {
        const ch = bf.chamfer;
        const isSymmetric45 = Boolean(ch.isSymmetric45);
        const rawLeg1 = Number(ch.leg1) || 0;
        const rawLeg2 = Number(ch.leg2) || 0;
        const rawSize = (ch.size !== undefined && Number.isFinite(Number(ch.size)))
          ? Number(ch.size)
          : (isSymmetric45 ? (rawLeg1 + rawLeg2) * 0.5 : rawLeg1);
        const leg1Mm = cleanZero(rawLeg1 * scale);
        const leg2Mm = cleanZero(rawLeg2 * scale);
        const sizeMm = cleanZero(rawSize * scale);
        const bevelWidthMm = cleanZero((Number(ch.bevelWidth) || 0) * scale);
        const stripLengthMm = cleanZero((Number(ch.stripLength) || 0) * scale);
        const angleDeg = cleanZero(Number(ch.angleDeg) || (isSymmetric45 ? 45 : 0));
        const center = transformPoint(ch.center || bf.centroid, xform);
        const normal = transformDir(bf.normal, xform);

        rawChamfers.push({
          id: `chamfer-${rawChamfers.length + 1}`,
          category: 'chamfers',
          icon: 'chamfer',
          subKind: 'planar_chamfer',
          isSymmetric45,
          isHole: false,
          sizeMm,
          leg1Mm,
          leg2Mm,
          bevelWidthMm,
          stripLengthMm,
          angleDeg,
          chamferLegMm: sizeMm,
          includedAngleDeg: cleanZero(angleDeg * 2),
          halfAngleDeg: angleDeg,
          radiusMaxMm: 0,
          radiusMinMm: 0,
          diameterMaxMm: 0,
          diameterMinMm: 0,
          heightMm: 0,
          center,
          normal,
          apex: null,
          axis: null,
          bodyId,
          bodyName,
          faceIndex: f,
          faceIndices: [f],
          brepFace: bf
        });
        consumedFaces.add(f);
        continue;
      }

      if (bf.surfaceType === 'cone' && bf.cone) {
        const cone = bf.cone;
        const rawHalf = Number(cone.halfAngleDeg) || 0;
        const halfAngleDeg = cleanZero(rawHalf);
        const includedAngleDeg = cleanZero(rawHalf * 2);
        const radiusMaxMm = cleanZero((Number(cone.radiusMax) || 0) * scale);
        const radiusMinMm = cleanZero((Number(cone.radiusMin) || 0) * scale);
        const diameterMaxMm = cleanZero(radiusMaxMm * 2);
        const diameterMinMm = cleanZero(radiusMinMm * 2);
        const heightMm = cleanZero((Number(cone.height) || 0) * scale);
        const chamferLegMm = cleanZero(Math.max(0, radiusMaxMm - radiusMinMm));
        const isHole = Boolean(cone.isHole);
        const isChamfer45 = Math.abs(halfAngleDeg - 45) <= 1.5 && radiusMaxMm > 0 && heightMm <= radiusMaxMm * 0.65;
        const isCountersink = Boolean(isHole && includedAngleDeg >= 55 && includedAngleDeg <= 135);
        /** @type {ChamferSubKind} */
        const subKind = isCountersink
          ? (isChamfer45 ? 'hole_chamfer_45' : 'countersink')
          : (isChamfer45 ? 'shaft_chamfer_45' : 'taper');

        const apex = transformPoint(cone.apex, xform);
        const axis = transformDir(cone.axis, xform);
        /** @type {Vec3} */
        let center;
        if (Array.isArray(cone.center) && cone.center.length >= 3) {
          center = transformPoint(cone.center, xform);
        } else {
          const tanHalf = Math.tan(rawHalf * DEG_TO_RAD);
          const midDist = (Number.isFinite(tanHalf) && Math.abs(tanHalf) > 1e-6)
            ? (radiusMinMm + radiusMaxMm) / (2 * Math.abs(tanHalf))
            : heightMm * 0.5;
          center = cleanVec3([
            apex[0] + axis[0] * midDist,
            apex[1] + axis[1] * midDist,
            apex[2] + axis[2] * midDist
          ]);
        }

        rawChamfers.push({
          id: `chamfer-${rawChamfers.length + 1}`,
          category: 'chamfers',
          icon: subKind === 'countersink' ? 'holeWizard' : 'chamfer',
          subKind,
          isSymmetric45: isChamfer45,
          isHole,
          sizeMm: chamferLegMm,
          leg1Mm: chamferLegMm,
          leg2Mm: heightMm,
          bevelWidthMm: cleanZero(Math.hypot(chamferLegMm, heightMm)),
          stripLengthMm: 0,
          angleDeg: halfAngleDeg,
          chamferLegMm,
          includedAngleDeg,
          halfAngleDeg,
          radiusMaxMm,
          radiusMinMm,
          diameterMaxMm,
          diameterMinMm,
          heightMm,
          center,
          normal: null,
          apex,
          axis,
          bodyId,
          bodyName,
          faceIndex: f,
          faceIndices: [f],
          brepFace: bf
        });
        consumedFaces.add(f);
        continue;
      }

      if (bf.surfaceType === 'sphere' && bf.sphere) {
        const sph = bf.sphere;
        const rawR = Number(sph.radius) > 0
          ? Number(sph.radius)
          : (Number(sph.diameter) > 0 ? Number(sph.diameter) * 0.5 : 0);
        if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;
        const rawD = Number(sph.diameter) > 0 ? Number(sph.diameter) : rawR * 2;
        const radiusMm = cleanZero(rawR * scale);
        const diameterMm = cleanZero(rawD * scale);
        const center = transformPoint(sph.center, xform);

        rawSpheres.push({
          id: `sphere-${rawSpheres.length + 1}`,
          category: 'spheres',
          icon: 'fillet',
          isConcave: Boolean(sph.isConcave),
          radiusMm,
          diameterMm,
          center,
          bodyId,
          bodyName,
          faceIndex: f,
          faceIndices: [f],
          brepFace: bf
        });
        consumedFaces.add(f);
      }
    }

    // Pass 2: Pair slot-end cylindrical faces first so their rim arc edges are suppressed cleanly.
    pairSlotEndCandidates(slotFaceCandidates, rawSlots, consumedFaces, consumedEdges);
    for (let k = 0; k < slotFaceCandidates.length; k++) {
      const c = slotFaceCandidates[k];
      if (consumedFaces.has(c.faceIndex)) {
        consumedSlotCylinders.push({
          center: c.center,
          axis: c.axis,
          radiusMm: c.radiusMm,
          depthMm: c.depthMm
        });
      }
    }

    // Pass 3: Fallback full circle edges and slot-end arc candidates.
    for (let e = 0; e < edgeFeatures.length; e++) {
      const feat = edgeFeatures[e];
      if (!feat || typeof feat !== 'object') continue;

      if (feat.type === 'circle' && feat.isFullCircle !== false && feat.isClosed !== false) {
        const arcSpan = feat.arcSpanDeg !== undefined ? Number(feat.arcSpanDeg) : undefined;
        if (arcSpan !== undefined && arcSpan < 300) continue;
        const rawR = Number(feat.radius) > 0
          ? Number(feat.radius)
          : (Number(feat.diameter) > 0 ? Number(feat.diameter) * 0.5 : 0);
        if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;
        const rawD = Number(feat.diameter) > 0 ? Number(feat.diameter) : rawR * 2;
        const radiusMm = cleanZero(rawR * scale);
        const diameterMm = cleanZero(rawD * scale);
        const center = transformPoint(feat.center, xform);
        const axis = transformDir(feat.normal || feat.axis, xform);

        let matchedFace = false;
        for (let h = 0; h < bodyFullCylinders.length; h++) {
          const cyl = bodyFullCylinders[h];
          if (isArcOnCylinderFace(center, axis, radiusMm, cyl.center, cyl.axis, cyl.radiusMm, cyl.depthMm)) {
            matchedFace = true;
            break;
          }
        }
        if (matchedFace) {
          consumedEdges.add(e);
          continue;
        }

        const isHole = feat.isHole !== false;
        rawHoles.push({
          id: `hole-${rawHoles.length + 1}`,
          category: 'holes',
          icon: isHole ? 'holeFeature' : 'cylinderFeature',
          isHole,
          diameterMm,
          radiusMm,
          depthMm: 0,
          center,
          axis,
          bodyId,
          bodyName,
          faceIndices: [],
          brepFaces: [],
          edgeFeature: feat
        });
        consumedEdges.add(e);
        continue;
      }

      if (feat.type === 'arc') {
        const arcSpanDeg = Number(feat.arcSpanDeg) || 0;
        const rawR = Number(feat.radius) > 0
          ? Number(feat.radius)
          : (Number(feat.diameter) > 0 ? Number(feat.diameter) * 0.5 : 0);
        if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;
        const radiusMm = cleanZero(rawR * scale);
        const center = transformPoint(feat.center, xform);
        const axis = transformDir(feat.normal || feat.axis, xform);

        // Suppress rim arcs belonging to already-paired slot wall faces.
        let onSlotFace = false;
        for (let s = 0; s < consumedSlotCylinders.length; s++) {
          const sc = consumedSlotCylinders[s];
          if (isArcOnCylinderFace(center, axis, radiusMm, sc.center, sc.axis, sc.radiusMm, sc.depthMm)) {
            onSlotFace = true;
            break;
          }
        }
        if (onSlotFace) {
          consumedEdges.add(e);
          continue;
        }

        if (feat.isSlotEnd === true || (arcSpanDeg >= 165 && arcSpanDeg <= 195)) {
          slotEdgeCandidates.push({
            bodyId,
            bodyName,
            sourceKind: 'edge',
            faceIndex: -1,
            edgeIndex: e,
            radiusMm,
            depthMm: 0,
            arcSpanDeg: cleanZero(arcSpanDeg),
            isConcave: Boolean(feat.isConcave || feat.isHole),
            center,
            axis,
            brepFace: null,
            arcFeature: feat
          });
        }
      }
    }

    // Pass 4: Pair unconsumed slot-end arc edges.
    pairSlotEndCandidates(slotEdgeCandidates, rawSlots, consumedFaces, consumedEdges);

    // Pass 5: Collect remaining unconsumed partial cylindrical fillet faces.
    /** @type {Array<{ center: Vec3, axis: Vec3, radiusMm: number, depthMm: number }>} */
    const bodyFilletFaces = [];
    for (let f = 0; f < faces.length; f++) {
      if (consumedFaces.has(f)) continue;
      const bf = faces[f];
      if (!bf || bf.surfaceType !== 'cylinder' || !bf.cylinder) continue;
      const cyl = bf.cylinder;
      const rawSpan = cyl.arcSpanDeg !== undefined ? Number(cyl.arcSpanDeg) : undefined;
      const isFull = rawSpan !== undefined
        ? (cyl.isFullCircle !== false && rawSpan >= 300)
        : (cyl.isFullCircle === true);
      if (isFull) continue;
      const arcSpanDeg = rawSpan !== undefined && Number.isFinite(rawSpan) ? rawSpan : 0;
      if (arcSpanDeg < 25) continue;

      const rawR = Number(cyl.radius) > 0
        ? Number(cyl.radius)
        : (Number(cyl.diameter) > 0 ? Number(cyl.diameter) * 0.5 : 0);
      if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;

      const radiusMm = cleanZero(rawR * scale);
      const diameterMm = cleanZero((Number(cyl.diameter) > 0 ? Number(cyl.diameter) : rawR * 2) * scale);
      const depthMm = cleanZero(Math.max(0, (Number(cyl.depth) || 0) * scale));
      const center = transformPoint(cyl.center, xform);
      const axis = transformDir(cyl.axis, xform);

      rawFillets.push({
        id: `fillet-${rawFillets.length + 1}`,
        category: 'fillets',
        icon: 'fillet',
        isConcave: Boolean(cyl.isHole),
        radiusMm,
        diameterMm,
        arcSpanDeg: cleanZero(arcSpanDeg),
        lengthMm: depthMm,
        center,
        axis,
        bodyId,
        bodyName,
        faceIndex: f,
        faceIndices: [f],
        brepFace: bf,
        arcFeature: null
      });
      bodyFilletFaces.push({ center, axis, radiusMm, depthMm });
      consumedFaces.add(f);
    }

    // Pass 6: Collect remaining unconsumed arc edges, skipping rims on fillet faces.
    for (let e = 0; e < edgeFeatures.length; e++) {
      if (consumedEdges.has(e)) continue;
      const feat = edgeFeatures[e];
      if (!feat || feat.type !== 'arc') continue;
      const arcSpanDeg = Number(feat.arcSpanDeg) || 0;
      if (arcSpanDeg < 25 || arcSpanDeg >= 300) continue;

      const rawR = Number(feat.radius) > 0
        ? Number(feat.radius)
        : (Number(feat.diameter) > 0 ? Number(feat.diameter) * 0.5 : 0);
      if (!Number.isFinite(rawR) || rawR <= 1e-4) continue;

      const radiusMm = cleanZero(rawR * scale);
      const diameterMm = cleanZero((Number(feat.diameter) > 0 ? Number(feat.diameter) : rawR * 2) * scale);
      const center = transformPoint(feat.center, xform);
      const axis = transformDir(feat.normal || feat.axis, xform);

      let onFilletFace = false;
      for (let k = 0; k < bodyFilletFaces.length; k++) {
        const ff = bodyFilletFaces[k];
        if (isArcOnCylinderFace(center, axis, radiusMm, ff.center, ff.axis, ff.radiusMm, ff.depthMm)) {
          onFilletFace = true;
          break;
        }
      }
      if (onFilletFace) {
        consumedEdges.add(e);
        continue;
      }

      rawFillets.push({
        id: `fillet-${rawFillets.length + 1}`,
        category: 'fillets',
        icon: 'fillet',
        isConcave: Boolean(feat.isConcave || feat.isHole),
        radiusMm,
        diameterMm,
        arcSpanDeg: cleanZero(arcSpanDeg),
        lengthMm: cleanZero((Number(feat.arcLength) || 0) * scale),
        center,
        axis,
        bodyId,
        bodyName,
        faceIndex: null,
        faceIndices: [],
        brepFace: null,
        arcFeature: feat
      });
      consumedEdges.add(e);
    }
  }

  // Spatial 3D-coincident deduplication across overlapping assembly bodies
  // (collapses identical holes/slots/fillets/chamfers/spheres occupying the exact same 3D space
  //  while preserving distinct stacked coaxial holes in separate plates).
  /** @type {DetectedHoleInstance[]} */
  const dedupedHoles = [];
  for (let i = 0; i < rawHoles.length; i++) {
    const cand = rawHoles[i];
    let dupIdx = -1;
    for (let k = 0; k < dedupedHoles.length; k++) {
      const ex = dedupedHoles[k];
      if (ex.isHole !== cand.isHole) continue;
      const refD = Math.max(ex.diameterMm, cand.diameterMm);
      if (Math.abs(ex.diameterMm - cand.diameterMm) > Math.max(0.08, 0.015 * refD)) continue;
      if (Math.abs(dot3(ex.axis, cand.axis)) < 0.985) continue;
      if (dist3(ex.center, cand.center) > Math.max(0.25, 0.05 * refD)) continue;
      const refDepth = Math.max(ex.depthMm, cand.depthMm, 1);
      if (Math.abs(ex.depthMm - cand.depthMm) > Math.max(0.25, 0.05 * refDepth)) continue;
      dupIdx = k;
      break;
    }
    if (dupIdx < 0) {
      dedupedHoles.push(cand);
    } else if (dedupedHoles[dupIdx].brepFaces.length === 0 && cand.brepFaces.length > 0) {
      dedupedHoles[dupIdx] = cand;
    }
  }
  for (let i = 0; i < dedupedHoles.length; i++) {
    dedupedHoles[i].id = `hole-${i + 1}`;
  }

  /** @type {typeof rawSlots} */
  const dedupedSlots = [];
  for (let i = 0; i < rawSlots.length; i++) {
    const cand = rawSlots[i];
    let isDup = false;
    for (let k = 0; k < dedupedSlots.length; k++) {
      const ex = dedupedSlots[k];
      if (ex.isConcave !== cand.isConcave) continue;
      const refR = Math.max(ex.radiusMm, cand.radiusMm);
      if (Math.abs(ex.radiusMm - cand.radiusMm) > Math.max(0.08, 0.02 * refR)) continue;
      if (Math.abs(ex.pitchMm - cand.pitchMm) > Math.max(0.15, 0.02 * Math.max(ex.pitchMm, cand.pitchMm))) continue;
      if (Math.abs(dot3(ex.axis, cand.axis)) < 0.985) continue;
      if (dist3(ex.center, cand.center) > Math.max(0.25, 0.05 * refR)) continue;
      if (Math.abs(ex.depthMm - cand.depthMm) > Math.max(0.25, 0.05 * Math.max(ex.depthMm, cand.depthMm, 1))) continue;
      isDup = true;
      break;
    }
    if (!isDup) dedupedSlots.push(cand);
  }

  /** @type {DetectedFilletInstance[]} */
  const dedupedFillets = [];
  for (let i = 0; i < rawFillets.length; i++) {
    const cand = rawFillets[i];
    let dupIdx = -1;
    for (let k = 0; k < dedupedFillets.length; k++) {
      const ex = dedupedFillets[k];
      if (ex.isConcave !== cand.isConcave) continue;
      const refR = Math.max(ex.radiusMm, cand.radiusMm);
      if (Math.abs(ex.radiusMm - cand.radiusMm) > Math.max(0.08, 0.02 * refR)) continue;
      if (Math.abs(dot3(ex.axis, cand.axis)) < 0.985) continue;
      if (dist3(ex.center, cand.center) > Math.max(0.25, 0.05 * refR)) continue;
      if (Math.abs(ex.lengthMm - cand.lengthMm) > Math.max(0.25, 0.05 * Math.max(ex.lengthMm, cand.lengthMm, 1))) continue;
      dupIdx = k;
      break;
    }
    if (dupIdx < 0) {
      dedupedFillets.push(cand);
    } else if (!dedupedFillets[dupIdx].brepFace && cand.brepFace) {
      dedupedFillets[dupIdx] = cand;
    }
  }
  for (let i = 0; i < dedupedFillets.length; i++) {
    dedupedFillets[i].id = `fillet-${i + 1}`;
  }

  /** @type {DetectedChamferInstance[]} */
  const dedupedChamfers = [];
  for (let i = 0; i < rawChamfers.length; i++) {
    const cand = rawChamfers[i];
    let isDup = false;
    for (let k = 0; k < dedupedChamfers.length; k++) {
      const ex = dedupedChamfers[k];
      if (ex.subKind !== cand.subKind) continue;
      if (dist3(ex.center, cand.center) > 0.25) continue;
      if (Math.abs(ex.sizeMm - cand.sizeMm) > 0.08) continue;
      if (Math.abs(ex.chamferLegMm - cand.chamferLegMm) > 0.08) continue;
      isDup = true;
      break;
    }
    if (!isDup) dedupedChamfers.push(cand);
  }
  for (let i = 0; i < dedupedChamfers.length; i++) {
    dedupedChamfers[i].id = `chamfer-${i + 1}`;
  }

  /** @type {DetectedSphereInstance[]} */
  const dedupedSpheres = [];
  for (let i = 0; i < rawSpheres.length; i++) {
    const cand = rawSpheres[i];
    let isDup = false;
    for (let k = 0; k < dedupedSpheres.length; k++) {
      const ex = dedupedSpheres[k];
      if (ex.isConcave !== cand.isConcave) continue;
      const refR = Math.max(ex.radiusMm, cand.radiusMm);
      if (Math.abs(ex.radiusMm - cand.radiusMm) > Math.max(0.08, 0.02 * refR)) continue;
      if (dist3(ex.center, cand.center) > Math.max(0.25, 0.05 * refR)) continue;
      isDup = true;
      break;
    }
    if (!isDup) dedupedSpheres.push(cand);
  }
  for (let i = 0; i < dedupedSpheres.length; i++) {
    dedupedSpheres[i].id = `sphere-${i + 1}`;
  }

  /** @type {Map<string, any>} */
  const allItemsById = new Map();

  // Group holes & bosses by (isHole, diameterMm within max(0.05, 0.01 * D)).
  /** @type {DetectedHoleGroup[]} */
  const holeGroups = [];
  for (let i = 0; i < dedupedHoles.length; i++) {
    const inst = dedupedHoles[i];
    /** @type {DetectedHoleGroup | null} */
    let target = null;
    for (let g = 0; g < holeGroups.length; g++) {
      const grp = holeGroups[g];
      if (grp.isHole !== inst.isHole) continue;
      if (Math.abs(grp.diameterMm - inst.diameterMm) <= Math.max(0.05, 0.01 * grp.diameterMm)) {
        target = grp;
        break;
      }
    }
    if (!target) {
      target = {
        id: `hole-group-${holeGroups.length + 1}`,
        category: 'holes',
        icon: inst.isHole ? 'holeFeature' : 'cylinderFeature',
        isHole: inst.isHole,
        diameterMm: inst.diameterMm,
        radiusMm: inst.radiusMm,
        depthMm: inst.depthMm,
        count: 0,
        instances: [],
        bodyIds: [],
        faceIndices: [],
        brepFaces: [],
        label: ''
      };
      holeGroups.push(target);
    }
    target.instances.push(inst);
    target.count = target.instances.length;
    target.depthMm = Math.max(target.depthMm, inst.depthMm);
    pushUniqueString(target.bodyIds, inst.bodyId);
    for (let f = 0; f < inst.faceIndices.length; f++) {
      target.faceIndices.push(inst.faceIndices[f]);
    }
    for (let f = 0; f < inst.brepFaces.length; f++) {
      target.brepFaces.push(inst.brepFaces[f]);
    }
  }
  holeGroups.sort((a, b) => {
    if (a.isHole !== b.isHole) return a.isHole ? -1 : 1;
    return b.diameterMm - a.diameterMm;
  });
  for (let g = 0; g < holeGroups.length; g++) {
    const grp = holeGroups[g];
    grp.id = `hole-group-${g + 1}`;
    grp.label = formatDetectedFeatureSummary(grp, unitId, convertFromMmFn);
    allItemsById.set(grp.id, grp);
    for (let i = 0; i < grp.instances.length; i++) {
      allItemsById.set(grp.instances[i].id, grp.instances[i]);
    }
  }

  // Finalize slots.
  /** @type {DetectedSlotItem[]} */
  const slots = [];
  for (let i = 0; i < dedupedSlots.length; i++) {
    const s = dedupedSlots[i];
    /** @type {DetectedSlotItem} */
    const item = {
      id: `slot-${i + 1}`,
      category: 'slots',
      icon: 'extrudeCut',
      radiusMm: cleanZero(s.radiusMm),
      widthMm: cleanZero(s.radiusMm * 2),
      pitchMm: cleanZero(s.pitchMm),
      overallLengthMm: cleanZero(s.pitchMm + s.radiusMm * 2),
      depthMm: cleanZero(s.depthMm),
      isConcave: s.isConcave,
      center: cleanVec3(s.center),
      axis: cleanVec3(s.axis),
      bodyId: s.bodyId,
      bodyIds: [s.bodyId],
      bodyName: s.bodyName,
      faceIndices: s.faceIndices,
      brepFaces: s.brepFaces,
      arcFeatures: s.arcFeatures,
      endCenters: [cleanVec3(s.endCenters[0]), cleanVec3(s.endCenters[1])],
      count: 1,
      label: ''
    };
    item.label = formatDetectedFeatureSummary(item, unitId, convertFromMmFn);
    slots.push(item);
    allItemsById.set(item.id, item);
  }

  // Group fillets & rounds by (isConcave, radiusMm within max(0.05, 0.02 * R)).
  /** @type {DetectedFilletGroup[]} */
  const filletGroups = [];
  for (let i = 0; i < dedupedFillets.length; i++) {
    const inst = dedupedFillets[i];
    /** @type {DetectedFilletGroup | null} */
    let target = null;
    for (let g = 0; g < filletGroups.length; g++) {
      const grp = filletGroups[g];
      if (grp.isConcave !== inst.isConcave) continue;
      if (Math.abs(grp.radiusMm - inst.radiusMm) <= Math.max(0.05, 0.02 * grp.radiusMm)) {
        target = grp;
        break;
      }
    }
    if (!target) {
      target = {
        id: `fillet-group-${filletGroups.length + 1}`,
        category: 'fillets',
        icon: 'fillet',
        isConcave: inst.isConcave,
        radiusMm: inst.radiusMm,
        diameterMm: inst.diameterMm,
        arcSpanDeg: inst.arcSpanDeg,
        count: 0,
        instances: [],
        bodyIds: [],
        faceIndices: [],
        brepFaces: [],
        label: ''
      };
      filletGroups.push(target);
    }
    target.instances.push(inst);
    target.count = target.instances.length;
    pushUniqueString(target.bodyIds, inst.bodyId);
    for (let f = 0; f < inst.faceIndices.length; f++) {
      target.faceIndices.push(inst.faceIndices[f]);
    }
    if (inst.brepFace) target.brepFaces.push(inst.brepFace);
  }
  filletGroups.sort((a, b) => {
    if (a.isConcave !== b.isConcave) return a.isConcave ? -1 : 1;
    return a.radiusMm - b.radiusMm;
  });
  for (let g = 0; g < filletGroups.length; g++) {
    const grp = filletGroups[g];
    grp.id = `fillet-group-${g + 1}`;
    grp.label = formatDetectedFeatureSummary(grp, unitId, convertFromMmFn);
    allItemsById.set(grp.id, grp);
    for (let i = 0; i < grp.instances.length; i++) {
      allItemsById.set(grp.instances[i].id, grp.instances[i]);
    }
  }

  // Group chamfers & countersinks by subKind and size / angle tolerances (0.08 mm / 1.0 deg).
  /** @type {DetectedChamferGroup[]} */
  const chamferGroups = [];
  for (let i = 0; i < dedupedChamfers.length; i++) {
    const inst = dedupedChamfers[i];
    /** @type {DetectedChamferGroup | null} */
    let target = null;
    for (let g = 0; g < chamferGroups.length; g++) {
      const grp = chamferGroups[g];
      if (grp.subKind !== inst.subKind) continue;
      if (inst.subKind === 'planar_chamfer') {
        if (grp.isSymmetric45 !== inst.isSymmetric45) continue;
        if (Math.abs(grp.sizeMm - inst.sizeMm) > 0.08) continue;
        if (!inst.isSymmetric45 && Math.abs(grp.leg2Mm - inst.leg2Mm) > 0.08) continue;
        if (Math.abs(grp.angleDeg - inst.angleDeg) > 1.0) continue;
      } else {
        if (Math.abs(grp.chamferLegMm - inst.chamferLegMm) > 0.08) continue;
        if (Math.abs(grp.diameterMaxMm - inst.diameterMaxMm) > 0.08) continue;
        if (Math.abs(grp.includedAngleDeg - inst.includedAngleDeg) > 1.0) continue;
      }
      target = grp;
      break;
    }
    if (!target) {
      target = {
        id: `chamfer-group-${chamferGroups.length + 1}`,
        category: 'chamfers',
        icon: inst.icon,
        subKind: inst.subKind,
        isSymmetric45: inst.isSymmetric45,
        isHole: inst.isHole,
        sizeMm: inst.sizeMm,
        leg1Mm: inst.leg1Mm,
        leg2Mm: inst.leg2Mm,
        bevelWidthMm: inst.bevelWidthMm,
        angleDeg: inst.angleDeg,
        chamferLegMm: inst.chamferLegMm,
        includedAngleDeg: inst.includedAngleDeg,
        halfAngleDeg: inst.halfAngleDeg,
        radiusMaxMm: inst.radiusMaxMm,
        radiusMinMm: inst.radiusMinMm,
        diameterMaxMm: inst.diameterMaxMm,
        diameterMinMm: inst.diameterMinMm,
        heightMm: inst.heightMm,
        count: 0,
        instances: [],
        bodyIds: [],
        faceIndices: [],
        brepFaces: [],
        label: ''
      };
      chamferGroups.push(target);
    }
    target.instances.push(inst);
    target.count = target.instances.length;
    pushUniqueString(target.bodyIds, inst.bodyId);
    target.faceIndices.push(inst.faceIndex);
    target.brepFaces.push(inst.brepFace);
  }
  for (let g = 0; g < chamferGroups.length; g++) {
    const grp = chamferGroups[g];
    grp.id = `chamfer-group-${g + 1}`;
    grp.label = formatDetectedFeatureSummary(grp, unitId, convertFromMmFn);
    allItemsById.set(grp.id, grp);
    for (let i = 0; i < grp.instances.length; i++) {
      allItemsById.set(grp.instances[i].id, grp.instances[i]);
    }
  }

  // Group spheres & ball fillets by (isConcave, radiusMm within max(0.05, 0.02 * R)).
  /** @type {DetectedSphereGroup[]} */
  const sphereGroups = [];
  for (let i = 0; i < dedupedSpheres.length; i++) {
    const inst = dedupedSpheres[i];
    /** @type {DetectedSphereGroup | null} */
    let target = null;
    for (let g = 0; g < sphereGroups.length; g++) {
      const grp = sphereGroups[g];
      if (grp.isConcave !== inst.isConcave) continue;
      if (Math.abs(grp.radiusMm - inst.radiusMm) <= Math.max(0.05, 0.02 * grp.radiusMm)) {
        target = grp;
        break;
      }
    }
    if (!target) {
      target = {
        id: `sphere-group-${sphereGroups.length + 1}`,
        category: 'spheres',
        icon: 'fillet',
        isConcave: inst.isConcave,
        radiusMm: inst.radiusMm,
        diameterMm: inst.diameterMm,
        count: 0,
        instances: [],
        bodyIds: [],
        faceIndices: [],
        brepFaces: [],
        label: ''
      };
      sphereGroups.push(target);
    }
    target.instances.push(inst);
    target.count = target.instances.length;
    pushUniqueString(target.bodyIds, inst.bodyId);
    target.faceIndices.push(inst.faceIndex);
    target.brepFaces.push(inst.brepFace);
  }
  sphereGroups.sort((a, b) => {
    if (a.isConcave !== b.isConcave) return a.isConcave ? -1 : 1;
    return a.radiusMm - b.radiusMm;
  });
  for (let g = 0; g < sphereGroups.length; g++) {
    const grp = sphereGroups[g];
    grp.id = `sphere-group-${g + 1}`;
    grp.label = formatDetectedFeatureSummary(grp, unitId, convertFromMmFn);
    allItemsById.set(grp.id, grp);
    for (let i = 0; i < grp.instances.length; i++) {
      allItemsById.set(grp.instances[i].id, grp.instances[i]);
    }
  }

  const totalCount =
    dedupedHoles.length +
    slots.length +
    dedupedFillets.length +
    dedupedChamfers.length +
    dedupedSpheres.length;

  return {
    totalCount,
    categories: {
      holes: holeGroups,
      slots,
      fillets: filletGroups,
      chamfers: chamferGroups,
      spheres: sphereGroups
    },
    allItemsById
  };
}
