/**
 * QuickLook CAD Studio v4 - Smart Mesh Feature Detection & Measurement Snapping (ES Module)
 *
 * Uses shared `../core/meshTopology.js` for single-pass vertex welding & edge table building
 * (zero duplicate welders).
 *
 * v4 improvements:
 * - Accepts optional pre-welded topology (`{ weld, edgeTable }`) to avoid double-welding in stlWorker
 * - Merges collinear straight crease segments into single CAD line edges
 * - Emits unclassified curved freeform patches as a single `'freeform'` face (never explodes into 1-tri `'plane'` entries)
 * - Scales geometric tolerances proportionally to the mesh bounding radius
 */
import { weldMeshVertices, buildEdgeTable } from '../core/meshTopology.js';
import {
  fitCircleTaubin2D,
  decomposePolylineToLinesAndArcs,
  detectPlanarChamfers
} from '../core/arcFeatureFitter.js';

const DEFAULT_INV_TOL = 1000;
const CREASE_COS_THRESHOLD = 0.9063077870366499; // cos(25 deg)
const SMOOTH_PATCH_COS_THRESHOLD = CREASE_COS_THRESHOLD;
const CURVED_PATCH_GROW_COS_THRESHOLD = 0.7431448254773942; // cos(42 deg) for coarse curved CAD walls
const PLANAR_FIRST_COS_THRESHOLD = 0.9992; // cos(2.29 deg) for planar-first pre-segmentation
const COPLANAR_COS_THRESHOLD = 0.999; // cos(2.5 deg)
const MAX_RADIAL_RESIDUAL_RATIO = 0.035;
const MIN_LOOP_VERTICES = 12;
const MAX_CHORD_TURN_COS = 0.766044443118978; // cos(40 deg)
const MAX_CHORD_SPAN_RATIO = 0.7653668647301796; // 2*sin(22.5 deg)
const FULL_CIRCLE_MIN_SWEEP_DEG = 300;
const MAX_DFS_DEPTH = 128;
const MAX_DFS_STEPS = 2048;
const MAX_TOTAL_DFS_STEPS = 48000;

/**
 * Compute angular coverage (0..360 deg) of 2D projected points around (cu, cv).
 * @param {ArrayLike<number>} uCoords
 * @param {ArrayLike<number>} vCoords
 * @param {number} cu
 * @param {number} cv
 * @returns {number}
 */
function computeAngularSweepDeg(uCoords, vCoords, cu, cv) {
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

/** @param {any} input */
function extractGeometryData(input) {
  if (!input) return null;

  let positions = null;
  let indices = null;

  if (input.isMesh && input.geometry) {
    input = input.geometry;
  }

  if (input.attributes && input.attributes.position) {
    const posAttr = input.attributes.position;
    positions = posAttr.array ? posAttr.array : posAttr;
    if (input.index) {
      indices = input.index.array ? input.index.array : input.index;
    }
  } else if (input.position) {
    positions = input.position.array ? input.position.array : input.position;
    if (input.index) {
      indices = input.index.array ? input.index.array : input.index;
    }
  } else if (ArrayBuffer.isView(input) || Array.isArray(input)) {
    positions = input;
  }

  if (!positions || positions.length < 9) return null;

  const numTriangles = indices ? (indices.length / 3) | 0 : (positions.length / 9) | 0;
  return { positions, indices, numTriangles };
}

/**
 * Symmetric 3x3 Jacobi eigendecomposition.
 * Returns eigenvalues sorted ascending and corresponding unit eigenvectors.
 */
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
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const invDiag = 1.0 / M[col][col];
    for (let r = col + 1; r < 3; r++) {
      const factor = M[r][col] * invDiag;
      for (let k = col; k < 4; k++) {
        M[r][k] -= factor * M[col][k];
      }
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
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const invDiag = 1.0 / M[col][col];
    for (let r = col + 1; r < 4; r++) {
      const factor = M[r][col] * invDiag;
      for (let k = col; k < 5; k++) {
        M[r][k] -= factor * M[col][k];
      }
    }
  }
  const out = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) {
    let sum = M[i][4];
    for (let j = i + 1; j < 4; j++) {
      sum -= M[i][j] * out[j];
    }
    out[i] = sum / M[i][i];
    if (!isFinite(out[i])) return null;
  }
  return out;
}

/**
 * Compute bounding-radius-scaled tolerances.
 * @param {number} modelRadius
 */
function computeTolerances(modelRadius) {
  const r = (typeof modelRadius === 'number' && isFinite(modelRadius) && modelRadius > 0) ? modelRadius : 50.0;
  const planeDistTol = Math.max(1e-4, Math.min(0.5, r * 1e-3));
  const holePlanarTol = Math.max(2e-4, Math.min(1.0, r * 2e-3));
  const minCircleRadius = Math.max(1e-3, Math.min(0.20, r * 4e-3));
  const minLineLength = Math.max(1e-4, Math.min(0.05, r * 2e-4));
  return { planeDistTol, holePlanarTol, minCircleRadius, minLineLength };
}

/**
 * Fits a circle to a 3D vertex loop using Newell plane normal, 2D orthonormal projection,
 * regular-polygon chord-angle rejection, and Centered Kåsa algebraic circle fit solved via Cramer's rule.
 * @param {number[]} loop
 * @param {ArrayLike<number>} uniquePositions
 * @param {{ holePlanarTol?: number, minCircleRadius?: number }} [tols]
 */
export function fitCircleToLoop(loop, uniquePositions, tols) {
  const N = loop.length;
  if (N < MIN_LOOP_VERTICES) return null;

  const holePlanarTol = (tols && tols.holePlanarTol) || 0.10;
  const minCircleRadius = (tols && tols.minCircleRadius) || 0.20;

  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < N; i++) {
    const idx = loop[i] * 3;
    cx += uniquePositions[idx];
    cy += uniquePositions[idx + 1];
    cz += uniquePositions[idx + 2];
  }
  cx /= N; cy /= N; cz /= N;

  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const i3 = loop[i] * 3;
    const j3 = loop[j] * 3;
    const xi = uniquePositions[i3], yi = uniquePositions[i3 + 1], zi = uniquePositions[i3 + 2];
    const xj = uniquePositions[j3], yj = uniquePositions[j3 + 1], zj = uniquePositions[j3 + 2];
    nx += (yi - yj) * (zi + zj);
    ny += (zi - zj) * (xi + xj);
    nz += (xi - xj) * (yi + yj);
  }
  const nLen = Math.hypot(nx, ny, nz);
  if (nLen < 1e-12) return null;
  nx /= nLen; ny /= nLen; nz /= nLen;

  for (let i = 0; i < N; i++) {
    const idx = loop[i] * 3;
    const dist = Math.abs(
      (uniquePositions[idx] - cx) * nx +
      (uniquePositions[idx + 1] - cy) * ny +
      (uniquePositions[idx + 2] - cz) * nz
    );
    if (dist >= holePlanarTol) return null;
  }

  const ax = Math.abs(nx) < 0.9 ? 1.0 : 0.0;
  const ay = Math.abs(nx) < 0.9 ? 0.0 : 1.0;
  const az = 0.0;
  const wx = ny * az - nz * ay;
  const wy = nz * ax - nx * az;
  const wz = nx * ay - ny * ax;
  const wLen = Math.hypot(wx, wy, wz);
  if (wLen < 1e-12) return null;
  const ux = wx / wLen, uy = wy / wLen, uz = wz / wLen;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const x = new Float64Array(N);
  const y = new Float64Array(N);
  let meanX = 0, meanY = 0;
  for (let i = 0; i < N; i++) {
    const idx = loop[i] * 3;
    const dx = uniquePositions[idx] - cx;
    const dy = uniquePositions[idx + 1] - cy;
    const dz = uniquePositions[idx + 2] - cz;
    const projX = dx * ux + dy * uy + dz * uz;
    const projY = dx * vx + dy * vy + dz * vz;
    x[i] = projX;
    y[i] = projY;
    meanX += projX;
    meanY += projY;
  }
  meanX /= N;
  meanY /= N;

  let Suu = 0, Svv = 0, Suv = 0, Suz = 0, Svz = 0;
  for (let i = 0; i < N; i++) {
    const u = x[i] - meanX;
    const v = y[i] - meanY;
    const z = u * u + v * v;
    Suu += u * u;
    Svv += v * v;
    Suv += u * v;
    Suz += u * z;
    Svz += v * z;
  }

  const det = Suu * Svv - Suv * Suv;
  if (det < 1e-12) return null;

  const u0 = (Svv * Suz - Suv * Svz) / (2.0 * det);
  const v0 = (Suu * Svz - Suv * Suz) / (2.0 * det);
  const x0 = meanX + u0;
  const y0 = meanY + v0;

  let sumR = 0;
  const rArr = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const r = Math.hypot(x[i] - x0, y[i] - y0);
    rArr[i] = r;
    sumR += r;
  }
  const R = sumR / N;
  if (R < minCircleRadius) return null;

  let maxResidual = 0;
  for (let i = 0; i < N; i++) {
    const res = Math.abs(rArr[i] - R);
    if (res > maxResidual) maxResidual = res;
  }
  if (maxResidual > MAX_RADIAL_RESIDUAL_RATIO * R) return null;

  let perimeter = 0;
  let signedArea2 = 0;
  let maxChord = 0;
  let prevEx = x[0] - x[N - 1];
  let prevEy = y[0] - y[N - 1];
  const prevLen = Math.hypot(prevEx, prevEy);
  if (prevLen < 1e-9) return null;
  prevEx /= prevLen;
  prevEy /= prevLen;

  let windingSign = 0;
  let totalTurnAngle = 0;

  for (let i = 0; i < N; i++) {
    const nextIdx = (i + 1) % N;
    const ex = x[nextIdx] - x[i];
    const ey = y[nextIdx] - y[i];
    const eLen = Math.hypot(ex, ey);
    if (eLen < 1e-9) return null;
    perimeter += eLen;
    if (eLen > maxChord) maxChord = eLen;

    signedArea2 += (x[i] - x0) * (y[nextIdx] - y0) - (x[nextIdx] - x0) * (y[i] - y0);

    const curEx = ex / eLen;
    const curEy = ey / eLen;
    const cosTurn = prevEx * curEx + prevEy * curEy;
    const sinTurn = prevEx * curEy - prevEy * curEx;

    if (cosTurn < MAX_CHORD_TURN_COS) return null;

    if (Math.abs(sinTurn) > 1e-4) {
      const sign = sinTurn > 0 ? 1 : -1;
      if (windingSign === 0) windingSign = sign;
      else if (windingSign !== sign) return null;
    }

    totalTurnAngle += Math.acos(Math.max(-1, Math.min(1, cosTurn)));
    prevEx = curEx;
    prevEy = curEy;
  }

  if (maxChord > MAX_CHORD_SPAN_RATIO * R) return null;
  if (Math.abs(totalTurnAngle - 2.0 * Math.PI) > 0.25) return null;

  const polyArea = 0.5 * Math.abs(signedArea2);
  const circularity = (4.0 * Math.PI * polyArea) / (perimeter * perimeter);
  if (circularity < 0.955) return null;

  const center3D = [
    cx + x0 * ux + y0 * vx,
    cy + x0 * uy + y0 * vy,
    cz + x0 * uz + y0 * vz
  ];

  const pointsFlat = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const idx = loop[i] * 3;
    pointsFlat[i * 3] = uniquePositions[idx];
    pointsFlat[i * 3 + 1] = uniquePositions[idx + 1];
    pointsFlat[i * 3 + 2] = uniquePositions[idx + 2];
  }

  return {
    type: 'circle',
    radius: R,
    diameter: R * 2.0,
    center: center3D,
    normal: [nx, ny, nz],
    isClosed: true,
    isFullCircle: true,
    arcSpanDeg: 360,
    isHole: true,
    points: pointsFlat
  };
}

