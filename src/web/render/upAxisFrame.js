/**
 * QuickLook CAD Studio - Coordinate-Preserving Up-Axis Frame (Three.js 0.187.0)
 *
 * Pure math module (zero DOM dependencies).
 * CRITICAL INVARIANT: NEVER mutates raw CAD geometry vertex coordinates.
 * Aligns viewport cameras, GridHelper, contact shadows, reflectors, and ViewCube
 * smoothly to Y-up, Z-up, X-up, flipped axes, or arbitrary user-picked face normals.
 */

import * as THREE from 'three';

/**
 * @typedef {'Y' | 'Z' | 'X' | '-Y' | '-Z' | '-X'} UpAxisId
 * @typedef {'auto' | 'Y' | 'Z' | 'X'} UpAxisMode
 * @typedef {Object} UpAxisPreset
 * @property {UpAxisId | 'CUSTOM'} id
 * @property {readonly [number, number, number]} up
 * @property {readonly [number, number, number]} floorNormal
 * @property {readonly [number, number, number]} front
 * @property {readonly [number, number, number]} right
 * @property {readonly [number, number, number]} iso
 */

const _va = new THREE.Vector3();
const _vb = new THREE.Vector3();
const _vc = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _cr = new THREE.Vector3();
const _worldY = new THREE.Vector3(0, 1, 0);

/**
 * Freeze a 3-number tuple while preserving exact TypeScript tuple length under checkJs.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {readonly [number, number, number]}
 */
function vec3Tuple(x, y, z) {
  return /** @type {readonly [number, number, number]} */ (Object.freeze([x, y, z]));
}

/**
 * Orthonormal right-handed basis presets for all 6 cardinal up axes.
 * Every preset satisfies right = up x front and right x up = front.
 * @type {Readonly<Record<UpAxisId, UpAxisPreset>>}
 */
export const UP_AXIS_PRESETS = Object.freeze({
  Y: Object.freeze({
    id: /** @type {'Y'} */ ('Y'),
    up: vec3Tuple(0, 1, 0),
    floorNormal: vec3Tuple(0, 1, 0),
    front: vec3Tuple(0, 0, 1),
    right: vec3Tuple(1, 0, 0),
    iso: vec3Tuple(1, 0.85, 1)
  }),
  Z: Object.freeze({
    id: /** @type {'Z'} */ ('Z'),
    up: vec3Tuple(0, 0, 1),
    floorNormal: vec3Tuple(0, 0, 1),
    front: vec3Tuple(0, -1, 0),
    right: vec3Tuple(1, 0, 0),
    iso: vec3Tuple(1, -1, 0.85)
  }),
  X: Object.freeze({
    id: /** @type {'X'} */ ('X'),
    up: vec3Tuple(1, 0, 0),
    floorNormal: vec3Tuple(1, 0, 0),
    front: vec3Tuple(0, 1, 0),
    right: vec3Tuple(0, 0, 1),
    iso: vec3Tuple(0.85, 1, 1)
  }),
  '-Y': Object.freeze({
    id: /** @type {'-Y'} */ ('-Y'),
    up: vec3Tuple(0, -1, 0),
    floorNormal: vec3Tuple(0, -1, 0),
    front: vec3Tuple(0, 0, 1),
    right: vec3Tuple(-1, 0, 0),
    iso: vec3Tuple(-1, -0.85, 1)
  }),
  '-Z': Object.freeze({
    id: /** @type {'-Z'} */ ('-Z'),
    up: vec3Tuple(0, 0, -1),
    floorNormal: vec3Tuple(0, 0, -1),
    front: vec3Tuple(0, -1, 0),
    right: vec3Tuple(-1, 0, 0),
    iso: vec3Tuple(-1, -1, -0.85)
  }),
  '-X': Object.freeze({
    id: /** @type {'-X'} */ ('-X'),
    up: vec3Tuple(-1, 0, 0),
    floorNormal: vec3Tuple(-1, 0, 0),
    front: vec3Tuple(0, 1, 0),
    right: vec3Tuple(0, 0, -1),
    iso: vec3Tuple(-0.85, 1, -1)
  })
});

