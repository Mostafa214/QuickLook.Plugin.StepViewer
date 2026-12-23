/**
 * QuickLook CAD Studio v4.6.5 - Wall Thickness DFM Heatmap Engine (Three.js 0.187.0 ESM)
 *
 * Uses cached `three-mesh-bvh` MeshBVH + 1 primary + 4 narrow-cone (12 deg) inward rays
 * with opposing-normal filtering to eliminate grazing-edge spikes.
 * Uses separate `aValid` vertex attribute + safe thickness sentinel to prevent false-positive
 * red interpolation bands next to unbounded vertices.
 * Supports non-blocking requestAnimationFrame chunking (<= 12ms per slice) with abort tokens
 * and a synchronous path for headless Node tests or cached geometries.
 */

import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { cadStore, formatLength } from '../core/cadStore.js';

export const WALL_THICKNESS_COLORS = Object.freeze({
  thinHex: 0xef4444,
  warnHex: 0xf59e0b,
  safeHex: 0x10b981,
  unboundedHex: 0x64748b
});

const CONE_ANGLE_RAD = (12 * Math.PI) / 180;
const CONE_COS = Math.cos(CONE_ANGLE_RAD);
const CONE_SIN = Math.sin(CONE_ANGLE_RAD);
const CREASE_COS_THRESHOLD = Math.cos((35 * Math.PI) / 180);
const ASYNC_SLICE_BUDGET_MS = 12;