function classifyCircleIsHole(loopEdges, center3D, loopNormal, eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions) {
  const cx = center3D[0], cy = center3D[1], cz = center3D[2];
  const lnx = loopNormal[0], lny = loopNormal[1], lnz = loopNormal[2];
  let radialDotSum = 0;
  let wallSamples = 0;
  const stride = loopEdges.length > 64 ? ((loopEdges.length / 64) | 0) : 1;

  for (let i = 0; i < loopEdges.length; i += stride) {
    const e = loopEdges[i];
    const u3 = eU[e] * 3;
    const v3 = eV[e] * 3;
    const mx = 0.5 * (uniquePositions[u3] + uniquePositions[v3]) - cx;
    const my = 0.5 * (uniquePositions[u3 + 1] + uniquePositions[v3 + 1]) - cy;
    const mz = 0.5 * (uniquePositions[u3 + 2] + uniquePositions[v3 + 2]) - cz;

    const axProj = mx * lnx + my * lny + mz * lnz;
    let rx = mx - axProj * lnx;
    let ry = my - axProj * lny;
    let rz = mz - axProj * lnz;
    const rLen = Math.hypot(rx, ry, rz);
    if (rLen < 1e-9) continue;
    rx /= rLen; ry /= rLen; rz /= rLen;

    const t1 = eTri1[e];
    if (t1 >= 0) {
      const n1x = faceNormals[t1 * 3], n1y = faceNormals[t1 * 3 + 1], n1z = faceNormals[t1 * 3 + 2];
      if (Math.abs(n1x * lnx + n1y * lny + n1z * lnz) < 0.7) {
        radialDotSum += n1x * rx + n1y * ry + n1z * rz;
        wallSamples++;
      }
    }
    if (eTriCount[e] >= 2) {
      const t2 = eTri2[e];
      if (t2 >= 0) {
        const n2x = faceNormals[t2 * 3], n2y = faceNormals[t2 * 3 + 1], n2z = faceNormals[t2 * 3 + 2];
        if (Math.abs(n2x * lnx + n2y * lny + n2z * lnz) < 0.7) {
          radialDotSum += n2x * rx + n2y * ry + n2z * rz;
          wallSamples++;
        }
      }
    }
  }

  if (wallSamples === 0) return false;
  return (radialDotSum / wallSamples) < 0;
}

/** @param {number[]} path */
export function canonicalCycleKey(path) {
  const L = path.length;
  let minNode = path[0];
  let minIdx = 0;
  for (let pi = 1; pi < L; pi++) {
    if (path[pi] < minNode) {
      minNode = path[pi];
      minIdx = pi;
    }
  }
  const nextVal = path[(minIdx + 1) % L];
  const prevVal = path[(minIdx - 1 + L) % L];
  const dir = nextVal <= prevVal ? 1 : -1;
  const parts = new Array(L);
  for (let ki = 0; ki < L; ki++) {
    parts[ki] = path[(minIdx + dir * ki + L) % L];
  }
  return parts.join('_');
}

