/**
 * QuickLook CAD Studio - Zero-Dependency Dual Binary/ASCII STL Loader (v3.0)
 * File: Assets/js/stlLoader.js
 *
 * Capabilities:
 * 1. Dual-Format Detection: Byte-length precedence (with <=512B trailing padding tolerance)
 *    prevents misclassifying binary STLs with "solid" headers.
 * 2. High-Performance Binary Single-Pass: Direct DataView extraction + 15-bit VisCAM/Materialise
 *    per-facet attribute color decoding when bit 15 is set.
 * 3. Linear Multi-Solid ASCII Line Scanner: O(N) zero-backtracking parser supporting multiple
 *    `solid ... endsolid` blocks with trimmed standalone ArrayBuffers before Worker transfer.
 * 4. Degenerate Normal Recovery: Automatic fallback using normalized cross product (b-a) x (c-a).
 * 5. In-Pass Analytical Physics: Exact signed volume via Gauss divergence theorem, surface area, and AABB.
 * 6. Zero-Allocation TypedArray Spatial Topology: 0.1 um Float64 vertex welding + collision-free
 *    (u, v) Int32 pair hash table (no 2^26 overflow, no string allocations).
 */
(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.StlLoader = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_BINARY_TRAILING_PADDING = 512;
  var DEFAULT_COLOR = [0.722, 0.753, 0.800];
  var MULTI_SOLID_PALETTE = [
    [0.722, 0.753, 0.800],
    [0.290, 0.545, 0.749],
    [0.761, 0.608, 0.408],
    [0.353, 0.549, 0.463],
    [0.549, 0.408, 0.659],
    [0.659, 0.322, 0.322],
    [0.850, 0.650, 0.250]
  ];

  function nextPowerOfTwo(v) {
    var p = 1;
    while (p < v && p < 0x40000000) p <<= 1;
    return p;
  }

  function decodeUtf8Bytes(u8) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(u8);
    }
    var out = '';
    for (var i = 0; i < u8.length; i++) {
      out += String.fromCharCode(u8[i]);
    }
    return out;
  }

  /**
   * Fast format discriminator.
   * Byte-length validation precedes ASCII "solid" detection and permits up to 512 bytes
   * of trailing binary padding.
   * @param {ArrayBuffer|Uint8Array} buffer
   * @returns {'binary' | 'ascii' | 'invalid'}
   */
  function detectType(buffer) {
    if (!buffer) return 'invalid';

    var arrayBuffer = buffer;
    var byteOffset = 0;
    var byteLength = buffer.byteLength;

    if (buffer instanceof Uint8Array || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(buffer))) {
      arrayBuffer = buffer.buffer;
      byteOffset = buffer.byteOffset;
      byteLength = buffer.byteLength;
    }

    if (byteLength < 84) {
      if (byteLength >= 6) {
        var smallU8 = new Uint8Array(arrayBuffer, byteOffset, byteLength);
        for (var i = 0; i < smallU8.length; i++) {
          if (smallU8[i] === 0) return 'invalid';
        }
        var s = decodeUtf8Bytes(smallU8);
        if (/^\s*solid\b/i.test(s) && (/facet\s+normal/i.test(s) || /endsolid/i.test(s))) {
          return 'ascii';
        }
      }
      return 'invalid';
    }

    // Binary check: exact match OR non-empty binary STL with <= 512 trailing padding bytes
    var view = new DataView(arrayBuffer, byteOffset, byteLength);
    var triangleCount = view.getUint32(80, true);
    var expectedBinarySize = 84 + triangleCount * 50;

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

    // ASCII heuristic: verify absence of null bytes in preamble and check for keywords
    var scanLen = Math.min(byteLength, 8192);
    var u8 = new Uint8Array(arrayBuffer, byteOffset, scanLen);
    for (var j = 0; j < scanLen; j++) {
      if (u8[j] === 0) return 'invalid';
    }

    var preamble = decodeUtf8Bytes(u8);
    if (/^\s*solid\b/i.test(preamble) && (/facet\s+normal/i.test(preamble) || /endsolid/i.test(preamble))) {
      return 'ascii';
    }

    return 'invalid';
  }

  /**
   * High-performance zero-allocation spatial vertex welding and undirected edge topology analysis.
   * Uses Float64 quantized coordinates (no Int32 overflow at 10^6 mm) and a flat (u, v) Int32 pair
   * open-addressed hash table (no 2^26 collision, no string allocations).
   *
   * @param {Float32Array} positions - 9 floats per triangle (non-indexed)
   * @param {{ includeWelded?: boolean }} [options]
   */
  function analyzeTopology(positions, options) {
    var numTris = Math.floor(positions.length / 9);
    if (numTris === 0) {
      return {
        isWatertight: false,
        isManifold: false,
        uniqueVertices: 0,
        uniqueEdges: 0,
        boundaryEdges: 0,
        nonManifoldEdges: 0
      };
    }

    var includeWelded = Boolean(options && options.includeWelded);
    var invTol = 10000; // 0.1 micron precision (10^-4 mm)
    var maxVerts = numTris * 3;

    // 1. Flat open-addressed chained spatial vertex welding table
    var vertTableSize = nextPowerOfTwo(Math.max(1024, maxVerts * 2));
    var vertMask = vertTableSize - 1;
    var vertHead = new Int32Array(vertTableSize);
    vertHead.fill(-1);
    var vertNext = new Int32Array(maxVerts);
    var qxArr = new Float64Array(maxVerts);
    var qyArr = new Float64Array(maxVerts);
    var qzArr = new Float64Array(maxVerts);
    var uniquePositions = includeWelded ? new Float32Array(maxVerts * 3) : null;
    var triIndices = includeWelded ? new Uint32Array(maxVerts) : null;
    var nextVertId = 0;

    function getSpatialId(x, y, z) {
      var qx = Math.round(x * invTol);
      var qy = Math.round(y * invTol);
      var qz = Math.round(z * invTol);

      var hx = (qx | 0) ^ (Math.floor(qx / 4294967296) | 0);
      var hy = (qy | 0) ^ (Math.floor(qy / 4294967296) | 0);
      var hz = (qz | 0) ^ (Math.floor(qz / 4294967296) | 0);
      var h = (Math.imul(hx, 73856093) ^ Math.imul(hy, 19349663) ^ Math.imul(hz, 83492791)) & vertMask;

      var cur = vertHead[h];
      while (cur !== -1) {
        if (qxArr[cur] === qx && qyArr[cur] === qy && qzArr[cur] === qz) {
          return cur;
        }
        cur = vertNext[cur];
      }

      var id = nextVertId++;
      qxArr[id] = qx;
      qyArr[id] = qy;
      qzArr[id] = qz;
      if (uniquePositions) {
        uniquePositions[id * 3] = x;
        uniquePositions[id * 3 + 1] = y;
        uniquePositions[id * 3 + 2] = z;
      }
      vertNext[id] = vertHead[h];
      vertHead[h] = id;
      return id;
    }

    // 2. Flat open-addressed (u, v) Int32 pair hash table for undirected edges
    var edgeTableSize = nextPowerOfTwo(Math.max(1024, numTris * 4));
    var edgeMask = edgeTableSize - 1;
    var edgeU = new Int32Array(edgeTableSize);
    edgeU.fill(-1);
    var edgeV = new Int32Array(edgeTableSize);
    var edgeCounts = new Uint32Array(edgeTableSize);
    var uniqueEdges = 0;

    function addUndirectedEdge(a, b) {
      var u = a < b ? a : b;
      var v = a < b ? b : a;
      var slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & edgeMask;
      while (true) {
        var existingU = edgeU[slot];
        if (existingU === -1) {
          edgeU[slot] = u;
          edgeV[slot] = v;
          edgeCounts[slot] = 1;
          uniqueEdges++;
          return;
        }
        if (existingU === u && edgeV[slot] === v) {
          edgeCounts[slot]++;
          return;
        }
        slot = (slot + 1) & edgeMask;
      }
    }

    for (var i = 0; i < numTris; i++) {
      var p = i * 9;
      var v0 = getSpatialId(positions[p],     positions[p + 1], positions[p + 2]);
      var v1 = getSpatialId(positions[p + 3], positions[p + 4], positions[p + 5]);
      var v2 = getSpatialId(positions[p + 6], positions[p + 7], positions[p + 8]);

      if (triIndices) {
        triIndices[i * 3] = v0;
        triIndices[i * 3 + 1] = v1;
        triIndices[i * 3 + 2] = v2;
      }

      if (v0 === v1 || v1 === v2 || v2 === v0) continue;

      addUndirectedEdge(v0, v1);
      addUndirectedEdge(v1, v2);
      addUndirectedEdge(v2, v0);
    }

    var isWatertight = uniqueEdges > 0;
    var isManifold = uniqueEdges > 0;
    var boundaryEdges = 0;
    var nonManifoldEdges = 0;

    for (var s = 0; s < edgeTableSize; s++) {
      var cnt = edgeCounts[s];
      if (cnt === 0) continue;
      if (cnt !== 2) {
        isWatertight = false;
        if (cnt === 1) {
          boundaryEdges++;
        } else if (cnt > 2) {
          isManifold = false;
          nonManifoldEdges++;
        }
      }
    }

    var result = {
      isWatertight: isWatertight,
      isManifold: isManifold,
      uniqueVertices: nextVertId,
      uniqueEdges: uniqueEdges,
      boundaryEdges: boundaryEdges,
      nonManifoldEdges: nonManifoldEdges
    };

    if (includeWelded) {
      result.welded = {
        uniqueVertices: nextVertId,
        uniquePositions: uniquePositions.slice(0, nextVertId * 3),
        triIndices: triIndices
      };
    }

    return result;
  }

  /**
   * Parse 80-byte binary STL header for solid name and optional Materialise Magics COLOR= tag.
   */
  function parseBinaryHeader(arrayBuffer, byteOffset) {
    var h80 = new Uint8Array(arrayBuffer, byteOffset, 80);
    var end = 0;
    while (end < 80 && h80[end] !== 0) end++;
    var rawText = end > 0 ? decodeUtf8Bytes(h80.subarray(0, end)) : '';
    var trimmed = rawText.trim();

    var hasMaterialiseColor = false;
    var headerColor = null;
    // Scan raw bytes for ASCII "COLOR=" (Materialise Magics convention)
    for (var i = 0; i <= 70; i++) {
      if (
        h80[i] === 0x43 && h80[i + 1] === 0x4F && h80[i + 2] === 0x4C &&
        h80[i + 3] === 0x4F && h80[i + 4] === 0x52 && h80[i + 5] === 0x3D
      ) {
        hasMaterialiseColor = true;
        headerColor = [h80[i + 6] / 255.0, h80[i + 7] / 255.0, h80[i + 8] / 255.0];
        break;
      }
    }

    var headerName = '';
    if (trimmed && !trimmed.startsWith('COLOR=') && !trimmed.startsWith('MATERIAL=')) {
      headerName = trimmed;
    }

    return {
      headerName: headerName,
      hasMaterialiseColor: hasMaterialiseColor,
      headerColor: headerColor
    };
  }

  /**
   * Single-pass binary STL parser with 15-bit VisCAM / Materialise per-facet color extraction.
   */
  function parseBinary(arrayBuffer, byteOffset, byteLength, fileName, options) {
    var view = new DataView(arrayBuffer, byteOffset, byteLength);
    var triangleCount = view.getUint32(80, true);
    var headerInfo = parseBinaryHeader(arrayBuffer, byteOffset);

    var meshName = headerInfo.headerName || fileName || 'STL_Mesh';
    var positions = new Float32Array(triangleCount * 9);
    var normals = new Float32Array(triangleCount * 9);
    var vertexColors = null;
    var hasFacetColors = false;
    var firstFacetColor = null;
    var fallbackColor = headerInfo.headerColor || DEFAULT_COLOR;

    var offset = 84;
    var posIdx = 0;
    var totalVol = 0;
    var totalArea = 0;

    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (var i = 0; i < triangleCount; i++) {
      var nx = view.getFloat32(offset, true);
      var ny = view.getFloat32(offset + 4, true);
      var nz = view.getFloat32(offset + 8, true);

      var ax = view.getFloat32(offset + 12, true);
      var ay = view.getFloat32(offset + 16, true);
      var az = view.getFloat32(offset + 20, true);

      var bx = view.getFloat32(offset + 24, true);
      var by = view.getFloat32(offset + 28, true);
      var bz = view.getFloat32(offset + 32, true);

      var cx = view.getFloat32(offset + 36, true);
      var cy = view.getFloat32(offset + 40, true);
      var cz = view.getFloat32(offset + 44, true);

      var attr = view.getUint16(offset + 48, true);
      offset += 50;

      // 15-bit VisCAM/Materialise color decoding when bit 15 is set
      if ((attr & 0x8000) !== 0) {
        var cr, cg, cb;
        if (headerInfo.hasMaterialiseColor) {
          // Materialise Magics BGR555 (bits 0-4 R, 5-9 G, 10-14 B)
          cr = (attr & 0x1F) / 31.0;
          cg = ((attr >> 5) & 0x1F) / 31.0;
          cb = ((attr >> 10) & 0x1F) / 31.0;
        } else {
          // VisCAM / SolidView RGB555 (bits 10-14 R, 5-9 G, 0-4 B)
          cr = ((attr >> 10) & 0x1F) / 31.0;
          cg = ((attr >> 5) & 0x1F) / 31.0;
          cb = (attr & 0x1F) / 31.0;
        }

        if (!vertexColors) {
          vertexColors = new Float32Array(triangleCount * 9);
          for (var prev = 0; prev < posIdx; prev += 3) {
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

      var abx = bx - ax, aby = by - ay, abz = bz - az;
      var acx = cx - ax, acy = cy - ay, acz = cz - az;
      var crossX = aby * acz - abz * acy;
      var crossY = abz * acx - abx * acz;
      var crossZ = abx * acy - aby * acx;

      var crossLen = Math.hypot(crossX, crossY, crossZ);
      totalArea += 0.5 * crossLen;
      totalVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

      var normLenSq = nx * nx + ny * ny + nz * nz;
      if (normLenSq < 1e-6 || !isFinite(normLenSq)) {
        if (crossLen > 1e-12) {
          var invLen = 1.0 / crossLen;
          nx = crossX * invLen; ny = crossY * invLen; nz = crossZ * invLen;
        } else {
          nx = 0; ny = 0; nz = 1;
        }
      } else if (Math.abs(normLenSq - 1.0) > 1e-4) {
        var invL = 1.0 / Math.sqrt(normLenSq);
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

    var skipTopology = Boolean(options && options.skipTopology);
    var topo = skipTopology
      ? { isWatertight: true, isManifold: true, uniqueVertices: 0, uniqueEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0 }
      : analyzeTopology(positions, options);

    var meshColor = firstFacetColor || headerInfo.headerColor || DEFAULT_COLOR.slice();
    var meshObj = {
      id: 0,
      name: meshName,
      color: meshColor,
      hasOriginalColor: Boolean(hasFacetColors || headerInfo.headerColor),
      vertexColors: vertexColors,
      hasVertexColors: hasFacetColors,
      position: positions,
      normal: normals,
      index: null,
      edgeIndices: null,
      edgeFeatures: [],
      brepFaces: [],
      volumeMm3: Math.abs(totalVol),
      areaMm2: totalArea,
      bbox: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ]
      },
      isWatertight: topo.isWatertight,
      isManifold: topo.isManifold
    };
    if (topo.welded) {
      meshObj._weldedTopology = topo.welded;
    }

    return {
      format: 'STL',
      fileName: fileName,
      meshes: [meshObj],
      totalTriangles: triangleCount,
      isWatertight: topo.isWatertight,
      isManifold: topo.isManifold,
      volumeMm3: Math.abs(totalVol),
      areaMm2: totalArea
    };
  }

  /**
   * Parse 3 whitespace-separated floating-point numbers from a line slice without regex allocations.
   */
  function parseThreeFloats(line, startIdx, outArr) {
    var len = line.length;
    var p = startIdx;
    for (var n = 0; n < 3; n++) {
      while (p < len && line.charCodeAt(p) <= 32) p++;
      if (p >= len) return false;
      var tokStart = p;
      while (p < len && line.charCodeAt(p) > 32) p++;
      var val = Number(line.slice(tokStart, p));
      if (!isFinite(val)) return false;
      outArr[n] = val;
    }
    return true;
  }

  /**
   * Linear O(N) line-scanner ASCII STL parser supporting multi-solid files (`solid A ... endsolid A ... solid B`)
   * without full-file backtracking regex or 2x split() array spikes.
   * Always trims/slices oversized backing ArrayBuffers before returning.
   */
  function parseAscii(arrayBuffer, byteOffset, byteLength, fileName, options) {
    var text = decodeUtf8Bytes(new Uint8Array(arrayBuffer, byteOffset, byteLength));
    var textLen = text.length;
    var skipTopology = Boolean(options && options.skipTopology);

    var solids = [];
    var curSolid = null;

    function createSolid(name) {
      var initialCap = 256;
      return {
        name: name,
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

    function ensureCapacity(solid) {
      if (solid.triCount < solid.capTris) return;
      var nextCap = solid.capTris * 2;
      var nextPos = new Float32Array(nextCap * 9);
      nextPos.set(solid.positions);
      var nextNorm = new Float32Array(nextCap * 9);
      nextNorm.set(solid.normals);
      solid.positions = nextPos;
      solid.normals = nextNorm;
      solid.capTris = nextCap;
    }

    function finalizeSolid(solid) {
      if (!solid || solid.triCount === 0) return;
      var usedFloats = solid.triCount * 9;
      // Slice (NOT subarray) so backing ArrayBuffer is exact-sized before Worker transfer
      if (usedFloats < solid.positions.length) {
        solid.positions = solid.positions.slice(0, usedFloats);
        solid.normals = solid.normals.slice(0, usedFloats);
      }
      solids.push(solid);
    }

    var fnBuf = [0, 0, 0];
    var vBuf = [0, 0, 0];
    var triVerts = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    var vertCount = 0;
    var curNx = 0, curNy = 0, curNz = 0;

    var lineStart = 0;
    while (lineStart < textLen) {
      var nlIdx = text.indexOf('\n', lineStart);
      var lineEnd = nlIdx === -1 ? textLen : nlIdx;
      var nextStart = nlIdx === -1 ? textLen : nlIdx + 1;

      // Trim leading & trailing ASCII whitespace
      var s = lineStart;
      var e = lineEnd;
      while (s < e && text.charCodeAt(s) <= 32) s++;
      while (e > s && text.charCodeAt(e - 1) <= 32) e--;

      lineStart = nextStart;
      if (s >= e) continue;

      var line = text.slice(s, e);
      var firstChar = line.charCodeAt(0) | 32; // lowercase ASCII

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
              var posIdx = curSolid.triCount * 9;
              var ax = triVerts[0], ay = triVerts[1], az = triVerts[2];
              var bx = triVerts[3], by = triVerts[4], bz = triVerts[5];
              var cx = triVerts[6], cy = triVerts[7], cz = triVerts[8];

              curSolid.positions[posIdx]     = ax; curSolid.positions[posIdx + 1] = ay; curSolid.positions[posIdx + 2] = az;
              curSolid.positions[posIdx + 3] = bx; curSolid.positions[posIdx + 4] = by; curSolid.positions[posIdx + 5] = bz;
              curSolid.positions[posIdx + 6] = cx; curSolid.positions[posIdx + 7] = cy; curSolid.positions[posIdx + 8] = cz;

              var abx = bx - ax, aby = by - ay, abz = bz - az;
              var acx = cx - ax, acy = cy - ay, acz = cz - az;
              var crossX = aby * acz - abz * acy;
              var crossY = abz * acx - abx * acz;
              var crossZ = abx * acy - aby * acx;
              var crossLen = Math.hypot(crossX, crossY, crossZ);
              curSolid.totalArea += 0.5 * crossLen;
              curSolid.totalVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

              var nx = curNx, ny = curNy, nz = curNz;
              var normLenSq = nx * nx + ny * ny + nz * nz;
              if (normLenSq < 1e-6 || !isFinite(normLenSq)) {
                if (crossLen > 1e-12) {
                  var invLen = 1.0 / crossLen;
                  nx = crossX * invLen; ny = crossY * invLen; nz = crossZ * invLen;
                } else {
                  nx = 0; ny = 0; nz = 1;
                }
              } else if (Math.abs(normLenSq - 1.0) > 1e-4) {
                var invL = 1.0 / Math.sqrt(normLenSq);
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
          var normPos = line.toLowerCase().indexOf('normal', 5);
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
          var solidName = line.length > 5 ? line.slice(5).trim() : '';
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

    var meshes = [];
    var totalTriangles = 0;
    var totalVol = 0;
    var totalArea = 0;
    var allWatertight = true;
    var allManifold = true;

    for (var idx = 0; idx < solids.length; idx++) {
      var sol = solids[idx];
      var topo = skipTopology
        ? { isWatertight: true, isManifold: true, uniqueVertices: 0, uniqueEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0 }
        : analyzeTopology(sol.positions, options);

      var resolvedName = sol.name || (solids.length === 1 ? (fileName || 'STL_Mesh') : ('Solid_' + (idx + 1)));
      var meshColor = solids.length === 1
        ? DEFAULT_COLOR.slice()
        : MULTI_SOLID_PALETTE[idx % MULTI_SOLID_PALETTE.length].slice();

      var absVol = Math.abs(sol.totalVol);
      totalTriangles += sol.triCount;
      totalVol += absVol;
      totalArea += sol.totalArea;
      if (!topo.isWatertight) allWatertight = false;
      if (!topo.isManifold) allManifold = false;

      var mObj = {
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
        volumeMm3: absVol,
        areaMm2: sol.totalArea,
        bbox: {
          min: [sol.minX, sol.minY, sol.minZ],
          max: [sol.maxX, sol.maxY, sol.maxZ],
          size: [sol.maxX - sol.minX, sol.maxY - sol.minY, sol.maxZ - sol.minZ]
        },
        isWatertight: topo.isWatertight,
        isManifold: topo.isManifold
      };
      if (topo.welded) {
        mObj._weldedTopology = topo.welded;
      }
      meshes.push(mObj);
    }

    return {
      format: 'STL',
      fileName: fileName,
      meshes: meshes,
      totalTriangles: totalTriangles,
      isWatertight: allWatertight,
      isManifold: allManifold,
      volumeMm3: totalVol,
      areaMm2: totalArea
    };
  }

  /**
   * Main entry point: parses Binary or ASCII STL ArrayBuffer into tessellation payload.
   * @param {ArrayBuffer|Uint8Array} buffer - File buffer.
   * @param {string} [fileName] - Optional file name.
   * @param {{ skipTopology?: boolean, includeWelded?: boolean }} [options]
   * @returns {Object} Payload matching onTessellationComplete schema.
   */
  function parse(buffer, fileName, options) {
    var tStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    var arrayBuffer = buffer;
    var byteOffset = 0;
    var byteLength = buffer ? buffer.byteLength : 0;

    if (buffer instanceof Uint8Array || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(buffer))) {
      arrayBuffer = buffer.buffer;
      byteOffset = buffer.byteOffset;
      byteLength = buffer.byteLength;
    }

    var type = detectType(buffer);

    var result;
    if (type === 'binary') {
      result = parseBinary(arrayBuffer, byteOffset, byteLength, fileName, options);
    } else if (type === 'ascii') {
      result = parseAscii(arrayBuffer, byteOffset, byteLength, fileName, options);
    } else {
      throw new Error('Invalid STL file: Not a valid Binary (size mismatch) or ASCII (missing solid/facet structure) STL.');
    }

    var tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    result.elapsedMs = Math.round(tEnd - tStart);
    result.bufferSize = byteLength;
    result.meshCount = result.meshes.length;
    result.isMultiBody = result.meshCount > 1;

    return result;
  }

  return {
    parse: parse,
    detectType: detectType,
    analyzeTopology: analyzeTopology
  };
}));
