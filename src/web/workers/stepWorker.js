/**
 * Web Worker for Non-blocking Open CASCADE STEP / IGES / BREP B-Rep Tessellation (v4.0)
 * Bundled as IIFE by esbuild into `Assets/dist/workers/stepWorker.js`.
 *
 * v4.0 fixes:
 * - Resolves `../../occt-import-js.js` and `../../occt-import-js.wasm` relative to `Assets/dist/workers/`
 * - Reuses `../core/meshTopology.js` (`weldMeshVertices`, `buildEdgeTable`) for true `isClosedSolid`
 *   via `openBoundaryEdgeCount === 0`
 * - Fixes closed non-circle polygon loop closing edge (`loop[last] -> loop[0]`)
 * - Adds Newell planarity verification + `isHole` classification on circle detection
 * - Multi-vertex least-squares `detectFaceCylinder`, plus `'sphere'` and `'cone'` B-Rep classification
 */
import { weldMeshVertices, buildEdgeTable } from '../core/meshTopology.js';

/** @type {any} */
let occt = null;
/** @type {Promise<any>|null} */
let occtInitPromise = null;
const wasmInitTelemetry = { source: 'unknown', elapsedMs: 0 };

const WASM_CACHE_NAME = 'QuickLook_OcctWasmCache_v1';
const WASM_FILE = 'occt-import-js.wasm';
const OCCT_SCRIPT_FILE = 'occt-import-js.js';
const WASM_IDB_NAME = 'QuickLook_OcctWasmIDB';
const WASM_STORE_NAME = 'wasm_store';
const WASM_KEY = 'occt_wasm_binary_v1';

const ADAPTIVE_LARGE_BYTES = 25 * 1024 * 1024; // 25 MB
const ADAPTIVE_HUGE_BYTES = 75 * 1024 * 1024;  // 75 MB

/**
 * Resolve `Assets/occt-import-js.*` from `Assets/dist/workers/stepWorker.js` (`../../`).
 * @param {string} file
 */
export function resolveOcctAssetUrl(file) {
  const clean = String(file || '').replace(/^\/+/, '');
  if (typeof self !== 'undefined' && self.location && self.location.href) {
    try {
      return new URL('../../' + clean, self.location.href).href;
    } catch {
      return clean;
    }
  }
  return clean;
}

function openWasmIdb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(WASM_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(WASM_STORE_NAME)) {
        req.result.createObjectStore(WASM_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open WASM IndexedDB'));
  });
}

async function getWasmSource() {
  const wasmUrl = resolveOcctAssetUrl(WASM_FILE);
  let openedCache = null;

  if (typeof caches !== 'undefined') {
    try {
      openedCache = await caches.open(WASM_CACHE_NAME);
      const match = await openedCache.match(wasmUrl);
      if (match) return { type: 'cache_storage', response: match };
    } catch (err) {
      openedCache = null;
      console.warn('[STEP WASM] CacheStorage lookup failed, falling back:', err && err.message ? err.message : err);
    }
  }

  if (typeof indexedDB !== 'undefined') {
    /** @type {any} */
    let db = null;
    try {
      db = await openWasmIdb();
      const buf = await new Promise((resolve, reject) => {
        const tx = db.transaction(WASM_STORE_NAME, 'readonly');
        const req = tx.objectStore(WASM_STORE_NAME).get(WASM_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (buf && buf instanceof ArrayBuffer && buf.byteLength > 0) {
        return { type: 'indexeddb', buffer: buf };
      }
    } catch (err) {
      console.warn('[STEP WASM] IndexedDB lookup failed, falling back to network:', err && err.message ? err.message : err);
    } finally {
      if (db && typeof db.close === 'function') db.close();
    }
  }

  const resp = await fetch(wasmUrl);
  if (!resp || !resp.ok) {
    throw new Error('Failed to fetch OpenCASCADE WASM (' + (resp ? resp.status : 'no response') + ')');
  }

  if (openedCache) {
    try {
      await openedCache.put(wasmUrl, resp.clone());
      return { type: 'network_cached_to_cache', response: resp };
    } catch (err) {
      console.warn('[STEP WASM] CacheStorage put failed:', err && err.message ? err.message : err);
      return { type: 'network_direct', response: resp };
    }
  }

  if (typeof indexedDB !== 'undefined') {
    const fetchedBuf = await resp.arrayBuffer();
    /** @type {any} */
    let db = null;
    try {
      db = await openWasmIdb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(WASM_STORE_NAME, 'readwrite');
        tx.objectStore(WASM_STORE_NAME).put(fetchedBuf, WASM_KEY);
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      });
      return { type: 'network_cached_to_idb', buffer: fetchedBuf };
    } catch (err) {
      console.warn('[STEP WASM] IndexedDB store failed:', err && err.message ? err.message : err);
      return { type: 'network_direct_buffer', buffer: fetchedBuf };
    } finally {
      if (db && typeof db.close === 'function') db.close();
    }
  }

  return { type: 'network_direct', response: resp };
}

export function getOcct() {
  if (!occtInitPromise) {
    const g = /** @type {any} */ (typeof self !== 'undefined' ? self : globalThis);
    if (typeof g.importScripts === 'function') {
      g.importScripts(resolveOcctAssetUrl(OCCT_SCRIPT_FILE));
    }
    const startInitTime = Date.now();
    occtInitPromise = g.occtimportjs({
      locateFile: (/** @type {string} */ p) => resolveOcctAssetUrl(p),
      instantiateWasm(/** @type {any} */ imports, /** @type {Function} */ successCallback) {
        (async () => {
          try {
            const source = await getWasmSource();
            /** @type {any} */
            let result = null;

            if (source.response && typeof WebAssembly.instantiateStreaming === 'function') {
              const fallbackResponse = typeof source.response.clone === 'function'
                ? source.response.clone()
                : null;
              try {
                result = await WebAssembly.instantiateStreaming(source.response, imports);
                wasmInitTelemetry.source = source.type;
              } catch (streamErr) {
                console.warn('[STEP WASM] instantiateStreaming failed, falling back to ArrayBuffer:', streamErr && streamErr.message ? streamErr.message : streamErr);
                const respForBuf = fallbackResponse || source.response;
                const buf = await respForBuf.arrayBuffer();
                result = await WebAssembly.instantiate(buf, imports);
                wasmInitTelemetry.source = source.type + '_fallback_buffer';
              }
            } else if (source.buffer) {
              result = await WebAssembly.instantiate(source.buffer, imports);
              wasmInitTelemetry.source = source.type;
            } else if (source.response) {
              const buf = await source.response.arrayBuffer();
              result = await WebAssembly.instantiate(buf, imports);
              wasmInitTelemetry.source = source.type;
            }

            wasmInitTelemetry.elapsedMs = Date.now() - startInitTime;

            if (result && result.instance) {
              successCallback(result.instance, result.module);
            } else if (result && result.exports) {
              successCallback(result, null);
            } else {
              throw new Error('WebAssembly instantiation did not return instance');
            }
          } catch (err) {
            console.error('[STEP WASM] Instantiation error:', err);
            throw err;
          }
        })();
        return {};
      }
    }).then((/** @type {any} */ instance) => {
      occt = instance;
      return instance;
    });
  }
  return occtInitPromise;
}

/** @param {number} byteLength @param {any} userParams */
export function selectAdaptiveTessellationParams(byteLength, userParams) {
  if (userParams && typeof userParams === 'object') return userParams;
  if (typeof byteLength === 'number' && byteLength > ADAPTIVE_HUGE_BYTES) {
    return {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.008,
      angularDeflection: 0.85
    };
  }
  if (typeof byteLength === 'number' && byteLength > ADAPTIVE_LARGE_BYTES) {
    return {
      linearUnit: 'millimeter',
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.003,
      angularDeflection: 0.6
    };
  }
  return null;
}

/** @param {any} node @param {number} meshCount @param {Set<any>} [visited] */
function serializeAssemblyTree(node, meshCount, visited) {
  if (!node || typeof node !== 'object') return null;
  const seen = visited || new Set();
  if (seen.has(node)) return null;
  seen.add(node);

  const meshIndices = [];
  if (Array.isArray(node.meshes)) {
    for (let i = 0; i < node.meshes.length; i++) {
      const idx = node.meshes[i];
      if (typeof idx === 'number' && idx >= 0 && idx < meshCount) {
        meshIndices.push(idx);
      }
    }
  }

  const children = [];
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      const child = serializeAssemblyTree(node.children[i], meshCount, seen);
      if (child) children.push(child);
    }
  }

  return {
    name: (typeof node.name === 'string' && node.name.trim()) ? node.name.trim() : 'Assembly',
    meshes: meshIndices,
    children
  };
}