function classifyCurvedPatch(comp, compLen, totalArea, centroid, triIndices, uniquePositions, faceNormals, faceAreas, tols) {
  if (compLen < 6 || totalArea <= 1e-9) return null;

  const minCircleRadius = tols.minCircleRadius;
  const planeDistTol = tols.planeDistTol;
  const stride = compLen > 1200 ? Math.floor(compLen / 1200) : 1;

  let m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0;
  let nBarX = 0, nBarY = 0, nBarZ = 0;
  let sampleArea = 0;

  for (let i = 0; i < compLen; i += stride) {
    const t = comp[i];
    const a = faceAreas[t];
    if (a <= 0) continue;
    const nx = faceNormals[t * 3];
    const ny = faceNormals[t * 3 + 1];
    const nz = faceNormals[t * 3 + 2];
    sampleArea += a;
    nBarX += a * nx;
    nBarY += a * ny;
    nBarZ += a * nz;
    m00 += a * nx * nx;
    m01 += a * nx * ny;
    m02 += a * nx * nz;
    m11 += a * ny * ny;
    m12 += a * ny * nz;
    m22 += a * nz * nz;
  }
  if (sampleArea <= 1e-9) return null;
  const invA = 1.0 / sampleArea;
  nBarX *= invA; nBarY *= invA; nBarZ *= invA;
  m00 *= invA; m01 *= invA; m02 *= invA; m11 *= invA; m12 *= invA; m22 *= invA;

  const traceM = m00 + m11 + m22;
  const eigM = eigenSymmetric3x3(m00, m01, m02, m11, m12, m22);

  // 1. Cylinder test
  if (eigM[0].val < 0.004 * traceM && eigM[1].val > 0.015 * traceM) {
    let ax = eigM[0].vec[0], ay = eigM[0].vec[1], az = eigM[0].vec[2];
    const aLen = Math.hypot(ax, ay, az);
    ax /= aLen; ay /= aLen; az /= aLen;

    let maxNormalAxisDot = 0;
    for (let i = 0; i < compLen; i += stride) {
      const t = comp[i];
      const nd = Math.abs(faceNormals[t * 3] * ax + faceNormals[t * 3 + 1] * ay + faceNormals[t * 3 + 2] * az);
      if (nd > maxNormalAxisDot) maxNormalAxisDot = nd;
    }

    if (maxNormalAxisDot < 0.08) {
      const rx = Math.abs(ax) < 0.9 ? 1 : 0;
      const ry = Math.abs(ax) < 0.9 ? 0 : 1;
      let ux = -az * ry;
      let uy = az * rx;
      let uz = ax * ry - ay * rx;
      const uLen = Math.hypot(ux, uy, uz);
      ux /= uLen; uy /= uLen; uz /= uLen;
      const vx = ay * uz - az * uy;
      const vy = az * ux - ax * uz;
      const vz = ax * uy - ay * ux;

      const cx0 = centroid[0], cy0 = centroid[1], cz0 = centroid[2];
      let minAx = Infinity, maxAx = -Infinity;
      let vCount = 0;
      const uSamples = [];
      const vSamples = [];
      const seenVertIds = new Set();

      for (let i = 0; i < compLen; i += stride) {
        const t = comp[i];
        for (let c = 0; c < 3; c++) {
          const vId = triIndices[t * 3 + c];
          if (seenVertIds.has(vId)) continue;
          seenVertIds.add(vId);
          const p3 = vId * 3;
          const dx = uniquePositions[p3] - cx0;
          const dy = uniquePositions[p3 + 1] - cy0;
          const dz = uniquePositions[p3 + 2] - cz0;
          const pu = dx * ux + dy * uy + dz * uz;
          const pv = dx * vx + dy * vy + dz * vz;
          const pa = dx * ax + dy * ay + dz * az;
          if (pa < minAx) minAx = pa;
          if (pa > maxAx) maxAx = pa;
          uSamples.push(pu);
          vSamples.push(pv);
          vCount++;
        }
      }

      if (vCount >= 6) {
        const fit = fitCircleTaubin2D(uSamples, vSamples);
        if (fit) {
          const cU = fit.cU;
          const cV = fit.cV;
          const R = fit.radius;
          const depth = maxAx - minAx;
          const maxResTol = Math.min(0.04 * R, Math.max(0.4, 0.015 * R));

          if (R >= minCircleRadius && depth > 1e-3 && fit.maxError <= maxResTol) {
            const midAx = 0.5 * (minAx + maxAx);
            const cylCenter = [
              cx0 + cU * ux + cV * vx + midAx * ax,
              cy0 + cU * uy + cV * vy + midAx * ay,
              cz0 + cU * uz + cV * vz + midAx * az
            ];

            let radAlignSum = 0;
            let badNorms = 0;
            let checkedFaces = 0;
            for (let i = 0; i < compLen; i += stride) {
              const t = comp[i];
              const iv0 = triIndices[t * 3] * 3;
              const iv1 = triIndices[t * 3 + 1] * 3;
              const iv2 = triIndices[t * 3 + 2] * 3;
              const tx = (uniquePositions[iv0] + uniquePositions[iv1] + uniquePositions[iv2]) / 3.0 - cylCenter[0];
              const ty = (uniquePositions[iv0 + 1] + uniquePositions[iv1 + 1] + uniquePositions[iv2 + 1]) / 3.0 - cylCenter[1];
              const tz = (uniquePositions[iv0 + 2] + uniquePositions[iv1 + 2] + uniquePositions[iv2 + 2]) / 3.0 - cylCenter[2];
              const tp = tx * ax + ty * ay + tz * az;
              const rvx = tx - tp * ax, rvy = ty - tp * ay, rvz = tz - tp * az;
              const rvLen = Math.hypot(rvx, rvy, rvz);
              if (rvLen < 1e-9) continue;
              const align = (faceNormals[t * 3] * rvx + faceNormals[t * 3 + 1] * rvy + faceNormals[t * 3 + 2] * rvz) / rvLen;
              if (Math.abs(align) < 0.92) badNorms++;
              radAlignSum += align * faceAreas[t];
              checkedFaces++;
            }

            if (checkedFaces > 0 && badNorms <= checkedFaces * 0.05) {
              const arcSpanDeg = computeAngularSweepDeg(uSamples, vSamples, cU, cV);
              const isHole = radAlignSum < 0;
              const isFullCircle = arcSpanDeg >= FULL_CIRCLE_MIN_SWEEP_DEG;
              const featureKind = isFullCircle ? (isHole ? 'hole' : 'cylinder') : (isHole ? 'concave_arc' : 'convex_arc');
              return {
                surfaceType: 'cylinder',
                cylinder: {
                  center: cylCenter,
                  axis: [ax, ay, az],
                  radius: R,
                  diameter: R * 2.0,
                  depth,
                  isHole,
                  arcSpanDeg,
                  isFullCircle,
                  featureKind
                }
              };
            }
          }
        }
      }
    }
  }

  // 2. Cone test BEFORE Sphere test:
  // A 2-ring conical frustum (45 deg shaft chamfer or 82/90/100 deg hole countersink) lies on a
  // phantom sphere with matching normals within ~5 deg, whereas a true multi-ring sphere has
  // varying latitude angles (rejected immediately by maxDotDev < 0.05).
  const c00 = m00 - nBarX * nBarX;
  const c01 = m01 - nBarX * nBarY;
  const c02 = m02 - nBarX * nBarZ;
  const c11 = m11 - nBarY * nBarY;
  const c12 = m12 - nBarY * nBarZ;
  const c22 = m22 - nBarZ * nBarZ;
  const traceC = c00 + c11 + c22;

  if (traceC > 0.01) {
    const eigC = eigenSymmetric3x3(c00, c01, c02, c11, c12, c22);
    if (eigC[0].val < 0.004 * traceC && eigC[1].val > 0.02 * traceC) {
      let kax = eigC[0].vec[0], kay = eigC[0].vec[1], kaz = eigC[0].vec[2];
      const kaLen = Math.hypot(kax, kay, kaz);
      kax /= kaLen; kay /= kaLen; kaz /= kaLen;

      let meanDot = nBarX * kax + nBarY * kay + nBarZ * kaz;
      if (meanDot < 0) {
        kax = -kax; kay = -kay; kaz = -kaz;
        meanDot = -meanDot;
      }

      if (meanDot > 0.05 && meanDot < 0.995) {
        let maxDotDev = 0;
        for (let i = 0; i < compLen; i += stride) {
          const t = comp[i];
          const kd = faceNormals[t * 3] * kax + faceNormals[t * 3 + 1] * kay + faceNormals[t * 3 + 2] * kaz;
          const dev = Math.abs(kd - meanDot);
          if (dev > maxDotDev) maxDotDev = dev;
        }

        if (maxDotDev < 0.05) {
          const acx = centroid[0], acy = centroid[1], acz = centroid[2];
          let nb0 = 0, nb1 = 0, nb2 = 0;
          for (let i = 0; i < compLen; i += stride) {
            const t = comp[i];
            const a = faceAreas[t] * invA;
            const p0Idx = triIndices[t * 3] * 3;
            const nx = faceNormals[t * 3], ny = faceNormals[t * 3 + 1], nz = faceNormals[t * 3 + 2];
            const rhs = nx * (uniquePositions[p0Idx] - acx) +
                        ny * (uniquePositions[p0Idx + 1] - acy) +
                        nz * (uniquePositions[p0Idx + 2] - acz);
            nb0 += a * nx * rhs;
            nb1 += a * ny * rhs;
            nb2 += a * nz * rhs;
          }
          const relApex = solveLinear3x3(m00, m01, m02, m01, m11, m12, m02, m12, m22, nb0, nb1, nb2);
          if (relApex) {
            const apex = [acx + relApex[0], acy + relApex[1], acz + relApex[2]];
            const sinHalf = meanDot;
            const cosHalf = Math.sqrt(Math.max(0, 1.0 - sinHalf * sinHalf));
            const tanHalf = sinHalf / Math.max(cosHalf, 1e-6);

            let minH = Infinity, maxH = -Infinity;
            let minRad = Infinity, maxRad = 0;
            let maxConeErr = 0;
            let coneAxisSign = 0;

            for (let i = 0; i < compLen; i += stride) {
              const t = comp[i];
              for (let kc = 0; kc < 3; kc++) {
                const kp = triIndices[t * 3 + kc] * 3;
                const dkx = uniquePositions[kp] - apex[0];
                const dky = uniquePositions[kp + 1] - apex[1];
                const dkz = uniquePositions[kp + 2] - apex[2];
                const hProj = dkx * kax + dky * kay + dkz * kaz;
                const absH = Math.abs(hProj);
                const rad = Math.hypot(dkx - hProj * kax, dky - hProj * kay, dkz - hProj * kaz);
                const expectedRad = absH * tanHalf;
                const surfErr = Math.abs(rad - expectedRad) * cosHalf;
                if (surfErr > maxConeErr) maxConeErr = surfErr;
                if (hProj < minH) minH = hProj;
                if (hProj > maxH) maxH = hProj;
                if (rad < minRad) minRad = rad;
                if (rad > maxRad) maxRad = rad;
                coneAxisSign += hProj;
              }
            }

            const coneTol = Math.max(planeDistTol, 0.03 * maxRad);
            const coneHeight = maxH - minH;
            if (maxRad >= minCircleRadius && coneHeight > 1e-3 && maxConeErr <= coneTol) {
              let coneRadDot = 0;
              for (let i = 0; i < compLen; i += stride) {
                const t = comp[i];
                const kv0 = triIndices[t * 3] * 3;
                const kv1 = triIndices[t * 3 + 1] * 3;
                const kv2 = triIndices[t * 3 + 2] * 3;
                const ktx = (uniquePositions[kv0] + uniquePositions[kv1] + uniquePositions[kv2]) / 3.0 - apex[0];
                const kty = (uniquePositions[kv0 + 1] + uniquePositions[kv1 + 1] + uniquePositions[kv2 + 1]) / 3.0 - apex[1];
                const ktz = (uniquePositions[kv0 + 2] + uniquePositions[kv1 + 2] + uniquePositions[kv2 + 2]) / 3.0 - apex[2];
                const kh = ktx * kax + kty * kay + ktz * kaz;
                const krx = ktx - kh * kax, kry = kty - kh * kay, krz = ktz - kh * kaz;
                const krLen = Math.hypot(krx, kry, krz);
                if (krLen > 1e-9) {
                  coneRadDot += faceAreas[t] * (faceNormals[t * 3] * krx + faceNormals[t * 3 + 1] * kry + faceNormals[t * 3 + 2] * krz) / krLen;
                }
              }

              const axisDir = coneAxisSign >= 0 ? [kax, kay, kaz] : [-kax, -kay, -kaz];
              const halfAngleDeg = Math.asin(Math.min(1, Math.max(0, sinHalf))) * (180.0 / Math.PI);

              return {
                surfaceType: 'cone',
                cone: {
                  apex,
                  axis: axisDir,
                  halfAngleDeg,
                  radiusMin: isFinite(minRad) ? minRad : 0,
                  radiusMax: maxRad,
                  height: coneHeight,
                  isHole: coneRadDot < 0
                }
              };
            }
          }
        }
      }
    }
  }

  // 3. Sphere test
  if (eigM[1].val > 0.015 * traceM && eigM[2].val > 0.015 * traceM) {
    const scx = centroid[0], scy = centroid[1], scz = centroid[2];
    const S = [
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0]
    ];
    for (let i = 0; i < compLen; i += stride) {
      const t = comp[i];
      for (let sc = 0; sc < 3; sc++) {
        const sp = triIndices[t * 3 + sc] * 3;
        const sx = uniquePositions[sp] - scx;
        const sy = uniquePositions[sp + 1] - scy;
        const sz = uniquePositions[sp + 2] - scz;
        const bVal = sx * sx + sy * sy + sz * sz;
        const rowVec = [2 * sx, 2 * sy, 2 * sz, 1];
        for (let r1 = 0; r1 < 4; r1++) {
          for (let c1 = r1; c1 < 4; c1++) {
            S[r1][c1] += rowVec[r1] * rowVec[c1];
          }
          S[r1][4] += rowVec[r1] * bVal;
        }
      }
    }
    for (let r2 = 1; r2 < 4; r2++) {
      for (let c2 = 0; c2 < r2; c2++) S[r2][c2] = S[c2][r2];
    }

    const sol = solveLinear4x4(S);
    if (sol) {
      const rSq = sol[0] * sol[0] + sol[1] * sol[1] + sol[2] * sol[2] + sol[3];
      if (rSq > minCircleRadius * minCircleRadius) {
        const sphR = Math.sqrt(rSq);
        const sphCenter = [scx + sol[0], scy + sol[1], scz + sol[2]];
        let maxSphRes = 0;
        for (let i = 0; i < compLen; i += stride) {
          const t = comp[i];
          for (let vc = 0; vc < 3; vc++) {
            const vp = triIndices[t * 3 + vc] * 3;
            const dR = Math.abs(Math.hypot(
              uniquePositions[vp] - sphCenter[0],
              uniquePositions[vp + 1] - sphCenter[1],
              uniquePositions[vp + 2] - sphCenter[2]
            ) - sphR);
            if (dR > maxSphRes) maxSphRes = dR;
          }
        }

        if (maxSphRes <= 0.03 * sphR) {
          let sphAlignSum = 0;
          let sphBad = 0;
          let sphChecked = 0;
          for (let i = 0; i < compLen; i += stride) {
            const t = comp[i];
            const sv0 = triIndices[t * 3] * 3;
            const sv1 = triIndices[t * 3 + 1] * 3;
            const sv2 = triIndices[t * 3 + 2] * 3;
            const stx = (uniquePositions[sv0] + uniquePositions[sv1] + uniquePositions[sv2]) / 3.0 - sphCenter[0];
            const sty = (uniquePositions[sv0 + 1] + uniquePositions[sv1 + 1] + uniquePositions[sv2 + 1]) / 3.0 - sphCenter[1];
            const stz = (uniquePositions[sv0 + 2] + uniquePositions[sv1 + 2] + uniquePositions[sv2 + 2]) / 3.0 - sphCenter[2];
            const stLen = Math.hypot(stx, sty, stz);
            if (stLen < 1e-9) continue;
            const sAlign = (faceNormals[t * 3] * stx + faceNormals[t * 3 + 1] * sty + faceNormals[t * 3 + 2] * stz) / stLen;
            if (Math.abs(sAlign) < 0.94) sphBad++;
            sphAlignSum += sAlign * faceAreas[t];
            sphChecked++;
          }

          if (sphChecked > 0 && sphBad <= sphChecked * 0.05) {
            return {
              surfaceType: 'sphere',
              sphere: {
                center: sphCenter,
                radius: sphR,
                diameter: sphR * 2.0,
                isConcave: sphAlignSum < 0
              }
            };
          }
        }
      }
    }
  }

  return null;
}

