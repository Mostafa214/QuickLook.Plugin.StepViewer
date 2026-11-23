/**
 * meshFeatureDetector.js — Smart Mesh Feature Detection & Measurement Snapping
 * QuickLook.Plugin.StepViewer native STL CAD Intelligence
 *
 * Provides:
 *  - Stage 1: Spatial Vertex Quantization & Welding (1 micron resolution, Float64 exact keys, zero Int32 overflow)
 *  - Stage 2: Adjacency Graph & Face Normal / Area computation
 *  - Stage 3: Sharp Crease Edge Detection (dihedral angle > 25 deg, boundary edges, non-manifold edges)
 *  - Stage 4: Closed Circular Loop Extraction, Regular Polygon Rejection, Hole vs Shaft Classification & Centered Kåsa Circle Fit
 *  - Stage 5: Analytic Surface Classification (plane, cylinder, cone, sphere) + Coplanar Flood-Fill BFS
 *  - Stage 6: Edge Line Indices Packing for THREE.LineSegments CAD edge rendering
 *
 * Zero external dependencies. UMD module (Node.js & browser compatible).
 */

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MeshFeatureDetector = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var INV_TOL = 1000; // 1 micron resolution = 1000 units/mm
  var CREASE_COS_THRESHOLD = 0.9063077870366499; // cos(25 deg)
  var COPLANAR_COS_THRESHOLD = 0.999; // cos(2.5 deg) ~ 0.999 to prevent normal drift on curved surfaces
  var PLANE_DIST_TOL = 0.05; // 0.05 mm plane offset tolerance
  var HOLE_PLANAR_TOL = 0.10; // 0.10 mm planarity residual for circular loops
  var MIN_CIRCLE_RADIUS = 0.20; // 0.20 mm minimum circular hole radius
  var MAX_RADIAL_RESIDUAL_RATIO = 0.035; // max 3.5% radial deviation from circle fit (rejects subdivided hex/octagons)
  var MIN_LOOP_VERTICES = 12; // reject regular polygons (hex=6, octagon=8, decagon=10)
  var MAX_CHORD_TURN_COS = 0.766044443118978; // cos(40 deg) — consecutive chord turning angle must be <= 40 deg
  var MAX_CHORD_SPAN_RATIO = 0.7653668647301796; // 2*sin(22.5 deg) — reject flat sides spanning > 45 deg
  var MAX_DFS_DEPTH = 128;
  var MAX_DFS_STEPS = 2048;
  var MAX_TOTAL_DFS_STEPS = 48000;

  /**
   * Helper to compute next power of two
   */
  function nextPowerOfTwo(v) {
    var p = 1;
    while (p < v) p <<= 1;
    return p;
  }

  /**
   * Extract raw position and index arrays from various geometry representations.
   */
  function extractGeometryData(input) {
    if (!input) return null;

    var positions = null;
    var indices = null;

    if (input.isMesh && input.geometry) {
      input = input.geometry;
    }

    if (input.attributes && input.attributes.position) {
      var posAttr = input.attributes.position;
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

    var numTriangles = indices ? (indices.length / 3) | 0 : (positions.length / 9) | 0;
    return {
      positions: positions,
      indices: indices,
      numTriangles: numTriangles
    };
  }

  /**
   * Symmetric 3x3 Jacobi eigendecomposition.
   * Returns eigenvalues sorted ascending and corresponding unit eigenvectors.
   */
  function eigenSymmetric3x3(a00, a01, a02, a11, a12, a22) {
    var A = [
      [a00, a01, a02],
      [a01, a11, a12],
      [a02, a12, a22]
    ];
    var V = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1]
    ];

    for (var iter = 0; iter < 18; iter++) {
      var p = 0, q = 1;
      var maxOff = Math.abs(A[0][1]);
      if (Math.abs(A[0][2]) > maxOff) { maxOff = Math.abs(A[0][2]); p = 0; q = 2; }
      if (Math.abs(A[1][2]) > maxOff) { maxOff = Math.abs(A[1][2]); p = 1; q = 2; }
      if (maxOff < 1e-14) break;

      var app = A[p][p], aqq = A[q][q], apq = A[p][q];
      var tau = (aqq - app) / (2.0 * apq);
      var t = tau >= 0
        ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau))
        : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
      var c = 1.0 / Math.sqrt(1.0 + t * t);
      var s = t * c;

      A[p][p] = app - t * apq;
      A[q][q] = aqq + t * apq;
      A[p][q] = 0;
      A[q][p] = 0;

      for (var r = 0; r < 3; r++) {
        if (r !== p && r !== q) {
          var arp = A[r][p], arq = A[r][q];
          A[r][p] = c * arp - s * arq;
          A[p][r] = A[r][p];
          A[r][q] = s * arp + c * arq;
          A[q][r] = A[r][q];
        }
        var vrp = V[r][p], vrq = V[r][q];
        V[r][p] = c * vrp - s * vrq;
        V[r][q] = s * vrp + c * vrq;
      }
    }

    var pairs = [
      { val: A[0][0], vec: [V[0][0], V[1][0], V[2][0]] },
      { val: A[1][1], vec: [V[0][1], V[1][1], V[2][1]] },
      { val: A[2][2], vec: [V[0][2], V[1][2], V[2][2]] }
    ];
    pairs.sort(function (x, y) { return x.val - y.val; });
    return pairs;
  }

  /**
   * Solve a 3x3 linear system M * x = b using partial pivoting.
   */
  function solveLinear3x3(m00, m01, m02, m10, m11, m12, m20, m21, m22, b0, b1, b2) {
    var M = [
      [m00, m01, m02, b0],
      [m10, m11, m12, b1],
      [m20, m21, m22, b2]
    ];
    for (var col = 0; col < 3; col++) {
      var pivot = col;
      var maxVal = Math.abs(M[col][col]);
      for (var row = col + 1; row < 3; row++) {
        var v = Math.abs(M[row][col]);
        if (v > maxVal) { maxVal = v; pivot = row; }
      }
      if (maxVal < 1e-12) return null;
      if (pivot !== col) {
        var tmp = M[col];
        M[col] = M[pivot];
        M[pivot] = tmp;
      }
      var invDiag = 1.0 / M[col][col];
      for (var r = col + 1; r < 3; r++) {
        var factor = M[r][col] * invDiag;
        for (var k = col; k < 4; k++) {
          M[r][k] -= factor * M[col][k];
        }
      }
    }
    var x2 = M[2][3] / M[2][2];
    var x1 = (M[1][3] - M[1][2] * x2) / M[1][1];
    var x0 = (M[0][3] - M[0][1] * x1 - M[0][2] * x2) / M[0][0];
    if (!isFinite(x0) || !isFinite(x1) || !isFinite(x2)) return null;
    return [x0, x1, x2];
  }

  /**
   * Solve a 4x4 linear system M * x = b using partial pivoting.
   */
  function solveLinear4x4(M) {
    for (var col = 0; col < 4; col++) {
      var pivot = col;
      var maxVal = Math.abs(M[col][col]);
      for (var row = col + 1; row < 4; row++) {
        var v = Math.abs(M[row][col]);
        if (v > maxVal) { maxVal = v; pivot = row; }
      }
      if (maxVal < 1e-12) return null;
      if (pivot !== col) {
        var tmp = M[col];
        M[col] = M[pivot];
        M[pivot] = tmp;
      }
      var invDiag = 1.0 / M[col][col];
      for (var r = col + 1; r < 4; r++) {
        var factor = M[r][col] * invDiag;
        for (var k = col; k < 5; k++) {
          M[r][k] -= factor * M[col][k];
        }
      }
    }
    var out = [0, 0, 0, 0];
    for (var i = 3; i >= 0; i--) {
      var sum = M[i][4];
      for (var j = i + 1; j < 4; j++) {
        sum -= M[i][j] * out[j];
      }
      out[i] = sum / M[i][i];
      if (!isFinite(out[i])) return null;
    }
    return out;
  }

  /**
   * Fits a circle to a 3D vertex loop using Newell plane normal, 2D orthonormal projection,
   * regular-polygon chord-angle rejection, and Centered Kåsa algebraic circle fit solved via Cramer's rule.
   */
  function fitCircleToLoop(loop, uniquePositions) {
    var N = loop.length;
    if (N < MIN_LOOP_VERTICES) return null;

    // 1. 3D centroid
    var cx = 0, cy = 0, cz = 0;
    var i, idx;
    for (i = 0; i < N; i++) {
      idx = loop[i] * 3;
      cx += uniquePositions[idx];
      cy += uniquePositions[idx + 1];
      cz += uniquePositions[idx + 2];
    }
    cx /= N; cy /= N; cz /= N;

    // 2. Newell's method for plane normal
    var nx = 0, ny = 0, nz = 0;
    for (i = 0; i < N; i++) {
      var j = (i + 1) % N;
      var i3 = loop[i] * 3;
      var j3 = loop[j] * 3;
      var xi = uniquePositions[i3],     yi = uniquePositions[i3 + 1], zi = uniquePositions[i3 + 2];
      var xj = uniquePositions[j3],     yj = uniquePositions[j3 + 1], zj = uniquePositions[j3 + 2];
      nx += (yi - yj) * (zi + zj);
      ny += (zi - zj) * (xi + xj);
      nz += (xi - xj) * (yi + yj);
    }
    var nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) return null;
    nx /= nLen; ny /= nLen; nz /= nLen;

    // 3. Planarity verification
    for (i = 0; i < N; i++) {
      idx = loop[i] * 3;
      var px = uniquePositions[idx];
      var py = uniquePositions[idx + 1];
      var pz = uniquePositions[idx + 2];
      var dist = Math.abs((px - cx) * nx + (py - cy) * ny + (pz - cz) * nz);
      if (dist >= HOLE_PLANAR_TOL) return null;
    }

    // 4. Stable orthonormal basis (u, v)
    var ax = Math.abs(nx) < 0.9 ? 1.0 : 0.0;
    var ay = Math.abs(nx) < 0.9 ? 0.0 : 1.0;
    var az = 0.0;
    var wx = ny * az - nz * ay;
    var wy = nz * ax - nx * az;
    var wz = nx * ay - ny * ax;
    var wLen = Math.hypot(wx, wy, wz);
    if (wLen < 1e-12) return null;
    var ux = wx / wLen, uy = wy / wLen, uz = wz / wLen;
    var vx = ny * uz - nz * uy;
    var vy = nz * ux - nx * uz;
    var vz = nx * uy - ny * ux;

    // 5. Isometric 2D projection
    var x = new Float64Array(N);
    var y = new Float64Array(N);
    var meanX = 0, meanY = 0;
    for (i = 0; i < N; i++) {
      idx = loop[i] * 3;
      var dx = uniquePositions[idx] - cx;
      var dy = uniquePositions[idx + 1] - cy;
      var dz = uniquePositions[idx + 2] - cz;
      var projX = dx * ux + dy * uy + dz * uz;
      var projY = dx * vx + dy * vy + dz * vz;
      x[i] = projX;
      y[i] = projY;
      meanX += projX;
      meanY += projY;
    }
    meanX /= N;
    meanY /= N;

    // 6. Centered Kåsa algebraic circle fit in 2D
    var Suu = 0, Svv = 0, Suv = 0, Suz = 0, Svz = 0;
    for (i = 0; i < N; i++) {
      var u = x[i] - meanX;
      var v = y[i] - meanY;
      var z = u * u + v * v;
      Suu += u * u;
      Svv += v * v;
      Suv += u * v;
      Suz += u * z;
      Svz += v * z;
    }

    var det = Suu * Svv - Suv * Suv;
    if (det < 1e-12) return null;

    // Cramer's rule closed form solution
    var u0 = (Svv * Suz - Suv * Svz) / (2.0 * det);
    var v0 = (Suu * Svz - Suv * Suz) / (2.0 * det);
    var x0 = meanX + u0;
    var y0 = meanY + v0;

    // 7. Geometric mean radius & circularity check
    var sumR = 0;
    var rArr = new Float64Array(N);
    for (i = 0; i < N; i++) {
      var r = Math.hypot(x[i] - x0, y[i] - y0);
      rArr[i] = r;
      sumR += r;
    }
    var R = sumR / N;
    if (R < MIN_CIRCLE_RADIUS) return null;

    var maxResidual = 0;
    for (i = 0; i < N; i++) {
      var res = Math.abs(rArr[i] - R);
      if (res > maxResidual) maxResidual = res;
    }
    if (maxResidual > MAX_RADIAL_RESIDUAL_RATIO * R) return null;

    // 8. Chord-angle & convexity / perimeter circularity validation
    var perimeter = 0;
    var signedArea2 = 0;
    var maxChord = 0;
    var prevEx = x[0] - x[N - 1];
    var prevEy = y[0] - y[N - 1];
    var prevLen = Math.hypot(prevEx, prevEy);
    if (prevLen < 1e-9) return null;
    prevEx /= prevLen;
    prevEy /= prevLen;

    var windingSign = 0;
    var totalTurnAngle = 0;

    for (i = 0; i < N; i++) {
      var nextIdx = (i + 1) % N;
      var ex = x[nextIdx] - x[i];
      var ey = y[nextIdx] - y[i];
      var eLen = Math.hypot(ex, ey);
      if (eLen < 1e-9) return null;
      perimeter += eLen;
      if (eLen > maxChord) maxChord = eLen;

      signedArea2 += (x[i] - x0) * (y[nextIdx] - y0) - (x[nextIdx] - x0) * (y[i] - y0);

      var curEx = ex / eLen;
      var curEy = ey / eLen;
      var cosTurn = prevEx * curEx + prevEy * curEy;
      var sinTurn = prevEx * curEy - prevEy * curEx;

      if (cosTurn < MAX_CHORD_TURN_COS) return null;

      if (Math.abs(sinTurn) > 1e-4) {
        var sign = sinTurn > 0 ? 1 : -1;
        if (windingSign === 0) {
          windingSign = sign;
        } else if (windingSign !== sign) {
          return null;
        }
      }

      totalTurnAngle += Math.acos(Math.max(-1, Math.min(1, cosTurn)));
      prevEx = curEx;
      prevEy = curEy;
    }

    if (maxChord > MAX_CHORD_SPAN_RATIO * R) return null;
    if (Math.abs(totalTurnAngle - 2.0 * Math.PI) > 0.25) return null;

    var polyArea = 0.5 * Math.abs(signedArea2);
    var circularity = (4.0 * Math.PI * polyArea) / (perimeter * perimeter);
    if (circularity < 0.955) return null;

    // 9. 3D back-projection
    var center3D = [
      cx + x0 * ux + y0 * vx,
      cy + x0 * uy + y0 * vy,
      cz + x0 * uz + y0 * vz
    ];

    var pointsFlat = new Float32Array(N * 3);
    for (i = 0; i < N; i++) {
      idx = loop[i] * 3;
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
      isHole: true,
      points: pointsFlat
    };
  }

  /**
   * Classifies whether a detected circular rim belongs to an internal hole (true)
   * or an external shaft/boss (false) by inspecting adjacent non-cap wall face normals.
   */
  function classifyCircleIsHole(loopEdges, center3D, loopNormal, eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions) {
    var cx = center3D[0], cy = center3D[1], cz = center3D[2];
    var lnx = loopNormal[0], lny = loopNormal[1], lnz = loopNormal[2];
    var radialDotSum = 0;
    var wallSamples = 0;
    var stride = loopEdges.length > 64 ? ((loopEdges.length / 64) | 0) : 1;

    for (var i = 0; i < loopEdges.length; i += stride) {
      var e = loopEdges[i];
      var u3 = eU[e] * 3;
      var v3 = eV[e] * 3;
      var mx = 0.5 * (uniquePositions[u3] + uniquePositions[v3]) - cx;
      var my = 0.5 * (uniquePositions[u3 + 1] + uniquePositions[v3 + 1]) - cy;
      var mz = 0.5 * (uniquePositions[u3 + 2] + uniquePositions[v3 + 2]) - cz;

      var axProj = mx * lnx + my * lny + mz * lnz;
      var rx = mx - axProj * lnx;
      var ry = my - axProj * lny;
      var rz = mz - axProj * lnz;
      var rLen = Math.hypot(rx, ry, rz);
      if (rLen < 1e-9) continue;
      rx /= rLen; ry /= rLen; rz /= rLen;

      var t1 = eTri1[e];
      if (t1 >= 0) {
        var n1x = faceNormals[t1 * 3], n1y = faceNormals[t1 * 3 + 1], n1z = faceNormals[t1 * 3 + 2];
        if (Math.abs(n1x * lnx + n1y * lny + n1z * lnz) < 0.7) {
          radialDotSum += n1x * rx + n1y * ry + n1z * rz;
          wallSamples++;
        }
      }
      if (eTriCount[e] >= 2) {
        var t2 = eTri2[e];
        if (t2 >= 0) {
          var n2x = faceNormals[t2 * 3], n2y = faceNormals[t2 * 3 + 1], n2z = faceNormals[t2 * 3 + 2];
          if (Math.abs(n2x * lnx + n2y * lny + n2z * lnz) < 0.7) {
            radialDotSum += n2x * rx + n2y * ry + n2z * rz;
            wallSamples++;
          }
        }
      }
    }

    if (wallSamples === 0) return true;
    return (radialDotSum / wallSamples) < 0;
  }

  /**
   * Canonical key for an undirected vertex cycle so CW and CCW traversals match identically.
   */
  function canonicalCycleKey(path) {
    var L = path.length;
    var minNode = path[0];
    var minIdx = 0;
    for (var pi = 1; pi < L; pi++) {
      if (path[pi] < minNode) {
        minNode = path[pi];
        minIdx = pi;
      }
    }
    var nextVal = path[(minIdx + 1) % L];
    var prevVal = path[(minIdx - 1 + L) % L];
    var dir = nextVal <= prevVal ? 1 : -1;
    var parts = new Array(L);
    for (var ki = 0; ki < L; ki++) {
      parts[ki] = path[(minIdx + dir * ki + L) % L];
    }
    return parts.join('_');
  }

  /**
   * Attempts analytic surface classification (cylinder, sphere, cone) on a non-planar smooth triangle component.
   * Returns a metadata object `{ surfaceType, cylinder|sphere|cone }` or `null` if freeform.
   */
  function classifyCurvedPatch(comp, compLen, totalArea, centroid, triIndices, uniquePositions, faceNormals, faceAreas) {
    if (compLen < 6 || totalArea <= 1e-9) return null;

    var stride = compLen > 1200 ? Math.floor(compLen / 1200) : 1;
    var i, t, a, nx, ny, nz;

    var m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0;
    var nBarX = 0, nBarY = 0, nBarZ = 0;
    var sampleArea = 0;

    for (i = 0; i < compLen; i += stride) {
      t = comp[i];
      a = faceAreas[t];
      if (a <= 0) continue;
      nx = faceNormals[t * 3];
      ny = faceNormals[t * 3 + 1];
      nz = faceNormals[t * 3 + 2];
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
    var invA = 1.0 / sampleArea;
    nBarX *= invA; nBarY *= invA; nBarZ *= invA;
    m00 *= invA; m01 *= invA; m02 *= invA; m11 *= invA; m12 *= invA; m22 *= invA;

    var traceM = m00 + m11 + m22;
    var eigM = eigenSymmetric3x3(m00, m01, m02, m11, m12, m22);

    // -------------------------------------------------------------------------
    // 1. Cylinder test: smallest eigenvalue of uncentered normal scatter ~ 0
    // -------------------------------------------------------------------------
    if (eigM[0].val < 0.004 * traceM && eigM[1].val > 0.015 * traceM) {
      var ax = eigM[0].vec[0], ay = eigM[0].vec[1], az = eigM[0].vec[2];
      var aLen = Math.hypot(ax, ay, az);
      ax /= aLen; ay /= aLen; az /= aLen;

      var maxNormalAxisDot = 0;
      for (i = 0; i < compLen; i += stride) {
        t = comp[i];
        var nd = Math.abs(faceNormals[t * 3] * ax + faceNormals[t * 3 + 1] * ay + faceNormals[t * 3 + 2] * az);
        if (nd > maxNormalAxisDot) maxNormalAxisDot = nd;
      }

      if (maxNormalAxisDot < 0.08) {
        var rx = Math.abs(ax) < 0.9 ? 1 : 0;
        var ry = Math.abs(ax) < 0.9 ? 0 : 1;
        var ux = -az * ry;
        var uy = az * rx;
        var uz = ax * ry - ay * rx;
        var uLen = Math.hypot(ux, uy, uz);
        ux /= uLen; uy /= uLen; uz /= uLen;
        var vx = ay * uz - az * uy;
        var vy = az * ux - ax * uz;
        var vz = ax * uy - ay * ux;

        var cx0 = centroid[0], cy0 = centroid[1], cz0 = centroid[2];
        var meanU = 0, meanV = 0, minAx = Infinity, maxAx = -Infinity;
        var vCount = 0;
        var uSamples = [];
        var vSamples = [];

        for (i = 0; i < compLen; i += stride) {
          t = comp[i];
          for (var c = 0; c < 3; c++) {
            var p3 = triIndices[t * 3 + c] * 3;
            var dx = uniquePositions[p3] - cx0;
            var dy = uniquePositions[p3 + 1] - cy0;
            var dz = uniquePositions[p3 + 2] - cz0;
            var pu = dx * ux + dy * uy + dz * uz;
            var pv = dx * vx + dy * vy + dz * vz;
            var pa = dx * ax + dy * ay + dz * az;
            if (pa < minAx) minAx = pa;
            if (pa > maxAx) maxAx = pa;
            uSamples.push(pu);
            vSamples.push(pv);
            meanU += pu;
            meanV += pv;
            vCount++;
          }
        }

        if (vCount >= 6) {
          meanU /= vCount;
          meanV /= vCount;
          var Suu = 0, Svv = 0, Suv = 0, Suz = 0, Svz = 0;
          for (i = 0; i < vCount; i++) {
            var du = uSamples[i] - meanU;
            var dv = vSamples[i] - meanV;
            var z2 = du * du + dv * dv;
            Suu += du * du;
            Svv += dv * dv;
            Suv += du * dv;
            Suz += du * z2;
            Svz += dv * z2;
          }
          var det = Suu * Svv - Suv * Suv;
          if (det > 1e-10) {
            var uOff = (Svv * Suz - Suv * Svz) / (2.0 * det);
            var vOff = (Suu * Svz - Suv * Suz) / (2.0 * det);
            var cU = meanU + uOff;
            var cV = meanV + vOff;

            var sumR = 0;
            for (i = 0; i < vCount; i++) {
              sumR += Math.hypot(uSamples[i] - cU, vSamples[i] - cV);
            }
            var R = sumR / vCount;
            var depth = maxAx - minAx;

            if (R >= MIN_CIRCLE_RADIUS && depth > 1e-3) {
              var maxRes = 0;
              for (i = 0; i < vCount; i++) {
                var rr = Math.abs(Math.hypot(uSamples[i] - cU, vSamples[i] - cV) - R);
                if (rr > maxRes) maxRes = rr;
              }
              if (maxRes <= 0.04 * R) {
                var midAx = 0.5 * (minAx + maxAx);
                var cylCenter = [
                  cx0 + cU * ux + cV * vx + midAx * ax,
                  cy0 + cU * uy + cV * vy + midAx * ay,
                  cz0 + cU * uz + cV * vz + midAx * az
                ];

                var radAlignSum = 0;
                var badNorms = 0;
                var checkedFaces = 0;
                for (i = 0; i < compLen; i += stride) {
                  t = comp[i];
                  var iv0 = triIndices[t * 3] * 3;
                  var iv1 = triIndices[t * 3 + 1] * 3;
                  var iv2 = triIndices[t * 3 + 2] * 3;
                  var tx = (uniquePositions[iv0] + uniquePositions[iv1] + uniquePositions[iv2]) / 3.0 - cylCenter[0];
                  var ty = (uniquePositions[iv0 + 1] + uniquePositions[iv1 + 1] + uniquePositions[iv2 + 1]) / 3.0 - cylCenter[1];
                  var tz = (uniquePositions[iv0 + 2] + uniquePositions[iv1 + 2] + uniquePositions[iv2 + 2]) / 3.0 - cylCenter[2];
                  var tp = tx * ax + ty * ay + tz * az;
                  var rvx = tx - tp * ax, rvy = ty - tp * ay, rvz = tz - tp * az;
                  var rvLen = Math.hypot(rvx, rvy, rvz);
                  if (rvLen < 1e-9) continue;
                  var align = (faceNormals[t * 3] * rvx + faceNormals[t * 3 + 1] * rvy + faceNormals[t * 3 + 2] * rvz) / rvLen;
                  if (Math.abs(align) < 0.92) badNorms++;
                  radAlignSum += align * faceAreas[t];
                  checkedFaces++;
                }

                if (checkedFaces > 0 && badNorms <= checkedFaces * 0.05) {
                  return {
                    surfaceType: 'cylinder',
                    cylinder: {
                      center: cylCenter,
                      axis: [ax, ay, az],
                      radius: R,
                      diameter: R * 2.0,
                      depth: depth,
                      isHole: radAlignSum < 0
                    }
                  };
                }
              }
            }
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 2. Sphere test: 3D algebraic least-squares sphere fit + radial normal verification
    // -------------------------------------------------------------------------
    if (eigM[1].val > 0.015 * traceM && eigM[2].val > 0.015 * traceM) {
      var scx = centroid[0], scy = centroid[1], scz = centroid[2];
      var S = [
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0]
      ];
      for (i = 0; i < compLen; i += stride) {
        t = comp[i];
        for (var sc = 0; sc < 3; sc++) {
          var sp = triIndices[t * 3 + sc] * 3;
          var sx = uniquePositions[sp] - scx;
          var sy = uniquePositions[sp + 1] - scy;
          var sz = uniquePositions[sp + 2] - scz;
          var bVal = sx * sx + sy * sy + sz * sz;
          var rowVec = [2 * sx, 2 * sy, 2 * sz, 1];
          for (var r1 = 0; r1 < 4; r1++) {
            for (var c1 = r1; c1 < 4; c1++) {
              S[r1][c1] += rowVec[r1] * rowVec[c1];
            }
            S[r1][4] += rowVec[r1] * bVal;
          }
        }
      }
      for (var r2 = 1; r2 < 4; r2++) {
        for (var c2 = 0; c2 < r2; c2++) S[r2][c2] = S[c2][r2];
      }

      var sol = solveLinear4x4(S);
      if (sol) {
        var rSq = sol[0] * sol[0] + sol[1] * sol[1] + sol[2] * sol[2] + sol[3];
        if (rSq > MIN_CIRCLE_RADIUS * MIN_CIRCLE_RADIUS) {
          var sphR = Math.sqrt(rSq);
          var sphCenter = [scx + sol[0], scy + sol[1], scz + sol[2]];
          var maxSphRes = 0;
          for (i = 0; i < compLen; i += stride) {
            t = comp[i];
            for (var vc = 0; vc < 3; vc++) {
              var vp = triIndices[t * 3 + vc] * 3;
              var dR = Math.abs(Math.hypot(
                uniquePositions[vp] - sphCenter[0],
                uniquePositions[vp + 1] - sphCenter[1],
                uniquePositions[vp + 2] - sphCenter[2]
              ) - sphR);
              if (dR > maxSphRes) maxSphRes = dR;
            }
          }

          if (maxSphRes <= 0.03 * sphR) {
            var sphAlignSum = 0;
            var sphBad = 0;
            var sphChecked = 0;
            for (i = 0; i < compLen; i += stride) {
              t = comp[i];
              var sv0 = triIndices[t * 3] * 3;
              var sv1 = triIndices[t * 3 + 1] * 3;
              var sv2 = triIndices[t * 3 + 2] * 3;
              var stx = (uniquePositions[sv0] + uniquePositions[sv1] + uniquePositions[sv2]) / 3.0 - sphCenter[0];
              var sty = (uniquePositions[sv0 + 1] + uniquePositions[sv1 + 1] + uniquePositions[sv2 + 1]) / 3.0 - sphCenter[1];
              var stz = (uniquePositions[sv0 + 2] + uniquePositions[sv1 + 2] + uniquePositions[sv2 + 2]) / 3.0 - sphCenter[2];
              var stLen = Math.hypot(stx, sty, stz);
              if (stLen < 1e-9) continue;
              var sAlign = (faceNormals[t * 3] * stx + faceNormals[t * 3 + 1] * sty + faceNormals[t * 3 + 2] * stz) / stLen;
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

    // -------------------------------------------------------------------------
    // 3. Cone test: centered normal covariance has 1 near-zero eigenvalue (cone axis)
    //    and all face normals have constant non-zero dot product with axis.
    // -------------------------------------------------------------------------
    var c00 = m00 - nBarX * nBarX;
    var c01 = m01 - nBarX * nBarY;
    var c02 = m02 - nBarX * nBarZ;
    var c11 = m11 - nBarY * nBarY;
    var c12 = m12 - nBarY * nBarZ;
    var c22 = m22 - nBarZ * nBarZ;
    var traceC = c00 + c11 + c22;

    if (traceC > 0.01) {
      var eigC = eigenSymmetric3x3(c00, c01, c02, c11, c12, c22);
      if (eigC[0].val < 0.004 * traceC && eigC[1].val > 0.02 * traceC) {
        var kax = eigC[0].vec[0], kay = eigC[0].vec[1], kaz = eigC[0].vec[2];
        var kaLen = Math.hypot(kax, kay, kaz);
        kax /= kaLen; kay /= kaLen; kaz /= kaLen;

        var meanDot = nBarX * kax + nBarY * kay + nBarZ * kaz;
        if (meanDot < 0) {
          kax = -kax; kay = -kay; kaz = -kaz;
          meanDot = -meanDot;
        }

        if (meanDot > 0.05 && meanDot < 0.995) {
          var maxDotDev = 0;
          for (i = 0; i < compLen; i += stride) {
            t = comp[i];
            var kd = faceNormals[t * 3] * kax + faceNormals[t * 3 + 1] * kay + faceNormals[t * 3 + 2] * kaz;
            var dev = Math.abs(kd - meanDot);
            if (dev > maxDotDev) maxDotDev = dev;
          }

          if (maxDotDev < 0.05) {
            var acx = centroid[0], acy = centroid[1], acz = centroid[2];
            var nb0 = 0, nb1 = 0, nb2 = 0;
            for (i = 0; i < compLen; i += stride) {
              t = comp[i];
              a = faceAreas[t] * invA;
              var p0Idx = triIndices[t * 3] * 3;
              nx = faceNormals[t * 3]; ny = faceNormals[t * 3 + 1]; nz = faceNormals[t * 3 + 2];
              var rhs = nx * (uniquePositions[p0Idx] - acx) +
                        ny * (uniquePositions[p0Idx + 1] - acy) +
                        nz * (uniquePositions[p0Idx + 2] - acz);
              nb0 += a * nx * rhs;
              nb1 += a * ny * rhs;
              nb2 += a * nz * rhs;
            }
            var relApex = solveLinear3x3(m00, m01, m02, m01, m11, m12, m02, m12, m22, nb0, nb1, nb2);
            if (relApex) {
              var apex = [acx + relApex[0], acy + relApex[1], acz + relApex[2]];
              var sinHalf = meanDot;
              var cosHalf = Math.sqrt(Math.max(0, 1.0 - sinHalf * sinHalf));
              var tanHalf = sinHalf / Math.max(cosHalf, 1e-6);

              var minH = Infinity, maxH = -Infinity;
              var minRad = Infinity, maxRad = 0;
              var maxConeErr = 0;
              var coneAxisSign = 0;

              for (i = 0; i < compLen; i += stride) {
                t = comp[i];
                for (var kc = 0; kc < 3; kc++) {
                  var kp = triIndices[t * 3 + kc] * 3;
                  var dkx = uniquePositions[kp] - apex[0];
                  var dky = uniquePositions[kp + 1] - apex[1];
                  var dkz = uniquePositions[kp + 2] - apex[2];
                  var hProj = dkx * kax + dky * kay + dkz * kaz;
                  var absH = Math.abs(hProj);
                  var rad = Math.hypot(dkx - hProj * kax, dky - hProj * kay, dkz - hProj * kaz);
                  var expectedRad = absH * tanHalf;
                  var surfErr = Math.abs(rad - expectedRad) * cosHalf;
                  if (surfErr > maxConeErr) maxConeErr = surfErr;
                  if (hProj < minH) minH = hProj;
                  if (hProj > maxH) maxH = hProj;
                  if (rad < minRad) minRad = rad;
                  if (rad > maxRad) maxRad = rad;
                  coneAxisSign += hProj;
                }
              }

              var coneTol = Math.max(0.05, 0.03 * maxRad);
              var coneHeight = maxH - minH;
              if (maxRad >= MIN_CIRCLE_RADIUS && coneHeight > 1e-3 && maxConeErr <= coneTol) {
                var coneRadDot = 0;
                for (i = 0; i < compLen; i += stride) {
                  t = comp[i];
                  var kv0 = triIndices[t * 3] * 3;
                  var kv1 = triIndices[t * 3 + 1] * 3;
                  var kv2 = triIndices[t * 3 + 2] * 3;
                  var ktx = (uniquePositions[kv0] + uniquePositions[kv1] + uniquePositions[kv2]) / 3.0 - apex[0];
                  var kty = (uniquePositions[kv0 + 1] + uniquePositions[kv1 + 1] + uniquePositions[kv2 + 1]) / 3.0 - apex[1];
                  var ktz = (uniquePositions[kv0 + 2] + uniquePositions[kv1 + 2] + uniquePositions[kv2 + 2]) / 3.0 - apex[2];
                  var kh = ktx * kax + kty * kay + ktz * kaz;
                  var krx = ktx - kh * kax, kry = kty - kh * kay, krz = ktz - kh * kaz;
                  var krLen = Math.hypot(krx, kry, krz);
                  if (krLen > 1e-9) {
                    coneRadDot += faceAreas[t] * (faceNormals[t * 3] * krx + faceNormals[t * 3 + 1] * kry + faceNormals[t * 3 + 2] * krz) / krLen;
                  }
                }

                var axisDir = coneAxisSign >= 0 ? [kax, kay, kaz] : [-kax, -kay, -kaz];
                var halfAngleDeg = Math.asin(Math.min(1, Math.max(0, sinHalf))) * (180.0 / Math.PI);

                return {
                  surfaceType: 'cone',
                  cone: {
                    apex: apex,
                    axis: axisDir,
                    halfAngleDeg: halfAngleDeg,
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

    return null;
  }

  /**
   * Detects CAD features on a mesh geometry.
   *
   * @param {Object} input - THREE.BufferGeometry, THREE.Mesh, or { position, index }
   * @returns {Object} { edgeFeatures, brepFaces, edgeIndices }
   */
  function detectFeatures(input) {
    var geomData = extractGeometryData(input);
    if (!geomData) {
      return {
        edgeFeatures: [],
        brepFaces: [],
        edgeIndices: new Uint32Array(0)
      };
    }

    var positions = geomData.positions;
    var indices = geomData.indices;
    var numTriangles = geomData.numTriangles;

    // =========================================================================
    // Stage 1: Spatial Vertex Quantization & Welding (1 micron resolution, Float64 exact keys)
    // =========================================================================
    var maxVerts = numTriangles * 3;
    var TABLE_SIZE = nextPowerOfTwo(Math.max(1024, maxVerts * 2));
    var MASK = TABLE_SIZE - 1;

    var head = new Int32Array(TABLE_SIZE);
    head.fill(-1);
    var next = new Int32Array(maxVerts);
    var qxArr = new Float64Array(maxVerts);
    var qyArr = new Float64Array(maxVerts);
    var qzArr = new Float64Array(maxVerts);
    var uniquePositions = new Float64Array(maxVerts * 3);
    var weldedToOriginalIndex = new Int32Array(maxVerts);
    var triIndices = new Uint32Array(numTriangles * 3);
    var isDegenerateTri = new Uint8Array(numTriangles);
    var uniqueCount = 0;

    var t, c, k, x, y, z, qx, qy, qz, h, curr, wid;
    for (t = 0; t < numTriangles; t++) {
      var t3 = t * 3;
      for (c = 0; c < 3; c++) {
        k = indices ? indices[t3 + c] : (t3 + c);
        var k3 = k * 3;
        x = positions[k3];
        y = positions[k3 + 1];
        z = positions[k3 + 2];

        qx = Math.round(x * INV_TOL);
        qy = Math.round(y * INV_TOL);
        qz = Math.round(z * INV_TOL);

        var qxMix = qx | 0;
        var qyMix = qy | 0;
        var qzMix = qz | 0;
        if (qx !== qxMix) qxMix ^= (Math.floor(qx * 2.3283064365386963e-10) | 0);
        if (qy !== qyMix) qyMix ^= (Math.floor(qy * 2.3283064365386963e-10) | 0);
        if (qz !== qzMix) qzMix ^= (Math.floor(qz * 2.3283064365386963e-10) | 0);
        h = (Math.imul(qxMix, 73856093) ^ Math.imul(qyMix, 19349663) ^ Math.imul(qzMix, 83492791)) & MASK;

        curr = head[h];
        wid = -1;
        while (curr !== -1) {
          if (qxArr[curr] === qx && qyArr[curr] === qy && qzArr[curr] === qz) {
            wid = curr;
            break;
          }
          curr = next[curr];
        }

        if (wid === -1) {
          wid = uniqueCount++;
          qxArr[wid] = qx;
          qyArr[wid] = qy;
          qzArr[wid] = qz;
          var wid3 = wid * 3;
          uniquePositions[wid3] = x;
          uniquePositions[wid3 + 1] = y;
          uniquePositions[wid3 + 2] = z;
          weldedToOriginalIndex[wid] = k;
          next[wid] = head[h];
          head[h] = wid;
        }

        triIndices[t3 + c] = wid;
      }

      var w0 = triIndices[t3];
      var w1 = triIndices[t3 + 1];
      var w2 = triIndices[t3 + 2];
      if (w0 === w1 || w1 === w2 || w2 === w0) {
        isDegenerateTri[t] = 1;
      }
    }

    // =========================================================================
    // Stage 2: Adjacency Graph & Face Normal / Area computation
    // =========================================================================
    var faceNormals = new Float32Array(numTriangles * 3);
    var faceAreas = new Float32Array(numTriangles);

    for (t = 0; t < numTriangles; t++) {
      if (isDegenerateTri[t]) continue;

      var v0 = triIndices[t * 3] * 3;
      var v1 = triIndices[t * 3 + 1] * 3;
      var v2 = triIndices[t * 3 + 2] * 3;

      var ax = uniquePositions[v0],     ay = uniquePositions[v0 + 1], az = uniquePositions[v0 + 2];
      var bx = uniquePositions[v1],     by = uniquePositions[v1 + 1], bz = uniquePositions[v1 + 2];
      var cxCoord = uniquePositions[v2], cyCoord = uniquePositions[v2 + 1], czCoord = uniquePositions[v2 + 2];

      var abx = bx - ax, aby = by - ay, abz = bz - az;
      var acx = cxCoord - ax, acy = cyCoord - ay, acz = czCoord - az;

      var crossX = aby * acz - abz * acy;
      var crossY = abz * acx - abx * acz;
      var crossZ = abx * acy - aby * acx;

      var crossLen = Math.sqrt(crossX * crossX + crossY * crossY + crossZ * crossZ);
      if (crossLen < 1e-12) {
        isDegenerateTri[t] = 1;
      } else {
        var invLen = 1.0 / crossLen;
        faceAreas[t] = 0.5 * crossLen;
        faceNormals[t * 3] = crossX * invLen;
        faceNormals[t * 3 + 1] = crossY * invLen;
        faceNormals[t * 3 + 2] = crossZ * invLen;
      }
    }

    // Undirected edge hashing
    var maxEdges = numTriangles * 3;
    var eTABLE_SIZE = nextPowerOfTwo(Math.max(1024, maxEdges * 2));
    var eMASK = eTABLE_SIZE - 1;
    var eHead = new Int32Array(eTABLE_SIZE);
    eHead.fill(-1);
    var eNext = new Int32Array(maxEdges);
    var eU = new Int32Array(maxEdges);
    var eV = new Int32Array(maxEdges);
    var eTri1 = new Int32Array(maxEdges);
    eTri1.fill(-1);
    var eTri2 = new Int32Array(maxEdges);
    eTri2.fill(-1);
    var eTriCount = new Int32Array(maxEdges);
    var triEdges = new Int32Array(numTriangles * 3);
    triEdges.fill(-1);
    var edgeCount = 0;

    for (t = 0; t < numTriangles; t++) {
      if (isDegenerateTri[t]) continue;

      var tv0 = triIndices[t * 3];
      var tv1 = triIndices[t * 3 + 1];
      var tv2 = triIndices[t * 3 + 2];

      for (c = 0; c < 3; c++) {
        var va = (c === 0) ? tv0 : ((c === 1) ? tv1 : tv2);
        var vb = (c === 0) ? tv1 : ((c === 1) ? tv2 : tv0);
        var uVert = va < vb ? va : vb;
        var vVert = va < vb ? vb : va;

        var eh = (Math.imul(uVert, 73856093) ^ Math.imul(vVert, 19349663)) & eMASK;

        var eCurr = eHead[eh];
        var eIdx = -1;
        while (eCurr !== -1) {
          if (eU[eCurr] === uVert && eV[eCurr] === vVert) {
            eIdx = eCurr;
            break;
          }
          eCurr = eNext[eCurr];
        }

        if (eIdx !== -1) {
          eTriCount[eIdx]++;
          if (eTriCount[eIdx] === 2) {
            eTri2[eIdx] = t;
          }
          triEdges[t * 3 + c] = eIdx;
        } else {
          eIdx = edgeCount++;
          eU[eIdx] = uVert;
          eV[eIdx] = vVert;
          eTri1[eIdx] = t;
          eTriCount[eIdx] = 1;
          eNext[eIdx] = eHead[eh];
          eHead[eh] = eIdx;
          triEdges[t * 3 + c] = eIdx;
        }
      }
    }

    // =========================================================================
    // Stage 3: Sharp Crease Edge Detection (> 25 deg, boundary, non-manifold)
    // Flat CSR typed-array adjacency (zero per-edge JS object allocations)
    // =========================================================================
    var isCrease = new Uint8Array(edgeCount);
    var creaseEdges = new Int32Array(edgeCount);
    var creaseCount = 0;
    var cDeg = new Int32Array(uniqueCount);

    for (var e = 0; e < edgeCount; e++) {
      var eu = eU[e];
      var ev = eV[e];
      var pAx = uniquePositions[eu * 3], pAy = uniquePositions[eu * 3 + 1], pAz = uniquePositions[eu * 3 + 2];
      var pBx = uniquePositions[ev * 3], pBy = uniquePositions[ev * 3 + 1], pBz = uniquePositions[ev * 3 + 2];
      var ddx = pBx - pAx, ddy = pBy - pAy, ddz = pBz - pAz;
      if (ddx * ddx + ddy * ddy + ddz * ddz < 1e-12) continue;

      var edgeIsCrease = false;
      var count = eTriCount[e];

      if (count === 1 || eTri2[e] === -1) {
        edgeIsCrease = true;
      } else if (count > 2) {
        edgeIsCrease = true;
      } else if (count === 2) {
        var t1 = eTri1[e];
        var t2 = eTri2[e];
        var dot = faceNormals[t1 * 3] * faceNormals[t2 * 3] +
                  faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] +
                  faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2];
        if (dot < CREASE_COS_THRESHOLD) {
          edgeIsCrease = true;
        }
      }

      if (edgeIsCrease) {
        isCrease[e] = 1;
        creaseEdges[creaseCount++] = e;
        cDeg[eu]++;
        cDeg[ev]++;
      }
    }

    var cOffset = new Int32Array(uniqueCount + 1);
    var totalHalf = 0;
    for (var vi = 0; vi < uniqueCount; vi++) {
      cOffset[vi] = totalHalf;
      totalHalf += cDeg[vi];
    }
    cOffset[uniqueCount] = totalHalf;

    var cNbr = new Int32Array(totalHalf);
    var cEdge = new Int32Array(totalHalf);
    var cFill = new Int32Array(uniqueCount);
    for (var ci0 = 0; ci0 < creaseCount; ci0++) {
      var ce0 = creaseEdges[ci0];
      var u0v = eU[ce0];
      var v0v = eV[ce0];
      var posU = cOffset[u0v] + cFill[u0v]++;
      cNbr[posU] = v0v;
      cEdge[posU] = ce0;
      var posV = cOffset[v0v] + cFill[v0v]++;
      cNbr[posV] = u0v;
      cEdge[posV] = ce0;
    }

    // =========================================================================
    // Stage 4: Closed Circular Loop Extraction & Centered Kåsa Circle Fit
    // =========================================================================
    var visitedLoopNodes = new Uint8Array(uniqueCount);
    var isCircleEdge = new Uint8Array(edgeCount);
    var edgeFeatures = [];

    // 4.1 Trace clean 2-regular cycles
    for (var startNode = 0; startNode < uniqueCount; startNode++) {
      if (visitedLoopNodes[startNode] || cDeg[startNode] !== 2) continue;

      var loop = [startNode];
      var loopEdges = [];
      visitedLoopNodes[startNode] = 1;
      var prev = startNode;
      var offS = cOffset[startNode];
      var currNode = cNbr[offS];
      loopEdges.push(cEdge[offS]);
      var isClosed = false;

      while (currNode !== -1) {
        if (currNode === startNode) {
          isClosed = true;
          break;
        }
        if (cDeg[currNode] !== 2 || visitedLoopNodes[currNode]) break;

        visitedLoopNodes[currNode] = 1;
        loop.push(currNode);
        var offC = cOffset[currNode];
        var nextIdx = (cNbr[offC] === prev) ? (offC + 1) : offC;
        prev = currNode;
        currNode = cNbr[nextIdx];
        loopEdges.push(cEdge[nextIdx]);
      }

      if (isClosed && loop.length >= MIN_LOOP_VERTICES) {
        var circleFeat = fitCircleToLoop(loop, uniquePositions);
        if (circleFeat) {
          circleFeat.isHole = classifyCircleIsHole(
            loopEdges, circleFeat.center, circleFeat.normal,
            eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions
          );
          edgeFeatures.push(circleFeat);
          for (var j = 0; j < loopEdges.length; j++) {
            isCircleEdge[loopEdges[j]] = 1;
          }
        }
      }
    }

    // 4.2 Bounded cycle search for holes with branched vertices (degree >= 3)
    var evaluatedCycleKeys = new Set();
    var inPath = new Uint8Array(uniqueCount);
    var dfsSteps = 0;
    var totalDfsSteps = 0;

    function searchCyclesDFS(rootNode, currentNode, parentNode, path, pathEdges, depth) {
      if (++dfsSteps > MAX_DFS_STEPS || ++totalDfsSteps > MAX_TOTAL_DFS_STEPS) return;
      if (depth > MAX_DFS_DEPTH) return;
      var offStart = cOffset[currentNode];
      var offEnd = cOffset[currentNode + 1];

      for (var ni = offStart; ni < offEnd; ni++) {
        var nbr = cNbr[ni];
        var edgeId = cEdge[ni];
        if (nbr === parentNode) continue;
        if (isCircleEdge[edgeId]) continue;

        if (nbr === rootNode) {
          if (path.length >= MIN_LOOP_VERTICES) {
            var cycleKey = canonicalCycleKey(path);
            if (!evaluatedCycleKeys.has(cycleKey)) {
              evaluatedCycleKeys.add(cycleKey);
              var feat = fitCircleToLoop(path, uniquePositions);
              if (feat) {
                var fullEdges = pathEdges.concat([edgeId]);
                feat.isHole = classifyCircleIsHole(
                  fullEdges, feat.center, feat.normal,
                  eU, eV, eTri1, eTri2, eTriCount, faceNormals, uniquePositions
                );
                edgeFeatures.push(feat);
                for (var fe = 0; fe < fullEdges.length; fe++) {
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

    for (var bNode = 0; bNode < uniqueCount; bNode++) {
      if (totalDfsSteps > MAX_TOTAL_DFS_STEPS) break;
      if (cDeg[bNode] >= 3 && !visitedLoopNodes[bNode]) {
        dfsSteps = 0;
        inPath[bNode] = 1;
        searchCyclesDFS(bNode, bNode, -1, [bNode], [], 0);
        inPath[bNode] = 0;
      }
    }

    // 4.3 Emit straight line features for non-circle crease edges
    for (var ci = 0; ci < creaseCount; ci++) {
      var ce = creaseEdges[ci];
      if (isCircleEdge[ce]) continue;

      var cu = eU[ce];
      var cv = eV[ce];
      var cxA = uniquePositions[cu * 3], cyA = uniquePositions[cu * 3 + 1], czA = uniquePositions[cu * 3 + 2];
      var cxB = uniquePositions[cv * 3], cyB = uniquePositions[cv * 3 + 1], czB = uniquePositions[cv * 3 + 2];
      var clen = Math.hypot(cxB - cxA, cyB - cyA, czB - czA);
      if (clen < 1e-6) continue;

      var mid = [(cxA + cxB) * 0.5, (cyA + cyB) * 0.5, (czA + czB) * 0.5];
      var linePts = new Float32Array([cxA, cyA, czA, cxB, cyB, czB]);

      edgeFeatures.push({
        type: 'line',
        length: clen,
        start: [cxA, cyA, czA],
        end: [cxB, cyB, czB],
        midpoint: mid,
        points: linePts
      });
    }

    // =========================================================================
    // Stage 5: Smooth Patch Extraction, Analytic Surface Classification
    // (plane, cylinder, cone, sphere) & Coplanar Flood-Fill BFS
    // =========================================================================
    var visitedPatch = new Uint8Array(numTriangles);
    var visitedCoplanar = null;
    var patchQueue = new Int32Array(numTriangles);
    var subQueue = null;
    var brepFaces = [];

    for (t = 0; t < numTriangles; t++) {
      if (visitedPatch[t] || isDegenerateTri[t]) continue;

      visitedPatch[t] = 1;
      patchQueue[0] = t;
      var pHead = 0;
      var pTail = 1;

      var seedNx = faceNormals[t * 3];
      var seedNy = faceNormals[t * 3 + 1];
      var seedNz = faceNormals[t * 3 + 2];
      var seedV0 = triIndices[t * 3] * 3;
      var p0x = uniquePositions[seedV0];
      var p0y = uniquePositions[seedV0 + 1];
      var p0z = uniquePositions[seedV0 + 2];
      var D_seed = -(seedNx * p0x + seedNy * p0y + seedNz * p0z);

      var patchArea = 0;
      var sumCx = 0, sumCy = 0, sumCz = 0;
      var sumNx = 0, sumNy = 0, sumNz = 0;
      var minTri = t, maxTri = t;
      var isEntirePatchPlanar = true;

      while (pHead < pTail) {
        var curTri = patchQueue[pHead++];
        if (curTri < minTri) minTri = curTri;
        if (curTri > maxTri) maxTri = curTri;

        var curArea = faceAreas[curTri];
        patchArea += curArea;

        var curTri3 = curTri * 3;
        var cv0 = triIndices[curTri3] * 3;
        var cv1 = triIndices[curTri3 + 1] * 3;
        var cv2 = triIndices[curTri3 + 2] * 3;
        var cNx = faceNormals[curTri3];
        var cNy = faceNormals[curTri3 + 1];
        var cNz = faceNormals[curTri3 + 2];

        sumCx += curArea * (uniquePositions[cv0] + uniquePositions[cv1] + uniquePositions[cv2]) * 0.3333333333333333;
        sumCy += curArea * (uniquePositions[cv0 + 1] + uniquePositions[cv1 + 1] + uniquePositions[cv2 + 1]) * 0.3333333333333333;
        sumCz += curArea * (uniquePositions[cv0 + 2] + uniquePositions[cv1 + 2] + uniquePositions[cv2 + 2]) * 0.3333333333333333;
        sumNx += curArea * cNx;
        sumNy += curArea * cNy;
        sumNz += curArea * cNz;

        if (isEntirePatchPlanar) {
          if (cNx * seedNx + cNy * seedNy + cNz * seedNz < COPLANAR_COS_THRESHOLD) {
            isEntirePatchPlanar = false;
          } else {
            var d0 = seedNx * uniquePositions[cv0] + seedNy * uniquePositions[cv0 + 1] + seedNz * uniquePositions[cv0 + 2] + D_seed;
            var d1 = seedNx * uniquePositions[cv1] + seedNy * uniquePositions[cv1 + 1] + seedNz * uniquePositions[cv1 + 2] + D_seed;
            var d2 = seedNx * uniquePositions[cv2] + seedNy * uniquePositions[cv2 + 1] + seedNz * uniquePositions[cv2 + 2] + D_seed;
            if (d0 >= PLANE_DIST_TOL || d0 <= -PLANE_DIST_TOL ||
                d1 >= PLANE_DIST_TOL || d1 <= -PLANE_DIST_TOL ||
                d2 >= PLANE_DIST_TOL || d2 <= -PLANE_DIST_TOL) {
              isEntirePatchPlanar = false;
            }
          }
        }

        for (var edgeSlot = 0; edgeSlot < 3; edgeSlot++) {
          var triEdge = triEdges[curTri3 + edgeSlot];
          if (triEdge === -1 || isCrease[triEdge]) continue;
          var nbr = (eTri1[triEdge] === curTri) ? eTri2[triEdge] : eTri1[triEdge];
          if (nbr === -1 || visitedPatch[nbr] || isDegenerateTri[nbr]) continue;
          visitedPatch[nbr] = 1;
          patchQueue[pTail++] = nbr;
        }
      }

      var normMag = Math.sqrt(sumNx * sumNx + sumNy * sumNy + sumNz * sumNz);
      var finalNormal = normMag > 1e-12 ? [sumNx / normMag, sumNy / normMag, sumNz / normMag] : [seedNx, seedNy, seedNz];
      var finalCentroid = patchArea > 0 ? [sumCx / patchArea, sumCy / patchArea, sumCz / patchArea] : [p0x, p0y, p0z];

      if (isEntirePatchPlanar) {
        var trisCopy = patchQueue.slice(0, pTail);
        brepFaces.push({
          id: brepFaces.length,
          surfaceType: 'plane',
          areaMm2: patchArea,
          centroid: finalCentroid,
          normal: finalNormal,
          triangles: new Uint32Array(trisCopy),
          triangleCount: pTail,
          first: minTri,
          last: maxTri
        });
        continue;
      }

      var analytic = classifyCurvedPatch(
        patchQueue, pTail, patchArea, finalCentroid,
        triIndices, uniquePositions, faceNormals, faceAreas
      );
      if (analytic) {
        var curvedTris = new Uint32Array(pTail);
        curvedTris.set(patchQueue.subarray(0, pTail));
        var faceObj = {
          id: brepFaces.length,
          surfaceType: analytic.surfaceType,
          areaMm2: patchArea,
          centroid: finalCentroid,
          normal: finalNormal,
          triangles: curvedTris,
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

      if (!visitedCoplanar) {
        visitedCoplanar = new Uint8Array(numTriangles);
        subQueue = new Int32Array(numTriangles);
      }

      for (var pi2 = 0; pi2 < pTail; pi2++) {
        var st = patchQueue[pi2];
        if (visitedCoplanar[st]) continue;

        visitedCoplanar[st] = 1;
        subQueue[0] = st;
        var sqHead = 0;
        var sqTail = 1;

        var st3 = st * 3;
        var sNx = faceNormals[st3];
        var sNy = faceNormals[st3 + 1];
        var sNz = faceNormals[st3 + 2];
        var sv0 = triIndices[st3] * 3;
        var sp0x = uniquePositions[sv0];
        var sp0y = uniquePositions[sv0 + 1];
        var sp0z = uniquePositions[sv0 + 2];
        var D_sub = -(sNx * sp0x + sNy * sp0y + sNz * sp0z);

        var subArea = 0;
        var subCx = 0, subCy = 0, subCz = 0;
        var subNx = 0, subNy = 0, subNz = 0;
        var subMin = st, subMax = st;

        while (sqHead < sqTail) {
          var ct = subQueue[sqHead++];
          if (ct < subMin) subMin = ct;
          if (ct > subMax) subMax = ct;

          var ca = faceAreas[ct];
          subArea += ca;
          var ct3 = ct * 3;
          var tvA = triIndices[ct3] * 3;
          var tvB = triIndices[ct3 + 1] * 3;
          var tvC = triIndices[ct3 + 2] * 3;
          subCx += ca * (uniquePositions[tvA] + uniquePositions[tvB] + uniquePositions[tvC]) * 0.3333333333333333;
          subCy += ca * (uniquePositions[tvA + 1] + uniquePositions[tvB + 1] + uniquePositions[tvC + 1]) * 0.3333333333333333;
          subCz += ca * (uniquePositions[tvA + 2] + uniquePositions[tvB + 2] + uniquePositions[tvC + 2]) * 0.3333333333333333;
          subNx += ca * faceNormals[ct3];
          subNy += ca * faceNormals[ct3 + 1];
          subNz += ca * faceNormals[ct3 + 2];

          for (var es = 0; es < 3; es++) {
            var te = triEdges[ct3 + es];
            if (te === -1 || isCrease[te]) continue;
            var nb = (eTri1[te] === ct) ? eTri2[te] : eTri1[te];
            if (nb === -1 || visitedCoplanar[nb] || isDegenerateTri[nb]) continue;

            var nb3 = nb * 3;
            if (faceNormals[nb3] * sNx + faceNormals[nb3 + 1] * sNy + faceNormals[nb3 + 2] * sNz < COPLANAR_COS_THRESHOLD) continue;

            var nv0 = triIndices[nb3] * 3;
            var nv1 = triIndices[nb3 + 1] * 3;
            var nv2 = triIndices[nb3 + 2] * 3;
            var nd0 = sNx * uniquePositions[nv0] + sNy * uniquePositions[nv0 + 1] + sNz * uniquePositions[nv0 + 2] + D_sub;
            if (nd0 >= PLANE_DIST_TOL || nd0 <= -PLANE_DIST_TOL) continue;
            var nd1 = sNx * uniquePositions[nv1] + sNy * uniquePositions[nv1 + 1] + sNz * uniquePositions[nv1 + 2] + D_sub;
            if (nd1 >= PLANE_DIST_TOL || nd1 <= -PLANE_DIST_TOL) continue;
            var nd2 = sNx * uniquePositions[nv2] + sNy * uniquePositions[nv2 + 1] + sNz * uniquePositions[nv2 + 2] + D_sub;
            if (nd2 >= PLANE_DIST_TOL || nd2 <= -PLANE_DIST_TOL) continue;

            visitedCoplanar[nb] = 1;
            subQueue[sqTail++] = nb;
          }
        }

        var sMag = Math.sqrt(subNx * subNx + subNy * subNy + subNz * subNz);
        var sNorm = sMag > 1e-12 ? [subNx / sMag, subNy / sMag, subNz / sMag] : [sNx, sNy, sNz];
        var sCent = subArea > 0 ? [subCx / subArea, subCy / subArea, subCz / subArea] : [sp0x, sp0y, sp0z];
        var subTris = new Uint32Array(sqTail);
        subTris.set(subQueue.subarray(0, sqTail));

        brepFaces.push({
          id: brepFaces.length,
          surfaceType: 'plane',
          areaMm2: subArea,
          centroid: sCent,
          normal: sNorm,
          triangles: subTris,
          triangleCount: sqTail,
          first: subMin,
          last: subMax
        });
      }
    }

    // =========================================================================
    // Stage 6: Edge Line Indices Packing for THREE.LineSegments
    // =========================================================================
    var edgeIndices = new Uint32Array(creaseCount * 2);
    for (var ei = 0; ei < creaseCount; ei++) {
      var cre = creaseEdges[ei];
      edgeIndices[ei * 2] = weldedToOriginalIndex[eU[cre]];
      edgeIndices[ei * 2 + 1] = weldedToOriginalIndex[eV[cre]];
    }

    return {
      edgeFeatures: edgeFeatures,
      brepFaces: brepFaces,
      edgeIndices: edgeIndices
    };
  }

  return {
    detectFeatures: detectFeatures,
    fitCircleToLoop: fitCircleToLoop,
    canonicalCycleKey: canonicalCycleKey
  };
}));