// ---------- Linear algebra helpers for analytic surface classification ----------

function eigenSymmetric3x3(a00, a01, a02, a11, a12, a22) {
  const A = [
    [a00, a01, a02],
    [a01, a11, a12],
    [a02, a12, a22]
  ];
  const V = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  for (let iter = 0; iter < 18; iter++) {
    let p = 0, q = 1;
    let maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) { maxOff = Math.abs(A[0][2]); p = 0; q = 2; }
    if (Math.abs(A[1][2]) > maxOff) { maxOff = Math.abs(A[1][2]); p = 1; q = 2; }
    if (maxOff < 1e-14) break;
    const app = A[p][p], aqq = A[q][q], apq = A[p][q];
    const tau = (aqq - app) / (2.0 * apq);
    const t = tau >= 0
      ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau))
      : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
    const c = 1.0 / Math.sqrt(1.0 + t * t);
    const s = t * c;
    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;
    for (let r = 0; r < 3; r++) {
      if (r !== p && r !== q) {
        const arp = A[r][p], arq = A[r][q];
        A[r][p] = c * arp - s * arq;
        A[p][r] = A[r][p];
        A[r][q] = s * arp + c * arq;
        A[q][r] = A[r][q];
      }
      const vrp = V[r][p], vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }
  const pairs = [
    { val: A[0][0], vec: [V[0][0], V[1][0], V[2][0]] },
    { val: A[1][1], vec: [V[0][1], V[1][1], V[2][1]] },
    { val: A[2][2], vec: [V[0][2], V[1][2], V[2][2]] }
  ];
  pairs.sort((x, y) => x.val - y.val);
  return pairs;
}

function solveLinear3x3(m00, m01, m02, m10, m11, m12, m20, m21, m22, b0, b1, b2) {
  const M = [
    [m00, m01, m02, b0],
    [m10, m11, m12, b1],
    [m20, m21, m22, b2]
  ];
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < 3; row++) {
      const v = Math.abs(M[row][col]);
      if (v > maxVal) { maxVal = v; pivot = row; }
    }
    if (maxVal < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp;
    }
    const invDiag = 1.0 / M[col][col];
    for (let r = col + 1; r < 3; r++) {
      const factor = M[r][col] * invDiag;
      for (let k = col; k < 4; k++) M[r][k] -= factor * M[col][k];
    }
  }
  const x2 = M[2][3] / M[2][2];
  const x1 = (M[1][3] - M[1][2] * x2) / M[1][1];
  const x0 = (M[0][3] - M[0][1] * x1 - M[0][2] * x2) / M[0][0];
  if (!isFinite(x0) || !isFinite(x1) || !isFinite(x2)) return null;
  return [x0, x1, x2];
}

/** @param {number[][]} M */
function solveLinear4x4(M) {
  for (let col = 0; col < 4; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < 4; row++) {
      const v = Math.abs(M[row][col]);
      if (v > maxVal) { maxVal = v; pivot = row; }
    }
    if (maxVal < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp;
    }
    const invDiag = 1.0 / M[col][col];
    for (let r = col + 1; r < 4; r++) {
      const factor = M[r][col] * invDiag;
      for (let k = col; k < 5; k++) M[r][k] -= factor * M[col][k];
    }
  }
  const out = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) {
    let sum = M[i][4];
    for (let j = i + 1; j < 4; j++) sum -= M[i][j] * out[j];
    out[i] = sum / M[i][i];
    if (!isFinite(out[i])) return null;
  }
  return out;
}

/**
 * Extract CAD edge features (circles with planarity & `isHole`, and straight lines including
 * closed polygon closing edge `loop[last] -> loop[0]`).
 * @param {ArrayLike<number>} posArray
 * @param {ArrayLike<number>} edgeIndices
 * @param {number} modelRadius
 * @param {ArrayLike<number>} [normArray]
 */
export const FULL_CIRCLE_MIN_SWEEP_DEG = 300;

/**
 * Compute angular coverage (0..360 deg) of 2D projected points around (cu, cv).
 * @param {ArrayLike<number>} uCoords
 * @param {ArrayLike<number>} vCoords
 * @param {number} cu
 * @param {number} cv
 * @returns {number}
 */
export function computeAngularSweepDeg(uCoords, vCoords, cu, cv) {
  const n = uCoords.length;
  if (n < 2) return 0;
  const angles = new Float64Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const du = uCoords[i] - cu;
    const dv = vCoords[i] - cv;
    if (du * du + dv * dv <= 1e-18) continue;
    angles[count++] = Math.atan2(dv, du);
  }
  if (count < 2) return 0;
  const used = angles.subarray(0, count);
  used.sort();
  let maxGap = 0;
  for (let i = 0; i < count - 1; i++) {
    const gap = used[i + 1] - used[i];
    if (gap > maxGap) maxGap = gap;
  }
  const wrapGap = (used[0] + Math.PI * 2) - used[count - 1];
  if (wrapGap > maxGap) maxGap = wrapGap;
  return Math.max(0, Math.min(360, 360 - maxGap * (180 / Math.PI)));
}

