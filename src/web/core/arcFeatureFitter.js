/**
 * Pure ES2022 geometric feature fitter for CAD polylines, arcs, slots, and planar chamfers.
 * Zero external dependencies.
 */

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const COS_80 = Math.cos(80 * DEG_TO_RAD);
const COS_10 = Math.cos(10 * DEG_TO_RAD);
const MIN_PARENT_ANGLE_RAD = 25 * DEG_TO_RAD;
const MAX_PARENT_ANGLE_RAD = 155 * DEG_TO_RAD;
const ANGLE_SUM_TOL_RAD = 3.5 * DEG_TO_RAD;
const STRAIGHT_DOT_THRESHOLD = 0.994;
const SHARP_CORNER_DOT = 0.72;
const SMOOTH_ADJ_DOT = 0.85;
const CURVE_KINK_DOT = 0.55;

/**
 * Clamp numeric value to [lo, hi].
 * @param {number} v
 * @param {number} lo
 * @param {number} hi
 * @returns {number}
 */
function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

/**
 * Symmetric 3x3 Jacobi eigendecomposition sorted ascending by eigenvalue.
 * @param {number} a00
 * @param {number} a01
 * @param {number} a02
 * @param {number} a11
 * @param {number} a12
 * @param {number} a22
 * @returns {Array<{ val: number, vec: [number, number, number] }>}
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

  for (let iter = 0; iter < 40; iter++) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(A[0][1]);
    if (Math.abs(A[0][2]) > maxOff) { maxOff = Math.abs(A[0][2]); p = 0; q = 2; }
    if (Math.abs(A[1][2]) > maxOff) { maxOff = Math.abs(A[1][2]); p = 1; q = 2; }
    if (maxOff < 1e-15) break;

    const app = A[p][p];
    const aqq = A[q][q];
    const apq = A[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0
      ? 1 / (tau + Math.sqrt(1 + tau * tau))
      : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    A[p][p] = app - t * apq;
    A[q][q] = aqq + t * apq;
    A[p][q] = 0;
    A[q][p] = 0;

    for (let r = 0; r < 3; r++) {
      if (r !== p && r !== q) {
        const arp = A[r][p];
        const arq = A[r][q];
        A[r][p] = c * arp - s * arq;
        A[p][r] = A[r][p];
        A[r][q] = s * arp + c * arq;
        A[q][r] = A[r][q];
      }
      const vrp = V[r][p];
      const vrq = V[r][q];
      V[r][p] = c * vrp - s * vrq;
      V[r][q] = s * vrp + c * vrq;
    }
  }

  /** @type {Array<{ val: number, vec: [number, number, number] }>} */
  const pairs = [
    { val: A[0][0], vec: [V[0][0], V[1][0], V[2][0]] },
    { val: A[1][1], vec: [V[0][1], V[1][1], V[2][1]] },
    { val: A[2][2], vec: [V[0][2], V[1][2], V[2][2]] }
  ];
  pairs.sort((a, b) => a.val - b.val);
  return pairs;
}

/**
 * Centered, scale-normalized Taubin algebraic 2D circle fit.
 * Eliminates Kasa radius-shrinking bias on short 30-180 degree arcs.
 * @param {ArrayLike<number>} uPts
 * @param {ArrayLike<number>} vPts
 * @returns {{ cU: number, cV: number, radius: number, rmsError: number, maxError: number } | null}
 */
export function fitCircleTaubin2D(uPts, vPts) {
  if (!uPts || !vPts) return null;
  const n = Math.min(uPts.length, vPts.length);
  if (n < 3) return null;

  let meanU = 0;
  let meanV = 0;
  for (let i = 0; i < n; i++) {
    const u = uPts[i];
    const v = vPts[i];
    if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
    meanU += u;
    meanV += v;
  }
  meanU /= n;
  meanV /= n;

  let rawMz = 0;
  for (let i = 0; i < n; i++) {
    const du = uPts[i] - meanU;
    const dv = vPts[i] - meanV;
    rawMz += du * du + dv * dv;
  }
  rawMz /= n;
  if (!(rawMz > 1e-24) || !Number.isFinite(rawMz)) return null;

  // Normalize by RMS radius around centroid so moment thresholds remain scale-invariant
  const scale = Math.sqrt(rawMz);
  const invScale = 1 / scale;

  let Mxx = 0;
  let Myy = 0;
  let Mxy = 0;
  let Mxz = 0;
  let Myz = 0;
  let Mzz = 0;

  for (let i = 0; i < n; i++) {
    const xi = (uPts[i] - meanU) * invScale;
    const yi = (vPts[i] - meanV) * invScale;
    const zi = xi * xi + yi * yi;
    Mxx += xi * xi;
    Myy += yi * yi;
    Mxy += xi * yi;
    Mxz += xi * zi;
    Myz += yi * zi;
    Mzz += zi * zi;
  }

  Mxx /= n;
  Myy /= n;
  Mxy /= n;
  Mxz /= n;
  Myz /= n;
  Mzz /= n;

  const Mz = Mxx + Myy;
  const Cov_xy = Mxx * Myy - Mxy * Mxy;
  const Var_z = Mzz - Mz * Mz;

  if (!Number.isFinite(Cov_xy) || !Number.isFinite(Var_z) || Cov_xy <= 1e-12 * Mz * Mz) {
    return null;
  }

  const A3 = 4 * Mz;
  const A2 = -3 * Mz * Mz - Mzz;
  const A1 = Var_z * Mz + 4 * Cov_xy * Mz - Mxz * Mxz - Myz * Myz;
  const A0 = Mxz * (Mxz * Myy - Myz * Mxy) + Myz * (Myz * Mxx - Mxz * Mxy) - Var_z * Cov_xy;

  const A22 = A2 + A2;
  const A33 = A3 + A3 + A3;

  let x = 0;
  let y = A0;
  for (let iter = 0; iter < 8; iter++) {
    if (Math.abs(y) <= 1e-15) break;
    const dy = A1 + x * (A22 + A33 * x);
    if (!Number.isFinite(dy) || Math.abs(dy) < 1e-18) break;
    const xPrev = x;
    x = xPrev - y / dy;
    if (!Number.isFinite(x) || x < 0) {
      x = 0;
      break;
    }
    if (Math.abs(x - xPrev) <= 1e-12 * Math.max(1, Math.abs(x))) break;
    y = A0 + x * (A1 + x * (A2 + x * A3));
  }

  const det = x * x - x * Mz + Cov_xy;
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-12 * Mz * Mz) return null;

  const xc = (Mxz * (Myy - x) - Myz * Mxy) / det / 2;
  const yc = (Myz * (Mxx - x) - Mxz * Mxy) / det / 2;
  if (!Number.isFinite(xc) || !Number.isFinite(yc)) return null;

  const cU = meanU + xc * scale;
  const cV = meanV + yc * scale;

  let sumR = 0;
  for (let i = 0; i < n; i++) {
    const r = Math.hypot(uPts[i] - cU, vPts[i] - cV);
    if (!Number.isFinite(r)) return null;
    sumR += r;
  }
  const radius = sumR / n;
  if (!(radius > 0) || !Number.isFinite(radius)) return null;

  let sumSqErr = 0;
  let maxError = 0;
  for (let i = 0; i < n; i++) {
    const err = Math.abs(Math.hypot(uPts[i] - cU, vPts[i] - cV) - radius);
    sumSqErr += err * err;
    if (err > maxError) maxError = err;
  }
  const rmsError = Math.sqrt(sumSqErr / n);

  if (!Number.isFinite(rmsError) || !Number.isFinite(maxError)) return null;
  return { cU, cV, radius, rmsError, maxError };
}

