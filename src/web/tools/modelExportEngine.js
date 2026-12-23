/**
 * QuickLook CAD Studio v4 - 3D Model Format Conversion Exporter (Three.js 0.187.0 ESM)
 *
 * Wave 2B upgrades over legacy modelExportEngine.js:
 * - Off-thread export (`.stl`, `.obj`, `.glb`) via `exportWorker.js` using Three.js r187 JSM exporters,
 *   with clean in-thread fallback when Web Workers are unavailable.
 * - Always operates on the explicitly passed `modelGroup` (or `deps.getModelGroup()`), never an
 *   undefined global `cadGroup`.
 * - Clones clean original PBR materials before serialization so transient ghost, draft, overhang,
 *   collision, or selection shaders are NEVER exported into `.glb`.
 * - Uses shared `flipGeometryWinding` from `../core/meshTopology.js` and `sanitizeFilename` from
 *   `../core/sanitize.js`.
 */

import * as THREE from 'three';
import { flipGeometryWinding } from '../core/meshTopology.js';
import { sanitizeFilename } from '../core/sanitize.js';
import { serializeThreeGroup } from '../workers/exportWorker.js';

const DEFAULT_EXPORT_COLOR = 0x94a3b8;

/**
 * Convert an ArrayBuffer to a base64 string cleanly in both Browser and Node.js.
 * @param {ArrayBuffer} buffer
 */
export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    return NodeBuffer.from(bytes).toString('base64');
  }
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    let str = '';
    for (let j = 0; j < sub.length; j++) str += String.fromCharCode(sub[j]);
    chunks.push(str);
  }
  return btoa(chunks.join(''));
}

/**
 * Detect whether a material is a transient shader/analysis/ghost/selection override
 * that must NEVER be exported into a `.glb` file.
 * @param {any} mat
 */
function isTransientOverrideMaterial(mat) {
  if (!mat) return true;
  if (mat.isShaderMaterial || mat.isRawShaderMaterial) return true;
  const ud = mat.userData || {};
  if (ud.isGhostOverride || ud.isSelectionOverride || ud.isAnalysisOverride || ud.isDisplayModeOverride) {
    return true;
  }
  return false;
}

/**
 * Extract a numeric RGB hex color from a number, string, or THREE.Color instance.
 * @param {any} val
 * @returns {number | null}
 */