export function extractEdgeFeatures(posArray, edgeIndices, modelRadius, normArray) {
  if (!edgeIndices || edgeIndices.length === 0) return [];

  const radiusScale = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50.0;
  const snapTol = Math.max(1e-6, Math.min(1e-3, radiusScale * 1e-5));
  const invTol = 1.0 / snapTol;
  const minCircleRadius = Math.max(1e-4, radiusScale * 1e-4);
  const minLineLength = Math.max(1e-4, radiusScale * 5e-4);

  const ptToNode = new Map();
  /** @type {Array<{ id: number, key: string, pt: number[], origIdx: number, origIndices: number[] }>} */
  const nodes = [];
  /** @param {number} idx */
  function getNode(idx) {
    const x = posArray[idx * 3];
    const y = posArray[idx * 3 + 1];
    const z = posArray[idx * 3 + 2];
    const k = Math.round(x * invTol) + '_' + Math.round(y * invTol) + '_' + Math.round(z * invTol);
    let nId = ptToNode.get(k);
    if (nId === undefined) {
      nId = nodes.length;
      nodes.push({ id: nId, key: k, pt: [x, y, z], origIdx: idx, origIndices: [idx] });
      ptToNode.set(k, nId);
    } else if (!nodes[nId].origIndices.includes(idx)) {
      nodes[nId].origIndices.push(idx);
    }
    return nId;
  }

  /** @type {Map<number, number[]>} */
  const adj = new Map();
  const numEdges = Math.floor(edgeIndices.length / 2);
  for (let i = 0; i < numEdges; i++) {
    const nA = getNode(edgeIndices[i * 2]);
    const nB = getNode(edgeIndices[i * 2 + 1]);
    if (nA === nB) continue;
    if (!adj.has(nA)) adj.set(nA, []);
    if (!adj.has(nB)) adj.set(nB, []);
    if (!adj.get(nA).includes(nB)) adj.get(nA).push(nB);
    if (!adj.get(nB).includes(nA)) adj.get(nB).push(nA);
  }

  const visited = new Set();
  /** @type {any[]} */
  const features = [];

  for (const startNode of adj.keys()) {
    if (visited.has(startNode)) continue;
    const loop = [startNode];
    visited.add(startNode);
    let curr = startNode, prev = -1;
    let isClosed = false;

    while (true) {
      const nbrs = adj.get(curr) || [];
      if (loop.length >= 3 && nbrs.includes(startNode) && prev !== startNode) {
        isClosed = true;
        break;
      }
      const next = nbrs.find((n) => n !== prev && !visited.has(n));
      if (next === undefined) break;
      visited.add(next);
      loop.push(next);
      prev = curr;
      curr = next;
    }

    if (loop.length < 2) continue;

    // 1. Check if loop is a closed planar 3D circle or circular hole rim
    if (isClosed && loop.length >= 12) {
      let cx = 0, cy = 0, cz = 0;
      for (let k = 0; k < loop.length; k++) {
        const pt = nodes[loop[k]].pt;
        cx += pt[0]; cy += pt[1]; cz += pt[2];
      }
      cx /= loop.length; cy /= loop.length; cz /= loop.length;

      // Newell plane normal and polygon perimeter for circularity check
      let nx = 0, ny = 0, nz = 0;
      let perimeter = 0;
      for (let k = 0; k < loop.length; k++) {
        const pA = nodes[loop[k]].pt;
        const pB = nodes[loop[(k + 1) % loop.length]].pt;
        nx += (pA[1] - pB[1]) * (pA[2] + pB[2]);
        ny += (pA[2] - pB[2]) * (pA[0] + pB[0]);
        nz += (pA[0] - pB[0]) * (pA[1] + pB[1]);
        perimeter += Math.hypot(pB[0] - pA[0], pB[1] - pA[1], pB[2] - pA[2]);
      }
      const nLen = Math.hypot(nx, ny, nz);
      const polyArea = 0.5 * nLen;
      const circularity = perimeter > 1e-12 ? (4 * Math.PI * polyArea) / (perimeter * perimeter) : 0;
      if (nLen > 1e-9 && circularity >= 0.96) {
        nx /= nLen; ny /= nLen; nz /= nLen;

        let minR = Infinity, maxR = -Infinity, sumR = 0;
        let maxPlaneDist = 0;
        for (let k = 0; k < loop.length; k++) {
          const pt = nodes[loop[k]].pt;
          const dx = pt[0] - cx, dy = pt[1] - cy, dz = pt[2] - cz;
          const planeDist = Math.abs(dx * nx + dy * ny + dz * nz);
          if (planeDist > maxPlaneDist) maxPlaneDist = planeDist;
          const r = Math.hypot(dx, dy, dz);
          if (r < minR) minR = r;
          if (r > maxR) maxR = r;
          sumR += r;
        }
        const avgR = sumR / loop.length;
        const rVar = avgR > 0 ? (maxR - minR) / avgR : Infinity;
        const planarTol = Math.max(1e-3, avgR * 0.05);

        if (avgR >= minCircleRadius && rVar <= 0.08 && maxPlaneDist <= planarTol) {
          // Classify isHole using adjacent wall normals (never default to true when no wall sample exists)
          let isHole = false;
          let isHoleUncertain = true;
          if (normArray && normArray.length > 0) {
            let radialDotSum = 0;
            let wallSamples = 0;
            /** @param {number} origIdx @param {number[]} pt */
            const sampleNormal = (origIdx, pt) => {
              const o3 = origIdx * 3;
              if (o3 + 2 >= normArray.length) return;
              const vnx = normArray[o3], vny = normArray[o3 + 1], vnz = normArray[o3 + 2];
              if (Math.abs(vnx * nx + vny * ny + vnz * nz) < 0.7) {
                const rx = pt[0] - cx, ry = pt[1] - cy, rz = pt[2] - cz;
                const rl = Math.hypot(rx, ry, rz);
                if (rl > 1e-9) {
                  radialDotSum += (vnx * rx + vny * ry + vnz * rz) / rl;
                  wallSamples++;
                }
              }
            };

            for (let k = 0; k < loop.length; k++) {
              const nd = nodes[loop[k]];
              for (let oi = 0; oi < nd.origIndices.length; oi++) {
                sampleNormal(nd.origIndices[oi], nd.pt);
              }
            }

            // Fallback when weldToOrig picked only flat cap vertices at split seams
            if (wallSamples === 0) {
              /** @type {Map<string, number[]>} */
              const loopKeyToPt = new Map();
              for (let k = 0; k < loop.length; k++) {
                loopKeyToPt.set(nodes[loop[k]].key, nodes[loop[k]].pt);
              }
              const totalVerts = Math.floor(Math.min(posArray.length, normArray.length) / 3);
              for (let vi = 0; vi < totalVerts; vi++) {
                const v3 = vi * 3;
                const vk = Math.round(posArray[v3] * invTol) + '_' + Math.round(posArray[v3 + 1] * invTol) + '_' + Math.round(posArray[v3 + 2] * invTol);
                const pt = loopKeyToPt.get(vk);
                if (pt) sampleNormal(vi, pt);
              }
            }

            if (wallSamples > 0) {
              isHole = (radialDotSum / wallSamples) < 0;
              isHoleUncertain = false;
            }
          }

          const pts = new Float32Array(loop.length * 3);
          for (let k = 0; k < loop.length; k++) {
            const pt = nodes[loop[k]].pt;
            pts[k * 3] = pt[0];
            pts[k * 3 + 1] = pt[1];
            pts[k * 3 + 2] = pt[2];
          }
          /** @type {Record<string, any>} */
          const circleFeat = {
            type: 'circle',
            radius: avgR,
            diameter: avgR * 2,
            center: [cx, cy, cz],
            normal: [nx, ny, nz],
            isClosed: true,
            isFullCircle: true,
            arcSpanDeg: 360,
            isHole,
            points: pts
          };
          if (isHoleUncertain) circleFeat.isHoleUncertain = true;
          features.push(circleFeat);
          continue;
        }
      }
    }

    // 2. Decompose into straight edges, properly including the closing edge (loop[last] -> loop[0]) when isClosed
    const numSegs = isClosed ? loop.length : (loop.length - 1);
    /** @type {number[][]} */
    const runs = [];
    let curRun = [loop[0], loop[1]];
    const pA0 = nodes[loop[0]].pt;
    const pB0 = nodes[loop[1]].pt;
    let len0 = Math.hypot(pB0[0] - pA0[0], pB0[1] - pA0[1], pB0[2] - pA0[2]) || 1;
    let dirX = (pB0[0] - pA0[0]) / len0;
    let dirY = (pB0[1] - pA0[1]) / len0;
    let dirZ = (pB0[2] - pA0[2]) / len0;

    for (let i = 1; i < numSegs; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % loop.length];
      const ptA = nodes[a].pt;
      const ptB = nodes[b].pt;
      const dx = ptB[0] - ptA[0], dy = ptB[1] - ptA[1], dz = ptB[2] - ptA[2];
      const len = Math.hypot(dx, dy, dz) || 1;
      const ndx = dx / len, ndy = dy / len, ndz = dz / len;
      const dot = dirX * ndx + dirY * ndy + dirZ * ndz;

      if (dot >= 0.985) {
        curRun.push(b);
      } else {
        runs.push(curRun);
        curRun = [a, b];
        dirX = ndx; dirY = ndy; dirZ = ndz;
      }
    }
    runs.push(curRun);

    // If closed and last run is collinear with first run, merge them
    if (isClosed && runs.length > 1) {
      const firstRun = runs[0];
      const lastRun = runs[runs.length - 1];
      const fA = nodes[firstRun[0]].pt, fB = nodes[firstRun[1]].pt;
      const lA = nodes[lastRun[0]].pt, lB = nodes[lastRun[lastRun.length - 1]].pt;
      const fLen = Math.hypot(fB[0] - fA[0], fB[1] - fA[1], fB[2] - fA[2]) || 1;
      const lLen = Math.hypot(lB[0] - lA[0], lB[1] - lA[1], lB[2] - lA[2]) || 1;
      const wrapDot = ((fB[0] - fA[0]) * (lB[0] - lA[0]) + (fB[1] - fA[1]) * (lB[1] - lA[1]) + (fB[2] - fA[2]) * (lB[2] - lA[2])) / (fLen * lLen);
      if (wrapDot >= 0.985) {
        runs[0] = lastRun.slice(0, -1).concat(firstRun);
        runs.pop();
      }
    }

    for (let r = 0; r < runs.length; r++) {
      const run = runs[r];
      const p1 = nodes[run[0]].pt;
      const p2 = nodes[run[run.length - 1]].pt;
      const totalLen = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]);
      if (totalLen >= minLineLength) {
        const pts = new Float32Array(run.length * 3);
        for (let c = 0; c < run.length; c++) {
          const pt = nodes[run[c]].pt;
          pts[c * 3] = pt[0];
          pts[c * 3 + 1] = pt[1];
          pts[c * 3 + 2] = pt[2];
        }
        features.push({
          type: 'line',
          length: totalLen,
          start: p1,
          end: p2,
          midpoint: [(p1[0] + p2[0]) * 0.5, (p1[1] + p2[1]) * 0.5, (p1[2] + p2[2]) * 0.5],
          points: pts
        });
      }
    }
  }

  return features;
}

