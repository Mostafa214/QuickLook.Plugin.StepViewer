/**
 * Shared mesh topology utilities (ES module, three.js-free / duck-typed).
 *  - weldMeshVertices: spatial-hash vertex welder (Float64 quantized keys, no 32-bit overflow in equality)
 *  - buildEdgeTable: collision-free undirected edge table (exact (u,v) integer equality)
 *  - analyzeMeshTopology: watertight / manifold / area / volume / bbox
 *  - flipGeometryWinding: reverse triangle winding of a BufferGeometry
 */

/** @param {number} v */
function nextPow2(v) {
  let p = 1;
  while (p < v) p *= 2;
  return p;
}

/**
 * @typedef {Object} WeldResult
 * @property {Int32Array} triVertexIds welded vertex id per index entry (length = triCount*3)
 * @property {Float64Array} weldedPositions xyz per welded vertex (length >= weldedCount*3)
 * @property {number} weldedCount
 * @property {number} triCount
 */

/**
 * Weld coincident vertices. Equality is decided on the full-precision quantized integers
 * (stored as Float64), the 32-bit imul hash is only used for bucketing, so coordinates
 * of any magnitude (>214 m at 1000/mm quantization) never produce false merges.
 * @param {ArrayLike<number>} positions xyz triples
 * @param {ArrayLike<number>|null|undefined} indices triangle indices (null = sequential)
 * @param {number} [invTol] quantization steps per unit (default 1000 => 1e-3)
 * @returns {WeldResult}
 */
export function weldMeshVertices(positions, indices, invTol = 1000) {
  const vertCount = Math.floor(positions.length / 3);
  const idxCount = indices ? indices.length - (indices.length % 3) : vertCount - (vertCount % 3);
  const triCount = idxCount / 3;
  const table = nextPow2(Math.max(256, idxCount * 2));
  const mask = table - 1;
  const head = new Int32Array(table).fill(-1);
  const next = new Int32Array(Math.max(1, idxCount));
  const qx = new Float64Array(Math.max(1, idxCount));
  const qy = new Float64Array(Math.max(1, idxCount));
  const qz = new Float64Array(Math.max(1, idxCount));
  const weldedPositions = new Float64Array(Math.max(1, idxCount) * 3);
  const triVertexIds = new Int32Array(idxCount);
  // Cache per source vertex so each unique source vertex is hashed once.
  const srcToWeld = new Int32Array(vertCount).fill(-1);
  let count = 0;

  for (let k = 0; k < idxCount; k++) {
    const vi = indices ? indices[k] : k;
    if (vi < 0 || vi >= vertCount) { triVertexIds[k] = -1; continue; }
    let wid = srcToWeld[vi];
    if (wid === -1) {
      const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];
      const ax = Math.round(x * invTol), ay = Math.round(y * invTol), az = Math.round(z * invTol);
      const h = (Math.imul(ax | 0, 73856093) ^ Math.imul(ay | 0, 19349663) ^ Math.imul((ax / 4294967296) | 0, 83492791) ^ Math.imul(az | 0, 2654435761) ^ Math.imul((ay / 4294967296) | 0, 40503) ^ Math.imul((az / 4294967296) | 0, 69069)) & mask;
      let cur = head[h];
      while (cur !== -1) {
        if (qx[cur] === ax && qy[cur] === ay && qz[cur] === az) { wid = cur; break; }
        cur = next[cur];
      }
      if (wid === -1) {
        wid = count++;
        qx[wid] = ax; qy[wid] = ay; qz[wid] = az;
        weldedPositions[wid * 3] = x; weldedPositions[wid * 3 + 1] = y; weldedPositions[wid * 3 + 2] = z;
        next[wid] = head[h];
        head[h] = wid;
      }
      srcToWeld[vi] = wid;
    }
    triVertexIds[k] = wid;
  }
  return { triVertexIds, weldedPositions, weldedCount: count, triCount };
}

/**
 * @typedef {Object} EdgeTable
 * @property {number} edgeCount
 * @property {Int32Array} eU smaller welded vertex id
 * @property {Int32Array} eV larger welded vertex id
 * @property {Int32Array} eT1 first triangle
 * @property {Int32Array} eT2 second triangle (-1 if none)
 * @property {Int32Array} eCount number of triangles using the edge
 * @property {Int32Array} eSameDir count of repeated same-direction uses (orientation inconsistencies)
 */

/**
 * Build an undirected edge table. Degenerate triangles (repeated/negative welded ids) are skipped.
 * @param {Int32Array} triV welded vertex ids (3 per triangle)
 * @param {number} triCount
 * @param {Uint8Array} [triValid] optional per-triangle validity mask
 * @returns {EdgeTable}
 */