/**
 * Remove consecutive near-duplicate points from an ordered 3D polyline.
 * @param {Array<ArrayLike<number>>} points3D
 * @param {boolean} isClosed
 * @param {number} tol
 * @returns {Array<[number, number, number]>}
 */
function cleanPolylinePoints(points3D, isClosed, tol) {
  /** @type {Array<[number, number, number]>} */
  const out = [];
  if (!Array.isArray(points3D)) return out;
  for (let i = 0; i < points3D.length; i++) {
    const p = points3D[i];
    if (!p || p.length < 3) continue;
    const x = p[0];
    const y = p[1];
    const z = p[2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (out.length === 0) {
      out.push([x, y, z]);
    } else {
      const prev = out[out.length - 1];
      if (Math.hypot(x - prev[0], y - prev[1], z - prev[2]) > tol) {
        out.push([x, y, z]);
      }
    }
  }
  if (isClosed && out.length > 2) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2]) <= tol) {
      out.pop();
    }
  }
  return out;
}

/**
 * @typedef {Object} ArcFitOptions
 * @property {number} [minRadius]
 * @property {number} [maxRadius]
 * @property {number} [planarTol]
 * @property {number} [radialTol]
 * @property {number} [minArcSpanDeg]
 * @property {number} [maxArcSpanDeg]
 * @property {number} [maxTurnAngleDeg]
 */

/**
 * @typedef {Object} ArcFeature
 * @property {'arc'} type
 * @property {[number, number, number]} center
 * @property {[number, number, number]} normal
 * @property {number} radius
 * @property {number} diameter
 * @property {number} arcSpanDeg
 * @property {number} arcLength
 * @property {[number, number, number]} start
 * @property {[number, number, number]} midpoint
 * @property {[number, number, number]} end
 * @property {boolean} isFullCircle
 * @property {boolean} isHole
 * @property {boolean} isSlotEnd
 * @property {boolean} [isConcave]
 * @property {Float32Array} points
 */

/**
 * @typedef {Object} LineFeature
 * @property {'line'} type
 * @property {number} length
 * @property {[number, number, number]} start
 * @property {[number, number, number]} end
 * @property {[number, number, number]} midpoint
 * @property {Float32Array} points
 */

/**
 * Fit a planar 3D circular arc to an ordered polyline (>= 4 points, >= 3 segments).
 * Rejects collinear runs, S-curves, full circles (>= 359 deg), and sharp box corners (> 48 deg).
 * @param {Array<ArrayLike<number>>} points3D
 * @param {ArcFitOptions} [options]
 * @returns {ArcFeature | null}
 */