/**
 * Collect unique vertices & normals for a B-Rep face triangle range `[first .. last]`.
 */
function collectFaceSamples(posArray, normArray, idxArray, first, last) {
  const faceVerts = [];
  const faceNorms = [];
  const vSet = new Set();
  const numTriangles = Math.floor(idxArray.length / 3);
  const endTri = Math.min(last, numTriangles - 1);

  for (let t = first; t <= endTri; t++) {
    for (let k = 0; k < 3; k++) {
      const vIdx = idxArray[t * 3 + k];
      if (!vSet.has(vIdx)) {
        vSet.add(vIdx);
        faceVerts.push([posArray[vIdx * 3], posArray[vIdx * 3 + 1], posArray[vIdx * 3 + 2]]);
        if (normArray) {
          faceNorms.push([normArray[vIdx * 3], normArray[vIdx * 3 + 1], normArray[vIdx * 3 + 2]]);
        }
      }
    }
  }
  return { faceVerts, faceNorms };
}

/**
 * Multi-vertex least-squares cylinder detector using normal-scatter eigendecomposition
 * + Centered Kåsa 2D circle fit across ALL face vertices.
 */
export function detectFaceCylinder(posArray, normArray, idxArray, first, last, modelRadius) {
  if (!normArray || last - first < 2) return null;

  const radiusScale = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50.0;
  const minRadius = Math.max(1e-4, radiusScale * 1e-4);
  const maxRadius = Math.max(radiusScale * 50.0, 1e-2);
  const radialAbsTol = Math.max(1e-5, radiusScale * 1e-4);

  const { faceVerts, faceNorms } = collectFaceSamples(posArray, normArray, idxArray, first, last);
  const vCount = faceVerts.length;
  if (vCount < 6) return null;

  // 1. Axis via uncentered normal scatter eigendecomposition
  let m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0;
  for (let i = 0; i < vCount; i++) {
    const n = faceNorms[i];
    m00 += n[0] * n[0]; m01 += n[0] * n[1]; m02 += n[0] * n[2];
    m11 += n[1] * n[1]; m12 += n[1] * n[2]; m22 += n[2] * n[2];
  }
  const traceM = m00 + m11 + m22;
  if (traceM < 1e-9) return null;
  const eig = eigenSymmetric3x3(m00 / vCount, m01 / vCount, m02 / vCount, m11 / vCount, m12 / vCount, m22 / vCount);
  const traceNorm = traceM / vCount;
  if (eig[0].val > 0.015 * traceNorm || eig[1].val < 0.015 * traceNorm) return null;

  let ax = eig[0].vec[0], ay = eig[0].vec[1], az = eig[0].vec[2];
  const aLen = Math.hypot(ax, ay, az);
  if (aLen < 1e-9) return null;
  ax /= aLen; ay /= aLen; az /= aLen;

  let perpCount = 0;
  for (let i = 0; i < vCount; i++) {
    const dot = faceNorms[i][0] * ax + faceNorms[i][1] * ay + faceNorms[i][2] * az;
    if (Math.abs(dot) < 0.12) perpCount++;
  }
  if (perpCount / vCount < 0.85) return null;

  // 2. Orthonormal basis (u, v) perpendicular to axis
  let ux, uy, uz;
  if (Math.abs(ax) < 0.8) {
    ux = 0; uy = -az; uz = ay;
  } else {
    ux = az; uy = 0; uz = -ax;
  }
  const uLen = Math.hypot(ux, uy, uz) || 1;
  ux /= uLen; uy /= uLen; uz /= uLen;
  const vx = ay * uz - az * uy;
  const vy = az * ux - ax * uz;
  const vz = ax * uy - ay * ux;

  // 3. Project ALL face vertices onto (u, v) and run Centered Kåsa least-squares circle fit
  const pu = new Float64Array(vCount);
  const pv = new Float64Array(vCount);
  let meanU = 0, meanV = 0;
  let minH = Infinity, maxH = -Infinity;

  for (let i = 0; i < vCount; i++) {
    const p = faceVerts[i];
    const u = p[0] * ux + p[1] * uy + p[2] * uz;
    const v = p[0] * vx + p[1] * vy + p[2] * vz;
    const h = p[0] * ax + p[1] * ay + p[2] * az;
    pu[i] = u; pv[i] = v;
    meanU += u; meanV += v;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  meanU /= vCount;
  meanV /= vCount;

  let Suu = 0, Svv = 0, Suv = 0, Suz = 0, Svz = 0;
  for (let i = 0; i < vCount; i++) {
    const du = pu[i] - meanU;
    const dv = pv[i] - meanV;
    const z2 = du * du + dv * dv;
    Suu += du * du;
    Svv += dv * dv;
    Suv += du * dv;
    Suz += du * z2;
    Svz += dv * z2;
  }
  const det = Suu * Svv - Suv * Suv;
  if (det < 1e-10) return null;

  const cu = meanU + (Svv * Suz - Suv * Svz) / (2.0 * det);
  const cv = meanV + (Suu * Svz - Suv * Suz) / (2.0 * det);

  let sumR = 0;
  for (let i = 0; i < vCount; i++) {
    sumR += Math.hypot(pu[i] - cu, pv[i] - cv);
  }
  const R = sumR / vCount;
  if (R < minRadius || R > maxRadius) return null;

  // 4. Verify radial fit, angular sweep, and determine isHole via radial normal alignment
  const radialTol = Math.min(0.05 * R + radialAbsTol, Math.max(0.5, 0.02 * R + radialAbsTol));
  let validCount = 0;
  let radAlignSum = 0;
  let alignedNorms = 0;
  for (let i = 0; i < vCount; i++) {
    const du = pu[i] - cu;
    const dv = pv[i] - cv;
    const dist = Math.hypot(du, dv);
    if (Math.abs(dist - R) <= radialTol) validCount++;
    if (dist > 1e-9) {
      const nu = faceNorms[i][0] * ux + faceNorms[i][1] * uy + faceNorms[i][2] * uz;
      const nv = faceNorms[i][0] * vx + faceNorms[i][1] * vy + faceNorms[i][2] * vz;
      const align = (nu * du + nv * dv) / dist;
      radAlignSum += align;
      if (Math.abs(align) > 0.90) alignedNorms++;
    }
  }
  if (validCount / vCount < 0.85 || alignedNorms / vCount < 0.80) return null;

  const arcSpanDeg = computeAngularSweepDeg(pu, pv, cu, cv);
  const isHole = radAlignSum < 0;
  const isFullCircle = arcSpanDeg >= FULL_CIRCLE_MIN_SWEEP_DEG;
  const featureKind = isFullCircle ? (isHole ? 'hole' : 'cylinder') : (isHole ? 'concave_arc' : 'convex_arc');

  const midH = (minH + maxH) * 0.5;
  return {
    isHole,
    radius: R,
    diameter: R * 2,
    depth: maxH - minH,
    center: [
      ux * cu + vx * cv + ax * midH,
      uy * cu + vy * cv + ay * midH,
      uz * cu + vz * cv + az * midH
    ],
    axis: [ax, ay, az],
    arcSpanDeg,
    isFullCircle,
    featureKind
  };
}

/**
 * Multi-vertex algebraic least-squares sphere detector for STEP B-Rep faces.
 */
export function detectFaceSphere(posArray, normArray, idxArray, first, last, modelRadius) {
  if (!normArray || last - first < 4) return null;

  const radiusScale = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50.0;
  const minRadius = Math.max(1e-4, radiusScale * 1e-4);
  const maxRadius = Math.max(radiusScale * 50.0, 1e-2);
  const radialAbsTol = Math.max(1e-5, radiusScale * 1e-4);

  const { faceVerts, faceNorms } = collectFaceSamples(posArray, normArray, idxArray, first, last);
  const vCount = faceVerts.length;
  if (vCount < 8) return null;

  let cx0 = 0, cy0 = 0, cz0 = 0;
  for (let i = 0; i < vCount; i++) {
    cx0 += faceVerts[i][0]; cy0 += faceVerts[i][1]; cz0 += faceVerts[i][2];
  }
  cx0 /= vCount; cy0 /= vCount; cz0 /= vCount;

  const S = [
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0]
  ];
  for (let i = 0; i < vCount; i++) {
    const sx = faceVerts[i][0] - cx0;
    const sy = faceVerts[i][1] - cy0;
    const sz = faceVerts[i][2] - cz0;
    const bVal = sx * sx + sy * sy + sz * sz;
    const row = [2 * sx, 2 * sy, 2 * sz, 1];
    for (let r = 0; r < 4; r++) {
      for (let c = r; c < 4; c++) S[r][c] += row[r] * row[c];
      S[r][4] += row[r] * bVal;
    }
  }
  for (let r = 1; r < 4; r++) for (let c = 0; c < r; c++) S[r][c] = S[c][r];

  const sol = solveLinear4x4(S);
  if (!sol) return null;
  const rSq = sol[0] * sol[0] + sol[1] * sol[1] + sol[2] * sol[2] + sol[3];
  if (rSq <= minRadius * minRadius) return null;

  const R = Math.sqrt(rSq);
  if (R > maxRadius) return null;
  const center = [cx0 + sol[0], cy0 + sol[1], cz0 + sol[2]];

  let validDist = 0;
  let validNorm = 0;
  let alignSum = 0;
  for (let i = 0; i < vCount; i++) {
    const dx = faceVerts[i][0] - center[0];
    const dy = faceVerts[i][1] - center[1];
    const dz = faceVerts[i][2] - center[2];
    const d = Math.hypot(dx, dy, dz);
    if (Math.abs(d - R) <= 0.04 * R + radialAbsTol) validDist++;
    if (d > 1e-9) {
      const align = (faceNorms[i][0] * dx + faceNorms[i][1] * dy + faceNorms[i][2] * dz) / d;
      alignSum += align;
      if (Math.abs(align) > 0.92) validNorm++;
    }
  }
  if (validDist / vCount < 0.85 || validNorm / vCount < 0.85) return null;

  return {
    center,
    radius: R,
    diameter: R * 2,
    isConcave: alignSum < 0
  };
}