/**
 * Convert a Vector3, array, or {x,y,z} literal into a fresh THREE.Vector3.
 * @param {THREE.Vector3 | readonly number[] | { x: number, y: number, z: number } | null | undefined} input
 * @returns {THREE.Vector3 | null}
 */
function toVector3(input) {
  if (!input) return null;
  if (input instanceof THREE.Vector3) {
    return Number.isFinite(input.x) && Number.isFinite(input.y) && Number.isFinite(input.z) ? input.clone() : null;
  }
  if (Array.isArray(input) && input.length >= 3) {
    const x = Number(input[0]);
    const y = Number(input[1]);
    const z = Number(input[2]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return new THREE.Vector3(x, y, z);
    }
    return null;
  }
  if (typeof input === 'object' && 'x' in input && 'y' in input && 'z' in input) {
    const x = Number(input.x);
    const y = Number(input.y);
    const z = Number(input.z);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return new THREE.Vector3(x, y, z);
    }
  }
  return null;
}

/**
 * Construct an orthonormal right-handed UpAxisPreset from an arbitrary up vector.
 * @param {THREE.Vector3} rawUp
 * @returns {UpAxisPreset}
 */
export function buildPresetFromUpVector(rawUp) {
  const upVec = rawUp.clone();
  if (upVec.lengthSq() < 1e-10) return UP_AXIS_PRESETS.Y;
  upVec.normalize();

  // Snap to exact canonical preset if aligned within 1e-4
  for (const key of /** @type {UpAxisId[]} */ (['Y', 'Z', 'X', '-Y', '-Z', '-X'])) {
    const p = UP_AXIS_PRESETS[key];
    const dot = upVec.x * p.up[0] + upVec.y * p.up[1] + upVec.z * p.up[2];
    if (dot >= 1 - 1e-5) return p;
  }

  let rightVec;
  let frontVec;
  if (Math.abs(upVec.y) >= 0.9) {
    const refX = new THREE.Vector3(1, 0, 0);
    frontVec = new THREE.Vector3().crossVectors(refX, upVec).normalize();
    rightVec = new THREE.Vector3().crossVectors(upVec, frontVec).normalize();
  } else {
    const refY = new THREE.Vector3(0, 1, 0);
    rightVec = new THREE.Vector3().crossVectors(refY, upVec).normalize();
    frontVec = new THREE.Vector3().crossVectors(rightVec, upVec).normalize();
  }

  const isoVec = rightVec.clone().addScaledVector(upVec, 0.85).add(frontVec);

  return Object.freeze({
    id: /** @type {'CUSTOM'} */ ('CUSTOM'),
    up: vec3Tuple(upVec.x, upVec.y, upVec.z),
    floorNormal: vec3Tuple(upVec.x, upVec.y, upVec.z),
    front: vec3Tuple(frontVec.x, frontVec.y, frontVec.z),
    right: vec3Tuple(rightVec.x, rightVec.y, rightVec.z),
    iso: vec3Tuple(isoVec.x, isoVec.y, isoVec.z)
  });
}

/**
 * Resolve a preset id, preset object, or vector into an UpAxisPreset.
 * @param {string | UpAxisPreset | THREE.Vector3 | null | undefined} spec
 * @returns {UpAxisPreset}
 */
export function resolveUpAxisPreset(spec) {
  if (!spec) return UP_AXIS_PRESETS.Y;
  if (typeof spec === 'string') {
    const normalized = spec.trim().toUpperCase();
    if (normalized === 'Y' || normalized === 'Z' || normalized === 'X' ||
        normalized === '-Y' || normalized === '-Z' || normalized === '-X') {
      return UP_AXIS_PRESETS[/** @type {UpAxisId} */ (normalized)];
    }
    return UP_AXIS_PRESETS.Y;
  }
  if (spec instanceof THREE.Vector3) {
    return buildPresetFromUpVector(spec);
  }
  if (typeof spec === 'object') {
    const anySpec = /** @type {any} */ (spec);
    if (Array.isArray(anySpec.up) && Array.isArray(anySpec.front) && Array.isArray(anySpec.right)) {
      return /** @type {UpAxisPreset} */ (anySpec);
    }
    if (anySpec.id && typeof anySpec.id === 'string' && anySpec.id in UP_AXIS_PRESETS) {
      return UP_AXIS_PRESETS[/** @type {UpAxisId} */ (anySpec.id)];
    }
    const v = toVector3(anySpec.up || anySpec.floorNormal || anySpec);
    if (v) return buildPresetFromUpVector(v);
  }
  return UP_AXIS_PRESETS.Y;
}