export function fitPlanarArc3D(points3D, options = {}) {
  const pts = cleanPolylinePoints(points3D, false, 1e-9);
  const n = pts.length;
  if (n < 4) return null;

  const minRadius = typeof options.minRadius === 'number' && options.minRadius > 0 ? options.minRadius : 1e-4;
  const maxRadius = typeof options.maxRadius === 'number' && options.maxRadius > 0 ? options.maxRadius : Infinity;
  const planarTol = typeof options.planarTol === 'number' && options.planarTol >= 0 ? options.planarTol : 1e-3;
  const radialTol = typeof options.radialTol === 'number' && options.radialTol >= 0 ? options.radialTol : 1e-3;
  const minArcSpanDeg = typeof options.minArcSpanDeg === 'number' ? options.minArcSpanDeg : 25;
  const maxArcSpanDeg = typeof options.maxArcSpanDeg === 'number' ? options.maxArcSpanDeg : 359;
  const maxTurnAngleDeg = typeof options.maxTurnAngleDeg === 'number' ? options.maxTurnAngleDeg : 48;

  let mx = 0;
  let my = 0;
  let mz = 0;
  for (let i = 0; i < n; i++) {
    mx += pts[i][0];
    my += pts[i][1];
    mz += pts[i][2];
  }
  mx /= n;
  my /= n;
  mz /= n;

  let c00 = 0;
  let c01 = 0;
  let c02 = 0;
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - mx;
    const dy = pts[i][1] - my;
    const dz = pts[i][2] - mz;
    c00 += dx * dx;
    c01 += dx * dy;
    c02 += dx * dz;
    c11 += dy * dy;
    c12 += dy * dz;
    c22 += dz * dz;
  }
  c00 /= n;
  c01 /= n;
  c02 /= n;
  c11 /= n;
  c12 /= n;
  c22 /= n;

  // Fan cross sum from pts[0] stays non-zero and consistently oriented across 0-360 deg convex arcs
  let fnx = 0;
  let fny = 0;
  let fnz = 0;
  const p0x = pts[0][0];
  const p0y = pts[0][1];
  const p0z = pts[0][2];
  for (let i = 1; i < n - 1; i++) {
    const ax = pts[i][0] - p0x;
    const ay = pts[i][1] - p0y;
    const az = pts[i][2] - p0z;
    const bx = pts[i + 1][0] - p0x;
    const by = pts[i + 1][1] - p0y;
    const bz = pts[i + 1][2] - p0z;
    fnx += ay * bz - az * by;
    fny += az * bx - ax * bz;
    fnz += ax * by - ay * bx;
  }
  const fnLen = Math.hypot(fnx, fny, fnz);

  const trace = c00 + c11 + c22;
  if (!(trace > 1e-24)) return null;
  const eig = eigenSymmetric3x3(c00, c01, c02, c11, c12, c22);

  let nx = 0;
  let ny = 0;
  let nz = 0;
  if (eig[1].val > 1e-10 * trace) {
    nx = eig[0].vec[0];
    ny = eig[0].vec[1];
    nz = eig[0].vec[2];
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return null;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;
    if (fnLen > 1e-12 && (nx * fnx + ny * fny + nz * fnz) < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
  } else if (fnLen > 1e-12) {
    nx = fnx / fnLen;
    ny = fny / fnLen;
    nz = fnz / fnLen;
  } else {
    return null;
  }

  // Orthonormal basis (u, v) spanning the fitted plane
  const refX = Math.abs(nx) < 0.9 ? 1 : 0;
  const refY = Math.abs(nx) < 0.9 ? 0 : 1;
  let ux = ny * 0 - nz * refY;
  let uy = nz * refX - nx * 0;
  let uz = nx * refY - ny * refX;
  const uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-12) return null;
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;
  const vx = ny * uz - nz * uy;
  const vy = nz * ux - nx * uz;
  const vz = nx * uy - ny * ux;

  const uPts = new Float64Array(n);
  const vPts = new Float64Array(n);
  let maxPlaneDist = 0;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - mx;
    const dy = pts[i][1] - my;
    const dz = pts[i][2] - mz;
    const dPlane = Math.abs(dx * nx + dy * ny + dz * nz);
    if (dPlane > maxPlaneDist) maxPlaneDist = dPlane;
    uPts[i] = dx * ux + dy * uy + dz * uz;
    vPts[i] = dx * vx + dy * vy + dz * vz;
  }

  const fit = fitCircleTaubin2D(uPts, vPts);
  if (!fit) return null;

  const radius = fit.radius;
  if (radius < minRadius || radius > maxRadius) return null;
  if (maxPlaneDist > Math.max(planarTol, radius * 0.015)) return null;
  if (fit.maxError > Math.max(radialTol, radius * 0.018)) return null;
  if (fit.rmsError > Math.max(radialTol * 0.6, radius * 0.01)) return null;

  // Reject sharp corners (> maxTurnAngleDeg) and S-curve inflections
  const segCount = n - 1;
  const segUx = new Float64Array(segCount);
  const segUy = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const dx = uPts[i + 1] - uPts[i];
    const dy = vPts[i + 1] - vPts[i];
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return null;
    segUx[i] = dx / len;
    segUy[i] = dy / len;
  }

  let turnSign = 0;
  for (let i = 1; i < segCount; i++) {
    const cosTurn = clamp(segUx[i - 1] * segUx[i] + segUy[i - 1] * segUy[i], -1, 1);
    const sinTurn = segUx[i - 1] * segUy[i] - segUy[i - 1] * segUx[i];
    const turnDeg = Math.acos(cosTurn) * RAD_TO_DEG;
    if (turnDeg > maxTurnAngleDeg) return null;
    if (Math.abs(sinTurn) > 1e-3) {
      const s = sinTurn > 0 ? 1 : -1;
      if (turnSign === 0) turnSign = s;
      else if (turnSign !== s) return null;
    }
  }

  // Sum signed central step angles so >180 deg arcs report true sweep
  const cU = fit.cU;
  const cV = fit.cV;
  let signedSweep = 0;
  let radSign = 0;
  for (let i = 0; i < segCount; i++) {
    const r0x = uPts[i] - cU;
    const r0y = vPts[i] - cV;
    const r1x = uPts[i + 1] - cU;
    const r1y = vPts[i + 1] - cV;
    const cross = r0x * r1y - r0y * r1x;
    const dot = r0x * r1x + r0y * r1y;
    const step = Math.atan2(cross, dot);
    if (Math.abs(step) > 1e-3) {
      const s = step > 0 ? 1 : -1;
      if (radSign === 0) radSign = s;
      else if (radSign !== s) return null;
    }
    signedSweep += step;
  }

  const arcSpanDeg = Math.abs(signedSweep) * RAD_TO_DEG;
  if (arcSpanDeg < minArcSpanDeg || arcSpanDeg >= maxArcSpanDeg) return null;

  /** @type {[number, number, number]} */
  const center = [
    mx + cU * ux + cV * vx,
    my + cU * uy + cV * vy,
    mz + cU * uz + cV * vz
  ];

  const pointsFlat = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pointsFlat[i * 3] = pts[i][0];
    pointsFlat[i * 3 + 1] = pts[i][1];
    pointsFlat[i * 3 + 2] = pts[i][2];
  }

  const midIdx = Math.floor(n / 2);
  return {
    type: 'arc',
    center,
    normal: [nx, ny, nz],
    radius,
    diameter: radius * 2,
    arcSpanDeg,
    arcLength: radius * (arcSpanDeg * DEG_TO_RAD),
    start: [pts[0][0], pts[0][1], pts[0][2]],
    midpoint: [pts[midIdx][0], pts[midIdx][1], pts[midIdx][2]],
    end: [pts[n - 1][0], pts[n - 1][1], pts[n - 1][2]],
    isFullCircle: false,
    isHole: false,
    isSlotEnd: arcSpanDeg >= 165 && arcSpanDeg <= 195,
    points: pointsFlat
  };
}