function resolveColorInt(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val & 0xffffff;
  if (val && typeof val.isColor === 'boolean' && val.isColor && typeof val.getHex === 'function') {
    return val.getHex();
  }
  if (val && typeof val.getHex === 'function') {
    return val.getHex();
  }
  if (typeof val === 'string' && val.trim()) {
    try {
      return new THREE.Color(val.trim()).getHex();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Extract clean serializable PBR material descriptor for a mesh, resolving past any active
 * analysis/ghost/selection/display-mode override via `materialPipeline`, `getOriginalMaterial`,
 * or `mesh.userData`.
 * @param {THREE.Mesh} mesh
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @param {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 */
export function extractCleanMaterialDescriptor(mesh, getOriginalMaterial = null, materialPipeline = null) {
  const hasVertexColors = Boolean(mesh && mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.color);
  const pipelineDesc = (materialPipeline && typeof materialPipeline.resolveExportMaterial === 'function')
    ? materialPipeline.resolveExportMaterial((mesh && mesh.userData && mesh.userData.bodyRef) || mesh)
    : null;
  if (pipelineDesc && typeof pipelineDesc === 'object') {
    const pColor = resolveColorInt(pipelineDesc.colorHex);
    const pMat = pipelineDesc.material && !isTransientOverrideMaterial(pipelineDesc.material)
      ? pipelineDesc.material
      : null;
    const emissiveHex = (pMat && pMat.emissive && typeof pMat.emissive.getHex === 'function' && !mesh?.userData?.isSelected)
      ? pMat.emissive.getHex()
      : 0x000000;
    const opacity = typeof pipelineDesc.opacity === 'number' && Number.isFinite(pipelineDesc.opacity)
      ? Math.max(0, Math.min(1, pipelineDesc.opacity))
      : 1.0;
    return {
      color: pColor !== null ? pColor : DEFAULT_EXPORT_COLOR,
      metalness: typeof pipelineDesc.metalness === 'number' && Number.isFinite(pipelineDesc.metalness) ? pipelineDesc.metalness : 0.25,
      roughness: typeof pipelineDesc.roughness === 'number' && Number.isFinite(pipelineDesc.roughness) ? pipelineDesc.roughness : 0.45,
      opacity,
      transparent: Boolean(pipelineDesc.transparent) && opacity < 0.999,
      doubleSide: Boolean(pMat && pMat.side === THREE.DoubleSide),
      emissive: emissiveHex,
      vertexColors: Boolean(pipelineDesc.hasVertexColors && hasVertexColors)
    };
  }

  const rawFromStack = typeof getOriginalMaterial === 'function' ? getOriginalMaterial(mesh) : null;
  const rawFromUserData = mesh && mesh.userData ? mesh.userData.originalMaterial : null;
  let candidate = rawFromStack || rawFromUserData || (mesh ? mesh.material : null);
  if (Array.isArray(candidate)) candidate = candidate[0] || null;

  const isGhostedMesh = Boolean(mesh && mesh.userData && (mesh.userData.isGhosted || mesh.userData.isGhost));

  if (!candidate || isTransientOverrideMaterial(candidate)) {
    const origColorInt = mesh && mesh.userData ? resolveColorInt(mesh.userData.originalColor) : null;
    const baseColorInt = mesh && mesh.userData ? resolveColorInt(mesh.userData.baseColor) : null;
    const fallbackColor = origColorInt !== null
      ? origColorInt
      : (baseColorInt !== null ? baseColorInt : DEFAULT_EXPORT_COLOR);
    return {
      color: fallbackColor,
      metalness: 0.25,
      roughness: 0.45,
      opacity: 1.0,
      transparent: false,
      doubleSide: false,
      emissive: 0x000000,
      vertexColors: hasVertexColors
    };
  }

  const colorHex = (candidate.color && typeof candidate.color.getHex === 'function')
    ? candidate.color.getHex()
    : DEFAULT_EXPORT_COLOR;
  const emissiveHex = (candidate.emissive && typeof candidate.emissive.getHex === 'function' && !mesh?.userData?.isSelected)
    ? candidate.emissive.getHex()
    : 0x000000;

  // Strip ghost opacity if the mesh was temporarily ghosted in-place
  const rawOpacity = typeof candidate.opacity === 'number' ? candidate.opacity : 1.0;
  const opacity = isGhostedMesh ? 1.0 : Math.max(0, Math.min(1, rawOpacity));
  const transparent = isGhostedMesh ? false : (Boolean(candidate.transparent) && opacity < 0.999);

  return {
    color: colorHex,
    metalness: typeof candidate.metalness === 'number' ? candidate.metalness : 0.25,
    roughness: typeof candidate.roughness === 'number' ? candidate.roughness : 0.45,
    opacity,
    transparent,
    doubleSide: candidate.side === THREE.DoubleSide,
    emissive: emissiveHex,
    vertexColors: Boolean(candidate.vertexColors && hasVertexColors)
  };
}

/**
 * Clone a clean, export-safe `THREE.MeshStandardMaterial` from a mesh's original material.
 * Never returns a ShaderMaterial, clippingPlanes, or ghost/selection/analysis overrides.
 * @param {THREE.Mesh} mesh
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @param {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 * @returns {THREE.MeshStandardMaterial}
 */
export function cloneCleanMaterial(mesh, getOriginalMaterial = null, materialPipeline = null) {
  const md = extractCleanMaterialDescriptor(mesh, getOriginalMaterial, materialPipeline);
  return new THREE.MeshStandardMaterial({
    color: md.color,
    metalness: md.metalness,
    roughness: md.roughness,
    opacity: md.opacity,
    transparent: md.transparent,
    side: md.doubleSide ? THREE.DoubleSide : THREE.FrontSide,
    emissive: md.emissive,
    vertexColors: md.vertexColors,
    clippingPlanes: []
  });
}

/**
 * Build a world-baked, clean-material export `THREE.Group` from `modelGroup`.
 * Caller MUST invoke `dispose()` on the returned wrapper after serialization.
 * @param {THREE.Object3D} modelGroup
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @param {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 */
export function buildCleanExportGroup(modelGroup, getOriginalMaterial = null, materialPipeline = null) {
  const exportGroup = new THREE.Group();
  exportGroup.name = (modelGroup && modelGroup.name) || 'CAD_Model';
  /** @type {THREE.BufferGeometry[]} */
  const geoms = [];
  /** @type {THREE.Material[]} */
  const mats = [];

  if (modelGroup) {
    if (typeof modelGroup.updateMatrixWorld === 'function') {
      modelGroup.updateMatrixWorld(true);
    }

    const traverseMeshes = (/** @type {any} */ node) => {
      if (!node || node.visible === false) return;
      if (node.name === 'solidworks_edges' || (node.userData && node.userData._isAnalysisOverlay)) return;

      if (node.isMesh && node.geometry && node.geometry.attributes && node.geometry.attributes.position) {
        const geom = node.geometry.clone();
        if (node.matrixWorld) {
          geom.applyMatrix4(node.matrixWorld);
          if (typeof node.matrixWorld.determinant === 'function' && node.matrixWorld.determinant() < 0) {
            flipGeometryWinding(geom);
          }
        }
        geoms.push(geom);

        const cleanMat = cloneCleanMaterial(node, getOriginalMaterial, materialPipeline);
        mats.push(cleanMat);

        const cloneMesh = new THREE.Mesh(geom, cleanMat);
        cloneMesh.name = node.name || 'Body';
        exportGroup.add(cloneMesh);
      }
      if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
          traverseMeshes(node.children[i]);
        }
      }
    };

    traverseMeshes(modelGroup);
  }

  return {
    group: exportGroup,
    dispose() {
      for (let i = 0; i < geoms.length; i++) geoms[i].dispose();
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
    }
  };
}

/**
 * Serialize `modelGroup` into transferable buffers for `exportWorker.js`.
 * @param {THREE.Object3D} modelGroup
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @param {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 */
function buildWorkerTransferPayload(modelGroup, getOriginalMaterial = null, materialPipeline = null) {
  const meshes = [];
  /** @type {Transferable[]} */
  const transferables = [];

  if (modelGroup && typeof modelGroup.updateMatrixWorld === 'function') {
    modelGroup.updateMatrixWorld(true);
  }

  const traverseMeshes = (/** @type {any} */ node) => {
    if (!node || node.visible === false) return;
    if (node.name === 'solidworks_edges' || (node.userData && node.userData._isAnalysisOverlay)) return;

    if (node.isMesh && node.geometry && node.geometry.attributes && node.geometry.attributes.position) {
      const geom = node.geometry.clone();
      try {
        if (node.matrixWorld) {
          geom.applyMatrix4(node.matrixWorld);
          if (typeof node.matrixWorld.determinant === 'function' && node.matrixWorld.determinant() < 0) {
            flipGeometryWinding(geom);
          }
        }

        const posAttr = geom.attributes.position;
        const positions = new Float32Array(posAttr.array.length);
        positions.set(posAttr.array);
        transferables.push(positions.buffer);

        let normals = null;
        if (geom.attributes.normal && geom.attributes.normal.array) {
          normals = new Float32Array(geom.attributes.normal.array.length);
          normals.set(geom.attributes.normal.array);
          transferables.push(normals.buffer);
        }

        let uvs = null;
        if (geom.attributes.uv && geom.attributes.uv.array) {
          uvs = new Float32Array(geom.attributes.uv.array.length);
          uvs.set(geom.attributes.uv.array);
          transferables.push(uvs.buffer);
        }

        let colors = null;
        if (geom.attributes.color && geom.attributes.color.array) {
          colors = new Float32Array(geom.attributes.color.array.length);
          colors.set(geom.attributes.color.array);
          transferables.push(colors.buffer);
        }

        let indices = null;
        if (geom.index && geom.index.array) {
          indices = new Uint32Array(geom.index.array.length);
          indices.set(geom.index.array);
          transferables.push(indices.buffer);
        }

        meshes.push({
          name: node.name || 'Body',
          positions,
          normals,
          uvs,
          colors,
          indices,
          material: extractCleanMaterialDescriptor(node, getOriginalMaterial, materialPipeline)
        });
      } finally {
        geom.dispose();
      }
    }

    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i++) {
        traverseMeshes(node.children[i]);
      }
    }
  };

  if (modelGroup) traverseMeshes(modelGroup);

  return {
    payload: { name: (modelGroup && modelGroup.name) || 'CAD_Model', meshes },
    transferables
  };
}

