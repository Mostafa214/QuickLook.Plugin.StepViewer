/**
 * Unified 3D Mesh Format Loader (v4.0 ES Module, Three.js 0.187.0)
 *
 * Normalizes 3MF, OBJ (+ MTL), PLY, GLB, and GLTF assets into the QuickLook CAD
 * tessellation schema using `../core/meshTopology.js` (zero duplicate welders or winding flippers).
 *
 * v4.0 capabilities & fixes:
 * - Native Three.js 0.187.0 ESM imports (`ThreeMFLoader`, `OBJLoader`, `MTLLoader`, `PLYLoader`, `GLTFLoader`, `fflate`)
 * - Wired `MTLLoader` for `.obj` (`mtllib` sibling fetch with `&id=<tokenId>`)
 * - Wired sibling resolver on `GLTFLoader` for external `.bin`/textures
 * - Preserves PBR material properties (`roughness`, `metalness`, `opacity`, `transparent`, `emissive`)
 *   and splits multi-material `geometry.groups` cleanly
 * - Single 3MF unzip via scoped `DOMParser` `<model unit="...">` capture (with filtered `unzipSync` fallback)
 * - Fixes false `hasOriginalColor: true` on uncolored PLY meshes
 */
import * as THREE from 'three';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { unzipSync } from 'fflate';
import { analyzeMeshTopology, flipGeometryWinding } from '../core/meshTopology.js';

/** @type {Record<string, number>} */
export const THREEMF_UNIT_TO_MM = {
  micron: 0.001,
  millimeter: 1.0,
  millimetre: 1.0,
  centimeter: 10.0,
  centimetre: 10.0,
  inch: 25.4,
  foot: 304.8,
  meter: 1000.0,
  metre: 1000.0
};

/** @param {ArrayBuffer|ArrayBufferView} buffer */
function decodeUtf8(buffer) {
  const u8 = (buffer instanceof Uint8Array)
    ? buffer
    : (ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer));
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(u8);
  }
  let out = '';
  for (let i = 0; i < u8.length; i++) out += String.fromCharCode(u8[i]);
  return out;
}

/** @param {Uint8Array} bytes */
function uint8ToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(triple >> 18) & 63];
    out += chars[(triple >> 12) & 63];
    out += i + 1 < len ? chars[(triple >> 6) & 63] : '=';
    out += i + 2 < len ? chars[triple & 63] : '=';
  }
  return out;
}

/** @param {string} xmlSnippet */
function parseModelUnitFromXml(xmlSnippet) {
  if (!xmlSnippet) return null;
  const modelTagMatch = xmlSnippet.match(/<(?:\w+:)?model\b[^>]*>/i);
  if (modelTagMatch) {
    const unitMatch = modelTagMatch[0].match(/\bunit\s*=\s*["']([^"']+)["']/i);
    if (unitMatch) {
      const unitName = unitMatch[1].trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(THREEMF_UNIT_TO_MM, unitName)) {
        return { unit: unitName, scaleToMm: THREEMF_UNIT_TO_MM[unitName] };
      }
    }
  }
  return null;
}

/**
 * Inspect a 3MF ZIP archive to extract `<model unit="...">` and return the scale factor to mm.
 * Uses `filter` so only `.model` entries are decompressed when called standalone.
 * @param {ArrayBuffer|ArrayBufferView} buffer
 */
export function detect3mfUnitScale(buffer) {
  if (!buffer) return { unit: 'millimeter', scaleToMm: 1.0 };
  try {
    const u8 = (buffer instanceof Uint8Array)
      ? buffer
      : (ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer));
    const entries = unzipSync(u8, { filter: (file) => /\.model$/i.test(file.name) });
    const keys = Object.keys(entries);
    for (let i = 0; i < keys.length; i++) {
      if (/\.model$/i.test(keys[i])) {
        const snippet = decodeUtf8(entries[keys[i]].subarray(0, Math.min(entries[keys[i]].length, 4096)));
        const parsed = parseModelUnitFromXml(snippet);
        if (parsed) return parsed;
        break;
      }
    }
  } catch (err) {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[MeshFormatLoader] Failed inspecting 3MF unit attribute:', err && err.message ? err.message : err);
    }
  }
  return { unit: 'millimeter', scaleToMm: 1.0 };
}

