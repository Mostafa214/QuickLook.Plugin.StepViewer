/**
 * QuickLook CAD Studio v4 - Dual Binary/ASCII STL Loader (ES Module)
 *
 * Uses shared `../core/meshTopology.js` for single-pass spatial vertex welding
 * and undirected edge topology analysis (zero duplicate welders).
 */
import { weldMeshVertices, buildEdgeTable } from '../core/meshTopology.js';

const MAX_BINARY_TRAILING_PADDING = 512;
const DEFAULT_COLOR = [0.722, 0.753, 0.800];
const MULTI_SOLID_PALETTE = [
  [0.722, 0.753, 0.800],
  [0.290, 0.545, 0.749],
  [0.761, 0.608, 0.408],
  [0.353, 0.549, 0.463],
  [0.549, 0.408, 0.659],
  [0.659, 0.322, 0.322],
  [0.850, 0.650, 0.250]
];

/** @param {Uint8Array} u8 */
function decodeUtf8Bytes(u8) {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(u8);
  }
  let out = '';
  for (let i = 0; i < u8.length; i++) {
    out += String.fromCharCode(u8[i]);
  }
  return out;
}

/**
 * Fast format discriminator.
 * Byte-length validation precedes ASCII "solid" detection and permits up to 512 bytes
 * of trailing binary padding.
 * @param {ArrayBuffer|ArrayBufferView|null|undefined} buffer
 * @returns {'binary' | 'ascii' | 'invalid'}
 */
export function detectType(buffer) {
  if (!buffer) return 'invalid';

  let arrayBuffer = /** @type {ArrayBuffer} */ (buffer);
  let byteOffset = 0;
  let byteLength = buffer.byteLength;

  if (ArrayBuffer.isView(buffer)) {
    arrayBuffer = /** @type {ArrayBuffer} */ (buffer.buffer);
    byteOffset = buffer.byteOffset;
    byteLength = buffer.byteLength;
  }

  if (byteLength < 84) {
    if (byteLength >= 15) {
      const smallU8 = new Uint8Array(arrayBuffer, byteOffset, byteLength);
      for (let i = 0; i < smallU8.length; i++) {
        if (smallU8[i] === 0) return 'invalid';
      }
      const s = decodeUtf8Bytes(smallU8);
      if (/^[\s\uFEFF]*solid(?:\s|$)/i.test(s) && (/facet\s+normal/i.test(s) || /\bendsolid(?:\s|$)/i.test(s))) {
        return 'ascii';
      }
    }
    return 'invalid';
  }

  const view = new DataView(arrayBuffer, byteOffset, byteLength);
  const triangleCount = view.getUint32(80, true);
  const expectedBinarySize = 84 + triangleCount * 50;

  if (expectedBinarySize === byteLength) {
    return 'binary';
  }
  if (
    triangleCount > 0 &&
    byteLength >= expectedBinarySize &&
    (byteLength - expectedBinarySize) <= MAX_BINARY_TRAILING_PADDING
  ) {
    return 'binary';
  }

  const scanLen = Math.min(byteLength, 8192);
  const u8 = new Uint8Array(arrayBuffer, byteOffset, scanLen);
  for (let j = 0; j < scanLen; j++) {
    if (u8[j] === 0) return 'invalid';
  }

  const preamble = decodeUtf8Bytes(u8);
  if (/^[\s\uFEFF]*solid(?:\s|$)/i.test(preamble) && (/facet\s+normal/i.test(preamble) || /\bendsolid(?:\s|$)/i.test(preamble))) {
    return 'ascii';
  }

  return 'invalid';
}

/**
 * Single-pass spatial vertex welding and undirected edge topology analysis via `meshTopology.js`.
 * @param {Float32Array} positions - 9 floats per triangle (non-indexed)
 * @param {{ includeWelded?: boolean, invTol?: number }} [options]
 */
