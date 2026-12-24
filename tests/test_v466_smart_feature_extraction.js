/**
 * test_v466_smart_feature_extraction.js
 * Deterministic unit tests for Task T35:
 *  - Centered Taubin 2D/3D arc fitting (zero Kasa radius-shrinking bias across 45..270 deg)
 *  - Mixed closed-loop decomposition (slot racetrack including cyclic wraparound)
 *  - MeshFeatureDetector planar-first slot segmentation + rim arc concavity detection
 *  - MeshFeatureDetector & stepWorker.processOcctResult planar chamfer detection (45 deg & asymmetric)
 *  - stepWorker.extractEdgeFeatures open 90 deg fillet arc without false 'circle' emission
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const {
  fitCircleTaubin2D,
  fitPlanarArc3D,
  decomposePolylineToLinesAndArcs
} = require(path.join(__dirname, '../src/web/core/arcFeatureFitter.js'));

const { MeshFeatureDetector } = require(path.join(__dirname, '../src/web/loaders/meshFeatureDetector.js'));
const {
  extractEdgeFeatures,
  processOcctResult,
  FULL_CIRCLE_MIN_SWEEP_DEG
} = require(path.join(__dirname, '../src/web/workers/stepWorker.js'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

/**
 * Sample a 3D planar circular arc with optional deterministic alternating radial perturbation.
 * @param {{ radius: number, spanDeg: number, segments: number, startDeg?: number, center?: [number, number, number], noiseAmp?: number }} opts
 */
function sampleArc3D(opts) {
  const { radius, spanDeg, segments, startDeg = 0, center = [0, 0, 0], noiseAmp = 0 } = opts;
  /** @type {Array<[number, number, number]>} */
  const pts = [];
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const ang = (startDeg + t * spanDeg) * (Math.PI / 180);
    const dr = noiseAmp > 0 ? Math.sin(i * 2.3 + 0.5) * noiseAmp : 0;
    const r = radius + dr;
    pts.push([center[0] + r * Math.cos(ang), center[1] + r * Math.sin(ang), center[2]]);
  }
  return pts;
}

/**
 * Build a closed slot racetrack in the XY plane (straight runs + two 180 deg semicircles).
 * Straight length = 20 mm (x in [-10, 10]), radius = 5 mm centered at (+/-10, 0).
 * @param {number} arcSegments
 * @param {number} rotateOffset
 * @param {boolean} duplicateClosing
 */
function buildSlotRacetrack(arcSegments = 16, rotateOffset = 0, duplicateClosing = false) {
  /** @type {Array<[number, number, number]>} */
  const pts = [];
  // Top straight (-10, 5) -> (10, 5) implicit edge after lArc end
  for (let k = 0; k <= arcSegments; k++) {
    const th = Math.PI / 2 - (k / arcSegments) * Math.PI;
    pts.push([10 + 5 * Math.cos(th), 5 * Math.sin(th), 0]);
  }
  for (let k = 0; k <= arcSegments; k++) {
    const th = -Math.PI / 2 - (k / arcSegments) * Math.PI;
    pts.push([-10 + 5 * Math.cos(th), 5 * Math.sin(th), 0]);
  }
  const n = pts.length;
  const off = ((rotateOffset % n) + n) % n;
  const rotated = [];
  for (let i = 0; i < n; i++) rotated.push(pts[(i + off) % n]);
  if (duplicateClosing) rotated.push([rotated[0][0], rotated[0][1], rotated[0][2]]);
  return rotated;
}

/**
 * Build a watertight manifold 3D slotted plate (50 x 30 x 10 mm) with a through-slot:
 * two 20 mm tangent flat sidewalls and two R = 5 mm 180 deg semicircular ends.
 * @param {number} arcSegsPerEnd
 */