/**
 * Compute surface area, signed volume, AABB, and watertight/manifold status via `../core/meshTopology.js`.
 * @param {THREE.BufferGeometry} geometry
 */
export function computeGeometryMetrics(geometry) {
  const pos = geometry && geometry.attributes && geometry.attributes.position;
  if (!pos || pos.count < 3) {
    return {
      triangles: 0,
      surfaceAreaMm2: 0,
      areaMm2: 0,
      volumeMm3: 0,
      bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
      isWatertight: false,
      isManifold: false,
      boundaryEdges: 0,
      nonManifoldEdges: 0
    };
  }

  const index = geometry.index;
  const topo = analyzeMeshTopology(pos.array, index ? index.array : null, 10000);
  const bMin = topo.bbox ? topo.bbox.min : [0, 0, 0];
  const bMax = topo.bbox ? topo.bbox.max : [0, 0, 0];

  return {
    triangles: topo.triangleCount,
    surfaceAreaMm2: topo.areaMm2,
    areaMm2: topo.areaMm2,
    volumeMm3: topo.volumeMm3,
    bbox: {
      min: bMin,
      max: bMax,
      size: [bMax[0] - bMin[0], bMax[1] - bMin[1], bMax[2] - bMin[2]]
    },
    isWatertight: topo.isWatertight,
    isManifold: topo.isManifold,
    boundaryEdges: topo.openBoundaryEdgeCount,
    nonManifoldEdges: topo.nonManifoldEdgeCount
  };
}

/**
 * Extract normalized RGB Float32Array (count * 3) from `geom.attributes.color` if present.
 * @param {THREE.BufferGeometry} geom
 */
function extractVertexColors(geom) {
  const colAttr = geom && geom.attributes && geom.attributes.color;
  if (!colAttr || !colAttr.array || colAttr.count === 0) return null;

  const count = colAttr.count;
  const itemSize = colAttr.itemSize || 3;
  const src = colAttr.array;
  const out = new Float32Array(count * 3);

  let scale = 1.0;
  if (colAttr.normalized) {
    if (src instanceof Uint8Array || src instanceof Uint8ClampedArray) scale = 1.0 / 255.0;
    else if (src instanceof Uint16Array) scale = 1.0 / 65535.0;
  }

  for (let i = 0; i < count; i++) {
    const sIdx = i * itemSize;
    out[i * 3]     = src[sIdx] * scale;
    out[i * 3 + 1] = src[sIdx + 1] * scale;
    out[i * 3 + 2] = src[sIdx + 2] * scale;
  }
  return out;
}

/**
 * Extract color and PBR material properties from a single Three.js Material.
 * Honors `mat.userData.isDefaultFallback` so uncolored PLY/OBJ meshes do NOT report `hasOriginalColor: true`.
 * @param {any} mat
 */
function extractMaterialInfo(mat) {
  const isFallback = Boolean(mat && mat.userData && mat.userData.isDefaultFallback);
  const hasColor = Boolean(!isFallback && mat && mat.color && typeof mat.color.r === 'number');
  const rgb = hasColor ? [mat.color.r, mat.color.g, mat.color.b] : [0.722, 0.753, 0.800];

  const roughness = (mat && typeof mat.roughness === 'number' && isFinite(mat.roughness)) ? mat.roughness : 0.45;
  const metalness = (mat && typeof mat.metalness === 'number' && isFinite(mat.metalness)) ? mat.metalness : 0.1;
  const opacity = (mat && typeof mat.opacity === 'number' && isFinite(mat.opacity)) ? mat.opacity : 1.0;
  const transparent = Boolean((mat && mat.transparent) || opacity < 0.999);
  const emissive = (mat && mat.emissive && typeof mat.emissive.r === 'number')
    ? [mat.emissive.r, mat.emissive.g, mat.emissive.b]
    : [0, 0, 0];

  return {
    rgb,
    hasOriginalColor: hasColor,
    name: (mat && typeof mat.name === 'string') ? mat.name.trim() : '',
    pbr: {
      roughness,
      metalness,
      opacity,
      transparent,
      emissive
    }
  };
}