/**
 * Multi-vertex cone detector for STEP B-Rep faces using centered normal covariance
 * eigendecomposition + least-squares apex solve.
 */
export function detectFaceCone(posArray, normArray, idxArray, first, last, modelRadius) {
  if (!normArray || last - first < 3) return null;

  const radiusScale = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50.0;
  const minRadius = Math.max(1e-4, radiusScale * 1e-4);
  const coneAbsTol = Math.max(1e-4, radiusScale * 1e-3);

  const { faceVerts, faceNorms } = collectFaceSamples(posArray, normArray, idxArray, first, last);
  const vCount = faceVerts.length;
  if (vCount < 6) return null;

  let cx0 = 0, cy0 = 0, cz0 = 0;
  let nBarX = 0, nBarY = 0, nBarZ = 0;
  let m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0;
  for (let i = 0; i < vCount; i++) {
    cx0 += faceVerts[i][0]; cy0 += faceVerts[i][1]; cz0 += faceVerts[i][2];
    const nx = faceNorms[i][0], ny = faceNorms[i][1], nz = faceNorms[i][2];
    nBarX += nx; nBarY += ny; nBarZ += nz;
    m00 += nx * nx; m01 += nx * ny; m02 += nx * nz;
    m11 += ny * ny; m12 += ny * nz; m22 += nz * nz;
  }
  cx0 /= vCount; cy0 /= vCount; cz0 /= vCount;
  nBarX /= vCount; nBarY /= vCount; nBarZ /= vCount;
  m00 /= vCount; m01 /= vCount; m02 /= vCount; m11 /= vCount; m12 /= vCount; m22 /= vCount;

  const c00 = m00 - nBarX * nBarX;
  const c01 = m01 - nBarX * nBarY;
  const c02 = m02 - nBarX * nBarZ;
  const c11 = m11 - nBarY * nBarY;
  const c12 = m12 - nBarY * nBarZ;
  const c22 = m22 - nBarZ * nBarZ;
  const traceC = c00 + c11 + c22;
  if (traceC < 0.01) return null;

  const eigC = eigenSymmetric3x3(c00, c01, c02, c11, c12, c22);
  if (eigC[0].val > 0.01 * traceC || eigC[1].val < 0.02 * traceC) return null;

  let kax = eigC[0].vec[0], kay = eigC[0].vec[1], kaz = eigC[0].vec[2];
  const kaLen = Math.hypot(kax, kay, kaz);
  if (kaLen < 1e-9) return null;
  kax /= kaLen; kay /= kaLen; kaz /= kaLen;

  let meanDot = nBarX * kax + nBarY * kay + nBarZ * kaz;
  if (meanDot < 0) {
    kax = -kax; kay = -kay; kaz = -kaz;
    meanDot = -meanDot;
  }
  if (meanDot < 0.05 || meanDot > 0.995) return null;

  let maxDotDev = 0;
  for (let i = 0; i < vCount; i++) {
    const kd = faceNorms[i][0] * kax + faceNorms[i][1] * kay + faceNorms[i][2] * kaz;
    const dev = Math.abs(kd - meanDot);
    if (dev > maxDotDev) maxDotDev = dev;
  }
  if (maxDotDev > 0.06) return null;

  let nb0 = 0, nb1 = 0, nb2 = 0;
  for (let i = 0; i < vCount; i++) {
    const nx = faceNorms[i][0], ny = faceNorms[i][1], nz = faceNorms[i][2];
    const rhs = nx * (faceVerts[i][0] - cx0) + ny * (faceVerts[i][1] - cy0) + nz * (faceVerts[i][2] - cz0);
    nb0 += (nx * rhs) / vCount;
    nb1 += (ny * rhs) / vCount;
    nb2 += (nz * rhs) / vCount;
  }
  const relApex = solveLinear3x3(m00, m01, m02, m01, m11, m12, m02, m12, m22, nb0, nb1, nb2);
  if (!relApex) return null;

  const apex = [cx0 + relApex[0], cy0 + relApex[1], cz0 + relApex[2]];
  const sinHalf = meanDot;
  const cosHalf = Math.sqrt(Math.max(0, 1.0 - sinHalf * sinHalf));
  const tanHalf = sinHalf / Math.max(cosHalf, 1e-6);

  let minH = Infinity, maxH = -Infinity;
  let minRad = Infinity, maxRad = 0;
  let maxErr = 0;
  let axisSign = 0;
  let radDotSum = 0;

  for (let i = 0; i < vCount; i++) {
    const dx = faceVerts[i][0] - apex[0];
    const dy = faceVerts[i][1] - apex[1];
    const dz = faceVerts[i][2] - apex[2];
    const hProj = dx * kax + dy * kay + dz * kaz;
    const rx = dx - hProj * kax, ry = dy - hProj * kay, rz = dz - hProj * kaz;
    const rad = Math.hypot(rx, ry, rz);
    const err = Math.abs(rad - Math.abs(hProj) * tanHalf) * cosHalf;
    if (err > maxErr) maxErr = err;
    if (hProj < minH) minH = hProj;
    if (hProj > maxH) maxH = hProj;
    if (rad < minRad) minRad = rad;
    if (rad > maxRad) maxRad = rad;
    axisSign += hProj;
    if (rad > 1e-9) {
      radDotSum += (faceNorms[i][0] * rx + faceNorms[i][1] * ry + faceNorms[i][2] * rz) / rad;
    }
  }

  const height = maxH - minH;
  if (maxRad < minRadius || height <= 1e-3 || maxErr > Math.max(coneAbsTol, 0.04 * maxRad)) return null;

  return {
    apex,
    axis: axisSign >= 0 ? [kax, kay, kaz] : [-kax, -kay, -kaz],
    halfAngleDeg: Math.asin(Math.min(1, Math.max(0, sinHalf))) * (180.0 / Math.PI),
    radiusMin: isFinite(minRad) ? minRad : 0,
    radiusMax: maxRad,
    height,
    isHole: radDotSum < 0
  };
}

