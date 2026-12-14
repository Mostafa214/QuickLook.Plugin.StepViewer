/**
 * QuickLook CAD Studio v4.5 - Wall Thickness DFM Heatmap Engine (Three.js 0.187.0 ESM)
 *
 * Uses cached `three-mesh-bvh` MeshBVH + 1 primary + 4 narrow-cone (12 deg) inward rays
 * with opposing-normal filtering to eliminate grazing-edge spikes.
 * Caches per-geometry thickness arrays in a WeakMap<BufferGeometry, Float32Array> for
 * 60 FPS threshold slider updates and lossless original-material restoration.
 */

import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { cadStore } from '../core/cadStore.js';

export const WALL_THICKNESS_COLORS = Object.freeze({
  thinHex: 0xef4444,
  warnHex: 0xf59e0b,
  safeHex: 0x10b981,
  unboundedHex: 0x64748b
});

const CONE_ANGLE_RAD = (12 * Math.PI) / 180;
const CONE_COS = Math.cos(CONE_ANGLE_RAD);
const CONE_SIN = Math.sin(CONE_ANGLE_RAD);
const MAX_UNIQUE_SAMPLE_RAYS = 8000;

export const WALL_THICKNESS_VERTEX_SHADER = /* glsl */ `
  #include <clipping_planes_pars_vertex>
  attribute float aThickness;
  varying float vThickness;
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
  varying vec3 vNormalWorld;

  void main() {
    #include <clipping_planes_fragment>
    vec3 N = normalize(vNormalWorld);
    if (!gl_FrontFacing) N = -N;

    vec3 color = uUnboundedColor;
    if (vThickness >= 0.0) {
      if (vThickness < uMinMm) {
        color = uThinColor;
      } else if (vThickness < uTargetMm) {
        color = uWarnColor;
      } else {
        color = uSafeColor;
      }
    }

    float diffuse = max(dot(N, normalize(vec3(0.45, 0.8, 0.55))), 0.24) * 0.55 + 0.45;
    gl_FragColor = vec4(color * diffuse, 1.0);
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
 * Create the Wall Thickness DFM Heatmap engine.
 * @param {{
 *   store?: typeof cadStore,
 *   getModelGroup?: () => (THREE.Object3D | null),
 *   getModelBodies?: () => any[],
 *   getActiveSectionPlanes?: () => THREE.Plane[],
 *   collectTargetMeshes?: (group?: THREE.Object3D | null) => THREE.Mesh[],
 *   pushMaterialOverride?: (mode: string, target: any, mat: THREE.Material) => boolean,
 *   popMaterialOverride?: (mode: string, target?: any) => void,
 *   requestRender?: (frames?: number) => void,
 *   showToast?: (msg: string) => void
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

  let stats = {
    minMm: 0,
    maxMm: 0,
    avgMm: 0,
    thinAreaPercent: 0,
    sampleCount: 0,
    minThresholdMm: minMm,
    targetThresholdMm: targetMm
  };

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
  const _invMat = new THREE.Matrix4();
  const _normalMat = new THREE.Matrix3();
  const _worldHit = new THREE.Vector3();

  function _requestRender() {
    store.emit('renderRequested');
    if (typeof deps.requestRender === 'function') deps.requestRender(2);
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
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
      // Project angled cone hits onto inward normal so cone angle never inflates thickness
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
   * Compute or retrieve cached per-vertex local wall thickness array (in geometry units).
   * Nudges corner vertices slightly toward incident triangle centroids to prevent edge-grazing misses.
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

    const out = new Float32Array(count);
    out.fill(-1);

    const bvh = ensureGeometryBVH(geom);
    if (!bvh || count < 3) {
      geometryThicknessCache.set(geom, out);
      return out;
    }

    if (!geom.boundingBox) geom.computeBoundingBox();
    const diag = geom.boundingBox ? geom.boundingBox.min.distanceTo(geom.boundingBox.max) : 10;
    const rayEps = Math.min(0.02, Math.max(diag * 1e-4, 1e-3));

    if (!geom.attributes.normal) {
      geom.computeVertexNormals();
    }
    const normAttr = geom.attributes.normal;
    const idxAttr = geom.index;
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(count / 3);

    // Build one interior-nudged sample coordinate + normal per vertex slot
    const sampleCoords = new Float32Array(count * 3);
    const sampleSeen = new Uint8Array(count);

    for (let t = 0; t < triCount; t++) {
      const base = t * 3;
      const i0 = idxAttr ? idxAttr.getX(base) : base;
      const i1 = idxAttr ? idxAttr.getX(base + 1) : base + 1;
      const i2 = idxAttr ? idxAttr.getX(base + 2) : base + 2;

      _v0.fromBufferAttribute(posAttr, i0);
      _v1.fromBufferAttribute(posAttr, i1);
      _v2.fromBufferAttribute(posAttr, i2);
      _centroid.copy(_v0).add(_v1).add(_v2).multiplyScalar(1 / 3);

      const slots = [i0, i1, i2];
      const verts = [_v0, _v1, _v2];
      for (let s = 0; s < 3; s++) {
        const vi = slots[s];
        if (sampleSeen[vi]) continue;
        sampleSeen[vi] = 1;
        const p = verts[s];
        const toCenter = _e1.subVectors(_centroid, p);
        const distToC = toCenter.length();
        const inset = distToC > 1e-6 ? Math.min(0.05, distToC * 0.02) / distToC : 0;
        sampleCoords[vi * 3] = p.x + toCenter.x * inset;
        sampleCoords[vi * 3 + 1] = p.y + toCenter.y * inset;
        sampleCoords[vi * 3 + 2] = p.z + toCenter.z * inset;
      }
    }

    // Weld identical (pos, normal) pairs and stride-cap huge meshes for fast UI feedback
    /** @type {Map<string, number[]>} */
    const bucketToVerts = new Map();
    const invQuant = 1000;
    for (let v = 0; v < count; v++) {
      const px = sampleSeen[v] ? sampleCoords[v * 3] : posAttr.getX(v);
      const py = sampleSeen[v] ? sampleCoords[v * 3 + 1] : posAttr.getY(v);
      const pz = sampleSeen[v] ? sampleCoords[v * 3 + 2] : posAttr.getZ(v);
      const nx = normAttr ? normAttr.getX(v) : 0;
      const ny = normAttr ? normAttr.getY(v) : 1;
      const nz = normAttr ? normAttr.getZ(v) : 0;
      const key =
        `${Math.round(px * invQuant)}_${Math.round(py * invQuant)}_${Math.round(pz * invQuant)}|` +
        `${Math.round(nx * 100)}_${Math.round(ny * 100)}_${Math.round(nz * 100)}`;
      let list = bucketToVerts.get(key);
      if (!list) {
        list = [];
        bucketToVerts.set(key, list);
      }
      list.push(v);
    }

    const keys = Array.from(bucketToVerts.keys());
    const stride = keys.length > MAX_UNIQUE_SAMPLE_RAYS ? Math.ceil(keys.length / MAX_UNIQUE_SAMPLE_RAYS) : 1;

    for (let k = 0; k < keys.length; k += stride) {
      const vertList = /** @type {number[]} */ (bucketToVerts.get(keys[k]));
      const rep = vertList[0];
      _samplePt.set(
        sampleSeen[rep] ? sampleCoords[rep * 3] : posAttr.getX(rep),
        sampleSeen[rep] ? sampleCoords[rep * 3 + 1] : posAttr.getY(rep),
        sampleSeen[rep] ? sampleCoords[rep * 3 + 2] : posAttr.getZ(rep)
      );
      _entryN.set(
        normAttr ? normAttr.getX(rep) : 0,
        normAttr ? normAttr.getY(rep) : 1,
        normAttr ? normAttr.getZ(rep) : 0
      );
      if (_entryN.lengthSq() < 1e-10) continue;
      _entryN.normalize();

      const t = castConeThicknessRayLocal(bvh, posAttr, idxAttr, _samplePt, _entryN, rayEps);
      for (let j = 0; j < vertList.length; j++) {
        out[vertList[j]] = t;
      }
      if (stride > 1) {
        for (let s = 1; s < stride && k + s < keys.length; s++) {
          const nearList = /** @type {number[]} */ (bucketToVerts.get(keys[k + s]));
          for (let j = 0; j < nearList.length; j++) out[nearList[j]] = t;
        }
      }
    }

    geometryThicknessCache.set(geom, out);
    return out;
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

    const worldOrigin = new THREE.Vector3(hitPoint.x, hitPoint.y, hitPoint.z);
    const worldN = new THREE.Vector3(hitNormal.x, hitNormal.y, hitNormal.z);
    if (worldN.lengthSq() < 1e-12) return null;
    worldN.normalize();

    let bestThickness = Infinity;

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      if (!mesh || !mesh.geometry || !mesh.geometry.attributes || !mesh.geometry.attributes.position) continue;
      mesh.updateMatrixWorld(true);
      const bvh = ensureGeometryBVH(mesh.geometry);
      if (!bvh) continue;

      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      const diag = mesh.geometry.boundingBox
        ? mesh.geometry.boundingBox.min.distanceTo(mesh.geometry.boundingBox.max)
        : 10;
      const rayEps = Math.min(0.02, Math.max(diag * 1e-4, 1e-3));

      _invMat.copy(mesh.matrixWorld).invert();
      _samplePt.copy(worldOrigin).applyMatrix4(_invMat);
      _normalMat.getNormalMatrix(_invMat);
      _entryN.copy(worldN).applyMatrix3(_normalMat).normalize();

      const posAttr = mesh.geometry.attributes.position;
      const idxAttr = mesh.geometry.index;

      _inward.copy(_entryN).negate().normalize();
      buildOrthonormalBasis(_inward, _tanU, _tanV);
      _rayOrigin.copy(_samplePt).addScaledVector(_inward, rayEps);

      let localStrict = Infinity;
      let localLoose = Infinity;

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

        if (typeof hit.faceIndex === 'number' && hit.faceIndex >= 0) {
          getTriangleNormal(posAttr, idxAttr, hit.faceIndex, _triN, _v0, _v1, _v2, _e1, _e2);
        } else if (hit.face && hit.face.normal) {
          _triN.copy(hit.face.normal).normalize();
        } else {
          _triN.copy(_inward);
        }

        _worldHit.copy(hit.point).applyMatrix4(mesh.matrixWorld);
        const worldDist = worldOrigin.distanceTo(_worldHit);
        const projFactor = k === 0 ? 1.0 : Math.max(0.5, _coneDir.dot(_inward));
        const tMm = worldDist * projFactor;
        const oppDot = _triN.dot(_entryN);

        if (oppDot < -0.35) {
          if (tMm < localStrict) localStrict = tMm;
        } else if (oppDot < -0.05 && worldDist > rayEps * 4) {
          if (tMm < localLoose) localLoose = tMm;
        }
      }

      const resolved = Number.isFinite(localStrict) ? localStrict : localLoose;
      if (Number.isFinite(resolved) && resolved < bestThickness) {
        bestThickness = resolved;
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
      probeEl.textContent = (typeof valMm === 'number' && Number.isFinite(valMm))
        ? `Hover Thickness: ${valMm.toFixed(2)} mm`
        : 'Hover Thickness: -';
    }
  }

  function updateStatsDom() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const statsEl = document.getElementById('wall-thickness-stats');
    if (statsEl) {
      if (!isActive) {
        statsEl.textContent = 'Off';
      } else {
        statsEl.textContent = `Min: ${stats.minMm.toFixed(2)} mm | Avg: ${stats.avgMm.toFixed(2)} mm | Thin: ${stats.thinAreaPercent.toFixed(1)}%`;
      }
    }
    const legendEl = document.getElementById('wall-thickness-legend');
    if (legendEl) {
      legendEl.style.display = isActive ? 'flex' : 'none';
      const thinLbl = document.getElementById('wt-legend-thin-label');
      const warnLbl = document.getElementById('wt-legend-warn-label');
      const safeLbl = document.getElementById('wt-legend-safe-label');
      if (thinLbl) thinLbl.textContent = `< ${minMm.toFixed(1)} mm (Thin)`;
      if (warnLbl) warnLbl.textContent = `${minMm.toFixed(1)}-${targetMm.toFixed(1)} mm (Warn)`;
      if (safeLbl) safeLbl.textContent = `>= ${targetMm.toFixed(1)} mm (Safe)`;
    }
  }

  function _applyMaterialOverrides(meshes) {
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

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      const tMap = computeBodyThicknessMap(mesh);
      mesh.geometry.setAttribute('aThickness', new THREE.BufferAttribute(tMap, 1));
      attachedThicknessGeometries.add(mesh.geometry);

      if (typeof deps.pushMaterialOverride === 'function') {
        deps.pushMaterialOverride('wallThickness', mesh, activeMaterial);
      } else {
        if (!localSavedMaterials.has(mesh)) {
          localSavedMaterials.set(mesh, mesh.material);
        }
        mesh.material = activeMaterial;
      }
    }
  }

  function _restoreAllMaterials() {
    if (typeof deps.popMaterialOverride === 'function') {
      deps.popMaterialOverride('wallThickness');
    } else {
      localSavedMaterials.forEach((origMat, mesh) => {
        if (mesh) mesh.material = origMat;
      });
      localSavedMaterials.clear();
    }

    attachedThicknessGeometries.forEach((geom) => {
      if (geom && typeof geom.deleteAttribute === 'function' && geom.attributes && geom.attributes.aThickness) {
        geom.deleteAttribute('aThickness');
      }
    });
    attachedThicknessGeometries.clear();

    if (activeMaterial) {
      activeMaterial.dispose();
      activeMaterial = null;
    }
  }

  /**
   * Enable or disable the Wall Thickness DFM Heatmap.
   * @param {boolean} [enable]
   * @param {{ minMm?: number, targetMm?: number, group?: THREE.Object3D | null }} [options]
   */
  function toggleWallThicknessHeatmap(enable, options = {}) {
    isActive = enable !== undefined ? Boolean(enable) : !isActive;

    if (options && typeof options.minMm === 'number' && Number.isFinite(options.minMm)) {
      minMm = Math.max(0.1, Math.min(50, options.minMm));
    }
    if (options && typeof options.targetMm === 'number' && Number.isFinite(options.targetMm)) {
      targetMm = Math.max(minMm + 0.1, Math.min(100, options.targetMm));
    }

    if (!isActive) {
      _restoreAllMaterials();
      explicitGroupRef = null;
      lastProbeThicknessMm = null;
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
      store.emit('analysisModeChanged', { mode: 'wallThickness', active: false });
      _requestRender();
      return Object.assign({}, stats);
    }

    explicitGroupRef = (options && options.group) || explicitGroupRef || null;
    const meshes = _collectMeshes(explicitGroupRef);
    _applyMaterialOverrides(meshes);
    const nextStats = computeStats(meshes);
    store.emit('analysisModeChanged', { mode: 'wallThickness', active: true, stats: nextStats });
    _requestRender();
    _showToast(`Wall Thickness Heatmap Active (< ${minMm.toFixed(1)} mm thin, >= ${targetMm.toFixed(1)} mm safe)`);
    return nextStats;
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
      const nextStats = computeStats(meshes);
      store.emit('analysisModeChanged', { mode: 'wallThickness', active: true, stats: nextStats });
      _requestRender();
      return nextStats;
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

  function dispose() {
    if (isActive) {
      toggleWallThicknessHeatmap(false);
    } else {
      _restoreAllMaterials();
    }
  }

  return {
    WALL_THICKNESS_COLORS,
    computeBodyThicknessMap,
    toggleWallThicknessHeatmap,
    setThresholds,
    probeThicknessAtPointer,
    syncClippingPlanes,
    getStats: () => Object.assign({}, stats),
    getThresholds: () => ({ minMm, targetMm }),
    isActive: () => isActive,
    getActiveMaterial: () => activeMaterial,
    getLastProbeThicknessMm: () => lastProbeThicknessMm,
    dispose
  };
}