export function analyzeTopology(positions, options) {
  const numTris = Math.floor(positions.length / 9);
  if (numTris === 0) {
    return {
      isWatertight: false,
      isManifold: false,
      uniqueVertices: 0,
      uniqueEdges: 0,
      boundaryEdges: 0,
      nonManifoldEdges: 0,
      welded: null
    };
  }

  const includeWelded = Boolean(options && options.includeWelded);
  const invTol = (options && typeof options.invTol === 'number' && options.invTol > 0) ? options.invTol : 10000;

  const weld = weldMeshVertices(positions, null, invTol);
  const edgeTable = buildEdgeTable(weld.triVertexIds, weld.triCount);

  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (let e = 0; e < edgeTable.edgeCount; e++) {
    const cnt = edgeTable.eCount[e];
    if (cnt === 1) boundaryEdges++;
    else if (cnt > 2) nonManifoldEdges++;
  }

  const hasEdges = edgeTable.edgeCount > 0;
  const isWatertight = hasEdges && boundaryEdges === 0 && nonManifoldEdges === 0;
  const isManifold = hasEdges && nonManifoldEdges === 0;

  return {
    isWatertight,
    isManifold,
    uniqueVertices: weld.weldedCount,
    uniqueEdges: edgeTable.edgeCount,
    boundaryEdges,
    nonManifoldEdges,
    welded: includeWelded ? {
      weld,
      edgeTable,
      uniqueVertices: weld.weldedCount,
      uniquePositions: weld.weldedPositions,
      triIndices: weld.triVertexIds
    } : null
  };
}

/**
 * Parse 80-byte binary STL header for solid name and optional Materialise Magics COLOR= tag.
 * @param {ArrayBuffer} arrayBuffer @param {number} byteOffset
 */
function parseBinaryHeader(arrayBuffer, byteOffset) {
  const h80 = new Uint8Array(arrayBuffer, byteOffset, 80);
  let end = 0;
  while (end < 80 && h80[end] !== 0) end++;
  const rawText = end > 0 ? decodeUtf8Bytes(h80.subarray(0, end)) : '';
  const trimmed = rawText.trim();

  let hasMaterialiseColor = false;
  let headerColor = null;
  for (let i = 0; i <= 70; i++) {
    if (
      h80[i] === 0x43 && h80[i + 1] === 0x4F && h80[i + 2] === 0x4C &&
      h80[i + 3] === 0x4F && h80[i + 4] === 0x52 && h80[i + 5] === 0x3D
    ) {
      hasMaterialiseColor = true;
      headerColor = [h80[i + 6] / 255.0, h80[i + 7] / 255.0, h80[i + 8] / 255.0];
      break;
    }
  }

  let headerName = '';
  if (trimmed && !trimmed.startsWith('COLOR=') && !trimmed.startsWith('MATERIAL=')) {
    const colorPos = trimmed.indexOf('COLOR=');
    const matPos = trimmed.indexOf('MATERIAL=');
    let cutPos = -1;
    if (colorPos > 0) cutPos = colorPos;
    if (matPos > 0 && (cutPos === -1 || matPos < cutPos)) cutPos = matPos;
    headerName = (cutPos > 0 ? trimmed.slice(0, cutPos) : trimmed).trim();
  }

  return { headerName, hasMaterialiseColor, headerColor };
}

/**
 * @param {ArrayBuffer} arrayBuffer @param {number} byteOffset @param {number} byteLength
 * @param {string|undefined} fileName @param {any} options
 */