/**
 * Direct in-thread serialization fallback (also used in Node.js tests).
 * @param {'stl'|'obj'|'glb'|string} format
 * @param {THREE.Object3D} modelGroup
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @param {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 */
export async function serializeModelDirect(format, modelGroup, getOriginalMaterial = null, materialPipeline = null) {
  const built = buildCleanExportGroup(modelGroup, getOriginalMaterial, materialPipeline);
  try {
    const res = await serializeThreeGroup(format, built.group);
    return {
      format: res.format,
      mimeType: res.mimeType,
      buffer: res.buffer,
      base64: arrayBufferToBase64(res.buffer),
      byteLength: res.byteLength
    };
  } finally {
    built.dispose();
  }
}

/**
 * @typedef {Object} ModelExportEngineDeps
 * @property {THREE.Object3D|null} [modelGroup]
 * @property {() => THREE.Object3D|null} [getModelGroup]
 * @property {(mesh: THREE.Mesh) => any} [getOriginalMaterial]
 * @property {{ resolveExportMaterial?: (bodyOrMesh: any) => any } | null} [materialPipeline]
 * @property {() => any[]} [getModelBodies]
 * @property {() => number} [getExplodePercent]
 * @property {() => boolean} [isSectionActive]
 * @property {string} [workerUrl]
 * @property {(payload: any) => boolean | void} [postHostMessage]
 * @property {(msg: string) => void} [showToast]
 */