/**
 * Compute median neighboring segment length around index s (excluding s itself).
 * @param {Float64Array} segLens
 * @param {number} s
 * @param {number} numSegs
 * @param {boolean} isClosed
 * @returns {number}
 */
function medianNeighborLength(segLens, s, numSegs, isClosed) {
  /** @type {number[]} */
  const lens = [];
  for (let offset = -3; offset <= 3; offset++) {
    if (offset === 0) continue;
    let idx = s + offset;
    if (isClosed) {
      idx = ((idx % numSegs) + numSegs) % numSegs;
    } else if (idx < 0 || idx >= numSegs) {
      continue;
    }
    if (idx === s) continue;
    lens.push(segLens[idx]);
  }
  if (lens.length === 0) return 0;
  lens.sort((a, b) => a - b);
  const mid = lens.length >> 1;
  return (lens.length & 1) === 1 ? lens[mid] : 0.5 * (lens[mid - 1] + lens[mid]);
}

/**
 * Build a LineFeature from an ordered array of 3D vertices.
 * @param {Array<[number, number, number]>} verts
 * @returns {LineFeature}
 */
function makeLineFeature(verts) {
  const first = verts[0];
  const last = verts[verts.length - 1];
  const length = Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2]);
  const flat = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    flat[i * 3] = verts[i][0];
    flat[i * 3 + 1] = verts[i][1];
    flat[i * 3 + 2] = verts[i][2];
  }
  return {
    type: 'line',
    length,
    start: [first[0], first[1], first[2]],
    end: [last[0], last[1], last[2]],
    midpoint: [
      (first[0] + last[0]) * 0.5,
      (first[1] + last[1]) * 0.5,
      (first[2] + last[2]) * 0.5
    ],
    points: flat
  };
}

/**
 * Check if a contiguous segment sequence stays collinear with its start-to-end chord.
 * Prevents finely tessellated smooth arcs (dot >= 0.994) from being misclassified as straight runs.
 * @param {Array<[number, number, number]>} pts
 * @param {number[]} segIndices
 * @param {Float64Array} dirX
 * @param {Float64Array} dirY
 * @param {Float64Array} dirZ
 * @param {number} nVerts
 * @param {number} planarTol
 * @returns {boolean}
 */
function isRunTrulyCollinear(pts, segIndices, dirX, dirY, dirZ, nVerts, planarTol) {
  const sFirst = segIndices[0];
  const sLast = segIndices[segIndices.length - 1];
  const pStart = pts[sFirst];
  const pEnd = pts[(sLast + 1) % nVerts];
  const chx = pEnd[0] - pStart[0];
  const chy = pEnd[1] - pStart[1];
  const chz = pEnd[2] - pStart[2];
  const chLen = Math.hypot(chx, chy, chz);
  if (chLen < 1e-12) return false;
  const cx = chx / chLen;
  const cy = chy / chLen;
  const cz = chz / chLen;

  const devTol = Math.max(1e-4, Math.max(planarTol * 0.5, 0.001 * chLen));
  const chordDotMin = 0.9995;
  for (let i = 0; i < segIndices.length; i++) {
    const s = segIndices[i];
    if (dirX[s] * cx + dirY[s] * cy + dirZ[s] * cz < chordDotMin) {
      return false;
    }
    const pv = pts[(s + 1) % nVerts];
    const rx = pv[0] - pStart[0];
    const ry = pv[1] - pStart[1];
    const rz = pv[2] - pStart[2];
    const proj = rx * cx + ry * cy + rz * cz;
    const perp = Math.hypot(rx - proj * cx, ry - proj * cy, rz - proj * cz);
    if (perp > devTol) return false;
  }
  return true;
}

/**
 * Emit fallback straight lines for an un-fittable curved segment range, merging collinear runs.
 * @param {Array<[number, number, number]>} verts
 * @param {number} minLineLength
 * @param {Array<LineFeature | ArcFeature>} out
 */