function buildSlottedPlateMesh(arcSegsPerEnd = 16) {
  const seg = Math.max(8, arcSegsPerEnd & ~1);
  const half = seg >> 1;
  const z0 = 0;
  const z1 = 10;

  /** @type {number[]} */
  const positions = [];
  /** @type {number[]} */
  const indices = [];
  /** @type {Map<string, number>} */
  const vMap = new Map();

  /** @param {number} x @param {number} y @param {number} z */
  const addV = (x, y, z) => {
    const key = `${Math.round(x * 1e4)}_${Math.round(y * 1e4)}_${Math.round(z * 1e4)}`;
    let id = vMap.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      positions.push(x, y, z);
      vMap.set(key, id);
    }
    return id;
  };

  /** @param {number} a @param {number} b @param {number} c */
  const tri = (a, b, c) => { indices.push(a, b, c); };

  /** @param {number} z */
  const buildRingPts = (z) => {
    const TL = addV(-25, 15, z), TM1 = addV(-10, 15, z), TM2 = addV(10, 15, z), TR = addV(25, 15, z);
    const MR = addV(25, 0, z), ML = addV(-25, 0, z);
    const BL = addV(-25, -15, z), BM1 = addV(-10, -15, z), BM2 = addV(10, -15, z), BR = addV(25, -15, z);

    const rArc = [];
    for (let k = 0; k <= seg; k++) {
      const th = Math.PI / 2 - (k / seg) * Math.PI;
      rArc.push(addV(10 + 5 * Math.cos(th), 5 * Math.sin(th), z));
    }
    const lArc = [];
    for (let k = 0; k <= seg; k++) {
      const th = -Math.PI / 2 - (k / seg) * Math.PI;
      lArc.push(addV(-10 + 5 * Math.cos(th), 5 * Math.sin(th), z));
    }
    return {
      outer: [BL, BM1, BM2, BR, MR, TR, TM2, TM1, TL, ML],
      slot: [...rArc, ...lArc],
      TL, TM1, TM2, TR, MR, ML, BL, BM1, BM2, BR, rArc, lArc
    };
  };

  const bot = buildRingPts(z0);
  const top = buildRingPts(z1);

  /** @param {ReturnType<typeof buildRingPts>} r @param {boolean} flip */
  const emitCap = (r, flip) => {
    /** @param {number} a @param {number} b @param {number} c */
    const t = flip ? (a, b, c) => tri(a, c, b) : (a, b, c) => tri(a, b, c);
    // Middle strips above and below the flat slot sidewalls
    t(r.lArc[seg], r.rArc[0], r.TM2);
    t(r.lArc[seg], r.TM2, r.TM1);
    t(r.BM1, r.BM2, r.rArc[seg]);
    t(r.BM1, r.rArc[seg], r.lArc[0]);

    // Right top quadrant fan
    for (let k = 0; k < half; k++) t(r.TR, r.rArc[k], r.rArc[k + 1]);
    t(r.TM2, r.rArc[0], r.TR);
    t(r.TR, r.rArc[half], r.MR);

    // Right bottom quadrant fan
    for (let k = half; k < seg; k++) t(r.BR, r.rArc[k], r.rArc[k + 1]);
    t(r.MR, r.rArc[half], r.BR);
    t(r.BR, r.rArc[seg], r.BM2);

    // Left bottom quadrant fan
    for (let k = 0; k < half; k++) t(r.BL, r.lArc[k], r.lArc[k + 1]);
    t(r.BM1, r.lArc[0], r.BL);
    t(r.BL, r.lArc[half], r.ML);

    // Left top quadrant fan
    for (let k = half; k < seg; k++) t(r.TL, r.lArc[k], r.lArc[k + 1]);
    t(r.ML, r.lArc[half], r.TL);
    t(r.TL, r.lArc[seg], r.TM1);
  };

  emitCap(top, false);
  emitCap(bot, true);

  // Outer perimeter side walls (CCW loop -> outward normals)
  for (let i = 0; i < top.outer.length; i++) {
    const j = (i + 1) % top.outer.length;
    tri(bot.outer[i], bot.outer[j], top.outer[j]);
    tri(bot.outer[i], top.outer[j], top.outer[i]);
  }
  // Inner slot side walls (CW loop -> normals point into slot cavity)
  for (let i = 0; i < top.slot.length; i++) {
    const j = (i + 1) % top.slot.length;
    tri(bot.slot[i], bot.slot[j], top.slot[j]);
    tri(bot.slot[i], top.slot[j], top.slot[i]);
  }

  return {
    pos: new Float32Array(positions),
    idx: new Uint32Array(indices)
  };
}