/**
 * Slice a sub-geometry for one `geometry.groups` entry (indexed or non-indexed).
 * @param {THREE.BufferGeometry} geom
 * @param {{ start: number, count: number, materialIndex?: number }} grp
 */
function extractGroupGeometry(geom, grp) {
  const posAttr = geom.attributes.position;
  const normAttr = geom.attributes.normal;
  const colAttr = geom.attributes.color;
  const idxAttr = geom.index;

  const sub = new THREE.BufferGeometry();
  const start = Math.max(0, grp.start | 0);

  if (idxAttr && idxAttr.array) {
    const end = Math.min(idxAttr.count, start + Math.max(0, grp.count | 0));
    const triVertCount = end - start - ((end - start) % 3);
    if (triVertCount < 3) return null;

    // Remap vertices compactly for this group
    const remap = new Map();
    const newIndices = new Uint32Array(triVertCount);
    /** @type {number[]} */
    const oldVerts = [];
    for (let i = 0; i < triVertCount; i++) {
      const oldIdx = idxAttr.array[start + i];
      let newIdx = remap.get(oldIdx);
      if (newIdx === undefined) {
        newIdx = oldVerts.length;
        remap.set(oldIdx, newIdx);
        oldVerts.push(oldIdx);
      }
      newIndices[i] = newIdx;
    }

    const nV = oldVerts.length;
    const pOut = new Float32Array(nV * 3);
    for (let i = 0; i < nV; i++) {
      const o = oldVerts[i] * 3;
      pOut[i * 3] = posAttr.array[o];
      pOut[i * 3 + 1] = posAttr.array[o + 1];
      pOut[i * 3 + 2] = posAttr.array[o + 2];
    }
    sub.setAttribute('position', new THREE.BufferAttribute(pOut, 3));

    if (normAttr && normAttr.array) {
      const nOut = new Float32Array(nV * 3);
      for (let i = 0; i < nV; i++) {
        const o = oldVerts[i] * 3;
        nOut[i * 3] = normAttr.array[o];
        nOut[i * 3 + 1] = normAttr.array[o + 1];
        nOut[i * 3 + 2] = normAttr.array[o + 2];
      }
      sub.setAttribute('normal', new THREE.BufferAttribute(nOut, 3));
    }

    if (colAttr && colAttr.array) {
      const itemSize = colAttr.itemSize || 3;
      const cOut = new Float32Array(nV * itemSize);
      for (let i = 0; i < nV; i++) {
        const o = oldVerts[i] * itemSize;
        for (let k = 0; k < itemSize; k++) cOut[i * itemSize + k] = colAttr.array[o + k];
      }
      sub.setAttribute('color', new THREE.BufferAttribute(cOut, itemSize, colAttr.normalized));
    }

    sub.setIndex(new THREE.BufferAttribute(newIndices, 1));
    return sub;
  }

  // Non-indexed group slice
  const end = Math.min(posAttr.count, start + Math.max(0, grp.count | 0));
  const vertCount = end - start - ((end - start) % 3);
  if (vertCount < 3) return null;

  sub.setAttribute('position', new THREE.BufferAttribute(new Float32Array(posAttr.array.subarray(start * 3, (start + vertCount) * 3)), 3));
  if (normAttr && normAttr.array) {
    sub.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normAttr.array.subarray(start * 3, (start + vertCount) * 3)), 3));
  }
  if (colAttr && colAttr.array) {
    const itemSize = colAttr.itemSize || 3;
    sub.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colAttr.array.subarray(start * itemSize, (start + vertCount) * itemSize)), itemSize, colAttr.normalized));
  }
  return sub;
}

