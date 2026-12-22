/**
 * QuickLook CAD Studio v4.6.5 - Deterministic 6-Layer Material Pipeline
 *
 * Replaces ad-hoc mesh.material overwrites across Display Modes, RealView PBR,
 * Analysis Heatmaps, Appearance Popover, Mass Tab, and Ghost Mode with one
 * strict layer resolver:
 *
 *   L0 CAD_NATIVE       - immutable snapshot of original CAD material(s)
 *   L1 APPEARANCE       - global / per-body visual overrides
 *   L2 REALVIEW_PBR     - MeshPhysicalMaterial upgrade owned by MaterialPipeline
 *   L3 GHOST            - per-body translucent ghost clone (opacity 0.22)
 *   L4 DISPLAY_MODE     - shaded_edges | shaded | wireframe | hlr | matcap | zebra | xray_all
 *   L5 ANALYSIS_HEATMAP - wall_thickness | draft | overhang | collision
 *
 * Pipeline invariants:
 * - L0 base materials and shared L4/L5 singletons are never mutated for
 *   per-body overrides (ghost, appearance, wireframe).
 * - Transient materials (L2/L3/L4/L5) are disposed strictly AFTER every body's
 *   mesh.material points to a new live material, preventing use-after-free.
 * - Reference counting prevents disposing any material still bound to another
 *   body or currently retained during a capture override.
 * - Local clippingPlanes are applied in place on resolved materials (cloning
 *   immutable L0 base materials when needed) without mutating renderer.clippingPlanes.
 */

import * as THREE from 'three';

/** @typedef {'shaded_edges' | 'shaded' | 'wireframe' | 'hlr' | 'matcap' | 'zebra' | 'xray_all'} DisplayModeName */
/** @typedef {'wall_thickness' | 'draft' | 'overhang' | 'collision'} AnalysisKind */

/**
 * @typedef {Object} AppearanceOverride
 * @property {string | number} [colorHex]
 * @property {string | number} [color]
 * @property {number} [metalness]
 * @property {number} [roughness]
 * @property {number} [opacity]
 * @property {boolean} [transparent]
 * @property {number} [clearcoat]
 * @property {number} [clearcoatRoughness]
 * @property {string | null} [presetName]
 * @property {Record<string, any> | null} [triplanarParams]
 */

/**
 * @typedef {Object} MaterialSlotSnapshot
 * @property {any} baseMaterial
 * @property {any} originalColor
 * @property {string | null} originalColorHex
 * @property {number} originalOpacity
 * @property {boolean} originalTransparent
 * @property {boolean} originalDepthWrite
 * @property {boolean} originalHasVertexColors
 * @property {number | null} originalMetalness
 * @property {number | null} originalRoughness
 * @property {any} originalMap
 * @property {boolean} originalWireframe
 */

/**
 * @typedef {Object} BodyMaterialSnapshot
 * @property {any} baseMaterial
 * @property {any} originalColor
 * @property {string | null} originalColorHex
 * @property {number} originalOpacity
 * @property {boolean} originalTransparent
 * @property {boolean} originalDepthWrite
 * @property {boolean} originalHasVertexColors
 * @property {number | null} originalMetalness
 * @property {number | null} originalRoughness
 * @property {any} originalMap
 * @property {boolean} isArray
 * @property {MaterialSlotSnapshot[]} slots
 */

/**
 * @typedef {Object} ExportMaterialDescriptor
 * @property {string} colorHex
 * @property {number} opacity
 * @property {boolean} transparent
 * @property {number} metalness
 * @property {number} roughness
 * @property {boolean} hasVertexColors
 * @property {any} material
 */

/**
 * @typedef {Object} BodyRecord
 * @property {string} key
 * @property {any} body
 * @property {BodyMaterialSnapshot} l0
 * @property {any[]} boundMaterials
 * @property {any | null} lastResolved
 */

export const LAYER_PRIORITY = Object.freeze({
  CAD_NATIVE: 0,
  APPEARANCE: 1,
  REALVIEW_PBR: 2,
  GHOST: 3,
  DISPLAY_MODE: 4,
  ANALYSIS_HEATMAP: 5
});

const GHOST_OPACITY = 0.22;
const DEFAULT_FALLBACK_HEX = '#94a3b8';

