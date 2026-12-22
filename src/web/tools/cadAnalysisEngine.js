/**
 * QuickLook CAD Studio v4 - Advanced CAD Analysis Engine (Three.js 0.187.0 ESM)
 *
 * Wave 2B upgrades over legacy cadAnalysisEngine.js:
 * - Section clipping plane support in Draft Angle & Overhang shaders (`#include <clipping_planes_pars_vertex>`,
 *   `#include <clipping_planes_vertex>`, `#include <clipping_planes_pars_fragment>`, `#include <clipping_planes_fragment>`,
 *   `clipping: true`), plus active section planes on `activeCollisionMat` and `handleFacePick`.
 * - Hollow/concave flush-mate collision fix (`_hasTrueSolidPenetration`): erodes sample points inward along
 *   local surface normals instead of shrinking toward the bounding-box center.
 * - Precomputed 90-bin overhang angle histogram per body/model for O(1) (60 FPS) threshold slider updates.
 * - Cached per-body local centroid & volume (`WeakMap<BufferGeometry>`) so Exploded View CoM updates
 *   in O(N bodies) without re-integrating triangles on every tick.
 * - Float64 collision-free vertex welding & edge keys from `../core/meshTopology.js` in `analyzeManifoldEdges`.
 */

import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { cadStore, getUnitMeta } from '../core/cadStore.js';
import { weldMeshVertices, buildEdgeTable } from '../core/meshTopology.js';
import { escapeHtml } from '../core/sanitize.js';
import { createWallThicknessEngine } from './wallThicknessEngine.js';

export const REFERENCE_PLANES = Object.freeze({
  XY: new THREE.Vector3(0, 0, 1),
  YZ: new THREE.Vector3(1, 0, 0),
  ZX: new THREE.Vector3(0, 1, 0)
});

const WORLD_NORMAL_GLSL_HELPERS = `
  mat3 computeCofactor3(mat3 m) {
    return mat3(
      cross(m[1], m[2]),
      cross(m[2], m[0]),
      cross(m[0], m[1])
    );
  }
`;

export const DRAFT_VERTEX_SHADER = `
  #include <clipping_planes_pars_vertex>
  ${WORLD_NORMAL_GLSL_HELPERS}
  varying vec3 vNormalWorld;
  varying vec3 vPositionWorld;

  void main() {
    mat4 worldMat = modelMatrix;
    #ifdef USE_INSTANCING
      worldMat = modelMatrix * instanceMatrix;
    #endif
    mat3 upper = mat3(worldMat);
    mat3 worldNormalMat = computeCofactor3(upper);
    float detSign = dot(upper[0], cross(upper[1], upper[2])) < 0.0 ? -1.0 : 1.0;
    vNormalWorld = normalize(worldNormalMat * normal * detSign);

    vec4 worldPos = worldMat * vec4(position, 1.0);
    vPositionWorld = worldPos.xyz;
    vec4 mvPosition = viewMatrix * worldPos;
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const DRAFT_FRAGMENT_SHADER = `
  #include <clipping_planes_pars_fragment>
  uniform vec3 uPullAxis;
  uniform float uThresholdDeg;
  varying vec3 vNormalWorld;
  varying vec3 vPositionWorld;

  void main() {
    #include <clipping_planes_fragment>
    vec3 N = normalize(vNormalWorld);
    if (!gl_FrontFacing) N = -N;
    vec3 D = normalize(uPullAxis);

    float cosAlpha = dot(N, D);
    float draftAngleDeg = 90.0 - degrees(acos(clamp(abs(cosAlpha), 0.0, 1.0)));

    vec3 color = vec3(0.15, 0.75, 0.25); // Green (Safe draft)

    // Flat top/bottom faces MUST be evaluated BEFORE negative cosAlpha undercut check
    if (abs(cosAlpha) > 0.98) {
      color = vec3(0.2, 0.55, 0.9); // Blue (Flat Top/Bottom Face)
    } else if (cosAlpha < -0.01) {
      color = vec3(0.93, 0.27, 0.27); // Warning Red (Undercut / Negative Draft)
    } else if (draftAngleDeg < uThresholdDeg) {
      color = vec3(0.95, 0.75, 0.1); // Yellow (Marginal Draft)
    }

    float diffuse = max(dot(N, normalize(vec3(0.5, 0.8, 0.6))), 0.25) * 0.5 + 0.5;
    gl_FragColor = vec4(color * diffuse, 1.0);
  }
`;

export const OVERHANG_VERTEX_SHADER = `
  #include <clipping_planes_pars_vertex>
  ${WORLD_NORMAL_GLSL_HELPERS}
  varying vec3 vNormalWorld;
  varying vec3 vPositionWorld;

  void main() {
    mat4 worldMat = modelMatrix;
    #ifdef USE_INSTANCING
      worldMat = modelMatrix * instanceMatrix;
    #endif
    mat3 upper = mat3(worldMat);
    mat3 worldNormalMat = computeCofactor3(upper);
    float detSign = dot(upper[0], cross(upper[1], upper[2])) < 0.0 ? -1.0 : 1.0;
    vNormalWorld = normalize(worldNormalMat * normal * detSign);

    vec4 worldPos = worldMat * vec4(position, 1.0);
    vPositionWorld = worldPos.xyz;
    vec4 mvPosition = viewMatrix * worldPos;
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
  }
`;

export const OVERHANG_FRAGMENT_SHADER = `
  #include <clipping_planes_pars_fragment>
  uniform vec3 uUpAxis;
  uniform float uThresholdDeg;
  uniform float uWarnDeg;
  uniform float uMinBedCoord;
  uniform float uBedTol;
  uniform vec3 uSafeColor;
  varying vec3 vNormalWorld;
  varying vec3 vPositionWorld;

  void main() {
    #include <clipping_planes_fragment>
    vec3 N = normalize(vNormalWorld);
    if (!gl_FrontFacing) N = -N;
    vec3 UP = normalize(uUpAxis);

    float bedDist = dot(vPositionWorld, UP) - uMinBedCoord;
    vec3 color = uSafeColor;

    // Exclude faces resting on the build plate (world coord <= minBed + bedTol)
    if (bedDist > uBedTol) {
      float downDot = -dot(N, UP);
      if (downDot > 0.0) {
        float overhangDeg = degrees(asin(clamp(downDot, 0.0, 1.0)));
        if (overhangDeg > uThresholdDeg) {
          color = vec3(0.937, 0.267, 0.267); // Critical Red (#ef4444)
        } else if (overhangDeg >= uWarnDeg) {
          color = vec3(0.961, 0.620, 0.043); // Warning Amber (#f59e0b)
        }
      }
    }

    float diffuse = max(dot(N, normalize(vec3(0.45, 0.8, 0.55))), 0.22) * 0.55 + 0.45;
    gl_FragColor = vec4(color * diffuse, 1.0);
  }