/**
 * Normalize a format/metadata axis hint into 'Y' | 'Z' | 'X' | null.
 * @param {unknown} hint
 * @returns {'Y' | 'Z' | 'X' | null}
 */
function normalizeAxisHint(hint) {
  if (typeof hint !== 'string') return null;
  const clean = hint.trim().toUpperCase().replace(/^[+-]/, '');
  if (clean === 'Y' || clean === 'Z' || clean === 'X') return clean;
  return null;
}

/**
 * Extract readable vertex positions, optional index buffer, and optional matrixWorld from a body descriptor.
 * @param {any} body
 */
function extractBodyGeometryView(body) {
  if (!body) return null;
  const mesh = body.isMesh ? body : (body.mesh && body.mesh.isMesh ? body.mesh : null);
  const geom = mesh ? mesh.geometry : (body.isBufferGeometry ? body : body.geometry);
  if (geom && geom.attributes && geom.attributes.position) {
    if (mesh && typeof mesh.updateMatrixWorld === 'function') {
      mesh.updateMatrixWorld(false);
    }
    return {
      posAttr: geom.attributes.position,
      posArray: null,
      indexArray: geom.index ? geom.index.array : null,
      matrixWorld: mesh ? mesh.matrixWorld : null
    };
  }
  if (body.position && body.position.length >= 9) {
    return {
      posAttr: null,
      posArray: body.position,
      indexArray: body.index || null,
      matrixWorld: null
    };
  }
  return null;
}

/**
 * Read vertex i into target Vector3 without mutating source geometry.
 * @param {any} view
 * @param {number} idx
 * @param {THREE.Vector3} out
 */
function readVertex(view, idx, out) {
  if (view.posAttr) {
    out.fromBufferAttribute(view.posAttr, idx);
  } else {
    const off = idx * 3;
    out.set(view.posArray[off], view.posArray[off + 1], view.posArray[off + 2]);
  }
  if (view.matrixWorld) {
    out.applyMatrix4(view.matrixWorld);
  }
}

/**
 * 3-tier deterministic up-axis detector (never mutates raw CAD vertex positions):
 * 1. Format rule: STL / 3MF -> 'Z'; GLB / GLTF -> 'Y'.
 * 2. Metadata rule: inspect meta?.upAxisHint if explicitly provided.
 * 3. Geometric resting-base heuristic: compare coplanar face area touching box.min.z vs box.min.y
 *    plus Z-extrusion flatness ratio.
 *
 * @param {string} [format]
 * @param {any[]} [bodies]
 * @param {{ upAxisHint?: string } | null} [meta]
 * @returns {'Y' | 'Z' | 'X'}
 */