/** @param {any} mat */
function disposeMaterial(mat) {
  if (!mat) return;
  const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap'];
  for (let i = 0; i < texKeys.length; i++) {
    const tex = mat[texKeys[i]];
    if (tex && typeof tex.dispose === 'function') tex.dispose();
  }
  if (typeof mat.dispose === 'function') mat.dispose();
}

/** @param {any} rootObj */
function disposeObjectTree(rootObj) {
  if (!rootObj) return;
  const visitedGeoms = new Set();
  const visitedMats = new Set();

  /** @param {any} node */
  const walk = (node) => {
    if (!node) return;
    if (node.geometry && !visitedGeoms.has(node.geometry)) {
      visitedGeoms.add(node.geometry);
      if (typeof node.geometry.dispose === 'function') node.geometry.dispose();
    }
    if (node.material) {
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (let i = 0; i < mats.length; i++) {
        if (mats[i] && !visitedMats.has(mats[i])) {
          visitedMats.add(mats[i]);
          disposeMaterial(mats[i]);
        }
      }
    }
    if (Array.isArray(node.children)) {
      for (let c = 0; c < node.children.length; c++) walk(node.children[c]);
    }
  };

  walk(rootObj);
}

/**
 * Normalize a Three.js Object3D tree into QuickLook CAD mesh payloads,
 * preserving PBR material properties, multi-material groups, and outward winding.
 * @param {any} object3d
 * @param {number} unitScale
 * @param {string} defaultBaseName
 * @param {{ colorSpace?: string }} [options]
 */