function parseBinary(arrayBuffer, byteOffset, byteLength, fileName, options) {
  const view = new DataView(arrayBuffer, byteOffset, byteLength);
  const triangleCount = view.getUint32(80, true);
  const headerInfo = parseBinaryHeader(arrayBuffer, byteOffset);

  const meshName = headerInfo.headerName || fileName || 'STL_Mesh';
  const positions = new Float32Array(triangleCount * 9);
  const normals = new Float32Array(triangleCount * 9);
  /** @type {Float32Array|null} */
  let vertexColors = null;
  let hasFacetColors = false;
  /** @type {number[]|null} */
  let firstFacetColor = null;
  const fallbackColor = headerInfo.headerColor || DEFAULT_COLOR;

  let offset = 84;
  let posIdx = 0;
  let totalVol = 0;
  let totalArea = 0;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (let i = 0; i < triangleCount; i++) {
    let nx = view.getFloat32(offset, true);
    let ny = view.getFloat32(offset + 4, true);
    let nz = view.getFloat32(offset + 8, true);

    const ax = view.getFloat32(offset + 12, true);
    const ay = view.getFloat32(offset + 16, true);
    const az = view.getFloat32(offset + 20, true);

    const bx = view.getFloat32(offset + 24, true);
    const by = view.getFloat32(offset + 28, true);
    const bz = view.getFloat32(offset + 32, true);

    const cx = view.getFloat32(offset + 36, true);
    const cy = view.getFloat32(offset + 40, true);
    const cz = view.getFloat32(offset + 44, true);

    const attr = view.getUint16(offset + 48, true);
    offset += 50;

    if ((attr & 0x8000) !== 0) {
      let cr, cg, cb;
      if (headerInfo.hasMaterialiseColor) {
        cr = (attr & 0x1F) / 31.0;
        cg = ((attr >> 5) & 0x1F) / 31.0;
        cb = ((attr >> 10) & 0x1F) / 31.0;
      } else {
        cr = ((attr >> 10) & 0x1F) / 31.0;
        cg = ((attr >> 5) & 0x1F) / 31.0;
        cb = (attr & 0x1F) / 31.0;
      }

      if (!vertexColors) {
        vertexColors = new Float32Array(triangleCount * 9);
        for (let prev = 0; prev < posIdx; prev += 3) {
          vertexColors[prev] = fallbackColor[0];
          vertexColors[prev + 1] = fallbackColor[1];
          vertexColors[prev + 2] = fallbackColor[2];
        }
        firstFacetColor = [cr, cg, cb];
      }
      hasFacetColors = true;
      vertexColors[posIdx]     = cr; vertexColors[posIdx + 1] = cg; vertexColors[posIdx + 2] = cb;
      vertexColors[posIdx + 3] = cr; vertexColors[posIdx + 4] = cg; vertexColors[posIdx + 5] = cb;
      vertexColors[posIdx + 6] = cr; vertexColors[posIdx + 7] = cg; vertexColors[posIdx + 8] = cb;
    } else if (vertexColors) {
      vertexColors[posIdx]     = fallbackColor[0]; vertexColors[posIdx + 1] = fallbackColor[1]; vertexColors[posIdx + 2] = fallbackColor[2];
      vertexColors[posIdx + 3] = fallbackColor[0]; vertexColors[posIdx + 4] = fallbackColor[1]; vertexColors[posIdx + 5] = fallbackColor[2];
      vertexColors[posIdx + 6] = fallbackColor[0]; vertexColors[posIdx + 7] = fallbackColor[1]; vertexColors[posIdx + 8] = fallbackColor[2];
    }

    positions[posIdx]     = ax; positions[posIdx + 1] = ay; positions[posIdx + 2] = az;
    positions[posIdx + 3] = bx; positions[posIdx + 4] = by; positions[posIdx + 5] = bz;
    positions[posIdx + 6] = cx; positions[posIdx + 7] = cy; positions[posIdx + 8] = cz;

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const crossX = aby * acz - abz * acy;
    const crossY = abz * acx - abx * acz;
    const crossZ = abx * acy - aby * acx;

    const crossLen = Math.hypot(crossX, crossY, crossZ);
    totalArea += 0.5 * crossLen;
    totalVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

    const normLenSq = nx * nx + ny * ny + nz * nz;
    if (normLenSq < 1e-6 || !isFinite(normLenSq)) {
      if (crossLen > 1e-12) {
        const invLen = 1.0 / crossLen;
        nx = crossX * invLen; ny = crossY * invLen; nz = crossZ * invLen;
      } else {
        nx = 0; ny = 0; nz = 1;
      }
    } else if (Math.abs(normLenSq - 1.0) > 1e-4) {
      const invL = 1.0 / Math.sqrt(normLenSq);
      nx *= invL; ny *= invL; nz *= invL;
    }

    normals[posIdx]     = nx; normals[posIdx + 1] = ny; normals[posIdx + 2] = nz;
    normals[posIdx + 3] = nx; normals[posIdx + 4] = ny; normals[posIdx + 5] = nz;
    normals[posIdx + 6] = nx; normals[posIdx + 7] = ny; normals[posIdx + 8] = nz;

    posIdx += 9;

    if (ax < minX) minX = ax; if (ax > maxX) maxX = ax;
    if (ay < minY) minY = ay; if (ay > maxY) maxY = ay;
    if (az < minZ) minZ = az; if (az > maxZ) maxZ = az;

    if (bx < minX) minX = bx; if (bx > maxX) maxX = bx;
    if (by < minY) minY = by; if (by > maxY) maxY = by;
    if (bz < minZ) minZ = bz; if (bz > maxZ) maxZ = bz;

    if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
    if (cz < minZ) minZ = cz; if (cz > maxZ) maxZ = cz;
  }

  if (triangleCount === 0) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }

  const skipTopology = Boolean(options && options.skipTopology);
  const topo = skipTopology
    ? { isWatertight: true, isManifold: true, uniqueVertices: 0, uniqueEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0, welded: null }
    : analyzeTopology(positions, options);

  const meshColor = firstFacetColor || headerInfo.headerColor || DEFAULT_COLOR.slice();
  /** @type {Record<string, any>} */
  const meshObj = {
    id: 0,
    name: meshName,
    color: meshColor,
    hasOriginalColor: Boolean(hasFacetColors || headerInfo.headerColor),
    vertexColors,
    hasVertexColors: hasFacetColors,
    position: positions,
    normal: normals,
    index: null,
    edgeIndices: null,
    edgeFeatures: [],
    brepFaces: [],
    triangles: triangleCount,
    volumeMm3: Math.abs(totalVol),
    areaMm2: totalArea,
    surfaceAreaMm2: totalArea,
    bbox: {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      size: [maxX - minX, maxY - minY, maxZ - minZ]
    },
    isWatertight: topo.isWatertight,
    isManifold: topo.isManifold,
    topologyStatus: topo.isWatertight ? 'Watertight' : (topo.isManifold ? 'Open Shell' : 'Non-Manifold')
  };
  if (topo.welded) {
    meshObj._weldedTopology = topo.welded;
  }

  return {
    format: 'STL',
    fileName,
    meshes: [meshObj],
    totalTriangles: triangleCount,
    isWatertight: topo.isWatertight,
    isManifold: topo.isManifold,
    topologyStatus: meshObj.topologyStatus,
    volumeMm3: Math.abs(totalVol),
    areaMm2: totalArea,
    surfaceAreaMm2: totalArea
  };
}