export function detectOptimalUpAxis(format, bodies, meta) {
  const fmt = typeof format === 'string' ? format.trim().toUpperCase() : '';

  // Tier 1: Format specification conventions
  if (fmt === 'STL' || fmt === '3MF') return 'Z';
  if (fmt === 'GLB' || fmt === 'GLTF') return 'Y';

  // Tier 2: Explicit metadata hint (e.g. STEP/SLDPRT/OBJ header metadata)
  const hint = normalizeAxisHint(meta && meta.upAxisHint);
  if (hint) return hint;

  // Tier 3: Geometric resting-base heuristic
  const list = Array.isArray(bodies) ? bodies : [];
  if (list.length === 0) return 'Y';

  const visibleEntries = [];
  const allEntries = [];
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    const view = extractBodyGeometryView(b);
    if (!view) continue;
    allEntries.push(view);
    const hidden = Boolean((b && b.isHidden) || (b && b.mesh && b.mesh.visible === false) || (b && b.visible === false));
    if (!hidden) visibleEntries.push(view);
  }
  const activeEntries = visibleEntries.length > 0 ? visibleEntries : allEntries;
  if (activeEntries.length === 0) return 'Y';

  const box = new THREE.Box3();
  for (let i = 0; i < activeEntries.length; i++) {
    const v = activeEntries[i];
    const count = v.posAttr ? v.posAttr.count : Math.floor(v.posArray.length / 3);
    for (let k = 0; k < count; k++) {
      readVertex(v, k, _va);
      box.expandByPoint(_va);
    }
  }
  if (box.isEmpty()) return 'Y';

  const size = box.getSize(new THREE.Vector3());
  const tolZ = Math.max(size.z * 0.015, 1e-3);
  const tolY = Math.max(size.y * 0.015, 1e-3);

  let areaMinZ = 0;
  let areaMinY = 0;

  for (let i = 0; i < activeEntries.length; i++) {
    const v = activeEntries[i];
    const triCount = v.indexArray
      ? Math.floor(v.indexArray.length / 3)
      : Math.floor((v.posAttr ? v.posAttr.count : Math.floor(v.posArray.length / 3)) / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = v.indexArray ? v.indexArray[t * 3] : t * 3;
      const i1 = v.indexArray ? v.indexArray[t * 3 + 1] : t * 3 + 1;
      const i2 = v.indexArray ? v.indexArray[t * 3 + 2] : t * 3 + 2;

      readVertex(v, i0, _va);
      readVertex(v, i1, _vb);
      readVertex(v, i2, _vc);

      _e1.subVectors(_vb, _va);
      _e2.subVectors(_vc, _va);
      _cr.crossVectors(_e1, _e2);
      const twiceArea = _cr.length();
      if (twiceArea <= 1e-12) continue;

      const area = twiceArea * 0.5;
      const invLen = 1 / twiceArea;
      const nz = Math.abs(_cr.z * invLen);
      const ny = Math.abs(_cr.y * invLen);

      if (nz >= 0.92 && Math.max(_va.z, _vb.z, _vc.z) <= box.min.z + tolZ) {
        areaMinZ += area;
      }
      if (ny >= 0.92 && Math.max(_va.y, _vb.y, _vc.y) <= box.min.y + tolY) {
        areaMinY += area;
      }
    }
  }

  if (areaMinZ > 1e-6 && areaMinZ >= areaMinY * 1.8) {
    return 'Z';
  }
  if (areaMinY > 1e-6 && areaMinY >= areaMinZ * 1.8) {
    return 'Y';
  }

  // Flat extrusion along Z (thin Z vs wide X and Y)
  if (size.x > 0 && size.y > 0 && (size.z <= 1e-4 || (size.x >= size.z * 2.5 && size.y >= size.z * 2.5))) {
    return 'Z';
  }

  return 'Y';
}

/**
 * Compute floor plane position, quaternion, normal, min projection coordinate, and span
 * for any Box3 along an up-axis preset, vector, or custom face plane.
 *
 * @param {THREE.Box3 | null | undefined} box
 * @param {string | UpAxisPreset | THREE.Vector3 | null | undefined} [upAxisSpec='Y']
 * @param {{ normal?: THREE.Vector3 | readonly number[], point?: THREE.Vector3 | readonly number[], isPlane?: boolean, constant?: number } | null} [customFloorPlane=null]
 * @returns {{ position: THREE.Vector3, quaternion: THREE.Quaternion, normal: THREE.Vector3, floorMinCoord: number, span: number }}
 */