export function normalizeObjectToMeshes(object3d, unitScale, defaultBaseName, options) {
  /** @type {any[]} */
  const meshes = [];
  if (!object3d) return meshes;

  const colorSpace = (options && options.colorSpace) ? options.colorSpace : 'srgb';

  if (typeof object3d.updateMatrixWorld === 'function') {
    object3d.updateMatrixWorld(true);
  }

  /** @param {THREE.BufferGeometry} geom @param {any} mat @param {string} name */
  function pushNormalizedGeometry(geom, mat, name) {
    const posAttr = geom.attributes.position;
    if (!posAttr || posAttr.count < 3) return;
    if (!geom.attributes.normal && typeof geom.computeVertexNormals === 'function') {
      geom.computeVertexNormals();
    }
    const normAttr = geom.attributes.normal;
    const idxAttr = geom.index;
    const metrics = computeGeometryMetrics(geom);
    if (metrics.triangles <= 0) return;

    const posCopy = new Float32Array(posAttr.array);
    const normCopy = normAttr ? new Float32Array(normAttr.array) : null;
    /** @type {Uint32Array|null} */
    let idxCopy = null;
    if (idxAttr && idxAttr.array) {
      idxCopy = (idxAttr.array instanceof Uint32Array)
        ? new Uint32Array(idxAttr.array)
        : Uint32Array.from(idxAttr.array);
    }
    const vertexColors = extractVertexColors(geom);
    const matInfo = extractMaterialInfo(mat);

    meshes.push({
      id: meshes.length,
      name,
      color: matInfo.rgb,
      hasOriginalColor: Boolean(matInfo.hasOriginalColor || vertexColors),
      colorSpace,
      material: matInfo.pbr,
      roughness: matInfo.pbr.roughness,
      metalness: matInfo.pbr.metalness,
      opacity: matInfo.pbr.opacity,
      transparent: matInfo.pbr.transparent,
      vertexColors,
      hasVertexColors: Boolean(vertexColors),
      position: posCopy,
      normal: normCopy,
      index: idxCopy,
      edgeIndices: null,
      edgeFeatures: [],
      brepFaces: [],
      triangles: metrics.triangles,
      surfaceAreaMm2: metrics.surfaceAreaMm2,
      areaMm2: metrics.areaMm2,
      volumeMm3: metrics.volumeMm3,
      bbox: metrics.bbox,
      isWatertight: metrics.isWatertight,
      isManifold: metrics.isManifold,
      topologyStatus: metrics.isWatertight ? 'Watertight' : (metrics.isManifold ? 'Open Shell' : 'Non-Manifold')
    });
  }

  let meshIndex = 0;
  /** @param {any} node */
  const collect = (node) => {
    if (node && node.isMesh && node.geometry) {
      meshIndex++;
      const geom = node.geometry.clone();
      let isMirrored = false;

      if (node.matrixWorld) {
        if (typeof node.matrixWorld.determinant === 'function') {
          isMirrored = node.matrixWorld.determinant() < 0;
        }
        geom.applyMatrix4(node.matrixWorld);
      }

      if (unitScale !== 1 && typeof geom.scale === 'function') {
        geom.scale(unitScale, unitScale, unitScale);
        if (unitScale < 0) isMirrored = !isMirrored;
      }

      if (isMirrored) {
        flipGeometryWinding(geom);
      }

      if (!geom.attributes.normal && typeof geom.computeVertexNormals === 'function') {
        geom.computeVertexNormals();
      }

      const baseNodeName = (node.name && node.name.trim()) ? node.name.trim() : (defaultBaseName + '_' + meshIndex);
      const isMultiMat = Array.isArray(node.material) && node.material.length > 1 && Array.isArray(geom.groups) && geom.groups.length > 1;

      if (isMultiMat) {
        for (let g = 0; g < geom.groups.length; g++) {
          const grp = geom.groups[g];
          const mat = node.material[grp.materialIndex || 0] || node.material[0];
          const subGeom = extractGroupGeometry(geom, grp);
          if (subGeom) {
            const matSuffix = (mat && mat.name && mat.name.trim()) ? mat.name.trim() : ('mat_' + g);
            pushNormalizedGeometry(subGeom, mat, `${baseNodeName}_${matSuffix}`);
            subGeom.dispose();
          }
        }
      } else {
        const mat = Array.isArray(node.material) ? node.material[0] : node.material;
        pushNormalizedGeometry(geom, mat, baseNodeName);
      }

      if (typeof geom.dispose === 'function') geom.dispose();
    }

    if (node && Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i++) collect(node.children[i]);
    }
  };

  collect(object3d);
  return meshes;
}

/**
 * Parse a 3MF, OBJ, PLY, GLB, or GLTF buffer into the QuickLook CAD tessellation payload.
 * @param {string} format
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @param {string} [fileName]
 * @param {{ siblingResolver?: (name: string) => Promise<ArrayBuffer|Uint8Array|string|null>, siblingUrlBuilder?: (name: string) => string }} [options]
 */