/** @param {string} line @param {number} startIdx @param {number[]} outArr */
function parseThreeFloats(line, startIdx, outArr) {
  const len = line.length;
  let p = startIdx;
  for (let n = 0; n < 3; n++) {
    while (p < len && line.charCodeAt(p) <= 32) p++;
    if (p >= len) return false;
    const tokStart = p;
    while (p < len && line.charCodeAt(p) > 32) p++;
    const val = Number(line.slice(tokStart, p));
    if (!isFinite(val)) return false;
    outArr[n] = val;
  }
  return true;
}

/**
 * @param {ArrayBuffer} arrayBuffer @param {number} byteOffset @param {number} byteLength
 * @param {string|undefined} fileName @param {any} options
 */
function parseAscii(arrayBuffer, byteOffset, byteLength, fileName, options) {
  let text = decodeUtf8Bytes(new Uint8Array(arrayBuffer, byteOffset, byteLength));
  if (text.length > 0 && text.charCodeAt(0) === 0xFEFF) {
    text = text.slice(1);
  }
  const textLen = text.length;
  const skipTopology = Boolean(options && options.skipTopology);

  /** @type {any[]} */
  const solids = [];
  /** @type {any} */
  let curSolid = null;

  /** @param {string} name */
  function createSolid(name) {
    const initialCap = 256;
    return {
      name,
      capTris: initialCap,
      triCount: 0,
      positions: new Float32Array(initialCap * 9),
      normals: new Float32Array(initialCap * 9),
      totalVol: 0,
      totalArea: 0,
      minX: Infinity, minY: Infinity, minZ: Infinity,
      maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity
    };
  }

  /** @param {any} solid */
  function ensureCapacity(solid) {
    if (solid.triCount < solid.capTris) return;
    const nextCap = solid.capTris * 2;
    const nextPos = new Float32Array(nextCap * 9);
    nextPos.set(solid.positions);
    const nextNorm = new Float32Array(nextCap * 9);
    nextNorm.set(solid.normals);
    solid.positions = nextPos;
    solid.normals = nextNorm;
    solid.capTris = nextCap;
  }

  /** @param {any} solid */
  function finalizeSolid(solid) {
    if (!solid || solid.triCount === 0) return;
    const usedFloats = solid.triCount * 9;
    if (usedFloats < solid.positions.length) {
      solid.positions = solid.positions.slice(0, usedFloats);
      solid.normals = solid.normals.slice(0, usedFloats);
    }
    solids.push(solid);
  }

  const fnBuf = [0, 0, 0];
  const vBuf = [0, 0, 0];
  const triVerts = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  let vertCount = 0;
  let curNx = 0, curNy = 0, curNz = 0;

  let lineStart = 0;
  while (lineStart < textLen) {
    const lfIdx = text.indexOf('\n', lineStart);
    const crIdx = text.indexOf('\r', lineStart);
    let lineEnd;
    let nextStart;
    if (crIdx !== -1 && (lfIdx === -1 || crIdx < lfIdx)) {
      lineEnd = crIdx;
      nextStart = (crIdx + 1 < textLen && text.charCodeAt(crIdx + 1) === 10) ? crIdx + 2 : crIdx + 1;
    } else if (lfIdx !== -1) {
      lineEnd = lfIdx;
      nextStart = lfIdx + 1;
    } else {
      lineEnd = textLen;
      nextStart = textLen;
    }

    let s = lineStart;
    let e = lineEnd;
    while (s < e && text.charCodeAt(s) <= 32) s++;
    while (e > s && text.charCodeAt(e - 1) <= 32) e--;

    lineStart = nextStart;
    if (s >= e) continue;

    const line = text.slice(s, e);
    const firstChar = line.charCodeAt(0) | 32;

    if (firstChar === 118) { // 'v' -> vertex
      if (line.length >= 7 && line.slice(0, 6).toLowerCase() === 'vertex' && line.charCodeAt(6) <= 32) {
        if (!curSolid) {
          curSolid = createSolid('');
        }
        if (parseThreeFloats(line, 6, vBuf)) {
          if (vertCount < 3) {
            triVerts[vertCount * 3] = vBuf[0];
            triVerts[vertCount * 3 + 1] = vBuf[1];
            triVerts[vertCount * 3 + 2] = vBuf[2];
            vertCount++;
          }
          if (vertCount === 3) {
            ensureCapacity(curSolid);
            const posIdx = curSolid.triCount * 9;
            const ax = triVerts[0], ay = triVerts[1], az = triVerts[2];
            const bx = triVerts[3], by = triVerts[4], bz = triVerts[5];
            const cx = triVerts[6], cy = triVerts[7], cz = triVerts[8];

            curSolid.positions[posIdx]     = ax; curSolid.positions[posIdx + 1] = ay; curSolid.positions[posIdx + 2] = az;
            curSolid.positions[posIdx + 3] = bx; curSolid.positions[posIdx + 4] = by; curSolid.positions[posIdx + 5] = bz;
            curSolid.positions[posIdx + 6] = cx; curSolid.positions[posIdx + 7] = cy; curSolid.positions[posIdx + 8] = cz;

            const abx = bx - ax, aby = by - ay, abz = bz - az;
            const acx = cx - ax, acy = cy - ay, acz = cz - az;
            const crossX = aby * acz - abz * acy;
            const crossY = abz * acx - abx * acz;
            const crossZ = abx * acy - aby * acx;
            const crossLen = Math.hypot(crossX, crossY, crossZ);
            curSolid.totalArea += 0.5 * crossLen;
            curSolid.totalVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

            let nx = curNx, ny = curNy, nz = curNz;
            const normLenSq = nx * nx + ny * ny + nz * nz;
            if (normLenSq < 1e-6 || !isFinite(normLenSq)) {
              if (crossLen > 1e-12) {
                const invLen = 1.0 / crossLen;
                nx = crossX * invLen; ny = crossY * invLen; nz = crossZ * invLen;
              } else {
                nx = 0; ny = 0; nz = 1;
              }
            } else if (Math.abs(normLenSq - 1.0) > 1e-4) {
              const invL = 1.0 / Math.sqrt(normLenSq);
              nx *= invL; ny *= invL; nz *= invL;
            }

            curSolid.normals[posIdx]     = nx; curSolid.normals[posIdx + 1] = ny; curSolid.normals[posIdx + 2] = nz;
            curSolid.normals[posIdx + 3] = nx; curSolid.normals[posIdx + 4] = ny; curSolid.normals[posIdx + 5] = nz;
            curSolid.normals[posIdx + 6] = nx; curSolid.normals[posIdx + 7] = ny; curSolid.normals[posIdx + 8] = nz;

            if (ax < curSolid.minX) curSolid.minX = ax; if (ax > curSolid.maxX) curSolid.maxX = ax;
            if (ay < curSolid.minY) curSolid.minY = ay; if (ay > curSolid.maxY) curSolid.maxY = ay;
            if (az < curSolid.minZ) curSolid.minZ = az; if (az > curSolid.maxZ) curSolid.maxZ = az;

            if (bx < curSolid.minX) curSolid.minX = bx; if (bx > curSolid.maxX) curSolid.maxX = bx;
            if (by < curSolid.minY) curSolid.minY = by; if (by > curSolid.maxY) curSolid.maxY = by;
            if (bz < curSolid.minZ) curSolid.minZ = bz; if (bz > curSolid.maxZ) curSolid.maxZ = bz;

            if (cx < curSolid.minX) curSolid.minX = cx; if (cx > curSolid.maxX) curSolid.maxX = cx;
            if (cy < curSolid.minY) curSolid.minY = cy; if (cy > curSolid.maxY) curSolid.maxY = cy;
            if (cz < curSolid.minZ) curSolid.minZ = cz; if (cz > curSolid.maxZ) curSolid.maxZ = cz;

            curSolid.triCount++;
            vertCount = 0;
          }
        }
      }
    } else if (firstChar === 102) { // 'f' -> facet normal
      if (line.length >= 12 && line.slice(0, 5).toLowerCase() === 'facet' && line.charCodeAt(5) <= 32) {
        const normPos = line.toLowerCase().indexOf('normal', 5);
        if (normPos >= 5 && parseThreeFloats(line, normPos + 6, fnBuf)) {
          curNx = fnBuf[0];
          curNy = fnBuf[1];
          curNz = fnBuf[2];
        } else {
          curNx = 0; curNy = 0; curNz = 0;
        }
        vertCount = 0;
      }
    } else if (firstChar === 115) { // 's' -> solid
      if (line.length >= 5 && line.slice(0, 5).toLowerCase() === 'solid' && (line.length === 5 || line.charCodeAt(5) <= 32)) {
        if (curSolid && curSolid.triCount > 0) {
          finalizeSolid(curSolid);
        }
        const solidName = line.length > 5 ? line.slice(5).trim() : '';
        curSolid = createSolid(solidName);
        vertCount = 0;
      }
    } else if (firstChar === 101) { // 'e' -> endsolid / endfacet
      if (line.length >= 8 && line.slice(0, 8).toLowerCase() === 'endsolid' && (line.length === 8 || line.charCodeAt(8) <= 32)) {
        if (curSolid && curSolid.triCount > 0) {
          finalizeSolid(curSolid);
        }
        curSolid = null;
        vertCount = 0;
      }
    }
  }

  if (curSolid && curSolid.triCount > 0) {
    finalizeSolid(curSolid);
  }

  if (solids.length === 0) {
    throw new Error('Invalid STL file: No valid facet triangles found');
  }

  const meshes = [];
  let totalTriangles = 0;
  let totalVol = 0;
  let totalArea = 0;
  let allWatertight = true;
  let allManifold = true;

  for (let idx = 0; idx < solids.length; idx++) {
    const sol = solids[idx];
    const topo = skipTopology
      ? { isWatertight: true, isManifold: true, uniqueVertices: 0, uniqueEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0, welded: null }
      : analyzeTopology(sol.positions, options);

    const resolvedName = sol.name || (solids.length === 1 ? (fileName || 'STL_Mesh') : ('Solid_' + (idx + 1)));
    const meshColor = solids.length === 1
      ? DEFAULT_COLOR.slice()
      : MULTI_SOLID_PALETTE[idx % MULTI_SOLID_PALETTE.length].slice();

    const absVol = Math.abs(sol.totalVol);
    totalTriangles += sol.triCount;
    totalVol += absVol;
    totalArea += sol.totalArea;
    if (!topo.isWatertight) allWatertight = false;
    if (!topo.isManifold) allManifold = false;

    /** @type {Record<string, any>} */
    const mObj = {
      id: idx,
      name: resolvedName,
      color: meshColor,
      hasOriginalColor: false,
      vertexColors: null,
      hasVertexColors: false,
      position: sol.positions,
      normal: sol.normals,
      index: null,
      edgeIndices: null,
      edgeFeatures: [],
      brepFaces: [],
      triangles: sol.triCount,
      volumeMm3: absVol,
      areaMm2: sol.totalArea,
      surfaceAreaMm2: sol.totalArea,
      bbox: {
        min: [sol.minX, sol.minY, sol.minZ],
        max: [sol.maxX, sol.maxY, sol.maxZ],
        size: [sol.maxX - sol.minX, sol.maxY - sol.minY, sol.maxZ - sol.minZ]
      },
      isWatertight: topo.isWatertight,
      isManifold: topo.isManifold,
      topologyStatus: topo.isWatertight ? 'Watertight' : (topo.isManifold ? 'Open Shell' : 'Non-Manifold')
    };
    if (topo.welded) {
      mObj._weldedTopology = topo.welded;
    }
    meshes.push(mObj);
  }

  return {
    format: 'STL',
    fileName,
    meshes,
    totalTriangles,
    isWatertight: allWatertight,
    isManifold: allManifold,
    topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
    volumeMm3: totalVol,
    areaMm2: totalArea,
    surfaceAreaMm2: totalArea
  };
}