export function computeFloorFrameForBox(box, upAxisSpec = 'Y', customFloorPlane = null) {
  const safeBox = (box && !box.isEmpty())
    ? box
    : new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5));

  let normal = null;
  if (customFloorPlane && customFloorPlane.normal) {
    const cn = toVector3(customFloorPlane.normal);
    if (cn && cn.lengthSq() > 1e-10) {
      normal = cn.normalize();
    }
  }
  if (!normal) {
    if (upAxisSpec instanceof THREE.Vector3 && upAxisSpec.lengthSq() > 1e-10) {
      normal = upAxisSpec.clone().normalize();
    } else {
      const preset = resolveUpAxisPreset(upAxisSpec);
      const pv = preset.floorNormal || preset.up;
      normal = new THREE.Vector3(pv[0], pv[1], pv[2]).normalize();
    }
  }

  const center = safeBox.getCenter(new THREE.Vector3());
  const size = safeBox.getSize(new THREE.Vector3());

  let floorMinCoord;
  const customPt = customFloorPlane && customFloorPlane.point ? toVector3(customFloorPlane.point) : null;
  if (customPt) {
    floorMinCoord = customPt.dot(normal);
  } else if (customFloorPlane && customFloorPlane.isPlane && typeof customFloorPlane.constant === 'number') {
    floorMinCoord = -customFloorPlane.constant;
  } else {
    floorMinCoord =
      (normal.x >= 0 ? safeBox.min.x : safeBox.max.x) * normal.x +
      (normal.y >= 0 ? safeBox.min.y : safeBox.max.y) * normal.y +
      (normal.z >= 0 ? safeBox.min.z : safeBox.max.z) * normal.z;
  }

  const position = center.clone().addScaledVector(normal, floorMinCoord - center.dot(normal));
  const quaternion = new THREE.Quaternion().setFromUnitVectors(_worldY, normal);

  const tangentU = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
  const tangentV = new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion);
  const extentU = Math.abs(tangentU.x) * size.x + Math.abs(tangentU.y) * size.y + Math.abs(tangentU.z) * size.z;
  const extentV = Math.abs(tangentV.x) * size.x + Math.abs(tangentV.y) * size.y + Math.abs(tangentV.z) * size.z;
  const span = Math.max(extentU, extentV, 1);

  return { position, quaternion, normal, floorMinCoord, span };
}

/**
 * Create a reactive Up-Axis & Floor Alignment Controller bound to a cadStore instance.
 * @param {any} [store]
 */
