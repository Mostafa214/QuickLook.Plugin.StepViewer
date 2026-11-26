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
 * Extract clean serializable PBR material descriptor for a mesh, resolving past any active
 * analysis/ghost/selection/display-mode override via `getOriginalMaterial` or `mesh.userData`.
 * @param {THREE.Mesh} mesh
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 */
export function extractCleanMaterialDescriptor(mesh, getOriginalMaterial = null) {
  const rawFromStack = typeof getOriginalMaterial === 'function' ? getOriginalMaterial(mesh) : null;
  const rawFromUserData = mesh && mesh.userData ? mesh.userData.originalMaterial : null;
  let candidate = rawFromStack || rawFromUserData || (mesh ? mesh.material : null);
  if (Array.isArray(candidate)) candidate = candidate[0] || null;

  const isGhostedMesh = Boolean(mesh && mesh.userData && (mesh.userData.isGhosted || mesh.userData.isGhost));

  if (!candidate || isTransientOverrideMaterial(candidate)) {
    const fallbackColor = (mesh && mesh.userData && typeof mesh.userData.originalColor === 'number')
      ? mesh.userData.originalColor
      : (mesh && mesh.userData && typeof mesh.userData.baseColor === 'number'
        ? mesh.userData.baseColor
        : DEFAULT_EXPORT_COLOR);
    return {
      color: fallbackColor,
      metalness: 0.25,
      roughness: 0.45,
      opacity: 1.0,
      transparent: false,
      doubleSide: false,
      emissive: 0x000000,
      vertexColors: Boolean(mesh && mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.color)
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
    vertexColors: Boolean(candidate.vertexColors && mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.color)
  };
}

/**
 * Clone a clean, export-safe `THREE.MeshStandardMaterial` from a mesh's original material.
 * Never returns a ShaderMaterial, clippingPlanes, or ghost/selection/analysis overrides.
 * @param {THREE.Mesh} mesh
 * @param {((mesh: THREE.Mesh) => any)|null} [getOriginalMaterial]
 * @returns {THREE.MeshStandardMaterial}
 */
export function cloneCleanMaterial(mesh, getOriginalMaterial = null) {
  const md = extractCleanMaterialDescriptor(mesh, getOriginalMaterial);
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
 */
export function buildCleanExportGroup(modelGroup, getOriginalMaterial = null) {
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

        const cleanMat = cloneCleanMaterial(node, getOriginalMaterial);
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
 */
function buildWorkerTransferPayload(modelGroup, getOriginalMaterial = null) {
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
          material: extractCleanMaterialDescriptor(node, getOriginalMaterial)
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
 */
export async function serializeModelDirect(format, modelGroup, getOriginalMaterial = null) {
  const built = buildCleanExportGroup(modelGroup, getOriginalMaterial);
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
 * @property {string} [workerUrl]
 * @property {(payload: any) => void} [postHostMessage]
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
   * Serialize `modelGroup` to `.stl`, `.obj`, or `.glb` (off-thread via worker with in-thread fallback).
   * @param {'stl'|'obj'|'glb'|string} format
   * @param {THREE.Object3D|null} [sourceGroup]
   */
  async function serializeModel(format, sourceGroup = null) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const targetGroup = _resolveModelGroup(sourceGroup);
    if (!targetGroup) {
      throw new Error('No modelGroup provided to export');
    }

    const worker = _getExportWorker();
    if (worker) {
      try {
        const { payload, transferables } = buildWorkerTransferPayload(targetGroup, deps.getOriginalMaterial || null);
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

    return serializeModelDirect(fmt, targetGroup, deps.getOriginalMaterial || null);
  }

  /**
   * Serialize and dispatch exported 3D model over WebView2 IPC or browser download.
   * @param {'stl'|'obj'|'glb'|string} format
   * @param {string} [baseName]
   * @param {THREE.Object3D|null} [sourceGroup]
   */
  async function exportCurrentModel(format, baseName = 'CAD_Model', sourceGroup = null) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const cleanBase = sanitizeFilename(String(baseName || 'CAD_Model').replace(/\.[^.]+$/, ''), 'CAD_Model');
    const defaultName = `${cleanBase}.${fmt}`;

    const serialized = await serializeModel(fmt, sourceGroup);
    const ipcPayload = {
      type: 'EXPORT_MODEL',
      action: 'EXPORT_MODEL',
      format: serialized.format,
      data: `data:${serialized.mimeType};base64,${serialized.base64}`,
      defaultName
    };

    if (typeof deps.postHostMessage === 'function') {
      deps.postHostMessage(ipcPayload);
      return serialized;
    }

    const win = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
    if (win && win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(ipcPayload);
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
      deps.showToast(`Exported ${defaultName}`);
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
    cloneCleanMaterial: (/** @type {THREE.Mesh} */ mesh) => cloneCleanMaterial(mesh, deps.getOriginalMaterial || null),
    flipGeometryWinding,
    dispose
  };
}