/**
 * Main entry point: parses Binary or ASCII STL ArrayBuffer into tessellation payload.
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @param {string} [fileName]
 * @param {{ skipTopology?: boolean, includeWelded?: boolean, invTol?: number }} [options]
 */
export function parse(buffer, fileName, options) {
  const tStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

  let arrayBuffer = /** @type {ArrayBuffer} */ (buffer);
  let byteOffset = 0;
  let byteLength = buffer ? buffer.byteLength : 0;

  if (ArrayBuffer.isView(buffer)) {
    arrayBuffer = /** @type {ArrayBuffer} */ (buffer.buffer);
    byteOffset = buffer.byteOffset;
    byteLength = buffer.byteLength;
  }

  const type = detectType(buffer);

  /** @type {Record<string, any>} */
  let result;
  if (type === 'binary') {
    result = parseBinary(arrayBuffer, byteOffset, byteLength, fileName, options);
  } else if (type === 'ascii') {
    result = parseAscii(arrayBuffer, byteOffset, byteLength, fileName, options);
  } else {
    throw new Error('Invalid STL file: Not a valid Binary (size mismatch) or ASCII (missing solid/facet structure) STL.');
  }

  const tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  result.elapsedMs = Math.round(tEnd - tStart);
  result.bufferSize = byteLength;
  result.meshCount = result.meshes.length;
  result.isMultiBody = result.meshCount > 1;

  return result;
}

export const StlLoader = {
  parse,
  detectType,
  analyzeTopology
};

export default StlLoader;