function emitFallbackLines(verts, minLineLength, out) {
  if (verts.length < 2) return;
  /** @type {Array<[number, number, number]>} */
  let cur = [verts[0], verts[1]];
  let pdx = verts[1][0] - verts[0][0];
  let pdy = verts[1][1] - verts[0][1];
  let pdz = verts[1][2] - verts[0][2];
  let plen = Math.hypot(pdx, pdy, pdz) || 1;
  pdx /= plen;
  pdy /= plen;
  pdz /= plen;

  for (let i = 1; i < verts.length - 1; i++) {
    const a = verts[i];
    const b = verts[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / len;
    const ndy = dy / len;
    const ndz = dz / len;
    if (pdx * ndx + pdy * ndy + pdz * ndz >= STRAIGHT_DOT_THRESHOLD) {
      cur.push(b);
    } else {
      const feat = makeLineFeature(cur);
      if (feat.length >= minLineLength) out.push(feat);
      cur = [a, b];
      pdx = ndx;
      pdy = ndy;
      pdz = ndz;
    }
  }
  const tail = makeLineFeature(cur);
  if (tail.length >= minLineLength) out.push(tail);
}

/**
 * Decompose an open wire or closed mixed loop (slot racetrack, rounded rectangle, fillet run)
 * into straight 'line' and planar 'arc' features without splitting arcs across cyclic index 0.
 * @param {Array<ArrayLike<number>>} orderedPoints3D
 * @param {boolean} isClosed
 * @param {ArcFitOptions & { minLineLength?: number }} [options]
 * @returns {Array<LineFeature | ArcFeature>}
 */
export function decomposePolylineToLinesAndArcs(orderedPoints3D, isClosed, options = {}) {
  const minLineLength = typeof options.minLineLength === 'number' && options.minLineLength >= 0
    ? options.minLineLength
    : 1e-4;
  const planarTol = typeof options.planarTol === 'number' && options.planarTol >= 0
    ? options.planarTol
    : 1e-3;

  const pts = cleanPolylinePoints(orderedPoints3D, isClosed, 1e-6);
  const nVerts = pts.length;
  if (nVerts < 2) return [];
  if (!isClosed && nVerts === 2) {
    const seg = makeLineFeature(pts);
    return seg.length >= minLineLength ? [seg] : [];
  }
  if (isClosed && nVerts < 3) return [];

  const numSegs = isClosed ? nVerts : (nVerts - 1);
  const segLens = new Float64Array(numSegs);
  const dirX = new Float64Array(numSegs);
  const dirY = new Float64Array(numSegs);
  const dirZ = new Float64Array(numSegs);

  for (let s = 0; s < numSegs; s++) {
    const a = pts[s];
    const b = pts[(s + 1) % nVerts];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    segLens[s] = len;
    if (len > 1e-12) {
      dirX[s] = dx / len;
      dirY[s] = dy / len;
      dirZ[s] = dz / len;
    }
  }

  /** @param {number} sA @param {number} sB */
  const segDot = (sA, sB) => dirX[sA] * dirX[sB] + dirY[sA] * dirY[sB] + dirZ[sA] * dirZ[sB];

  const isStraightSeg = new Uint8Array(numSegs);

  // Rule 1: >= 2 consecutive collinear segments whose full run stays straight within chord tolerance
  const smoothVisited = new Uint8Array(numSegs);
  for (let s = 0; s < numSegs; s++) {
    if (smoothVisited[s]) continue;
    let start = s;
    if (isClosed) {
      let steps = 0;
      while (steps < numSegs && segDot((start - 1 + numSegs) % numSegs, start) >= STRAIGHT_DOT_THRESHOLD) {
        start = (start - 1 + numSegs) % numSegs;
        steps++;
      }
      if (steps >= numSegs) {
        // Entire closed loop is smooth (e.g. finely tessellated circle/ellipse); keep as curved
        smoothVisited.fill(1);
        break;
      }
    } else {
      while (start > 0 && segDot(start - 1, start) >= STRAIGHT_DOT_THRESHOLD) start--;
    }

    /** @type {number[]} */
    const run = [start];
    smoothVisited[start] = 1;
    let cur = start;
    while (run.length < numSegs) {
      const next = isClosed ? ((cur + 1) % numSegs) : (cur + 1);
      if (!isClosed && next >= numSegs) break;
      if (segDot(cur, next) < STRAIGHT_DOT_THRESHOLD) break;
      if (smoothVisited[next]) break;
      smoothVisited[next] = 1;
      run.push(next);
      cur = next;
    }

    if (run.length >= 2) {
      let domS = run[0];
      for (let i = 1; i < run.length; i++) {
        if (segLens[run[i]] > segLens[domS]) domS = run[i];
      }
      let lo = 0;
      let hi = run.length - 1;
      while (lo <= hi && segDot(run[lo], domS) < 0.9995) lo++;
      while (hi >= lo && segDot(run[hi], domS) < 0.9995) hi--;
      if (hi - lo + 1 >= 2) {
        const trimmed = run.slice(lo, hi + 1);
        if (isRunTrulyCollinear(pts, trimmed, dirX, dirY, dirZ, nVerts, planarTol)) {
          for (let i = 0; i < trimmed.length; i++) isStraightSeg[trimmed[i]] = 1;
        }
      }
    }
  }

  // Rule 2 (dominant straight chord next to smooth arc) & Rule 3 (bounded by sharp corners)
  for (let s = 0; s < numSegs; s++) {
    if (isStraightSeg[s]) continue;
    const hasPrev = isClosed || s > 0;
    const hasNext = isClosed || s < numSegs - 1;
    const prevS = hasPrev ? ((s - 1 + numSegs) % numSegs) : -1;
    const nextS = hasNext ? ((s + 1) % numSegs) : -1;
    const dotPrev = hasPrev ? segDot(prevS, s) : 1;
    const dotNext = hasNext ? segDot(s, nextS) : 1;

    const leftSharp = hasPrev && dotPrev < SHARP_CORNER_DOT;
    const rightSharp = hasNext && dotNext < SHARP_CORNER_DOT;
    if ((leftSharp && rightSharp) || (!hasPrev && rightSharp) || (leftSharp && !hasNext) || (!hasPrev && !hasNext)) {
      isStraightSeg[s] = 1;
      continue;
    }

    const medNbr = medianNeighborLength(segLens, s, numSegs, isClosed);
    const leftOk = !hasPrev || dotPrev >= SMOOTH_ADJ_DOT || dotPrev < SHARP_CORNER_DOT;
    const rightOk = !hasNext || dotNext >= SMOOTH_ADJ_DOT || dotNext < SHARP_CORNER_DOT;
    const bothSmoothEnds = hasPrev && hasNext && dotPrev >= SMOOTH_ADJ_DOT && dotNext >= SMOOTH_ADJ_DOT;
    const hasSmoothEnd = (hasPrev && dotPrev >= SMOOTH_ADJ_DOT) || (hasNext && dotNext >= SMOOTH_ADJ_DOT);
    const lengthRatioThreshold = bothSmoothEnds ? 1.85 : 2.2;
    if (medNbr > 1e-12 && segLens[s] >= lengthRatioThreshold * medNbr && leftOk && rightOk && hasSmoothEnd) {
      isStraightSeg[s] = 1;
    }
  }

  // For closed loops, rotate start to a straight-to-curve or sharp-corner transition
  let rotStart = 0;
  if (isClosed) {
    let found = false;
    for (let s = 0; s < numSegs; s++) {
      const prevS = (s - 1 + numSegs) % numSegs;
      if (isStraightSeg[s] === 1 && isStraightSeg[prevS] === 0) {
        rotStart = s;
        found = true;
        break;
      }
    }
    if (!found) {
      for (let s = 0; s < numSegs; s++) {
        const prevS = (s - 1 + numSegs) % numSegs;
        if (isStraightSeg[s] !== isStraightSeg[prevS]) {
          rotStart = s;
          found = true;
          break;
        }
      }
    }
    if (!found) {
      for (let s = 0; s < numSegs; s++) {
        const prevS = (s - 1 + numSegs) % numSegs;
        if (segDot(prevS, s) < SHARP_CORNER_DOT) {
          rotStart = s;
          break;
        }
      }
    }
  }

  /** @type {Array<LineFeature | ArcFeature>} */
  const features = [];
  let cursor = 0;
  while (cursor < numSegs) {
    const firstSeg = (rotStart + cursor) % numSegs;
    const straightMode = isStraightSeg[firstSeg] === 1;
    /** @type {number[]} */
    const groupSegs = [firstSeg];
    cursor++;

    while (cursor < numSegs) {
      const s = (rotStart + cursor) % numSegs;
      if ((isStraightSeg[s] === 1) !== straightMode) break;
      groupSegs.push(s);
      cursor++;
    }

    if (straightMode) {
      // Split sharp corners within straight groups (e.g. rectangles where every edge is straight)
      /** @type {Array<[number, number, number]>} */
      let lineVerts = [pts[groupSegs[0]], pts[(groupSegs[0] + 1) % nVerts]];
      let prevSeg = groupSegs[0];
      for (let i = 1; i < groupSegs.length; i++) {
        const s = groupSegs[i];
        if (segDot(prevSeg, s) >= STRAIGHT_DOT_THRESHOLD) {
          lineVerts.push(pts[(s + 1) % nVerts]);
        } else {
          const lineFeat = makeLineFeature(lineVerts);
          if (lineFeat.length >= minLineLength) features.push(lineFeat);
          lineVerts = [pts[s], pts[(s + 1) % nVerts]];
        }
        prevSeg = s;
      }
      const tailLine = makeLineFeature(lineVerts);
      if (tailLine.length >= minLineLength) features.push(tailLine);
    } else {
      // Split curved runs at sharp kinks (dot < 0.55) or 2D turn-sign reversals
      let subStart = 0;
      /** @type {[number, number, number] | null} */
      let refNorm = null;

      for (let i = 1; i < groupSegs.length; i++) {
        const sPrev = groupSegs[i - 1];
        const sCur = groupSegs[i];
        const dot = segDot(sPrev, sCur);
        let mustSplit = dot < CURVE_KINK_DOT;

        if (!mustSplit) {
          const cx = dirY[sPrev] * dirZ[sCur] - dirZ[sPrev] * dirY[sCur];
          const cy = dirZ[sPrev] * dirX[sCur] - dirX[sPrev] * dirZ[sCur];
          const cz = dirX[sPrev] * dirY[sCur] - dirY[sPrev] * dirX[sCur];
          const cLen = Math.hypot(cx, cy, cz);
          if (cLen > 1e-2) {
            if (!refNorm) {
              refNorm = [cx / cLen, cy / cLen, cz / cLen];
            } else {
              const align = (cx * refNorm[0] + cy * refNorm[1] + cz * refNorm[2]) / cLen;
              if (align < -0.1) mustSplit = true;
            }
          }
        }

        if (mustSplit) {
          const segSlice = groupSegs.slice(subStart, i);
          /** @type {Array<[number, number, number]>} */
          const subVerts = [pts[segSlice[0]]];
          for (let k = 0; k < segSlice.length; k++) {
            subVerts.push(pts[(segSlice[k] + 1) % nVerts]);
          }
          const arc = segSlice.length >= 3 ? fitPlanarArc3D(subVerts, options) : null;
          if (arc) features.push(arc);
          else emitFallbackLines(subVerts, minLineLength, features);
          subStart = i;
          refNorm = null;
        }
      }

      const finalSegs = groupSegs.slice(subStart);
      /** @type {Array<[number, number, number]>} */
      const finalVerts = [pts[finalSegs[0]]];
      for (let k = 0; k < finalSegs.length; k++) {
        finalVerts.push(pts[(finalSegs[k] + 1) % nVerts]);
      }
      const finalArc = finalSegs.length >= 3 ? fitPlanarArc3D(finalVerts, options) : null;
      if (finalArc) features.push(finalArc);
      else emitFallbackLines(finalVerts, minLineLength, features);
    }
  }

  return features;
}

/**
 * Normalize a 3D vector, returning null if degenerate.
 * @param {number} x
 * @param {number} y
 * @param {number} z
 * @returns {[number, number, number] | null}
 */
function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z);
  if (len < 1e-9 || !Number.isFinite(len)) return null;
  return [x / len, y / len, z / len];
}