function isFacePlanar(posArray, idxArray, triNormals, first, last, modelRadius) {
  const numTriangles = Math.floor(idxArray.length / 3);
  const endTri = Math.min(last, numTriangles - 1);
  if (first > endTri) return false;

  let avgNx = 0, avgNy = 0, avgNz = 0;
  let validTris = 0;
  let refX = 0, refY = 0, refZ = 0;
  let hasRef = false;

  for (let t = first; t <= endTri; t++) {
    const nx = triNormals[t * 3];
    const ny = triNormals[t * 3 + 1];
    const nz = triNormals[t * 3 + 2];
    if (nx * nx + ny * ny + nz * nz < 0.25) continue;
    avgNx += nx; avgNy += ny; avgNz += nz;
    validTris++;
    if (!hasRef) {
      const v0 = idxArray[t * 3] * 3;
      refX = posArray[v0]; refY = posArray[v0 + 1]; refZ = posArray[v0 + 2];
      hasRef = true;
    }
  }

  if (validTris === 0) return false;
  const nLen = Math.hypot(avgNx, avgNy, avgNz);
  if (nLen < 1e-6) return false;
  avgNx /= nLen; avgNy /= nLen; avgNz /= nLen;

  const radiusScale = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50.0;
  const planeTol = Math.max(1e-4, radiusScale * 1e-3);

  for (let t = first; t <= endTri; t++) {
    const nx = triNormals[t * 3], ny = triNormals[t * 3 + 1], nz = triNormals[t * 3 + 2];
    if (nx * nx + ny * ny + nz * nz >= 0.25) {
      if (nx * avgNx + ny * avgNy + nz * avgNz < 0.995) return false;
    }
    for (let k = 0; k < 3; k++) {
      const v = idxArray[t * 3 + k] * 3;
      const dist = Math.abs(
        (posArray[v] - refX) * avgNx +
        (posArray[v + 1] - refY) * avgNy +
        (posArray[v + 2] - refZ) * avgNz
      );
      if (dist > planeTol) return false;
    }
  }

  return true;
}