export function buildEdgeTable(triV, triCount, triValid) {
  const maxEdges = Math.max(1, triCount * 3);
  const table = nextPow2(Math.max(256, maxEdges * 2));
  const mask = table - 1;
  const head = new Int32Array(table).fill(-1);
  const eNext = new Int32Array(maxEdges);
  const eU = new Int32Array(maxEdges);
  const eV = new Int32Array(maxEdges);
  const eT1 = new Int32Array(maxEdges).fill(-1);
  const eT2 = new Int32Array(maxEdges).fill(-1);
  const eCount = new Int32Array(maxEdges);
  const eSameDir = new Int32Array(maxEdges);
  const eFwd = new Uint8Array(maxEdges);
  let edgeCount = 0;

  for (let t = 0; t < triCount; t++) {
    if (triValid && !triValid[t]) continue;
    const v0 = triV[t * 3], v1 = triV[t * 3 + 1], v2 = triV[t * 3 + 2];
    if (v0 < 0 || v1 < 0 || v2 < 0 || v0 === v1 || v1 === v2 || v0 === v2) continue;
    for (let s = 0; s < 3; s++) {
      const va = s === 0 ? v0 : s === 1 ? v1 : v2;
      const vb = s === 0 ? v1 : s === 1 ? v2 : v0;
      const fwd = va < vb ? 1 : 0;
      const u = fwd ? va : vb;
      const v = fwd ? vb : va;
      const h = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & mask;
      let c = head[h];
      let e = -1;
      while (c !== -1) {
        if (eU[c] === u && eV[c] === v) { e = c; break; }
        c = eNext[c];
      }
      if (e !== -1) {
        eCount[e]++;
        if (eCount[e] === 2) eT2[e] = t;
        if (eFwd[e] === fwd) eSameDir[e]++;
      } else {
        e = edgeCount++;
        eU[e] = u; eV[e] = v; eT1[e] = t; eCount[e] = 1; eFwd[e] = fwd;
        eNext[e] = head[h];
        head[h] = e;
      }
    }
  }
  return { edgeCount, eU, eV, eT1, eT2, eCount, eSameDir };
}

/**
 * @typedef {Object} TopologyReport
 * @property {number} triangleCount
 * @property {number} weldedVertexCount
 * @property {number} edgeCount
 * @property {number} openBoundaryEdgeCount edges used by exactly one triangle
 * @property {number} nonManifoldEdgeCount edges used by 3+ triangles
 * @property {number} inconsistentOrientationEdgeCount
 * @property {boolean} isWatertight
 * @property {boolean} isManifold
 * @property {number} areaMm2
 * @property {number} volumeMm3 absolute enclosed volume (meaningful when watertight)
 * @property {{min:number[],max:number[]}|null} bbox
 */

/**
 * @param {ArrayLike<number>} positions
 * @param {ArrayLike<number>|null} [indices]
 * @param {number} [invTol]
 * @returns {TopologyReport}
 */
export function analyzeMeshTopology(positions, indices, invTol = 1000) {
  const weld = weldMeshVertices(positions, indices, invTol);
  const { triVertexIds: triV, weldedPositions: w, triCount } = weld;
  const table = buildEdgeTable(triV, triCount);
  let open = 0, nonManifold = 0, inconsistent = 0;
  for (let e = 0; e < table.edgeCount; e++) {
    const c = table.eCount[e];
    if (c === 1) open++;
    else if (c > 2) nonManifold++;
    else if (table.eSameDir[e] > 0) inconsistent++;
  }
  let area = 0, vol6 = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let t = 0; t < triCount; t++) {
    const a = triV[t * 3] * 3, b = triV[t * 3 + 1] * 3, c = triV[t * 3 + 2] * 3;
    if (a < 0 || b < 0 || c < 0) continue;
    const ax = w[a], ay = w[a + 1], az = w[a + 2];
    const bx = w[b], by = w[b + 1], bz = w[b + 2];
    const cx = w[c], cy = w[c + 1], cz = w[c + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    area += 0.5 * Math.sqrt(nx * nx + ny * ny + nz * nz);
    vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    if (ax < minX) minX = ax; if (bx < minX) minX = bx; if (cx < minX) minX = cx;
    if (ay < minY) minY = ay; if (by < minY) minY = by; if (cy < minY) minY = cy;
    if (az < minZ) minZ = az; if (bz < minZ) minZ = bz; if (cz < minZ) minZ = cz;
    if (ax > maxX) maxX = ax; if (bx > maxX) maxX = bx; if (cx > maxX) maxX = cx;
    if (ay > maxY) maxY = ay; if (by > maxY) maxY = by; if (cy > maxY) maxY = cy;
    if (az > maxZ) maxZ = az; if (bz > maxZ) maxZ = bz; if (cz > maxZ) maxZ = cz;
  }
  const hasTris = table.edgeCount > 0;
  return {
    triangleCount: triCount,
    weldedVertexCount: weld.weldedCount,
    edgeCount: table.edgeCount,
    openBoundaryEdgeCount: open,
    nonManifoldEdgeCount: nonManifold,
    inconsistentOrientationEdgeCount: inconsistent,
    isWatertight: hasTris && open === 0 && nonManifold === 0,
    isManifold: nonManifold === 0,
    areaMm2: area,
    volumeMm3: Math.abs(vol6 / 6),
    bbox: isFinite(minX) ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] } : null
  };
}

/**
 * Reverse triangle winding in place (indexed or non-indexed) and negate stored normals.
 * Works on any THREE.BufferGeometry-like object (duck-typed).
 * @template {any} G
 * @param {G} geometry
 * @returns {G}
 */
export function flipGeometryWinding(geometry) {
  const g = /** @type {any} */ (geometry);
  if (!g) return geometry;
  if (g.index && g.index.array) {
    const arr = g.index.array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    g.index.needsUpdate = true;
  } else if (g.attributes) {
    for (const name of Object.keys(g.attributes)) {
      const attr = g.attributes[name];
      const size = attr.itemSize;
      const a = attr.array;
      const tris = Math.floor(attr.count / 3);
      for (let t = 0; t < tris; t++) {
        const o1 = (t * 3 + 1) * size, o2 = (t * 3 + 2) * size;
        for (let k = 0; k < size; k++) {
          const tmp = a[o1 + k];
          a[o1 + k] = a[o2 + k];
          a[o2 + k] = tmp;
        }
      }
      attr.needsUpdate = true;
    }
  }
  const nrm = g.attributes && g.attributes.normal;
  if (nrm) {
    for (let i = 0; i < nrm.array.length; i++) nrm.array[i] = -nrm.array[i];
    nrm.needsUpdate = true;
  }
  if (g.boundsTree) g.boundsTree = undefined;
  return geometry;
}