export async function parse(format, buffer, fileName, options) {
  const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const fmt = String(format || '').toUpperCase();
  const baseName = (fileName ? String(fileName).replace(/\.[^.]+$/, '') : fmt) || 'Mesh';
  const colorSpace = (fmt === 'GLB' || fmt === 'GLTF') ? 'linear' : 'srgb';
  const siblingResolver = options && typeof options.siblingResolver === 'function' ? options.siblingResolver : null;
  const siblingUrlBuilder = options && typeof options.siblingUrlBuilder === 'function' ? options.siblingUrlBuilder : null;

  const finalize = (/** @type {any} */ rootObj, /** @type {number} */ unitScale, /** @type {string} */ sourceUnit) => {
    const meshes = normalizeObjectToMeshes(rootObj, unitScale, baseName, { colorSpace });
    disposeObjectTree(rootObj);

    let totalTriangles = 0;
    let totalArea = 0;
    let totalVol = 0;
    let allWatertight = meshes.length > 0;
    let allManifold = true;

    for (let i = 0; i < meshes.length; i++) {
      totalTriangles += meshes[i].triangles;
      totalArea += meshes[i].areaMm2;
      totalVol += meshes[i].volumeMm3;
      if (!meshes[i].isWatertight) allWatertight = false;
      if (!meshes[i].isManifold) allManifold = false;
    }

    const elapsedMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
    return {
      format: fmt,
      fileName: fileName || (baseName + '.' + fmt.toLowerCase()),
      bufferSize: buffer ? buffer.byteLength : 0,
      elapsedMs,
      meshCount: meshes.length,
      partCount: meshes.length,
      isMultiBody: meshes.length > 1,
      colorSpace,
      sourceUnit: sourceUnit || 'millimeter',
      totalTriangles,
      surfaceAreaMm2: totalArea,
      areaMm2: totalArea,
      volumeMm3: totalVol,
      isWatertight: allWatertight,
      isManifold: allManifold,
      topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
      meshes
    };
  };

  if (fmt === '3MF') {
    // Single 3MF unzip: capture `<model unit="...">` during ThreeMFLoader's own DOMParser call
    /** @type {{ unit: string, scaleToMm: number } | null} */
    let capturedUnit = null;
    const g = /** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : self);
    const origParseFromString = g.DOMParser && g.DOMParser.prototype && g.DOMParser.prototype.parseFromString;
    if (origParseFromString) {
      g.DOMParser.prototype.parseFromString = function (/** @type {string} */ str, /** @type {string} */ type) {
        if (!capturedUnit && typeof str === 'string' && str.indexOf('<model') >= 0) {
          capturedUnit = parseModelUnitFromXml(str.slice(0, 4096));
        }
        return origParseFromString.call(this, str, type);
      };
    }
    let group3mf;
    try {
      const loader3mf = new ThreeMFLoader();
      const ab3mf = (buffer instanceof ArrayBuffer)
        ? buffer
        : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      group3mf = loader3mf.parse(ab3mf);
    } finally {
      if (origParseFromString) {
        g.DOMParser.prototype.parseFromString = origParseFromString;
      }
    }
    const unitInfo = capturedUnit || { unit: 'millimeter', scaleToMm: 1.0 };
    return finalize(group3mf, unitInfo.scaleToMm, unitInfo.unit);
  }

  if (fmt === 'OBJ') {
    const loaderObj = new OBJLoader();
    const textObj = decodeUtf8(buffer);

    // Wire MTLLoader when OBJ references `mtllib` and a siblingResolver is available
    if (siblingResolver) {
      const mtlMatches = Array.from(textObj.matchAll(/^\s*mtllib\s+(.+?)\s*$/gim));
      if (mtlMatches.length > 0) {
        let combinedMtl = '';
        for (const m of mtlMatches) {
          const mtlName = m[1].trim();
          if (!mtlName) continue;
          try {
            const mtlRaw = await siblingResolver(mtlName);
            if (mtlRaw) {
              combinedMtl += (typeof mtlRaw === 'string' ? mtlRaw : decodeUtf8(mtlRaw)) + '\n';
            }
          } catch (err) {
            if (typeof console !== 'undefined' && typeof console.warn === 'function') {
              console.warn('[MeshFormatLoader] Failed loading MTL sibling "' + mtlName + '":', err && err.message ? err.message : err);
            }
          }
        }
        if (combinedMtl.trim()) {
          const mtlLoader = new MTLLoader();
          const materials = mtlLoader.parse(combinedMtl, '');
          materials.preload();
          loaderObj.setMaterials(materials);
        }
      }
    }

    const groupObj = loaderObj.parse(textObj);
    // Tag OBJLoader's default fallback materials when no MTL was bound
    if (!loaderObj.materials) {
      groupObj.traverse((child) => {
        const mesh = /** @type {any} */ (child);
        if (mesh.isMesh && mesh.material) {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (mat && (!mat.name || mat.name === '')) {
              mat.userData = Object.assign({}, mat.userData, { isDefaultFallback: true });
            }
          }
        }
      });
    }
    return finalize(groupObj, 1, 'millimeter');
  }

  if (fmt === 'PLY') {
    const loaderPly = new PLYLoader();
    const abPly = (buffer instanceof ArrayBuffer)
      ? buffer
      : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const geometryPly = loaderPly.parse(abPly);
    if (geometryPly && !geometryPly.attributes.normal) {
      geometryPly.computeVertexNormals();
    }
    const hasVertexColor = Boolean(geometryPly && geometryPly.attributes && geometryPly.attributes.color);
    const matPly = new THREE.MeshStandardMaterial({
      color: 0xb8c2cc,
      vertexColors: hasVertexColor
    });
    // Mark as default fallback so uncolored PLY meshes do NOT falsely report hasOriginalColor: true
    matPly.userData = { isDefaultFallback: true };
    const meshPly = new THREE.Mesh(geometryPly, matPly);
    meshPly.name = baseName;
    return finalize(meshPly, 1, 'millimeter');
  }

  if (fmt === 'GLB' || fmt === 'GLTF') {
    const manager = new THREE.LoadingManager();
    if (siblingUrlBuilder) {
      manager.setURLModifier((url) => {
        if (!url || /^(data:|blob:|https?:)/i.test(url)) return url;
        const clean = url.replace(/^\.?\//, '');
        return siblingUrlBuilder(clean);
      });
    }
    const loaderGltf = new GLTFLoader(manager);
    /** @type {ArrayBuffer | string} */
    let inputGltf;
    if (fmt === 'GLTF') {
      let jsonStr = decodeUtf8(buffer);
      // Inline external `.bin` buffers via siblingResolver when available (works in Worker & Node tests)
      if (siblingResolver) {
        try {
          const gltfJson = JSON.parse(jsonStr);
          let modified = false;
          if (Array.isArray(gltfJson.buffers)) {
            for (const bufDef of gltfJson.buffers) {
              if (bufDef && typeof bufDef.uri === 'string' && !/^(data:|blob:|https?:)/i.test(bufDef.uri)) {
                const sib = await siblingResolver(bufDef.uri);
                if (sib) {
                  const u8 = sib instanceof Uint8Array
                    ? sib
                    : (ArrayBuffer.isView(sib) ? new Uint8Array(sib.buffer, sib.byteOffset, sib.byteLength) : new Uint8Array(/** @type {ArrayBuffer} */ (sib)));
                  bufDef.uri = 'data:application/octet-stream;base64,' + uint8ToBase64(u8);
                  modified = true;
                }
              }
            }
          }
          if (modified) jsonStr = JSON.stringify(gltfJson);
        } catch {
          // Proceed with original GLTF text if JSON pre-pass fails
        }
      }
      inputGltf = jsonStr;
    } else {
      inputGltf = /** @type {ArrayBuffer} */ ((buffer instanceof ArrayBuffer)
        ? buffer
        : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
    }

    return await new Promise((resolve, reject) => {
      loaderGltf.parse(
        inputGltf,
        '',
        (gltf) => {
          const sceneRoot = (gltf && gltf.scene) ? gltf.scene : (gltf && gltf.scenes && gltf.scenes[0]) || null;
          resolve(finalize(sceneRoot, 1000, 'meter'));
        },
        (err) => {
          reject(err instanceof Error ? err : new Error(String((err && err.message) || err || 'glTF parse error')));
        }
      );
    });
  }

  throw new Error('Unsupported mesh format: ' + fmt);
}

export const MeshFormatLoader = {
  parse,
  normalizeObjectToMeshes,
  computeGeometryMetrics,
  detect3mfUnitScale,
  flipGeometryWinding,
  THREEMF_UNIT_TO_MM
};

export default MeshFormatLoader;