`;

const SURFACE_MATE_EPS = 1e-3;
const OVERHANG_BED_TOL = 0.25;
const OVERHANG_HISTOGRAM_BINS = 90;
const SECTION_CLIP_EPS = 1e-4;

/**
 * Normalize density to kg/mm^3.
 * Inputs in g/cm^3 (e.g., Steel 7.85) convert via * 1e-6; inputs already in kg/mm^3 pass through.
 * @param {unknown} val
 * @returns {number|null}
 */
export function normalizeDensityToKgPerMm3(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num > 0.01 ? (num * 1e-6) : num;
}

/**
 * Dynamic Draft Angle Graduation Algorithm for Legend HUD.
 * @param {number} thresholdDeg
 */
export function calculateDraftTicks(thresholdDeg) {
  const T = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || 3.0));
  let step = 1.0;
  if (T <= 0.75) step = 0.25;
  else if (T <= 1.5) step = 0.5;
  else if (T <= 5.0) step = 1.0;
  else if (T <= 12.0) step = 2.0;
  else if (T <= 25.0) step = 5.0;
  else if (T <= 40.0) step = 10.0;
  else step = 15.0;

  const allTicks = [{
    value: 0, angle: 0, label: '0.0°', percent: 50.0, pct: 50.0, isZero: true, isMajor: true
  }];

  let k = 1;
  while (k * step < T - (step * 0.2)) {
    const posVal = Math.round(k * step * 100) / 100;
    const negVal = -posVal;
    const decimals = step < 1 ? (step === 0.25 ? 2 : 1) : (posVal % 1 !== 0 ? 1 : 0);

    const posPct = Math.min(100, Math.max(0, Math.round((50.0 + (posVal / T) * 50.0) * 100) / 100));
    allTicks.push({
      value: posVal, angle: posVal, label: `+${posVal.toFixed(decimals)}°`,
      percent: posPct, pct: posPct, isZero: false, isMajor: false
    });

    const negPct = Math.min(100, Math.max(0, Math.round((50.0 + (negVal / T) * 50.0) * 100) / 100));
    allTicks.push({
      value: negVal, angle: negVal, label: `${negVal.toFixed(decimals)}°`,
      percent: negPct, pct: negPct, isZero: false, isMajor: false
    });
    k++;
  }

  const boundDecimals = T < 1 ? (step === 0.25 ? 2 : 1) : (T % 1 !== 0 ? 1 : 0);
  allTicks.push({ value: -T, angle: -T, label: `-${T.toFixed(boundDecimals)}°`, percent: 0.0, pct: 0.0, isZero: false, isMajor: true });
  allTicks.push({ value: T, angle: T, label: `+${T.toFixed(boundDecimals)}°`, percent: 100.0, pct: 100.0, isZero: false, isMajor: true });

  allTicks.sort((a, b) => a.angle - b.angle);

  const uniqueTicks = [];
  for (let i = 0; i < allTicks.length; i++) {
    const cur = allTicks[i];
    if (uniqueTicks.length === 0) {
      uniqueTicks.push(cur);
    } else {
      const prev = uniqueTicks[uniqueTicks.length - 1];
      if (Math.abs(cur.angle - prev.angle) >= 1e-4) uniqueTicks.push(cur);
      else if (cur.isZero || cur.isMajor) uniqueTicks[uniqueTicks.length - 1] = cur;
    }
  }

  if (uniqueTicks.length > 0) {
    uniqueTicks[0].angle = -T; uniqueTicks[0].value = -T; uniqueTicks[0].percent = 0.0; uniqueTicks[0].pct = 0.0;
    const last = uniqueTicks[uniqueTicks.length - 1];
    last.angle = T; last.value = T; last.percent = 100.0; last.pct = 100.0;
  }

  const zero = uniqueTicks.find((t) => t.isZero || Math.abs(t.angle) < 1e-4);
  if (zero) {
    zero.angle = 0; zero.value = 0; zero.percent = 50.0; zero.pct = 50.0;
    zero.isZero = true; zero.isMajor = true; zero.label = '0.0°';
  }

  return { threshold: T, step, ticks: uniqueTicks };
}

/**
 * @typedef {Object} CadAnalysisEngineDeps
 * @property {any} [store]
 * @property {THREE.Scene|null} [scene]
 * @property {() => THREE.Scene|null} [getScene]
 * @property {any} [camera]
 * @property {() => any} [getCamera]
 * @property {any} [controls]
 * @property {() => any} [getControls]
 * @property {any} [cameraFraming]
 * @property {THREE.Object3D|null} [modelGroup]
 * @property {() => THREE.Object3D|null} [getModelGroup]
 * @property {any[]} [modelBodies]
 * @property {() => any[]} [getModelBodies]
 * @property {() => THREE.Plane[]} [getActiveSectionPlanes]
 * @property {any} [sectionEngine]
 * @property {any} [materialsEngine]
 * @property {(volMm3: number) => string} [formatVol]
 * @property {(payload: Record<string, any>) => boolean | void} [postHostMessage]
 * @property {() => void} [requestRender]
 * @property {(msg: string) => void} [showToast]
 */

/**
 * Create an isolated CAD Analysis Engine instance.
 * @param {CadAnalysisEngineDeps} [deps]
 */
export function createCadAnalysisEngine(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {WeakMap<THREE.Mesh, { baseMaterial: any, stack: Array<{ mode: string, material: any }> }>} */
  const materialStacks = new WeakMap();
  /** @type {Map<string, Set<THREE.Mesh>>} */
  const activeModeMeshes = new Map();

  // Per-geometry local CoM + volume cache (O(1) on Exploded View ticks)
  /** @type {WeakMap<THREE.BufferGeometry, { version: number, localCentroid: THREE.Vector3, localVolumeMm3: number, isVolumetric: boolean }>} */
  const localMassCache = new WeakMap();
  let comIntegrationCount = 0;
  let comCacheHitCount = 0;

  // 90-bin overhang angle histogram cache (O(1) on threshold slider drags)
  /** @type {{ axis: string, minBedCoord: number, totalTriangles: number, totalAreaMm2: number, triBins: Uint32Array, areaBins: Float64Array, meshIds: string } | null} */
  let cachedOverhangHistogram = null;
  let overhangHistogramBuildCount = 0;

  // Collision state
  let isCollisionActive = false;
  /** @type {any[]} */
  let collisionResults = [];
  /** @type {THREE.Object3D[]} */
  let collisionHighlightMeshes = [];
  /** @type {THREE.MeshStandardMaterial|null} */
  let activeCollisionMat = null;
  /** @type {THREE.MeshStandardMaterial|null} */
  let activeCollisionGhostMat = null;
  let focusedCollisionPairIndex = -1;

  // CoM state
  let isComGizmoActive = false;
  /** @type {THREE.Group|null} */
  let comGizmoGroup = null;
  let comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };

  // Draft angle state
  let isDraftAngleActive = false;
  const currentPullVector = new THREE.Vector3(0, 0, 1);
  let currentPullReference = 'XY';
  let isPullFlipped = false;
  let draftThresholdDeg = 3.0;
  let isPickingDraftFace = false;
  /** @type {THREE.ArrowHelper|null} */
  let draftPullArrow = null;
  /** @type {THREE.ShaderMaterial|null} */
  let activeDraftShaderMat = null;

  // Overhang state (synced initially with global Up-Axis)
  let isOverhangActive = false;
  let overhangThresholdDeg = 45;
  let overhangAxis = String(store.get('effectiveUpAxis') || 'Y').toUpperCase().includes('Z') ? 'Z' : 'Y';
  /** @type {THREE.Object3D|null} */
  let overhangExplicitGroup = null;
  let overhangStats = {
    overhangTriangles: 0,
    totalTriangles: 0,
    overhangAreaMm2: 0,
    totalAreaMm2: 0,
    overhangPercent: 0,
    thresholdDeg: 45,
    axis: overhangAxis
  };
  /** @type {THREE.ShaderMaterial|null} */
  let activeOverhangMaterial = null;

  // Manifold state
  let isManifoldActive = false;
  let manifoldStats = {
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    isWatertight: true,
    isManifold: true
  };
  /** @type {THREE.Group|null} */
  let manifoldOverlayGroup = null;

  /** @type {Array<() => void>} */
  const unsubscribers = [];

  // =========================================================================
  // Dependency Accessors
  // =========================================================================
  function _getScene() {
    if (typeof deps.getScene === 'function') return deps.getScene();
    if (deps.scene) return deps.scene;
    return store.get('scene') || null;
  }

  function _getCamera() {
    if (typeof deps.getCamera === 'function') return deps.getCamera();
    if (deps.camera) return deps.camera;
    return store.get('camera') || null;
  }

  function _getControls() {
    if (typeof deps.getControls === 'function') return deps.getControls();
    if (deps.controls) return deps.controls;
    return store.get('controls') || null;
  }

  /** @param {Record<string, any>} payload */
  function _postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      return deps.postHostMessage(payload) !== false;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
      return true;
    }
    return false;
  }

  function _getModelGroup() {
    if (typeof deps.getModelGroup === 'function') return deps.getModelGroup();
    if (deps.modelGroup) return deps.modelGroup;
    return store.get('modelGroup') || null;
  }

  function _getModelBodies() {
    if (typeof deps.getModelBodies === 'function') return deps.getModelBodies() || [];
    if (Array.isArray(deps.modelBodies)) return deps.modelBodies;
    const b = store.get('modelBodies');
    return Array.isArray(b) ? b : [];
  }

  /** @returns {THREE.Plane[]} */
  function _getActiveSectionPlanes() {
    if (typeof deps.getActiveSectionPlanes === 'function') {
      const planes = deps.getActiveSectionPlanes();
      if (Array.isArray(planes)) {
        return planes.filter((p) => p && typeof p.distanceToPoint === 'function');
      }
    }
    if (deps.sectionEngine && typeof deps.sectionEngine.getActiveSectionPlanes === 'function') {
      const planes = deps.sectionEngine.getActiveSectionPlanes();
      if (Array.isArray(planes)) {
        return planes.filter((p) => p && typeof p.distanceToPoint === 'function');
      }
    }
    const storePlanes = store.get('activeSectionPlanes');
    if (Array.isArray(storePlanes) && storePlanes.length > 0) {
      return storePlanes.filter((p) => p && typeof p.distanceToPoint === 'function');
    }
    if (store.get('isSectionActive') === true) {
      /** @type {THREE.Plane[]} */
      const out = [];
      const p1 = store.get('sectionPlane');
      if (p1 && typeof p1.distanceToPoint === 'function') out.push(p1);
      const p2 = store.get('secondarySectionPlane');
      if (p2 && typeof p2.distanceToPoint === 'function') out.push(p2);
      return out;
    }
    return [];
  }

  function _isPointClipped(pt) {
    if (!pt) return false;
    const planes = _getActiveSectionPlanes();
    for (let i = 0; i < planes.length; i++) {
      if (planes[i].distanceToPoint(pt) < -SECTION_CLIP_EPS) return true;
    }
    return false;
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  function _requestRender() {
    store.emit('renderRequested');
    if (typeof deps.requestRender === 'function') deps.requestRender();
  }

  function _emitAnalysisChange(mode, active) {
    store.emit('analysisModeChanged', { mode, active });
    _requestRender();
  }

  function syncClippingPlanes() {
    const planes = _getActiveSectionPlanes();
    if (activeDraftShaderMat) {
      activeDraftShaderMat.clippingPlanes = planes;
      activeDraftShaderMat.needsUpdate = true;
    }
    if (activeOverhangMaterial) {
      activeOverhangMaterial.clippingPlanes = planes;
      activeOverhangMaterial.needsUpdate = true;
    }
    if (activeCollisionMat) {
      activeCollisionMat.clippingPlanes = planes;
      activeCollisionMat.needsUpdate = true;
    }
    if (activeCollisionGhostMat) {
      activeCollisionGhostMat.clippingPlanes = planes;
      activeCollisionGhostMat.needsUpdate = true;
    }
    wallThicknessEngine.syncClippingPlanes();
  }

  // =========================================================================
  // Unified Material Stack Manager
  // =========================================================================
  function _resolveMesh(bodyOrMesh) {
    if (!bodyOrMesh) return null;
    if (bodyOrMesh.isMesh) return bodyOrMesh;
    if (bodyOrMesh.mesh && bodyOrMesh.mesh.isMesh) return bodyOrMesh.mesh;
    return null;
  }

  function pushMaterialOverride(mode, bodyOrMesh, mat) {
    const mesh = _resolveMesh(bodyOrMesh);
    if (!mode || !mesh || !mat) return false;

    let entry = materialStacks.get(mesh);
    if (!entry) {
      entry = { baseMaterial: mesh.material, stack: [] };
      materialStacks.set(mesh, entry);
    }

    const existingIdx = entry.stack.findIndex((item) => item.mode === mode);
    if (existingIdx !== -1) entry.stack[existingIdx].material = mat;
    else entry.stack.push({ mode, material: mat });

    mesh.material = entry.stack[entry.stack.length - 1].material;

    let modeSet = activeModeMeshes.get(mode);
    if (!modeSet) {
      modeSet = new Set();
      activeModeMeshes.set(mode, modeSet);
    }
    modeSet.add(mesh);
    return true;
  }

  function popMaterialOverride(mode, optionalBodyOrMesh) {
    if (!mode) return;
    const singleMesh = _resolveMesh(optionalBodyOrMesh);
    const modeSet = activeModeMeshes.get(mode);
    const targets = singleMesh ? [singleMesh] : (modeSet ? Array.from(modeSet) : []);

    for (let i = 0; i < targets.length; i++) {
      const mesh = targets[i];
      const entry = materialStacks.get(mesh);
      if (entry) {
        const idx = entry.stack.findIndex((item) => item.mode === mode);
        if (idx !== -1) entry.stack.splice(idx, 1);
        if (entry.stack.length > 0) {
          mesh.material = entry.stack[entry.stack.length - 1].material;
        } else {
          mesh.material = entry.baseMaterial;
          materialStacks.delete(mesh);
        }
      }
      if (modeSet) modeSet.delete(mesh);
    }

    if (!singleMesh || (modeSet && modeSet.size === 0)) {
      activeModeMeshes.delete(mode);
    }
  }

  function getOriginalMaterial(bodyOrMesh) {
    const mesh = _resolveMesh(bodyOrMesh);
    if (!mesh) return null;
    const entry = materialStacks.get(mesh);
    return entry ? entry.baseMaterial : mesh.material;
  }

  function collectTargetMeshes(explicitGroup = null) {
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

    const group = explicitGroup || _getModelGroup();
    if (group && typeof group.traverse === 'function') {
      group.traverse((child) => addMesh(child));
    }
    if (meshes.length === 0) {
      const bodies = _getModelBodies();
      for (let i = 0; i < bodies.length; i++) {
        if (bodies[i] && bodies[i].mesh) addMesh(bodies[i].mesh);
      }
    }
    return meshes;
  }

  // =========================================================================
  // 1. Interference & Collision Detection (Normal-Erosion Hollow Mate Fix)
  // =========================================================================
  function _isPointInsideClosedMesh(worldPt, mesh, bvh, invMatrixWorld) {
    const localPt = worldPt.clone().applyMatrix4(invMatrixWorld);
    const rayDir = new THREE.Vector3(0.976187, 0.195237, 0.097619).normalize();
    const ray = new THREE.Ray(localPt, rayDir);

    if (bvh && typeof bvh.raycast === 'function') {
      const hits = bvh.raycast(ray, THREE.DoubleSide);
      if (!hits || hits.length === 0) return false;
      hits.sort((a, b) => a.distance - b.distance);
      let crossings = 0;
      let lastDist = -1;
      for (let i = 0; i < hits.length; i++) {
        const d = hits[i].distance;
        if (d > 1e-5 && Math.abs(d - lastDist) > 1e-4) {
          crossings++;
          lastDist = d;
        }
      }
      return (crossings & 1) === 1;
    }

    const rc = new THREE.Raycaster(worldPt, rayDir, 1e-5, Infinity);
    const mat = /** @type {any} */ (mesh.material);
    const origSide = mat ? mat.side : THREE.FrontSide;
    if (mat) mat.side = THREE.DoubleSide;
    const hits = rc.intersectObject(mesh, false);
    if (mat) mat.side = origSide;
    if (!hits || hits.length === 0) return false;
    let crossings = 0;
    let lastDist = -1;
    for (let i = 0; i < hits.length; i++) {
      if (Math.abs(hits[i].distance - lastDist) > 1e-4) {
        crossings++;
        lastDist = hits[i].distance;
      }
    }
    return (crossings & 1) === 1;
  }

  function estimateTrueOverlapVolume(ctxA, ctxB, overlapBox) {
    const size = overlapBox.getSize(new THREE.Vector3());
    const aabbVol = size.x * size.y * size.z;
    if (aabbVol <= 0) return { volumeMm3: 0, interiorHits: 0, aabbVolMm3: 0 };

    const N = 8;
    const dx = size.x / N;
    const dy = size.y / N;
    const dz = size.z / N;
    const cellVol = dx * dy * dz;
    const pt = new THREE.Vector3();
    let hits = 0;

    for (let ix = 0; ix < N; ix++) {
      const px = overlapBox.min.x + (ix + 0.5) * dx;
      for (let iy = 0; iy < N; iy++) {
        const py = overlapBox.min.y + (iy + 0.5) * dy;
        for (let iz = 0; iz < N; iz++) {
          const pz = overlapBox.min.z + (iz + 0.5) * dz;
          pt.set(px, py, pz);
          if (_isPointInsideClosedMesh(pt, ctxA.mesh, ctxA.bvh, ctxA.invMatrixWorld) &&
              _isPointInsideClosedMesh(pt, ctxB.mesh, ctxB.bvh, ctxB.invMatrixWorld)) {
            hits++;
          }
        }
      }
    }

    return { volumeMm3: hits * cellVol, interiorHits: hits, aabbVolMm3: aabbVol };
  }

  /**
   * Tests whether sample surface points of `srcCtx` inside `overlapBox`, when eroded inward
   * along their local outward surface normal by `erodeDist`, lie strictly inside `dstCtx`.
   * Unlike bounding-box-center shrinking, normal erosion never pulls concave/hollow inner walls
   * outward into a flush mating part.
   */
  function _hasNormalErodedPenetration(srcCtx, dstCtx, overlapBox, erodeDist) {
    const geom = srcCtx.geom;
    const pos = geom && geom.attributes && geom.attributes.position;
    if (!pos || pos.count < 3) return false;

    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount <= 0) return false;

    const expandedBox = overlapBox.clone().expandByScalar(erodeDist * 4);
    const matWorld = srcCtx.mesh.matrixWorld;
    const detSign = matWorld.determinant() < 0 ? -1 : 1;

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    const samplePt = new THREE.Vector3();

    const stride = Math.max(1, Math.floor(triCount / 512));
    let tested = 0;
    const maxTests = 256;

    for (let t = 0; t < triCount && tested < maxTests; t += stride) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      v0.fromBufferAttribute(pos, i0).applyMatrix4(matWorld);
      v1.fromBufferAttribute(pos, i1).applyMatrix4(matWorld);
      v2.fromBufferAttribute(pos, i2).applyMatrix4(matWorld);

      // Quick reject triangle outside overlapBox
      if (Math.max(v0.x, v1.x, v2.x) < expandedBox.min.x || Math.min(v0.x, v1.x, v2.x) > expandedBox.max.x) continue;
      if (Math.max(v0.y, v1.y, v2.y) < expandedBox.min.y || Math.min(v0.y, v1.y, v2.y) > expandedBox.max.y) continue;
      if (Math.max(v0.z, v1.z, v2.z) < expandedBox.min.z || Math.min(v0.z, v1.z, v2.z) > expandedBox.max.z) continue;

      e1.subVectors(v1, v0);
      e2.subVectors(v2, v0);
      nrm.crossVectors(e1, e2);
      const nLen = nrm.length();
      if (nLen < 1e-10) continue;
      nrm.multiplyScalar(detSign / nLen);

      // Centroid eroded inward along local surface normal
      samplePt.copy(v0).add(v1).add(v2).multiplyScalar(1 / 3).addScaledVector(nrm, -erodeDist);
      tested++;
      if (_isPointInsideClosedMesh(samplePt, dstCtx.mesh, dstCtx.bvh, dstCtx.invMatrixWorld)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Checks whether two meshes with intersecting geometry truly penetrate (vs zero-clearance flush mate,
   * including hollow/concave assemblies).
   */
  function _hasTrueSolidPenetration(ctxA, ctxB, overlapBox, volEst) {
    if (volEst.interiorHits > 0) return true;
    const erodeDist = SURFACE_MATE_EPS * 2;
    if (_hasNormalErodedPenetration(ctxB, ctxA, overlapBox, erodeDist)) return true;
    if (_hasNormalErodedPenetration(ctxA, ctxB, overlapBox, erodeDist)) return true;
    return false;
  }

  function checkAssemblyInterferences(explicitBodies = null) {
    clearCollisionHighlights();
    collisionResults = [];

    const allBodies = Array.isArray(explicitBodies) ? explicitBodies : _getModelBodies();
    if (!allBodies || allBodies.length < 2) {
      _showToast('At least 2 bodies required for collision check');
      renderCollisionResultsUI();
      return [];
    }

    const bodies = allBodies.filter((b) => b && b.mesh && b.mesh.visible);
    const n = bodies.length;
    if (n < 2) {
      renderCollisionResultsUI();
      return [];
    }

    const bodyCtxs = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      b.mesh.updateMatrixWorld(true);
      const geom = /** @type {any} */ (b.mesh.geometry);
      let bvh = null;
      if (geom && geom.attributes && geom.attributes.position && geom.attributes.position.count > 0) {
        if (!geom.boundsTree) {
          try { geom.boundsTree = new MeshBVH(geom); } catch (_) { bvh = null; }
        }
        bvh = geom.boundsTree || null;
      }
      bodyCtxs[i] = {
        body: b,
        index: i,
        mesh: b.mesh,
        geom,
        bvh,
        box: new THREE.Box3().setFromObject(b.mesh),
        invMatrixWorld: new THREE.Matrix4().copy(b.mesh.matrixWorld).invert()
      };
    }

    const overlapSize = new THREE.Vector3();
    const matAtoB = new THREE.Matrix4();

    for (let i = 0; i < n; i++) {
      const ctxA = bodyCtxs[i];
      for (let j = i + 1; j < n; j++) {
        const ctxB = bodyCtxs[j];

        if (!ctxA.box.intersectsBox(ctxB.box)) continue;

        const overlapBox = ctxA.box.clone().intersect(ctxB.box);
        overlapBox.getSize(overlapSize);

        if (overlapSize.x <= SURFACE_MATE_EPS ||
            overlapSize.y <= SURFACE_MATE_EPS ||
            overlapSize.z <= SURFACE_MATE_EPS) {
          continue;
        }

        if (ctxA.bvh && ctxB.geom) {
          matAtoB.multiplyMatrices(ctxA.invMatrixWorld, ctxB.mesh.matrixWorld);
          if (!ctxA.bvh.intersectsGeometry(ctxB.geom, matAtoB)) {
            continue;
          }
        }

        const volEst = estimateTrueOverlapVolume(ctxA, ctxB, overlapBox);
        if (!_hasTrueSolidPenetration(ctxA, ctxB, overlapBox, volEst)) {
          continue;
        }

        const bA = ctxA.body;
        const bB = ctxB.body;
        const reportedVolMm3 = volEst.volumeMm3 > 0 ? volEst.volumeMm3 : Math.min(volEst.aabbVolMm3, volEst.aabbVolMm3 * 0.25);

        collisionResults.push({
          bodyIndexA: bA.id !== undefined ? bA.id : (bA.bodyId !== undefined ? bA.bodyId : i),
          bodyIndexB: bB.id !== undefined ? bB.id : (bB.bodyId !== undefined ? bB.bodyId : j),
          nameA: bA.name || `Body ${i + 1}`,
          nameB: bB.name || `Body ${j + 1}`,
          overlapBox,
          overlapCenter: overlapBox.getCenter(new THREE.Vector3()),
          overlapVolMm3: reportedVolMm3,
          aabbOverlapVolMm3: volEst.aabbVolMm3
        });
      }
    }

    if (collisionResults.length > 0) {
      isCollisionActive = true;
      highlightCollisions(allBodies);
      _showToast(`Detected ${collisionResults.length} part interference(s)`);
    } else {
      isCollisionActive = false;
      _showToast('No part collisions detected. All clearances nominal.');
    }

    renderCollisionResultsUI();
    _emitAnalysisChange('collision', isCollisionActive);
    return collisionResults;
  }

  function highlightCollisions(bodiesOverride = null) {
    clearCollisionHighlights();
    const scene = _getScene();
    const sectionPlanes = _getActiveSectionPlanes();

    activeCollisionMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x991b1b,
      emissiveIntensity: 0.6,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthTest: true,
      clippingPlanes: sectionPlanes
    });
    activeCollisionMat.userData.isAnalysisOverride = true;

    const affectedBodyIds = new Set();
    for (let i = 0; i < collisionResults.length; i++) {
      const res = collisionResults[i];
      affectedBodyIds.add(res.bodyIndexA);
      affectedBodyIds.add(res.bodyIndexB);

      if (scene) {
        const boxGeom = new THREE.BoxGeometry(
          Math.max(res.overlapBox.max.x - res.overlapBox.min.x, 0.5),
          Math.max(res.overlapBox.max.y - res.overlapBox.min.y, 0.5),
          Math.max(res.overlapBox.max.z - res.overlapBox.min.z, 0.5)
        );
        const boxEdges = new THREE.EdgesGeometry(boxGeom);
        boxGeom.dispose();

        const wireMesh = new THREE.LineSegments(
          boxEdges,
          new THREE.LineBasicMaterial({ color: 0xff0000, linewidth: 2 })
        );
        wireMesh.position.copy(res.overlapCenter);
        wireMesh.userData._isAnalysisOverlay = true;
        scene.add(wireMesh);
        collisionHighlightMeshes.push(wireMesh);
      }
    }

    const bodies = Array.isArray(bodiesOverride) ? bodiesOverride : _getModelBodies();
    for (let idx = 0; idx < bodies.length; idx++) {
      const b = bodies[idx];
      if (!b || !b.mesh) continue;
      const bId = b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : idx);
      if (affectedBodyIds.has(bId) || (b.bodyId !== undefined && affectedBodyIds.has(b.bodyId))) {
        pushMaterialOverride('collision', b.mesh, activeCollisionMat);
      }
    }
  }

  function clearCollisionHighlights() {
    popMaterialOverride('collision');
    popMaterialOverride('collisionGhost');
    if (activeCollisionMat) {
      activeCollisionMat.dispose();
      activeCollisionMat = null;
    }
    if (activeCollisionGhostMat) {
      activeCollisionGhostMat.dispose();
      activeCollisionGhostMat = null;
    }
    const scene = _getScene();
    for (let i = 0; i < collisionHighlightMeshes.length; i++) {
      const m = /** @type {any} */ (collisionHighlightMeshes[i]);
      if (scene) scene.remove(m);
      if (m.geometry) m.geometry.dispose();
      if (m.material) m.material.dispose();
    }
    collisionHighlightMeshes = [];
    focusedCollisionPairIndex = -1;
    isCollisionActive = false;
    _emitAnalysisChange('collision', false);
  }

  /**
   * Isolate/ghost non-colliding bodies, highlight the exact colliding pair,
   * and frame the camera smoothly on their intersection bounding box.
   * @param {number} pairIndex
   */
  function focusCollisionPair(pairIndex) {
    const idx = Math.floor(Number(pairIndex));
    if (!Number.isInteger(idx) || idx < 0 || idx >= collisionResults.length) {
      return null;
    }

    const res = collisionResults[idx];
    clearCollisionHighlights();
    focusedCollisionPairIndex = idx;
    isCollisionActive = true;

    const scene = _getScene();
    const sectionPlanes = _getActiveSectionPlanes();

    activeCollisionMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x991b1b,
      emissiveIntensity: 0.65,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthTest: true,
      clippingPlanes: sectionPlanes
    });
    activeCollisionMat.userData.isAnalysisOverride = true;

    activeCollisionGhostMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
      clippingPlanes: sectionPlanes
    });
    activeCollisionGhostMat.userData.isAnalysisOverride = true;

    if (scene && res.overlapBox) {
      const boxGeom = new THREE.BoxGeometry(
        Math.max(res.overlapBox.max.x - res.overlapBox.min.x, 0.5),
        Math.max(res.overlapBox.max.y - res.overlapBox.min.y, 0.5),
        Math.max(res.overlapBox.max.z - res.overlapBox.min.z, 0.5)
      );
      const boxEdges = new THREE.EdgesGeometry(boxGeom);
      boxGeom.dispose();
      const wireMesh = new THREE.LineSegments(
        boxEdges,
        new THREE.LineBasicMaterial({ color: 0xf97316, linewidth: 2 })
      );
      wireMesh.position.copy(res.overlapCenter);
      wireMesh.userData._isAnalysisOverlay = true;
      scene.add(wireMesh);
      collisionHighlightMeshes.push(wireMesh);
    }

    const bodies = _getModelBodies();
    const pairBox = new THREE.Box3();
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh) continue;
      const bId = b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : i);
      const isPairMember =
        bId === res.bodyIndexA ||
        bId === res.bodyIndexB ||
        (b.bodyId !== undefined && (b.bodyId === res.bodyIndexA || b.bodyId === res.bodyIndexB));

      if (isPairMember) {
        pushMaterialOverride('collision', b.mesh, activeCollisionMat);
        b.mesh.updateMatrixWorld(true);
        pairBox.expandByObject(b.mesh);
      } else {
        pushMaterialOverride('collisionGhost', b.mesh, activeCollisionGhostMat);
      }
    }

    const focusBox = (res.overlapBox && !res.overlapBox.isEmpty())
      ? res.overlapBox.clone()
      : pairBox.clone();
    const overlapSize = focusBox.getSize(new THREE.Vector3());
    const minExtent = Math.max(overlapSize.x, overlapSize.y, overlapSize.z);
    if (minExtent < 4 && !pairBox.isEmpty()) {
      const pairDiag = pairBox.min.distanceTo(pairBox.max);
      focusBox.expandByScalar(Math.max(pairDiag * 0.12, 2));
    }

    const center = res.overlapCenter ? res.overlapCenter.clone() : focusBox.getCenter(new THREE.Vector3());
    const camera = _getCamera();
    const controls = _getControls();

    if (deps.cameraFraming && typeof deps.cameraFraming.tweenCamera === 'function' && camera) {
      const viewDir = (controls && controls.target)
        ? camera.position.clone().sub(controls.target)
        : new THREE.Vector3(1, 0.85, 1);
      if (viewDir.lengthSq() < 1e-6) viewDir.set(1, 0.85, 1);
      viewDir.normalize();
      const dist = typeof deps.cameraFraming.computeSafeCameraDistance === 'function'
        ? deps.cameraFraming.computeSafeCameraDistance(focusBox, 1.6)
        : Math.max(focusBox.min.distanceTo(focusBox.max) * 2.2, 20);
      const targetPos = center.clone().addScaledVector(viewDir, dist);
      deps.cameraFraming.tweenCamera(targetPos, center, camera.up.clone(), 300);
    } else if (camera) {
      const viewDir = (controls && controls.target)
        ? camera.position.clone().sub(controls.target)
        : new THREE.Vector3(1, 0.85, 1);
      if (viewDir.lengthSq() < 1e-6) viewDir.set(1, 0.85, 1);
      viewDir.normalize();
      const diag = Math.max(focusBox.min.distanceTo(focusBox.max), 10);
      camera.position.copy(center).addScaledVector(viewDir, diag * 2.0);
      if (controls && controls.target) {
        controls.target.copy(center);
        if (typeof controls.update === 'function') controls.update();
      } else if (typeof camera.lookAt === 'function') {
        camera.lookAt(center);
      }
    }

    renderCollisionResultsUI();
    _emitAnalysisChange('collision', true);
    _showToast(`Focused interference #${idx + 1}: ${res.nameA} <-> ${res.nameB}`);
    return { index: idx, pair: res, center };
  }

  function renderCollisionResultsUI() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const container = document.getElementById('collision-results');
    if (!container) return;

    if (collisionResults.length === 0) {
      container.innerHTML = `
        <div style="padding: 10px; color: var(--token-text-muted); font-size: 11px; text-align: center; border: 1px dashed var(--token-border-subtle); border-radius: 6px;">
          No collisions detected. Click "Scan Interferences" to audit assembly clearance.
        </div>
      `;
      return;
    }

    let html = '<div style="display: flex; flex-direction: column; gap: 6px;">';
    for (let idx = 0; idx < collisionResults.length; idx++) {
      const c = collisionResults[idx];
      const volFormatted = typeof deps.formatVol === 'function'
        ? deps.formatVol(c.overlapVolMm3)
        : `${c.overlapVolMm3.toFixed(1)} mm³`;
      const isFocused = idx === focusedCollisionPairIndex;
      const borderCol = isFocused ? 'var(--token-accent, #EA580C)' : 'var(--token-status-error-border)';
      html += `
        <button type="button" class="collision-pair-row collision-item${isFocused ? ' active' : ''}" data-pair-index="${idx}" style="display: flex; flex-direction: column; align-items: stretch; gap: 4px; width: 100%; text-align: left; cursor: pointer; background: var(--token-status-error-bg); border: 1px solid ${borderCol}; border-radius: 6px; padding: 8px; color: var(--token-text-primary);">
          <div style="display: flex; justify-content: space-between; align-items: center; width: 100%; gap: 8px; font-weight: 600; font-size: 11.5px; color: var(--token-status-error-text);">
            <span>#${idx + 1} Interference</span>
            <span style="font-variant-numeric: tabular-nums; white-space: nowrap;">Vol: ${escapeHtml(volFormatted)}</span>
          </div>
          <div style="font-size: 10.5px; color: var(--token-text-primary); word-break: break-word; line-height: 1.35;">
            ${escapeHtml(c.nameA)} <span style="color: var(--token-status-error-text);">&lt;-&gt;</span> ${escapeHtml(c.nameB)}
          </div>
        </button>
      `;
    }
    html += '</div>';
    container.innerHTML = html;

    if (!container.dataset.boundCollisionPairClick) {
      container.dataset.boundCollisionPairClick = '1';
      container.addEventListener('click', (ev) => {
        const target = /** @type {HTMLElement | null} */ (ev.target);
        const row = target && typeof target.closest === 'function'
          ? /** @type {HTMLElement | null} */ (target.closest('.collision-pair-row'))
          : null;
        if (!row) return;
        const idx = Number(row.getAttribute('data-pair-index'));
        if (Number.isInteger(idx)) focusCollisionPair(idx);
      });
    }
  }

  // =========================================================================
  // 2. 3D Center of Mass (Cached Local Centroid & Volume for O(N) Exploded Ticks)
  // =========================================================================
  function _getOrComputeLocalMassProps(geom) {
    const pos = geom && geom.attributes && geom.attributes.position;
    if (!pos || pos.count < 3) return null;

    const version = typeof pos.version === 'number' ? pos.version : 0;
    const cached = localMassCache.get(geom);
    if (cached && cached.version === version) {
      comCacheHitCount++;
      return cached;
    }

    comIntegrationCount++;
    const index = geom.index;
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    if (triCount <= 0) return null;

    const refIdx = index ? index.getX(0) : 0;
    const p0x = pos.getX(refIdx);
    const p0y = pos.getY(refIdx);
    const p0z = pos.getZ(refIdx);

    let signedVol6 = 0;
    let sumVx = 0, sumVy = 0, sumVz = 0;
    let totalArea2 = 0;
    let sumAx = 0, sumAy = 0, sumAz = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

      const ax = pos.getX(i0) - p0x, ay = pos.getY(i0) - p0y, az = pos.getZ(i0) - p0z;
      const bx = pos.getX(i1) - p0x, by = pos.getY(i1) - p0y, bz = pos.getZ(i1) - p0z;
      const cx = pos.getX(i2) - p0x, cy = pos.getY(i2) - p0y, cz = pos.getZ(i2) - p0z;

      const bxcx = by * cz - bz * cy;
      const bxcy = bz * cx - bx * cz;
      const bxcz = bx * cy - by * cx;
      const v6 = ax * bxcx + ay * bxcy + az * bxcz;

      signedVol6 += v6;
      sumVx += v6 * (ax + bx + cx) * 0.25;
      sumVy += v6 * (ay + by + cy) * 0.25;
      sumVz += v6 * (az + bz + cz) * 0.25;

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const area2 = Math.sqrt(nx * nx + ny * ny + nz * nz);

      if (area2 > 0) {
        totalArea2 += area2;
        sumAx += area2 * (ax + bx + cx) / 3.0;
        sumAy += area2 * (ay + by + cy) / 3.0;
        sumAz += area2 * (az + bz + cz) / 3.0;
      }
    }

    const localCentroid = new THREE.Vector3();
    let localVolumeMm3 = 0;
    let isVolumetric = false;

    if (Math.abs(signedVol6) > 1e-6) {
      localCentroid.set(p0x + sumVx / signedVol6, p0y + sumVy / signedVol6, p0z + sumVz / signedVol6);
      localVolumeMm3 = Math.abs(signedVol6) / 6.0;
      isVolumetric = true;
    } else if (totalArea2 > 1e-6) {
      localCentroid.set(p0x + sumAx / totalArea2, p0y + sumAy / totalArea2, p0z + sumAz / totalArea2);
    } else {
      return null;
    }

    const entry = { version, localCentroid, localVolumeMm3, isVolumetric };
    localMassCache.set(geom, entry);
    return entry;
  }

  function computeGeometryCentroidAndVolume(mesh) {
    const geom = mesh && mesh.geometry;
    if (!geom) return null;
    mesh.updateMatrixWorld(true);
    const local = _getOrComputeLocalMassProps(geom);
    if (!local) return null;
    const scaleDet = Math.abs(mesh.matrixWorld.determinant());
    return {
      centroidWorld: local.localCentroid.clone().applyMatrix4(mesh.matrixWorld),
      volumeMm3: local.isVolumetric ? local.localVolumeMm3 * (scaleDet > 0 ? scaleDet : 1.0) : 0
    };
  }

  function computeCenterOfMass(explicitBodies = null) {
    const bodies = Array.isArray(explicitBodies) ? explicitBodies : _getModelBodies();
    if (!bodies || bodies.length === 0) {
      comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };
      return comCoords;
    }

    let sumMx = 0, sumMy = 0, sumMz = 0;
    let totalMass = 0;

    const matEngine = deps.materialsEngine;
    const selectedMat = matEngine && typeof matEngine.getSelectedMaterial === 'function'
      ? matEngine.getSelectedMaterial() : null;
    const selectedMatDensityKgMm3 = selectedMat ? normalizeDensityToKgPerMm3(selectedMat.density) : null;

    for (let idx = 0; idx < bodies.length; idx++) {
      const b = bodies[idx];
      if (!b || !b.mesh || !b.mesh.visible) continue;

      const geomProps = computeGeometryCentroidAndVolume(b.mesh);
      let center = geomProps ? geomProps.centroidWorld : null;
      let estVolMm3 = 0;

      if (b.data && typeof b.data.volumeMm3 === 'number' && b.data.volumeMm3 > 0) {
        estVolMm3 = Math.abs(b.data.volumeMm3);
      } else if (geomProps && geomProps.volumeMm3 > 0) {
        estVolMm3 = geomProps.volumeMm3;
      }

      if (!center || estVolMm3 <= 0) {
        const box = new THREE.Box3().setFromObject(b.mesh);
        if (!center) center = box.getCenter(new THREE.Vector3());
        if (estVolMm3 <= 0) {
          const size = box.getSize(new THREE.Vector3());
          estVolMm3 = Math.max(size.x * size.y * size.z * 0.45, 0);
        }
      }
      if (estVolMm3 <= 0) continue;

      let densityKgMm3 = normalizeDensityToKgPerMm3(b.materialDensity) || selectedMatDensityKgMm3 || 7.85e-6;
      if (matEngine && typeof matEngine.getBodyDensity === 'function') {
        const dRaw = matEngine.getBodyDensity(b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : idx));
        const dNorm = normalizeDensityToKgPerMm3(dRaw);
        if (dNorm !== null) densityKgMm3 = dNorm;
      }

      const bodyMassKg = estVolMm3 * densityKgMm3;
      totalMass += bodyMassKg;
      sumMx += center.x * bodyMassKg;
      sumMy += center.y * bodyMassKg;
      sumMz += center.z * bodyMassKg;
    }

    if (totalMass <= 0) {
      comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };
      return comCoords;
    }

    comCoords = {
      x: sumMx / totalMass,
      y: sumMy / totalMass,
      z: sumMz / totalMass,
      totalMassKg: totalMass
    };
    return comCoords;
  }

  function createComQuadrantTexture() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#eab308';
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillRect(64, 64, 64, 64);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(64, 0); ctx.lineTo(64, 128);
      ctx.moveTo(0, 64); ctx.lineTo(128, 64);
      ctx.stroke();
    }
    return new THREE.CanvasTexture(canvas);
  }

  function disposeComGizmo() {
    if (!comGizmoGroup) return;
    const scene = _getScene();
    if (comGizmoGroup.parent) comGizmoGroup.parent.remove(comGizmoGroup);
    else if (scene) scene.remove(comGizmoGroup);
    comGizmoGroup.traverse((/** @type {any} */ child) => {
      if (child.geometry && typeof child.geometry.dispose === 'function') child.geometry.dispose();
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        for (let i = 0; i < mats.length; i++) {
          if (mats[i] && mats[i].map && typeof mats[i].map.dispose === 'function') mats[i].map.dispose();
          if (mats[i] && typeof mats[i].dispose === 'function') mats[i].dispose();
        }
      }
    });
    comGizmoGroup = null;
  }

  function updateComReadout(com) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const readout = document.getElementById('com-coords-readout');
    if (!readout || !com) return;
    const unitVal = store.get('currentUnit') || 'mm';
    const meta = getUnitMeta(unitVal);
    const massKg = typeof com.totalMassKg === 'number' ? com.totalMassKg : 0;
    const massText = massKg >= 1 ? `${massKg.toFixed(2)} kg` : `${(massKg * 1000).toFixed(1)} g`;
    readout.innerHTML = `
      <span style="color:#ef4444;">X: ${(com.x * meta.factor).toFixed(meta.decimals)}</span>
      <span style="color:#22c55e; margin-left: 6px;">Y: ${(com.y * meta.factor).toFixed(meta.decimals)}</span>
      <span style="color:#4a9eed; margin-left: 6px;">Z: ${(com.z * meta.factor).toFixed(meta.decimals)} ${escapeHtml(meta.label)}</span>
      <span style="color:#eab308; margin-left: 8px;">M: ${escapeHtml(massText)}</span>
    `;
  }

  function toggleCenterOfMassGizmo(forceState) {
    isComGizmoActive = (forceState !== undefined) ? Boolean(forceState) : !isComGizmoActive;

    if (!isComGizmoActive) {
      disposeComGizmo();
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const readout = document.getElementById('com-coords-readout');
        if (readout) readout.innerText = 'Disabled';
      }
      _emitAnalysisChange('com', false);
      return;
    }

    const com = computeCenterOfMass();
    const scene = _getScene();
    if (!scene) return;

    if (!comGizmoGroup) {
      comGizmoGroup = new THREE.Group();
      comGizmoGroup.name = 'centerOfMassGizmoGroup';
      comGizmoGroup.userData._isAnalysisOverlay = true;

      const sphereGeom = new THREE.SphereGeometry(1.5, 32, 16);
      const sphereMat = new THREE.MeshBasicMaterial({
        map: createComQuadrantTexture(),
        depthTest: false,
        depthWrite: false
      });
      const sphere = new THREE.Mesh(sphereGeom, sphereMat);
      sphere.renderOrder = 9999;
      sphere.userData._isAnalysisOverlay = true;
      comGizmoGroup.add(sphere);

      const axesGeom = new THREE.BufferGeometry();
      axesGeom.setAttribute('position', new THREE.Float32BufferAttribute([
        -6, 0, 0, 6, 0, 0,
        0, -6, 0, 0, 6, 0,
        0, 0, -6, 0, 0, 6
      ], 3));
      axesGeom.setAttribute('color', new THREE.Float32BufferAttribute([
        1, 0, 0, 1, 0, 0,
        0, 1, 0, 0, 1, 0,
        0, 0.5, 1, 0, 0.5, 1
      ], 3));
      const axisLines = new THREE.LineSegments(axesGeom, new THREE.LineBasicMaterial({
        vertexColors: true,
        linewidth: 2,
        depthTest: false,
        depthWrite: false
      }));
      axisLines.renderOrder = 9999;
      axisLines.userData._isAnalysisOverlay = true;
      comGizmoGroup.add(axisLines);
    }

    comGizmoGroup.position.set(com.x, com.y, com.z);
    if (!comGizmoGroup.parent) scene.add(comGizmoGroup);

    const mg = _getModelGroup();
    if (mg) {
      const box = new THREE.Box3().setFromObject(mg);
      if (!box.isEmpty()) {
        const diag = box.min.distanceTo(box.max);
        const scale = Math.max(diag * 0.04, 0.4);
        comGizmoGroup.scale.set(scale, scale, scale);
      }
    }

    updateComReadout(com);
    _emitAnalysisChange('com', true);
    _showToast(`CoM: X:${com.x.toFixed(1)}, Y:${com.y.toFixed(1)}, Z:${com.z.toFixed(1)} mm`);
  }

  function refreshComReadout() {
    if (!isComGizmoActive) return;
    const com = computeCenterOfMass();
    if (comGizmoGroup) comGizmoGroup.position.set(com.x, com.y, com.z);
    updateComReadout(com);
    _emitAnalysisChange('com', true);
  }

  /**
   * Format active-unit Center of Mass coordinates and send via WebView2 COPY_TEXT IPC
   * (with browser clipboard fallback only if postHostMessage returns false).
   * @returns {Promise<string>}
   */
  async function copyComCoordinates() {
    const com = computeCenterOfMass();
    const unitVal = store.get('currentUnit') || 'mm';
    const meta = getUnitMeta(unitVal);
    const xStr = (com.x * meta.factor).toFixed(meta.decimals);
    const yStr = (com.y * meta.factor).toFixed(meta.decimals);
    const zStr = (com.z * meta.factor).toFixed(meta.decimals);
    const text = `CoM: X=${xStr}, Y=${yStr}, Z=${zStr} ${meta.label}`;

    const sentIpc = _postHost({
      type: 'COPY_TEXT',
      action: 'COPY_TEXT',
      text
    });
    if (
      !sentIpc &&
      typeof navigator !== 'undefined' &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === 'function'
    ) {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // ignore clipboard permission errors
      }
    }
    _showToast(`Copied ${text}`);
    return text;
  }

  // =========================================================================
  // 3. Draft Angle Heatmap Shader (With Section Clipping Planes)
  // =========================================================================
  function resolvePlaneNormal(planeName, isFlipped = false) {
    const vec = new THREE.Vector3();
    if (planeName === 'XY' || planeName === 'Z') vec.set(0, 0, 1);
    else if (planeName === 'YZ' || planeName === 'X') vec.set(1, 0, 0);
    else if (planeName === 'ZX' || planeName === 'Y') vec.set(0, 1, 0);
    else vec.set(0, 0, 1);
    if (isFlipped) vec.negate();
    return vec;
  }

  function setPullPlane(planeKey) {
    const ref = /** @type {Record<string, THREE.Vector3>} */ (REFERENCE_PLANES)[planeKey];
    if (!ref) return;
    currentPullReference = planeKey;
    currentPullVector.copy(ref);
    if (isPullFlipped) currentPullVector.negate();
    onPullDirectionChanged();
  }

  function setCustomPullVector(vec, refLabel = 'CUSTOM') {
    if (!vec) return;
    const v = vec.isVector3 ? vec.clone() : new THREE.Vector3(Number(vec.x) || 0, Number(vec.y) || 0, Number(vec.z) || 0);
    if (v.lengthSq() < 1e-12) return;
    v.normalize();
    currentPullReference = refLabel;
    currentPullVector.copy(v);
    isPullFlipped = false;
    onPullDirectionChanged();
  }

  function flipPullDirection() {
    isPullFlipped = !isPullFlipped;
    currentPullVector.negate();
    onPullDirectionChanged();
  }

  function onPullDirectionChanged() {
    if (isDraftAngleActive && activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uPullAxis.value.copy(currentPullVector);
      activeDraftShaderMat.uniformsNeedUpdate = true;
    }
    updateDraftPullArrow();
    updateDraftUI();
    if (isDraftAngleActive) updateDraftLegendThreshold(draftThresholdDeg);
    _emitAnalysisChange('draft', isDraftAngleActive);
  }

  function setDraftThreshold(deg) {
    draftThresholdDeg = Math.max(0.1, Math.min(45.0, Number(deg) || 3.0));
    if (isDraftAngleActive && activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uThresholdDeg.value = draftThresholdDeg;
      activeDraftShaderMat.uniformsNeedUpdate = true;
    }
    updateDraftUI();
    if (isDraftAngleActive) updateDraftLegendThreshold(draftThresholdDeg);
    _emitAnalysisChange('draft', isDraftAngleActive);
  }

  function extractWorldNormalFromIntersection(hit) {
    if (!hit || !hit.face || !hit.face.normal || !hit.object) return null;
    let worldMatrix = hit.object.matrixWorld;
    if (hit.object.isInstancedMesh && hit.instanceId !== undefined) {
      const instMatrix = new THREE.Matrix4();
      hit.object.getMatrixAt(hit.instanceId, instMatrix);
      worldMatrix = new THREE.Matrix4().multiplyMatrices(hit.object.matrixWorld, instMatrix);
    }
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(worldMatrix);
    return hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
  }

  function startFacePicking() {
    isPickingDraftFace = true;
    if (boundCanvasEl && boundCanvasEl.style) boundCanvasEl.style.cursor = 'crosshair';
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const container = document.getElementById('canvas-container');
      if (container && container.style) container.style.cursor = 'crosshair';
      const btn = document.getElementById('btn-draft-pick-face') || document.getElementById('btn-pick-draft-face');
      if (btn) btn.classList.add('active');
      const txt = document.getElementById('btn-draft-pick-face-text') || document.getElementById('btn-pick-draft-face-text');
      if (txt) txt.innerText = 'Click Face in 3D...';
    }
    _showToast('Click any part surface to set pull direction');
  }

  function stopFacePicking() {
    isPickingDraftFace = false;
    if (boundCanvasEl && boundCanvasEl.style) boundCanvasEl.style.cursor = '';
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const container = document.getElementById('canvas-container');
      if (container && container.style) container.style.cursor = '';
      const btn = document.getElementById('btn-draft-pick-face') || document.getElementById('btn-pick-draft-face');
      if (btn) btn.classList.remove('active');
      const txt = document.getElementById('btn-draft-pick-face-text') || document.getElementById('btn-pick-draft-face-text');
      if (txt) txt.innerText = 'Pick Face Normal';
    }
  }

  function handleFacePick(e) {
    if (!isPickingDraftFace || !e) return false;
    const cam = _getCamera();
    if (!cam) return false;

    const container = boundCanvasEl ||
      ((typeof document !== 'undefined' && typeof document.getElementById === 'function')
        ? document.getElementById('canvas-container') : null);
    const rect = container && typeof container.getBoundingClientRect === 'function'
      ? container.getBoundingClientRect()
      : { left: 0, top: 0, width: 800, height: 600 };
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return false;

    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, cam);

    const meshes = collectTargetMeshes();
    for (let i = 0; i < meshes.length; i++) {
      if (typeof meshes[i].updateMatrixWorld === 'function') meshes[i].updateMatrixWorld(true);
    }
    const intersects = raycaster.intersectObjects(meshes, false);
    if (!intersects || intersects.length === 0) return false;

    // Respect all active section clipping planes
    let hit = null;
    for (let i = 0; i < intersects.length; i++) {
      if (!_isPointClipped(intersects[i].point)) {
        hit = intersects[i];
        break;
      }
    }
    if (!hit) return false;

    const worldNormal = extractWorldNormalFromIntersection(hit);
    if (worldNormal && worldNormal.lengthSq() > 1e-12) {
      setCustomPullVector(worldNormal, 'CUSTOM');
      if (!isDraftAngleActive) toggleDraftAngleHeatmap(true, worldNormal);
      updateDraftPullArrow(hit.point);
      stopFacePicking();
      _requestRender();
      _showToast(`Pull direction set from face: [${worldNormal.x.toFixed(2)}, ${worldNormal.y.toFixed(2)}, ${worldNormal.z.toFixed(2)}]`);
      return true;
    }
    return false;
  }

  /** @type {HTMLElement | null} */
  let boundCanvasEl = null;
  /** @type {(() => void) | null} */
  let canvasUnsubscribe = null;
  const draftPointerState = { active: false, x: 0, y: 0, button: -1 };

  /**
   * Bind idempotent capture-phase pointerdown/pointerup (<4px drag threshold) listeners for Draft face picking.
   * @param {HTMLElement | null} canvasEl
   * @returns {boolean}
   */
  function bindCanvasListeners(canvasEl) {
    if (!canvasEl || typeof canvasEl.addEventListener !== 'function') return false;
    if (boundCanvasEl === canvasEl) return true;
    if (canvasUnsubscribe) {
      canvasUnsubscribe();
      canvasUnsubscribe = null;
    }
    boundCanvasEl = canvasEl;

    const onPointerDown = (/** @type {PointerEvent} */ e) => {
      if (!e || e.button !== 0 || !isPickingDraftFace) {
        draftPointerState.active = false;
        return;
      }
      draftPointerState.active = true;
      draftPointerState.x = Number(e.clientX) || 0;
      draftPointerState.y = Number(e.clientY) || 0;
      draftPointerState.button = e.button;
      // Prevent OrbitControls from entering STATE.PAN on pointerdown when pointerup will be intercepted
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      if (typeof e.preventDefault === 'function') e.preventDefault();
    };

    const onPointerUp = (/** @type {PointerEvent} */ e) => {
      if (!e || e.button !== 0 || !draftPointerState.active) return;
      const dx = (Number(e.clientX) || 0) - draftPointerState.x;
      const dy = (Number(e.clientY) || 0) - draftPointerState.y;
      const distPx = Math.hypot(dx, dy);
      draftPointerState.active = false;

      if (!isPickingDraftFace || distPx >= 4) return;
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      if (typeof e.preventDefault === 'function') e.preventDefault();
      handleFacePick(e);
    };

    canvasEl.addEventListener('pointerdown', onPointerDown, { capture: true });
    canvasEl.addEventListener('pointerup', onPointerUp, { capture: true });
    canvasUnsubscribe = () => {
      canvasEl.removeEventListener?.('pointerdown', onPointerDown, { capture: true });
      canvasEl.removeEventListener?.('pointerup', onPointerUp, { capture: true });
      if (boundCanvasEl === canvasEl) boundCanvasEl = null;
    };
    return true;
  }

  function updateDraftPullArrow(customOrigin = null) {
    const scene = _getScene();
    if (!scene) return;

    if (!isDraftAngleActive) {
      if (draftPullArrow) {
        scene.remove(draftPullArrow);
        if (draftPullArrow.line && draftPullArrow.line.geometry) draftPullArrow.line.geometry.dispose();
        if (draftPullArrow.line && draftPullArrow.line.material) draftPullArrow.line.material.dispose();
        if (draftPullArrow.cone && draftPullArrow.cone.geometry) draftPullArrow.cone.geometry.dispose();
        if (draftPullArrow.cone && draftPullArrow.cone.material) draftPullArrow.cone.material.dispose();
        draftPullArrow = null;
      }
      return;
    }

    let origin = customOrigin ? customOrigin.clone() : null;
    let arrowLength = 25;
    const mg = _getModelGroup();
    if (mg) {
      const box = new THREE.Box3().setFromObject(mg);
      if (!box.isEmpty()) {
        const size = box.getSize(new THREE.Vector3());
        arrowLength = Math.max(Math.max(size.x, size.y, size.z) * 0.25, 10.0);
        if (!origin) origin = box.getCenter(new THREE.Vector3());
      }
    }
    if (!origin) origin = new THREE.Vector3(0, 0, 0);

    const headLength = arrowLength * 0.28;
    const headWidth = arrowLength * 0.16;

    if (!draftPullArrow) {
      draftPullArrow = new THREE.ArrowHelper(
        currentPullVector.clone().normalize(),
        origin,
        arrowLength,
        0xF97316,
        headLength,
        headWidth
      );
      draftPullArrow.name = 'draftPullArrowIndicator';
      draftPullArrow.userData._isAnalysisOverlay = true;
      if (draftPullArrow.line && draftPullArrow.line.material) draftPullArrow.line.material.depthTest = false;
      if (draftPullArrow.cone && draftPullArrow.cone.material) draftPullArrow.cone.material.depthTest = false;
      draftPullArrow.renderOrder = 9998;
      scene.add(draftPullArrow);
    } else {
      draftPullArrow.setDirection(currentPullVector.clone().normalize());
      draftPullArrow.setLength(arrowLength, headLength, headWidth);
      draftPullArrow.position.copy(origin);
    }
  }

  function updateDraftUI() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const btnXY = document.getElementById('btn-draft-plane-xy');
    const btnYZ = document.getElementById('btn-draft-plane-yz');
    const btnZX = document.getElementById('btn-draft-plane-zx');
    if (btnXY && btnYZ && btnZX) {
      btnXY.classList.toggle('active', currentPullReference === 'XY');
      btnYZ.classList.toggle('active', currentPullReference === 'YZ');
      btnZX.classList.toggle('active', currentPullReference === 'ZX');
    }
    const select = /** @type {HTMLSelectElement|null} */ (document.getElementById('draft-plane-select'));
    if (select) select.value = currentPullReference === 'CUSTOM' ? 'CUSTOM' : currentPullReference;

    const readout = document.getElementById('draft-pull-dir-readout') || document.getElementById('draft-vector-readout');
    if (readout) {
      const refStr = currentPullReference === 'CUSTOM' ? 'Face' : currentPullReference;
      readout.innerText = `${refStr}: (${currentPullVector.x.toFixed(2)}, ${currentPullVector.y.toFixed(2)}, ${currentPullVector.z.toFixed(2)})`;
    }
    const slider = /** @type {HTMLInputElement|null} */ (document.getElementById('draft-angle-slider') || document.getElementById('draft-threshold-input'));
    if (slider) slider.value = draftThresholdDeg.toFixed(1);
    const valBadge = document.getElementById('draft-angle-val');
    if (valBadge) valBadge.innerText = `${draftThresholdDeg.toFixed(1)}°`;
  }

  function showDraftLegend(thresholdDeg) {
    if (thresholdDeg !== undefined) {
      draftThresholdDeg = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || 3.0));
    }
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return null;
    let legend = document.getElementById('draft-angle-legend');
    if (!legend && typeof document.createElement === 'function') {
      legend = document.createElement('div');
      legend.id = 'draft-angle-legend';
      legend.className = 'draft-angle-legend';
      const container = document.getElementById('canvas-container') || document.body;
      if (container && typeof container.appendChild === 'function') container.appendChild(legend);
    }
    if (legend && legend.style) legend.style.display = 'flex';
    if (legend && typeof legend.setAttribute === 'function') legend.setAttribute('aria-hidden', 'false');
    updateDraftLegendThreshold(draftThresholdDeg);
    return legend;
  }

  function hideDraftLegend() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const legend = document.getElementById('draft-angle-legend');
    if (legend) {
      if (legend.style) legend.style.display = 'none';
      if (typeof legend.setAttribute === 'function') legend.setAttribute('aria-hidden', 'true');
    }
  }

  function updateDraftLegendThreshold(thresholdDeg) {
    const deg = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || draftThresholdDeg || 3.0));
    draftThresholdDeg = deg;
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

    const badge = document.getElementById('legend-threshold-badge');
    if (badge) badge.innerText = `±${deg.toFixed(1)}°`;
    const lblSafe = document.getElementById('legend-lbl-safe');
    if (lblSafe) lblSafe.innerText = deg.toFixed(1);
    const valSafe = document.getElementById('legend-threshold-val');
    if (valSafe) valSafe.innerText = deg.toFixed(1);
    const lblWarn = document.getElementById('legend-lbl-warn');
    if (lblWarn) lblWarn.innerText = deg.toFixed(1);
    const valWarn = document.getElementById('legend-threshold-val-warn');
    if (valWarn) valWarn.innerText = deg.toFixed(1);

    const scaleContainer = document.getElementById('legend-scale') || document.getElementById('draft-legend-scale');
    if (!scaleContainer || typeof document.createElement !== 'function') return;

    const tickData = calculateDraftTicks(deg);
    scaleContainer.innerHTML = '';
    for (let i = 0; i < tickData.ticks.length; i++) {
      const t = tickData.ticks[i];
      const row = document.createElement('div');
      row.className = 'legend-tick-row' + (t.isMajor ? ' major-tick' : '') + (t.isZero ? ' zero-tick' : '');
      row.style.bottom = `${t.percent.toFixed(2)}%`;
      const line = document.createElement('span');
      line.className = 'legend-tick-line';
      const label = document.createElement('span');
      label.className = 'legend-tick-label';
      label.innerText = t.label;
      row.appendChild(line);
      row.appendChild(label);
      scaleContainer.appendChild(row);
    }
  }

  function toggleDraftAngleHeatmap(forceState, axis = null) {
    isDraftAngleActive = (forceState !== undefined) ? Boolean(forceState) : !isDraftAngleActive;
    if (isDraftAngleActive) {
      _deactivateExclusiveHeatmaps('draft');
    }

    if (axis !== null && axis !== undefined) {
      if (axis === 'XY' || axis === 'YZ' || axis === 'ZX') {
        currentPullReference = axis;
        currentPullVector.copy(REFERENCE_PLANES[axis]);
        if (isPullFlipped) currentPullVector.negate();
      } else if (axis === 'X' || axis === 'Y' || axis === 'Z') {
        currentPullReference = axis === 'Z' ? 'XY' : (axis === 'X' ? 'YZ' : 'ZX');
        currentPullVector.set(axis === 'X' ? 1 : 0, axis === 'Y' ? 1 : 0, axis === 'Z' ? 1 : 0);
        if (isPullFlipped) currentPullVector.negate();
      } else if (typeof axis === 'object' && (/** @type {any} */ (axis).isVector3 || typeof (/** @type {any} */ (axis)).x === 'number')) {
        currentPullReference = 'CUSTOM';
        currentPullVector.set(
          Number(/** @type {any} */ (axis).x) || 0,
          Number(/** @type {any} */ (axis).y) || 0,
          Number(/** @type {any} */ (axis).z) || 0
        );
        if (currentPullVector.lengthSq() > 1e-12) currentPullVector.normalize();
        else currentPullVector.set(0, 0, 1);
        isPullFlipped = false;
      }
    }

    const hasDom = typeof document !== 'undefined' && typeof document.getElementById === 'function';
    const panel = hasDom ? (document.getElementById('draft-controls-panel') || document.getElementById('draft-controls-container')) : null;
    const toggleBtn = hasDom ? document.getElementById('btn-toggle-draft') : null;

    if (!isDraftAngleActive) {
      popMaterialOverride('draft');
      if (activeDraftShaderMat) {
        activeDraftShaderMat.dispose();
        activeDraftShaderMat = null;
      }
      updateDraftPullArrow();
      if (isPickingDraftFace) stopFacePicking();
      if (panel) panel.style.display = 'none';
      if (toggleBtn) { toggleBtn.classList.remove('active'); toggleBtn.innerText = 'Inspect Draft'; }
      hideDraftLegend();
      _emitAnalysisChange('draft', false);
      _showToast('Draft angle heatmap disabled');
      return;
    }

    if (panel) panel.style.display = 'flex';
    if (toggleBtn) { toggleBtn.classList.add('active'); toggleBtn.innerText = 'Reset View'; }

    const activePlanes = _getActiveSectionPlanes();
    if (activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uPullAxis.value.copy(currentPullVector);
      activeDraftShaderMat.uniforms.uThresholdDeg.value = draftThresholdDeg;
      activeDraftShaderMat.clippingPlanes = activePlanes;
      activeDraftShaderMat.uniformsNeedUpdate = true;
    } else {
      activeDraftShaderMat = new THREE.ShaderMaterial({
        uniforms: {
          uPullAxis: { value: currentPullVector.clone() },
          uThresholdDeg: { value: draftThresholdDeg }
        },
        vertexShader: DRAFT_VERTEX_SHADER,
        fragmentShader: DRAFT_FRAGMENT_SHADER,
        side: THREE.DoubleSide,
        clipping: true,
        clippingPlanes: activePlanes
      });
      activeDraftShaderMat.userData.isAnalysisOverride = true;

      const targetMeshes = collectTargetMeshes();
      for (let i = 0; i < targetMeshes.length; i++) {
        pushMaterialOverride('draft', targetMeshes[i], activeDraftShaderMat);
      }
    }

    updateDraftPullArrow();
    updateDraftUI();
    showDraftLegend(draftThresholdDeg);
    _emitAnalysisChange('draft', true);
    _showToast(`Draft Heatmap Active (Pull: ${currentPullReference}, Limit: ${draftThresholdDeg.toFixed(1)}°)`);
  }

  // =========================================================================
  // 4. 3D Printability Overhang Shader + Precomputed 90-Bin Angle Histogram
  // =========================================================================
  function _buildOverhangMeshKey(meshes) {
    let key = `${overhangAxis}|${meshes.length}`;
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      const pos = m.geometry && m.geometry.attributes && m.geometry.attributes.position;
      key += `|${m.uuid}:${pos ? (pos.version || 0) : 0}`;
    }
    return key;
  }

  /**
   * Builds a 90-bin overhang angle histogram ONCE per model/axis.
   * Bin `b` (0..89) holds triangles with overhang angle in `(b, b + 1]` degrees,
   * so querying `overhangDeg > T` for integer threshold `T` is an exact O(90) = O(1) sum over `[T..89]`.
   */
  function _buildOverhangHistogram(meshes, upVec) {
    overhangHistogramBuildCount++;
    let minBedCoord = Infinity;
    for (let m = 0; m < meshes.length; m++) {
      meshes[m].updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(meshes[m]);
      const bedMin = overhangAxis === 'Z' ? box.min.z : box.min.y;
      if (bedMin < minBedCoord) minBedCoord = bedMin;
    }
    if (!Number.isFinite(minBedCoord)) minBedCoord = 0;

    const triBins = new Uint32Array(OVERHANG_HISTOGRAM_BINS);
    const areaBins = new Float64Array(OVERHANG_HISTOGRAM_BINS);

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const cross = new THREE.Vector3();

    let totalTriangles = 0;
    let totalAreaMm2 = 0;

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const idx = geom.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      const matWorld = mesh.matrixWorld;

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

        v0.fromBufferAttribute(pos, i0).applyMatrix4(matWorld);
        v1.fromBufferAttribute(pos, i1).applyMatrix4(matWorld);
        v2.fromBufferAttribute(pos, i2).applyMatrix4(matWorld);

        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        cross.crossVectors(e1, e2);
        const crossLen = cross.length();
        const triArea = crossLen * 0.5;
        totalTriangles++;
        if (triArea <= 1e-12) continue;
        totalAreaMm2 += triArea;

        const maxTriHeight = Math.max(v0.dot(upVec), v1.dot(upVec), v2.dot(upVec));
        if (maxTriHeight <= minBedCoord + OVERHANG_BED_TOL) continue;

        const normalDotUp = (cross.x * upVec.x + cross.y * upVec.y + cross.z * upVec.z) / crossLen;
        if (normalDotUp < 0) {
          const clampedDown = Math.min(1, Math.max(0, -normalDotUp));
          const overhangDeg = THREE.MathUtils.radToDeg(Math.asin(clampedDown));
          if (overhangDeg > 0) {
            const bin = Math.min(OVERHANG_HISTOGRAM_BINS - 1, Math.max(0, Math.ceil(overhangDeg) - 1));
            triBins[bin]++;
            areaBins[bin] += triArea;
          }
        }
      }
    }

    return {
      axis: overhangAxis,
      minBedCoord,
      totalTriangles,
      totalAreaMm2,
      triBins,
      areaBins,
      meshIds: _buildOverhangMeshKey(meshes)
    };
  }

  /** O(1) stats evaluation from the precomputed 90-bin histogram. */
  function _queryOverhangStatsFromHistogram(hist, thresholdDeg) {
    const startBin = Math.min(OVERHANG_HISTOGRAM_BINS, Math.max(0, Math.floor(thresholdDeg)));
    let overhangTriangles = 0;
    let overhangAreaMm2 = 0;
    for (let b = startBin; b < OVERHANG_HISTOGRAM_BINS; b++) {
      overhangTriangles += hist.triBins[b];
      overhangAreaMm2 += hist.areaBins[b];
    }
    return {
      minBedCoord: hist.minBedCoord,
      overhangTriangles,
      totalTriangles: hist.totalTriangles,
      overhangAreaMm2,
      totalAreaMm2: hist.totalAreaMm2,
      overhangPercent: hist.totalAreaMm2 > 0 ? (overhangAreaMm2 / hist.totalAreaMm2) * 100 : 0,
      thresholdDeg,
      axis: hist.axis
    };
  }

  function updateOverhangStatsUI() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const el = document.getElementById('overhang-stats');
    if (!el) return;
    if (!isOverhangActive) { el.textContent = 'Off'; return; }
    el.textContent = `${overhangStats.overhangTriangles} / ${overhangStats.totalTriangles} faces (${overhangStats.overhangPercent.toFixed(1)}% area) | >${overhangStats.thresholdDeg}° (${overhangStats.axis}-up)`;
  }

  function restoreOverhangMeshes() {
    popMaterialOverride('overhang');
    if (activeOverhangMaterial) {
      activeOverhangMaterial.dispose();
      activeOverhangMaterial = null;
    }
    overhangExplicitGroup = null;
  }

  function applyOverhangHeatmap(explicitGroup = null, forceRebuildHistogram = false) {
    const groupRef = explicitGroup || overhangExplicitGroup;
    overhangExplicitGroup = groupRef || null;

    const meshes = collectTargetMeshes(groupRef);
    const upVec = overhangAxis === 'Z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const warnThreshold = Math.max(0, overhangThresholdDeg - 10);
    const meshKey = _buildOverhangMeshKey(meshes);

    if (forceRebuildHistogram || !cachedOverhangHistogram || cachedOverhangHistogram.meshIds !== meshKey) {
      cachedOverhangHistogram = _buildOverhangHistogram(meshes, upVec);
    }

    const computed = _queryOverhangStatsFromHistogram(cachedOverhangHistogram, overhangThresholdDeg);
    const activePlanes = _getActiveSectionPlanes();

    if (activeOverhangMaterial) {
      activeOverhangMaterial.uniforms.uUpAxis.value.copy(upVec);
      activeOverhangMaterial.uniforms.uThresholdDeg.value = overhangThresholdDeg;
      activeOverhangMaterial.uniforms.uWarnDeg.value = warnThreshold;
      activeOverhangMaterial.uniforms.uMinBedCoord.value = computed.minBedCoord;
      activeOverhangMaterial.clippingPlanes = activePlanes;
      activeOverhangMaterial.uniformsNeedUpdate = true;
    } else {
      activeOverhangMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uUpAxis: { value: upVec.clone() },
          uThresholdDeg: { value: overhangThresholdDeg },
          uWarnDeg: { value: warnThreshold },
          uMinBedCoord: { value: computed.minBedCoord },
          uBedTol: { value: OVERHANG_BED_TOL },
          uSafeColor: { value: new THREE.Color(0x94a3b8) }
        },
        vertexShader: OVERHANG_VERTEX_SHADER,
        fragmentShader: OVERHANG_FRAGMENT_SHADER,
        side: THREE.DoubleSide,
        clipping: true,
        clippingPlanes: activePlanes
      });
      activeOverhangMaterial.userData.isAnalysisOverride = true;
    }

    for (let i = 0; i < meshes.length; i++) {
      pushMaterialOverride('overhang', meshes[i], activeOverhangMaterial);
    }

    overhangStats = {
      overhangTriangles: computed.overhangTriangles,
      totalTriangles: computed.totalTriangles,
      overhangAreaMm2: computed.overhangAreaMm2,
      totalAreaMm2: computed.totalAreaMm2,
      overhangPercent: computed.overhangPercent,
      thresholdDeg: overhangThresholdDeg,
      axis: overhangAxis
    };

    updateOverhangStatsUI();
    _emitAnalysisChange('overhang', true);
    return Object.assign({}, overhangStats);
  }

  function toggleOverhangHeatmap(enabled, explicitGroup = null) {
    isOverhangActive = (enabled !== undefined) ? Boolean(enabled) : !isOverhangActive;

    if (!isOverhangActive) {
      restoreOverhangMeshes();
      overhangStats = {
        overhangTriangles: 0,
        totalTriangles: 0,
        overhangAreaMm2: 0,
        totalAreaMm2: 0,
        overhangPercent: 0,
        thresholdDeg: overhangThresholdDeg,
        axis: overhangAxis
      };
      updateOverhangStatsUI();
      _emitAnalysisChange('overhang', false);
      return Object.assign({}, overhangStats);
    }

    _deactivateExclusiveHeatmaps('overhang');
    return applyOverhangHeatmap(explicitGroup, false);
  }

  function setOverhangThreshold(deg) {
    const parsed = Number(deg);
    const clamped = Math.max(15, Math.min(75, Number.isFinite(parsed) ? parsed : 45));
    overhangThresholdDeg = clamped;
    overhangStats.thresholdDeg = clamped;
    if (isOverhangActive) {
      // O(1) histogram lookup + GPU uniform update (zero triangle re-scan!)
      return applyOverhangHeatmap(null, false);
    }
    updateOverhangStatsUI();
    return Object.assign({}, overhangStats);
  }

  function setOverhangAxis(axis) {
    const normalized = String(axis || 'Y').toUpperCase() === 'Z' ? 'Z' : 'Y';
    if (overhangAxis !== normalized) {
      overhangAxis = normalized;
      cachedOverhangHistogram = null;
    }
    overhangStats.axis = normalized;
    if (isOverhangActive) {
      return applyOverhangHeatmap(null, true);
    }
    updateOverhangStatsUI();
    return Object.assign({}, overhangStats);
  }

  // =========================================================================
  // 5. Manifold & Boundary Edge Analyzer (Float64 Collision-Free meshTopology.js)
  // =========================================================================
  function updateManifoldStatsUI() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const el = document.getElementById('manifold-stats');
    if (!el) return;
    if (!isManifoldActive) { el.textContent = 'Off'; return; }
    const status = manifoldStats.isWatertight
      ? 'Watertight'
      : (manifoldStats.isManifold ? 'Open Boundary' : 'Non-Manifold');
    el.textContent = `${status} | Open: ${manifoldStats.boundaryEdges}, Non-Manifold: ${manifoldStats.nonManifoldEdges}`;
  }

  function clearManifoldOverlay() {
    if (!manifoldOverlayGroup) return;
    manifoldOverlayGroup.traverse((/** @type {any} */ child) => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    });
    const scene = _getScene();
    if (manifoldOverlayGroup.parent) manifoldOverlayGroup.parent.remove(manifoldOverlayGroup);
    else if (scene) scene.remove(manifoldOverlayGroup);
    manifoldOverlayGroup = null;
  }

  function analyzeManifoldEdges(group = null, renderOverlay = false) {
    const meshes = collectTargetMeshes(group);

    let boundaryEdges = 0;
    let nonManifoldEdges = 0;
    let totalEdges = 0;

    /** @type {number[]} */
    const boundaryPositions = [];
    /** @type {number[]} */
    const nonManifoldPositions = [];
    const tmpU = new THREE.Vector3();
    const tmpV = new THREE.Vector3();

    for (let mi = 0; mi < meshes.length; mi++) {
      const mesh = meshes[mi];
      mesh.updateMatrixWorld(true);
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const index = geom.index;
      if (!pos || pos.count < 3) continue;

      // Float64 collision-free vertex welding & edge table from core/meshTopology.js
      const weld = weldMeshVertices(pos.array, index ? index.array : null, 1e4);
      const et = buildEdgeTable(weld.triVertexIds, weld.triCount);
      const wc = weld.weldedPositions;

      for (let e = 0; e < et.edgeCount; e++) {
        totalEdges++;
        const cnt = et.eCount[e];
        if (cnt === 1 || cnt > 2) {
          const u3 = et.eU[e] * 3;
          const v3 = et.eV[e] * 3;
          tmpU.set(wc[u3], wc[u3 + 1], wc[u3 + 2]).applyMatrix4(mesh.matrixWorld);
          tmpV.set(wc[v3], wc[v3 + 1], wc[v3 + 2]).applyMatrix4(mesh.matrixWorld);
          if (cnt === 1) {
            boundaryEdges++;
            boundaryPositions.push(tmpU.x, tmpU.y, tmpU.z, tmpV.x, tmpV.y, tmpV.z);
          } else {
            nonManifoldEdges++;
            nonManifoldPositions.push(tmpU.x, tmpU.y, tmpU.z, tmpV.x, tmpV.y, tmpV.z);
          }
        }
      }
    }

    manifoldStats = {
      boundaryEdges,
      nonManifoldEdges,
      isWatertight: totalEdges > 0 && boundaryEdges === 0 && nonManifoldEdges === 0,
      isManifold: totalEdges > 0 && nonManifoldEdges === 0
    };

    const scene = _getScene();
    if (renderOverlay && scene) {
      clearManifoldOverlay();
      manifoldOverlayGroup = new THREE.Group();
      manifoldOverlayGroup.name = 'manifoldEdgeOverlay';
      manifoldOverlayGroup.userData._isAnalysisOverlay = true;

      if (boundaryPositions.length > 0) {
        const bGeom = new THREE.BufferGeometry();
        bGeom.setAttribute('position', new THREE.Float32BufferAttribute(boundaryPositions, 3));
        const bMat = new THREE.LineBasicMaterial({
          color: 0xff00ff,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          transparent: true,
          opacity: 0.95
        });
        const bLines = new THREE.LineSegments(bGeom, bMat);
        bLines.name = 'manifoldBoundaryEdges';
        bLines.userData._isAnalysisOverlay = true;
        bLines.renderOrder = 999;
        manifoldOverlayGroup.add(bLines);
      }

      if (nonManifoldPositions.length > 0) {
        const nmGeom = new THREE.BufferGeometry();
        nmGeom.setAttribute('position', new THREE.Float32BufferAttribute(nonManifoldPositions, 3));
        const nmMat = new THREE.LineBasicMaterial({
          color: 0xff2222,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          transparent: true,
          opacity: 0.95
        });
        const nmLines = new THREE.LineSegments(nmGeom, nmMat);
        nmLines.name = 'manifoldNonManifoldEdges';
        nmLines.userData._isAnalysisOverlay = true;
        nmLines.renderOrder = 1000;
        manifoldOverlayGroup.add(nmLines);
      }

      scene.add(manifoldOverlayGroup);
    }

    updateManifoldStatsUI();
    _emitAnalysisChange('manifold', isManifoldActive);
    return Object.assign({}, manifoldStats);
  }

  function toggleManifoldEdges(enabled, group = null) {
    isManifoldActive = (enabled !== undefined) ? Boolean(enabled) : !isManifoldActive;
    if (!isManifoldActive) {
      clearManifoldOverlay();
      updateManifoldStatsUI();
      _emitAnalysisChange('manifold', false);
      return Object.assign({}, manifoldStats);
    }
    return analyzeManifoldEdges(group, true);
  }

  // =========================================================================
  // 6. Wall Thickness DFM Heatmap Integration (Mutually Exclusive w/ Draft & Overhang)
  // =========================================================================
  const wallThicknessEngine = createWallThicknessEngine({
    store,
    getModelGroup: _getModelGroup,
    getModelBodies: _getModelBodies,
    getActiveSectionPlanes: _getActiveSectionPlanes,
    collectTargetMeshes,
    pushMaterialOverride,
    popMaterialOverride,
    requestRender: _requestRender,
    showToast: _showToast
  });

  /**
   * Ensure Draft Angle, Overhang, and Wall Thickness heatmaps swap cleanly without stacking.
   * @param {'draft' | 'overhang' | 'wallThickness' | null} keepMode
   */
  function _deactivateExclusiveHeatmaps(keepMode) {
    if (keepMode !== 'draft' && isDraftAngleActive) {
      toggleDraftAngleHeatmap(false);
    }
    if (keepMode !== 'overhang' && isOverhangActive) {
      toggleOverhangHeatmap(false);
    }
    if (keepMode !== 'wallThickness' && wallThicknessEngine.isActive()) {
      wallThicknessEngine.toggleWallThicknessHeatmap(false);
    }
  }

  /**
   * @param {boolean} [enable]
   * @param {{ minMm?: number, targetMm?: number, group?: THREE.Object3D | null }} [options]
   */
  function toggleWallThicknessHeatmap(enable, options = {}) {
    const nextState = enable !== undefined ? Boolean(enable) : !wallThicknessEngine.isActive();
    if (nextState) {
      _deactivateExclusiveHeatmaps('wallThickness');
    }
    return wallThicknessEngine.toggleWallThicknessHeatmap(nextState, options);
  }

  function invalidateCaches() {
    cachedOverhangHistogram = null;
  }

  function resetAnalysisState() {
    clearCollisionHighlights();
    collisionResults = [];
    renderCollisionResultsUI();
    if (isComGizmoActive) toggleCenterOfMassGizmo(false);
    else disposeComGizmo();
    if (isDraftAngleActive) toggleDraftAngleHeatmap(false);
    else hideDraftLegend();
    if (isOverhangActive) toggleOverhangHeatmap(false);
    if (wallThicknessEngine.isActive()) wallThicknessEngine.toggleWallThicknessHeatmap(false);
    if (isManifoldActive) toggleManifoldEdges(false);
    else clearManifoldOverlay();
    invalidateCaches();
  }

  function dispose() {
    if (canvasUnsubscribe) {
      canvasUnsubscribe();
      canvasUnsubscribe = null;
    }
    resetAnalysisState();
    wallThicknessEngine.dispose();
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      if (fn) fn();
    }
  }

  function _syncOverhangAxisFromUpAxis(payloadOrAxis) {
    let targetAxis = 'Y';
    if (payloadOrAxis && typeof payloadOrAxis === 'object') {
      const id = String(payloadOrAxis.effectiveAxisId || '').toUpperCase();
      if (id.includes('Z')) {
        targetAxis = 'Z';
      } else if (id.includes('Y')) {
        targetAxis = 'Y';
      } else if (payloadOrAxis.up && typeof payloadOrAxis.up.z === 'number') {
        targetAxis = Math.abs(payloadOrAxis.up.z) > Math.abs(payloadOrAxis.up.y || 0) ? 'Z' : 'Y';
      }
    } else if (typeof payloadOrAxis === 'string') {
      targetAxis = payloadOrAxis.toUpperCase().includes('Z') ? 'Z' : 'Y';
    } else {
      const eff = String(store.get('effectiveUpAxis') || 'Y').toUpperCase();
      targetAxis = eff.includes('Z') ? 'Z' : 'Y';
    }
    setOverhangAxis(targetAxis);
  }

  // Subscribe cleanly to CadStore events
  unsubscribers.push(store.on('unitChanged', () => {
    if (isComGizmoActive) refreshComReadout();
  }));
  unsubscribers.push(store.on('visibilityChanged', () => {
    cachedOverhangHistogram = null;
    if (isComGizmoActive) refreshComReadout();
  }));
  unsubscribers.push(store.on('explodeChanged', () => {
    if (isComGizmoActive) refreshComReadout();
  }));
  unsubscribers.push(store.on('sectionChanged', () => {
    syncClippingPlanes();
  }));
  unsubscribers.push(store.on('upAxisChanged', (ev) => {
    _syncOverhangAxisFromUpAxis(ev);
  }));

  return {
    resetAnalysisState,
    invalidateCaches,
    syncClippingPlanes,
    dispose,
    pushMaterialOverride,
    popMaterialOverride,
    getOriginalMaterial,
    checkCollisions: checkAssemblyInterferences,
    checkAssemblyInterferences,
    clearCollisions: clearCollisionHighlights,
    clearCollisionHighlights,
    focusCollisionPair,
    getCollisionResults: () => collisionResults.slice(),
    toggleCoM: toggleCenterOfMassGizmo,
    toggleCenterOfMass: toggleCenterOfMassGizmo,
    toggleCenterOfMassGizmo,
    computeCoM: computeCenterOfMass,
    computeCenterOfMass,
    computeGeometryCentroidAndVolume,
    copyComCoordinates,
    isComActive: () => isComGizmoActive,
    refreshCoM: refreshComReadout,
    refreshComReadout,
    toggleDraftHeatmap: toggleDraftAngleHeatmap,
    toggleDraftAngle: toggleDraftAngleHeatmap,
    toggleDraftAngleHeatmap,
    setDraftThreshold,
    getDraftThreshold: () => draftThresholdDeg,
    isDraftActive: () => isDraftAngleActive,
    isDraftAngleActive: () => isDraftAngleActive,
    showDraftLegend,
    hideDraftLegend,
    updateDraftLegendThreshold,
    calculateDraftTicks,
    calculateDraftGraduations: calculateDraftTicks,
    setPullPlane,
    setPullDirectionFromPlane: setPullPlane,
    setPullDirectionVector: setCustomPullVector,
    setCustomPullVector,
    flipPullDirection,
    startFacePicking,
    stopFacePicking,
    handleFacePick,
    bindCanvasListeners,
    isPickingFace: () => isPickingDraftFace,
    getCurrentPullVector: () => currentPullVector.clone(),
    getCurrentPullReference: () => currentPullReference,
    extractWorldNormalFromIntersection,
    resolvePlaneNormal,
    updateDraftPullArrow,
    REFERENCE_PLANES,
    toggleOverhangHeatmap,
    setOverhangThreshold,
    getOverhangThreshold: () => overhangThresholdDeg,
    setOverhangAxis,
    getOverhangAxis: () => overhangAxis,
    isOverhangActive: () => isOverhangActive,
    getOverhangStats: () => Object.assign({}, overhangStats),
    getOverhangHistogram: () => cachedOverhangHistogram,
    getOverhangHistogramBuildCount: () => overhangHistogramBuildCount,
    getComCacheStats: () => ({ integrations: comIntegrationCount, cacheHits: comCacheHitCount }),
    toggleManifoldEdges,
    analyzeManifoldEdges,
    isManifoldActive: () => isManifoldActive,
    getManifoldStats: () => Object.assign({}, manifoldStats),
    getActiveDraftMaterial: () => activeDraftShaderMat,
    getActiveOverhangMaterial: () => activeOverhangMaterial,
    getActiveCollisionMaterial: () => activeCollisionMat,
    wallThicknessEngine,
    toggleWallThicknessHeatmap,
    setWallThicknessThresholds: (minMm, targetMm) => wallThicknessEngine.setThresholds(minMm, targetMm),
    getWallThicknessStats: () => wallThicknessEngine.getStats(),
    probeWallThicknessAtPointer: (pt, normal, mesh) => wallThicknessEngine.probeThicknessAtPointer(pt, normal, mesh),
    isWallThicknessActive: () => wallThicknessEngine.isActive(),
    getActiveWallThicknessMaterial: () => wallThicknessEngine.getActiveMaterial(),
    _shaders: {
      DRAFT_VERTEX_SHADER,
      DRAFT_FRAGMENT_SHADER,
      OVERHANG_VERTEX_SHADER,
      OVERHANG_FRAGMENT_SHADER
    }
  };
}