/**
 * Extrude a convex CCW 2D polygon along Z from z0 to z1 with per-face flat split normals
 * and exact contiguous brep_faces ranges for both meshFeatureDetector and processOcctResult.
 * @param {Array<[number, number]>} polyXY
 * @param {number} z0
 * @param {number} z1
 */
function buildExtrudedConvexPolygon(polyXY, z0, z1) {
  const n = polyXY.length;
  /** @type {number[]} */
  const pos = [];
  /** @type {number[]} */
  const norm = [];
  /** @type {number[]} */
  const idx = [];
  /** @type {Array<{ first: number, last: number }>} */
  const brepFaces = [];

  /** @param {number} x @param {number} y @param {number} z @param {number} nx @param {number} ny @param {number} nz */
  const pushV = (x, y, z, nx, ny, nz) => {
    const id = pos.length / 3;
    pos.push(x, y, z);
    norm.push(nx, ny, nz);
    return id;
  };

  // Face 0: top cap (+Z)
  let first = idx.length / 3;
  const topIds = polyXY.map(([x, y]) => pushV(x, y, z1, 0, 0, 1));
  for (let k = 1; k < n - 1; k++) idx.push(topIds[0], topIds[k], topIds[k + 1]);
  brepFaces.push({ first, last: idx.length / 3 - 1 });

  // Face 1: bottom cap (-Z)
  first = idx.length / 3;
  const botIds = polyXY.map(([x, y]) => pushV(x, y, z0, 0, 0, -1));
  for (let k = 1; k < n - 1; k++) idx.push(botIds[0], botIds[k + 1], botIds[k]);
  brepFaces.push({ first, last: idx.length / 3 - 1 });

  // Side faces
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [ax, ay] = polyXY[i];
    const [bx, by] = polyXY[j];
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    const nx = dy / len;
    const ny = -dx / len;
    first = idx.length / 3;
    const v0 = pushV(ax, ay, z0, nx, ny, 0);
    const v1 = pushV(bx, by, z0, nx, ny, 0);
    const v2 = pushV(bx, by, z1, nx, ny, 0);
    const v3 = pushV(ax, ay, z1, nx, ny, 0);
    idx.push(v0, v1, v2, v0, v2, v3);
    brepFaces.push({ first, last: idx.length / 3 - 1 });
  }

  return {
    pos: new Float32Array(pos),
    norm: new Float32Array(norm),
    idx: new Uint32Array(idx),
    brepFaces
  };
}

console.log('\n=== T35: Smart CAD Geometry Feature Extraction Core ===');

test('FULL_CIRCLE_MIN_SWEEP_DEG remains 300', () => {
  assert.equal(FULL_CIRCLE_MIN_SWEEP_DEG, 300);
});

