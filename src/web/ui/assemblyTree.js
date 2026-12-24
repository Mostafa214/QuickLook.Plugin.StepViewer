/**
 * QuickLook CAD Studio v4 - B-Rep Assembly Tree & Multi-Body Hierarchy Engine (ES module)
 *
 * Wave 3 fixes:
 * - NEVER shares live body `posAttr` on disposable highlight geometries: copies ONLY the
 *   highlighted face's triangle subset into a dedicated Float32Array BufferAttribute so
 *   hover-out `.dispose()` can NEVER delete live body GPU VBOs!
 * - Converts linear -> sRGB on tree color swatches via `.clone().convertLinearToSRGB()`.
 * - Syncs CadAnalysis original material on Ghost toggle.
 * - Syncs sub-assembly eye icons whenever any child body visibility changes.
 * - Zero legacy cyan accents, zero raw OS emojis.
 */

import * as THREE from 'three';
import { cadStore, convertFromMm, formatArea, formatLength, formatMass, formatVolume, getUnitMeta } from '../core/cadStore.js';
import {
  buildDetectedFeaturesCatalog,
  formatDetectedFeatureSummary,
  isSwNodeDirectlyInteractive
} from '../core/detectedFeaturesCatalog.js';
import { buildFormatProfile } from '../core/formatProfile.js';
import { escapeHtml } from '../core/sanitize.js';
import { renderCadIcon } from './cadIcons.js';

const TREE_ICONS = Object.freeze({
  eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
  hideOthers: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>',
  ghost: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="12" height="12" rx="1.5"/><rect x="9" y="9" width="12" height="12" rx="1.5" stroke-dasharray="3 2"/></svg>',
  isolate: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/></svg>',
  chevronRight: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 4 10 8 6 12"/></svg>',
  chevronDown: '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>'
});

/**
 * Convert a THREE.Color (linear working space) to an sRGB '#rrggbb' hex string for CSS swatches.
 * @param {any} b
 * @returns {string}
 */
export function getBodySwatchHex(b) {
  const mats = [];
  if (b?.mesh?.material) {
    if (Array.isArray(b.mesh.material)) mats.push(...b.mesh.material);
    else mats.push(b.mesh.material);
  } else if (b?.material) {
    if (Array.isArray(b.material)) mats.push(...b.material);
    else mats.push(b.material);
  }

  for (const mat of mats) {
    if (mat?.color && typeof mat.color.clone === 'function') {
      const cloned = mat.color.clone();
      if (typeof cloned.convertLinearToSRGB === 'function') {
        cloned.convertLinearToSRGB();
      }
      if (typeof cloned.getHexString === 'function') {
        return '#' + cloned.getHexString(THREE.LinearSRGBColorSpace);
      }
    }
  }
  if (b?.data && Array.isArray(b.data.color) && b.data.color.length >= 3) {
    const r = Math.max(0, Math.min(255, Math.round(b.data.color[0] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(b.data.color[1] * 255)));
    const bl = Math.max(0, Math.min(255, Math.round(b.data.color[2] * 255)));
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1);
  }
  return '#b8c0cc';
}

/**
 * Iterate all triangles belonging to a B-Rep face.
 * @param {{ triangles?: number[], first?: number, last?: number }} face
 * @param {THREE.BufferAttribute | THREE.InterleavedBufferAttribute} posAttr
 * @param {THREE.BufferAttribute | null} idxAttr
 * @param {(i0: number, i1: number, i2: number) => void} callback
 */
function forEachFaceTriangle(face, posAttr, idxAttr, callback) {
  const numTris = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  if (face.triangles && face.triangles.length > 0) {
    for (let k = 0; k < face.triangles.length; k++) {
      const t = face.triangles[k];
      if (t < 0 || t >= numTris) continue;
      const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
      callback(i0, i1, i2);
    }
  } else {
    const first = face.first ?? 0;
    const last = face.last ?? -1;
    for (let t2 = first; t2 <= last && t2 < numTris; t2++) {
      const j0 = idxAttr ? idxAttr.getX(t2 * 3) : t2 * 3;
      const j1 = idxAttr ? idxAttr.getX(t2 * 3 + 1) : t2 * 3 + 1;
      const j2 = idxAttr ? idxAttr.getX(t2 * 3 + 2) : t2 * 3 + 2;
      callback(j0, j1, j2);
    }
  }
}

/**
 * Create a face highlight group with its OWN copied Float32Array vertex buffers
 * (NEVER aliases the source mesh's live `posAttr`!).
 * @param {any} body
 * @param {any} face
 * @param {boolean} isPersistent
 * @returns {THREE.Group | null}
 */
export function buildFaceHighlightGroupFromBody(body, face, isPersistent) {
  if (!body?.mesh?.geometry || !face) return null;
  const fullGeom = body.mesh.geometry;
  const posAttr = fullGeom.attributes && fullGeom.attributes.position;
  const idxAttr = fullGeom.index || null;
  if (!posAttr) return null;

  /** @type {number[]} */
  const triCoords = [];
  /** @type {Map<string, { a: number, b: number, count: number }>} */
  const edgeMap = new Map();

  const addFaceEdge = (/** @type {number} */ v0, /** @type {number} */ v1) => {
    const min = v0 < v1 ? v0 : v1;
    const max = v0 < v1 ? v1 : v0;
    const key = `${min}_${max}`;
    const entry = edgeMap.get(key);
    if (entry) entry.count++;
    else edgeMap.set(key, { a: min, b: max, count: 1 });
  };

  forEachFaceTriangle(face, posAttr, idxAttr, (i0, i1, i2) => {
    triCoords.push(
      posAttr.getX(i0), posAttr.getY(i0), posAttr.getZ(i0),
      posAttr.getX(i1), posAttr.getY(i1), posAttr.getZ(i1),
      posAttr.getX(i2), posAttr.getY(i2), posAttr.getZ(i2)
    );
    addFaceEdge(i0, i1);
    addFaceEdge(i1, i2);
    addFaceEdge(i2, i0);
  });

  if (triCoords.length === 0) return null;

  const group = new THREE.Group();
  group.name = isPersistent ? 'selected_face_highlight' : 'preview_face_highlight';
  group.userData = { ...(group.userData || {}), isViewportHelper: true, ownerBodyId: body.id };

  // Dedicated copied position buffer (completely decoupled from body.mesh.geometry.attributes.position!)
  const hGeom = new THREE.BufferGeometry();
  hGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triCoords), 3));

  const activeClipPlanes = Array.isArray(body?.mesh?.material?.clippingPlanes)
    ? body.mesh.material.clippingPlanes
    : (Array.isArray(body?.mesh?.material) && Array.isArray(body.mesh.material[0]?.clippingPlanes)
      ? body.mesh.material[0].clippingPlanes
      : []);

  const fillColor = isPersistent ? 0xf97316 : 0xfb923c;
  const fillMat = new THREE.MeshBasicMaterial({
    color: fillColor,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: isPersistent ? 0.55 : 0.38,
    depthTest: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    clippingPlanes: activeClipPlanes
  });
  const faceMesh = new THREE.Mesh(hGeom, fillMat);
  faceMesh.renderOrder = 998;
  group.add(faceMesh);

  /** @type {number[]} */
  const boundaryCoords = [];
  edgeMap.forEach((edge) => {
    if (edge.count === 1) {
      boundaryCoords.push(
        posAttr.getX(edge.a), posAttr.getY(edge.a), posAttr.getZ(edge.a),
        posAttr.getX(edge.b), posAttr.getY(edge.b), posAttr.getZ(edge.b)
      );
    }
  });

  if (boundaryCoords.length > 0) {
    const edgeGeom = new THREE.BufferGeometry();
    edgeGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(boundaryCoords), 3));

    const edgeMat = new THREE.LineBasicMaterial({
      color: 0xea580c,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
      depthWrite: false,
      clippingPlanes: activeClipPlanes
    });
    const edgeLines = new THREE.LineSegments(edgeGeom, edgeMat);
    edgeLines.renderOrder = 999;
    group.add(edgeLines);

    const ghostMat = new THREE.LineBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.22,
      depthTest: true,
      depthWrite: false,
      clippingPlanes: activeClipPlanes
    });
    const ghostLines = new THREE.LineSegments(edgeGeom, ghostMat);
    ghostLines.renderOrder = 997;
    group.add(ghostLines);
  }

  body.mesh.updateWorldMatrix?.(true, false);
  group.matrix.copy(body.mesh.matrixWorld);
  if (body.mesh.isInstancedMesh && typeof body.instanceId === 'number' && typeof body.mesh.getMatrixAt === 'function') {
    const instMat = new THREE.Matrix4();
    body.mesh.getMatrixAt(body.instanceId, instMat);
    group.matrix.multiply(instMat);
  }
  group.matrixAutoUpdate = false;

  return group;
}

/**
 * Create the v4 Assembly Tree controller.
 * @param {Record<string, any>} [deps]
 */