/**
 * Process raw OpenCASCADE tessellation result into QuickLook CAD payload.
 */
export function processOcctResult(result, format, data, startTime) {
  const meshes = [];
  const autoPalette = [
    [0.722, 0.753, 0.800],
    [0.290, 0.545, 0.749],
    [0.761, 0.608, 0.408],
    [0.353, 0.549, 0.463],
    [0.549, 0.408, 0.659],
    [0.659, 0.322, 0.322],
    [0.850, 0.650, 0.250]
  ];

  let allWatertight = true;
  let allManifold = true;

  if (result.meshes && result.meshes.length > 0) {
    for (let i = 0; i < result.meshes.length; i++) {
      const m = result.meshes[i];
      if (!m.attributes || !m.attributes.position) continue;

      const posArray = new Float32Array(m.attributes.position.array);
      const normArray = (m.attributes.normal && m.attributes.normal.array)
        ? new Float32Array(m.attributes.normal.array)
        : null;
      const idxArray = (m.index && m.index.array)
        ? new Uint32Array(m.index.array)
        : null;

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      const numVerts = Math.floor(posArray.length / 3);
      for (let v = 0; v < numVerts; v++) {
        const vx = posArray[v * 3], vy = posArray[v * 3 + 1], vz = posArray[v * 3 + 2];
        if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
        if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
      }
      if (numVerts === 0) minX = minY = minZ = maxX = maxY = maxZ = 0;
      const sizeX = maxX - minX, sizeY = maxY - minY, sizeZ = maxZ - minZ;
      const modelRadius = Math.max(0.5 * Math.hypot(sizeX, sizeY, sizeZ), 1e-6);

      let bodyAreaMm2 = 0;
      let bodyVolMm3 = 0;
      let edgeIndices = null;
      /** @type {any[]} */
      let edgeFeatures = [];
      /** @type {any[]} */
      const brepFaceSummaries = [];
      let isWatertight = false;
      let isManifold = true;

      if (idxArray) {
        const numTriangles = Math.floor(idxArray.length / 3);
        const hasBrepFaces = Array.isArray(m.brep_faces) && m.brep_faces.length > 0;
        const triToFace = hasBrepFaces ? new Int32Array(numTriangles).fill(-1) : null;
        const faceAreas = hasBrepFaces ? new Float64Array(m.brep_faces.length) : null;

        if (hasBrepFaces && triToFace) {
          for (let f = 0; f < m.brep_faces.length; f++) {
            const face = m.brep_faces[f];
            const startT = Math.max(0, face.first | 0);
            const endT = Math.min(numTriangles - 1, face.last | 0);
            for (let t = startT; t <= endT; t++) triToFace[t] = f;
          }
        }

        const triNormals = new Float32Array(numTriangles * 3);
        for (let t = 0; t < numTriangles; t++) {
          const i0 = idxArray[t * 3] * 3;
          const i1 = idxArray[t * 3 + 1] * 3;
          const i2 = idxArray[t * 3 + 2] * 3;

          const ax = posArray[i0], ay = posArray[i0 + 1], az = posArray[i0 + 2];
          const bx = posArray[i1], by = posArray[i1 + 1], bz = posArray[i1 + 2];
          const cx = posArray[i2], cy = posArray[i2 + 1], cz = posArray[i2 + 2];

          const abx = bx - ax, aby = by - ay, abz = bz - az;
          const acx = cx - ax, acy = cy - ay, acz = cz - az;
          const crossX = aby * acz - abz * acy;
          const crossY = abz * acx - abx * acz;
          const crossZ = abx * acy - aby * acx;
          const crossLen = Math.hypot(crossX, crossY, crossZ);
          const triArea = 0.5 * crossLen;

          bodyAreaMm2 += triArea;
          bodyVolMm3 += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

          if (crossLen > 1e-12) {
            const invLen = 1.0 / crossLen;
            triNormals[t * 3] = crossX * invLen;
            triNormals[t * 3 + 1] = crossY * invLen;
            triNormals[t * 3 + 2] = crossZ * invLen;
          }

          if (hasBrepFaces && triToFace && faceAreas) {
            const fId = triToFace[t];
            if (fId >= 0) faceAreas[fId] += triArea;
          }
        }

        // Single-pass welded topology via shared meshTopology.js -> exact openBoundaryEdgeCount
        const weldTol = Math.max(1e-6, Math.min(1e-4, modelRadius * 1e-6));
        const invTol = 1.0 / weldTol;
        const weld = weldMeshVertices(posArray, idxArray, invTol);
        const edgeTable = buildEdgeTable(weld.triVertexIds, weld.triCount);

        let openBoundaryEdgeCount = 0;
        let nonManifoldEdgeCount = 0;
        for (let e = 0; e < edgeTable.edgeCount; e++) {
          const cnt = edgeTable.eCount[e];
          if (cnt === 1) openBoundaryEdgeCount++;
          else if (cnt > 2) nonManifoldEdgeCount++;
        }

        const isClosedSolid = edgeTable.edgeCount > 0 && openBoundaryEdgeCount === 0 && nonManifoldEdgeCount === 0;
        isWatertight = isClosedSolid;
        isManifold = nonManifoldEdgeCount === 0;

        if (hasBrepFaces && triToFace && faceAreas) {
          // Map welded vertex id -> first original vertex index for edgeIndices output
          const weldToOrig = new Int32Array(weld.weldedCount).fill(-1);
          for (let k = 0; k < weld.triVertexIds.length; k++) {
            const wid = weld.triVertexIds[k];
            if (wid >= 0 && weldToOrig[wid] === -1) weldToOrig[wid] = idxArray[k];
          }

          const lines = [];
          for (let e = 0; e < edgeTable.edgeCount; e++) {
            const cnt = edgeTable.eCount[e];
            const t1 = edgeTable.eT1[e];
            const t2 = edgeTable.eT2[e];
            const origA = weldToOrig[edgeTable.eU[e]];
            const origB = weldToOrig[edgeTable.eV[e]];
            if (origA < 0 || origB < 0) continue;

            if (cnt >= 2 && t1 >= 0 && t2 >= 0) {
              const f1 = triToFace[t1];
              const f2 = triToFace[t2];
              if (f1 >= 0 && f2 >= 0 && f1 !== f2) {
                const dot =
                  triNormals[t1 * 3] * triNormals[t2 * 3] +
                  triNormals[t1 * 3 + 1] * triNormals[t2 * 3 + 1] +
                  triNormals[t1 * 3 + 2] * triNormals[t2 * 3 + 2];
                if (dot < 0.88) {
                  lines.push(origA, origB);
                }
              }
            } else if (cnt === 1 && !isClosedSolid) {
              lines.push(origA, origB);
            }
          }

          edgeIndices = new Uint32Array(lines);
          edgeFeatures = extractEdgeFeatures(posArray, edgeIndices, modelRadius, normArray || undefined);

          for (let f = 0; f < m.brep_faces.length; f++) {
            const bf = m.brep_faces[f];
            let surfaceType = 'freeform';
            let cylData = null;
            let sphData = null;
            let coneData = null;

            if (isFacePlanar(posArray, idxArray, triNormals, bf.first, bf.last, modelRadius)) {
              surfaceType = 'plane';
            } else {
              cylData = detectFaceCylinder(posArray, normArray, idxArray, bf.first, bf.last, modelRadius);
              if (cylData) {
                surfaceType = 'cylinder';
              } else {
                sphData = detectFaceSphere(posArray, normArray, idxArray, bf.first, bf.last, modelRadius);
                if (sphData) {
                  surfaceType = 'sphere';
                } else {
                  coneData = detectFaceCone(posArray, normArray, idxArray, bf.first, bf.last, modelRadius);
                  if (coneData) {
                    surfaceType = 'cone';
                  }
                }
              }
            }

            const faceColor = (Array.isArray(bf.color) && bf.color.length >= 3)
              ? [bf.color[0], bf.color[1], bf.color[2]]
              : null;

            /** @type {Record<string, any>} */
            const summary = {
              id: f + 1,
              first: bf.first,
              last: bf.last,
              triangleCount: Math.max(0, bf.last - bf.first + 1),
              areaMm2: faceAreas[f],
              color: faceColor,
              surfaceType,
              cylinder: cylData
            };
            if (sphData) summary.sphere = sphData;
            if (coneData) summary.cone = coneData;
            brepFaceSummaries.push(summary);
          }
        }
      }

      if (!isWatertight) allWatertight = false;
      if (!isManifold) allManifold = false;

      const defaultColor = autoPalette[i % autoPalette.length];

      meshes.push({
        id: i,
        name: m.name || ('Solid ' + (i + 1)),
        color: m.color || defaultColor,
        hasOriginalColor: Boolean(m.color),
        position: posArray,
        normal: normArray,
        index: idxArray,
        edgeIndices,
        edgeFeatures,
        brepFaces: brepFaceSummaries,
        volumeMm3: Math.abs(bodyVolMm3),
        areaMm2: bodyAreaMm2,
        surfaceAreaMm2: bodyAreaMm2,
        isWatertight,
        isManifold,
        topologyStatus: isWatertight ? 'Watertight' : (isManifold ? 'Open Shell' : 'Non-Manifold'),
        bbox: {
          min: [minX, minY, minZ],
          max: [maxX, maxY, maxZ],
          size: [sizeX, sizeY, sizeZ]
        }
      });
    }
  }

  if (meshes.length === 0) allWatertight = false;

  const assemblyTree = result.root ? serializeAssemblyTree(result.root, meshes.length) : null;
  const elapsedMs = Date.now() - startTime;

  /** @type {Set<ArrayBufferLike>} */
  const transferSet = new Set();
  /** @param {any} typedArray */
  const addTransferable = (typedArray) => {
    if (typedArray && typedArray.buffer && typeof typedArray.buffer.byteLength === 'number') {
      transferSet.add(typedArray.buffer);
    }
  };

  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    addTransferable(m.position);
    addTransferable(m.normal);
    addTransferable(m.index);
    addTransferable(m.edgeIndices);
    if (Array.isArray(m.edgeFeatures)) {
      for (let j = 0; j < m.edgeFeatures.length; j++) {
        const ef = m.edgeFeatures[j];
        if (ef && ef.points) addTransferable(ef.points);
      }
    }
  }

  return {
    payload: {
      type: 'PARSE_SUCCESS',
      loadId: data.loadId,
      format,
      fileName: data.fileName,
      meshes,
      assemblyTree,
      meshCount: meshes.length,
      partCount: meshes.length,
      isMultiBody: meshes.length > 1,
      isWatertight: allWatertight,
      isManifold: allManifold,
      topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
      elapsedMs,
      cacheKey: data.cacheKey,
      bufferSize: data.bufferSize,
      wasmSource: wasmInitTelemetry.source
    },
    transferables: /** @type {Transferable[]} */ (Array.from(transferSet))
  };
}