test('fitCircleTaubin2D & fitPlanarArc3D recover radius within 0.5% on 45/90/180/270 deg arcs and reject corners', () => {
  const trueR = 12.0;
  for (const spanDeg of [45, 90, 180, 270]) {
    const segs = Math.max(8, Math.round(spanDeg / 7.5));
    const pts = sampleArc3D({ radius: trueR, spanDeg, segments: segs, startDeg: 15, center: [4, -3, 7], noiseAmp: 0.005 });
    const u = pts.map((p) => p[0]);
    const v = pts.map((p) => p[1]);
    const fit2D = fitCircleTaubin2D(u, v);
    assert.ok(fit2D, `Expected Taubin 2D fit for ${spanDeg} deg arc`);
    assert.ok(Math.abs(fit2D.radius - trueR) / trueR < 0.005, `2D Taubin radius err >= 0.5% on ${spanDeg} deg: ${fit2D.radius}`);

    const arc = fitPlanarArc3D(pts, { planarTol: 0.02, radialTol: 0.05 });
    assert.ok(arc, `Expected 3D planar arc fit for ${spanDeg} deg arc`);
    assert.equal(arc.type, 'arc');
    assert.equal(arc.isFullCircle, false);
    assert.equal(arc.isHole, false);
    assert.ok(Math.abs(arc.radius - trueR) / trueR < 0.005, `3D arc radius err >= 0.5% on ${spanDeg} deg: ${arc.radius}`);
    assert.ok(Math.abs(arc.arcSpanDeg - spanDeg) < 0.5, `Expected sweep ~${spanDeg}, got ${arc.arcSpanDeg}`);
    assert.equal(arc.isSlotEnd, spanDeg >= 165 && spanDeg <= 195);
  }

  // Reject collinear 2D line safely
  assert.equal(fitCircleTaubin2D([0, 1, 2, 3], [0, 2, 4, 6]), null);

  // Strictly reject 3-segment right-angle box corners
  const cornerA = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [20, 10, 0]];
  const cornerB = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [10, 20, 0]];
  assert.equal(fitPlanarArc3D(cornerA), null);
  assert.equal(fitPlanarArc3D(cornerB), null);

  // Reject full 360 deg circle (> 359 deg)
  const fullCirclePts = sampleArc3D({ radius: 10, spanDeg: 360, segments: 32 });
  assert.equal(fitPlanarArc3D(fullCirclePts), null);
});

test('decomposePolylineToLinesAndArcs extracts 2 lines (20 mm) + 2 slot arcs (R=5, 180 deg) across cyclic shifts', () => {
  for (const [arcSegs, rotOffset, dupClose] of [
    [16, 0, false],
    [16, 8, false],   // index 0 right in the middle of the first 180 deg arc
    [16, 25, true],   // index 0 in the second 180 deg arc + duplicate closing vertex
    [32, 14, false]   // dense tessellation where consecutive arc dot > 0.994
  ]) {
    const slot = buildSlotRacetrack(arcSegs, rotOffset, dupClose);
    const feats = decomposePolylineToLinesAndArcs(slot, true, {
      minLineLength: 0.01,
      minRadius: 0.1,
      planarTol: 0.02,
      radialTol: 0.05
    });
    const lines = feats.filter((f) => f.type === 'line');
    const arcs = feats.filter((f) => f.type === 'arc');
    const circles = feats.filter((f) => f.type === 'circle');

    assert.equal(circles.length, 0, `Expected 0 circles (segs=${arcSegs}, rot=${rotOffset})`);
    assert.equal(lines.length, 2, `Expected 2 lines (segs=${arcSegs}, rot=${rotOffset}), got ${lines.length}`);
    assert.equal(arcs.length, 2, `Expected 2 arcs (segs=${arcSegs}, rot=${rotOffset}), got ${arcs.length}`);
    for (const ln of lines) {
      assert.ok(Math.abs(ln.length - 20) < 0.05, `Expected 20 mm straight line, got ${ln.length}`);
    }
    for (const arc of arcs) {
      assert.ok(Math.abs(arc.radius - 5) < 0.05, `Expected R=5 mm arc, got ${arc.radius}`);
      assert.ok(Math.abs(arc.arcSpanDeg - 180) < 2, `Expected ~180 deg arc, got ${arc.arcSpanDeg}`);
      assert.equal(arc.isSlotEnd, true);
      assert.equal(arc.isFullCircle, false);
      assert.equal(arc.isHole, false);
    }
  }
});