/**
 * Create an isolated 3D Model Export Engine instance.
 * @param {ModelExportEngineDeps} [deps]
 */
export function createModelExportEngine(deps = {}) {
  const workerUrl = deps.workerUrl || 'dist/workers/exportWorker.js';
  /** @type {Worker|null} */
  let exportWorker = null;
  let workerFailed = false;
  let reqCounter = 0;
  /** @type {Map<number, { resolve: Function, reject: Function }>} */
  const pendingRequests = new Map();

  function _resolveModelGroup(explicitGroup) {
    if (explicitGroup) return explicitGroup;
    if (typeof deps.getModelGroup === 'function') return deps.getModelGroup();
    return deps.modelGroup || null;
  }

  function _getExportWorker() {
    if (workerFailed || typeof Worker !== 'function') return null;
    if (exportWorker) return exportWorker;
    try {
      exportWorker = new Worker(workerUrl);
      exportWorker.onmessage = function (ev) {
        const msg = ev && ev.data;
        if (!msg || typeof msg.id !== 'number') return;
        const pending = pendingRequests.get(msg.id);
        if (!pending) return;
        pendingRequests.delete(msg.id);
        if (msg.ok) pending.resolve(msg);
        else pending.reject(new Error(msg.error || 'Export worker failed'));
      };
      exportWorker.onerror = function (err) {
        workerFailed = true;
        pendingRequests.forEach((p) => p.reject(err));
        pendingRequests.clear();
        if (exportWorker) { exportWorker.terminate(); exportWorker = null; }
      };
      return exportWorker;
    } catch (_) {
      workerFailed = true;
      return null;
    }
  }

  /**
   * Temporarily restore bodies to homePosition so exports use unexploded CAD coordinates.
   * @template T
   * @param {boolean} exportExploded
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function _withExportTransforms(exportExploded, fn) {
    const bodies = typeof deps.getModelBodies === 'function' ? (deps.getModelBodies() || []) : [];
    const explodePct = typeof deps.getExplodePercent === 'function' ? (Number(deps.getExplodePercent()) || 0) : 0;
    /** @type {Array<{ mesh: THREE.Mesh, pos: THREE.Vector3 }>} */
    const saved = [];

    if (!exportExploded && explodePct > 0 && bodies.length > 0) {
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (!b || !b.mesh) continue;
        if (b.homePosition && typeof b.homePosition.x === 'number') {
          saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
          b.mesh.position.copy(b.homePosition);
          b.mesh.updateMatrixWorld?.(true);
        }
      }
    }

    try {
      return await fn();
    } finally {
      for (let i = 0; i < saved.length; i++) {
        saved[i].mesh.position.copy(saved[i].pos);
        saved[i].mesh.updateMatrixWorld?.(true);
      }
    }
  }

  /**
   * Count visible/hidden bodies in the export group for informative user feedback.
   * @param {THREE.Object3D} targetGroup
   */
  function _countExportBodies(targetGroup) {
    let visible = 0;
    let hidden = 0;
    const bodies = typeof deps.getModelBodies === 'function' ? (deps.getModelBodies() || []) : [];
    if (bodies.length > 0) {
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (!b) continue;
        if (b.isHidden || b.mesh?.visible === false) hidden++;
        else visible++;
      }
      return { visible, hidden };
    }
    const walk = (/** @type {any} */ node) => {
      if (!node) return;
      if (node.name === 'solidworks_edges' || (node.userData && node.userData._isAnalysisOverlay)) return;
      if (node.isMesh) {
        if (node.visible === false) hidden++;
        else visible++;
      }
      if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) walk(node.children[i]);
      }
    };
    walk(targetGroup);
    return { visible, hidden };
  }

  /**
   * Serialize `modelGroup` to `.stl`, `.obj`, or `.glb` (off-thread via worker with in-thread fallback).
   * @param {'stl'|'obj'|'glb'|string} format
   * @param {THREE.Object3D|null} [sourceGroup]
   * @param {{ exportExploded?: boolean }} [opts]
   */
  async function serializeModel(format, sourceGroup = null, opts = {}) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const targetGroup = _resolveModelGroup(sourceGroup);
    if (!targetGroup) {
      throw new Error('No modelGroup provided to export');
    }

    const materialPipeline = deps.materialPipeline || null;
    return _withExportTransforms(Boolean(opts?.exportExploded), async () => {
      const worker = _getExportWorker();
      if (worker) {
        try {
          const { payload, transferables } = buildWorkerTransferPayload(targetGroup, deps.getOriginalMaterial || null, materialPipeline);
          if (payload.meshes.length === 0) {
            throw new Error('No visible 3D mesh geometry to export');
          }
          const msg = await new Promise((resolve, reject) => {
            const id = ++reqCounter;
            pendingRequests.set(id, { resolve, reject });
            worker.postMessage({ type: 'EXPORT_MODEL', id, format: fmt, payload }, transferables);
          });
          return {
            format: msg.format,
            mimeType: msg.mimeType,
            buffer: msg.buffer,
            base64: arrayBufferToBase64(msg.buffer),
            byteLength: msg.byteLength
          };
        } catch (_) {
          // Clean fallback to in-thread serialization if worker fails
        }
      }

      return serializeModelDirect(fmt, targetGroup, deps.getOriginalMaterial || null, materialPipeline);
    });
  }

  /**
   * Serialize and dispatch exported 3D model over WebView2 IPC or browser download.
   * @param {'stl'|'obj'|'glb'|string} format
   * @param {string} [baseName]
   * @param {THREE.Object3D|null} [sourceGroup]
   * @param {{ exportExploded?: boolean }} [opts]
   */
  async function exportCurrentModel(format, baseName = 'CAD_Model', sourceGroup = null, opts = {}) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const cleanBase = sanitizeFilename(String(baseName || 'CAD_Model').replace(/\.[^.]+$/, ''), 'CAD_Model');
    const defaultName = `${cleanBase}.${fmt}`;
    const targetGroup = _resolveModelGroup(sourceGroup);
    if (!targetGroup) {
      throw new Error('No modelGroup provided to export');
    }

    const exportExploded = Boolean(opts?.exportExploded);
    const explodePct = typeof deps.getExplodePercent === 'function' ? (Number(deps.getExplodePercent()) || 0) : 0;
    const sectionActive = typeof deps.isSectionActive === 'function' ? Boolean(deps.isSectionActive()) : false;
    const counts = _countExportBodies(targetGroup);

    const serialized = await serializeModel(fmt, targetGroup, { exportExploded });
    const ipcPayload = {
      type: 'EXPORT_MODEL',
      action: 'EXPORT_MODEL',
      format: serialized.format,
      data: `data:${serialized.mimeType};base64,${serialized.base64}`,
      defaultName
    };

    /** @type {string[]} */
    const notes = [];
    if (!exportExploded && explodePct > 0) notes.push('unexploded CAD coordinates');
    if (sectionActive) notes.push('section cut ignored');
    const summaryMsg = (counts.hidden > 0 || notes.length > 0)
      ? `Exported ${counts.visible} visible ${counts.visible === 1 ? 'body' : 'bodies'}${notes.length ? ` (${notes.join(', ')})` : ''}`
      : `Exported ${defaultName}`;

    if (typeof deps.postHostMessage === 'function' && deps.postHostMessage(ipcPayload) === true) {
      if (typeof deps.showToast === 'function' && (counts.hidden > 0 || notes.length > 0)) {
        deps.showToast(summaryMsg);
      }
      return serialized;
    }

    const win = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
    if (win && win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(ipcPayload);
      if (typeof deps.showToast === 'function' && (counts.hidden > 0 || notes.length > 0)) {
        deps.showToast(summaryMsg);
      }
      return serialized;
    }

    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && document.body) {
      const blob = new Blob([serialized.buffer], { type: serialized.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    if (typeof deps.showToast === 'function') {
      deps.showToast(summaryMsg);
    }
    return serialized;
  }

  function dispose() {
    if (exportWorker) {
      exportWorker.terminate();
      exportWorker = null;
    }
    pendingRequests.clear();
  }

  return {
    serializeModel,
    exportCurrentModel,
    cloneCleanMaterial: (/** @type {THREE.Mesh} */ mesh) => cloneCleanMaterial(mesh, deps.getOriginalMaterial || null, deps.materialPipeline || null),
    flipGeometryWinding,
    dispose
  };
}