if (typeof self !== 'undefined') {
  self.onmessage = async function (e) {
    const data = e.data;
    if (!data) return;

    if (data.type === 'INIT') {
      try {
        await getOcct();
        self.postMessage({
          type: 'READY',
          initElapsedMs: wasmInitTelemetry.elapsedMs,
          wasmSource: wasmInitTelemetry.source
        });
      } catch (err) {
        self.postMessage({
          type: 'ERROR',
          message: 'Failed to initialize OpenCASCADE WASM: ' + (err && err.message ? err.message : String(err))
        });
      }
      return;
    }

    if (data.type === 'PARSE') {
      const startTime = Date.now();
      const loadId = data.loadId;
      try {
        const instance = await getOcct();
        const arrayBuffer = data.buffer;
        if (!arrayBuffer) throw new Error('No ArrayBuffer provided for parsing');

        const uint8Data = new Uint8Array(arrayBuffer);
        const params = selectAdaptiveTessellationParams(uint8Data.byteLength, data.params);

        const fileName = data.fileName || '';
        const ext = fileName.toLowerCase().split('.').pop();

        let format = 'STEP';
        if (ext === 'iges' || ext === 'igs') {
          format = 'IGES';
        } else if (ext === 'brep') {
          format = 'BREP';
        } else {
          const snippet = String.fromCharCode.apply(null, Array.from(uint8Data.subarray(0, Math.min(uint8Data.length, 128))));
          if (snippet.indexOf('ISO-10303-21') >= 0) format = 'STEP';
          else if (snippet.indexOf('DBRep_DrawableShape') >= 0 || snippet.indexOf('CASCADE Topology') >= 0) format = 'BREP';
          else if (uint8Data.length >= 73 && (snippet.charAt(72) === 'S' || snippet.charAt(72) === 'G')) format = 'IGES';
        }

        let result = null;
        if (format === 'IGES') result = instance.ReadIgesFile(uint8Data, params);
        else if (format === 'BREP') result = instance.ReadBrepFile(uint8Data, params);
        else result = instance.ReadStepFile(uint8Data, params);

        if (!result || !result.success) {
          throw new Error('Open CASCADE failed to parse ' + format + ' file geometry.');
        }

        const processed = processOcctResult(result, format, data, startTime);
        self.postMessage(processed.payload, processed.transferables);
      } catch (err) {
        self.postMessage({
          type: 'PARSE_ERROR',
          loadId,
          message: (err && err.message) ? err.message : String(err)
        });
      }
    }
  };
}