export function createAssemblyTree(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {'bodies' | 'sw' | 'holes' | 'props'} */
  let activeTreeSubTab = 'bodies';
  /** @type {'all' | 'visible' | 'hidden'} */
  let visibilityFilter = 'all';
  /** @type {Set<string | number>} */
  const selectedBodyIds = new Set();
  /** @type {string | number | null} */
  let lastClickedBodyId = null;
  /** @type {any} */
  let cachedFeatureTree = null;
  /** @type {any} */
  let cachedSwMetadata = null;
  /** @type {any[]} */
  let cachedHoleGroups = [];
  /** @type {any} */
  let cachedCatalog = null;
  /** @type {THREE.Group | null} */
  let holeHighlightGroup = null;
  /** @type {THREE.Group | null} */
  let previewFeatureGroup = null;
  /** @type {THREE.Group | null} */
  let pinnedFeatureGroup = null;
  /** @type {string | null} */
  let activeHoleId = null;
  /** @type {any} */
  let activeHoleBodyId = null;
  /** @type {string | null} */
  let activeFeatureId = null;
  /** @type {string | null} */
  let activeSwCategory = null;
  let activeHoleOpenedFace = false;
  /** @type {HTMLElement | null} */
  let treeContextMenuEl = null;
  /** @type {(() => void) | null} */
  let treeContextDocCleanup = null;

  function getFormatProfile() {
    const existing = store.get('formatProfile');
    if (existing && existing.capabilities) return existing;
    const bodies = getBodies();
    const meta = cachedSwMetadata || store.get('swMetadata') || null;
    const ft = cachedFeatureTree || store.get('featureTree') || null;
    const nodes = Array.isArray(ft) ? ft : (ft && Array.isArray(ft.nodes) ? ft.nodes : []);
    const hasBrepFaces = bodies.some((b) => Array.isArray(b?.data?.brepFaces) && b.data.brepFaces.length > 0);
    const hasStepHeaderMeta = Boolean(store.get('stepHeaderMetadata'));
    return buildFormatProfile({
      format: store.get('activeCadFormat') || 'STEP',
      bodyCount: bodies.length,
      hasBrepFaces,
      analyticFaceCount: hasBrepFaces ? 1 : 0,
      hasSwFeatures: nodes.length > 0,
      hasSwMetadata: Boolean(meta),
      hasSwSavedMass: Boolean(meta?.savedMassProperties),
      hasSwConfigs: Array.isArray(meta?.configurations) && meta.configurations.length > 0,
      missingSwPartsCount: Array.isArray(meta?.missingParts) ? meta.missingParts.length : 0,
      hasStepHeaderMeta
    });
  }

  function getActiveClippingPlanes() {
    if (typeof deps.sectionEngine?.getActiveSectionPlanes === 'function') {
      const planes = deps.sectionEngine.getActiveSectionPlanes();
      if (Array.isArray(planes)) return planes;
    }
    if (typeof deps.sectionEngine?.getActivePlanes === 'function') {
      const planes = deps.sectionEngine.getActivePlanes();
      if (Array.isArray(planes)) return planes;
    }
    return [];
  }

  /** @param {any} face */
  function getSurfaceTypeBadge(face) {
    const st = String(face?.surfaceType || '').trim().toLowerCase();
    if (st === 'plane' || st === 'planar') return 'Plane';
    if (st === 'cylinder' || st === 'cylindrical') return 'Cylinder';
    if (st === 'cone' || st === 'conical') return 'Cone';
    if (st === 'sphere' || st === 'spherical') return 'Sphere';
    if (st === 'torus' || st === 'toroidal') return 'Torus';
    return 'Freeform';
  }

  function applyEdgeRestore(/** @type {any} */ b) {
    if (!b) return;
    if (typeof deps.rendererCore?.setEdgeStyle === 'function') {
      const style = store.get('edgeStyle') || deps.rendererCore.getEdgeStyle?.() || 'auto';
      deps.rendererCore.setEdgeStyle(style);
      if (b.edgesMat) b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
      return;
    }
    if (b.edgesMat?.color) {
      b.edgesMat.color.setHex(0x14171d);
      b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
    }
  }

  function syncActiveHighlightsTransformAndVisibility() {
    const selGrp = store.get('selectedFaceGroup');
    if (selGrp && selGrp.userData?.ownerBodyId !== undefined) {
      const owner = findBodyById(selGrp.userData.ownerBodyId);
      if (owner?.mesh) {
        owner.mesh.updateWorldMatrix?.(true, false);
        selGrp.visible = Boolean(owner.mesh.visible);
        if (!selGrp.userData?.parentedToMesh && owner.mesh.matrixWorld) {
          selGrp.matrix.copy(owner.mesh.matrixWorld);
          if (owner.mesh.isInstancedMesh && typeof owner.instanceId === 'number' && typeof owner.mesh.getMatrixAt === 'function') {
            const instMat = new THREE.Matrix4();
            owner.mesh.getMatrixAt(owner.instanceId, instMat);
            selGrp.matrix.multiply(instMat);
          }
          selGrp.matrixAutoUpdate = false;
        }
      }
    }
    if (holeHighlightGroup && activeHoleBodyId !== null) {
      const owner = findBodyById(activeHoleBodyId);
      if (owner?.mesh) {
        holeHighlightGroup.visible = Boolean(owner.mesh.visible);
      }
    }
  }

  function syncActiveHighlightsClipping() {
    const planes = getActiveClippingPlanes();
    const applyToGroup = (/** @type {any} */ grp) => {
      if (!grp || typeof grp.traverse !== 'function') return;
      grp.traverse((child) => {
        const m = child?.material;
        if (!m) return;
        const arr = Array.isArray(m) ? m : [m];
        for (const mat of arr) {
          if (mat && 'clippingPlanes' in mat) {
            mat.clippingPlanes = planes;
            mat.needsUpdate = true;
          }
        }
      });
    };
    applyToGroup(holeHighlightGroup);
    applyToGroup(store.get('selectedFaceGroup'));
    applyToGroup(store.get('previewFaceGroup'));
  }

  /** @param {string} reason */
  function refreshMassDisplayFromEngine(reason) {
    if (typeof document === 'undefined') return;
    if (selectedBodyIds.size > 1) syncMultiSelectUi();
    if (activeTreeSubTab === 'props') renderPropertiesTab(cachedSwMetadata);
    void reason;
  }

  if (typeof store.on === 'function') {
    store.on('drawerClosed', () => {
      clearFacePreview();
      clearBodyPreview();
    });
    store.on('explodeChanged', () => {
      syncActiveHighlightsTransformAndVisibility();
    });
    store.on('visibilityChanged', () => {
      syncActiveHighlightsTransformAndVisibility();
    });
    store.on('sectionChanged', () => {
      syncActiveHighlightsClipping();
    });
    store.on('unitChanged', () => {
      updateAllTreeNodes();
      if (activeTreeSubTab === 'holes') renderHolesAndFacesTab();
      if (activeTreeSubTab === 'props') renderPropertiesTab(cachedSwMetadata);
    });
    store.on('materialsChanged', () => {
      refreshMassDisplayFromEngine('materialsChanged');
      updateAllTreeNodes();
    });
    store.on('referenceGeometryChanged', (/** @type {any} */ state) => {
      syncReferenceGeometryHighlights(state);
    });
  }

  function getRefGeoEngine() {
    return deps.referenceGeometryEngine || store.get('referenceGeometryEngine') || null;
  }

  /** @param {any} [stateArg] */
  function syncReferenceGeometryHighlights(stateArg) {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    const st = stateArg || getRefGeoEngine()?.getState?.() || {};
    const pinnedSet = new Set(Array.isArray(st.pinnedPlanes) ? st.pinnedPlanes : []);
    const originPinned = Boolean(st.originPinned);

    document.querySelectorAll('[data-ref-plane]').forEach((node) => {
      const el = /** @type {HTMLElement} */ (node);
      const pid = el.dataset?.refPlane || el.getAttribute?.('data-ref-plane') || '';
      const active = pinnedSet.has(pid);
      if (el.classList?.contains('sw-feature-row')) {
        el.classList.toggle('sw-row-pinned', active);
        el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
        el.querySelector?.('.sw-row-live-cue')?.classList?.toggle('active', active);
      } else {
        el.classList?.toggle('active', active);
        el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      }
    });

    document.querySelectorAll('[data-ref-origin]').forEach((node) => {
      const el = /** @type {HTMLElement} */ (node);
      if (el.classList?.contains('sw-feature-row')) {
        el.classList.toggle('sw-row-pinned', originPinned);
        el.setAttribute?.('aria-pressed', originPinned ? 'true' : 'false');
        el.querySelector?.('.sw-row-live-cue')?.classList?.toggle('active', originPinned);
      } else {
        el.classList?.toggle('active', originPinned);
        el.setAttribute?.('aria-pressed', originPinned ? 'true' : 'false');
      }
    });
  }

  function syncSwCategoryHighlights() {
    if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
    document.querySelectorAll('[data-linked-category]').forEach((node) => {
      const el = /** @type {HTMLElement} */ (node);
      const cat = el.dataset?.linkedCategory || el.getAttribute?.('data-linked-category') || '';
      el.classList?.toggle('sw-row-pinned', Boolean(activeSwCategory && cat === activeSwCategory));
    });
  }

  /** @param {any} value */
  function cleanNegZeroText(value) {
    return String(value ?? '').replace(/-0(\.0+)?(?=\b|\s|[^0-9]|$)/g, '0$1');
  }

  /** @param {any[]} [bodiesArg] */
  function ensureCatalog(bodiesArg) {
    const unit = store.get('currentUnit') || 'mm';
    const bodies = Array.isArray(bodiesArg) ? bodiesArg : getBodies();
    const catalog = buildDetectedFeaturesCatalog(bodies, {
      unitId: unit,
      convertFromMmFn: convertFromMm
    });
    if (!bodiesArg) {
      cachedCatalog = catalog;
      store.set('detectedFeaturesCatalog', catalog, { silent: true });
    }
    return catalog;
  }

  function toast(/** @type {string} */ msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  /** @param {Record<string, any>} payload */
  function postHost(payload) {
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

  /** @param {string} text */
  function copyTextHostFirst(text) {
    if (!text) return false;
    const sent = postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text });
    if (!sent && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    return true;
  }

  /** @param {string} reason @param {boolean} [updateShadows=true] */
  function requestTreeRender(reason, updateShadows = true) {
    if (typeof deps.requestRender === 'function') deps.requestRender(3);
    store.emit('renderRequested', { reason, frames: 3, updateShadows });
  }

  function getBodies() {
    const list = deps.getModelBodies?.() || store.get('modelBodies');
    return Array.isArray(list) ? list : [];
  }

  /** @param {any} bodyId */
  function findBodyById(bodyId) {
    const bodies = getBodies();
    for (let i = 0; i < bodies.length; i++) {
      if (bodies[i] && bodies[i].id === bodyId) return bodies[i];
    }
    if (bodyId !== null && bodyId !== undefined && bodyId !== '') {
      const target = String(bodyId);
      for (let i = 0; i < bodies.length; i++) {
        if (bodies[i] && String(bodies[i].id) === target) return bodies[i];
      }
    }
    return null;
  }

  /** @param {any} b */
  function getBodyMaterials(b) {
    if (!b) return [];
    if (b.mesh?.material) return Array.isArray(b.mesh.material) ? b.mesh.material : [b.mesh.material];
    if (b.material) return Array.isArray(b.material) ? b.material : [b.material];
    return [];
  }

  /** @param {any} b */
  function syncBodyMeshUserData(b) {
    if (!b || !b.mesh) return;
    if (!b.mesh.userData) b.mesh.userData = {};
    b.mesh.userData.isHidden = !b.mesh.visible;
    b.mesh.userData.isGhosted = Boolean(b.isGhosted);
  }

  /** @param {any} b */
  function syncBodyTrailVisibility(b) {
    if (!b || !b.trailLine) return;
    const explodePercent = store.get('currentExplodePercent') || 0;
    const trailsActive = store.get('isExplodeTrailsActive') !== false;
    const isVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    b.trailLine.visible = Boolean(isVisible && explodePercent > 3 && trailsActive);
  }

  /**
   * Sync every sub-assembly header eye icon based on its descendants' current visibility.
   */
  function syncAllSubAssemblyEyeIcons() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    const bodies = getBodies();
    const bodyById = new Map();
    for (const b of bodies) bodyById.set(String(b.id), b);

    container.querySelectorAll('.tree-subassembly').forEach((grp) => {
      const el = /** @type {HTMLElement} */ (grp);
      const rawIds = el.dataset?.descendantIds || '';
      const ids = rawIds ? rawIds.split(',').filter(Boolean) : [];
      const anyVisible = ids.some((idStr) => {
        const b = bodyById.get(idStr);
        return b && (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden);
      });
      const visBtn = el.querySelector(':scope > .tree-subassembly-header .btn-subasm-vis') || el.querySelector('.btn-subasm-vis');
      if (visBtn) {
        visBtn.innerHTML = anyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
        visBtn.classList.toggle('active', anyVisible);
      }
    });
  }

  /** @param {any} b */
  function getBodyBoundingBox(b) {
    if (!b || !b.mesh) return null;
    if (b.mesh.isInstancedMesh && typeof b.instanceId === 'number' && b.mesh.geometry) {
      if (!b.mesh.geometry.boundingBox) b.mesh.geometry.computeBoundingBox?.();
      if (b.mesh.geometry.boundingBox) {
        b.mesh.updateWorldMatrix?.(true, false);
        const worldMat = new THREE.Matrix4().copy(b.mesh.matrixWorld);
        const instMat = new THREE.Matrix4();
        b.mesh.getMatrixAt?.(b.instanceId, instMat);
        worldMat.multiply(instMat);
        return b.mesh.geometry.boundingBox.clone().applyMatrix4(worldMat);
      }
    }
    return new THREE.Box3().setFromObject(b.mesh);
  }

  /** @param {HTMLElement} container */
  function ensureTreeSearchBar(container) {
    if (typeof document === 'undefined' || !container) return null;
    const existing = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
    if (existing) {
      if (!existing.dataset.boundTreeSearch) {
        existing.dataset.boundTreeSearch = '1';
        existing.addEventListener('input', () => filterTreeNodes(existing.value));
      }
      return existing;
    }
    const parent = container.parentElement;
    if (!parent) return null;

    const bar = document.createElement('div');
    bar.id = 'tree-search-bar';
    bar.className = 'tree-search-bar';

    const input = document.createElement('input');
    input.type = 'search';
    input.id = 'tree-search-input';
    input.className = 'tree-search-input';
    input.placeholder = 'Filter parts & assemblies...';
    input.dataset.boundTreeSearch = '1';
    input.addEventListener('input', () => filterTreeNodes(input.value));

    bar.appendChild(input);
    parent.insertBefore(bar, container);
    return input;
  }

  function bindBatchButtons() {
    if (typeof document === 'undefined') return;
    const bind = (/** @type {string} */ id, /** @type {() => void} */ fn) => {
      const btn = document.getElementById(id);
      if (btn && !btn.dataset.boundAssemblyTree) {
        btn.dataset.boundAssemblyTree = '1';
        btn.addEventListener('click', fn);
      }
    };
    bind('btn-tree-showall', () => showAllBodies());
    bind('btn-tree-solidall', () => solidAllBodies());
    bind('btn-tree-resetcolors', () => {
      if (typeof deps.appearancePopover?.resetAllColors === 'function') {
        deps.appearancePopover.resetAllColors();
      } else if (typeof deps.materialsEngine?.resetToCadNativeColors === 'function') {
        deps.materialsEngine.resetToCadNativeColors();
      }
      toast('Restored native CAD colors');
    });
    bind('btn-tree-invert', () => invertBodyVisibility());
    bind('btn-tree-autocolor', () => deps.appearancePopover?.autoColorizeAssembly?.());
    bind('btn-exit-isolate', () => resetBodyIsolation());
    bind('btn-tree-expand-all', () => expandAllSubAssemblies());
    bind('btn-tree-collapse-all', () => collapseAllSubAssemblies());
    bind('btn-tree-multi-hide', () => hideSelectedBodies());
    bind('btn-tree-multi-ghost', () => ghostSelectedBodies());
    bind('btn-tree-multi-isolate', () => isolateSelectedBodies());
    bind('btn-tree-multi-clear', () => clearMultiSelection());
    bind('btn-copy-sw-properties', () => copyPropertiesMarkdown());
    bind('btn-clear-hole-highlight', () => {
      clearHoleHighlight();
      clearFeatureHighlight();
    });

    const subTabIds = [
      { id: 'btn-tree-tab-bodies', tab: /** @type {const} */ ('bodies') },
      { id: 'btn-tree-tab-sw', tab: /** @type {const} */ ('sw') },
      { id: 'btn-tree-tab-holes', tab: /** @type {const} */ ('holes') },
      { id: 'btn-tree-tab-props', tab: /** @type {const} */ ('props') }
    ];
    for (const item of subTabIds) {
      bind(item.id, () => setActiveTreeSubTab(item.tab));
    }

    const filterIds = [
      { id: 'tree-filter-all', mode: /** @type {const} */ ('all') },
      { id: 'tree-filter-visible', mode: /** @type {const} */ ('visible') },
      { id: 'tree-filter-hidden', mode: /** @type {const} */ ('hidden') }
    ];
    for (const f of filterIds) {
      bind(f.id, () => setVisibilityFilter(f.mode));
    }

    const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
    if (searchInput && !searchInput.dataset.boundTreeSearch) {
      searchInput.dataset.boundTreeSearch = '1';
      searchInput.addEventListener('input', () => filterTreeNodes(searchInput.value));
    }
  }

  /** @param {any} b */
  function createBodyNodeElement(b) {
    const isolatedBodyId = store.get('isolatedBodyId');
    const isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    const isMultiSelected = selectedBodyIds.has(b.id);
    const node = document.createElement('div');
    node.className =
      'tree-node' +
      (isEffectivelyVisible ? '' : ' hidden-body') +
      (isolatedBodyId === b.id ? ' isolated' : '') +
      (isMultiSelected ? ' multi-selected' : '');
    node.id = 'tree-node-' + b.id;
    node.dataset.bodyId = String(b.id);
    node.dataset.bodyName = String(b.name || '').toLowerCase();

    const colorHex = getBodySwatchHex(b);
    const unit = store.get('currentUnit') || 'mm';
    const volText = formatVolume(Number((b.data && b.data.volumeMm3) || b.volumeMm3 || 0), unit);
    const facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    const triCount = b.data?.index
      ? Math.round(b.data.index.length / 3).toLocaleString()
      : b.data?.position
        ? Math.round(b.data.position.length / 9).toLocaleString()
        : '0';
    const safeName = escapeHtml(b.name);
    const isSurfaceBody = Boolean(b.data && b.data.isWatertight === false && (!b.data.volumeMm3 || b.data.volumeMm3 <= 1e-6));
    const bodyGlyph = renderCadIcon(isSurfaceBody ? 'surfaceBody' : 'solidBody', { size: 14, className: 'tree-cad-icon' });
    const instanceBadge =
      b.data && (b.data.isInstanced || b.data.sharedGeometryId !== undefined)
        ? '<span class="tree-instance-badge" title="Instanced / Shared Geometry">×Inst</span>'
        : '';

    node.innerHTML =
      '<div class="tree-node-top">' +
      '<div class="tree-node-info" title="Click to Highlight & Focus (Ctrl/Shift for Multi-Select)">' +
      `<span class="tree-node-type-icon">${bodyGlyph}</span>` +
      `<span class="tree-color-swatch" style="background-color: ${colorHex};" title="Click to Change Body Color & Material"></span>` +
      `<span class="tree-node-name" title="${safeName}">${safeName}</span>` +
      instanceBadge +
      '</div>' +
      '<div class="tree-node-actions">' +
      `<button type="button" class="btn-tree-action btn-tree-vis ${isEffectivelyVisible ? 'active' : ''}" title="Toggle Visibility" aria-label="Toggle Visibility" data-id="${b.id}">${isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff}</button>` +
      `<button type="button" class="btn-tree-action btn-tree-ghost ${b.isGhosted ? 'active' : ''}" title="Toggle Transparent X-Ray" aria-label="Toggle Transparent X-Ray" data-id="${b.id}">${TREE_ICONS.ghost}</button>` +
      `<button type="button" class="btn-tree-action btn-tree-isolate ${isolatedBodyId === b.id ? 'active' : ''}" title="Isolate Body" aria-label="Isolate Body" data-id="${b.id}">${TREE_ICONS.isolate}</button>` +
      '</div></div>' +
      `<div class="tree-node-meta"><span class="tree-node-vol selectable-text">${escapeHtml(volText)}</span><span>·</span><span>${facesCount} Faces</span><span>·</span><span>${triCount} Tri</span></div>` +
      (facesCount > 0
        ? `<div class="tree-faces-toggle" data-id="${b.id}"><span class="tree-chevron">${TREE_ICONS.chevronRight}</span> <span>B-Rep Faces (${facesCount})</span></div><div class="tree-faces-list" id="tree-faces-${b.id}" style="display: none;"></div>`
        : '');

    const nameSpan = /** @type {HTMLElement | null} */ (node.querySelector('.tree-node-name'));
    if (nameSpan) {
      nameSpan.textContent = b.name || '';
      nameSpan.title = b.name || '';
    }

    const topEl = node.querySelector('.tree-node-top');
    topEl?.addEventListener('mouseenter', () => previewBodyInScene(b.id));
    topEl?.addEventListener('mouseleave', () => clearBodyPreview());
    topEl?.addEventListener('click', (e) => {
      const t = /** @type {HTMLElement | null} */ (e.target);
      if (t?.closest?.('.tree-node-actions') || t?.closest?.('.tree-color-swatch') || t?.closest?.('button')) return;
      e.stopPropagation?.();
      const mouseEv = /** @type {MouseEvent} */ (e);
      if (mouseEv.ctrlKey || mouseEv.metaKey || mouseEv.shiftKey) {
        selectBodyWithModifiers(b.id, {
          ctrlKey: Boolean(mouseEv.ctrlKey || mouseEv.metaKey),
          shiftKey: Boolean(mouseEv.shiftKey)
        });
      } else {
        selectBodyWithModifiers(b.id, { ctrlKey: false, shiftKey: false });
        selectAndFocusBody(b.id);
      }
    });
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault?.();
      e.stopPropagation?.();
      const mouseEv = /** @type {MouseEvent} */ (e);
      openTreeContextMenu(b.id, mouseEv.clientX || 0, mouseEv.clientY || 0, node);
    });

    const swatch = node.querySelector('.tree-color-swatch');
    swatch?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      deps.appearancePopover?.openColorPickerPopover?.(b.id, swatch);
    });

    node.querySelector('.btn-tree-vis')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      setBodyVisibility(b.id);
    });
    node.querySelector('.btn-tree-ghost')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      setBodyGhostMode(b.id);
    });
    node.querySelector('.btn-tree-isolate')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      isolateBody(b.id);
    });

    const facesToggle = node.querySelector('.tree-faces-toggle');
    facesToggle?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const facesList = /** @type {HTMLElement | null} */ (node.querySelector(`#tree-faces-${b.id}`));
      const chevron = facesToggle.querySelector('.tree-chevron');
      if (!facesList) return;
      const isExp = facesList.style.display !== 'none';
      if (isExp) {
        facesList.style.display = 'none';
        if (chevron) chevron.innerHTML = TREE_ICONS.chevronRight;
      } else {
        facesList.style.display = 'flex';
        if (chevron) chevron.innerHTML = TREE_ICONS.chevronDown;
        if (facesList.children.length === 0) renderFacesSubList(b.id, facesList);
      }
    });

    return node;
  }

  /** @param {any} treeNode @param {Map<any, any>} bodyById @param {any[]} out */
  function collectDescendantBodyIds(treeNode, bodyById, out) {
    if (!treeNode || typeof treeNode !== 'object') return;
    if (Array.isArray(treeNode.meshes)) {
      for (const idx of treeNode.meshes) {
        if (bodyById.has(idx)) out.push(idx);
      }
    }
    if (Array.isArray(treeNode.children)) {
      for (const ch of treeNode.children) collectDescendantBodyIds(ch, bodyById, out);
    }
  }

  /** @param {any} treeNode */
  function hasHierarchyDepth(treeNode) {
    if (!treeNode || !Array.isArray(treeNode.children) || treeNode.children.length === 0) return false;
    return treeNode.children.some(
      (/** @type {any} */ ch) =>
        ch && ((Array.isArray(ch.children) && ch.children.length > 0) || (Array.isArray(ch.meshes) && ch.meshes.length > 0))
    );
  }

  /** @param {any} treeNode @param {Map<any, any>} bodyById @param {Set<any>} renderedBodyIds @param {number} depth */
  function renderSubAssemblyNode(treeNode, bodyById, renderedBodyIds, depth) {
    const groupEl = document.createElement('div');
    groupEl.className = 'tree-subassembly';
    groupEl.dataset.subassemblyName = String(treeNode.name || 'Assembly').toLowerCase();
    groupEl.style.paddingLeft = (depth > 0 ? Math.min(depth * 10, 40) : 0) + 'px';

    /** @type {any[]} */
    const descendantIds = [];
    collectDescendantBodyIds(treeNode, bodyById, descendantIds);
    groupEl.dataset.descendantIds = descendantIds.join(',');

    const headerEl = document.createElement('div');
    headerEl.className = 'tree-subassembly-header';
    headerEl.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 6px; cursor:pointer; user-select:none; border-radius:4px;';

    const anyVisibleInit = descendantIds.some((id) => {
      const b = bodyById.get(id);
      return b && (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden);
    });
    const safeGroupName = escapeHtml(treeNode.name || 'Sub-Assembly');
    const subAsmGlyph = renderCadIcon(depth === 0 ? 'assembly' : 'subassembly', { size: 14, className: 'tree-cad-icon' });
    headerEl.innerHTML =
      '<div class="tree-subassembly-title" style="display:flex; align-items:center; gap:5px; min-width:0;">' +
      `<span class="tree-subassembly-chevron">${TREE_ICONS.chevronDown}</span>` +
      `<span class="tree-node-type-icon">${subAsmGlyph}</span>` +
      `<span class="tree-subassembly-name" title="${safeGroupName}" style="font-weight:600; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeGroupName}</span>` +
      `<span class="tree-subassembly-count" style="opacity:0.65; font-size:10px;">(${descendantIds.length})</span>` +
      '</div>' +
      `<button type="button" class="btn-tree-action btn-subasm-vis ${anyVisibleInit ? 'active' : ''}" title="Toggle Sub-Assembly Visibility" aria-label="Toggle Sub-Assembly Visibility">${anyVisibleInit ? TREE_ICONS.eye : TREE_ICONS.eyeOff}</button>`;

    const childrenContainer = document.createElement('div');
    childrenContainer.className = 'tree-subassembly-children';
    childrenContainer.style.cssText = 'display:flex; flex-direction:column; gap:4px;';

    if (Array.isArray(treeNode.meshes)) {
      for (const bId of treeNode.meshes) {
        const body = bodyById.get(bId);
        if (body && !renderedBodyIds.has(body.id)) {
          renderedBodyIds.add(body.id);
          childrenContainer.appendChild(createBodyNodeElement(body));
        }
      }
    }
    if (Array.isArray(treeNode.children)) {
      for (const childNode of treeNode.children) {
        if (!childNode) continue;
        /** @type {any[]} */
        const childIds = [];
        collectDescendantBodyIds(childNode, bodyById, childIds);
        if (childIds.length === 0 && !childNode.isHidden) continue;
        if ((!childNode.children || childNode.children.length === 0) && Array.isArray(childNode.meshes) && childNode.meshes.length === 1) {
          const singleBody = bodyById.get(childNode.meshes[0]);
          if (singleBody && !renderedBodyIds.has(singleBody.id)) {
            renderedBodyIds.add(singleBody.id);
            childrenContainer.appendChild(createBodyNodeElement(singleBody));
          }
        } else {
          childrenContainer.appendChild(renderSubAssemblyNode(childNode, bodyById, renderedBodyIds, depth + 1));
        }
      }
    }

    const chevronEl = headerEl.querySelector('.tree-subassembly-chevron');
    headerEl.addEventListener('click', (e) => {
      if (/** @type {HTMLElement | null} */ (e.target)?.closest?.('.btn-subasm-vis')) return;
      const collapsed = childrenContainer.style.display === 'none';
      childrenContainer.style.display = collapsed ? 'flex' : 'none';
      if (chevronEl) chevronEl.innerHTML = collapsed ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight;
    });

    headerEl.querySelector('.btn-subasm-vis')?.addEventListener('click', (e) => {
      e.stopPropagation?.();
      const anyVisible = descendantIds.some((id) => {
        const b = bodyById.get(id);
        return b && (b.mesh ? b.mesh.visible : !b.isHidden);
      });
      const nextVisible = !anyVisible;
      if (store.get('isolatedBodyId') !== null) {
        store.set('isolatedBodyId', null);
        hideIsolateBanner();
      }
      for (const id of descendantIds) {
        const b = bodyById.get(id);
        if (!b) continue;
        b.isHidden = !nextVisible;
        if (b.mesh) b.mesh.visible = nextVisible;
        syncBodyMeshUserData(b);
        syncBodyTrailVisibility(b);
        updateTreeItemState(b.id);
      }
      syncAllSubAssemblyEyeIcons();
      updateVisibleCounter();
      filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
      store.emit('visibilityChanged', { groupName: treeNode.name || 'Sub-Assembly', visible: nextVisible, bodyIds: descendantIds.slice() });
      requestTreeRender('subassemblyVisibility', true);
    });

    groupEl.appendChild(headerEl);
    groupEl.appendChild(childrenContainer);
    return groupEl;
  }

  /** Update visible count badge (`8 / 12 Visible`). */
  function updateVisibleCounter() {
    if (typeof document === 'undefined') return;
    const bodies = getBodies();
    const total = bodies.length;
    let visible = 0;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (b && (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden)) visible++;
    }
    const counterEl = document.getElementById('tree-visible-counter');
    if (counterEl) counterEl.textContent = `${visible} / ${total} Visible`;
    const countBadge = document.getElementById('tree-body-count');
    if (countBadge) countBadge.textContent = `${total} ${total === 1 ? 'Solid' : 'Bodies'}`;
  }

  /** @param {'bodies' | 'sw' | 'holes' | 'props'} tabId */
  function setActiveTreeSubTab(tabId) {
    clearFacePreview();
    clearBodyPreview();
    const valid = tabId === 'sw' || tabId === 'holes' || tabId === 'props' ? tabId : 'bodies';
    activeTreeSubTab = valid;
    if (typeof document === 'undefined') return valid;

    const tabs = ['bodies', 'sw', 'holes', 'props'];
    for (const id of tabs) {
      const btn = document.getElementById(`btn-tree-tab-${id}`);
      const pane = document.getElementById(`tree-subpane-${id}`);
      const isAct = id === valid;
      if (btn) {
        btn.classList?.toggle('active', isAct);
        btn.setAttribute?.('aria-selected', isAct ? 'true' : 'false');
      }
      if (pane && pane.style) {
        pane.style.display = isAct ? 'flex' : 'none';
      }
    }
    if (valid === 'holes') renderHolesAndFacesTab();
    else if (valid === 'sw') renderSwFeaturesTab(cachedFeatureTree);
    else if (valid === 'props') renderPropertiesTab(cachedSwMetadata);
    return valid;
  }

  /** @param {'all' | 'visible' | 'hidden'} mode */
  function setVisibilityFilter(mode) {
    const normalized = mode === 'visible' || mode === 'hidden' ? mode : 'all';
    visibilityFilter = normalized;
    if (typeof document !== 'undefined') {
      const pills = [
        { id: 'tree-filter-all', key: 'all' },
        { id: 'tree-filter-visible', key: 'visible' },
        { id: 'tree-filter-hidden', key: 'hidden' }
      ];
      for (const p of pills) {
        const el = document.getElementById(p.id);
        el?.classList?.toggle('active', p.key === normalized);
        el?.setAttribute?.('aria-pressed', p.key === normalized ? 'true' : 'false');
      }
      const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
      filterTreeNodes(searchInput ? searchInput.value : '', normalized);
    }
    return normalized;
  }

  function expandAllSubAssemblies() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    container.querySelectorAll('.tree-subassembly-children').forEach((ch) => {
      const el = /** @type {HTMLElement} */ (ch);
      if (el.style) el.style.display = 'flex';
    });
    container.querySelectorAll('.tree-subassembly-chevron').forEach((chev) => {
      chev.innerHTML = TREE_ICONS.chevronDown;
    });
  }

  function collapseAllSubAssemblies() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    container.querySelectorAll('.tree-subassembly-children').forEach((ch) => {
      const el = /** @type {HTMLElement} */ (ch);
      if (el.style) el.style.display = 'none';
    });
    container.querySelectorAll('.tree-subassembly-chevron').forEach((chev) => {
      chev.innerHTML = TREE_ICONS.chevronRight;
    });
  }

  /** @param {string} query @param {'all' | 'visible' | 'hidden'} [visFilterOverride] */
  function filterTreeNodes(query, visFilterOverride) {
    clearFacePreview();
    clearBodyPreview();
    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    const q = String(query || '').trim().toLowerCase();
    const filterMode = visFilterOverride || visibilityFilter;
    const bodyById = new Map();
    for (const b of getBodies()) {
      if (b) bodyById.set(String(b.id), b);
    }

    container.querySelectorAll('.tree-node').forEach((leaf) => {
      const el = /** @type {HTMLElement} */ (leaf);
      const name = el.dataset?.bodyName || (el.textContent || '').toLowerCase();
      const b = bodyById.get(String(el.dataset?.bodyId || ''));
      const isVis = b ? (b.mesh ? Boolean(b.mesh.visible) : !b.isHidden) : !el.classList?.contains?.('hidden-body');
      const matchesQuery = !q || name.includes(q);
      const matchesVis =
        filterMode === 'all' ||
        (filterMode === 'visible' && isVis) ||
        (filterMode === 'hidden' && !isVis);
      el.style.display = matchesQuery && matchesVis ? '' : 'none';
    });

    const groups = Array.from(container.querySelectorAll('.tree-subassembly'));
    for (let g = groups.length - 1; g >= 0; g--) {
      const grp = /** @type {HTMLElement} */ (groups[g]);
      const gMatches = Boolean(q && (grp.dataset?.subassemblyName || '').includes(q));
      const childLeaves = Array.from(grp.querySelectorAll('.tree-node'));
      let anyVisibleLeaf = false;
      for (const l of childLeaves) {
        const leafEl = /** @type {HTMLElement} */ (l);
        if (gMatches && filterMode === 'all') {
          leafEl.style.display = '';
          anyVisibleLeaf = true;
        } else if (leafEl.style.display !== 'none') {
          anyVisibleLeaf = true;
        }
      }
      grp.style.display = (!q && filterMode === 'all') || (gMatches && filterMode === 'all') || anyVisibleLeaf ? '' : 'none';
    }
  }

  /** Compute canonical mass in grams for a single body using materialsEngine as source of truth. */
  function getBodyMassGrams(b) {
    if (!b) return 0;
    const volMm3 = Math.abs(Number(b.data?.volumeMm3 || b.volumeMm3 || 0)) || 0;
    if (volMm3 <= 0) return 0;
    let density = (typeof b.materialDensity === 'number' && Number.isFinite(b.materialDensity) && b.materialDensity > 0)
      ? b.materialDensity
      : 0;
    if (density <= 0 && typeof deps.materialsEngine?.getBodyDensity === 'function') {
      const engD = Number(deps.materialsEngine.getBodyDensity(b));
      if (Number.isFinite(engD) && engD > 0) density = engD;
    }
    if (density <= 0) {
      const storeD = Number(store.get('selectedMaterialDensity'));
      density = Number.isFinite(storeD) && storeD > 0 ? storeD : 2.70;
    }
    return (volMm3 / 1000.0) * density;
  }

  function getSelectedCombinedMassGrams() {
    if (selectedBodyIds.size === 0) return 0;
    if (typeof deps.materialsEngine?.computeAssemblyMassSummary === 'function') {
      const summary = deps.materialsEngine.computeAssemblyMassSummary({ visibleOnly: false });
      if (summary && Array.isArray(summary.perBody)) {
        const idSet = new Set(Array.from(selectedBodyIds).map((id) => String(id)));
        let sum = 0;
        let matched = 0;
        for (const row of summary.perBody) {
          if (row && idSet.has(String(row.bodyId ?? row.id))) {
            sum += Number(row.massG ?? row.massGrams ?? 0) || 0;
            matched++;
          }
        }
        if (matched > 0) return sum;
      }
    }
    let total = 0;
    for (const id of selectedBodyIds) {
      const b = findBodyById(id);
      if (b) total += getBodyMassGrams(b);
    }
    return total;
  }

  function syncMultiSelectUi() {
    if (typeof document === 'undefined') return;
    const bodies = getBodies();
    for (const b of bodies) {
      if (!b) continue;
      const node = document.getElementById('tree-node-' + b.id);
      node?.classList?.toggle('multi-selected', selectedBodyIds.has(b.id));
    }
    const bar = document.getElementById('tree-multiselect-bar');
    const summary = document.getElementById('tree-multiselect-summary');
    if (bar && bar.style) {
      bar.style.display = selectedBodyIds.size > 1 ? 'flex' : 'none';
    }
    if (summary) {
      const massText = formatMass(getSelectedCombinedMassGrams(), store.get('currentUnit') || 'mm');
      summary.textContent = `${selectedBodyIds.size} Selected | Combined Mass: ${massText}`;
    }
  }

  /**
   * Handle plain, Ctrl+Click, or Shift+Click body selection inside the tree.
   * @param {string | number} bodyId
   * @param {{ ctrlKey?: boolean, shiftKey?: boolean }} [mods]
   */
  function selectBodyWithModifiers(bodyId, mods = {}) {
    const bodies = getBodies();
    const exists = bodies.some((b) => b && b.id === bodyId);
    if (!exists) return [];

    if (mods.shiftKey && lastClickedBodyId !== null) {
      /** @type {any[]} */
      let orderedBodies = bodies;
      if (typeof document !== 'undefined') {
        const container = document.getElementById('tree-content');
        const domNodes = container ? Array.from(container.querySelectorAll('.tree-node')) : [];
        if (domNodes.length > 0) {
          const bodyById = new Map();
          for (const b of bodies) if (b) bodyById.set(String(b.id), b);
          const visibleDom = domNodes
            .filter((el) => /** @type {HTMLElement} */ (el).style?.display !== 'none')
            .map((el) => bodyById.get(String(/** @type {HTMLElement} */ (el).dataset?.bodyId || '')))
            .filter(Boolean);
          if (visibleDom.length > 0) orderedBodies = visibleDom;
        }
      }
      const idxA = orderedBodies.findIndex((b) => b && b.id === lastClickedBodyId);
      const idxB = orderedBodies.findIndex((b) => b && b.id === bodyId);
      if (idxA >= 0 && idxB >= 0) {
        const lo = Math.min(idxA, idxB);
        const hi = Math.max(idxA, idxB);
        if (!mods.ctrlKey) selectedBodyIds.clear();
        for (let i = lo; i <= hi; i++) {
          if (orderedBodies[i]) selectedBodyIds.add(orderedBodies[i].id);
        }
      } else {
        selectedBodyIds.add(bodyId);
      }
    } else if (mods.ctrlKey) {
      if (selectedBodyIds.has(bodyId)) selectedBodyIds.delete(bodyId);
      else selectedBodyIds.add(bodyId);
      lastClickedBodyId = bodyId;
    } else {
      selectedBodyIds.clear();
      selectedBodyIds.add(bodyId);
      lastClickedBodyId = bodyId;
    }

    syncMultiSelectUi();
    return Array.from(selectedBodyIds);
  }

  function clearMultiSelection() {
    selectedBodyIds.clear();
    lastClickedBodyId = null;
    syncMultiSelectUi();
  }

  function hideSelectedBodies() {
    if (selectedBodyIds.size === 0) return;
    if (store.get('isolatedBodyId') !== null) {
      store.set('isolatedBodyId', null);
      hideIsolateBanner();
    }
    const ids = Array.from(selectedBodyIds);
    for (const id of ids) {
      const b = findBodyById(id);
      if (!b) continue;
      b.isHidden = true;
      if (b.mesh) b.mesh.visible = false;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
      updateTreeItemState(b.id);
    }
    syncAllSubAssemblyEyeIcons();
    updateVisibleCounter();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'))?.value || '');
    store.emit('visibilityChanged', { action: 'hideSelected', bodyIds: ids });
    requestTreeRender('hideSelectedBodies', true);
  }

  function ghostSelectedBodies() {
    if (selectedBodyIds.size === 0) return;
    const ids = Array.from(selectedBodyIds);
    const allGhosted = ids.every((id) => Boolean(findBodyById(id)?.isGhosted));
    const targetGhost = !allGhosted;
    for (const id of ids) {
      setBodyGhostMode(id, targetGhost);
    }
  }

  function isolateSelectedBodies() {
    if (selectedBodyIds.size === 0) return;
    if (selectedBodyIds.size === 1) {
      const only = Array.from(selectedBodyIds)[0];
      isolateBody(only);
      return;
    }
    store.set('isolatedBodyId', null);
    hideIsolateBanner();
    const ids = new Set(selectedBodyIds);
    for (const b of getBodies()) {
      if (!b) continue;
      const vis = ids.has(b.id);
      b.isHidden = !vis;
      if (b.mesh) b.mesh.visible = vis;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { action: 'isolateSelected', bodyIds: Array.from(ids) });
    requestTreeRender('isolateSelectedBodies', true);
  }

  /** Flip visibility of every body in the scene. */
  function invertBodyVisibility() {
    if (store.get('isolatedBodyId') !== null) {
      store.set('isolatedBodyId', null);
      hideIsolateBanner();
    }
    const bodies = getBodies();
    for (const b of bodies) {
      if (!b) continue;
      const curVis = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
      const nextVis = !curVis;
      b.isHidden = !nextVis;
      if (b.mesh) b.mesh.visible = nextVis;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { action: 'invertVisibility', isolatedBodyId: null });
    requestTreeRender('invertVisibility', true);
  }

  function closeTreeContextMenu() {
    if (treeContextMenuEl && treeContextMenuEl.parentNode) {
      treeContextMenuEl.parentNode.removeChild(treeContextMenuEl);
    }
    treeContextMenuEl = null;
    if (treeContextDocCleanup) {
      treeContextDocCleanup();
      treeContextDocCleanup = null;
    }
  }

  /**
   * Open floating context menu on a tree body row.
   * @param {string | number} bodyId
   * @param {number} clientX
   * @param {number} clientY
   * @param {HTMLElement | null} [anchorEl]
   */
  function openTreeContextMenu(bodyId, clientX, clientY, anchorEl = null) {
    if (typeof document === 'undefined' || !document.body) return null;
    const b = findBodyById(bodyId);
    if (!b) return null;
    closeTreeContextMenu();

    const menu = document.createElement('div');
    menu.id = 'tree-row-context-menu';
    menu.className = 'tree-context-menu';
    menu.setAttribute('role', 'menu');
    const winW = typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024;
    const winH = typeof window !== 'undefined' ? window.innerHeight || 768 : 768;
    const left = Math.max(8, Math.min(clientX, winW - 210));
    const top = Math.max(8, Math.min(clientY, winH - 250));
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;

    const isVis = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    const isIso = store.get('isolatedBodyId') === b.id;
    const actions = [
      { label: isVis ? 'Hide Body' : 'Show Body', fn: () => setBodyVisibility(b.id, !isVis) },
      { label: isIso ? 'Exit Isolate' : 'Isolate Body', fn: () => isolateBody(b.id) },
      { label: b.isGhosted ? 'Make Solid' : 'Ghost (X-Ray)', fn: () => setBodyGhostMode(b.id) },
      { label: 'Zoom to Fit', fn: () => zoomToBody(b.id) },
      { label: 'Appearance...', fn: () => deps.appearancePopover?.openColorPickerPopover?.(b.id, anchorEl || menu) }
    ];
    const fp = getFormatProfile();
    if (fp.isAssembly && getBodies().length > 1) {
      actions.push({
        label: 'Set as Explode Anchor',
        fn: () => {
          deps.explodedView?.setAnchorBody?.(b.id);
          toast(`Explode anchor: ${b.name}`);
        }
      });
    }
    actions.push({
      label: 'Copy Name',
      fn: () => {
        copyTextHostFirst(String(b.name || ''));
        toast(`Copied name: ${b.name}`);
      }
    });

    for (const act of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tree-context-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = act.label;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation?.();
        closeTreeContextMenu();
        act.fn();
      });
      menu.appendChild(btn);
    }

    document.body.appendChild(menu);
    treeContextMenuEl = menu;

    const onDocPointer = (/** @type {any} */ ev) => {
      if (treeContextMenuEl && !treeContextMenuEl.contains?.(ev?.target)) {
        closeTreeContextMenu();
      }
    };
    const onDocKey = (/** @type {KeyboardEvent} */ ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault?.();
        ev.stopImmediatePropagation?.();
        closeTreeContextMenu();
      }
    };
    document.addEventListener('pointerdown', onDocPointer, true);
    document.addEventListener('keydown', onDocKey, true);
    treeContextDocCleanup = () => {
      document.removeEventListener('pointerdown', onDocPointer, true);
      document.removeEventListener('keydown', onDocKey, true);
    };
    return menu;
  }

  /**
   * Build an authentic recursive SolidWorks FeatureManager Design Tree DOM element.
   * Shared by both the Info tab (`renderPropertiesTab`) and the Features subtab (`renderSwFeaturesTab`).
   * @param {any} featureTree
   * @param {any} swMetadata
   * @param {any[]} bodies
   * @param {{ isPrimary?: boolean }} [options]
   */
  function buildSwFeatureManagerDom(featureTree, swMetadata, bodies, options = {}) {
    const isPrimary = Boolean(options.isPrimary);
    const nodes = Array.isArray(featureTree)
      ? featureTree
      : (featureTree && Array.isArray(featureTree.nodes) ? featureTree.nodes : []);
    const safeBodies = Array.isArray(bodies) ? bodies : [];

    /** @param {any[]} list @returns {number} */
    const countNodes = (list) => {
      let c = 0;
      for (const n of list) {
        if (!n) continue;
        c += 1;
        if (Array.isArray(n.children) && n.children.length > 0) c += countNodes(n.children);
      }
      return c;
    };
    const totalCount = countNodes(nodes);

    const root = document.createElement('div');
    root.className = 'sw-tree-root';

    /** @type {Array<{ kidsEl: HTMLElement, row: HTMLElement, defaultCollapsed: boolean }>} */
    const folders = [];
    /** @type {Array<{ wrap: HTMLElement, nameLower: string, parentWrap: HTMLElement | null, isFolder: boolean, kidsEl: HTMLElement | null, row: HTMLElement }>} */
    const filterEntries = [];

    const setFolderExpanded = (/** @type {HTMLElement} */ row, /** @type {HTMLElement} */ kidsEl, /** @type {boolean} */ expanded) => {
      kidsEl.style.display = expanded ? 'flex' : 'none';
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      const chev = row.querySelector('.sw-feature-chevron');
      if (chev) chev.innerHTML = expanded ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight;
    };

    // Toolbar: Expand All / Collapse All + inline filter when >= 6 nodes
    const toolbar = document.createElement('div');
    toolbar.className = 'sw-tree-toolbar';

    let filterInput = null;
    if (totalCount >= 6) {
      filterInput = document.createElement('input');
      filterInput.type = 'text';
      if (isPrimary) filterInput.id = 'sw-tree-filter-input';
      filterInput.className = 'sw-tree-filter-input';
      filterInput.placeholder = 'Filter features...';
      filterInput.setAttribute('aria-label', 'Filter SolidWorks features');
      toolbar.appendChild(filterInput);
    }

    const btnExpandAll = document.createElement('button');
    btnExpandAll.type = 'button';
    if (isPrimary) btnExpandAll.id = 'btn-sw-tree-expand-all';
    btnExpandAll.className = 'sw-tree-mini-btn';
    btnExpandAll.textContent = 'Expand';
    btnExpandAll.title = 'Expand all FeatureManager folders';
    btnExpandAll.addEventListener('click', () => {
      for (const f of folders) setFolderExpanded(f.row, f.kidsEl, true);
    });
    toolbar.appendChild(btnExpandAll);

    const btnCollapseAll = document.createElement('button');
    btnCollapseAll.type = 'button';
    if (isPrimary) btnCollapseAll.id = 'btn-sw-tree-collapse-all';
    btnCollapseAll.className = 'sw-tree-mini-btn';
    btnCollapseAll.textContent = 'Collapse';
    btnCollapseAll.title = 'Collapse all FeatureManager folders';
    btnCollapseAll.addEventListener('click', () => {
      for (const f of folders) setFolderExpanded(f.row, f.kidsEl, false);
    });
    toolbar.appendChild(btnCollapseAll);
    root.appendChild(toolbar);

    const treeList = document.createElement('div');
    treeList.className = 'sw-tree-list';
    root.appendChild(treeList);

    // 1. Root Document Node
    const catalog = ensureCatalog(safeBodies);
    const refGeo = getRefGeoEngine();
    const refState = refGeo?.getState?.() || {};
    const pinnedPlanes = new Set(Array.isArray(refState.pinnedPlanes) ? refState.pinnedPlanes : []);
    const originPinned = Boolean(refState.originPinned);

    const fmtRaw = String(store.get('activeCadFormat') || '').toUpperCase();
    const hasMatesFolder = nodes.some((n) => n && (String(n.id || '') === 'mates-folder' || String(n.name || '').toLowerCase() === 'mates'));
    const isAsmDoc = fmtRaw === 'SLDASM' || hasMatesFolder || safeBodies.length > 1;
    const docName = String(swMetadata?.fileName || store.get('modelName') || (isAsmDoc ? 'Assembly' : 'Part'));
    const activeCfg = Array.isArray(swMetadata?.configurations)
      ? swMetadata.configurations.find((/** @type {any} */ c) => c && (c.isActive || c.active))
      : null;
    const cfgLabel = activeCfg?.name || swMetadata?.activeConfiguration || 'Default';
    const docRow = document.createElement('div');
    docRow.className = 'sw-feature-row sw-tree-doc-row sw-row-readonly';
    docRow.innerHTML =
      `<span class="sw-feature-spacer"></span>` +
      `<span class="sw-feature-icon">${renderCadIcon(isAsmDoc ? 'assembly' : 'part', { size: 15 })}</span>` +
      `<span class="sw-feature-name" title="${escapeHtml(docName)}">${escapeHtml(docName)}</span>` +
      `<span class="sw-tree-doc-config">(${escapeHtml(cfgLabel)})</span>`;
    treeList.appendChild(docRow);

    // 2. Material Node (clickable -> switches cleanly to Mass drawer tab)
    if (swMetadata?.material && String(swMetadata.material).trim()) {
      const matName = String(swMetadata.material).trim();
      const matRow = document.createElement('div');
      matRow.className = 'sw-feature-row sw-tree-material-row sw-row-interactive';
      matRow.setAttribute('role', 'button');
      matRow.setAttribute('tabindex', '0');
      matRow.title = 'View mass & material properties';
      matRow.innerHTML =
        `<span class="sw-feature-spacer"></span>` +
        `<span class="sw-feature-icon">${renderCadIcon('material', { size: 15, fallback: 'solidBody' })}</span>` +
        `<span class="sw-feature-name" title="${escapeHtml(matName)}">Material &lt;${escapeHtml(matName)}&gt;</span>`;
      const openMassTab = () => {
        if (typeof deps.switchDrawerTab === 'function') deps.switchDrawerTab('mass');
        else if (typeof deps.openDrawer === 'function') deps.openDrawer('mass');
        else store.emit?.('drawerTabRequested', { tab: 'mass' });
      };
      matRow.addEventListener('click', openMassTab);
      matRow.addEventListener('keydown', (/** @type {any} */ e) => {
        if (e?.key === 'Enter' || e?.key === ' ') {
          e.preventDefault?.();
          openMassTab();
        }
      });
      treeList.appendChild(matRow);
    }

    // 3. Solid / Surface Bodies Folder (interactive: hover previews, click selects & focuses body)
    if (safeBodies.length > 0) {
      const bodiesWrap = document.createElement('div');
      bodiesWrap.className = 'sw-feature-node-wrap';
      const bodiesRow = document.createElement('div');
      bodiesRow.className = 'sw-feature-row sw-feature-folder sw-tree-folder-row sw-row-interactive';
      bodiesRow.setAttribute('role', 'button');
      bodiesRow.setAttribute('tabindex', '0');
      bodiesRow.dataset.featureKind = 'bodiesFolder';
      const startBodiesExpanded = safeBodies.length <= 6;
      bodiesRow.setAttribute('aria-expanded', startBodiesExpanded ? 'true' : 'false');
      bodiesRow.innerHTML =
        `<span class="sw-feature-chevron">${startBodiesExpanded ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight}</span>` +
        `<span class="sw-feature-icon">${renderCadIcon('folder', { size: 15 })}</span>` +
        `<span class="sw-feature-name">Solid Bodies</span>` +
        `<span class="sw-feature-count">(${safeBodies.length})</span>`;
      bodiesWrap.appendChild(bodiesRow);

      const bodiesKids = document.createElement('div');
      bodiesKids.className = 'sw-feature-children sw-tree-children';
      bodiesKids.style.display = startBodiesExpanded ? 'flex' : 'none';
      for (const b of safeBodies) {
        if (!b) continue;
        const bWrap = document.createElement('div');
        bWrap.className = 'sw-feature-node-wrap';
        const bRow = document.createElement('div');
        bRow.className = 'sw-feature-row sw-tree-body-row sw-row-interactive';
        bRow.setAttribute('role', 'button');
        bRow.setAttribute('tabindex', '0');
        bRow.dataset.bodyId = String(b.id ?? '');
        const bIcon = b.data?.isSurface ? 'surfaceBody' : 'solidBody';
        const swatch = getBodySwatchHex(b);
        const bName = String(b.name || `Body ${b.id ?? ''}`);
        bRow.innerHTML =
          `<span class="sw-feature-spacer"></span>` +
          `<span class="sw-feature-icon">${renderCadIcon(bIcon, { size: 14 })}</span>` +
          `<span class="sw-tree-body-swatch" style="background:${escapeHtml(swatch)};" aria-hidden="true"></span>` +
          `<span class="sw-feature-name" title="${escapeHtml(bName)}">${escapeHtml(bName)}</span>`;
        const onPickBody = () => selectAndFocusBody(b.id);
        bRow.addEventListener('mouseenter', () => previewBodyInScene(b.id));
        bRow.addEventListener('mouseleave', () => clearBodyPreview());
        bRow.addEventListener('click', onPickBody);
        bRow.addEventListener('keydown', (/** @type {any} */ e) => {
          if (e?.key === 'Enter' || e?.key === ' ') {
            e.preventDefault?.();
            onPickBody();
          }
        });
        bWrap.appendChild(bRow);
        bodiesKids.appendChild(bWrap);
        filterEntries.push({
          wrap: bWrap,
          nameLower: bName.toLowerCase(),
          parentWrap: bodiesWrap,
          isFolder: false,
          kidsEl: null,
          row: bRow
        });
      }
      bodiesRow.addEventListener('click', () => setFolderExpanded(bodiesRow, bodiesKids, bodiesKids.style.display === 'none'));
      bodiesRow.addEventListener('keydown', (/** @type {any} */ e) => {
        if (e?.key === 'Enter' || e?.key === ' ') {
          e.preventDefault?.();
          setFolderExpanded(bodiesRow, bodiesKids, bodiesKids.style.display === 'none');
        }
      });
      bodiesWrap.appendChild(bodiesKids);
      treeList.appendChild(bodiesWrap);
      folders.push({ kidsEl: bodiesKids, row: bodiesRow, defaultCollapsed: !startBodiesExpanded });
      filterEntries.push({
        wrap: bodiesWrap,
        nameLower: 'solid bodies',
        parentWrap: null,
        isFolder: true,
        kidsEl: bodiesKids,
        row: bodiesRow
      });
    }

    // 4. Recursive FeatureManager Nodes (partitioned into Top Ref Zone / Feature History / Mates)
    /** @type {Record<string, string>} */
    const CATEGORY_SINGULAR = {
      holes: 'hole',
      slots: 'slot',
      fillets: 'fillet',
      chamfers: 'chamfer',
      spheres: 'sphere'
    };
    /** @type {Record<string, string>} */
    const CATEGORY_PLURAL = {
      holes: 'holes',
      slots: 'slots',
      fillets: 'fillets',
      chamfers: 'chamfers',
      spheres: 'spheres'
    };

    const buildFeatureNodeEl = (/** @type {any} */ node, /** @type {HTMLElement | null} */ parentWrap) => {
      const rowWrap = document.createElement('div');
      rowWrap.className = 'sw-feature-node-wrap';

      const hasChildren = Array.isArray(node.children) && node.children.length > 0;
      const isSuppressed = Boolean(node.suppressed);
      const isMatesFolder = String(node.id || '') === 'mates-folder' || String(node.name || '').toLowerCase() === 'mates';
      const defaultCollapsed = Boolean(node.defaultCollapsed);
      const interactivity = isSwNodeDirectlyInteractive(node, catalog);
      const isRefPlane = interactivity.interactive && interactivity.mode === 'ref_plane';
      const isRefOrigin = interactivity.interactive && interactivity.mode === 'ref_origin';
      const isCatLink = interactivity.interactive && interactivity.mode === 'category_link';
      const isInteractive = isRefPlane || isRefOrigin || isCatLink;
      const isPinnedRef = (isRefPlane && pinnedPlanes.has(String(interactivity.target || '')))
        || (isRefOrigin && originPinned);
      const isPinnedCat = Boolean(isCatLink && activeSwCategory && interactivity.category === activeSwCategory);

      const row = document.createElement('div');
      row.className =
        'sw-feature-row' +
        (isSuppressed ? ' sw-feature-suppressed' : '') +
        (hasChildren ? ' sw-feature-folder' : '') +
        (String(node.kind || '').startsWith('mate') ? ' sw-mate-row' : '') +
        (isInteractive ? ' sw-row-interactive' : (hasChildren ? '' : ' sw-row-readonly')) +
        ((isPinnedRef || isPinnedCat) ? ' sw-row-pinned' : '');
      row.dataset.featureKind = String(node.kind || '');
      if (isMatesFolder) row.dataset.folderRole = 'mates';
      if (isRefPlane) row.dataset.refPlane = String(interactivity.target || '');
      if (isRefOrigin) row.dataset.refOrigin = 'true';
      if (isCatLink) row.dataset.linkedCategory = String(interactivity.category || '');

      const iconName = node.icon || node.kind || 'part';
      const iconHtml = renderCadIcon(iconName, { size: 15, className: 'sw-feature-svg', fallback: 'part' });
      const chevHtml = hasChildren
        ? `<span class="sw-feature-chevron">${defaultCollapsed ? TREE_ICONS.chevronRight : TREE_ICONS.chevronDown}</span>`
        : '<span class="sw-feature-spacer"></span>';
      const suppressedHtml = isSuppressed
        ? `<span class="sw-suppressed-badge" title="Suppressed">${renderCadIcon('suppressed', { size: 12 })} Suppressed</span>`
        : '';
      let cueHtml = '';
      if (isRefPlane || isRefOrigin) {
        cueHtml = `<span class="sw-row-live-cue${isPinnedRef ? ' active' : ''}" aria-hidden="true">${TREE_ICONS.eye}</span>`;
      } else if (isCatLink) {
        const catKey = String(interactivity.category || '');
        const catPlural = CATEGORY_PLURAL[catKey] || catKey;
        const cnt = Number(interactivity.count) || 0;
        cueHtml = `<span class="sw-row-category-pill" title="Highlight all detected ${escapeHtml(catPlural)} in 3D">${cnt} detected</span>`;
      }
      const nodeName = String(node.name || '');

      row.innerHTML =
        `${chevHtml}` +
        `<span class="sw-feature-icon">${iconHtml}</span>` +
        `<span class="sw-feature-name" title="${escapeHtml(nodeName)}">${escapeHtml(nodeName)}</span>` +
        (hasChildren ? `<span class="sw-feature-count">(${node.children.length})</span>` : '') +
        suppressedHtml +
        cueHtml;

      rowWrap.appendChild(row);

      let kidsEl = null;
      if (hasChildren) {
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-expanded', defaultCollapsed ? 'false' : 'true');
        kidsEl = document.createElement('div');
        kidsEl.className = 'sw-feature-children sw-tree-children';
        kidsEl.style.display = defaultCollapsed ? 'none' : 'flex';
        for (const ch of node.children) {
          if (ch) kidsEl.appendChild(buildFeatureNodeEl(ch, rowWrap));
        }
        const toggleNode = () => setFolderExpanded(row, /** @type {HTMLElement} */ (kidsEl), /** @type {HTMLElement} */ (kidsEl).style.display === 'none');
        if (isCatLink) {
          row.addEventListener('click', (/** @type {any} */ e) => {
            const target = e?.target;
            const clickedChevron = Boolean(
              target?.classList?.contains?.('sw-feature-chevron') ||
              target?.closest?.('.sw-feature-chevron')
            );
            if (clickedChevron) {
              toggleNode();
              return;
            }
            highlightFeatureCategory(/** @type {any} */ (interactivity.category), { pin: true });
          });
        } else {
          row.addEventListener('click', toggleNode);
        }
        row.addEventListener('keydown', (/** @type {any} */ e) => {
          if (e?.key === 'Enter' || e?.key === ' ') {
            e.preventDefault?.();
            if (isCatLink) highlightFeatureCategory(/** @type {any} */ (interactivity.category), { pin: true });
            else toggleNode();
          }
        });
        rowWrap.appendChild(kidsEl);
        folders.push({ kidsEl, row, defaultCollapsed });
      }

      if (isRefPlane) {
        const targetId = String(interactivity.target || 'front');
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-pressed', isPinnedRef ? 'true' : 'false');
        row.addEventListener('mouseenter', () => getRefGeoEngine()?.hoverPlane?.(targetId));
        row.addEventListener('mouseleave', () => getRefGeoEngine()?.hoverPlane?.(null));
        const onTogglePlane = () => {
          getRefGeoEngine()?.togglePinPlane?.(targetId);
          syncReferenceGeometryHighlights();
        };
        row.addEventListener('click', onTogglePlane);
        row.addEventListener('keydown', (/** @type {any} */ e) => {
          if (e?.key === 'Enter' || e?.key === ' ') {
            e.preventDefault?.();
            onTogglePlane();
          }
        });
      } else if (isRefOrigin) {
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-pressed', isPinnedRef ? 'true' : 'false');
        row.addEventListener('mouseenter', () => getRefGeoEngine()?.hoverOrigin?.(true));
        row.addEventListener('mouseleave', () => getRefGeoEngine()?.hoverOrigin?.(false));
        const onToggleOrigin = () => {
          getRefGeoEngine()?.togglePinOrigin?.();
          syncReferenceGeometryHighlights();
        };
        row.addEventListener('click', onToggleOrigin);
        row.addEventListener('keydown', (/** @type {any} */ e) => {
          if (e?.key === 'Enter' || e?.key === ' ') {
            e.preventDefault?.();
            onToggleOrigin();
          }
        });
      } else if (isCatLink) {
        const catKey = String(interactivity.category || '');
        row.addEventListener('mouseenter', () => highlightFeatureCategory(catKey, { hover: true }));
        row.addEventListener('mouseleave', () => clearFeaturePreview());
        if (!hasChildren) {
          row.setAttribute('role', 'button');
          row.setAttribute('tabindex', '0');
          row.setAttribute('aria-pressed', isPinnedCat ? 'true' : 'false');
          row.addEventListener('click', () => {
            highlightFeatureCategory(catKey, { pin: true });
            const lbl = (Number(interactivity.count) || 0) === 1
              ? (CATEGORY_SINGULAR[catKey] || catKey)
              : (CATEGORY_PLURAL[catKey] || catKey);
            void lbl;
          });
          row.addEventListener('keydown', (/** @type {any} */ e) => {
            if (e?.key === 'Enter' || e?.key === ' ') {
              e.preventDefault?.();
              highlightFeatureCategory(catKey, { pin: true });
            }
          });
        }
      }

      filterEntries.push({
        wrap: rowWrap,
        nameLower: nodeName.toLowerCase(),
        parentWrap,
        isFolder: hasChildren,
        kidsEl,
        row
      });
      return rowWrap;
    };

    /** @param {any} n */
    const isTopRefNode = (n) => {
      const k = String(n?.kind || '').trim();
      const lower = String(n?.name || '').trim().toLowerCase();
      return lower === 'front plane' || lower === 'top plane' || lower === 'right plane'
        || (k === 'plane' && (lower === 'front' || lower === 'top' || lower === 'right'))
        || k === 'origin' || lower === 'origin';
    };
    /** @param {any} n */
    const isMatesRootNode = (n) =>
      String(n?.id || '') === 'mates-folder' || String(n?.name || '').toLowerCase() === 'mates';

    /** @type {any[]} */
    const topRefNodes = [];
    /** @type {any[]} */
    const historyNodes = [];
    /** @type {any[]} */
    const matesNodes = [];
    for (const node of nodes) {
      if (!node) continue;
      if (isTopRefNode(node)) topRefNodes.push(node);
      else if (isMatesRootNode(node)) matesNodes.push(node);
      else historyNodes.push(node);
    }

    // Guarantee Front, Top, Right Plane & Origin live in the Top Zone even if omitted by metadata
    /** @type {Array<{ id: string, name: string, kind: string, icon: string }>} */
    const defaultRefs = [
      { id: 'sw-default-front', name: 'Front Plane', kind: 'plane', icon: 'plane' },
      { id: 'sw-default-top', name: 'Top Plane', kind: 'plane', icon: 'plane' },
      { id: 'sw-default-right', name: 'Right Plane', kind: 'plane', icon: 'plane' },
      { id: 'sw-default-origin', name: 'Origin', kind: 'origin', icon: 'origin' }
    ];
    for (const dRef of defaultRefs) {
      const exists = topRefNodes.some((n) => {
        const l = String(n?.name || '').trim().toLowerCase();
        const k = String(n?.kind || '').trim();
        if (dRef.kind === 'origin') return k === 'origin' || l === 'origin';
        const base = dRef.name.toLowerCase().replace(' plane', '');
        return l === dRef.name.toLowerCase() || (k === 'plane' && l === base);
      });
      if (!exists) topRefNodes.push(dRef);
    }

    const appendDivider = () => {
      const div = document.createElement('div');
      div.className = 'sw-tree-divider';
      div.setAttribute('role', 'separator');
      treeList.appendChild(div);
    };

    for (const n of topRefNodes) treeList.appendChild(buildFeatureNodeEl(n, null));
    if (historyNodes.length > 0 || matesNodes.length > 0) appendDivider();
    for (const n of historyNodes) treeList.appendChild(buildFeatureNodeEl(n, null));
    if (matesNodes.length > 0 && historyNodes.length > 0) appendDivider();
    for (const n of matesNodes) treeList.appendChild(buildFeatureNodeEl(n, null));

    const emptyFilterNote = document.createElement('div');
    emptyFilterNote.className = 'sw-tree-empty-filter';
    emptyFilterNote.textContent = 'No matching features found.';
    emptyFilterNote.style.display = 'none';
    treeList.appendChild(emptyFilterNote);

    if (filterInput) {
      filterInput.addEventListener('input', () => {
        const q = String(filterInput.value || '').trim().toLowerCase();
        if (!q) {
          for (const e of filterEntries) e.wrap.style.display = '';
          for (const f of folders) setFolderExpanded(f.row, f.kidsEl, !f.defaultCollapsed);
          emptyFilterNote.style.display = 'none';
          return;
        }
        /** @type {Set<HTMLElement>} */
        const visibleWraps = new Set();
        const byWrap = new Map(filterEntries.map((e) => [e.wrap, e]));
        let matches = 0;
        for (const e of filterEntries) {
          if (e.nameLower.includes(q)) {
            matches++;
            visibleWraps.add(e.wrap);
            let p = e.parentWrap;
            while (p) {
              visibleWraps.add(p);
              const pe = byWrap.get(p);
              if (pe?.kidsEl) setFolderExpanded(pe.row, pe.kidsEl, true);
              p = pe ? pe.parentWrap : null;
            }
          }
        }
        for (const e of filterEntries) {
          e.wrap.style.display = visibleWraps.has(e.wrap) ? '' : 'none';
        }
        emptyFilterNote.style.display = matches === 0 ? 'block' : 'none';
      });
    }

    return root;
  }

  /**
   * Render SolidWorks FeatureManager tree inside `#tree-sw-content`.
   * @param {any} [featureTreeArg]
   */
  function renderSwFeaturesTab(featureTreeArg) {
    if (featureTreeArg !== undefined) {
      cachedFeatureTree = featureTreeArg;
      store.set('featureTree', featureTreeArg, { silent: true });
    }
    const ft = featureTreeArg !== undefined ? featureTreeArg : (cachedFeatureTree || store.get('featureTree') || null);
    if (typeof document === 'undefined') return;

    const badge = document.getElementById('tree-sw-badge');
    const tabBtn = document.getElementById('btn-tree-tab-sw');
    const container = document.getElementById('tree-sw-content');

    const nodes = Array.isArray(ft) ? ft : (ft && Array.isArray(ft.nodes) ? ft.nodes : []);
    const totalCount = nodes.reduce((acc, n) => acc + 1 + (Array.isArray(n?.children) ? n.children.length : 0), 0);

    if (badge) {
      badge.textContent = String(totalCount);
      if (badge.style) badge.style.display = totalCount > 0 ? 'inline-flex' : 'none';
    }
    tabBtn?.classList?.toggle('has-sw-data', totalCount > 0);

    if (!container) return;
    container.innerHTML = '';

    if (nodes.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'tree-subtab-empty';
      empty.textContent = 'Native FeatureManager tree is available for SolidWorks (.SLDPRT / .SLDASM) files.';
      container.appendChild(empty);
      return;
    }

    const meta = cachedSwMetadata || store.get('swMetadata') || null;
    container.appendChild(buildSwFeatureManagerDom(ft, meta, getBodies(), { isPrimary: false }));
  }

  /**
   * Detect and group full circular holes & cylindrical faces (>= 300 deg sweep ONLY).
   * Strictly rejects partial fillets, open arcs, and unbounded coaxial merges.
   * @param {any[]} [bodiesArg]
   */
  function detectHolesAndCylinders(bodiesArg) {
    const bodies = Array.isArray(bodiesArg) ? bodiesArg : getBodies();
    /** @type {any[]} */
    const rawItems = [];

    for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
      const b = bodies[bIdx];
      if (!b) continue;
      if (b.mesh && typeof b.mesh.updateMatrixWorld === 'function') {
        b.mesh.updateMatrixWorld(true);
      }
      /** @type {THREE.Matrix4 | null} */
      let matWorld = b.mesh?.matrixWorld ? b.mesh.matrixWorld.clone() : null;
      if (b.mesh?.isInstancedMesh && typeof b.instanceId === 'number' && typeof b.mesh.getMatrixAt === 'function') {
        const instMat = new THREE.Matrix4();
        b.mesh.getMatrixAt(b.instanceId, instMat);
        matWorld = matWorld ? matWorld.multiply(instMat) : instMat;
      }
      let scale = 1;
      if (matWorld) {
        const e = matWorld.elements;
        const sx = Math.hypot(e[0], e[1], e[2]);
        const sy = Math.hypot(e[4], e[5], e[6]);
        const sz = Math.hypot(e[8], e[9], e[10]);
        const avg = (sx + sy + sz) / 3;
        if (Number.isFinite(avg) && avg > 1e-6) scale = avg;
      }

      const faces = b.data?.brepFaces || b.mesh?.userData?.brepFaces || [];
      for (let f = 0; f < faces.length; f++) {
        const bf = faces[f];
        if (!bf || bf.surfaceType !== 'cylinder' || !bf.cylinder) continue;
        const cyl = bf.cylinder;
        if (cyl.isFullCircle === false) continue;
        if (cyl.arcSpanDeg !== undefined && Number(cyl.arcSpanDeg) < 300) continue;
        if (cyl.featureKind === 'concave_arc' || cyl.featureKind === 'convex_arc') continue;
        const rawDiam = Number(cyl.diameter || (cyl.radius ? cyl.radius * 2 : 0));
        if (!Number.isFinite(rawDiam) || rawDiam <= 1e-4) continue;
        const cArr = Array.isArray(cyl.center) ? cyl.center : [0, 0, 0];
        const aArr = Array.isArray(cyl.axis) ? cyl.axis : [0, 0, 1];
        const centerVec = new THREE.Vector3(cArr[0] || 0, cArr[1] || 0, cArr[2] || 0);
        const axisVec = new THREE.Vector3(aArr[0] || 0, aArr[1] || 0, aArr[2] || 0);
        if (matWorld) {
          centerVec.applyMatrix4(matWorld);
          axisVec.transformDirection(matWorld);
        }
        if (axisVec.lengthSq() < 1e-10) axisVec.set(0, 0, 1);
        axisVec.normalize();

        rawItems.push({
          id: `hole-${rawItems.length + 1}`,
          bodyId: b.id,
          bodyName: b.name || `Body ${bIdx + 1}`,
          diameterMm: rawDiam * scale,
          radiusMm: (rawDiam * 0.5) * scale,
          depthMm: (Number(cyl.depth) || 0) * scale,
          isHole: cyl.isHole !== false,
          center: centerVec,
          axis: axisVec,
          brepFace: bf,
          edgeFeature: null
        });
      }

      const edgeFeats = b.data?.edgeFeatures || [];
      for (let eIdx = 0; eIdx < edgeFeats.length; eIdx++) {
        const ef = edgeFeats[eIdx];
        if (!ef || ef.type !== 'circle') continue;
        if (ef.isClosed === false || ef.isFullCircle === false) continue;
        if (ef.arcSpanDeg !== undefined && Number(ef.arcSpanDeg) < 300) continue;
        const rawDiam = Number(ef.diameter || (ef.radius ? ef.radius * 2 : 0));
        if (!Number.isFinite(rawDiam) || rawDiam <= 1e-4) continue;
        const cArr = Array.isArray(ef.center) ? ef.center : [0, 0, 0];
        const nArr = Array.isArray(ef.normal) ? ef.normal : [0, 0, 1];
        const centerVec = new THREE.Vector3(cArr[0] || 0, cArr[1] || 0, cArr[2] || 0);
        const axisVec = new THREE.Vector3(nArr[0] || 0, nArr[1] || 0, nArr[2] || 0);
        if (matWorld) {
          centerVec.applyMatrix4(matWorld);
          axisVec.transformDirection(matWorld);
        }
        if (axisVec.lengthSq() < 1e-10) axisVec.set(0, 0, 1);
        axisVec.normalize();

        const diamMm = rawDiam * scale;
        const efDepthMm = Number(ef.depth || 0) * scale;
        const maxAxialMergeMm = Math.max(diamMm * 8, 120);
        const matchedExisting = rawItems.find((existing) => {
          if (existing.bodyId !== b.id) return false;
          if (Math.abs(existing.diameterMm - diamMm) > Math.max(0.2, diamMm * 0.03)) return false;
          const axisDot = Math.abs(existing.axis.dot(axisVec));
          if (existing.brepFace) {
            const diff = centerVec.clone().sub(existing.center);
            const axial = Math.abs(diff.dot(existing.axis));
            const radial = diff.sub(existing.axis.clone().multiplyScalar(diff.dot(existing.axis))).length();
            return radial < Math.max(0.25, diamMm * 0.1) && axial <= existing.depthMm + 0.5;
          }
          if (existing.center.distanceTo(centerVec) < 0.05) return true;
          if (axisDot > 0.96 && existing.isHole === (ef.isHole !== false)) {
            const diff = centerVec.clone().sub(existing.center);
            const proj = diff.dot(existing.axis);
            if (Math.abs(proj) > maxAxialMergeMm) return false;
            const radial = diff.sub(existing.axis.clone().multiplyScalar(proj)).length();
            return radial < Math.max(0.3, diamMm * 0.1);
          }
          return false;
        });
        if (matchedExisting) {
          if (!matchedExisting.brepFace) {
            const proj = centerVec.dot(matchedExisting.axis);
            matchedExisting._minProj = Math.min(matchedExisting._minProj, proj);
            matchedExisting._maxProj = Math.max(matchedExisting._maxProj, proj);
            const span = matchedExisting._maxProj - matchedExisting._minProj;
            matchedExisting.depthMm = Math.max(matchedExisting.depthMm, efDepthMm, span);
            const midProj = 0.5 * (matchedExisting._minProj + matchedExisting._maxProj);
            const curProj = matchedExisting.center.dot(matchedExisting.axis);
            matchedExisting.center.addScaledVector(matchedExisting.axis, midProj - curProj);
          }
          continue;
        }

        const initProj = centerVec.dot(axisVec);
        rawItems.push({
          id: `hole-${rawItems.length + 1}`,
          bodyId: b.id,
          bodyName: b.name || `Body ${bIdx + 1}`,
          diameterMm: diamMm,
          radiusMm: diamMm * 0.5,
          depthMm: efDepthMm,
          isHole: ef.isHole !== false,
          center: centerVec,
          axis: axisVec,
          brepFace: null,
          edgeFeature: ef,
          _minProj: initProj,
          _maxProj: initProj
        });
      }
    }

    const globalEdges = store.get('modelEdgeFeatures') || [];
    for (let i = 0; i < globalEdges.length; i++) {
      const ef = globalEdges[i];
      if (!ef || ef.type !== 'circle') continue;
      if (ef.isClosed === false || ef.isFullCircle === false) continue;
      if (ef.arcSpanDeg !== undefined && Number(ef.arcSpanDeg) < 300) continue;
      const rawDiam = Number(ef.diameter || (ef.radius ? ef.radius * 2 : 0));
      if (!Number.isFinite(rawDiam) || rawDiam <= 1e-4) continue;
      let ownerBody = null;
      if (typeof ef.bodyIndex === 'number' && bodies[ef.bodyIndex]) {
        ownerBody = bodies[ef.bodyIndex];
      } else if (typeof ef._bodyIndex === 'number' && bodies[ef._bodyIndex]) {
        ownerBody = bodies[ef._bodyIndex];
      } else if (ef.bodyId !== undefined && ef.bodyId !== null) {
        ownerBody = bodies.find((b) => b && (b.id === ef.bodyId || String(b.id) === String(ef.bodyId))) || null;
      }
      if (!ownerBody) ownerBody = bodies[0];
      const ownerBodyId = ownerBody ? ownerBody.id : 0;

      /** @type {THREE.Matrix4 | null} */
      let gMatWorld = ownerBody?.mesh?.matrixWorld ? ownerBody.mesh.matrixWorld.clone() : null;
      if (ownerBody?.mesh?.isInstancedMesh && typeof ownerBody.instanceId === 'number' && typeof ownerBody.mesh.getMatrixAt === 'function') {
        const instMat = new THREE.Matrix4();
        ownerBody.mesh.getMatrixAt(ownerBody.instanceId, instMat);
        gMatWorld = gMatWorld ? gMatWorld.multiply(instMat) : instMat;
      }
      let gScale = 1;
      if (gMatWorld) {
        const e = gMatWorld.elements;
        const avg = (Math.hypot(e[0], e[1], e[2]) + Math.hypot(e[4], e[5], e[6]) + Math.hypot(e[8], e[9], e[10])) / 3;
        if (Number.isFinite(avg) && avg > 1e-6) gScale = avg;
      }

      const cArr = Array.isArray(ef.center) ? ef.center : [0, 0, 0];
      const nArr = Array.isArray(ef.normal) ? ef.normal : [0, 0, 1];
      const centerVec = new THREE.Vector3(cArr[0] || 0, cArr[1] || 0, cArr[2] || 0);
      const axisVec = new THREE.Vector3(nArr[0] || 0, nArr[1] || 0, nArr[2] || 0);
      if (gMatWorld) {
        centerVec.applyMatrix4(gMatWorld);
        axisVec.transformDirection(gMatWorld);
      }
      if (axisVec.lengthSq() < 1e-10) axisVec.set(0, 0, 1);
      axisVec.normalize();

      const diamMm = rawDiam * gScale;
      const efDepthMm = Number(ef.depth || 0) * gScale;
      const maxAxialMergeMm = Math.max(diamMm * 8, 120);
      const matchedGlobal = rawItems.find((existing) => {
        if (existing.bodyId !== ownerBodyId) return false;
        if (Math.abs(existing.diameterMm - diamMm) > Math.max(0.2, diamMm * 0.03)) return false;
        if (existing.brepFace) {
          const diff = centerVec.clone().sub(existing.center);
          const axial = Math.abs(diff.dot(existing.axis));
          const radial = diff.sub(existing.axis.clone().multiplyScalar(diff.dot(existing.axis))).length();
          return radial < Math.max(0.25, diamMm * 0.1) && axial <= existing.depthMm + 0.5;
        }
        if (existing.center.distanceTo(centerVec) < 0.05) return true;
        if (Math.abs(existing.axis.dot(axisVec)) > 0.96 && existing.isHole === (ef.isHole !== false)) {
          const diff = centerVec.clone().sub(existing.center);
          const proj = diff.dot(existing.axis);
          if (Math.abs(proj) > maxAxialMergeMm) return false;
          const radial = diff.sub(existing.axis.clone().multiplyScalar(proj)).length();
          return radial < Math.max(0.3, diamMm * 0.1);
        }
        return false;
      });
      if (matchedGlobal) {
        if (!matchedGlobal.brepFace) {
          const proj = centerVec.dot(matchedGlobal.axis);
          if (typeof matchedGlobal._minProj === 'number') {
            matchedGlobal._minProj = Math.min(matchedGlobal._minProj, proj);
            matchedGlobal._maxProj = Math.max(matchedGlobal._maxProj, proj);
            const span = matchedGlobal._maxProj - matchedGlobal._minProj;
            matchedGlobal.depthMm = Math.max(matchedGlobal.depthMm, efDepthMm, span);
            const midProj = 0.5 * (matchedGlobal._minProj + matchedGlobal._maxProj);
            const curProj = matchedGlobal.center.dot(matchedGlobal.axis);
            matchedGlobal.center.addScaledVector(matchedGlobal.axis, midProj - curProj);
          }
        }
        continue;
      }
      const initProj = centerVec.dot(axisVec);
      rawItems.push({
        id: `hole-${rawItems.length + 1}`,
        bodyId: ownerBodyId,
        bodyName: ownerBody ? ownerBody.name : 'Model',
        diameterMm: diamMm,
        radiusMm: diamMm * 0.5,
        depthMm: efDepthMm,
        isHole: ef.isHole !== false,
        center: centerVec,
        axis: axisVec,
        brepFace: null,
        edgeFeature: ef,
        _minProj: initProj,
        _maxProj: initProj
      });
    }

    // Spatial 3D-coincident deduplication across overlapping assembly bodies
    // (preserves stacked coaxial holes at distinct axial coordinates).
    /** @type {any[]} */
    const dedupedItems = [];
    for (let i = 0; i < rawItems.length; i++) {
      const cand = rawItems[i];
      let dupIdx = -1;
      for (let k = 0; k < dedupedItems.length; k++) {
        const ex = dedupedItems[k];
        if (ex.isHole !== cand.isHole) continue;
        const refD = Math.max(ex.diameterMm, cand.diameterMm);
        if (Math.abs(ex.diameterMm - cand.diameterMm) > Math.max(0.08, 0.015 * refD)) continue;
        if (Math.abs(ex.axis.dot(cand.axis)) < 0.985) continue;
        if (ex.center.distanceTo(cand.center) > Math.max(0.25, 0.05 * refD)) continue;
        const refDepth = Math.max(ex.depthMm, cand.depthMm, 1);
        if (Math.abs(ex.depthMm - cand.depthMm) > Math.max(0.25, 0.05 * refDepth)) continue;
        dupIdx = k;
        break;
      }
      if (dupIdx < 0) {
        dedupedItems.push(cand);
      } else if (!dedupedItems[dupIdx].brepFace && cand.brepFace) {
        dedupedItems[dupIdx] = cand;
      }
    }
    for (let i = 0; i < dedupedItems.length; i++) {
      dedupedItems[i].id = `hole-${i + 1}`;
    }

    /** @type {Map<string, { diameterKey: number, diameterMm: number, isHole: boolean, items: any[] }>} */
    const groupsMap = new Map();
    for (const item of dedupedItems) {
      const roundedKey = Math.round(item.diameterMm * 100) / 100;
      const key = `${item.isHole ? 'H' : 'C'}:${roundedKey.toFixed(2)}`;
      let g = groupsMap.get(key);
      if (!g) {
        g = { diameterKey: roundedKey, diameterMm: roundedKey, isHole: item.isHole, items: [] };
        groupsMap.set(key, g);
      }
      g.items.push(item);
    }

    const groups = Array.from(groupsMap.values()).sort((a, b) => a.diameterMm - b.diameterMm);
    cachedHoleGroups = groups;
    return groups;
  }

  function clearHoleHighlight() {
    const hadHole = Boolean(holeHighlightGroup || activeHoleId !== null);
    if (holeHighlightGroup) {
      if (holeHighlightGroup.parent && typeof holeHighlightGroup.parent.remove === 'function') {
        holeHighlightGroup.parent.remove(holeHighlightGroup);
      }
      disposeHighlightGroup(holeHighlightGroup);
      holeHighlightGroup = null;
    }
    const shouldClearFace = activeHoleOpenedFace;
    activeHoleId = null;
    activeHoleBodyId = null;
    activeHoleOpenedFace = false;
    store.set('activeHoleId', null);

    if (shouldClearFace) {
      deselectFace();
    }
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.hole-instance-btn.active').forEach((el) => el.classList.remove('active'));
      if (!activeFeatureId && !activeSwCategory) {
        const clearBtn = document.getElementById('btn-clear-hole-highlight');
        if (clearBtn) clearBtn.remove?.();
      }
    }
    deps.activeStateRegistry?.unregister?.('hole-highlight');
    if (hadHole) {
      requestTreeRender('clearHoleHighlight', true);
    }
  }

  /** @param {THREE.Vector3} center @param {THREE.Vector3} axis @param {number} radius @param {number} spanDeg @param {number} color @param {any[]} clipPlanes */
  function createArcOverlayLine(center, axis, radius, spanDeg, color, clipPlanes) {
    const n = axis.clone();
    if (n.lengthSq() < 1e-10) n.set(0, 0, 1);
    n.normalize();
    const uVec = (Math.abs(n.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(n).normalize();
    const vVec = new THREE.Vector3().crossVectors(n, uVec).normalize();
    const clampedSpan = Math.max(10, Math.min(360, Number.isFinite(spanDeg) ? spanDeg : 360));
    const radSpan = (clampedSpan * Math.PI) / 180;
    const segs = Math.max(16, Math.round(clampedSpan / 6));
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * radSpan;
      pts.push(
        center.clone()
          .addScaledVector(uVec, Math.cos(a) * radius)
          .addScaledVector(vVec, Math.sin(a) * radius)
      );
    }
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity: 0.96,
      depthTest: true,
      depthWrite: false,
      clippingPlanes: clipPlanes
    });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 1002;
    return line;
  }

  /** @param {any[]} items @param {boolean} isPersistent */
  function buildFeatureOverlayGroup(items, isPersistent) {
    const list = Array.isArray(items) ? items : [items];
    const grp = new THREE.Group();
    grp.name = isPersistent ? 'feature_highlight_pinned' : 'feature_highlight_preview';
    grp.userData = { ...(grp.userData || {}), isViewportHelper: true };

    const clipPlanes = getActiveClippingPlanes();
    const lineColor = isPersistent ? 0xf97316 : 0xfb923c;
    const seenFaces = new Set();

    /** @param {any} item */
    const collectFromItem = (item) => {
      if (!item || typeof item !== 'object') return;
      if (Array.isArray(item.instances) && item.instances.length > 0) {
        for (const inst of item.instances) collectFromItem(inst);
        return;
      }

      const bId = item.bodyId ?? (Array.isArray(item.bodyIds) ? item.bodyIds[0] : null);
      const body = bId !== null && bId !== undefined ? findBodyById(bId) : null;
      const faces = Array.isArray(item.brepFaces) && item.brepFaces.length > 0
        ? item.brepFaces
        : (item.brepFace ? [item.brepFace] : []);

      for (const f of faces) {
        if (!f || !body) continue;
        const faceKey = `${body.id}:${f.id ?? f.faceIndex ?? Math.random()}`;
        if (seenFaces.has(faceKey)) continue;
        seenFaces.add(faceKey);
        const faceGrp = buildFaceHighlightGroupFromBody(body, f, isPersistent);
        if (faceGrp) grp.add(faceGrp);
      }

      const edgeList = [];
      if (item.edgeFeature) edgeList.push(item.edgeFeature);
      if (item.arcFeature) edgeList.push(item.arcFeature);
      if (Array.isArray(item.arcFeatures)) edgeList.push(...item.arcFeatures);
      for (const ef of edgeList) {
        if (!ef || !ef.center) continue;
        const r = Number(ef.radius || (ef.diameter ? ef.diameter * 0.5 : 0));
        if (!Number.isFinite(r) || r <= 0) continue;
        const c = new THREE.Vector3(Number(ef.center[0]) || 0, Number(ef.center[1]) || 0, Number(ef.center[2]) || 0);
        const ax = Array.isArray(ef.normal || ef.axis)
          ? new THREE.Vector3(Number((ef.normal || ef.axis)[0]) || 0, Number((ef.normal || ef.axis)[1]) || 0, Number((ef.normal || ef.axis)[2]) || 1)
          : new THREE.Vector3(0, 0, 1);
        const span = Number(ef.arcSpanDeg ?? (ef.type === 'circle' || ef.isFullCircle ? 360 : 180));
        grp.add(createArcOverlayLine(c, ax, r, span, lineColor, clipPlanes));
      }

      if (item.category === 'slots' && Array.isArray(item.endCenters) && item.endCenters.length === 2 && Number(item.radiusMm) > 0) {
        const ax = Array.isArray(item.axis)
          ? new THREE.Vector3(Number(item.axis[0]) || 0, Number(item.axis[1]) || 0, Number(item.axis[2]) || 1)
          : new THREE.Vector3(0, 0, 1);
        const c0 = new THREE.Vector3(item.endCenters[0][0] || 0, item.endCenters[0][1] || 0, item.endCenters[0][2] || 0);
        const c1 = new THREE.Vector3(item.endCenters[1][0] || 0, item.endCenters[1][1] || 0, item.endCenters[1][2] || 0);
        grp.add(createArcOverlayLine(c0, ax, Number(item.radiusMm), 360, lineColor, clipPlanes));
        grp.add(createArcOverlayLine(c1, ax, Number(item.radiusMm), 360, lineColor, clipPlanes));
        const connGeom = new THREE.BufferGeometry().setFromPoints([c0, c1]);
        const connLine = new THREE.Line(
          connGeom,
          new THREE.LineBasicMaterial({ color: lineColor, depthTest: true, depthWrite: false, clippingPlanes: clipPlanes })
        );
        connLine.renderOrder = 1002;
        grp.add(connLine);
      }

      if (faces.length === 0 && edgeList.length === 0 && item.category !== 'slots' && Array.isArray(item.center)) {
        const r = Math.max(Number(item.radiusMm || (item.diameterMm ? item.diameterMm * 0.5 : 1)), 0.5);
        const c = new THREE.Vector3(item.center[0] || 0, item.center[1] || 0, item.center[2] || 0);
        const ax = Array.isArray(item.axis)
          ? new THREE.Vector3(item.axis[0] || 0, item.axis[1] || 0, item.axis[2] || 1)
          : new THREE.Vector3(0, 0, 1);
        grp.add(createArcOverlayLine(c, ax, r, Number(item.arcSpanDeg || 360), lineColor, clipPlanes));
      }
    };

    for (const it of list) collectFromItem(it);
    return grp.children.length > 0 ? grp : null;
  }

  function clearFeaturePreview() {
    if (previewFeatureGroup) {
      if (previewFeatureGroup.parent && typeof previewFeatureGroup.parent.remove === 'function') {
        previewFeatureGroup.parent.remove(previewFeatureGroup);
      }
      disposeHighlightGroup(previewFeatureGroup);
      previewFeatureGroup = null;
      requestTreeRender('clearFeaturePreview', true);
    }
  }

  /** @param {any} itemOrItems */
  function previewFeatureInScene(itemOrItems) {
    clearFeaturePreview();
    const grp = buildFeatureOverlayGroup(Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems], false);
    const scene = deps.getScene?.() || store.get('scene');
    if (grp && scene) {
      scene.add(grp);
      previewFeatureGroup = grp;
      requestTreeRender('previewFeature', true);
    }
  }

  function clearFeatureHighlight() {
    const had = Boolean(pinnedFeatureGroup || activeFeatureId !== null || activeSwCategory !== null);
    if (pinnedFeatureGroup) {
      if (pinnedFeatureGroup.parent && typeof pinnedFeatureGroup.parent.remove === 'function') {
        pinnedFeatureGroup.parent.remove(pinnedFeatureGroup);
      }
      disposeHighlightGroup(pinnedFeatureGroup);
      pinnedFeatureGroup = null;
    }
    activeFeatureId = null;
    activeSwCategory = null;
    store.set('activeFeatureId', null, { silent: true });
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.feature-group-header.active, .feature-instance-btn.active').forEach((el) => el.classList.remove('active'));
      if (!activeHoleId) {
        const clearBtn = document.getElementById('btn-clear-hole-highlight');
        if (clearBtn) clearBtn.remove?.();
      }
    }
    syncSwCategoryHighlights();
    deps.activeStateRegistry?.unregister?.('feature-highlight');
    if (had) requestTreeRender('clearFeatureHighlight', true);
  }

  function ensureClearHighlightButton() {
    if (typeof document === 'undefined') return;
    const holesContent = document.getElementById('tree-holes-content');
    if (holesContent && !document.getElementById('btn-clear-hole-highlight')) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.id = 'btn-clear-hole-highlight';
      clearBtn.className = 'btn-clear-hole-highlight';
      clearBtn.textContent = 'Clear Highlight';
      clearBtn.addEventListener('click', () => {
        clearHoleHighlight();
        clearFeatureHighlight();
      });
      if (holesContent.firstChild && typeof holesContent.insertBefore === 'function') {
        holesContent.insertBefore(clearBtn, holesContent.firstChild);
      } else {
        holesContent.appendChild(clearBtn);
      }
    }
  }

  /** @param {any} itemOrId @param {{ focusCamera?: boolean }} [opts] */
  function focusFeatureItem(itemOrId, opts = {}) {
    const catalog = cachedCatalog || ensureCatalog();
    const item = typeof itemOrId === 'string' ? catalog.allItemsById?.get?.(itemOrId) : itemOrId;
    if (!item || typeof item !== 'object') return false;

    const itemId = String(item.id || '');
    if (itemId && activeFeatureId === itemId) {
      clearFeatureHighlight();
      return false;
    }

    clearHoleHighlight();
    clearFeaturePreview();
    clearFeatureHighlight();

    activeFeatureId = itemId || null;
    activeSwCategory = null;
    store.set('activeFeatureId', activeFeatureId, { silent: true });

    const grp = buildFeatureOverlayGroup([item], true);
    const scene = deps.getScene?.() || store.get('scene');
    if (grp && scene) {
      scene.add(grp);
      pinnedFeatureGroup = grp;
    }

    const focusCenterArr = Array.isArray(item.center)
      ? item.center
      : (Array.isArray(item.instances?.[0]?.center) ? item.instances[0].center : null);
    if (opts.focusCamera !== false && focusCenterArr) {
      const center = new THREE.Vector3(focusCenterArr[0] || 0, focusCenterArr[1] || 0, focusCenterArr[2] || 0);
      const camera = deps.getCamera?.() || store.get('camera');
      const controls = deps.getControls?.() || store.get('controls');
      if (camera && controls) {
        const r = Math.max(Number(item.radiusMm || item.sizeMm || item.widthMm || 2), 1);
        const box = new THREE.Box3().setFromCenterAndSize(center, new THREE.Vector3(r * 5, r * 5, r * 5));
        const dist = (deps.cameraFraming && typeof deps.cameraFraming.computeSafeCameraDistance === 'function')
          ? deps.cameraFraming.computeSafeCameraDistance(box, 1.8)
          : Math.max(r * 10, 24);
        const dir = camera.position.clone().sub(controls.target);
        if (dir.lengthSq() < 1e-6) dir.set(1, 0.85, 1);
        dir.normalize();
        const targetPos = center.clone().addScaledVector(dir, dist);
        if (deps.cameraFraming && typeof deps.cameraFraming.tweenCamera === 'function') {
          deps.cameraFraming.tweenCamera(targetPos, center.clone(), camera.up.clone(), 300);
        } else {
          camera.position.copy(targetPos);
          controls.target.copy(center);
          controls.update?.();
        }
      }
    }

    const unit = store.get('currentUnit') || 'mm';
    const label = cleanNegZeroText(formatDetectedFeatureSummary(item, unit, convertFromMm) || item.label || 'CAD Feature');
    deps.activeStateRegistry?.register?.({
      id: 'feature-highlight',
      category: 'highlight',
      tab: 'tree',
      subtab: 'holes',
      isActive: () => activeFeatureId !== null || activeSwCategory !== null,
      getChipLabel: () => label,
      onDismiss: () => clearFeatureHighlight(),
      resetOnNewModel: () => clearFeatureHighlight()
    });
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.feature-group-header, .feature-instance-btn').forEach((el) => {
        el.classList.toggle('active', Boolean(activeFeatureId && el.getAttribute('data-feature-id') === activeFeatureId));
      });
      ensureClearHighlightButton();
    }
    syncSwCategoryHighlights();
    toast(label);
    requestTreeRender('focusFeatureItem', true);
    return true;
  }

  /**
   * Highlight a detected feature category honestly from a SolidWorks history row.
   * @param {string} categoryKey
   * @param {{ hover?: boolean, pin?: boolean }} [opts]
   */
  function highlightFeatureCategory(categoryKey, opts = {}) {
    const catalog = cachedCatalog || ensureCatalog();
    const items = catalog?.categories?.[categoryKey];
    if (!Array.isArray(items) || items.length === 0) return false;

    if (opts.hover) {
      previewFeatureInScene(items);
      return true;
    }

    if (activeSwCategory === categoryKey) {
      clearFeatureHighlight();
      return false;
    }

    clearHoleHighlight();
    clearFeaturePreview();
    clearFeatureHighlight();

    activeSwCategory = categoryKey;
    activeFeatureId = null;
    const grp = buildFeatureOverlayGroup(items, true);
    const scene = deps.getScene?.() || store.get('scene');
    if (grp && scene) {
      scene.add(grp);
      pinnedFeatureGroup = grp;
    }

    const total = items.reduce((s, it) => s + (Number(it?.count) > 0 ? Number(it.count) : 1), 0);
    /** @type {Record<string, [string, string]>} */
    const names = {
      holes: ['hole', 'holes'],
      slots: ['slot', 'slots'],
      fillets: ['fillet', 'fillets'],
      chamfers: ['chamfer', 'chamfers'],
      spheres: ['sphere', 'spheres']
    };
    const [sing, plur] = names[categoryKey] || [categoryKey, categoryKey];
    const msg = `Showing ${total} detected ${total === 1 ? sing : plur} in 3D`;

    deps.activeStateRegistry?.register?.({
      id: 'feature-highlight',
      category: 'highlight',
      tab: 'tree',
      subtab: 'holes',
      isActive: () => activeFeatureId !== null || activeSwCategory !== null,
      getChipLabel: () => `${total} ${total === 1 ? sing : plur}`,
      onDismiss: () => clearFeatureHighlight(),
      resetOnNewModel: () => clearFeatureHighlight()
    });
    syncSwCategoryHighlights();
    ensureClearHighlightButton();
    toast(msg);
    requestTreeRender('highlightFeatureCategory', true);
    return true;
  }

  function clearAllHighlights() {
    clearFeaturePreview();
    clearFeatureHighlight();
    clearHoleHighlight();
    deselectFace();
    deselectBody();
    clearFacePreview();
    clearBodyPreview();
  }

  /**
   * Highlight a hole/cylinder in crisp Engineering Orange (section-clipped, depth-tested,
   * explode-synced). Re-clicking the currently active hole toggles it OFF cleanly.
   * @param {any} holeItemOrId
   */
  function focusHoleFeature(holeItemOrId) {
    let holeItem = holeItemOrId;
    if (typeof holeItemOrId === 'string') {
      const targetId = holeItemOrId;
      holeItem = null;
      for (const g of cachedHoleGroups) {
        const hit = g && Array.isArray(g.items) ? g.items.find((it) => it && it.id === targetId) : null;
        if (hit) {
          holeItem = hit;
          break;
        }
      }
    }
    if (!holeItem || !holeItem.center) return false;

    if (activeHoleId === holeItem.id) {
      clearHoleHighlight();
      return false;
    }

    clearHoleHighlight();
    clearFeaturePreview();
    clearFeatureHighlight();
    activeHoleId = holeItem.id;
    activeHoleBodyId = holeItem.bodyId;
    store.set('activeHoleId', holeItem.id);

    if (holeItem.brepFace) {
      activeHoleOpenedFace = true;
      selectAndFocusFace(holeItem.bodyId, holeItem.brepFace);
    } else {
      activeHoleOpenedFace = false;
    }

    const ownerBody = findBodyById(holeItem.bodyId);
    const scene = deps.getScene?.() || store.get('scene');
    const clipPlanes = getActiveClippingPlanes();
    const grp = new THREE.Group();
    grp.name = 'hole_feature_highlight';
    grp.userData = { ...(grp.userData || {}), isViewportHelper: true, ownerBodyId: holeItem.bodyId };

    const r = Math.max(holeItem.radiusMm || 1, 0.25);
    const axis = (holeItem.axis ? holeItem.axis.clone() : new THREE.Vector3(0, 0, 1)).normalize();
    const uVec = (Math.abs(axis.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(axis).normalize();
    const vVec = new THREE.Vector3().crossVectors(axis, uVec).normalize();

    const sleeveHeight = Math.max(holeItem.depthMm || 0, r * 0.45);
    const halfAxis = Math.max(sleeveHeight * 0.5, r * 0.75);

    if (!holeItem.brepFace && typeof THREE.CylinderGeometry === 'function') {
      const sleeveGeom = new THREE.CylinderGeometry(r, r, sleeveHeight, 40, 1, true);
      const sleeveMat = new THREE.MeshBasicMaterial({
        color: 0xea580c,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        clippingPlanes: clipPlanes
      });
      const sleeveMesh = new THREE.Mesh(sleeveGeom, sleeveMat);
      sleeveMesh.position.copy(holeItem.center);
      sleeveMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
      sleeveMesh.renderOrder = 1001;
      grp.add(sleeveMesh);
    }

    if (!holeItem.brepFace) {
      const ringOffsets = holeItem.depthMm > 0.2 ? [-holeItem.depthMm * 0.5, holeItem.depthMm * 0.5] : [0];
      const segs = 48;
      for (const off of ringOffsets) {
        const pts = [];
        const ringCenter = holeItem.center.clone().addScaledVector(axis, off);
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          pts.push(
            ringCenter.clone()
              .addScaledVector(uVec, Math.cos(a) * r)
              .addScaledVector(vVec, Math.sin(a) * r)
          );
        }
        const ringGeom = new THREE.BufferGeometry().setFromPoints(pts);
        const ringMat = new THREE.LineBasicMaterial({
          color: 0xf97316,
          depthTest: true,
          clippingPlanes: clipPlanes
        });
        const ringLine = new THREE.Line(ringGeom, ringMat);
        ringLine.renderOrder = 1002;
        grp.add(ringLine);
      }
    }

    const axisGeom = new THREE.BufferGeometry().setFromPoints([
      holeItem.center.clone().addScaledVector(axis, -halfAxis * 1.15),
      holeItem.center.clone().addScaledVector(axis, halfAxis * 1.15)
    ]);
    const axisLine = new THREE.Line(
      axisGeom,
      new THREE.LineBasicMaterial({ color: 0xfb923c, depthTest: true, clippingPlanes: clipPlanes })
    );
    axisLine.renderOrder = 1002;
    grp.add(axisLine);

    // Parent directly to owning mesh in body-local space when supported so highlight moves with Explode
    if (ownerBody?.mesh && !ownerBody.mesh.isInstancedMesh && typeof ownerBody.mesh.add === 'function' && ownerBody.mesh.matrixWorld) {
      ownerBody.mesh.updateWorldMatrix?.(true, false);
      const invWorld = new THREE.Matrix4().copy(ownerBody.mesh.matrixWorld).invert();
      grp.applyMatrix4(invWorld);
      grp.userData.parentedToMesh = true;
      ownerBody.mesh.add(grp);
    } else if (scene) {
      scene.add(grp);
    }
    holeHighlightGroup = grp;

    const camera = deps.getCamera?.() || store.get('camera');
    const controls = deps.getControls?.() || store.get('controls');
    if (camera && controls) {
      const box = new THREE.Box3().setFromCenterAndSize(
        holeItem.center,
        new THREE.Vector3(r * 4, r * 4, Math.max(r * 4, holeItem.depthMm * 1.4))
      );
      const dist = (deps.cameraFraming && typeof deps.cameraFraming.computeSafeCameraDistance === 'function')
        ? deps.cameraFraming.computeSafeCameraDistance(box, 1.8)
        : Math.max(r * 8, holeItem.depthMm * 2.5, 20);
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-6) dir.set(1, 0.85, 1);
      dir.normalize();
      const targetPos = holeItem.center.clone().addScaledVector(dir, dist);
      if (deps.cameraFraming && typeof deps.cameraFraming.tweenCamera === 'function') {
        deps.cameraFraming.tweenCamera(targetPos, holeItem.center.clone(), camera.up.clone(), 350);
      } else {
        camera.position.copy(targetPos);
        controls.target.copy(holeItem.center);
        controls.update?.();
      }
    }

    const unit = store.get('currentUnit') || 'mm';
    const holeLabel = `${holeItem.isHole ? 'Hole' : 'Cylinder'} Ø${formatLength(holeItem.diameterMm, unit)}`;
    deps.activeStateRegistry?.register?.({
      id: 'hole-highlight',
      category: 'highlight',
      tab: 'tree',
      subtab: 'holes',
      isActive: () => activeHoleId !== null,
      getChipLabel: () => holeLabel,
      onDismiss: () => clearHoleHighlight(),
      resetOnNewModel: () => clearHoleHighlight()
    });
    store.set('activeHoleId', holeItem.id);
    store.emit('selectionChanged', { source: 'holeHighlight', holeId: holeItem.id });

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.hole-instance-btn').forEach((el) => {
        el.classList.toggle('active', el.getAttribute('data-hole-id') === holeItem.id);
      });
      const holesContent = document.getElementById('tree-holes-content');
      if (holesContent && !document.getElementById('btn-clear-hole-highlight')) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.id = 'btn-clear-hole-highlight';
        clearBtn.className = 'btn-clear-hole-highlight';
        clearBtn.textContent = 'Clear Highlight';
        clearBtn.addEventListener('click', () => clearHoleHighlight());
        if (holesContent.firstChild && typeof holesContent.insertBefore === 'function') {
          holesContent.insertBefore(clearBtn, holesContent.firstChild);
        } else {
          holesContent.appendChild(clearBtn);
        }
      }
    }
    toast(holeLabel);
    requestTreeRender('focusHoleFeature', true);
    return true;
  }

  function renderHolesAndFacesTab() {
    const groups = detectHolesAndCylinders();
    const catalog = ensureCatalog();
    if (typeof document === 'undefined') return groups;

    const legacyHoleCount = groups.reduce((s, g) => s + g.items.length, 0);
    const catalogHoleCount = (catalog.categories?.holes || []).reduce((s, g) => s + (g.count || g.instances?.length || 1), 0);
    const nonHoleCount =
      (catalog.categories?.slots || []).length +
      (catalog.categories?.fillets || []).reduce((s, g) => s + (g.count || g.instances?.length || 1), 0) +
      (catalog.categories?.chamfers || []).reduce((s, g) => s + (g.count || g.instances?.length || 1), 0) +
      (catalog.categories?.spheres || []).reduce((s, g) => s + (g.count || g.instances?.length || 1), 0);
    const totalFeatures = (legacyHoleCount > 0 ? legacyHoleCount : catalogHoleCount) + nonHoleCount;

    const badge = document.getElementById('tree-holes-badge');
    if (badge) {
      badge.textContent = String(totalFeatures);
      if (badge.style) badge.style.display = totalFeatures > 0 ? 'inline-flex' : 'none';
    }

    const container = document.getElementById('tree-holes-content');
    if (!container) return groups;
    container.innerHTML = '';

    if (activeHoleId !== null || activeFeatureId !== null || activeSwCategory !== null) {
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.id = 'btn-clear-hole-highlight';
      clearBtn.className = 'btn-clear-hole-highlight';
      clearBtn.textContent = 'Clear Highlight';
      clearBtn.addEventListener('click', () => {
        clearHoleHighlight();
        clearFeatureHighlight();
      });
      container.appendChild(clearBtn);
    }

    if (totalFeatures === 0) {
      const empty = document.createElement('div');
      empty.className = 'tree-subtab-empty';
      empty.textContent = 'No analytic CAD features (holes, slots, fillets, chamfers, or spheres) detected in this model.';
      container.appendChild(empty);
      return groups;
    }

    const unit = store.get('currentUnit') || 'mm';
    /** @param {string} title @param {number} count */
    const makeCategorySection = (title, count) => {
      const section = document.createElement('div');
      section.className = 'feature-category-section';
      const header = document.createElement('button');
      header.type = 'button';
      header.className = 'feature-category-header';
      header.setAttribute('aria-expanded', 'true');
      header.innerHTML =
        `<span class="hole-group-chevron">${TREE_ICONS.chevronDown}</span>` +
        `<span class="feature-category-title">${escapeHtml(title)}</span>` +
        `<span class="feature-category-count">${count}</span>`;
      const bodyEl = document.createElement('div');
      bodyEl.className = 'feature-category-body';
      bodyEl.style.display = 'flex';
      header.addEventListener('click', () => {
        const nextOpen = bodyEl.style.display === 'none';
        bodyEl.style.display = nextOpen ? 'flex' : 'none';
        header.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        const chev = header.querySelector('.hole-group-chevron');
        if (chev) chev.innerHTML = nextOpen ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight;
      });
      section.appendChild(header);
      section.appendChild(bodyEl);
      container.appendChild(section);
      return bodyEl;
    };

    // 1. Holes & Cylinders (preserves exact legacy hole IDs, ×N counts & -0.0 normalization)
    if (groups.length > 0) {
      const holesBody = makeCategorySection('Holes & Cylinders', legacyHoleCount);
      for (const g of groups) {
        const groupWrap = document.createElement('div');
        groupWrap.className = 'hole-group-wrap';

        const headerBtn = document.createElement('button');
        headerBtn.type = 'button';
        headerBtn.className = 'hole-group-header';
        const iconHtml = renderCadIcon(g.isHole ? 'holeFeature' : 'cylinderFeature', { size: 15 });
        const dimLabel = cleanNegZeroText(formatLength(g.diameterMm, unit));
        headerBtn.innerHTML =
          `<span class="hole-group-chevron">${TREE_ICONS.chevronDown}</span>` +
          `<span class="hole-group-icon">${iconHtml}</span>` +
          `<span class="hole-group-title selectable-text">\u00D8${escapeHtml(dimLabel)} (\u00D7${g.items.length})</span>` +
          `<span class="hole-group-kind">${g.isHole ? 'Hole' : 'Cylinder'}</span>`;

        const listEl = document.createElement('div');
        listEl.className = 'hole-group-items';
        for (let i = 0; i < g.items.length; i++) {
          const item = g.items[i];
          const itemBtn = document.createElement('button');
          itemBtn.type = 'button';
          itemBtn.className = 'hole-instance-btn' + (activeHoleId === item.id ? ' active' : '');
          itemBtn.dataset.holeId = item.id;
          const depthPart = item.depthMm > 0.05 ? ` · D ${cleanNegZeroText(formatLength(item.depthMm, unit))}` : '';
          const fmtCoord = (/** @type {number} */ v) => (Math.abs(v) < 0.05 ? 0 : v).toFixed(1);
          itemBtn.innerHTML =
            `<span class="hole-inst-name">${escapeHtml(item.bodyName)} #${i + 1}</span>` +
            `<span class="hole-inst-meta selectable-text">(${fmtCoord(item.center.x)}, ${fmtCoord(item.center.y)}, ${fmtCoord(item.center.z)})${escapeHtml(depthPart)}</span>`;
          itemBtn.addEventListener('mouseenter', () => previewFeatureInScene([item]));
          itemBtn.addEventListener('mouseleave', () => clearFeaturePreview());
          itemBtn.addEventListener('click', () => focusHoleFeature(item));
          listEl.appendChild(itemBtn);
        }

        headerBtn.addEventListener('click', () => {
          if (g.items.length === 1) {
            focusHoleFeature(g.items[0]);
            if (listEl.style.display === 'none') {
              listEl.style.display = 'flex';
              const chev = headerBtn.querySelector('.hole-group-chevron');
              if (chev) chev.innerHTML = TREE_ICONS.chevronDown;
            }
            return;
          }
          const collapsed = listEl.style.display === 'none';
          listEl.style.display = collapsed ? 'flex' : 'none';
          const chev = headerBtn.querySelector('.hole-group-chevron');
          if (chev) chev.innerHTML = collapsed ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight;
        });

        groupWrap.appendChild(headerBtn);
        groupWrap.appendChild(listEl);
        holesBody.appendChild(groupWrap);
      }
    }

    // 2..5. Unified Analytic Categories (Slots, Fillets & Rounds, Chamfers & Countersinks, Spheres)
    /** @type {Array<{ key: 'slots' | 'fillets' | 'chamfers' | 'spheres', title: string, fallbackIcon: 'extrudeCut' | 'fillet' | 'chamfer' }>} */
    const extraCategories = [
      { key: 'slots', title: 'Slots', fallbackIcon: 'extrudeCut' },
      { key: 'fillets', title: 'Fillets & Rounds', fallbackIcon: 'fillet' },
      { key: 'chamfers', title: 'Chamfers & Countersinks', fallbackIcon: 'chamfer' },
      { key: 'spheres', title: 'Spheres', fallbackIcon: 'fillet' }
    ];

    for (const catDef of extraCategories) {
      const catItems = catalog.categories?.[catDef.key];
      if (!Array.isArray(catItems) || catItems.length === 0) continue;
      const totalInCat = catItems.reduce((s, it) => s + (Number(it?.count) > 0 ? Number(it.count) : 1), 0);
      const catBody = makeCategorySection(catDef.title, totalInCat);

      for (const grp of catItems) {
        const groupWrap = document.createElement('div');
        groupWrap.className = 'hole-group-wrap feature-group-wrap';
        const summaryLabel = cleanNegZeroText(formatDetectedFeatureSummary(grp, unit, convertFromMm) || grp.label || catDef.title);
        const isGrpActive = Boolean(activeFeatureId && activeFeatureId === grp.id);

        const headerBtn = document.createElement('button');
        headerBtn.type = 'button';
        headerBtn.className = 'hole-group-header feature-group-header' + (isGrpActive ? ' active' : '');
        headerBtn.dataset.featureId = String(grp.id || '');
        headerBtn.dataset.featureCategory = catDef.key;
        const iconHtml = renderCadIcon(grp.icon || catDef.fallbackIcon, { size: 15, fallback: catDef.fallbackIcon });
        headerBtn.innerHTML =
          `<span class="hole-group-chevron">${TREE_ICONS.chevronRight}</span>` +
          `<span class="hole-group-icon">${iconHtml}</span>` +
          `<span class="hole-group-title selectable-text">${escapeHtml(summaryLabel)}</span>`;
        headerBtn.addEventListener('mouseenter', () => previewFeatureInScene(grp));
        headerBtn.addEventListener('mouseleave', () => clearFeaturePreview());

        const rawInstances = /** @type {any} */ (grp).instances;
        const instances = Array.isArray(rawInstances) ? rawInstances : [];
        if (instances.length > 1) {
          const listEl = document.createElement('div');
          listEl.className = 'hole-group-items';
          listEl.style.display = 'none';
          for (let idx = 0; idx < instances.length; idx++) {
            const inst = instances[idx];
            const instBtn = document.createElement('button');
            instBtn.type = 'button';
            instBtn.className = 'hole-instance-btn feature-instance-btn' + (activeFeatureId === inst.id ? ' active' : '');
            instBtn.dataset.featureId = String(inst.id || '');
            const cx = Array.isArray(inst.center) ? inst.center : [0, 0, 0];
            const fmtC = (/** @type {number} */ v) => (Math.abs(v) < 0.05 ? 0 : v).toFixed(1);
            instBtn.innerHTML =
              `<span class="hole-inst-name">${escapeHtml(inst.bodyName || 'Body')} #${idx + 1}</span>` +
              `<span class="hole-inst-meta selectable-text">(${fmtC(cx[0])}, ${fmtC(cx[1])}, ${fmtC(cx[2])})</span>`;
            instBtn.addEventListener('mouseenter', () => previewFeatureInScene(inst));
            instBtn.addEventListener('mouseleave', () => clearFeaturePreview());
            instBtn.addEventListener('click', () => focusFeatureItem(inst));
            listEl.appendChild(instBtn);
          }
          headerBtn.addEventListener('click', () => {
            const willExpand = listEl.style.display === 'none';
            listEl.style.display = willExpand ? 'flex' : 'none';
            const chev = headerBtn.querySelector('.hole-group-chevron');
            if (chev) chev.innerHTML = willExpand ? TREE_ICONS.chevronDown : TREE_ICONS.chevronRight;
            focusFeatureItem(grp);
          });
          groupWrap.appendChild(headerBtn);
          groupWrap.appendChild(listEl);
        } else {
          headerBtn.addEventListener('click', () => focusFeatureItem(grp));
          groupWrap.appendChild(headerBtn);
        }
        catBody.appendChild(groupWrap);
      }
    }

    return groups;
  }

  /**
   * Format Properties & Mass Comparison as Markdown table.
   */
  function buildPropertiesMarkdown() {
    const meta = cachedSwMetadata || store.get('swMetadata') || {};
    const phys = store.get('modelPhysicalProps') || {};
    const unit = store.get('currentUnit') || 'mm';
    const lines = ['# CAD Document Properties', ''];

    const summaryRows = [
      ['File', store.get('modelName') || '-'],
      ['Format', store.get('activeCadFormat') || '-'],
      ['SW Version', meta.solidWorksVersion || '-'],
      ['Part No', meta.partNo || '-'],
      ['Description', meta.description || '-'],
      ['Material', meta.material || '-'],
      ['Revision', meta.revision || '-'],
      ['Author', meta.author || '-']
    ];
    lines.push('| Field | Value |', '| --- | --- |');
    for (const [k, v] of summaryRows) {
      lines.push(`| ${k} | ${String(v).replace(/\|/g, '\\|')} |`);
    }

    if (Array.isArray(meta.customProperties) && meta.customProperties.length > 0) {
      lines.push('', '## Custom Properties', '', '| Property | Value | Scope |', '| --- | --- | --- |');
      for (const cp of meta.customProperties) {
        lines.push(`| ${String(cp.name || '').replace(/\|/g, '\\|')} | ${String(cp.value || '').replace(/\|/g, '\\|')} | ${cp.scope || 'document'} |`);
      }
    }

    if (Array.isArray(meta.configurations) && meta.configurations.length > 0) {
      lines.push('', '## Configurations', '');
      for (const cfg of meta.configurations) {
        lines.push(`- ${cfg.name}${cfg.isActive ? ' (Active)' : ''}`);
      }
    }

    const saved = meta.savedMassProperties;
    const massSummary = typeof deps.materialsEngine?.computeAssemblyMassSummary === 'function'
      ? deps.materialsEngine.computeAssemblyMassSummary({ visibleOnly: false })
      : null;
    const compVol = Number(massSummary?.totalVolumeMm3 ?? phys.volumeMm3 ?? 0);
    const compArea = Number(massSummary?.totalAreaMm2 ?? phys.areaMm2 ?? 0);
    const fp = getFormatProfile();
    if (fp.capabilities.showSwSavedMass && (saved || compVol > 0)) {
      lines.push('', '## Mass & Geometry Comparison', '', '| Metric | Saved (SW) | Computed |', '| --- | --- | --- |');
      const savedMassStr = saved && typeof saved.massGrams === 'number' ? formatMass(saved.massGrams, unit) : '-';
      const compMassGrams = massSummary && Number.isFinite(massSummary.totalMassG)
        ? massSummary.totalMassG
        : (compVol > 0 ? (compVol / 1000) * (Number(store.get('selectedMaterialDensity')) || 2.70) : 0);
      const compMassStr = compMassGrams > 0 ? formatMass(compMassGrams, unit) : '-';
      lines.push(`| Mass | ${savedMassStr} | ${compMassStr} |`);
      lines.push(`| Volume | ${saved && typeof saved.volumeMm3 === 'number' ? formatVolume(saved.volumeMm3, unit) : '-'} | ${compVol > 0 ? formatVolume(compVol, unit) : '-'} |`);
      lines.push(`| Surface Area | ${saved && typeof saved.areaMm2 === 'number' ? formatArea(saved.areaMm2, unit) : '-'} | ${compArea > 0 ? formatArea(compArea, unit) : '-'} |`);
    }
    return lines.join('\n');
  }

  function copyPropertiesMarkdown() {
    const md = buildPropertiesMarkdown();
    copyTextHostFirst(md);
    toast('Copied properties report (Markdown)');
    return md;
  }

  /**
   * Render format-aware Info tab (Summary, Mesh Health + Source Unit Scale, STEP Header,
   * embedded Read-Only SolidWorks Features/Configs/Missing Parts/Mass, and glTF Materials).
   * @param {any} [swMetadataArg]
   */
  function renderPropertiesTab(swMetadataArg) {
    if (swMetadataArg !== undefined) {
      cachedSwMetadata = swMetadataArg;
      store.set('swMetadata', swMetadataArg, { silent: true });
    }
    const meta = swMetadataArg !== undefined ? swMetadataArg : (cachedSwMetadata || store.get('swMetadata') || null);
    if (typeof document === 'undefined') return;

    const container = document.getElementById('tree-props-content');
    if (!container) return;
    container.innerHTML = '';

    const fp = getFormatProfile();
    const unit = store.get('currentUnit') || 'mm';
    const bodies = getBodies();
    const phys = store.get('modelPhysicalProps') || {};
    const massSummary = typeof deps.materialsEngine?.computeAssemblyMassSummary === 'function'
      ? deps.materialsEngine.computeAssemblyMassSummary({ visibleOnly: false })
      : null;
    const compVol = Number(massSummary?.totalVolumeMm3 ?? phys.volumeMm3 ?? 0);
    const compArea = Number(massSummary?.totalAreaMm2 ?? phys.areaMm2 ?? 0);
    const compMassG = massSummary && Number.isFinite(massSummary.totalMassG)
      ? massSummary.totalMassG
      : (compVol > 0 ? (compVol / 1000) * (Number(store.get('selectedMaterialDensity')) || 2.70) : 0);

    // 0. Always-visible Model Summary Card
    const summarySection = document.createElement('div');
    summarySection.className = 'sw-props-card info-summary-card';
    const totalTris = bodies.reduce((acc, b) => {
      if (b?.data?.index?.length) return acc + Math.round(b.data.index.length / 3);
      if (b?.data?.position?.length) return acc + Math.round(b.data.position.length / 9);
      return acc;
    }, 0);
    const summaryRows = [
      ['File', store.get('modelName') || '-'],
      ['Format', fp.format],
      ['Bodies', String(bodies.length)],
      ['Triangles', totalTris.toLocaleString()]
    ];
    if (phys.sizeX !== undefined || phys.dimX !== undefined) {
      const dx = Number(phys.sizeX ?? phys.dimX ?? 0);
      const dy = Number(phys.sizeY ?? phys.dimY ?? 0);
      const dz = Number(phys.sizeZ ?? phys.dimZ ?? 0);
      if (dx > 0 || dy > 0 || dz > 0) {
        summaryRows.push(['Dimensions', `${formatLength(dx, unit)} x ${formatLength(dy, unit)} x ${formatLength(dz, unit)}`]);
      }
    }
    summarySection.innerHTML =
      `<div class="sw-props-heading">Model Summary</div>` +
      `<div class="sw-props-table">` +
      summaryRows.map(([k, v]) =>
        `<div class="sw-prop-row"><span class="sw-prop-key">${escapeHtml(k)}</span><span class="sw-prop-val selectable-text">${escapeHtml(v)}</span></div>`
      ).join('') +
      `</div>`;
    container.appendChild(summarySection);

    // 0a. Universal Reference Geometry card for non-SolidWorks formats (STEP, IGES, STL, etc.)
    if (fp.family !== 'solidworks') {
      const refSt = getRefGeoEngine()?.getState?.() || {};
      const pinnedSet = new Set(Array.isArray(refSt.pinnedPlanes) ? refSt.pinnedPlanes : []);
      const refCard = document.createElement('div');
      refCard.className = 'sw-props-card info-ref-geometry-card';
      const refHead = document.createElement('div');
      refHead.className = 'sw-props-heading';
      refHead.textContent = 'Reference Geometry';
      refCard.appendChild(refHead);

      const grid = document.createElement('div');
      grid.className = 'info-ref-geometry-grid';
      /** @type {Array<{ id: 'front' | 'top' | 'right' | 'origin', label: string }>} */
      const defs = [
        { id: 'front', label: 'Front Plane (XY)' },
        { id: 'top', label: 'Top Plane (XZ)' },
        { id: 'right', label: 'Right Plane (YZ)' },
        { id: 'origin', label: 'Origin (0, 0, 0)' }
      ];
      for (const def of defs) {
        const chip = document.createElement('button');
        chip.type = 'button';
        const isActive = def.id === 'origin' ? Boolean(refSt.originPinned) : pinnedSet.has(def.id);
        chip.className = 'ref-geom-chip' + (isActive ? ' active' : '');
        chip.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        if (def.id === 'origin') {
          chip.dataset.refOrigin = 'true';
          chip.innerHTML = `${renderCadIcon('origin', { size: 13 })}<span>${escapeHtml(def.label)}</span>`;
          chip.addEventListener('mouseenter', () => getRefGeoEngine()?.hoverOrigin?.(true));
          chip.addEventListener('mouseleave', () => getRefGeoEngine()?.hoverOrigin?.(false));
          chip.addEventListener('click', () => {
            getRefGeoEngine()?.togglePinOrigin?.();
            syncReferenceGeometryHighlights();
          });
        } else {
          chip.dataset.refPlane = def.id;
          chip.innerHTML = `${renderCadIcon('plane', { size: 13 })}<span>${escapeHtml(def.label)}</span>`;
          chip.addEventListener('mouseenter', () => getRefGeoEngine()?.hoverPlane?.(def.id));
          chip.addEventListener('mouseleave', () => getRefGeoEngine()?.hoverPlane?.(null));
          chip.addEventListener('click', () => {
            getRefGeoEngine()?.togglePinPlane?.(def.id);
            syncReferenceGeometryHighlights();
          });
        }
        grid.appendChild(chip);
      }
      refCard.appendChild(grid);
      container.appendChild(refCard);
    }

    // 0b. Mesh Health & Source Unit Scale (STL / 3MF / OBJ / PLY / Open Shells)
    if (fp.capabilities.showMeshHealthBadge) {
      const healthSection = document.createElement('div');
      healthSection.className = 'sw-props-card info-mesh-health-card';
      const isWt = fp.isWatertight !== false;
      const statusText = isWt
        ? 'Watertight Solid'
        : `Open Shell - ${fp.openEdgeCount} naked edges, ${fp.invertedNormalEdges} inverted edges`;
      let scaleHtml = '';
      if (fp.capabilities.showSourceUnitScale) {
        const curSrcUnit = String(store.get('sourceUnitScale') || 'mm').toLowerCase();
        scaleHtml =
          `<div class="info-source-unit-row">` +
          `<span class="sw-prop-key">Source Unit Scale</span>` +
          `<div class="info-source-unit-btns">` +
          ['mm', 'cm', 'm', 'in'].map((u) =>
            `<button type="button" class="btn-source-unit${curSrcUnit === u ? ' active' : ''}" data-source-unit="${u}">${u}</button>`
          ).join('') +
          `</div></div>`;
      }
      healthSection.innerHTML =
        `<div class="sw-props-heading">Mesh Health</div>` +
        `<div class="info-mesh-health-status ${isWt ? 'watertight' : 'open-shell'}">${escapeHtml(statusText)}</div>` +
        scaleHtml;
      healthSection.querySelectorAll('.btn-source-unit').forEach((btn) => {
        btn.addEventListener('click', () => {
          const u = /** @type {HTMLElement} */ (btn).dataset?.sourceUnit || 'mm';
          deps.rendererCore?.setSourceUnitScale?.(u);
          store.set('sourceUnitScale', u, { silent: true });
          renderPropertiesTab(cachedSwMetadata);
        });
      });
      container.appendChild(healthSection);
    }

    // 0c. CAD File Header (STEP / IGES)
    const stepMeta = store.get('stepHeaderMetadata') || null;
    if (fp.capabilities.showStepHeaderInInfo || (fp.family === 'brep' && stepMeta)) {
      const hdrRows = [];
      if (stepMeta) {
        if (stepMeta.author) hdrRows.push(['Author', stepMeta.author]);
        if (stepMeta.organization) hdrRows.push(['Organization', stepMeta.organization]);
        if (stepMeta.cadSystem || stepMeta.originatingSystem) hdrRows.push(['CAD System', stepMeta.cadSystem || stepMeta.originatingSystem]);
        if (stepMeta.schema) hdrRows.push(['Schema', stepMeta.schema]);
        if (stepMeta.date || stepMeta.timeStamp) hdrRows.push(['Date', stepMeta.date || stepMeta.timeStamp]);
        if (stepMeta.sourceUnits || stepMeta.units) hdrRows.push(['Source Units', stepMeta.sourceUnits || stepMeta.units]);
      }
      if (hdrRows.length > 0) {
        const hdrSection = document.createElement('div');
        hdrSection.className = 'sw-props-card info-step-header-card';
        hdrSection.innerHTML =
          `<div class="sw-props-heading">CAD File Header</div>` +
          `<div class="sw-props-table">` +
          hdrRows.map(([k, v]) =>
            `<div class="sw-prop-row"><span class="sw-prop-key">${escapeHtml(k)}</span><span class="sw-prop-val selectable-text">${escapeHtml(v)}</span></div>`
          ).join('') +
          `</div>`;
        container.appendChild(hdrSection);
      }
    }

    // 0d. SolidWorks Missing Parts Warning
    const missingParts = meta && Array.isArray(meta.missingParts) ? meta.missingParts : [];
    if (fp.capabilities.showSwMissingPartsWarning || missingParts.length > 0) {
      const warnSection = document.createElement('div');
      warnSection.className = 'sw-props-card sw-missing-parts-card';
      warnSection.innerHTML =
        `<div class="sw-props-heading">Unresolved Assembly References (${missingParts.length})</div>` +
        `<div class="sw-missing-parts-body">${missingParts.map((p) => `<div class="sw-missing-part-row selectable-text">${escapeHtml(typeof p === 'string' ? p : (p?.name || p?.path || 'Missing Part'))}</div>`).join('')}</div>`;
      container.appendChild(warnSection);
    }

    // 1. Custom Properties Table
    const stdEntries = [];
    if (meta) {
      if (meta.solidWorksVersion) stdEntries.push(['SW Version', meta.solidWorksVersion, 'document']);
      if (meta.partNo) stdEntries.push(['PartNo', meta.partNo, 'document']);
      if (meta.description) stdEntries.push(['Description', meta.description, 'document']);
      if (meta.material) stdEntries.push(['Material', meta.material, 'document']);
      if (meta.revision) stdEntries.push(['Revision', meta.revision, 'document']);
      if (meta.author) stdEntries.push(['Author', meta.author, 'document']);
      if (Array.isArray(meta.customProperties)) {
        const seen = new Set(stdEntries.map((r) => `${r[0].toLowerCase()}|${r[2]}`));
        for (const cp of meta.customProperties) {
          if (!cp || !cp.name) continue;
          const k = `${String(cp.name).toLowerCase()}|${cp.scope || 'document'}`;
          if (seen.has(k)) continue;
          seen.add(k);
          stdEntries.push([cp.name, cp.value, cp.scope || 'document']);
        }
      }
    }
    if (stdEntries.length > 0) {
      const propsSection = document.createElement('div');
      propsSection.className = 'sw-props-card';
      const propsRowsHtml = stdEntries.map(([name, val, scope]) =>
        `<div class="sw-prop-row">` +
        `<span class="sw-prop-key">${escapeHtml(name)}</span>` +
        `<span class="sw-prop-val selectable-text">${escapeHtml(val)}</span>` +
        `<span class="sw-prop-scope">${escapeHtml(scope)}</span>` +
        `</div>`
      ).join('');
      propsSection.innerHTML = `<div class="sw-props-heading">Custom Properties</div><div class="sw-props-table">${propsRowsHtml}</div>`;
      container.appendChild(propsSection);
    }

    // 2. Authentic Hierarchical SolidWorks FeatureManager Design Tree
    const ft = cachedFeatureTree || store.get('featureTree') || null;
    const ftNodes = Array.isArray(ft) ? ft : (ft && Array.isArray(ft.nodes) ? ft.nodes : []);
    if (fp.capabilities.showSwFeaturesInInfo && ftNodes.length > 0) {
      const totalSwNodes = ftNodes.reduce((acc, n) => acc + 1 + (Array.isArray(n?.children) ? n.children.length : 0), 0);
      const ftSection = document.createElement('details');
      ftSection.className = 'sw-props-card info-sw-features-details';
      ftSection.open = true;
      ftSection.setAttribute('open', '');
      const summary = document.createElement('summary');
      summary.className = 'sw-props-heading';
      summary.innerHTML =
        `<span>FeatureManager Design Tree</span>` +
        `<span class="sw-tree-summary-badge">${totalSwNodes}</span>`;
      ftSection.appendChild(summary);
      ftSection.appendChild(buildSwFeatureManagerDom(ft, meta, bodies, { isPrimary: true }));
      container.appendChild(ftSection);
    }

    // 3. Read-Only Configurations List
    const configs = meta && Array.isArray(meta.configurations) ? meta.configurations : [];
    if ((fp.capabilities.showSwConfigsInInfo || fp.family === 'solidworks') && configs.length > 0) {
      const cfgSection = document.createElement('div');
      cfgSection.className = 'sw-props-card';
      const cfgHtml = configs.map((c) =>
        `<div class="sw-config-row${c.isActive ? ' active' : ''}">` +
        `<span class="sw-config-icon">${renderCadIcon('config', { size: 13 })}</span>` +
        `<span class="sw-config-name selectable-text">${escapeHtml(c.name)}</span>` +
        (c.isActive ? '<span class="sw-config-active-pill">Active</span>' : '') +
        `</div>`
      ).join('');
      cfgSection.innerHTML =
        `<div class="sw-props-heading">Configurations (${configs.length}) <span class="sw-readonly-badge">Read-Only</span></div>` +
        `<div class="sw-configs-list">${cfgHtml}</div>`;
      container.appendChild(cfgSection);
    }

    // 4. SW Saved vs Computed Mass Comparison (STRICTLY hidden on non-SW files)
    if (fp.capabilities.showSwSavedMass) {
      const saved = meta && meta.savedMassProperties ? meta.savedMassProperties : null;
      const massSection = document.createElement('div');
      massSection.className = 'sw-props-card';
      const savedMassStr = saved && typeof saved.massGrams === 'number' ? formatMass(saved.massGrams, unit) : '-';
      const compMassStr = compMassG > 0 ? formatMass(compMassG, unit) : '-';
      const savedVolStr = saved && typeof saved.volumeMm3 === 'number' ? formatVolume(saved.volumeMm3, unit) : '-';
      const compVolStr = compVol > 0 ? formatVolume(compVol, unit) : '-';
      const savedAreaStr = saved && typeof saved.areaMm2 === 'number' ? formatArea(saved.areaMm2, unit) : '-';
      const compAreaStr = compArea > 0 ? formatArea(compArea, unit) : '-';

      massSection.innerHTML =
        `<div class="sw-props-heading">SW Saved vs Computed Mass</div>` +
        `<div class="sw-mass-compare-grid">` +
        `<div class="sw-mass-hdr">Metric</div><div class="sw-mass-hdr">Saved (SW)</div><div class="sw-mass-hdr">Computed</div>` +
        `<div class="sw-mass-lbl">Mass</div><div class="sw-mass-val selectable-text">${escapeHtml(savedMassStr)}</div><div class="sw-mass-val selectable-text">${escapeHtml(compMassStr)}</div>` +
        `<div class="sw-mass-lbl">Volume</div><div class="sw-mass-val selectable-text">${escapeHtml(savedVolStr)}</div><div class="sw-mass-val selectable-text">${escapeHtml(compVolStr)}</div>` +
        `<div class="sw-mass-lbl">Area</div><div class="sw-mass-val selectable-text">${escapeHtml(savedAreaStr)}</div><div class="sw-mass-val selectable-text">${escapeHtml(compAreaStr)}</div>` +
        `</div>`;
      container.appendChild(massSection);
    }

    // 5. glTF / PBR Materials Summary
    if (fp.capabilities.showGltfMaterialsInInfo) {
      const matNames = new Set();
      let texCount = 0;
      for (const b of bodies) {
        for (const m of getBodyMaterials(b)) {
          if (!m) continue;
          if (m.name) matNames.add(String(m.name));
          if (m.map) texCount++;
          if (m.normalMap) texCount++;
          if (m.roughnessMap) texCount++;
          if (m.metalnessMap) texCount++;
        }
      }
      const pbrSection = document.createElement('div');
      pbrSection.className = 'sw-props-card info-gltf-materials-card';
      pbrSection.innerHTML =
        `<div class="sw-props-heading">PBR Materials & Textures</div>` +
        `<div class="sw-props-table">` +
        `<div class="sw-prop-row"><span class="sw-prop-key">Named Materials</span><span class="sw-prop-val">${matNames.size}</span></div>` +
        `<div class="sw-prop-row"><span class="sw-prop-key">Texture Maps</span><span class="sw-prop-val">${texCount}</span></div>` +
        `</div>`;
      container.appendChild(pbrSection);
    }
  }

  /** @param {any} [_meshes] @param {any} [assemblyTreeArg] @param {{ swMetadata?: any, featureTree?: any }} [extraMeta] */
  function buildModelTree(_meshes, assemblyTreeArg, extraMeta = {}) {
    clearAllHighlights();
    closeTreeContextMenu();
    selectedBodyIds.clear();
    lastClickedBodyId = null;

    if (extraMeta && extraMeta.featureTree !== undefined) {
      cachedFeatureTree = extraMeta.featureTree;
      store.set('featureTree', extraMeta.featureTree, { silent: true });
    }
    if (extraMeta && extraMeta.swMetadata !== undefined) {
      cachedSwMetadata = extraMeta.swMetadata;
      store.set('swMetadata', extraMeta.swMetadata, { silent: true });
    }

    if (typeof document === 'undefined') return;
    const container = document.getElementById('tree-content');
    if (!container) return;
    container.innerHTML = '';

    const bodies = getBodies();
    const bodyCount = bodies.length;

    for (const body of bodies) {
      if (body?.data?.isHidden && !body.isHidden) {
        body.isHidden = true;
        if (body.mesh) body.mesh.visible = false;
      }
      syncBodyMeshUserData(body);
    }

    updateVisibleCounter();
    syncMultiSelectUi();

    deps.explodedView?.initExplodeVectors?.();
    const fp = getFormatProfile();
    const explodeSec = document.getElementById('tree-explode-section');
    if (explodeSec) explodeSec.style.display = (fp.isAssembly && bodyCount > 1) ? 'block' : 'none';
    const bomRow = document.getElementById('tree-bom-row') || document.getElementById('btn-export-bom-csv')?.parentElement;
    if (bomRow && bomRow.style) bomRow.style.display = fp.isAssembly ? '' : 'none';
    const btnSwTab = document.getElementById('btn-tree-tab-sw');
    if (btnSwTab && btnSwTab.style) btnSwTab.style.display = 'none';

    const assemblyTree = assemblyTreeArg || store.get('assemblyTree') || null;
    if (assemblyTreeArg) store.set('assemblyTree', assemblyTreeArg);
    const hasSubAsm = Boolean(assemblyTree && hasHierarchyDepth(assemblyTree));
    const btnExpand = document.getElementById('btn-tree-expand-all');
    const btnCollapse = document.getElementById('btn-tree-collapse-all');
    if (btnExpand && btnExpand.style) btnExpand.style.display = hasSubAsm ? '' : 'none';
    if (btnCollapse && btnCollapse.style) btnCollapse.style.display = hasSubAsm ? '' : 'none';

    ensureTreeSearchBar(container);
    bindBatchButtons();

    if (bodyCount === 0) {
      container.innerHTML = '<div style="color:#64748b; font-size:11px; text-align:center; padding:16px;">No 3D solids in model</div>';
    } else {
      const bodyById = new Map();
      for (const b of bodies) bodyById.set(b.id, b);

      if (hasSubAsm) {
        const renderedBodyIds = new Set();
        container.appendChild(renderSubAssemblyNode(assemblyTree, bodyById, renderedBodyIds, 0));
        for (const b of bodies) {
          if (!renderedBodyIds.has(b.id)) container.appendChild(createBodyNodeElement(b));
        }
      } else {
        for (const b of bodies) container.appendChild(createBodyNodeElement(b));
      }

      const searchInput = /** @type {HTMLInputElement | null} */ (document.getElementById('tree-search-input'));
      if ((searchInput && searchInput.value) || visibilityFilter !== 'all') {
        filterTreeNodes(searchInput ? searchInput.value : '', visibilityFilter);
      }
    }

    renderSwFeaturesTab(cachedFeatureTree);
    renderHolesAndFacesTab();
    renderPropertiesTab(cachedSwMetadata);
  }

  /** @param {any} bodyId @param {HTMLElement} container */
  function renderFacesSubList(bodyId, container) {
    const b = findBodyById(bodyId);
    if (!b?.data?.brepFaces) return;
    const faces = b.data.brepFaces;
    const maxInitial = 25;
    const unit = store.get('currentUnit') || 'mm';

    const createFaceItem = (/** @type {any} */ face) => {
      const selectedFaceInfo = store.get('selectedFaceInfo');
      const fItem = document.createElement('div');
      fItem.className = 'tree-face-item';
      fItem.dataset.bodyId = String(bodyId);
      fItem.dataset.faceId = String(face.id);
      if (selectedFaceInfo && selectedFaceInfo.bodyId === bodyId && selectedFaceInfo.faceId === face.id) {
        fItem.classList.add('active');
      }
      fItem.innerHTML =
        `<span>Face #${escapeHtml(face.id)} <span class="tree-face-type-badge">${escapeHtml(getSurfaceTypeBadge(face))}</span></span>` +
        ` <span style="color:#64748b;">${escapeHtml(formatArea(face.areaMm2, unit))}</span>`;

      fItem.addEventListener('mouseenter', () => previewFaceInScene(bodyId, face));
      fItem.addEventListener('mouseleave', () => clearFacePreview());
      fItem.addEventListener('click', (e) => {
        e.stopPropagation?.();
        const cur = store.get('selectedFaceInfo');
        if (cur && cur.bodyId === bodyId && cur.faceId === face.id) {
          deselectFace();
          toast(`Deselected Face #${face.id}`);
        } else {
          selectAndFocusFace(bodyId, face, fItem);
        }
      });
      return fItem;
    };

    for (const face of faces.slice(0, maxInitial)) container.appendChild(createFaceItem(face));
    if (faces.length > maxInitial) {
      let renderedCount = maxInitial;
      const appendBatch = () => {
        const remaining = faces.length - renderedCount;
        if (remaining <= 0) return;
        const batchEnd = Math.min(faces.length, renderedCount + 25);
        for (let j = renderedCount; j < batchEnd; j++) container.appendChild(createFaceItem(faces[j]));
        renderedCount = batchEnd;
        const stillLeft = faces.length - renderedCount;
        if (stillLeft > 0) {
          const moreItem = document.createElement('div');
          moreItem.className = 'tree-face-item tree-face-more';
          moreItem.style.color = '#F97316';
          moreItem.style.fontWeight = '600';
          moreItem.textContent = `+ ${Math.min(25, stillLeft)} more faces (${stillLeft} left)...`;
          moreItem.addEventListener('click', (e) => {
            e.stopPropagation?.();
            moreItem.remove();
            appendBatch();
          });
          container.appendChild(moreItem);
        }
      };
      const moreItem = document.createElement('div');
      moreItem.className = 'tree-face-item tree-face-more';
      moreItem.style.color = '#F97316';
      moreItem.style.fontWeight = '600';
      moreItem.textContent = `+ ${Math.min(25, faces.length - maxInitial)} more faces (${faces.length - maxInitial} left)...`;
      moreItem.addEventListener('click', (e) => {
        e.stopPropagation?.();
        moreItem.remove();
        appendBatch();
      });
      container.appendChild(moreItem);
    }
  }

  /** @param {any} bodyId @param {boolean} [visible] */
  function setBodyVisibility(bodyId, visible) {
    const b = findBodyById(bodyId);
    if (!b) return;
    const isolatedBodyId = store.get('isolatedBodyId');
    const currentlyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    const targetVisible = visible !== undefined ? Boolean(visible) : !currentlyVisible;

    if (isolatedBodyId !== null) {
      for (const item of getBodies()) {
        if (!item) continue;
        const vis = item.id === bodyId ? targetVisible : item.id === isolatedBodyId;
        item.isHidden = !vis;
        if (item.mesh) item.mesh.visible = vis;
        syncBodyMeshUserData(item);
        syncBodyTrailVisibility(item);
      }
      store.set('isolatedBodyId', null);
      hideIsolateBanner();
      updateAllTreeNodes();
    } else {
      b.isHidden = !targetVisible;
      if (b.mesh) b.mesh.visible = targetVisible;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
      updateTreeItemState(bodyId);
      syncAllSubAssemblyEyeIcons();
      updateVisibleCounter();
    }

    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { bodyId, visible: targetVisible, isolatedBodyId: store.get('isolatedBodyId') });
    requestTreeRender('bodyVisibility', true);
  }

  function showAllBodies() {
    store.set('isolatedBodyId', null);
    hideIsolateBanner();
    for (const b of getBodies()) {
      if (!b) continue;
      b.isHidden = false;
      if (b.mesh) b.mesh.visible = true;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { action: 'showAll', isolatedBodyId: null });
    requestTreeRender('showAllBodies', true);
  }

  /** @param {any} bodyId */
  function hideOtherBodies(bodyId) {
    if (!findBodyById(bodyId)) return;
    store.set('isolatedBodyId', null);
    hideIsolateBanner();
    for (const b of getBodies()) {
      if (!b) continue;
      const keep = b.id === bodyId;
      b.isHidden = !keep;
      if (b.mesh) b.mesh.visible = keep;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    updateAllTreeNodes();
    store.emit('visibilityChanged', { action: 'hideOthers', bodyId, isolatedBodyId: null });
    requestTreeRender('hideOtherBodies', true);
  }

  /** @param {any} bodyId @param {boolean} [enableGhost] */
  function setBodyGhostMode(bodyId, enableGhost) {
    const b = findBodyById(bodyId);
    if (!b) return;
    b.isGhosted = enableGhost !== undefined ? Boolean(enableGhost) : !b.isGhosted;

    const pipe = deps.materialPipeline || deps.getMaterialPipeline?.() || store.get('materialPipeline') || null;
    if (pipe && typeof pipe.setGhostState === 'function') {
      pipe.setGhostState(bodyId, b.isGhosted);
    } else {
      for (const mat of getBodyMaterials(b)) {
        if (!mat) continue;
        if (b.isGhosted) {
          mat.transparent = true;
          mat.opacity = 0.22;
          mat.depthWrite = false;
        } else {
          mat.transparent = false;
          mat.opacity = 1.0;
          mat.depthWrite = true;
        }
        mat.needsUpdate = true;
      }
      deps.cadAnalysis?.syncOriginalMaterial?.(b);
    }

    if (b.mesh) b.mesh.renderOrder = b.isGhosted ? 10 : 0;
    if (b.edgeMesh && b.edgesMat) b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;

    syncBodyMeshUserData(b);
    updateTreeItemState(bodyId);
    store.emit('ghostChanged', { bodyId, isGhosted: b.isGhosted });
    requestTreeRender('bodyGhost', true);
  }

  function solidAllBodies() {
    for (const b of getBodies()) {
      if (b && b.isGhosted) setBodyGhostMode(b.id, false);
    }
    requestTreeRender('solidAllBodies', true);
  }

  /** @param {any} bodyId */
  function isolateBody(bodyId) {
    if (store.get('isolatedBodyId') === bodyId) {
      resetBodyIsolation();
      return;
    }
    store.set('isolatedBodyId', bodyId);
    for (const b of getBodies()) {
      if (!b) continue;
      if (b.mesh) b.mesh.visible = b.id === bodyId;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    zoomToBody(bodyId);
    showIsolateBanner(bodyId);
    updateAllTreeNodes();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { action: 'isolate', bodyId, isolatedBodyId: bodyId });
    requestTreeRender('isolateBody', true);
  }

  function resetBodyIsolation() {
    store.set('isolatedBodyId', null);
    for (const b of getBodies()) {
      if (!b) continue;
      if (b.mesh) b.mesh.visible = !b.isHidden;
      syncBodyMeshUserData(b);
      syncBodyTrailVisibility(b);
    }
    hideIsolateBanner();
    updateAllTreeNodes();
    filterTreeNodes(/** @type {HTMLInputElement | null} */ (typeof document !== 'undefined' ? document.getElementById('tree-search-input') : null)?.value || '');
    store.emit('visibilityChanged', { action: 'resetIsolation', isolatedBodyId: null });
    requestTreeRender('resetIsolation', true);
  }

  /** @param {any} bodyId */
  function zoomToBody(bodyId) {
    const b = findBodyById(bodyId);
    const camera = deps.getCamera?.() || store.get('camera');
    const controls = deps.getControls?.() || store.get('controls');
    if (!b || !b.mesh || !camera || !controls) return;

    const box = getBodyBoundingBox(b);
    if (!box || box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);

    const dir = camera.position.clone().sub(controls.target).normalize();
    if (dir.lengthSq() < 0.1) dir.set(1, 1, 1).normalize();

    let dist;
    let targetZoom = null;
    if (camera.isOrthographicCamera) {
      dist = Math.max(camera.position.distanceTo(controls.target), maxDim * 2, 10);
      const frustumW = Math.abs(camera.right - camera.left) || 1;
      const frustumH = Math.abs(camera.top - camera.bottom) || 1;
      targetZoom = Math.max(0.05, Math.min(Math.min(frustumW, frustumH) / (maxDim * 1.6), 100));
    } else {
      const vFovRad = THREE.MathUtils.degToRad(camera.fov || 45);
      dist = Math.max(((maxDim / 2) / Math.tan(vFovRad / 2)) * 1.6, 5);
    }

    const newPos = center.clone().add(dir.multiplyScalar(dist));
    deps.cameraFraming?.tweenCamera?.(newPos, center, camera.up, 350, targetZoom);
  }

  /** @param {any} b @param {number} hexColor */
  function setEmissiveOnBody(b, hexColor) {
    for (const mat of getBodyMaterials(b)) {
      if (mat?.emissive?.setHex) mat.emissive.setHex(hexColor);
    }
  }

  /** @param {any} bodyId */
  function previewBodyInScene(bodyId) {
    if (store.get('selectedBodyId') === bodyId) return;
    clearBodyPreview();
    const b = findBodyById(bodyId);
    if (!b) return;
    store.set('previewBodyId', bodyId);
    setEmissiveOnBody(b, 0x4d1d05);
    if (b.edgesMat?.color) {
      b.edgesMat.color.setHex(0xf97316);
      b.edgesMat.opacity = 1.0;
    }
    requestTreeRender('previewBody', true);
  }

  function clearBodyPreview() {
    const previewBodyId = store.get('previewBodyId');
    const selectedBodyId = store.get('selectedBodyId');
    if (previewBodyId !== null) {
      const b = findBodyById(previewBodyId);
      if (b && selectedBodyId !== previewBodyId) {
        setEmissiveOnBody(b, 0x000000);
        applyEdgeRestore(b);
      }
      store.set('previewBodyId', null);
      requestTreeRender('clearBodyPreview', true);
    }
  }

  /** @param {any} bodyId @param {{ zoom?: boolean }} [opts] */
  function selectAndFocusBody(bodyId, opts = {}) {
    clearBodyPreview();
    if (store.get('selectedBodyId') === bodyId) {
      deselectBody();
      const prevB = findBodyById(bodyId);
      toast(`Deselected ${prevB ? prevB.name : 'Body'}`);
      return;
    }
    deselectFace();
    deselectBody();

    const b = findBodyById(bodyId);
    if (!b) return;
    if (b.isHidden || (b.mesh && !b.mesh.visible)) setBodyVisibility(bodyId, true);

    store.set('selectedBodyId', bodyId);
    setEmissiveOnBody(b, 0x662506);
    if (b.edgesMat?.color) {
      b.edgesMat.color.setHex(0xf97316);
      b.edgesMat.opacity = 1.0;
    }

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach((el) => el.classList.remove('active-body'));
      const nodeEl = document.getElementById('tree-node-' + bodyId);
      if (nodeEl) {
        nodeEl.classList?.add('active-body');
        if (typeof nodeEl.scrollIntoView === 'function') {
          nodeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    }

    const volCm3 = (((b.data && b.data.volumeMm3) || 0) / 1000.0).toFixed(1);
    const facesCount = (b.data && b.data.brepFaces && b.data.brepFaces.length) || 0;
    toast(`Selected Body: ${b.name} | ${volCm3} cm³ (${facesCount} Faces)`);
    if (opts.zoom !== false) zoomToBody(bodyId);
    store.emit('selectionChanged', { type: 'body', bodyId, faceId: null });
    requestTreeRender('selectBody', true);
  }

  function deselectBody() {
    const selectedBodyId = store.get('selectedBodyId');
    if (selectedBodyId !== null) {
      const b = findBodyById(selectedBodyId);
      if (b) {
        setEmissiveOnBody(b, 0x000000);
        applyEdgeRestore(b);
      }
      store.set('selectedBodyId', null);
      store.emit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      requestTreeRender('deselectBody', true);
    }
    clearBodyPreview();
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-node.active-body').forEach((el) => el.classList.remove('active-body'));
    }
  }

  /** @param {THREE.Object3D | null} group */
  function disposeHighlightGroup(group) {
    if (!group) return;
    const scene = deps.getScene?.() || store.get('scene');
    scene?.remove?.(group);
    const disposedGeoms = new Set();
    const disposedMats = new Set();
    group.traverse?.((child) => {
      const obj = /** @type {any} */ (child);
      if (obj.geometry && !disposedGeoms.has(obj.geometry)) {
        disposedGeoms.add(obj.geometry);
        obj.geometry.dispose?.();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose?.();
          }
        }
      }
    });
  }

  /** @param {any} bodyId @param {any} face @param {boolean} isPersistent */
  function createFaceHighlightGroup(bodyId, face, isPersistent) {
    const b = findBodyById(bodyId);
    return buildFaceHighlightGroupFromBody(b, face, isPersistent);
  }

  /** @param {any} bodyId @param {any} face */
  function previewFaceInScene(bodyId, face) {
    const sel = store.get('selectedFaceInfo');
    if (sel && sel.bodyId === bodyId && sel.faceId === face.id) return;
    clearFacePreview();
    const grp = createFaceHighlightGroup(bodyId, face, false);
    store.set('previewFaceGroup', grp);
    const scene = deps.getScene?.() || store.get('scene');
    if (grp) {
      if (scene) scene.add(grp);
      requestTreeRender('previewFace', true);
    }
  }

  function clearFacePreview() {
    const previewFaceGroup = store.get('previewFaceGroup');
    if (previewFaceGroup) {
      disposeHighlightGroup(previewFaceGroup);
      store.set('previewFaceGroup', null);
      requestTreeRender('clearFacePreview', true);
    }
  }

  function deselectFace() {
    const selGrp = store.get('selectedFaceGroup');
    const prevGrp = store.get('previewFaceGroup');
    const hadSel = Boolean(store.get('selectedFaceInfo') || selGrp);
    if (selGrp) {
      disposeHighlightGroup(selGrp);
      store.set('selectedFaceGroup', null);
    }
    if (prevGrp) {
      disposeHighlightGroup(prevGrp);
      store.set('previewFaceGroup', null);
    }
    store.set('selectedFaceInfo', null);
    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach((el) => el.classList.remove('active'));
    }
    if (hadSel) {
      store.emit('selectionChanged', { type: 'none', bodyId: null, faceId: null });
      requestTreeRender('deselectFace', true);
    }
  }

  /** @param {any} bodyId @param {any} face @param {HTMLElement | null} [fItem] */
  function selectAndFocusFace(bodyId, face, fItem = null) {
    clearFacePreview();
    deselectBody();
    const b = findBodyById(bodyId);
    if (b && (b.isHidden || (b.mesh && !b.mesh.visible))) setBodyVisibility(bodyId, true);

    const prevGrp = store.get('selectedFaceGroup');
    if (prevGrp) disposeHighlightGroup(prevGrp);

    store.set('selectedFaceInfo', { bodyId, faceId: face.id });
    const nextGroup = createFaceHighlightGroup(bodyId, face, true);
    store.set('selectedFaceGroup', nextGroup);
    const scene = deps.getScene?.() || store.get('scene');
    if (nextGroup && scene) scene.add(nextGroup);

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.tree-face-item.active').forEach((el) => el.classList.remove('active'));
      const target = fItem || document.querySelector(`.tree-face-item[data-body-id="${bodyId}"][data-face-id="${face.id}"]`);
      target?.classList.add('active');
    }

    toast(`Selected Face #${face.id} | ${formatArea(face.areaMm2, store.get('currentUnit') || 'mm')} (${face.triangleCount || 0} Tri)`);
    store.emit('selectionChanged', { type: 'face', bodyId, faceId: face.id });
    requestTreeRender('selectFace', true);
  }

  /** @param {any} bodyId */
  function updateTreeItemState(bodyId) {
    if (typeof document === 'undefined') return;
    const b = findBodyById(bodyId);
    if (!b) return;
    const node = document.getElementById('tree-node-' + bodyId);
    if (!node) return;

    const isolatedBodyId = store.get('isolatedBodyId');
    const isEffectivelyVisible = b.mesh ? Boolean(b.mesh.visible) : !b.isHidden;
    node.classList.toggle('hidden-body', !isEffectivelyVisible);
    node.classList.toggle('isolated', isolatedBodyId === b.id);

    const swatch = /** @type {HTMLElement | null} */ (node.querySelector('.tree-color-swatch'));
    if (swatch) swatch.style.backgroundColor = getBodySwatchHex(b);

    const btnVis = node.querySelector('.btn-tree-vis');
    if (btnVis) {
      btnVis.innerHTML = isEffectivelyVisible ? TREE_ICONS.eye : TREE_ICONS.eyeOff;
      btnVis.classList.toggle('active', isEffectivelyVisible);
    }
    node.querySelector('.btn-tree-ghost')?.classList.toggle('active', Boolean(b.isGhosted));
    node.querySelector('.btn-tree-isolate')?.classList.toggle('active', isolatedBodyId === b.id);
  }

  function updateAllTreeNodes() {
    for (const b of getBodies()) {
      if (b) updateTreeItemState(b.id);
    }
    syncAllSubAssemblyEyeIcons();
    updateVisibleCounter();
    syncMultiSelectUi();
  }

  /** @param {any} bodyId */
  function showIsolateBanner(bodyId) {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('isolate-banner');
    const nameEl = document.getElementById('isolate-body-name');
    const b = findBodyById(bodyId);
    if (banner && nameEl && b) {
      nameEl.textContent = b.name || '';
      banner.style.display = 'flex';
    }
  }

  function hideIsolateBanner() {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('isolate-banner');
    if (banner) banner.style.display = 'none';
  }

  return {
    bindBatchButtons,
    buildModelTree,
    filterTreeNodes,
    setActiveTreeSubTab,
    getActiveTreeSubTab: () => activeTreeSubTab,
    setVisibilityFilter,
    getVisibilityFilter: () => visibilityFilter,
    expandAllSubAssemblies,
    collapseAllSubAssemblies,
    invertBodyVisibility,
    selectBodyWithModifiers,
    getSelectedBodyIds: () => Array.from(selectedBodyIds),
    clearMultiSelection,
    getSelectedCombinedMassGrams,
    hideSelectedBodies,
    ghostSelectedBodies,
    isolateSelectedBodies,
    openTreeContextMenu,
    closeTreeContextMenu,
    isTreeContextMenuOpen: () => Boolean(treeContextMenuEl),
    renderSwFeaturesTab,
    detectHolesAndCylinders,
    renderHolesAndFacesTab,
    focusHoleFeature,
    clearHoleHighlight,
    focusFeatureItem,
    highlightFeatureCategory,
    previewFeatureInScene,
    clearFeaturePreview,
    clearFeatureHighlight,
    getDetectedFeaturesCatalog: () => cachedCatalog || ensureCatalog(),
    clearAllHighlights,
    renderPropertiesTab,
    buildPropertiesMarkdown,
    copyPropertiesMarkdown,
    renderFacesSubList,
    setBodyVisibility,
    showAllBodies,
    hideOtherBodies,
    setBodyGhostMode,
    solidAllBodies,
    isolateBody,
    resetBodyIsolation,
    zoomToBody,
    previewBodyInScene,
    clearBodyPreview,
    selectAndFocusBody,
    deselectBody,
    disposeHighlightGroup,
    createFaceHighlightGroup,
    previewFaceInScene,
    clearFacePreview,
    deselectFace,
    selectAndFocusFace,
    updateTreeItemState,
    updateAllTreeNodes,
    updateVisibleCounter,
    syncAllSubAssemblyEyeIcons,
    showIsolateBanner,
    hideIsolateBanner
  };
}