test('meshFeatureDetector isolates both 180 deg slot cylinders and emits concave rim arcs on Slotted Plate', () => {
  const plate = buildSlottedPlateMesh(16);
  const det = MeshFeatureDetector.detectFeatures({ position: plate.pos, index: plate.idx });

  assert.equal(det.topology.isWatertight, true, 'Slotted plate test mesh must be watertight');
  assert.equal(det.topology.isManifold, true, 'Slotted plate test mesh must be manifold');

  const cylFaces = det.brepFaces.filter((f) => f.surfaceType === 'cylinder');
  assert.equal(cylFaces.length, 2, `Expected 2 semicircular slot cylinders, got ${cylFaces.length}`);
  for (const cf of cylFaces) {
    assert.ok(cf.cylinder);
    assert.equal(cf.cylinder.isFullCircle, false);
    assert.equal(cf.cylinder.isHole, true);
    assert.ok(Math.abs(cf.cylinder.radius - 5) < 0.05, `Expected R=5 slot cylinder, got ${cf.cylinder.radius}`);
    assert.ok(Math.abs(cf.cylinder.arcSpanDeg - 180) < 2, `Expected ~180 deg span, got ${cf.cylinder.arcSpanDeg}`);
  }

  const slotRimArcs = det.edgeFeatures.filter((f) => f.type === 'arc' && f.isSlotEnd === true);
  assert.ok(slotRimArcs.length >= 2, `Expected at least 2 slot rim arcs (top+bottom=4), got ${slotRimArcs.length}`);
  assert.equal(slotRimArcs.length, 4, `Expected 4 slot rim arcs (2 top + 2 bottom), got ${slotRimArcs.length}`);
  for (const a of slotRimArcs) {
    assert.equal(a.isFullCircle, false);
    assert.equal(a.isHole, false);
    assert.equal(a.isConcave, true);
    assert.ok(Math.abs(a.radius - 5) < 0.05);
    assert.ok(Math.abs(a.arcSpanDeg - 180) < 2);
  }
  assert.equal(det.edgeFeatures.filter((f) => f.type === 'circle').length, 0);
});

test('meshFeatureDetector detects both C 2.0 x 45 deg and asymmetric 2.0 x 3.0 mm chamfers', () => {
  const block = buildExtrudedConvexPolygon(
    [[0, 0], [30, 0], [30, 18], [28, 20], [3, 20], [0, 18]],
    0,
    25
  );
  const det = MeshFeatureDetector.detectFeatures({ position: block.pos, index: block.idx });
  assert.equal(det.topology.isWatertight, true);
  assert.equal(det.topology.isManifold, true);

  const chamferFaces = det.brepFaces.filter((f) => Boolean(f.chamfer));
  assert.equal(chamferFaces.length, 2, `Expected 2 chamfer faces, got ${chamferFaces.length}`);

  const sym = chamferFaces.find((f) => f.chamfer.isSymmetric45 === true);
  const asym = chamferFaces.find((f) => f.chamfer.isSymmetric45 === false);
  assert.ok(sym, 'Expected symmetric C 2.0 x 45 deg chamfer');
  assert.ok(asym, 'Expected asymmetric 2.0 x 3.0 mm chamfer');

  assert.ok(Math.abs(sym.chamfer.size - 2.0) <= 0.02, `Expected size ~2.0, got ${sym.chamfer.size}`);
  assert.ok(Math.abs(sym.chamfer.angleDeg - 45.0) <= 0.5, `Expected angleDeg ~45, got ${sym.chamfer.angleDeg}`);
  assert.ok(Math.abs(sym.chamfer.bevelWidth - Math.sqrt(8)) <= 0.02, `Expected bevelWidth ~2.828, got ${sym.chamfer.bevelWidth}`);

  assert.ok(Math.abs(asym.chamfer.leg1 - 2.0) <= 0.02, `Expected leg1 ~2.0, got ${asym.chamfer.leg1}`);
  assert.ok(Math.abs(asym.chamfer.leg2 - 3.0) <= 0.02, `Expected leg2 ~3.0, got ${asym.chamfer.leg2}`);
  assert.ok(Math.abs(asym.chamfer.angleDeg - 33.69) <= 0.5, `Expected angleDeg ~33.7, got ${asym.chamfer.angleDeg}`);
  assert.ok(Math.abs(asym.chamfer.bevelWidth - Math.sqrt(13)) <= 0.02, `Expected bevelWidth ~3.606, got ${asym.chamfer.bevelWidth}`);
});

