/**
 * QuickLook CAD Studio v4 - Off-Thread Blueprint HLR & SVG Worker (ESM -> IIFE)
 * Thin wrapper around shared `../core/blueprintCore.js` with per-model MeshBVH caching.
 * Bundled as IIFE by esbuild into `Assets/dist/workers/blueprintWorker.js`.
 */

import * as THREE from 'three';
import {
  assembleBlueprintDocument,
  getOrBuildMeshBVH
} from '../core/blueprintCore.js';

/**
 * @typedef {Object} CachedBlueprintModel
 * @property {string} modelKey
 * @property {THREE.BufferGeometry[]} geoms
 * @property {Array<{ mesh: THREE.Mesh, bvh: any, invMatrixWorld: THREE.Matrix4 }>} bodyContexts
 */

/** @type {CachedBlueprintModel|null} */
let cachedModel = null;
let bvhBuildCount = 0;
let bvhCacheHitCount = 0;

export function clearBlueprintWorkerCache() {
  if (cachedModel) {
    for (let i = 0; i < cachedModel.geoms.length; i++) {
      cachedModel.geoms[i].dispose();
    }
    cachedModel = null;
  }
}

export function getBlueprintWorkerCacheStats() {
  return {
    cachedModelKey: cachedModel ? cachedModel.modelKey : null,
    bodyCount: cachedModel ? cachedModel.bodyContexts.length : 0,
    bvhBuildCount,
    bvhCacheHitCount
  };
}

/**
 * Build and cache meshes + BVHs from serialized bodies.
 * @param {string} modelKey
 * @param {any[]} bodies
 */
function buildAndCacheBodies(modelKey, bodies) {
  clearBlueprintWorkerCache();
  /** @type {THREE.BufferGeometry[]} */
  const geoms = [];
  /** @type {Array<{ mesh: THREE.Mesh, bvh: any, invMatrixWorld: THREE.Matrix4 }>} */
  const bodyContexts = [];

  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i];
    if (!b || !b.positions || b.positions.length < 9) continue;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
    if (b.indices && b.indices.length >= 3) {
      geom.setIndex(new THREE.BufferAttribute(b.indices, 1));
    }
    geoms.push(geom);

    const mesh = new THREE.Mesh(geom);
    if (b.matrixWorld && b.matrixWorld.length === 16) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.fromArray(b.matrixWorld);
      mesh.matrixWorld.fromArray(b.matrixWorld);
    } else {
      mesh.updateMatrixWorld(true);
    }

    const bvh = getOrBuildMeshBVH(geom);
    bvhBuildCount++;
    bodyContexts.push({
      mesh,
      bvh,
      invMatrixWorld: new THREE.Matrix4().copy(mesh.matrixWorld).invert()
    });
  }

  cachedModel = { modelKey, geoms, bodyContexts };
  return cachedModel;
}

/**
 * Update world matrices on cached bodies without rebuilding geometries or BVHs.
 * @param {number[][]} matrices
 */
function updateCachedMatrices(matrices) {
  if (!cachedModel || !Array.isArray(matrices)) return;
  const ctxs = cachedModel.bodyContexts;
  const count = Math.min(ctxs.length, matrices.length);
  for (let i = 0; i < count; i++) {
    const mArr = matrices[i];
    if (mArr && mArr.length === 16) {
      ctxs[i].mesh.matrixAutoUpdate = false;
      ctxs[i].mesh.matrix.fromArray(mArr);
      ctxs[i].mesh.matrixWorld.fromArray(mArr);
      ctxs[i].invMatrixWorld.copy(ctxs[i].mesh.matrixWorld).invert();
    }
  }
}

/**
 * Process a blueprint worker message synchronously (usable in both Worker and Node tests).
 * @param {any} msg
 */
export function handleBlueprintMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;

  if (msg.type === 'CLEAR_CACHE') {
    clearBlueprintWorkerCache();
    return { id: msg.id, ok: true, cleared: true };
  }

  if (msg.type !== 'GENERATE_BLUEPRINT') return null;

  const payload = msg.payload || {};
  const modelKey = typeof payload.modelKey === 'string' && payload.modelKey
    ? payload.modelKey
    : null;

  try {
    let ctxs = null;
    if (modelKey && cachedModel && cachedModel.modelKey === modelKey) {
      bvhCacheHitCount++;
      if (Array.isArray(payload.bodyMatrices)) {
        updateCachedMatrices(payload.bodyMatrices);
      }
      ctxs = cachedModel.bodyContexts;
    } else if (Array.isArray(payload.bodies) && payload.bodies.length > 0) {
      const effectiveKey = modelKey || `anon_${Date.now()}_${Math.random()}`;
      const built = buildAndCacheBodies(effectiveKey, payload.bodies);
      ctxs = built.bodyContexts;
    }

    if (!ctxs || ctxs.length === 0) {
      return { id: msg.id, ok: true, svg: null, doc: null };
    }

    const result = assembleBlueprintDocument(ctxs, payload.meta || {});
    return {
      id: msg.id,
      ok: true,
      svg: result ? result.svg : null,
      doc: result ? result.doc : null
    };
  } catch (err) {
    return {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

// Register Web Worker handler when running in a WorkerGlobalScope
if (typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined') {
  self.onmessage = function (ev) {
    const res = handleBlueprintMessage(ev && ev.data);
    if (res) self.postMessage(res);
  };
}