export const WALL_THICKNESS_VERTEX_SHADER = /* glsl */ `
  #include <clipping_planes_pars_vertex>
  attribute float aThickness;
  attribute float aValid;
  varying float vThickness;
  varying float vValid;
  varying vec3 vNormalWorld;

  mat3 wtComputeCofactor3(mat3 m) {
    return mat3(
      cross(m[1], m[2]),
      cross(m[2], m[0]),
      cross(m[0], m[1])
    );
  }

  void main() {
    vThickness = aThickness;
    vValid = aValid;
    mat4 worldMat = modelMatrix;
    #ifdef USE_INSTANCING
      worldMat = modelMatrix * instanceMatrix;
    #endif
    mat3 upper = mat3(worldMat);
    mat3 worldNormalMat = wtComputeCofactor3(upper);
    float detSign = dot(upper[0], cross(upper[1], upper[2])) < 0.0 ? -1.0 : 1.0;
    vNormalWorld = normalize(worldNormalMat * normal * detSign);

    vec4 worldPos = worldMat * vec4(position, 1.0);
    vec4 mvPosition = viewMatrix * worldPos;
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const WALL_THICKNESS_FRAGMENT_SHADER = /* glsl */ `
  #include <clipping_planes_pars_fragment>
  uniform float uMinMm;
  uniform float uTargetMm;
  uniform vec3 uThinColor;
  uniform vec3 uWarnColor;
  uniform vec3 uSafeColor;
  uniform vec3 uUnboundedColor;
  varying float vThickness;
  varying float vValid;
  varying vec3 vNormalWorld;

  void main() {
    #include <clipping_planes_fragment>
    vec3 N = normalize(vNormalWorld);
    if (!gl_FrontFacing) N = -N;

    if (vValid < 0.5) {
      gl_FragColor = vec4(uUnboundedColor, 1.0);
    } else {
      vec3 color = uSafeColor;
      if (vThickness < uMinMm) {
        color = uThinColor;
      } else if (vThickness < uTargetMm) {
        color = uWarnColor;
      }
      float diffuse = max(dot(N, normalize(vec3(0.45, 0.8, 0.55))), 0.24) * 0.55 + 0.45;
      gl_FragColor = vec4(color * diffuse, 1.0);
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Compute uniform positive scale factor from a 4x4 matrix.
 * @param {THREE.Matrix4 | null | undefined} mat
 * @returns {number}
 */
function getUniformScale(mat) {
  if (!mat) return 1;
  const e = mat.elements;
  const sx = Math.hypot(e[0], e[1], e[2]);
  const sy = Math.hypot(e[4], e[5], e[6]);
  const sz = Math.hypot(e[8], e[9], e[10]);
  const avg = (sx + sy + sz) / 3;
  return Number.isFinite(avg) && avg > 1e-6 ? avg : 1;
}

/**
 * Build an orthonormal tangent basis perpendicular to unit direction `dir`.
 * @param {THREE.Vector3} dir
 * @param {THREE.Vector3} outU
 * @param {THREE.Vector3} outV
 */
function buildOrthonormalBasis(dir, outU, outV) {
  if (Math.abs(dir.x) < 0.8) {
    outU.set(1, 0, 0).cross(dir).normalize();
  } else {
    outU.set(0, 1, 0).cross(dir).normalize();
  }
  outV.crossVectors(dir, outU).normalize();
}

/**
 * Compute triangle outward normal in local geometry space without allocating.
 * @param {THREE.BufferAttribute | THREE.InterleavedBufferAttribute} posAttr
 * @param {THREE.BufferAttribute | null} idxAttr
 * @param {number} triIdx
 * @param {THREE.Vector3} outN
 * @param {THREE.Vector3} v0
 * @param {THREE.Vector3} v1
 * @param {THREE.Vector3} v2
 * @param {THREE.Vector3} e1
 * @param {THREE.Vector3} e2
 */
function getTriangleNormal(posAttr, idxAttr, triIdx, outN, v0, v1, v2, e1, e2) {
  const base = triIdx * 3;
  const i0 = idxAttr ? idxAttr.getX(base) : base;
  const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
  const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;
  v0.fromBufferAttribute(posAttr, i0);
  v1.fromBufferAttribute(posAttr, i1);
  v2.fromBufferAttribute(posAttr, i2);
  e1.subVectors(v1, v0);
  e2.subVectors(v2, v0);
  outN.crossVectors(e1, e2);
  const len = outN.length();
  if (len > 1e-12) outN.divideScalar(len);
  else outN.set(0, 0, 0);
}

/**
 * Ensure MeshBVH exists on geometry without mutating topology.
 * @param {THREE.BufferGeometry | null | undefined} geom
 * @returns {MeshBVH | null}
 */
function ensureGeometryBVH(geom) {
  if (!geom || !geom.attributes || !geom.attributes.position) return null;
  const anyGeom = /** @type {any} */ (geom);
  if (anyGeom.boundsTree) return anyGeom.boundsTree;
  try {
    anyGeom.boundsTree = new MeshBVH(geom);
    return anyGeom.boundsTree;
  } catch {
    return null;
  }
}

/**
 * High-precision reusable 5-ray opposing-normal cone thickness probe in world mm.
 * Shared with measureEngine.js for Point Thickness measurements.
 * @param {THREE.Vector3 | { x: number, y: number, z: number }} point
 * @param {THREE.Vector3 | { x: number, y: number, z: number }} worldNormal
 * @param {THREE.Mesh | null | undefined} mesh
 * @returns {number | null}
 */
export function probeWallThicknessRay(point, worldNormal, mesh) {
  if (!point || !worldNormal || !mesh || !mesh.geometry || !mesh.geometry.attributes?.position) {
    return null;
  }
  const worldOrigin = new THREE.Vector3(point.x, point.y, point.z);
  const worldN = new THREE.Vector3(worldNormal.x, worldNormal.y, worldNormal.z);
  if (worldN.lengthSq() < 1e-12) return null;
  worldN.normalize();

  mesh.updateMatrixWorld(true);
  const bvh = ensureGeometryBVH(mesh.geometry);
  if (!bvh) return null;

  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const diag = mesh.geometry.boundingBox
    ? mesh.geometry.boundingBox.min.distanceTo(mesh.geometry.boundingBox.max)
    : 10;
  const rayEps = Math.min(0.02, Math.max(diag * 1e-4, 1e-3));

  const invMat = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
  const localOrigin = worldOrigin.clone().applyMatrix4(invMat);
  const normalMat = new THREE.Matrix3().getNormalMatrix(invMat);
  const entryN = worldN.clone().applyMatrix3(normalMat).normalize();
  if (entryN.lengthSq() < 1e-12) return null;

  const inward = entryN.clone().negate().normalize();
  const tanU = new THREE.Vector3();
  const tanV = new THREE.Vector3();
  buildOrthonormalBasis(inward, tanU, tanV);
  const rayOrigin = localOrigin.clone().addScaledVector(inward, rayEps);

  const posAttr = mesh.geometry.attributes.position;
  const idxAttr = mesh.geometry.index;
  const ray = new THREE.Ray();
  const coneDir = new THREE.Vector3();
  const triN = new THREE.Vector3();
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const worldHit = new THREE.Vector3();

  let localStrict = Infinity;
  let localLoose = Infinity;

  for (let k = 0; k < 5; k++) {
    if (k === 0) {
      coneDir.copy(inward);
    } else {
      const sU = k === 1 ? 1 : (k === 2 ? -1 : 0);
      const sV = k === 3 ? 1 : (k === 4 ? -1 : 0);
      coneDir
        .copy(inward)
        .multiplyScalar(CONE_COS)
        .addScaledVector(tanU, sU * CONE_SIN)
        .addScaledVector(tanV, sV * CONE_SIN)
        .normalize();
    }

    ray.set(rayOrigin, coneDir);
    const hit = bvh.raycastFirst(ray, THREE.DoubleSide);
    if (!hit || hit.distance <= rayEps) continue;

    if (typeof hit.faceIndex === 'number' && hit.faceIndex >= 0) {
      getTriangleNormal(posAttr, idxAttr, hit.faceIndex, triN, v0, v1, v2, e1, e2);
    } else if (hit.face && hit.face.normal) {
      triN.copy(hit.face.normal).normalize();
    } else {
      triN.copy(inward);
    }

    worldHit.copy(hit.point).applyMatrix4(mesh.matrixWorld);
    const worldDist = worldOrigin.distanceTo(worldHit);
    const projFactor = k === 0 ? 1.0 : Math.max(0.5, coneDir.dot(inward));
    const tMm = worldDist * projFactor;
    const oppDot = triN.dot(entryN);

    if (oppDot < -0.35) {
      if (tMm < localStrict) localStrict = tMm;
    } else if (oppDot < -0.05 && worldDist > rayEps * 4) {
      if (tMm < localLoose) localLoose = tMm;
    }
  }

  const resolved = Number.isFinite(localStrict) ? localStrict : localLoose;
  return Number.isFinite(resolved) ? resolved : null;
}

/**
 * Current monotonic timestamp in milliseconds.
 * @returns {number}
 */
function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Create the Wall Thickness DFM Heatmap engine.
 * @param {{
 *   store?: typeof cadStore,
 *   materialPipeline?: any,
 *   getModelGroup?: () => (THREE.Object3D | null),
 *   getModelBodies?: () => any[],
 *   getActiveSectionPlanes?: () => THREE.Plane[],
 *   collectTargetMeshes?: (group?: THREE.Object3D | null) => THREE.Mesh[],
 *   pushMaterialOverride?: (mode: string, target: any, mat: THREE.Material) => boolean,
 *   popMaterialOverride?: (mode: string, target?: any) => void,
 *   requestRender?: (frames?: number) => void,
 *   showToast?: (msg: string) => void,
 *   onStateChange?: (active: boolean, stats: any) => void,
 *   suppressStoreEmit?: boolean
 * }} [deps]
 */
export function createWallThicknessEngine(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {WeakMap<THREE.BufferGeometry, Float32Array>} */
  const geometryThicknessCache = new WeakMap();
  /** @type {Map<THREE.Mesh, THREE.Material | THREE.Material[]>} */
  const localSavedMaterials = new Map();
  /** @type {Set<THREE.BufferGeometry>} */
  const attachedThicknessGeometries = new Set();

  let isActive = false;
  let minMm = 1.5;
  let targetMm = 3.0;
  /** @type {THREE.ShaderMaterial | null} */
  let activeMaterial = null;
  /** @type {THREE.Object3D | null} */
  let explicitGroupRef = null;
  /** @type {number | null} */
  let lastProbeThicknessMm = null;
  let pipelineBound = false;
  let abortToken = 0;
  /** @type {number | null} */
  let pendingRafId = null;
  let isScanning = false;
  let scanProgress = 1;

  let stats = {
    minMm: 0,
    maxMm: 0,
    avgMm: 0,
    thinAreaPercent: 0,
    sampleCount: 0,
    minThresholdMm: minMm,
    targetThresholdMm: targetMm
  };

  /** @type {Array<() => void>} */
  const unsubscribers = [];

  // Scratch vectors reused across raycasts to keep GC flat
  const _v0 = new THREE.Vector3();
  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _e1 = new THREE.Vector3();
  const _e2 = new THREE.Vector3();
  const _triN = new THREE.Vector3();
  const _centroid = new THREE.Vector3();
  const _samplePt = new THREE.Vector3();
  const _entryN = new THREE.Vector3();
  const _inward = new THREE.Vector3();
  const _tanU = new THREE.Vector3();
  const _tanV = new THREE.Vector3();
  const _coneDir = new THREE.Vector3();
  const _rayOrigin = new THREE.Vector3();
  const _ray = new THREE.Ray();

  function _getUnit() {
    return store.get('currentUnit') || 'mm';
  }

  function _requestRender() {
    store.emit('renderRequested');
    if (typeof deps.requestRender === 'function') deps.requestRender(2);
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  function _notifyState(active, nextStats) {
    if (typeof deps.onStateChange === 'function') {
      deps.onStateChange(active, nextStats);
    }
    if (!deps.suppressStoreEmit) {
      store.emit('analysisModeChanged', { mode: 'wall_thickness', active, stats: nextStats });
    }
  }

  function _cancelPendingScan() {
    abortToken++;
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafId);
    }
    pendingRafId = null;
    isScanning = false;
  }

  /** @returns {THREE.Plane[]} */
  function _getActiveSectionPlanes() {
    if (typeof deps.getActiveSectionPlanes === 'function') {
      const p = deps.getActiveSectionPlanes();
      if (Array.isArray(p)) return p.filter((pl) => pl && typeof pl.distanceToPoint === 'function');
    }
    const storePlanes = store.get('activeSectionPlanes');
    if (Array.isArray(storePlanes) && storePlanes.length > 0) {
      return storePlanes.filter((pl) => pl && typeof pl.distanceToPoint === 'function');
    }
    if (store.get('isSectionActive') === true) {
      const out = [];
      const p1 = store.get('sectionPlane');
      if (p1 && typeof p1.distanceToPoint === 'function') out.push(p1);
      const p2 = store.get('secondarySectionPlane');
      if (p2 && typeof p2.distanceToPoint === 'function') out.push(p2);
      return out;
    }
    return [];
  }

  /** @param {THREE.Object3D | null} [groupOverride] @returns {THREE.Mesh[]} */
  function _collectMeshes(groupOverride = null) {
    if (typeof deps.collectTargetMeshes === 'function') {
      return deps.collectTargetMeshes(groupOverride);
    }
    /** @type {THREE.Mesh[]} */
    const meshes = [];
    const seen = new Set();
    const addMesh = (/** @type {any} */ m) => {
      if (!m || !m.isMesh || !m.visible || seen.has(m)) return;
      if (m.name === 'solidworks_edges' || (m.userData && m.userData._isAnalysisOverlay)) return;
      let cur = m.parent;
      while (cur) {
        if (cur.visible === false) return;
        cur = cur.parent;
      }
      const pos = m.geometry && m.geometry.attributes && m.geometry.attributes.position;
      if (!pos || pos.count < 3) return;
      seen.add(m);
      meshes.push(m);
    };

    const group = groupOverride || (typeof deps.getModelGroup === 'function' ? deps.getModelGroup() : store.get('modelGroup'));
    if (group && typeof group.traverse === 'function') {
      group.traverse((child) => addMesh(child));
    }
    if (meshes.length === 0) {
      const bodies = typeof deps.getModelBodies === 'function' ? deps.getModelBodies() : (store.get('modelBodies') || []);
      for (let i = 0; i < bodies.length; i++) {
        if (bodies[i] && bodies[i].mesh) addMesh(bodies[i].mesh);
      }
    }
    return meshes;
  }

  /**
   * Cast 1 primary opposite-normal ray + 4 narrow-cone (12 deg) rays inside local BVH.
   * Rejects grazing side-wall hits via opposing-normal dot-product filtering.
   * @param {MeshBVH} bvh
   * @param {THREE.BufferAttribute | THREE.InterleavedBufferAttribute} posAttr
   * @param {THREE.BufferAttribute | null} idxAttr
   * @param {THREE.Vector3} origin
   * @param {THREE.Vector3} entryNormal
   * @param {number} rayEps
   * @returns {number}
   */
  function castConeThicknessRayLocal(bvh, posAttr, idxAttr, origin, entryNormal, rayEps) {
    _inward.copy(entryNormal).negate().normalize();
    buildOrthonormalBasis(_inward, _tanU, _tanV);
    _rayOrigin.copy(origin).addScaledVector(_inward, rayEps);

    let bestStrict = Infinity;
    let bestLoose = Infinity;

    for (let k = 0; k < 5; k++) {
      if (k === 0) {
        _coneDir.copy(_inward);
      } else {
        const sU = k === 1 ? 1 : (k === 2 ? -1 : 0);
        const sV = k === 3 ? 1 : (k === 4 ? -1 : 0);
        _coneDir
          .copy(_inward)
          .multiplyScalar(CONE_COS)
          .addScaledVector(_tanU, sU * CONE_SIN)
          .addScaledVector(_tanV, sV * CONE_SIN)
          .normalize();
      }

      _ray.set(_rayOrigin, _coneDir);
      const hit = bvh.raycastFirst(_ray, THREE.DoubleSide);
      if (!hit || hit.distance <= rayEps) continue;

      const totalDist = hit.distance + rayEps;
      if (typeof hit.faceIndex === 'number' && hit.faceIndex >= 0) {
        getTriangleNormal(posAttr, idxAttr, hit.faceIndex, _triN, _v0, _v1, _v2, _e1, _e2);
      } else if (hit.face && hit.face.normal) {
        _triN.copy(hit.face.normal).normalize();
      } else {
        _triN.copy(_inward);
      }

      const oppDot = _triN.dot(entryNormal);
      const projFactor = k === 0 ? 1.0 : Math.max(0.5, _coneDir.dot(_inward));
      const thickness = totalDist * projFactor;

      if (oppDot < -0.35) {
        if (thickness < bestStrict) bestStrict = thickness;
      } else if (oppDot < -0.05 && totalDist > rayEps * 4) {
        if (thickness < bestLoose) bestLoose = thickness;
      }
    }

    if (Number.isFinite(bestStrict)) return bestStrict;
    if (Number.isFinite(bestLoose)) return bestLoose;
    return -1;
  }

  /**
   * Prepare crease-group-safe per-vertex raycast jobs for a geometry.
   * Incident face normals are averaged ONLY within smooth crease groups (<= 35 deg),
   * preventing 45 deg diagonal false-thin rays on 90 deg indexed sharp corners.
   * @param {THREE.BufferGeometry} geom
   */
  function _prepareGeometryJob(geom) {
    const posAttr = geom.attributes.position;
    const count = posAttr.count;
    const out = new Float32Array(count);
    out.fill(-1);

    const bvh = ensureGeometryBVH(geom);
    if (!bvh || count < 3) {
      geometryThicknessCache.set(geom, out);
      return null;
    }

    if (!geom.boundingBox) geom.computeBoundingBox();
    const diag = geom.boundingBox ? geom.boundingBox.min.distanceTo(geom.boundingBox.max) : 10;
    const rayEps = Math.min(0.02, Math.max(diag * 1e-4, 1e-3));

    const idxAttr = geom.index;
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(count / 3);

    /**
     * Smooth crease groups per vertex: each group accumulates face normal sum,
     * count, and one interior-nudged sample point inside that smooth region.
     * @type {Array<Array<{ nx: number, ny: number, nz: number, ax: number, ay: number, az: number, px: number, py: number, pz: number, count: number }> | null>}
     */
    const vertGroups = new Array(count).fill(null);

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const i0 = idxAttr ? idxAttr.getX(base) : base;
      const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
      const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;

      _v0.fromBufferAttribute(posAttr, i0);
      _v1.fromBufferAttribute(posAttr, i1);
      _v2.fromBufferAttribute(posAttr, i2);
      _e1.subVectors(_v1, _v0);
      _e2.subVectors(_v2, _v0);
      _triN.crossVectors(_e1, _e2);
      const nLen = _triN.length();
      if (nLen <= 1e-12) continue;
      const fnx = _triN.x / nLen;
      const fny = _triN.y / nLen;
      const fnz = _triN.z / nLen;

      _centroid.copy(_v0).add(_v1).add(_v2).multiplyScalar(1 / 3);

      const slots = [i0, i1, i2];
      const verts = [_v0, _v1, _v2];
      for (let s = 0; s < 3; s++) {
        const vi = slots[s];
        const p = verts[s];
        let groups = vertGroups[vi];
        if (!groups) {
          groups = [];
          vertGroups[vi] = groups;
        }
        /** @type {{ nx: number, ny: number, nz: number, ax: number, ay: number, az: number, px: number, py: number, pz: number, count: number } | null} */
        let matched = null;
        for (let g = 0; g < groups.length; g++) {
          const grp = groups[g];
          const dot = grp.nx * fnx + grp.ny * fny + grp.nz * fnz;
          if (dot >= CREASE_COS_THRESHOLD) {
            matched = grp;
            break;
          }
        }
        if (matched) {
          matched.ax += fnx;
          matched.ay += fny;
          matched.az += fnz;
          matched.count++;
          const gLen = Math.hypot(matched.ax, matched.ay, matched.az);
          if (gLen > 1e-10) {
            matched.nx = matched.ax / gLen;
            matched.ny = matched.ay / gLen;
            matched.nz = matched.az / gLen;
          }
        } else {
          const toCenter = _e1.subVectors(_centroid, p);
          const distToC = toCenter.length();
          const inset = distToC > 1e-6 ? Math.min(0.05, distToC * 0.02) / distToC : 0;
          groups.push({
            nx: fnx, ny: fny, nz: fnz,
            ax: fnx, ay: fny, az: fnz,
            px: p.x + toCenter.x * inset,
            py: p.y + toCenter.y * inset,
            pz: p.z + toCenter.z * inset,
            count: 1
          });
        }
      }
    }

    // Deduplicate identical (samplePos, creaseNormal) rays while preserving exact spatial mapping
    /** @type {Map<string, { px: number, py: number, pz: number, nx: number, ny: number, nz: number, verts: number[] }>} */
    const bucketMap = new Map();
    const invQuant = 1000;

    for (let v = 0; v < count; v++) {
      const groups = vertGroups[v];
      if (!groups || groups.length === 0) continue;
      for (let g = 0; g < groups.length; g++) {
        const grp = groups[g];
        const key =
          `${Math.round(grp.px * invQuant)}_${Math.round(grp.py * invQuant)}_${Math.round(grp.pz * invQuant)}|` +
          `${Math.round(grp.nx * 100)}_${Math.round(grp.ny * 100)}_${Math.round(grp.nz * 100)}`;
        let entry = bucketMap.get(key);
        if (!entry) {
          entry = {
            px: grp.px, py: grp.py, pz: grp.pz,
            nx: grp.nx, ny: grp.ny, nz: grp.nz,
            verts: []
          };
          bucketMap.set(key, entry);
        }
        entry.verts.push(v);
      }
    }

    const tasks = Array.from(bucketMap.values());
    return {
      geom,
      bvh,
      posAttr,
      idxAttr,
      rayEps,
      out,
      tasks,
      cursor: 0
    };
  }

  /**
   * Process one prepared raycast task and merge its minimum valid thickness onto its vertices.
   * @param {NonNullable<ReturnType<typeof _prepareGeometryJob>>} job
   * @param {number} taskIdx
   */
  function _executeJobTask(job, taskIdx) {
    const task = job.tasks[taskIdx];
    _samplePt.set(task.px, task.py, task.pz);
    _entryN.set(task.nx, task.ny, task.nz);
    const nLen = _entryN.lengthSq();
    if (nLen < 1e-10) return;
    _entryN.normalize();

    const t = castConeThicknessRayLocal(job.bvh, job.posAttr, job.idxAttr, _samplePt, _entryN, job.rayEps);
    if (t < 0 || !Number.isFinite(t)) return;

    const verts = task.verts;
    for (let j = 0; j < verts.length; j++) {
      const vi = verts[j];
      const prev = job.out[vi];
      if (prev < 0 || t < prev) {
        job.out[vi] = t;
      }
    }
  }

  /**
   * Compute or retrieve cached per-vertex local wall thickness array synchronously.
   * @param {THREE.BufferGeometry} geom
   * @returns {Float32Array}
   */
  function computeLocalThicknessArray(geom) {
    const posAttr = geom.attributes.position;
    const count = posAttr.count;
    const cached = geometryThicknessCache.get(geom);
    if (cached && cached.length === count) {
      return cached;
    }

    const job = _prepareGeometryJob(geom);
    if (!job) {
      return geometryThicknessCache.get(geom) || new Float32Array(count).fill(-1);
    }

    for (let k = 0; k < job.tasks.length; k++) {
      _executeJobTask(job, k);
    }
    geometryThicknessCache.set(geom, job.out);
    return job.out;
  }

  /**
   * Compute wall thickness in canonical `mm` for every vertex of `mesh`.
   * Results for the underlying `BufferGeometry` are cached in `WeakMap<BufferGeometry, Float32Array>`.
   * @param {THREE.Mesh} mesh
   * @returns {Float32Array}
   */
  function computeBodyThicknessMap(mesh) {
    if (!mesh || !mesh.geometry || !mesh.geometry.attributes || !mesh.geometry.attributes.position) {
      return new Float32Array(0);
    }
    mesh.updateMatrixWorld(true);
    const localMap = computeLocalThicknessArray(mesh.geometry);
    const scale = getUniformScale(mesh.matrixWorld);
    if (Math.abs(scale - 1) <= 1e-4) {
      return localMap;
    }
    const scaled = new Float32Array(localMap.length);
    for (let i = 0; i < localMap.length; i++) {
      scaled[i] = localMap[i] >= 0 ? localMap[i] * scale : -1;
    }
    return scaled;
  }

  /**
   * Upload GPU attributes `aThickness` (safe sentinel >= targetMm * 2.0 for unbounded)
   * and `aValid` (1.0 valid hit, 0.0 unbounded) onto a mesh geometry.
   * @param {THREE.Mesh} mesh
   * @param {Float32Array | null} tMap
   */
  function _uploadThicknessAttributes(mesh, tMap) {
    const geom = mesh.geometry;
    const count = geom.attributes.position.count;
    const safeSentinel = Math.max(targetMm * 2.0, minMm * 4.0, 1.0);

    let thickAttr = /** @type {THREE.BufferAttribute | undefined} */ (geom.attributes.aThickness);
    let validAttr = /** @type {THREE.BufferAttribute | undefined} */ (geom.attributes.aValid);

    if (!thickAttr || thickAttr.count !== count) {
      thickAttr = new THREE.BufferAttribute(new Float32Array(count), 1);
      geom.setAttribute('aThickness', thickAttr);
    }
    if (!validAttr || validAttr.count !== count) {
      validAttr = new THREE.BufferAttribute(new Float32Array(count), 1);
      geom.setAttribute('aValid', validAttr);
    }

    const tArr = /** @type {Float32Array} */ (thickAttr.array);
    const vArr = /** @type {Float32Array} */ (validAttr.array);

    if (!tMap || tMap.length !== count) {
      tArr.fill(safeSentinel);
      vArr.fill(0.0);
    } else {
      for (let i = 0; i < count; i++) {
        const val = tMap[i];
        if (val >= 0 && Number.isFinite(val)) {
          tArr[i] = val;
          vArr[i] = 1.0;
        } else {
          tArr[i] = safeSentinel;
          vArr[i] = 0.0;
        }
      }
    }

    thickAttr.needsUpdate = true;
    validAttr.needsUpdate = true;
    attachedThicknessGeometries.add(geom);
  }

  /**
   * Update safe sentinel value on invalid vertices when thresholds change.
   * @param {THREE.Mesh[]} meshes
   */
  function _refreshInvalidSentinels(meshes) {
    const safeSentinel = Math.max(targetMm * 2.0, minMm * 4.0, 1.0);
    for (let m = 0; m < meshes.length; m++) {
      const geom = meshes[m]?.geometry;
      if (!geom) continue;
      const thickAttr = /** @type {THREE.BufferAttribute | undefined} */ (geom.attributes.aThickness);
      const validAttr = /** @type {THREE.BufferAttribute | undefined} */ (geom.attributes.aValid);
      if (!thickAttr || !validAttr) continue;
      const tArr = /** @type {Float32Array} */ (thickAttr.array);
      const vArr = /** @type {Float32Array} */ (validAttr.array);
      let dirty = false;
      for (let i = 0; i < vArr.length; i++) {
        if (vArr[i] < 0.5 && tArr[i] !== safeSentinel) {
          tArr[i] = safeSentinel;
          dirty = true;
        }
      }
      if (dirty) thickAttr.needsUpdate = true;
    }
  }

  /**
   * Probe exact local wall thickness at a world-space surface hit point & normal.
   * @param {THREE.Vector3 | { x: number, y: number, z: number }} hitPoint
   * @param {THREE.Vector3 | { x: number, y: number, z: number }} hitNormal
   * @param {THREE.Mesh | null} [targetMesh]
   * @returns {number | null}
   */
  function probeThicknessAtPointer(hitPoint, hitNormal, targetMesh = null) {
    if (!hitPoint || !hitNormal) return null;
    const meshes = targetMesh ? [targetMesh] : _collectMeshes(explicitGroupRef);
    if (meshes.length === 0) return null;

    let bestThickness = Infinity;
    for (let m = 0; m < meshes.length; m++) {
      const tMm = probeWallThicknessRay(hitPoint, hitNormal, meshes[m]);
      if (tMm !== null && Number.isFinite(tMm) && tMm < bestThickness) {
        bestThickness = tMm;
      }
    }

    lastProbeThicknessMm = Number.isFinite(bestThickness) ? bestThickness : null;
    updateProbeDom(lastProbeThicknessMm);
    return lastProbeThicknessMm;
  }

  /**
   * Compute aggregated DFM wall-thickness statistics over target meshes at current thresholds.
   * Runs purely from cached Float32Array thickness maps (< 1ms on slider updates).
   * @param {THREE.Mesh[]} meshes
   */
  function computeStats(meshes) {
    let minFound = Infinity;
    let maxFound = 0;
    let weightedSum = 0;
    let validArea = 0;
    let thinArea = 0;
    let sampleCount = 0;

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      if (!mesh || !mesh.geometry || !mesh.geometry.attributes?.position) continue;
      const geom = mesh.geometry;
      const tMap = computeBodyThicknessMap(mesh);
      if (!tMap || tMap.length === 0) continue;

      for (let v = 0; v < tMap.length; v++) {
        const val = tMap[v];
        if (val >= 0 && Number.isFinite(val)) {
          sampleCount++;
          if (val < minFound) minFound = val;
          if (val > maxFound) maxFound = val;
        }
      }

      const posAttr = geom.attributes.position;
      const idxAttr = geom.index;
      const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
      const scaleSq = Math.pow(getUniformScale(mesh.matrixWorld), 2);

      for (let t = 0; t < triCount; t++) {
        const base = t * 3;
        const i0 = idxAttr ? idxAttr.getX(base) : base;
        const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
        const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;

        const t0 = tMap[i0];
        const t1 = tMap[i1];
        const t2 = tMap[i2];
        let validTriSum = 0;
        let validVerts = 0;
        if (t0 >= 0) { validTriSum += t0; validVerts++; }
        if (t1 >= 0) { validTriSum += t1; validVerts++; }
        if (t2 >= 0) { validTriSum += t2; validVerts++; }
        if (validVerts === 0) continue;

        _v0.fromBufferAttribute(posAttr, i0);
        _v1.fromBufferAttribute(posAttr, i1);
        _v2.fromBufferAttribute(posAttr, i2);
        _e1.subVectors(_v1, _v0);
        _e2.subVectors(_v2, _v0);
        const triArea = _triN.crossVectors(_e1, _e2).length() * 0.5 * scaleSq;
        if (triArea <= 1e-12) continue;

        const avgTriThickness = validTriSum / validVerts;
        validArea += triArea;
        weightedSum += avgTriThickness * triArea;
        if (avgTriThickness < minMm) {
          thinArea += triArea;
        }
      }
    }

    stats = {
      minMm: Number.isFinite(minFound) ? minFound : 0,
      maxMm: maxFound,
      avgMm: validArea > 0 ? weightedSum / validArea : 0,
      thinAreaPercent: validArea > 0 ? (thinArea / validArea) * 100 : 0,
      sampleCount,
      minThresholdMm: minMm,
      targetThresholdMm: targetMm
    };
    updateStatsDom();
    return Object.assign({}, stats);
  }

  function updateProbeDom(valMm) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const probeEl = document.getElementById('wall-thickness-probe-readout');
    if (probeEl) {
      const unit = _getUnit();
      probeEl.textContent = (typeof valMm === 'number' && Number.isFinite(valMm))
        ? `Hover Thickness: ${formatLength(valMm, unit)}`
        : 'Hover Thickness: -';
    }
  }

  function updateStatsDom() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const unit = _getUnit();
    const statsEl = document.getElementById('wall-thickness-stats');
    if (statsEl) {
      if (!isActive) {
        statsEl.textContent = 'Off';
      } else if (isScanning) {
        statsEl.textContent = `Scanning... ${Math.round(scanProgress * 100)}%`;
      } else {
        statsEl.textContent = `Min: ${formatLength(stats.minMm, unit)} | Avg: ${formatLength(stats.avgMm, unit)} | Thin: ${stats.thinAreaPercent.toFixed(1)}%`;
      }
    }
    const legendEl = document.getElementById('wall-thickness-legend');
    if (legendEl) {
      legendEl.style.display = isActive ? 'flex' : 'none';
      const thinLbl = document.getElementById('wt-legend-thin-label');
      const warnLbl = document.getElementById('wt-legend-warn-label');
      const safeLbl = document.getElementById('wt-legend-safe-label');
      if (thinLbl) thinLbl.textContent = `< ${formatLength(minMm, unit)} (Thin)`;
      if (warnLbl) warnLbl.textContent = `${formatLength(minMm, unit)}-${formatLength(targetMm, unit)} (Warn)`;
      if (safeLbl) safeLbl.textContent = `>= ${formatLength(targetMm, unit)} (Safe)`;
    }
  }

  function _ensureActiveMaterial() {
    const activePlanes = _getActiveSectionPlanes();
    if (!activeMaterial) {
      activeMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uMinMm: { value: minMm },
          uTargetMm: { value: targetMm },
          uThinColor: { value: new THREE.Color(WALL_THICKNESS_COLORS.thinHex) },
          uWarnColor: { value: new THREE.Color(WALL_THICKNESS_COLORS.warnHex) },
          uSafeColor: { value: new THREE.Color(WALL_THICKNESS_COLORS.safeHex) },
          uUnboundedColor: { value: new THREE.Color(WALL_THICKNESS_COLORS.unboundedHex) }
        },
        vertexShader: WALL_THICKNESS_VERTEX_SHADER,
        fragmentShader: WALL_THICKNESS_FRAGMENT_SHADER,
        side: THREE.DoubleSide,
        clipping: true,
        clippingPlanes: activePlanes
      });
      activeMaterial.userData.isAnalysisOverride = true;
    } else {
      activeMaterial.uniforms.uMinMm.value = minMm;
      activeMaterial.uniforms.uTargetMm.value = targetMm;
      activeMaterial.clippingPlanes = activePlanes;
      activeMaterial.uniformsNeedUpdate = true;
    }
    return activeMaterial;
  }

  function _bindMaterialOverrides(meshes) {
    const mat = _ensureActiveMaterial();
    if (deps.materialPipeline && typeof deps.materialPipeline.setAnalysisProvider === 'function') {
      pipelineBound = true;
      deps.materialPipeline.setAnalysisProvider('wall_thickness', () => mat);
      return;
    }
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (typeof deps.pushMaterialOverride === 'function') {
        deps.pushMaterialOverride('wallThickness', mesh, mat);
      } else {
        if (!localSavedMaterials.has(mesh)) {
          localSavedMaterials.set(mesh, mesh.material);
        }
        mesh.material = mat;
      }
    }
  }

  /** @param {{ skipPipelineClear?: boolean }} [opts] */
  function _restoreAllMaterials(opts = {}) {
    if (pipelineBound && deps.materialPipeline && typeof deps.materialPipeline.setAnalysisProvider === 'function') {
      pipelineBound = false;
      if (!opts.skipPipelineClear) {
        deps.materialPipeline.setAnalysisProvider(null);
      }
    } else if (typeof deps.popMaterialOverride === 'function') {
      deps.popMaterialOverride('wallThickness');
    } else {
      localSavedMaterials.forEach((origMat, mesh) => {
        if (mesh) mesh.material = origMat;
      });
      localSavedMaterials.clear();
    }

    attachedThicknessGeometries.forEach((geom) => {
      if (geom && typeof geom.deleteAttribute === 'function' && geom.attributes) {
        if (geom.attributes.aThickness) geom.deleteAttribute('aThickness');
        if (geom.attributes.aValid) geom.deleteAttribute('aValid');
      }
    });
    attachedThicknessGeometries.clear();

    if (activeMaterial) {
      activeMaterial.dispose();
      activeMaterial = null;
    }
  }

  /**
   * Schedule non-blocking chunked BVH raycasting across animation frames (<= 12ms per slice).
   * @param {THREE.Mesh[]} meshes
   * @param {Array<NonNullable<ReturnType<typeof _prepareGeometryJob>>>} jobs
   * @param {number} totalTasks
   * @param {number} token
   */
  function _runChunkedJobs(meshes, jobs, totalTasks, token) {
    let jobIdx = 0;
    let doneTasks = 0;

    const step = () => {
      if (token !== abortToken || !isActive) return;
      const start = nowMs();

      while (jobIdx < jobs.length) {
        const job = jobs[jobIdx];
        while (job.cursor < job.tasks.length) {
          _executeJobTask(job, job.cursor++);
          doneTasks++;
          if ((doneTasks & 15) === 0 && (nowMs() - start) >= ASYNC_SLICE_BUDGET_MS) {
            scanProgress = totalTasks > 0 ? doneTasks / totalTasks : 1;
            updateStatsDom();
            pendingRafId = requestAnimationFrame(step);
            return;
          }
        }
        geometryThicknessCache.set(job.geom, job.out);
        for (let m = 0; m < meshes.length; m++) {
          if (meshes[m].geometry === job.geom) {
            const scale = getUniformScale(meshes[m].matrixWorld);
            if (Math.abs(scale - 1) <= 1e-4) {
              _uploadThicknessAttributes(meshes[m], job.out);
            } else {
              const scaled = new Float32Array(job.out.length);
              for (let i = 0; i < job.out.length; i++) {
                scaled[i] = job.out[i] >= 0 ? job.out[i] * scale : -1;
              }
              _uploadThicknessAttributes(meshes[m], scaled);
            }
          }
        }
        jobIdx++;
      }

      if (token !== abortToken || !isActive) return;
      pendingRafId = null;
      isScanning = false;
      scanProgress = 1;
      const nextStats = computeStats(meshes);
      _notifyState(true, nextStats);
      _requestRender();
    };

    pendingRafId = requestAnimationFrame(step);
  }

  /**
   * Enable or disable the Wall Thickness DFM Heatmap.
   * @param {boolean} [enable]
   * @param {{ minMm?: number, targetMm?: number, group?: THREE.Object3D | null, sync?: boolean, skipPipelineClear?: boolean }} [options]
   */
  function toggleWallThicknessHeatmap(enable, options = {}) {
    _cancelPendingScan();
    isActive = enable !== undefined ? Boolean(enable) : !isActive;

    if (options && typeof options.minMm === 'number' && Number.isFinite(options.minMm)) {
      minMm = Math.max(0.1, Math.min(50, options.minMm));
    }
    if (options && typeof options.targetMm === 'number' && Number.isFinite(options.targetMm)) {
      targetMm = Math.max(minMm + 0.1, Math.min(100, options.targetMm));
    }

    if (!isActive) {
      _restoreAllMaterials({ skipPipelineClear: Boolean(options && options.skipPipelineClear) });
      explicitGroupRef = null;
      lastProbeThicknessMm = null;
      scanProgress = 1;
      stats = {
        minMm: 0,
        maxMm: 0,
        avgMm: 0,
        thinAreaPercent: 0,
        sampleCount: 0,
        minThresholdMm: minMm,
        targetThresholdMm: targetMm
      };
      updateProbeDom(null);
      updateStatsDom();
      _notifyState(false, Object.assign({}, stats));
      _requestRender();
      return Object.assign({}, stats);
    }

    explicitGroupRef = (options && options.group) || explicitGroupRef || null;
    const meshes = _collectMeshes(explicitGroupRef);
    const useSync = Boolean(options && options.sync) || typeof requestAnimationFrame !== 'function';

    if (useSync) {
      isScanning = false;
      scanProgress = 1;
      for (let i = 0; i < meshes.length; i++) {
        const tMap = computeBodyThicknessMap(meshes[i]);
        _uploadThicknessAttributes(meshes[i], tMap);
      }
      _bindMaterialOverrides(meshes);
      const nextStats = computeStats(meshes);
      _notifyState(true, nextStats);
      _requestRender();
      const unit = _getUnit();
      _showToast(`Wall Thickness Heatmap Active (< ${formatLength(minMm, unit)} thin, >= ${formatLength(targetMm, unit)} safe)`);
      return nextStats;
    }

    // Collect uncached unique geometries for chunked non-blocking BVH raycasting
    /** @type {Set<THREE.BufferGeometry>} */
    const queuedGeoms = new Set();
    /** @type {Array<NonNullable<ReturnType<typeof _prepareGeometryJob>>>} */
    const jobs = [];
    let totalTasks = 0;

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      mesh.updateMatrixWorld(true);
      const geom = mesh.geometry;
      const cached = geometryThicknessCache.get(geom);
      if (cached && cached.length === geom.attributes.position.count) {
        const scale = getUniformScale(mesh.matrixWorld);
        if (Math.abs(scale - 1) <= 1e-4) {
          _uploadThicknessAttributes(mesh, cached);
        } else {
          const scaled = new Float32Array(cached.length);
          for (let j = 0; j < cached.length; j++) scaled[j] = cached[j] >= 0 ? cached[j] * scale : -1;
          _uploadThicknessAttributes(mesh, scaled);
        }
      } else {
        // Initialize safe unbounded attributes immediately so the shader never reads undefined memory
        _uploadThicknessAttributes(mesh, null);
        if (!queuedGeoms.has(geom)) {
          queuedGeoms.add(geom);
          const job = _prepareGeometryJob(geom);
          if (job && job.tasks.length > 0) {
            jobs.push(job);
            totalTasks += job.tasks.length;
          }
        }
      }
    }

    _bindMaterialOverrides(meshes);
    const unit = _getUnit();

    if (jobs.length === 0) {
      isScanning = false;
      scanProgress = 1;
      const nextStats = computeStats(meshes);
      _notifyState(true, nextStats);
      _requestRender();
      _showToast(`Wall Thickness Heatmap Active (< ${formatLength(minMm, unit)} thin, >= ${formatLength(targetMm, unit)} safe)`);
      return nextStats;
    }

    isScanning = true;
    scanProgress = 0;
    const token = abortToken;
    updateStatsDom();
    _notifyState(true, Object.assign({}, stats));
    _requestRender();
    _showToast(`Wall Thickness scan running (< ${formatLength(minMm, unit)} thin, >= ${formatLength(targetMm, unit)} safe)`);
    _runChunkedJobs(meshes, jobs, totalTasks, token);
    return Object.assign({}, stats);
  }

  /**
   * Update thin/safe thickness thresholds at 60 FPS using cached thickness arrays.
   * @param {number} nextMinMm
   * @param {number} [nextTargetMm]
   */
  function setThresholds(nextMinMm, nextTargetMm) {
    const parsedMin = Number(nextMinMm);
    if (Number.isFinite(parsedMin)) {
      minMm = Math.max(0.1, Math.min(50, parsedMin));
    }
    if (nextTargetMm !== undefined) {
      const parsedTarget = Number(nextTargetMm);
      if (Number.isFinite(parsedTarget)) {
        targetMm = Math.max(minMm + 0.1, Math.min(100, parsedTarget));
      }
    } else if (targetMm <= minMm) {
      targetMm = minMm + 0.5;
    }

    if (activeMaterial) {
      activeMaterial.uniforms.uMinMm.value = minMm;
      activeMaterial.uniforms.uTargetMm.value = targetMm;
      activeMaterial.uniformsNeedUpdate = true;
    }

    if (isActive) {
      const meshes = _collectMeshes(explicitGroupRef);
      _refreshInvalidSentinels(meshes);
      if (!isScanning) {
        const nextStats = computeStats(meshes);
        _notifyState(true, nextStats);
        _requestRender();
        return nextStats;
      }
      stats.minThresholdMm = minMm;
      stats.targetThresholdMm = targetMm;
      updateStatsDom();
      _requestRender();
      return Object.assign({}, stats);
    }

    stats.minThresholdMm = minMm;
    stats.targetThresholdMm = targetMm;
    updateStatsDom();
    return Object.assign({}, stats);
  }

  function syncClippingPlanes() {
    if (!activeMaterial) return;
    activeMaterial.clippingPlanes = _getActiveSectionPlanes();
    activeMaterial.needsUpdate = true;
    _requestRender();
  }

  function reapplyOverrides() {
    if (!isActive || !activeMaterial) return;
    const meshes = _collectMeshes(explicitGroupRef);
    if (deps.materialPipeline && typeof deps.materialPipeline.setAnalysisProvider === 'function') {
      deps.materialPipeline.resolveAll();
    } else {
      _bindMaterialOverrides(meshes);
    }
    _requestRender();
  }

  function dispose() {
    _cancelPendingScan();
    if (isActive) {
      toggleWallThicknessHeatmap(false);
    } else {
      _restoreAllMaterials();
    }
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      if (fn) fn();
    }
  }

  unsubscribers.push(store.on('unitChanged', () => {
    updateStatsDom();
    updateProbeDom(lastProbeThicknessMm);
  }));
  unsubscribers.push(store.on('modelCleared', () => {
    _cancelPendingScan();
    if (isActive) {
      toggleWallThicknessHeatmap(false);
    }
  }));
  unsubscribers.push(store.on('modelLoaded', () => {
    _cancelPendingScan();
    if (isActive) {
      toggleWallThicknessHeatmap(false);
    }
  }));

  return {
    WALL_THICKNESS_COLORS,
    computeBodyThicknessMap,
    toggleWallThicknessHeatmap,
    setThresholds,
    probeThicknessAtPointer,
    probeWallThicknessRay,
    syncClippingPlanes,
    reapplyOverrides,
    getStats: () => Object.assign({}, stats),
    getThresholds: () => ({ minMm, targetMm }),
    isActive: () => isActive,
    isScanning: () => isScanning,
    getActiveMaterial: () => activeMaterial,
    getLastProbeThicknessMm: () => lastProbeThicknessMm,
    dispose
  };
}