test('stepWorker.extractEdgeFeatures emits open 90 deg arc (0 circles) and processOcctResult detects C 2.0 x 45 deg chamfer', () => {
  // Open 90 deg fillet arc (R = 10, 16 segments)
  const arcPts = sampleArc3D({ radius: 10, spanDeg: 90, segments: 16 });
  const arcPos = new Float32Array(arcPts.length * 3);
  const arcEdgeIdx = new Uint32Array((arcPts.length - 1) * 2);
  for (let i = 0; i < arcPts.length; i++) {
    arcPos[i * 3] = arcPts[i][0];
    arcPos[i * 3 + 1] = arcPts[i][1];
    arcPos[i * 3 + 2] = arcPts[i][2];
  }
  for (let i = 0; i < arcPts.length - 1; i++) {
    arcEdgeIdx[i * 2] = i;
    arcEdgeIdx[i * 2 + 1] = i + 1;
  }

  const edgeFeats = extractEdgeFeatures(arcPos, arcEdgeIdx, 20);
  const arcs = edgeFeats.filter((f) => f.type === 'arc');
  const circles = edgeFeats.filter((f) => f.type === 'circle');
  assert.equal(circles.length, 0, 'Open 90 deg fillet must emit 0 circles');
  assert.equal(arcs.length, 1, `Expected 1 arc feature, got ${arcs.length}`);
  assert.ok(Math.abs(arcs[0].radius - 10) < 0.05, `Expected R=10, got ${arcs[0].radius}`);
  assert.ok(Math.abs(arcs[0].arcSpanDeg - 90) < 1, `Expected ~90 deg, got ${arcs[0].arcSpanDeg}`);
  assert.equal(arcs[0].isFullCircle, false);
  assert.equal(arcs[0].isHole, false);

  // Chamfered B-Rep box via processOcctResult
  const box = buildExtrudedConvexPolygon([[0, 0], [30, 0], [30, 18], [28, 20], [0, 20]], 0, 25);
  const processed = processOcctResult(
    {
      success: true,
      root: null,
      meshes: [{
        name: 'ChamferBox',
        attributes: {
          position: { array: box.pos },
          normal: { array: box.norm }
        },
        index: { array: box.idx },
        brep_faces: box.brepFaces
      }]
    },
    'STEP',
    { loadId: 1, fileName: 'chamfer_box.stp', cacheKey: 't35', bufferSize: 256 },
    Date.now()
  );

  assert.equal(processed.payload.meshes.length, 1);
  const outMesh = processed.payload.meshes[0];
  assert.equal(outMesh.isWatertight, true);
  assert.equal(outMesh.isManifold, true);
  const chamfers = outMesh.brepFaces.filter((f) => Boolean(f.chamfer));
  assert.equal(chamfers.length, 1, `Expected 1 chamfer face in B-Rep box, got ${chamfers.length}`);
  assert.equal(chamfers[0].chamfer.isSymmetric45, true);
  assert.ok(Math.abs(chamfers[0].chamfer.size - 2.0) <= 0.02, `Expected size ~2.0, got ${chamfers[0].chamfer.size}`);
  assert.ok(Math.abs(chamfers[0].chamfer.angleDeg - 45.0) <= 0.5);
});