/**
 * Detects CAD features on a mesh geometry.
 * Optionally reuses `preWelded` (`{ weld, edgeTable }` from `stlLoader.js` / `meshTopology.js`)
 * to eliminate duplicate vertex welding.
 *
 * @param {any} input - THREE.BufferGeometry, THREE.Mesh, or { position, index }
 * @param {any} [preWelded] - optional pre-computed `{ weld, edgeTable }`
 */
export function detectFeatures(input, preWelded) {
  const geomData = extractGeometryData(input);
  if (!geomData) {
    return {
      edgeFeatures: [],
      brepFaces: [],
      edgeIndices: new Uint32Array(0),
      topology: null
    };
  }

  const { positions, indices, numTriangles } = geomData;
  const cachedTopo = preWelded || (input && input._weldedTopology) || null;

  // Stage 1: Spatial Vertex Welding via shared meshTopology.js (or reuse pre-welded)
  const weld = (cachedTopo && cachedTopo.weld && cachedTopo.weld.triCount === numTriangles)
    ? cachedTopo.weld
    : weldMeshVertices(positions, indices, DEFAULT_INV_TOL);

  const uniquePositions = weld.weldedPositions;
  const triIndices = weld.triVertexIds;
  const uniqueCount = weld.weldedCount;

  // Compute bounding radius and welded -> original vertex index map
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let w = 0; w < uniqueCount; w++) {
    const x = uniquePositions[w * 3];
    const y = uniquePositions[w * 3 + 1];
    const z = uniquePositions[w * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const modelRadius = isFinite(minX) ? Math.max(0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ), 1e-6) : 50.0;
  const tols = computeTolerances(modelRadius);

  const weldedToOriginalIndex = new Int32Array(uniqueCount).fill(-1);
  const idxCount = numTriangles * 3;
  for (let k = 0; k < idxCount; k++) {
    const wid = triIndices[k];
    if (wid >= 0 && weldedToOriginalIndex[wid] === -1) {
      weldedToOriginalIndex[wid] = indices ? indices[k] : k;
    }
  }

  // Stage 2: Face Normals, Areas & Degenerate Mask
  const isDegenerateTri = new Uint8Array(numTriangles);
  const triValid = new Uint8Array(numTriangles);
  const faceNormals = new Float32Array(numTriangles * 3);
  const faceAreas = new Float32Array(numTriangles);

  for (let t = 0; t < numTriangles; t++) {
    const w0 = triIndices[t * 3];
    const w1 = triIndices[t * 3 + 1];
    const w2 = triIndices[t * 3 + 2];
    if (w0 < 0 || w1 < 0 || w2 < 0 || w0 === w1 || w1 === w2 || w2 === w0) {
      isDegenerateTri[t] = 1;
      continue;
    }

    const v0 = w0 * 3, v1 = w1 * 3, v2 = w2 * 3;
    const ax = uniquePositions[v0], ay = uniquePositions[v0 + 1], az = uniquePositions[v0 + 2];
    const bx = uniquePositions[v1], by = uniquePositions[v1 + 1], bz = uniquePositions[v1 + 2];
    const cx = uniquePositions[v2], cy = uniquePositions[v2 + 1], cz = uniquePositions[v2 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const crossX = aby * acz - abz * acy;
    const crossY = abz * acx - abx * acz;
    const crossZ = abx * acy - aby * acx;
    const crossLen = Math.hypot(crossX, crossY, crossZ);

    if (crossLen < 1e-12) {
      isDegenerateTri[t] = 1;
    } else {
      triValid[t] = 1;
      const invLen = 1.0 / crossLen;
      faceAreas[t] = 0.5 * crossLen;
      faceNormals[t * 3] = crossX * invLen;
      faceNormals[t * 3 + 1] = crossY * invLen;
      faceNormals[t * 3 + 2] = crossZ * invLen;
    }
  }

  // Build or reuse undirected edge table via meshTopology.js
  const edgeTable = (cachedTopo && cachedTopo.edgeTable && cachedTopo.weld === weld)
    ? cachedTopo.edgeTable
    : buildEdgeTable(triIndices, numTriangles, triValid);

  const { edgeCount, eU, eV, eT1: eTri1, eT2: eTri2, eCount: eTriCount, eSameDir } = edgeTable;

  // Build per-triangle edge lookup (`triEdges`) in O(edgeCount)
  const triEdges = new Int32Array(numTriangles * 3).fill(-1);
  const triEdgeFill = new Uint8Array(numTriangles);
  let openBoundaryEdges = 0;
  let nonManifoldEdges = 0;
  let inconsistentOrientationEdgeCount = 0;

  for (let e = 0; e < edgeCount; e++) {
    const cnt = eTriCount[e];
    if (cnt === 1) openBoundaryEdges++;
    else if (cnt > 2) nonManifoldEdges++;
    if (eSameDir && eSameDir[e] > 0) inconsistentOrientationEdgeCount++;

    const t1 = eTri1[e];
    if (t1 >= 0 && triEdgeFill[t1] < 3) {
      triEdges[t1 * 3 + triEdgeFill[t1]++] = e;
    }
    const t2 = eTri2[e];
    if (t2 >= 0 && triEdgeFill[t2] < 3) {
      triEdges[t2 * 3 + triEdgeFill[t2]++] = e;
    }
  }

  // Stage 3: Sharp Crease Edge Detection (> 25 deg, boundary, non-manifold)
  const isCrease = new Uint8Array(edgeCount);

  for (let e = 0; e < edgeCount; e++) {
    const eu = eU[e];
    const ev = eV[e];
    const ddx = uniquePositions[ev * 3] - uniquePositions[eu * 3];
    const ddy = uniquePositions[ev * 3 + 1] - uniquePositions[eu * 3 + 1];
    const ddz = uniquePositions[ev * 3 + 2] - uniquePositions[eu * 3 + 2];
    if (ddx * ddx + ddy * ddy + ddz * ddz < 1e-12) continue;

    let edgeIsCrease = false;
    const count = eTriCount[e];

    if (count === 1 || eTri2[e] === -1) {
      edgeIsCrease = true;
    } else if (count > 2) {
      edgeIsCrease = true;
    } else if (count === 2) {
      const t1 = eTri1[e];
      const t2 = eTri2[e];
      if (!isDegenerateTri[t1] && !isDegenerateTri[t2]) {
        const dot = faceNormals[t1 * 3] * faceNormals[t2 * 3] +
                    faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] +
                    faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2];
        if (dot < CREASE_COS_THRESHOLD) {
          edgeIsCrease = true;
        }
      }
    }

    if (edgeIsCrease) {
      isCrease[e] = 1;
    }
  }

  // Stage 4: Planar-First Pre-Segmentation, Analytic Surface Classification & Chamfers
  // Runs BEFORE edge loop/arc extraction so interior tessellation seams on coarse
  // SolidWorks cylinders, cones, and spheres (25..42 deg per facet) are suppressed cleanly.
  const visitedPatch = new Uint8Array(numTriangles);
  const checkedPlanar = new Uint8Array(numTriangles);
  const triToFace = new Int32Array(numTriangles).fill(-1);
  const patchQueue = new Int32Array(numTriangles);
  /** @type {any[]} */
  const brepFaces = [];

  /**
   * Distinguish substantial flat walls tangent to curved faces from single cylinder quad strips.
   * @param {Int32Array} queue
   * @param {number} count
   * @param {number} seedNx
   * @param {number} seedNy
   * @param {number} seedNz
   * @param {Array<{ edge: number, nbr: number }>} smoothEdges
   */
  const isSubstantialCoplanarPatch = (queue, count, seedNx, seedNy, seedNz, smoothEdges) => {
    if (smoothEdges.length === 0) return true;

    let maxEdgeLen = 0;
    const edgeLens = new Float64Array(smoothEdges.length);
    for (let i = 0; i < smoothEdges.length; i++) {
      const e = smoothEdges[i].edge;
      const u3 = eU[e] * 3, v3 = eV[e] * 3;
      const len = Math.hypot(
        uniquePositions[v3] - uniquePositions[u3],
        uniquePositions[v3 + 1] - uniquePositions[u3 + 1],
        uniquePositions[v3 + 2] - uniquePositions[u3 + 2]
      );
      edgeLens[i] = len;
      if (len > maxEdgeLen) maxEdgeLen = len;
    }
    if (maxEdgeLen <= 1e-9) return true;

    let minNbrWidth = Infinity;
    let refEx = 0, refEy = 0, refEz = 0;
    for (let i = 0; i < smoothEdges.length; i++) {
      const len = edgeLens[i];
      if (len < 0.2 * maxEdgeLen) continue;
      const nbr = smoothEdges[i].nbr;
      const hNbr = (2.0 * faceAreas[nbr]) / len;
      if (hNbr > 0 && hNbr < minNbrWidth) {
        minNbrWidth = hNbr;
        const e = smoothEdges[i].edge;
        const u3 = eU[e] * 3, v3 = eV[e] * 3;
        refEx = (uniquePositions[v3] - uniquePositions[u3]) / len;
        refEy = (uniquePositions[v3 + 1] - uniquePositions[u3 + 1]) / len;
        refEz = (uniquePositions[v3 + 2] - uniquePositions[u3 + 2]) / len;
      }
    }
    if (!isFinite(minNbrWidth) || minNbrWidth <= 1e-9) return true;

    const px = seedNy * refEz - seedNz * refEy;
    const py = seedNz * refEx - seedNx * refEz;
    const pz = seedNx * refEy - seedNy * refEx;
    const pLen = Math.hypot(px, py, pz);
    if (pLen <= 1e-9) return true;
    const ux = px / pLen, uy = py / pLen, uz = pz / pLen;

    let pMin = Infinity, pMax = -Infinity;
    const stride = count > 600 ? Math.floor(count / 600) : 1;
    for (let i = 0; i < count; i += stride) {
      const t3 = queue[i] * 3;
      for (let c = 0; c < 3; c++) {
        const v3 = triIndices[t3 + c] * 3;
        const proj = uniquePositions[v3] * ux + uniquePositions[v3 + 1] * uy + uniquePositions[v3 + 2] * uz;
        if (proj < pMin) pMin = proj;
        if (proj > pMax) pMax = proj;
      }
    }
    return (pMax - pMin) >= 1.6 * minNbrWidth;
  };

  // Pass 4A: strictly coplanar faces (keeps coarse curved facets unpeeled for Pass 4B)
  for (let t = 0; t < numTriangles; t++) {
    if (visitedPatch[t] || checkedPlanar[t] || isDegenerateTri[t]) continue;

    const seedNx = faceNormals[t * 3];
    const seedNy = faceNormals[t * 3 + 1];
    const seedNz = faceNormals[t * 3 + 2];
    const seedV0 = triIndices[t * 3] * 3;
    const p0x = uniquePositions[seedV0];
    const p0y = uniquePositions[seedV0 + 1];
    const p0z = uniquePositions[seedV0 + 2];
    const D_seed = -(seedNx * p0x + seedNy * p0y + seedNz * p0z);

    checkedPlanar[t] = 1;
    patchQueue[0] = t;
    let pHead = 0;
    let pTail = 1;
    let patchArea = 0;
    let sumCx = 0, sumCy = 0, sumCz = 0;
    let sumNx = 0, sumNy = 0, sumNz = 0;
    let minTri = t, maxTri = t;
    /** @type {Array<{ edge: number, nbr: number }>} */
    const smoothEdges = [];

    while (pHead < pTail) {
      const curTri = patchQueue[pHead++];
      if (curTri < minTri) minTri = curTri;
      if (curTri > maxTri) maxTri = curTri;

      const curArea = faceAreas[curTri];
      patchArea += curArea;

      const curTri3 = curTri * 3;
      const cv0 = triIndices[curTri3] * 3;
      const cv1 = triIndices[curTri3 + 1] * 3;
      const cv2 = triIndices[curTri3 + 2] * 3;
      const cNx = faceNormals[curTri3];
      const cNy = faceNormals[curTri3 + 1];
      const cNz = faceNormals[curTri3 + 2];

      sumCx += curArea * (uniquePositions[cv0] + uniquePositions[cv1] + uniquePositions[cv2]) / 3.0;
      sumCy += curArea * (uniquePositions[cv0 + 1] + uniquePositions[cv1 + 1] + uniquePositions[cv2 + 1]) / 3.0;
      sumCz += curArea * (uniquePositions[cv0 + 2] + uniquePositions[cv1 + 2] + uniquePositions[cv2 + 2]) / 3.0;
      sumNx += curArea * cNx;
      sumNy += curArea * cNy;
      sumNz += curArea * cNz;

      for (let edgeSlot = 0; edgeSlot < 3; edgeSlot++) {
        const triEdge = triEdges[curTri3 + edgeSlot];
        if (triEdge === -1 || eTriCount[triEdge] !== 2) continue;
        const nbr = (eTri1[triEdge] === curTri) ? eTri2[triEdge] : eTri1[triEdge];
        if (nbr === -1 || isDegenerateTri[nbr]) continue;
        const nbr3 = nbr * 3;
        const nDot = faceNormals[nbr3] * seedNx + faceNormals[nbr3 + 1] * seedNy + faceNormals[nbr3 + 2] * seedNz;
        if (visitedPatch[nbr]) {
          if (nDot >= CURVED_PATCH_GROW_COS_THRESHOLD) smoothEdges.push({ edge: triEdge, nbr });
          continue;
        }
        if (checkedPlanar[nbr]) {
          if (nDot < PLANAR_FIRST_COS_THRESHOLD && nDot >= CURVED_PATCH_GROW_COS_THRESHOLD) {
            smoothEdges.push({ edge: triEdge, nbr });
          }
          continue;
        }

        if (!isCrease[triEdge] && nDot >= PLANAR_FIRST_COS_THRESHOLD) {
          const nv0 = triIndices[nbr3] * 3;
          const nv1 = triIndices[nbr3 + 1] * 3;
          const nv2 = triIndices[nbr3 + 2] * 3;
          const d0 = seedNx * uniquePositions[nv0] + seedNy * uniquePositions[nv0 + 1] + seedNz * uniquePositions[nv0 + 2] + D_seed;
          const d1 = seedNx * uniquePositions[nv1] + seedNy * uniquePositions[nv1 + 1] + seedNz * uniquePositions[nv1 + 2] + D_seed;
          const d2 = seedNx * uniquePositions[nv2] + seedNy * uniquePositions[nv2 + 1] + seedNz * uniquePositions[nv2 + 2] + D_seed;
          if (Math.abs(d0) < tols.planeDistTol && Math.abs(d1) < tols.planeDistTol && Math.abs(d2) < tols.planeDistTol) {
            checkedPlanar[nbr] = 1;
            patchQueue[pTail++] = nbr;
            continue;
          }
        }
        if (nDot >= CURVED_PATCH_GROW_COS_THRESHOLD) {
          smoothEdges.push({ edge: triEdge, nbr });
        }
      }
    }

    if (pTail < 2 && smoothEdges.length > 0) continue;
    if (pTail < 2 && patchArea < tols.planeDistTol * tols.planeDistTol * 1e-2) continue;
    if (!isSubstantialCoplanarPatch(patchQueue, pTail, seedNx, seedNy, seedNz, smoothEdges)) continue;

    const faceIdx = brepFaces.length;
    for (let k = 0; k < pTail; k++) {
      const triId = patchQueue[k];
      visitedPatch[triId] = 1;
      triToFace[triId] = faceIdx;
    }

    const normMag = Math.hypot(sumNx, sumNy, sumNz);
    const finalNormal = normMag > 1e-12 ? [sumNx / normMag, sumNy / normMag, sumNz / normMag] : [seedNx, seedNy, seedNz];
    const finalCentroid = patchArea > 0 ? [sumCx / patchArea, sumCy / patchArea, sumCz / patchArea] : [p0x, p0y, p0z];
    const trisCopy = new Uint32Array(pTail);
    trisCopy.set(patchQueue.subarray(0, pTail));

    brepFaces.push({
      id: faceIdx + 1,
      surfaceType: 'plane',
      areaMm2: patchArea,
      centroid: finalCentroid,
      normal: finalNormal,
      triangles: trisCopy,
      triangleCount: pTail,
      first: minTri,
      last: maxTri
    });
  }

  // Pass 4B: curved smooth-patch extraction on remaining unvisited triangles (up to 42 deg per facet)
  for (let t = 0; t < numTriangles; t++) {
    if (visitedPatch[t] || isDegenerateTri[t]) continue;

    visitedPatch[t] = 1;
    patchQueue[0] = t;
    let pHead = 0;
    let pTail = 1;

    const seedNx = faceNormals[t * 3];
    const seedNy = faceNormals[t * 3 + 1];
    const seedNz = faceNormals[t * 3 + 2];
    const seedV0 = triIndices[t * 3] * 3;
    const p0x = uniquePositions[seedV0];
    const p0y = uniquePositions[seedV0 + 1];
    const p0z = uniquePositions[seedV0 + 2];
    const D_seed = -(seedNx * p0x + seedNy * p0y + seedNz * p0z);

    let patchArea = 0;
    let sumCx = 0, sumCy = 0, sumCz = 0;
    let sumNx = 0, sumNy = 0, sumNz = 0;
    let minTri = t, maxTri = t;
    let isEntirePatchPlanar = true;

    while (pHead < pTail) {
      const curTri = patchQueue[pHead++];
      if (curTri < minTri) minTri = curTri;
      if (curTri > maxTri) maxTri = curTri;

      const curArea = faceAreas[curTri];
      patchArea += curArea;

      const curTri3 = curTri * 3;
      const cv0 = triIndices[curTri3] * 3;
      const cv1 = triIndices[curTri3 + 1] * 3;
      const cv2 = triIndices[curTri3 + 2] * 3;
      const cNx = faceNormals[curTri3];
      const cNy = faceNormals[curTri3 + 1];
      const cNz = faceNormals[curTri3 + 2];

      sumCx += curArea * (uniquePositions[cv0] + uniquePositions[cv1] + uniquePositions[cv2]) / 3.0;
      sumCy += curArea * (uniquePositions[cv0 + 1] + uniquePositions[cv1 + 1] + uniquePositions[cv2 + 1]) / 3.0;
      sumCz += curArea * (uniquePositions[cv0 + 2] + uniquePositions[cv1 + 2] + uniquePositions[cv2 + 2]) / 3.0;
      sumNx += curArea * cNx;
      sumNy += curArea * cNy;
      sumNz += curArea * cNz;

      if (isEntirePatchPlanar) {
        if (cNx * seedNx + cNy * seedNy + cNz * seedNz < COPLANAR_COS_THRESHOLD) {
          isEntirePatchPlanar = false;
        } else {
          const d0 = seedNx * uniquePositions[cv0] + seedNy * uniquePositions[cv0 + 1] + seedNz * uniquePositions[cv0 + 2] + D_seed;
          const d1 = seedNx * uniquePositions[cv1] + seedNy * uniquePositions[cv1 + 1] + seedNz * uniquePositions[cv1 + 2] + D_seed;
          const d2 = seedNx * uniquePositions[cv2] + seedNy * uniquePositions[cv2 + 1] + seedNz * uniquePositions[cv2 + 2] + D_seed;
          if (Math.abs(d0) >= tols.planeDistTol || Math.abs(d1) >= tols.planeDistTol || Math.abs(d2) >= tols.planeDistTol) {
            isEntirePatchPlanar = false;
          }
        }
      }

      for (let edgeSlot = 0; edgeSlot < 3; edgeSlot++) {
        const triEdge = triEdges[curTri3 + edgeSlot];
        if (triEdge === -1 || eTriCount[triEdge] !== 2) continue;
        const nbr = (eTri1[triEdge] === curTri) ? eTri2[triEdge] : eTri1[triEdge];
        if (nbr === -1 || visitedPatch[nbr] || isDegenerateTri[nbr]) continue;
        const nbr3 = nbr * 3;
        const adjDot = cNx * faceNormals[nbr3] + cNy * faceNormals[nbr3 + 1] + cNz * faceNormals[nbr3 + 2];
        if (adjDot < CURVED_PATCH_GROW_COS_THRESHOLD) continue;
        visitedPatch[nbr] = 1;
        patchQueue[pTail++] = nbr;
      }
    }

    const normMag = Math.hypot(sumNx, sumNy, sumNz);
    const finalNormal = normMag > 1e-12 ? [sumNx / normMag, sumNy / normMag, sumNz / normMag] : [seedNx, seedNy, seedNz];
    const finalCentroid = patchArea > 0 ? [sumCx / patchArea, sumCy / patchArea, sumCz / patchArea] : [p0x, p0y, p0z];
    const trisCopy = new Uint32Array(pTail);
    trisCopy.set(patchQueue.subarray(0, pTail));
    const faceIdx = brepFaces.length;
    for (let k = 0; k < pTail; k++) {
      triToFace[patchQueue[k]] = faceIdx;
    }

    if (isEntirePatchPlanar) {
      brepFaces.push({
        id: faceIdx + 1,
        surfaceType: 'plane',
        areaMm2: patchArea,
        centroid: finalCentroid,
        normal: finalNormal,
        triangles: trisCopy,
        triangleCount: pTail,
        first: minTri,
        last: maxTri
      });
      continue;
    }

    const analytic = classifyCurvedPatch(
      patchQueue, pTail, patchArea, finalCentroid,
      triIndices, uniquePositions, faceNormals, faceAreas, tols
    );
    if (analytic) {
      /** @type {Record<string, any>} */
      const faceObj = {
        id: faceIdx + 1,
        surfaceType: analytic.surfaceType,
        areaMm2: patchArea,
        centroid: finalCentroid,
        normal: finalNormal,
        triangles: trisCopy,
        triangleCount: pTail,
        first: minTri,
        last: maxTri
      };
      if (analytic.cylinder) faceObj.cylinder = analytic.cylinder;
      if (analytic.sphere) faceObj.sphere = analytic.sphere;
      if (analytic.cone) faceObj.cone = analytic.cone;
      brepFaces.push(faceObj);
      continue;
    }

    // Freeform curved patch: preserve as a single 'freeform' B-Rep face instead of exploding into 1-tri planes
    brepFaces.push({
      id: faceIdx + 1,
      surfaceType: 'freeform',
      areaMm2: patchArea,
      centroid: finalCentroid,
      normal: finalNormal,
      triangles: trisCopy,
      triangleCount: pTail,
      first: minTri,
      last: maxTri
    });
  }

  detectPlanarChamfers(brepFaces, uniquePositions, triIndices, triToFace, edgeTable, modelRadius);

  // Suppress interior tessellation creases inside confirmed analytic curved surfaces
  // so coarse SolidWorks slots, holes, and fillets yield clean degree-2 rim loops and arcs.
  for (let e = 0; e < edgeCount; e++) {
    if (!isCrease[e] || eTriCount[e] !== 2) continue;
    const t1 = eTri1[e];
    const t2 = eTri2[e];
    if (t1 < 0 || t2 < 0) continue;
    const f1 = triToFace[t1];
    if (f1 < 0 || f1 !== triToFace[t2]) continue;
    const st = brepFaces[f1] && brepFaces[f1].surfaceType;
    if (st === 'cylinder' || st === 'cone' || st === 'sphere') {
      isCrease[e] = 0;
    }
  }

  const creaseEdges = new Int32Array(edgeCount);
  let creaseCount = 0;
  const cDeg = new Int32Array(uniqueCount);
  for (let e = 0; e < edgeCount; e++) {
    if (!isCrease[e]) continue;
    creaseEdges[creaseCount++] = e;
    cDeg[eU[e]]++;
    cDeg[eV[e]]++;
  }

  const cOffset = new Int32Array(uniqueCount + 1);
  let totalHalf = 0;
  for (let vi = 0; vi < uniqueCount; vi++) {
    cOffset[vi] = totalHalf;
    totalHalf += cDeg[vi];
  }
  cOffset[uniqueCount] = totalHalf;

  const cNbr = new Int32Array(totalHalf);
  const cEdge = new Int32Array(totalHalf);
  const cFill = new Int32Array(uniqueCount);
  for (let ci0 = 0; ci0 < creaseCount; ci0++) {
    const ce0 = creaseEdges[ci0];
    const u0v = eU[ce0];
    const v0v = eV[ce0];
    const posU = cOffset[u0v] + cFill[u0v]++;
    cNbr[posU] = v0v;
    cEdge[posU] = ce0;
    const posV = cOffset[v0v] + cFill[v0v]++;
    cNbr[posV] = u0v;
    cEdge[posV] = ce0;
  }

  // Stage 5: Closed Circular Loop Extraction, Centered Kåsa Circle Fit & Taubin Arc Decomposition
  const visitedLoopNodes = new Uint8Array(uniqueCount);
  const isCircleEdge = new Uint8Array(edgeCount);
  /** @type {any[]} */
  const edgeFeatures = [];

  // 4.1 Trace clean 2-regular cycles
  for (let startNode = 0; startNode < uniqueCount; startNode++) {
    if (visitedLoopNodes[startNode] || cDeg[startNode] !== 2) continue;

    const loop = [startNode];
    const loopEdges = [];
    visitedLoopNodes[startNode] = 1;
    let prev = startNode;
    const offS = cOffset[startNode];
    let currNode = cNbr[offS];
    loopEdges.push(cEdge[offS]);
    let isClosed = false;

    while (currNode !== -1) {
      if (currNode === startNode) {
        isClosed = true;
        break;
      }
      if (cDeg[currNode] !== 2 || visitedLoopNodes[currNode]) break;

      visitedLoopNodes[currNode] = 1;
      loop.push(currNode);
      const offC = cOffset[currNode];
      const nextIdx = (cNbr[offC] === prev) ? (offC + 1) : offC;
      prev = currNode;
      currNode = cNbr[nextIdx];
      loopEdges.push(cEdge[nextIdx]);
    }

    if (isClosed && loop.length >= MIN_LOOP_VERTICES) {
      const circleFeat = fitCircleToLoop(loop, uniquePositions, tols);
      if (circleFeat) {
        circleFeat.isHole = classifyCircleIsHole(
          loopEdges, circleFeat.center, circleFeat.normal,
          eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions
        );
        edgeFeatures.push(circleFeat);
        for (let j = 0; j < loopEdges.length; j++) {
          isCircleEdge[loopEdges[j]] = 1;
        }
      }
    }
  }

  // 4.2 Bounded cycle search for holes with branched vertices (degree >= 3)
  const evaluatedCycleKeys = new Set();
  const inPath = new Uint8Array(uniqueCount);
  let dfsSteps = 0;
  let totalDfsSteps = 0;

  /** @param {number} rootNode @param {number} currentNode @param {number} parentNode @param {number[]} path @param {number[]} pathEdges @param {number} depth */
  function searchCyclesDFS(rootNode, currentNode, parentNode, path, pathEdges, depth) {
    if (++dfsSteps > MAX_DFS_STEPS || ++totalDfsSteps > MAX_TOTAL_DFS_STEPS) return;
    if (depth > MAX_DFS_DEPTH) return;
    const offStart = cOffset[currentNode];
    const offEnd = cOffset[currentNode + 1];

    for (let ni = offStart; ni < offEnd; ni++) {
      const nbr = cNbr[ni];
      const edgeId = cEdge[ni];
      if (nbr === parentNode) continue;
      if (isCircleEdge[edgeId]) continue;

      if (nbr === rootNode) {
        if (path.length >= MIN_LOOP_VERTICES) {
          const cycleKey = canonicalCycleKey(path);
          if (!evaluatedCycleKeys.has(cycleKey)) {
            evaluatedCycleKeys.add(cycleKey);
            const feat = fitCircleToLoop(path, uniquePositions, tols);
            if (feat) {
              const fullEdges = pathEdges.concat([edgeId]);
              feat.isHole = classifyCircleIsHole(
                fullEdges, feat.center, feat.normal,
                eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions
              );
              edgeFeatures.push(feat);
              for (let fe = 0; fe < fullEdges.length; fe++) {
                isCircleEdge[fullEdges[fe]] = 1;
              }
            }
          }
        }
        continue;
      }

      if (!inPath[nbr] && depth < MAX_DFS_DEPTH) {
        inPath[nbr] = 1;
        path.push(nbr);
        pathEdges.push(edgeId);
        searchCyclesDFS(rootNode, nbr, currentNode, path, pathEdges, depth + 1);
        path.pop();
        pathEdges.pop();
        inPath[nbr] = 0;
      }
    }
  }

  for (let bNode = 0; bNode < uniqueCount; bNode++) {
    if (totalDfsSteps > MAX_TOTAL_DFS_STEPS) break;
    if (cDeg[bNode] >= 3 && !visitedLoopNodes[bNode]) {
      dfsSteps = 0;
      inPath[bNode] = 1;
      searchCyclesDFS(bNode, bNode, -1, [bNode], [], 0);
      inPath[bNode] = 0;
    }
  }

  // 4.3 Trace maximal degree-2 crease chains (open wires and closed mixed loops)
  // and decompose into lines and Taubin-fitted planar arcs.
  const mergedEdgeUsed = new Uint8Array(edgeCount);
  const arcFitOpts = {
    minLineLength: tols.minLineLength,
    minRadius: tols.minCircleRadius,
    planarTol: tols.holePlanarTol,
    radialTol: tols.holePlanarTol
  };

  /**
   * Determine arc concavity from adjacent wall triangle normals around the arc rim.
   * @param {any} arc
   * @param {number[]} chainEdges
   */
  const classifyArcIsConcave = (arc, chainEdges) => {
    const cx = arc.center[0], cy = arc.center[1], cz = arc.center[2];
    const nx = arc.normal[0], ny = arc.normal[1], nz = arc.normal[2];
    const arcPts = arc.points;
    const numArcPts = arcPts ? Math.floor(arcPts.length / 3) : 0;
    const matchTol = Math.max(1e-3, tols.holePlanarTol * 0.5);
    const matchTolSq = matchTol * matchTol;

    /** @param {number} vId */
    const vertOnArc = (vId) => {
      const p3 = vId * 3;
      const vx = uniquePositions[p3], vy = uniquePositions[p3 + 1], vz = uniquePositions[p3 + 2];
      for (let i = 0; i < numArcPts; i++) {
        const dx = vx - arcPts[i * 3];
        const dy = vy - arcPts[i * 3 + 1];
        const dz = vz - arcPts[i * 3 + 2];
        if (dx * dx + dy * dy + dz * dz <= matchTolSq) return true;
      }
      return false;
    };

    let radialDotSum = 0;
    let wallSamples = 0;
    for (let i = 0; i < chainEdges.length; i++) {
      const e = chainEdges[i];
      const u = eU[e], v = eV[e];
      if (!vertOnArc(u) || !vertOnArc(v)) continue;

      const u3 = u * 3, v3 = v * 3;
      const mx = 0.5 * (uniquePositions[u3] + uniquePositions[v3]);
      const my = 0.5 * (uniquePositions[u3 + 1] + uniquePositions[v3 + 1]);
      const mz = 0.5 * (uniquePositions[u3 + 2] + uniquePositions[v3 + 2]);
      const dx = mx - cx, dy = my - cy, dz = mz - cz;
      const axComp = dx * nx + dy * ny + dz * nz;
      const rx = dx - axComp * nx;
      const ry = dy - axComp * ny;
      const rz = dz - axComp * nz;
      const rLen = Math.hypot(rx, ry, rz);
      if (rLen < 1e-9) continue;

      const t1 = eTri1[e];
      const t2 = eTriCount[e] >= 2 ? eTri2[e] : -1;
      for (let s = 0; s < 2; s++) {
        const t = s === 0 ? t1 : t2;
        if (t < 0 || isDegenerateTri[t]) continue;
        const t3 = t * 3;
        const fnx = faceNormals[t3], fny = faceNormals[t3 + 1], fnz = faceNormals[t3 + 2];
        if (Math.abs(fnx * nx + fny * ny + fnz * nz) >= 0.7) continue;
        radialDotSum += (fnx * rx + fny * ry + fnz * rz) / rLen;
        wallSamples++;
      }
    }
    return wallSamples > 0 ? radialDotSum < 0 : false;
  };

  /** @param {number[]} chainNodes @param {number[]} chainEdges @param {boolean} isClosedChain */
  const emitDecomposedChain = (chainNodes, chainEdges, isClosedChain) => {
    if (chainNodes.length < 2) return;
    /** @type {Array<[number, number, number]>} */
    const pts3D = new Array(chainNodes.length);
    for (let k = 0; k < chainNodes.length; k++) {
      const v3 = chainNodes[k] * 3;
      pts3D[k] = [uniquePositions[v3], uniquePositions[v3 + 1], uniquePositions[v3 + 2]];
    }
    const decomposed = decomposePolylineToLinesAndArcs(pts3D, isClosedChain, arcFitOpts);
    for (let d = 0; d < decomposed.length; d++) {
      const feat = decomposed[d];
      if (feat.type === 'arc') {
        feat.isConcave = classifyArcIsConcave(feat, chainEdges);
        feat.isFullCircle = false;
        feat.isHole = false;
      }
      edgeFeatures.push(feat);
    }
  };

  // Pass 1: open chains and lasso loops anchored at degree != 2 junctions
  for (let u = 0; u < uniqueCount; u++) {
    if (cDeg[u] === 0 || cDeg[u] === 2) continue;
    const offStart = cOffset[u];
    const offEnd = cOffset[u + 1];
    for (let slot = offStart; slot < offEnd; slot++) {
      const startEdge = cEdge[slot];
      if (isCircleEdge[startEdge] || mergedEdgeUsed[startEdge]) continue;
      mergedEdgeUsed[startEdge] = 1;
      let prev = u;
      let curr = cNbr[slot];
      const chainNodes = [u, curr];
      const chainEdges = [startEdge];
      let isClosedChain = false;

      while (cDeg[curr] === 2) {
        const offC = cOffset[curr];
        const nextSlot = (cNbr[offC] === prev) ? (offC + 1) : offC;
        const nextNode = cNbr[nextSlot];
        const nextEdge = cEdge[nextSlot];
        if (isCircleEdge[nextEdge] || mergedEdgeUsed[nextEdge]) break;
        mergedEdgeUsed[nextEdge] = 1;
        chainEdges.push(nextEdge);
        if (nextNode === u) {
          isClosedChain = chainNodes.length >= 3;
          break;
        }
        prev = curr;
        curr = nextNode;
        chainNodes.push(curr);
      }
      emitDecomposedChain(chainNodes, chainEdges, isClosedChain);
    }
  }

  // Pass 2: pure degree-2 closed mixed loops (slot racetracks, rounded rectangles)
  for (let ci = 0; ci < creaseCount; ci++) {
    const ce = creaseEdges[ci];
    if (isCircleEdge[ce] || mergedEdgeUsed[ce]) continue;
    mergedEdgeUsed[ce] = 1;
    const start = eU[ce];
    let prev = start;
    let curr = eV[ce];
    const chainNodes = [start, curr];
    const chainEdges = [ce];
    let isClosedChain = false;

    while (cDeg[curr] === 2) {
      const offC = cOffset[curr];
      const nextSlot = (cNbr[offC] === prev) ? (offC + 1) : offC;
      const nextNode = cNbr[nextSlot];
      const nextEdge = cEdge[nextSlot];
      if (nextNode === start) {
        if (!isCircleEdge[nextEdge] && !mergedEdgeUsed[nextEdge]) {
          mergedEdgeUsed[nextEdge] = 1;
          chainEdges.push(nextEdge);
          isClosedChain = chainNodes.length >= 3;
        }
        break;
      }
      if (isCircleEdge[nextEdge] || mergedEdgeUsed[nextEdge]) break;
      mergedEdgeUsed[nextEdge] = 1;
      prev = curr;
      curr = nextNode;
      chainNodes.push(curr);
      chainEdges.push(nextEdge);
    }
    emitDecomposedChain(chainNodes, chainEdges, isClosedChain);
  }

  // Stage 6: Edge Line Indices Packing for THREE.LineSegments
  const edgeIndices = new Uint32Array(creaseCount * 2);
  for (let ei = 0; ei < creaseCount; ei++) {
    const cre = creaseEdges[ei];
    edgeIndices[ei * 2] = weldedToOriginalIndex[eU[cre]];
    edgeIndices[ei * 2 + 1] = weldedToOriginalIndex[eV[cre]];
  }

  const hasEdges = edgeCount > 0;
  return {
    edgeFeatures,
    brepFaces,
    edgeIndices,
    topology: {
      isWatertight: hasEdges && openBoundaryEdges === 0 && nonManifoldEdges === 0,
      isManifold: hasEdges && nonManifoldEdges === 0,
      openEdgeCount: openBoundaryEdges,
      openBoundaryEdgeCount: openBoundaryEdges,
      nonManifoldEdgeCount: nonManifoldEdges,
      inconsistentOrientationEdgeCount
    }
  };
}

export const MeshFeatureDetector = {
  detectFeatures,
  fitCircleToLoop,
  canonicalCycleKey,
  returnsTopology: true
};

export default MeshFeatureDetector;