/**
 * @typedef {Object} ChamferInfo
 * @property {number} leg1
 * @property {number} leg2
 * @property {number} size
 * @property {number} bevelWidth
 * @property {number} stripLength
 * @property {number} angleDeg
 * @property {number} thetaADeg
 * @property {number} thetaBDeg
 * @property {number} parentAngleDeg
 * @property {boolean} isSymmetric45
 * @property {[number, number, number]} edgeDir
 * @property {[number, number, number]} widthDir
 * @property {[number, number, number]} pMinWidth
 * @property {[number, number, number]} pMaxWidth
 * @property {[number, number, number]} center
 */

/**
 * Detect planar chamfer faces from adjacent planar parent face pairs and Law of Sines leg recovery.
 * Mutates qualifying planar face objects in-place by attaching `face.chamfer`.
 * @param {Array<Record<string, any>>} brepFaces
 * @param {ArrayLike<number>} posArray
 * @param {ArrayLike<number> | null | undefined} idxArray
 * @param {Int32Array} triToFace
 * @param {{ edgeCount: number, eT1: Int32Array, eT2: Int32Array, eCount: Int32Array }} edgeTable
 * @param {number} modelRadius
 * @returns {Array<Record<string, any>>}
 */
export function detectPlanarChamfers(brepFaces, posArray, idxArray, triToFace, edgeTable, modelRadius) {
  if (!Array.isArray(brepFaces) || brepFaces.length === 0 || !posArray || !triToFace || !edgeTable) {
    return brepFaces;
  }

  const faceCount = brepFaces.length;
  const radiusScale = (typeof modelRadius === 'number' && Number.isFinite(modelRadius) && modelRadius > 0)
    ? modelRadius
    : 50;

  /** @type {Array<[number, number, number] | null>} */
  const faceNormals = new Array(faceCount).fill(null);
  for (let f = 0; f < faceCount; f++) {
    const bf = brepFaces[f];
    if (!bf || bf.surfaceType !== 'plane' || !(bf.areaMm2 > 0) || !bf.normal || bf.normal.length < 3) continue;
    faceNormals[f] = normalize3(bf.normal[0], bf.normal[1], bf.normal[2]);
  }

  /** @type {Array<Map<number, number> | null>} */
  const faceAdj = new Array(faceCount).fill(null);
  const { edgeCount, eCount, eT1, eT2 } = edgeTable;
  const numTris = triToFace.length;

  for (let e = 0; e < edgeCount; e++) {
    if (eCount[e] < 2) continue;
    const t1 = eT1[e];
    const t2 = eT2[e];
    if (t1 < 0 || t2 < 0 || t1 >= numTris || t2 >= numTris) continue;
    const f1 = triToFace[t1];
    const f2 = triToFace[t2];
    if (f1 < 0 || f2 < 0 || f1 === f2 || f1 >= faceCount || f2 >= faceCount) continue;

    let m1 = faceAdj[f1];
    if (!m1) { m1 = new Map(); faceAdj[f1] = m1; }
    m1.set(f2, (m1.get(f2) || 0) + 1);

    let m2 = faceAdj[f2];
    if (!m2) { m2 = new Map(); faceAdj[f2] = m2; }
    m2.set(f1, (m2.get(f1) || 0) + 1);
  }

  const maxBevelWidth = radiusScale * 0.45;
  const posLen = posArray.length;

  for (let fc = 0; fc < faceCount; fc++) {
    const nc = faceNormals[fc];
    if (!nc) continue;
    const bf = brepFaces[fc];
    const adjMap = faceAdj[fc];
    if (!adjMap || adjMap.size < 2) continue;

    /** @type {Array<{ fIdx: number, n: [number, number, number], theta: number, sharedEdges: number, areaMm2: number, d: [number, number, number] }>} */
    const candidates = [];
    for (const [fNbr, sharedEdges] of adjMap.entries()) {
      const nNbr = faceNormals[fNbr];
      if (!nNbr) continue;
      const dotCN = nc[0] * nNbr[0] + nc[1] * nNbr[1] + nc[2] * nNbr[2];
      if (dotCN < COS_80 || dotCN > COS_10) continue;
      const creaseDir = normalize3(
        nc[1] * nNbr[2] - nc[2] * nNbr[1],
        nc[2] * nNbr[0] - nc[0] * nNbr[2],
        nc[0] * nNbr[1] - nc[1] * nNbr[0]
      );
      if (!creaseDir) continue;
      candidates.push({
        fIdx: fNbr,
        n: nNbr,
        theta: Math.acos(clamp(dotCN, -1, 1)),
        sharedEdges,
        areaMm2: brepFaces[fNbr].areaMm2,
        d: creaseDir
      });
    }
    if (candidates.length < 2) continue;

    let bestA = null;
    let bestB = null;
    let bestEdges = -1;
    let bestArea = -1;

    for (let i = 0; i < candidates.length; i++) {
      const cA = candidates[i];
      for (let j = i + 1; j < candidates.length; j++) {
        const cB = candidates[j];
        const dotAB = cA.n[0] * cB.n[0] + cA.n[1] * cB.n[1] + cA.n[2] * cB.n[2];
        if (Math.abs(dotAB) >= 0.96) continue;
        const creaseAlign = Math.abs(cA.d[0] * cB.d[0] + cA.d[1] * cB.d[1] + cA.d[2] * cB.d[2]);
        if (creaseAlign < 0.985) continue;

        const thetaAB = Math.acos(clamp(dotAB, -1, 1));
        if (thetaAB < MIN_PARENT_ANGLE_RAD || thetaAB > MAX_PARENT_ANGLE_RAD) continue;
        if (Math.abs((cA.theta + cB.theta) - thetaAB) > ANGLE_SUM_TOL_RAD) continue;

        const edgeScore = cA.sharedEdges + cB.sharedEdges;
        const areaScore = cA.areaMm2 + cB.areaMm2;
        if (edgeScore > bestEdges || (edgeScore === bestEdges && areaScore > bestArea)) {
          bestEdges = edgeScore;
          bestArea = areaScore;
          bestA = cA;
          bestB = cB;
        }
      }
    }

    if (!bestA || !bestB) continue;

    const edgeDir = bestA.d;
    const widthDir = normalize3(
      nc[1] * edgeDir[2] - nc[2] * edgeDir[1],
      nc[2] * edgeDir[0] - nc[0] * edgeDir[2],
      nc[0] * edgeDir[1] - nc[1] * edgeDir[0]
    );
    if (!widthDir) continue;

    let wMin = Infinity;
    let wMax = -Infinity;
    let dMin = Infinity;
    let dMax = -Infinity;
    let sumN = 0;
    let vCount = 0;
    const seenVerts = new Set();

    /** @param {number} t */
    const visitTri = (t) => {
      for (let k = 0; k < 3; k++) {
        const vi = idxArray ? idxArray[t * 3 + k] : (t * 3 + k);
        if (vi < 0 || seenVerts.has(vi)) continue;
        const p3 = vi * 3;
        if (p3 + 2 >= posLen) continue;
        seenVerts.add(vi);
        const vx = posArray[p3];
        const vy = posArray[p3 + 1];
        const vz = posArray[p3 + 2];
        const w = vx * widthDir[0] + vy * widthDir[1] + vz * widthDir[2];
        const d = vx * edgeDir[0] + vy * edgeDir[1] + vz * edgeDir[2];
        const p = vx * nc[0] + vy * nc[1] + vz * nc[2];
        if (w < wMin) wMin = w;
        if (w > wMax) wMax = w;
        if (d < dMin) dMin = d;
        if (d > dMax) dMax = d;
        sumN += p;
        vCount++;
      }
    };

    if (bf.triangles && bf.triangles.length > 0) {
      for (let i = 0; i < bf.triangles.length; i++) visitTri(bf.triangles[i]);
    } else {
      const startT = Math.max(0, bf.first | 0);
      const endT = Math.min(numTris - 1, bf.last | 0);
      for (let t = startT; t <= endT; t++) {
        if (triToFace[t] === fc) visitTri(t);
      }
    }

    if (vCount < 3) continue;

    const bevelWidth = wMax - wMin;
    const stripLength = dMax - dMin;
    if (bevelWidth <= 1e-4 || bevelWidth > maxBevelWidth) continue;

    const aspectOk = stripLength / bevelWidth >= 1.2;
    const parentsLarger = bestA.areaMm2 >= bf.areaMm2 * 1.4 && bestB.areaMm2 >= bf.areaMm2 * 1.4;
    if (!aspectOk && !parentsLarger) continue;

    const sumTheta = bestA.theta + bestB.theta;
    const sinSum = Math.sin(sumTheta);
    if (Math.abs(sinSum) < 1e-6) continue;

    const legA = (bevelWidth * Math.sin(bestB.theta)) / sinSum;
    const legB = (bevelWidth * Math.sin(bestA.theta)) / sinSum;
    const thetaADeg = bestA.theta * RAD_TO_DEG;
    const thetaBDeg = bestB.theta * RAD_TO_DEG;
    const isSymmetric45 =
      Math.abs(thetaADeg - 45) <= 1.5 &&
      Math.abs(thetaBDeg - 45) <= 1.5 &&
      Math.abs(legA - legB) <= Math.max(0.05, 0.03 * Math.max(legA, legB));

    const leg1 = Math.min(legA, legB);
    const leg2 = Math.max(legA, legB);
    const angleDeg = Math.min(thetaADeg, thetaBDeg);
    const dMid = 0.5 * (dMin + dMax);
    const wMid = 0.5 * (wMin + wMax);
    const nMean = sumN / vCount;

    /** @param {number} wVal @returns {[number, number, number]} */
    const toWorld = (wVal) => [
      edgeDir[0] * dMid + widthDir[0] * wVal + nc[0] * nMean,
      edgeDir[1] * dMid + widthDir[1] * wVal + nc[1] * nMean,
      edgeDir[2] * dMid + widthDir[2] * wVal + nc[2] * nMean
    ];

    /** @type {ChamferInfo} */
    const chamfer = {
      leg1,
      leg2,
      size: isSymmetric45 ? (legA + legB) * 0.5 : leg1,
      bevelWidth,
      stripLength,
      angleDeg,
      thetaADeg,
      thetaBDeg,
      parentAngleDeg: sumTheta * RAD_TO_DEG,
      isSymmetric45,
      edgeDir: [edgeDir[0], edgeDir[1], edgeDir[2]],
      widthDir: [widthDir[0], widthDir[1], widthDir[2]],
      pMinWidth: toWorld(wMin),
      pMaxWidth: toWorld(wMax),
      center: toWorld(wMid)
    };
    bf.chamfer = chamfer;
  }

  return brepFaces;
}