test('2-ring 45 deg conical chamfer classifies as cone (not phantom sphere) while true hemisphere stays sphere', () => {
  // 1) 45 deg conical shaft chamfer frustum (rMax=10, rMin=8.5, h=1.5, 36 segs) + cylindrical shaft below + caps
  const segs = 36;
  const rMax = 10, rMin = 8.5, yBot = 0, yMid = 10, yTop = 11.5;
  /** @type {number[]} */
  const cPos = [];
  const pushTri = (a, b, c) => { cPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const p0b = [Math.cos(a0) * rMax, yBot, Math.sin(a0) * rMax];
    const p1b = [Math.cos(a1) * rMax, yBot, Math.sin(a1) * rMax];
    const p0m = [Math.cos(a0) * rMax, yMid, Math.sin(a0) * rMax];
    const p1m = [Math.cos(a1) * rMax, yMid, Math.sin(a1) * rMax];
    const p0t = [Math.cos(a0) * rMin, yTop, Math.sin(a0) * rMin];
    const p1t = [Math.cos(a1) * rMin, yTop, Math.sin(a1) * rMin];
    pushTri(p0b, p0m, p1m); pushTri(p0b, p1m, p1b);
    pushTri(p0m, p0t, p1t); pushTri(p0m, p1t, p1m);
    pushTri([0, yTop, 0], p1t, p0t);
    pushTri([0, yBot, 0], p0b, p1b);
  }
  const coneRes = MeshFeatureDetector.detectFeatures({ position: new Float32Array(cPos), index: null });
  const coneFaces = coneRes.brepFaces.filter((f) => f.surfaceType === 'cone' && f.cone);
  const falseSpheres = coneRes.brepFaces.filter((f) => f.surfaceType === 'sphere');
  assert.equal(coneFaces.length, 1, `Expected 1 conical chamfer face, got ${coneFaces.length} (spheres=${falseSpheres.length})`);
  assert.equal(falseSpheres.length, 0, '2-ring 45 deg conical chamfer must not be misclassified as sphere');
  assert.ok(Math.abs(coneFaces[0].cone.halfAngleDeg - 45) <= 1.0, `Expected 45 deg halfAngle, got ${coneFaces[0].cone.halfAngleDeg}`);
  assert.ok(Math.abs(coneFaces[0].cone.radiusMax - 10) <= 0.1);
  assert.ok(Math.abs(coneFaces[0].cone.radiusMin - 8.5) <= 0.1);
  assert.ok(Math.abs(coneFaces[0].cone.height - 1.5) <= 0.1);

  // 2) True multi-ring UV sphere (R=10, 10 lat x 24 lon) MUST still classify as sphere
  const sphPos = [];
  const R = 10, latN = 10, lonN = 24;
  const spPt = (lat, lon) => {
    const phi = (lat / latN) * Math.PI;
    const theta = (lon / lonN) * Math.PI * 2;
    return [R * Math.sin(phi) * Math.cos(theta), R * Math.cos(phi), R * Math.sin(phi) * Math.sin(theta)];
  };
  const pushSphTri = (a, b, c) => { sphPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]); };
  for (let lat = 0; lat < latN; lat++) {
    for (let lon = 0; lon < lonN; lon++) {
      const p00 = spPt(lat, lon);
      const p10 = spPt(lat + 1, lon);
      const p11 = spPt(lat + 1, lon + 1);
      const p01 = spPt(lat, lon + 1);
      if (lat > 0) pushSphTri(p00, p10, p01);
      if (lat < latN - 1) pushSphTri(p10, p11, p01);
    }
  }
  const sphRes = MeshFeatureDetector.detectFeatures({ position: new Float32Array(sphPos), index: null });
  const sphFaces = sphRes.brepFaces.filter((f) => f.surfaceType === 'sphere' && f.sphere);
  assert.equal(sphFaces.length, 1, `Expected 1 true sphere face, got ${sphFaces.length}`);
  assert.ok(Math.abs(sphFaces[0].sphere.radius - R) <= 0.15, `Expected sphere R=10, got ${sphFaces[0].sphere.radius}`);
});

console.log(`\nPASSED: ${passed}/7 tests\n`);