/** @param {number} v */
function clamp01(v) {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/** @param {any} col */
function cloneColorSafe(col) {
  if (!col) return null;
  if (typeof col.clone === 'function') return col.clone();
  try {
    return new THREE.Color(col);
  } catch {
    return null;
  }
}

/** @param {any} col @returns {string | null} */
function colorToHexString(col) {
  if (!col) return null;
  if (typeof col === 'string') {
    const trimmed = col.trim();
    if (!trimmed) return null;
    try {
      return '#' + new THREE.Color(trimmed).getHexString(THREE.SRGBColorSpace);
    } catch {
      return trimmed.startsWith('#') ? trimmed.toLowerCase() : '#' + trimmed.toLowerCase();
    }
  }
  if (typeof col === 'number' && Number.isFinite(col)) {
    try {
      return '#' + new THREE.Color(col).getHexString(THREE.SRGBColorSpace);
    } catch {
      return '#' + Math.max(0, Math.min(0xffffff, Math.round(col))).toString(16).padStart(6, '0');
    }
  }
  if (typeof col.getHexString === 'function') {
    try {
      return '#' + col.getHexString(THREE.SRGBColorSpace);
    } catch {
      return '#' + col.getHexString();
    }
  }
  if (typeof col.getHex === 'function') {
    return '#' + (col.getHex() >>> 0).toString(16).padStart(6, '0');
  }
  return null;
}

/** @param {any} mat @param {string | number} colorVal */
function applyColorToMaterial(mat, colorVal) {
  if (!mat || colorVal === undefined || colorVal === null) return;
  if (mat.color && typeof mat.color.set === 'function') {
    mat.color.set(colorVal);
    return;
  }
  try {
    mat.color = new THREE.Color(colorVal);
  } catch {
    // Ignore invalid color inputs on custom/mock materials.
  }
}

/** @param {any} mat @returns {MaterialSlotSnapshot} */
function snapshotSlot(mat) {
  const safeMat = mat && typeof mat === 'object' ? mat : null;
  const origColor = safeMat && safeMat.color ? cloneColorSafe(safeMat.color) : null;
  const origOpacity = safeMat && typeof safeMat.opacity === 'number' && Number.isFinite(safeMat.opacity)
    ? safeMat.opacity
    : 1;
  const origTransparent = safeMat ? Boolean(safeMat.transparent) : false;
  const origDepthWrite = safeMat && safeMat.depthWrite !== undefined ? Boolean(safeMat.depthWrite) : true;
  const origHasVertexColors = safeMat ? Boolean(safeMat.vertexColors) : false;
  const origMetalness = safeMat && typeof safeMat.metalness === 'number' && Number.isFinite(safeMat.metalness)
    ? safeMat.metalness
    : null;
  const origRoughness = safeMat && typeof safeMat.roughness === 'number' && Number.isFinite(safeMat.roughness)
    ? safeMat.roughness
    : null;
  const origMap = safeMat && safeMat.map !== undefined ? safeMat.map : null;
  const origWireframe = safeMat ? Boolean(safeMat.wireframe) : false;

  return {
    baseMaterial: safeMat,
    originalColor: origColor,
    originalColorHex: colorToHexString(origColor),
    originalOpacity: origOpacity,
    originalTransparent: origTransparent,
    originalDepthWrite: origDepthWrite,
    originalHasVertexColors: origHasVertexColors,
    originalMetalness: origMetalness,
    originalRoughness: origRoughness,
    originalMap: origMap,
    originalWireframe: origWireframe
  };
}

/** @param {any} matOrArray @returns {BodyMaterialSnapshot} */
function snapshotMaterialTree(matOrArray) {
  const isArray = Array.isArray(matOrArray);
  const rawSlots = isArray ? matOrArray : [matOrArray];
  const slots = rawSlots.map((m) => snapshotSlot(m));
  const first = slots[0] || snapshotSlot(null);
  return {
    baseMaterial: isArray ? rawSlots.slice() : first.baseMaterial,
    originalColor: first.originalColor,
    originalColorHex: first.originalColorHex,
    originalOpacity: first.originalOpacity,
    originalTransparent: first.originalTransparent,
    originalDepthWrite: first.originalDepthWrite,
    originalHasVertexColors: first.originalHasVertexColors,
    originalMetalness: first.originalMetalness,
    originalRoughness: first.originalRoughness,
    originalMap: first.originalMap,
    isArray,
    slots
  };
}

/** @param {any} mat @returns {any} */
function cloneMaterialSafe(mat) {
  if (!mat || typeof mat !== 'object') return mat;
  let cloned;
  if (typeof mat.clone === 'function') {
    cloned = mat.clone();
  } else {
    cloned = { ...mat };
    if (mat.color) cloned.color = cloneColorSafe(mat.color);
  }
  if (cloned && typeof cloned === 'object') {
    cloned.userData = mat.userData && typeof mat.userData === 'object' ? { ...mat.userData } : {};
    if (cloned.color && typeof cloned.color.clone === 'function' && cloned.color === mat.color) {
      cloned.color = mat.color.clone();
    }
  }
  return cloned;
}

/**
 * Check if an appearance override carries any active property.
 * @param {AppearanceOverride | null | undefined} ov
 * @returns {boolean}
 */
function hasOverrideProperties(ov) {
  if (!ov || typeof ov !== 'object') return false;
  return (
    ov.colorHex !== undefined ||
    ov.color !== undefined ||
    ov.metalness !== undefined ||
    ov.roughness !== undefined ||
    ov.opacity !== undefined ||
    ov.transparent !== undefined ||
    ov.clearcoat !== undefined ||
    ov.clearcoatRoughness !== undefined ||
    ov.presetName !== undefined ||
    ov.triplanarParams !== undefined
  );
}

/**
 * Merge optional global and per-body L1 appearance overrides.
 * @param {AppearanceOverride | null | undefined} globalOv
 * @param {AppearanceOverride | null | undefined} bodyOv
 * @returns {AppearanceOverride | null}
 */
function mergeAppearance(globalOv, bodyOv) {
  const hasG = hasOverrideProperties(globalOv);
  const hasB = hasOverrideProperties(bodyOv);
  if (!hasG && !hasB) return null;
  /** @type {AppearanceOverride} */
  const merged = {};
  if (hasG && globalOv) Object.assign(merged, globalOv);
  if (hasB && bodyOv) {
    const bodyObj = /** @type {Record<string, any>} */ (bodyOv);
    const mergedObj = /** @type {Record<string, any>} */ (merged);
    for (const k of Object.keys(bodyObj)) {
      if (bodyObj[k] !== undefined) mergedObj[k] = bodyObj[k];
    }
  }
  return hasOverrideProperties(merged) ? merged : null;
}

/**
 * Apply L1 appearance override onto a cloned material.
 * @param {any} mat
 * @param {AppearanceOverride} ov
 * @param {MaterialSlotSnapshot} slot
 */
function applyAppearanceToClone(mat, ov, slot) {
  if (!mat || !ov) return;
  const colorVal = ov.colorHex !== undefined ? ov.colorHex : ov.color;
  if (colorVal !== undefined && colorVal !== null) {
    applyColorToMaterial(mat, colorVal);
  }
  if (typeof ov.metalness === 'number' && Number.isFinite(ov.metalness)) {
    mat.metalness = clamp01(ov.metalness);
  }
  if (typeof ov.roughness === 'number' && Number.isFinite(ov.roughness)) {
    mat.roughness = clamp01(ov.roughness);
  }
  if (typeof ov.clearcoat === 'number' && Number.isFinite(ov.clearcoat)) {
    mat.clearcoat = clamp01(ov.clearcoat);
  }
  if (typeof ov.clearcoatRoughness === 'number' && Number.isFinite(ov.clearcoatRoughness)) {
    mat.clearcoatRoughness = clamp01(ov.clearcoatRoughness);
  }
  if (typeof ov.opacity === 'number' && Number.isFinite(ov.opacity)) {
    const op = clamp01(ov.opacity);
    mat.opacity = op;
    if (typeof ov.transparent === 'boolean') {
      mat.transparent = ov.transparent;
      mat.depthWrite = ov.transparent ? false : true;
    } else if (op < 0.999) {
      mat.transparent = true;
      mat.depthWrite = false;
    } else {
      mat.transparent = false;
      mat.depthWrite = true;
    }
  } else if (typeof ov.transparent === 'boolean') {
    mat.transparent = ov.transparent;
    mat.depthWrite = ov.transparent ? false : slot.originalDepthWrite;
  }
  if (slot.originalHasVertexColors && mat.vertexColors !== true) {
    mat.vertexColors = true;
  }
  if (!mat.userData || typeof mat.userData !== 'object') mat.userData = {};
  if (ov.presetName !== undefined) mat.userData.presetName = ov.presetName;
  if (ov.triplanarParams !== undefined) {
    mat.userData.triplanarParams = ov.triplanarParams ? { ...ov.triplanarParams } : null;
  }
}

/** @param {any} matOrArray @returns {any[]} */
function toMaterialList(matOrArray) {
  if (!matOrArray) return [];
  if (Array.isArray(matOrArray)) return matOrArray.filter(Boolean);
  return [matOrArray];
}

/**
 * Create a deterministic 6-layer material pipeline.
 * @param {{ store?: any, getBodies?: () => any[], requestRender?: () => void }} [options]
 */
export function createMaterialPipeline(options = {}) {
  const { getBodies, requestRender } = options || {};

  /** @type {WeakMap<object, BodyRecord>} */
  const recordsByBody = new WeakMap();
  /** @type {Map<string, BodyRecord>} */
  const recordsById = new Map();
  /** @type {Set<BodyRecord>} */
  const allRecords = new Set();
  /** @type {Set<any>} */
  const baseMaterials = new Set();
  /** @type {Set<any>} */
  const pipelineOwned = new Set();
  /** @type {Map<any, number>} */
  const refCounts = new Map();
  /** @type {WeakMap<object, boolean>} */
  const clippingStateByMat = new WeakMap();
  let autoKeyCounter = 0;

  /** @type {AppearanceOverride | null} */
  let globalAppearance = null;
  /** @type {Map<string, AppearanceOverride>} */
  const appearanceOverrides = new Map();
  /** @type {((body: any, effectiveL1Mat: any, slotIndex?: number) => any) | null} */
  let realViewProvider = null;
  /** @type {Set<string>} */
  const ghostedBodyIds = new Set();
  /** @type {DisplayModeName} */
  let displayMode = 'shaded_edges';
  /** @type {((body: any, resolvedMat: any, slotIndex?: number) => any) | null} */
  let displayModeProvider = null;
  /** @type {AnalysisKind | null} */
  let analysisKind = null;
  /** @type {((body: any, l0Snapshot: BodyMaterialSnapshot) => any) | null} */
  let analysisProvider = null;
  /** @type {any[] | null} */
  let activeClippingPlanes = null;

  /** @type {{ active: boolean, forceRealView: boolean, prevRealViewProvider: any, retained: any[] } | null} */
  let captureBypass = null;

  function triggerRender() {
    if (typeof requestRender === 'function') requestRender();
  }

  /** @param {any} mat */
  function isBaseMaterial(mat) {
    return Boolean(mat && baseMaterials.has(mat));
  }

  /** @param {any} mat @returns {boolean} */
  function canDisposeMaterial(mat, forceBase = false) {
    if (!mat || typeof mat !== 'object') return false;
    if (!forceBase && baseMaterials.has(mat)) return false;
    if (!forceBase && mat.userData && mat.userData.disposeManaged === false) return false;
    return true;
  }

  /** @param {any} mat @param {boolean} [forceBase] */
  function disposeMaterialSafe(mat, forceBase = false) {
    if (!canDisposeMaterial(mat, forceBase)) return;
    pipelineOwned.delete(mat);
    if (typeof mat.dispose === 'function') {
      mat.dispose();
    }
  }

  /** @param {any} mat */
  function retainRef(mat) {
    if (!mat || typeof mat !== 'object') return;
    refCounts.set(mat, (refCounts.get(mat) || 0) + 1);
  }

  /** @param {any} mat @param {boolean} [onlyIfOwned] */
  function releaseRef(mat, onlyIfOwned = true) {
    if (!mat || typeof mat !== 'object') return;
    const prev = refCounts.get(mat) || 0;
    if (prev <= 1) {
      refCounts.delete(mat);
      if (!onlyIfOwned || pipelineOwned.has(mat)) {
        disposeMaterialSafe(mat);
      }
    } else {
      refCounts.set(mat, prev - 1);
    }
  }

  /** @param {any[]} mats */
  function releaseList(mats) {
    for (let i = 0; i < mats.length; i++) {
      releaseRef(mats[i], true);
    }
  }

  /**
   * Resolve a body object or id into a normalized string key.
   * @param {any} bodyOrId
   * @returns {string}
   */
  function normalizeBodyKey(bodyOrId) {
    if (bodyOrId !== null && typeof bodyOrId === 'object') {
      const existing = recordsByBody.get(bodyOrId);
      if (existing) return existing.key;
      if (bodyOrId.id !== undefined && bodyOrId.id !== null && bodyOrId.id !== '') {
        return String(bodyOrId.id);
      }
      return '';
    }
    if (bodyOrId === undefined || bodyOrId === null || bodyOrId === '') return '';
    return String(bodyOrId);
  }

  /**
   * Resolve a body object or id into its BodyRecord (if registered).
   * @param {any} bodyOrId
   * @returns {BodyRecord | null}
   */
  function findRecord(bodyOrId) {
    if (!bodyOrId && bodyOrId !== 0) return null;
    if (typeof bodyOrId === 'object') {
      const byRef = recordsByBody.get(bodyOrId);
      if (byRef) return byRef;
      if (bodyOrId.id !== undefined && bodyOrId.id !== null && bodyOrId.id !== '') {
        return recordsById.get(String(bodyOrId.id)) || null;
      }
      return null;
    }
    return recordsById.get(String(bodyOrId)) || null;
  }

  /**
   * Register a body and snapshot its immutable L0 CAD material(s).
   * Re-registering an already-tracked body preserves its original L0 snapshot.
   * @param {any} body
   * @returns {BodyRecord | null}
   */
  function registerBody(body) {
    if (!body || typeof body !== 'object') return null;
    const existing = recordsByBody.get(body);
    if (existing) return existing;

    const hasExplicitId = body.id !== undefined && body.id !== null && body.id !== '';
    const key = hasExplicitId ? String(body.id) : '__auto_body_' + (++autoKeyCounter);
    const mat = body.mesh ? body.mesh.material : null;
    const l0 = snapshotMaterialTree(mat);

    for (const slot of l0.slots) {
      if (slot.baseMaterial && typeof slot.baseMaterial === 'object') {
        baseMaterials.add(slot.baseMaterial);
      }
    }

    /** @type {BodyRecord} */
    const rec = {
      key,
      body,
      l0,
      boundMaterials: [],
      lastResolved: null
    };
    recordsByBody.set(body, rec);
    recordsById.set(key, rec);
    allRecords.add(rec);
    return rec;
  }

  /**
   * Register any unregistered bodies returned by getBodies().
   */
  function syncExternalBodies() {
    if (typeof getBodies !== 'function') return;
    const list = getBodies();
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length; i++) {
      const body = list[i];
      if (body && typeof body === 'object' && !recordsByBody.has(body)) {
        registerBody(body);
      }
    }
  }

  /**
   * Apply local clippingPlanes to a material without mutating renderer.clippingPlanes.
   * Sets needsUpdate = true strictly when toggling between clipped and unclipped state.
   * Clones immutable L0 base materials or non-extensible objects when clipping is active.
   * @param {any} mat
   * @returns {any}
   */
  function applyClippingToSlot(mat) {
    if (!mat || typeof mat !== 'object') return mat;
    const nextActive = activeClippingPlanes !== null && activeClippingPlanes.length > 0;

    let target = mat;
    if (nextActive && (isBaseMaterial(mat) || !Object.isExtensible(mat))) {
      target = cloneMaterialSafe(mat);
      pipelineOwned.add(target);
    } else if (!nextActive && isBaseMaterial(mat)) {
      return mat;
    }

    const hadClipping = Boolean(clippingStateByMat.get(target));
    if (nextActive) {
      target.clippingPlanes = activeClippingPlanes;
      if (!hadClipping) {
        target.needsUpdate = true;
        clippingStateByMat.set(target, true);
      }
    } else if (hadClipping) {
      target.clippingPlanes = null;
      target.needsUpdate = true;
      clippingStateByMat.set(target, false);
    } else if (target.clippingPlanes && Array.isArray(target.clippingPlanes) && target.clippingPlanes.length > 0) {
      target.clippingPlanes = null;
      target.needsUpdate = true;
      clippingStateByMat.set(target, false);
    }
    return target;
  }

  /**
   * Build the effective L0+L1 material for a single slot.
   * Returns { mat, isTempClone } so callers can clean up unused intermediates.
   * @param {MaterialSlotSnapshot} slot
   * @param {AppearanceOverride | null} mergedOv
   * @param {boolean} forceClone
   * @returns {{ mat: any, isTempClone: boolean }}
   */
  function buildL1Slot(slot, mergedOv, forceClone) {
    const base = slot.baseMaterial;
    if (!base) return { mat: null, isTempClone: false };
    if (!mergedOv && !forceClone) {
      return { mat: base, isTempClone: false };
    }
    const cloned = cloneMaterialSafe(base);
    if (mergedOv) {
      applyAppearanceToClone(cloned, mergedOv, slot);
    }
    return { mat: cloned, isTempClone: true };
  }

  /**
   * Compute resolved material (single or array) for a body record without disposing old materials yet.
   * @param {BodyRecord} rec
   * @returns {{ resolved: any, intermediates: any[] }}
   */
  function computeResolvedForRecord(rec) {
    const { body, key, l0 } = rec;
    const intermediates = [];
    const bypassActive = Boolean(captureBypass && captureBypass.active);

    // L5: Analysis Heatmap (highest priority unless bypassed for capture)
    if (!bypassActive && analysisKind && typeof analysisProvider === 'function') {
      const analysisOut = analysisProvider(body, l0);
      if (analysisOut) {
        const list = toMaterialList(analysisOut);
        for (const m of list) {
          if (m && !isBaseMaterial(m)) pipelineOwned.add(m);
        }
        if (Array.isArray(analysisOut)) {
          return {
            resolved: analysisOut.map((m) => applyClippingToSlot(m)),
            intermediates
          };
        }
        return {
          resolved: applyClippingToSlot(analysisOut),
          intermediates
        };
      }
    }

    // L4: Display Mode replacement provider (hlr | matcap | zebra | xray_all, or explicit wireframe provider)
    if (!bypassActive && typeof displayModeProvider === 'function') {
      const bodyOv = appearanceOverrides.get(key) || null;
      const mergedOv = mergeAppearance(globalAppearance, bodyOv);
      const refBase = l0.slots[0] ? buildL1Slot(l0.slots[0], mergedOv, false) : { mat: null, isTempClone: false };
      if (refBase.isTempClone && refBase.mat) intermediates.push(refBase.mat);

      const displayOut = displayModeProvider(body, refBase.mat);
      if (displayOut) {
        const list = toMaterialList(displayOut);
        for (const m of list) {
          if (m && !isBaseMaterial(m)) pipelineOwned.add(m);
        }
        if (Array.isArray(displayOut)) {
          return {
            resolved: displayOut.map((m) => applyClippingToSlot(m)),
            intermediates
          };
        }
        return {
          resolved: applyClippingToSlot(displayOut),
          intermediates
        };
      }
    }

    const bodyOv = appearanceOverrides.get(key) || null;
    const mergedOv = mergeAppearance(globalAppearance, bodyOv);
    const isGhosted = ghostedBodyIds.has(key);
    const needsWireframe = !bypassActive && displayMode === 'wireframe';

    /** @type {(slot: MaterialSlotSnapshot, idx: number) => any} */
    const resolveSlot = (slot, idx) => {
      if (!slot.baseMaterial) return null;

      // L0 -> L1
      const hasRv = typeof realViewProvider === 'function';
      const l1 = buildL1Slot(slot, mergedOv, hasRv);
      let current = l1.mat;
      let currentIsOwned = l1.isTempClone;
      let isPrivateClone = l1.isTempClone;
      if (currentIsOwned) pipelineOwned.add(current);

      // L2: RealView PBR upgrade from L0+L1
      if (hasRv && realViewProvider) {
        const upgraded = realViewProvider(body, current, idx);
        if (upgraded && upgraded !== current) {
          if (isPrivateClone && current !== slot.baseMaterial) {
            intermediates.push(current);
          }
          current = upgraded;
          currentIsOwned = !isBaseMaterial(current);
          isPrivateClone = false;
          if (currentIsOwned) pipelineOwned.add(current);
        }
      }

      // L3: Ghost translucent clone (never mutates L0 or shared singletons)
      if (isGhosted) {
        if (!isPrivateClone || isBaseMaterial(current) || !Object.isExtensible(current)) {
          const ghostClone = cloneMaterialSafe(current);
          pipelineOwned.add(ghostClone);
          if (currentIsOwned && current !== slot.baseMaterial) {
            intermediates.push(current);
          }
          current = ghostClone;
          currentIsOwned = true;
          isPrivateClone = true;
        }
        current.transparent = true;
        current.opacity = GHOST_OPACITY;
        current.depthWrite = false;
      }

      // L4: Wireframe toggle on resolved material (cloning if L0 or non-private)
      if (needsWireframe) {
        if (!isPrivateClone || isBaseMaterial(current) || !Object.isExtensible(current)) {
          const wireClone = cloneMaterialSafe(current);
          pipelineOwned.add(wireClone);
          if (currentIsOwned && current !== slot.baseMaterial) {
            intermediates.push(current);
          }
          current = wireClone;
          currentIsOwned = true;
          isPrivateClone = true;
        }
        current.wireframe = true;
      }

      // Apply local clipping planes
      const clipped = applyClippingToSlot(current);
      if (clipped !== current && currentIsOwned && current !== slot.baseMaterial) {
        intermediates.push(current);
      }
      return clipped;
    };

    if (l0.isArray) {
      const resolvedArr = l0.slots.map((slot, idx) => resolveSlot(slot, idx));
      return { resolved: resolvedArr, intermediates };
    }
    const resolvedSingle = l0.slots[0] ? resolveSlot(l0.slots[0], 0) : null;
    return { resolved: resolvedSingle, intermediates };
  }

  /**
   * Assign a computed resolution to a record, returning old materials to release later.
   * @param {BodyRecord} rec
   * @param {any} resolved
   * @returns {any[]}
   */
  function commitResolved(rec, resolved) {
    const oldBound = rec.boundMaterials;
    const newBound = toMaterialList(resolved);

    // Increment refs on new materials FIRST so shared objects stay alive.
    for (let i = 0; i < newBound.length; i++) {
      retainRef(newBound[i]);
    }

    if (rec.body && rec.body.mesh) {
      rec.body.mesh.material = resolved;
    }
    rec.boundMaterials = newBound;
    rec.lastResolved = resolved;
    return oldBound;
  }

  /**
   * Dispose any intermediate materials that are not actively referenced.
   * @param {any[]} intermediates
   */
  function flushIntermediates(intermediates) {
    for (let i = 0; i < intermediates.length; i++) {
      const m = intermediates[i];
      if ((refCounts.get(m) || 0) === 0) {
        disposeMaterialSafe(m);
      }
    }
  }

  /**
   * Resolve a single body deterministically from L0..L5 + active clippingPlanes.
   * Disposes obsolete pipeline-owned transient materials strictly AFTER assignment.
   * @param {any} bodyOrId
   * @returns {any}
   */
  function resolveBody(bodyOrId) {
    let rec = findRecord(bodyOrId);
    if (!rec && bodyOrId && typeof bodyOrId === 'object') {
      rec = registerBody(bodyOrId);
    }
    if (!rec) return null;

    const { resolved, intermediates } = computeResolvedForRecord(rec);
    const oldBound = commitResolved(rec, resolved);
    releaseList(oldBound);
    flushIntermediates(intermediates);
    return resolved;
  }

  /**
   * Resolve every registered (and externally provided) body atomically.
   * All body.mesh.material references are updated BEFORE any obsolete material is disposed.
   */
  function resolveAll() {
    syncExternalBodies();
    /** @type {any[]} */
    const deferredRelease = [];
    /** @type {any[]} */
    const deferredIntermediates = [];

    for (const rec of allRecords) {
      const { resolved, intermediates } = computeResolvedForRecord(rec);
      const oldBound = commitResolved(rec, resolved);
      for (let i = 0; i < oldBound.length; i++) {
        deferredRelease.push(oldBound[i]);
      }
      for (let i = 0; i < intermediates.length; i++) {
        deferredIntermediates.push(intermediates[i]);
      }
    }

    releaseList(deferredRelease);
    flushIntermediates(deferredIntermediates);
  }

  /**
   * Track whether L5 analysis is currently active over all non-bypassed records.
   */
  function isAnalysisLayerActive() {
    return !(captureBypass && captureBypass.active) && Boolean(analysisKind && typeof analysisProvider === 'function');
  }

  /**
   * Set or clear an L1 appearance override for a bodyId (or '*' / 'global' for all bodies).
   * @param {string | number | any} bodyId
   * @param {AppearanceOverride | null} override
   */
  function setAppearanceOverride(bodyId, override) {
    const key = normalizeBodyKey(bodyId);
    if (key === '*' || key === 'global') {
      globalAppearance = hasOverrideProperties(override) ? { ...override } : null;
      if (!isAnalysisLayerActive()) resolveAll();
      triggerRender();
      return;
    }
    if (!key) return;
    if (hasOverrideProperties(override)) {
      appearanceOverrides.set(key, { ...override });
    } else {
      appearanceOverrides.delete(key);
    }
    if (!isAnalysisLayerActive()) {
      const rec = recordsById.get(key);
      if (rec) resolveBody(rec.body);
    }
    triggerRender();
  }

  /**
   * Reset a single body's L1 appearance override (or global override when '*' / 'global').
   * Preserves L0 native opacity/transparency/color.
   * @param {string | number | any} bodyId
   */
  function resetAppearanceOverride(bodyId) {
    setAppearanceOverride(bodyId, null);
  }

  /**
   * Reset all global and per-body L1 appearance overrides.
   */
  function resetAllAppearanceOverrides() {
    globalAppearance = null;
    appearanceOverrides.clear();
    resolveAll();
    triggerRender();
  }

  /**
   * Set or clear the L2 RealView PBR material provider.
   * Disposes old L2 materials strictly after bodies resolve to their new live material.
   * @param {((body: any, effectiveL1Mat: any, slotIndex?: number) => any) | null} fn
   */
  function setRealViewProvider(fn) {
    realViewProvider = typeof fn === 'function' ? fn : null;
    if (captureBypass && captureBypass.active) {
      captureBypass.prevRealViewProvider = realViewProvider;
      return;
    }
    if (!isAnalysisLayerActive()) {
      resolveAll();
    }
    triggerRender();
  }

  /**
   * Set or clear L3 ghost state for a single body without mutating shared L4/L5 singletons.
   * @param {string | number | any} bodyId
   * @param {boolean} isGhosted
   */
  function setGhostState(bodyId, isGhosted) {
    const key = normalizeBodyKey(bodyId);
    if (!key) return;
    if (isGhosted) {
      ghostedBodyIds.add(key);
    } else {
      ghostedBodyIds.delete(key);
    }
    if (!isAnalysisLayerActive()) {
      const rec = recordsById.get(key);
      if (rec) resolveBody(rec.body);
    }
    triggerRender();
  }

  /**
   * Set or clear the L4 display mode provider.
   * Updating L4 while L5 Analysis is active updates the underneath state cleanly.
   * @param {DisplayModeName | null} mode
   * @param {((body: any, resolvedMat: any, slotIndex?: number) => any) | null} [providerFn]
   */
  function setDisplayModeProvider(mode, providerFn = null) {
    if (!mode || mode === 'shaded_edges' || mode === 'shaded') {
      displayMode = mode === 'shaded' ? 'shaded' : 'shaded_edges';
      displayModeProvider = typeof providerFn === 'function' ? providerFn : null;
    } else if (typeof providerFn === 'function') {
      displayMode = mode;
      displayModeProvider = providerFn;
    } else if (mode === 'wireframe') {
      displayMode = 'wireframe';
      displayModeProvider = null;
    } else if (mode === displayMode) {
      displayMode = 'shaded_edges';
      displayModeProvider = null;
    }
    if (!isAnalysisLayerActive()) {
      resolveAll();
    }
    triggerRender();
  }

  /**
   * Set or clear the L5 analysis heatmap provider atomically.
   * Disposes old L5 materials strictly after bodies resolve to their new live material.
   * @param {AnalysisKind | null} kind
   * @param {((body: any, l0Snapshot: BodyMaterialSnapshot) => any) | null} [providerFn]
   */
  function setAnalysisProvider(kind, providerFn = null) {
    if (!kind || typeof providerFn !== 'function') {
      analysisKind = null;
      analysisProvider = null;
    } else {
      analysisKind = kind;
      analysisProvider = providerFn;
    }
    resolveAll();
    triggerRender();
  }

  /**
   * Apply local clippingPlanes across all active and future resolved materials.
   * Does not mutate renderer.clippingPlanes.
   * @param {any[] | null | undefined} planes
   */
  function setClippingPlanes(planes) {
    const nextActive = Array.isArray(planes) && planes.length > 0 ? planes : null;
    const wasActive = activeClippingPlanes !== null;
    const nowActive = nextActive !== null;
    activeClippingPlanes = nextActive;

    if (wasActive !== nowActive) {
      resolveAll();
      triggerRender();
      return;
    }

    if (nowActive) {
      for (const rec of allRecords) {
        const list = rec.boundMaterials;
        for (let i = 0; i < list.length; i++) {
          const mat = list[i];
          if (mat && typeof mat === 'object' && !isBaseMaterial(mat) && Object.isExtensible(mat)) {
            mat.clippingPlanes = activeClippingPlanes;
          }
        }
      }
      triggerRender();
    }
  }

  /**
   * Resolve a clean L0+L1 material descriptor for GLB export, completely immune
   * to RealView, Ghost, Display Mode, and Analysis Heatmap layers.
   * @param {any} bodyOrId
   * @returns {ExportMaterialDescriptor}
   */
  function resolveExportMaterial(bodyOrId) {
    let rec = findRecord(bodyOrId);
    if (!rec && bodyOrId && typeof bodyOrId === 'object') {
      rec = registerBody(bodyOrId);
    }
    if (!rec) {
      return {
        colorHex: DEFAULT_FALLBACK_HEX,
        opacity: 1,
        transparent: false,
        metalness: 0,
        roughness: 0.5,
        hasVertexColors: false,
        material: null
      };
    }

    const slot = rec.l0.slots[0] || snapshotSlot(null);
    const bodyOv = appearanceOverrides.get(rec.key) || null;
    const mergedOv = mergeAppearance(globalAppearance, bodyOv);

    const exportMat = mergedOv
      ? buildL1Slot(slot, mergedOv, true).mat
      : slot.baseMaterial;

    const colorHex = mergedOv && (mergedOv.colorHex !== undefined || mergedOv.color !== undefined)
      ? (colorToHexString(mergedOv.colorHex !== undefined ? mergedOv.colorHex : mergedOv.color) || DEFAULT_FALLBACK_HEX)
      : (slot.originalColorHex || DEFAULT_FALLBACK_HEX);

    const opacity = mergedOv && typeof mergedOv.opacity === 'number' && Number.isFinite(mergedOv.opacity)
      ? clamp01(mergedOv.opacity)
      : slot.originalOpacity;

    const transparent = mergedOv && typeof mergedOv.transparent === 'boolean'
      ? mergedOv.transparent
      : (mergedOv && typeof mergedOv.opacity === 'number' && Number.isFinite(mergedOv.opacity)
        ? opacity < 0.999
        : slot.originalTransparent);

    const metalness = mergedOv && typeof mergedOv.metalness === 'number' && Number.isFinite(mergedOv.metalness)
      ? clamp01(mergedOv.metalness)
      : (slot.originalMetalness !== null ? slot.originalMetalness : 0);

    const roughness = mergedOv && typeof mergedOv.roughness === 'number' && Number.isFinite(mergedOv.roughness)
      ? clamp01(mergedOv.roughness)
      : (slot.originalRoughness !== null ? slot.originalRoughness : 0.5);

    return {
      colorHex,
      opacity,
      transparent,
      metalness,
      roughness,
      hasVertexColors: slot.originalHasVertexColors,
      material: exportMat
    };
  }

  /**
   * Temporarily bypass L4 Display Mode and L5 Analysis Heatmap layers for capture.
   * Retains currently bound L4/L5 materials so restore() brings them back without
   * spurious disposal. Returns an idempotent restore() callback.
   * @param {{ forceRealView?: boolean, realViewProvider?: ((body: any, effectiveL1Mat: any, slotIndex?: number) => any) | null }} [opts]
   * @returns {() => void}
   */
  function resolveCaptureOverride(opts = {}) {
    const { forceRealView = false, realViewProvider: captureRvProvider = null } = opts || {};

    const prevBypass = captureBypass;
    const prevRv = realViewProvider;
    /** @type {any[]} */
    const retained = [];

    // Retain currently bound L4/L5 materials so they survive the temporary capture resolve.
    if (analysisProvider || displayModeProvider) {
      for (const rec of allRecords) {
        for (let i = 0; i < rec.boundMaterials.length; i++) {
          const m = rec.boundMaterials[i];
          if (m && typeof m === 'object' && !isBaseMaterial(m)) {
            retainRef(m);
            retained.push(m);
          }
        }
      }
    }

    captureBypass = {
      active: true,
      forceRealView: Boolean(forceRealView),
      prevRealViewProvider: prevRv,
      retained
    };

    if (forceRealView && typeof captureRvProvider === 'function') {
      realViewProvider = captureRvProvider;
    }

    resolveAll();
    triggerRender();

    let restored = false;
    return function restore() {
      if (restored) return;
      restored = true;
      const toRelease = captureBypass ? captureBypass.retained : retained;
      if (forceRealView && typeof captureRvProvider === 'function') {
        realViewProvider = prevRv;
      }
      captureBypass = prevBypass;
      resolveAll();
      releaseList(toRelease);
      triggerRender();
    };
  }

  /**
   * Unregister all bodies and dispose all pipeline-owned transient materials.
   * Caller-owned L0 base materials are preserved unless disposeBase is true.
   * @param {{ disposeBase?: boolean }} [opts]
   */
  function unregisterAll(opts = {}) {
    const { disposeBase = false } = opts || {};

    // Restore L0 references before disposing transients.
    if (!disposeBase) {
      for (const rec of allRecords) {
        if (rec.body && rec.body.mesh) {
          rec.body.mesh.material = rec.l0.baseMaterial;
        }
      }
    }

    if (captureBypass && captureBypass.retained.length > 0) {
      releaseList(captureBypass.retained);
      captureBypass.retained = [];
    }
    captureBypass = null;

    const toDispose = Array.from(pipelineOwned);
    pipelineOwned.clear();
    refCounts.clear();

    for (let i = 0; i < toDispose.length; i++) {
      disposeMaterialSafe(toDispose[i], false);
    }

    if (disposeBase) {
      for (const baseMat of baseMaterials) {
        disposeMaterialSafe(baseMat, true);
      }
    }

    baseMaterials.clear();
    allRecords.clear();
    recordsById.clear();
    globalAppearance = null;
    appearanceOverrides.clear();
    ghostedBodyIds.clear();
    realViewProvider = null;
    displayMode = 'shaded_edges';
    displayModeProvider = null;
    analysisKind = null;
    analysisProvider = null;
    activeClippingPlanes = null;
  }

  return {
    registerBody,
    unregisterAll,
    setAppearanceOverride,
    resetAppearanceOverride,
    resetAllAppearanceOverrides,
    setRealViewProvider,
    setGhostState,
    setDisplayModeProvider,
    setAnalysisProvider,
    setClippingPlanes,
    resolveBody,
    resolveAll,
    resolveExportMaterial,
    resolveCaptureOverride
  };
}