export function createUpAxisController(store = null) {
  /** @type {UpAxisMode} */
  let mode = 'auto';
  /** @type {'Y' | 'Z' | 'X'} */
  let autoDetectedAxis = 'Y';
  let flipped = false;
  /** @type {THREE.Vector3 | null} */
  let customFloorNormal = null;
  /** @type {THREE.Vector3 | null} */
  let customFloorPoint = null;

  if (store && typeof store.get === 'function') {
    const initialMode = store.get('upAxisMode');
    if (initialMode === 'auto' || initialMode === 'Y' || initialMode === 'Z' || initialMode === 'X') {
      mode = initialMode;
    }
    const initialEff = normalizeAxisHint(store.get('effectiveUpAxis'));
    if (initialEff) autoDetectedAxis = initialEff;
    flipped = Boolean(store.get('upAxisFlipped'));
  }

  /** @returns {'Y' | 'Z' | 'X'} */
  function getBaseAxis() {
    return mode === 'auto' ? autoDetectedAxis : mode;
  }

  /** @returns {UpAxisId | 'CUSTOM'} */
  function getEffectiveAxisId() {
    if (customFloorNormal) return 'CUSTOM';
    const base = getBaseAxis();
    return /** @type {UpAxisId} */ (flipped ? ('-' + base) : base);
  }

  /** @returns {UpAxisPreset} */
  function getPreset() {
    if (customFloorNormal) {
      const effNormal = flipped ? customFloorNormal.clone().negate() : customFloorNormal.clone();
      return buildPresetFromUpVector(effNormal);
    }
    return UP_AXIS_PRESETS[/** @type {UpAxisId} */ (getEffectiveAxisId())] || UP_AXIS_PRESETS.Y;
  }

  /** @returns {THREE.Vector3} */
  function getEffectiveUpVector() {
    const p = getPreset();
    return new THREE.Vector3(p.up[0], p.up[1], p.up[2]).normalize();
  }

  function getCustomFloorPlane() {
    if (!customFloorNormal) return null;
    return {
      normal: getEffectiveUpVector(),
      point: customFloorPoint ? customFloorPoint.clone() : null
    };
  }

  function getStandardViews() {
    const p = getPreset();
    const up = new THREE.Vector3(p.up[0], p.up[1], p.up[2]).normalize();
    const front = new THREE.Vector3(p.front[0], p.front[1], p.front[2]).normalize();
    const right = new THREE.Vector3(p.right[0], p.right[1], p.right[2]).normalize();
    const iso = new THREE.Vector3(p.iso[0], p.iso[1], p.iso[2]).normalize();
    return {
      iso,
      top: up.clone(),
      bottom: up.clone().negate(),
      front,
      back: front.clone().negate(),
      right,
      left: right.clone().negate(),
      up
    };
  }

  function syncAndEmit() {
    const effectiveAxisId = getEffectiveAxisId();
    const preset = getPreset();
    const up = getEffectiveUpVector();
    const customFloorPlane = getCustomFloorPlane();
    const standardViews = getStandardViews();

    if (store && typeof store.patch === 'function') {
      store.patch({
        upAxisMode: mode,
        effectiveUpAxis: effectiveAxisId,
        upAxisFlipped: flipped
      });
    }
    if (store && typeof store.emit === 'function') {
      store.emit('upAxisChanged', {
        mode,
        effectiveAxisId,
        flipped,
        up,
        preset,
        customFloorPlane,
        standardViews
      });
    }
    return { mode, effectiveAxisId, flipped, up, preset, customFloorPlane, standardViews };
  }

  /**
   * Set explicit up-axis mode ('auto' | 'Y' | 'Z' | 'X', or '-Y'/'-Z'/'-X' shorthand).
   * @param {string} nextMode
   */
  function setMode(nextMode) {
    const raw = typeof nextMode === 'string' ? nextMode.trim().toUpperCase() : 'AUTO';
    customFloorNormal = null;
    customFloorPoint = null;
    if (raw === 'AUTO') {
      mode = 'auto';
    } else if (raw === '-Y' || raw === '-Z' || raw === '-X') {
      mode = /** @type {'Y' | 'Z' | 'X'} */ (raw.slice(1));
      flipped = true;
    } else if (raw === 'Y' || raw === 'Z' || raw === 'X') {
      mode = raw;
      flipped = false;
    } else {
      mode = 'auto';
    }
    return syncAndEmit();
  }

  /** @param {boolean} flag */
  function setFlipped(flag) {
    flipped = Boolean(flag);
    return syncAndEmit();
  }

  function toggleFlip() {
    flipped = !flipped;
    return syncAndEmit();
  }

  /**
   * Run 3-tier auto-detection for a freshly loaded model and emit upAxisChanged.
   * @param {string} [format]
   * @param {any[]} [bodies]
   * @param {{ upAxisHint?: string } | null} [meta]
   */
  function applyAutoForModel(format, bodies, meta) {
    autoDetectedAxis = detectOptimalUpAxis(format, bodies, meta);
    customFloorNormal = null;
    customFloorPoint = null;
    flipped = false;
    return syncAndEmit();
  }

  /**
   * Align the floor plane to an arbitrary face normal (Set Face as Floor).
   * @param {THREE.Vector3 | readonly number[]} worldNormal
   * @param {THREE.Vector3 | readonly number[] | null} [hitPoint=null]
   * @param {{ invert?: boolean }} [opts]
   */
  function alignFaceAsFloor(worldNormal, hitPoint = null, opts = {}) {
    const n = toVector3(worldNormal);
    if (!n || n.lengthSq() < 1e-10) return null;
    n.normalize();
    if (opts && opts.invert) n.negate();
    customFloorNormal = n;
    customFloorPoint = hitPoint ? toVector3(hitPoint) : null;
    flipped = false;
    return syncAndEmit();
  }

  function resetFloorAlignment() {
    customFloorNormal = null;
    customFloorPoint = null;
    flipped = false;
    return syncAndEmit();
  }

  return {
    getMode: () => mode,
    isFlipped: () => flipped,
    getAutoDetectedAxis: () => autoDetectedAxis,
    getEffectiveAxisId,
    getPreset,
    getEffectiveUpVector,
    getCustomFloorPlane,
    getStandardViews,
    setMode,
    setFlipped,
    toggleFlip,
    applyAutoForModel,
    alignFaceAsFloor,
    resetFloorAlignment
  };
}
