/**
 * test_v466_detected_features_catalog.js
 * Deterministic unit tests for Task T38:
 *  - Full holes & bosses grouping + fallback circle dedup + cleanZero (-0.0 -> 0)
 *  - Paired 180 deg slot end cylinders & through-slot rim dedup (never duplicated in fillets)
 *  - Internal 90 deg fillets grouping with isConcave: true & rim arc suppression
 *  - Planar 45 deg / asymmetric chamfers + conical 90 deg countersink & 45 deg shaft chamfer
 *  - Spherical fillets & balls grouping by concavity & radius
 *  - SolidWorks history node interactivity & unit-aware label formatting
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const {
  cleanZero,
  buildDetectedFeaturesCatalog,
  matchSwHistoryKindToFeatureCategory,
  isSwNodeDirectlyInteractive,
  formatDetectedFeatureSummary
} = require(path.join(__dirname, '../src/web/core/detectedFeaturesCatalog.js'));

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
 * Assert two floating-point numbers match within tolerance.
 * @param {number} actual
 * @param {number} expected
 * @param {number} tol
 * @param {string} msg
 */
function assertNear(actual, expected, tol, msg) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg}: expected ${expected} +/- ${tol}, got ${actual}`
  );
}

console.log('Running test_v466_detected_features_catalog...');

test('1. Full holes (>= 300 deg) group cleanly, separate bosses, dedup matched circle edges, and normalize -0.0', () => {
  assert.ok(Object.is(cleanZero(-0.0), 0), 'cleanZero(-0.0) must return +0');
  assert.ok(Object.is(cleanZero(-1e-9), 0), 'cleanZero(-1e-9) must return +0');
  assert.equal(cleanZero(3.5), 3.5);
  assert.ok(Object.is(cleanZero(NaN), 0), 'cleanZero(NaN) must return +0');

  const body = {
    id: 'plate-1',
    name: 'Plate',
    data: {
      brepFaces: [
        {
          id: 1,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 5,
            diameter: 10,
            depth: 12,
            center: [-0.0, 10, 6],
            axis: [0, -0.0, 1],
            arcSpanDeg: 360,
            isFullCircle: true
          }
        },
        {
          id: 2,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 5.02,
            diameter: 10.04,
            depth: 12,
            center: [30, 10, 6],
            axis: [0, 0, 1],
            arcSpanDeg: 345,
            isFullCircle: true
          }
        },
        {
          id: 3,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: false,
            radius: 10,
            diameter: 20,
            depth: 25,
            center: [0, 0, 12.5],
            axis: [0, 0, 1],
            arcSpanDeg: 360,
            isFullCircle: true
          }
        }
      ],
      edgeFeatures: [
        // Rim circle sitting directly on hole #1 -> must be deduplicated
        {
          type: 'circle',
          center: [0, 10, 12],
          normal: [0, 0, 1],
          radius: 5,
          diameter: 10,
          isFullCircle: true,
          isClosed: true,
          isHole: true
        },
        // Standalone circle edge with no matching cylinder face -> kept as fallback hole
        {
          type: 'circle',
          center: [80, 20, 0],
          normal: [0, 0, 1],
          radius: 3,
          diameter: 6,
          isFullCircle: true,
          isClosed: true,
          isHole: true
        }
      ]
    }
  };

  const catalog = buildDetectedFeaturesCatalog([body]);
  assert.equal(catalog.categories.holes.length, 3, 'Expected 3 groups: D10 hole x2, D6 fallback hole, D20 boss');
  assert.equal(catalog.totalCount, 4);

  const d10 = catalog.categories.holes.find((g) => g.isHole && Math.abs(g.diameterMm - 10) < 0.1);
  assert.ok(d10, 'D10 hole group must exist');
  assert.equal(d10.count, 2);
  assert.equal(d10.icon, 'holeFeature');
  assert.deepEqual(d10.faceIndices, [0, 1]);
  assert.deepEqual(d10.bodyIds, ['plate-1']);
  assert.ok(Object.is(d10.instances[0].center[0], 0), 'center x must normalize -0.0 to +0');
  assert.ok(Object.is(d10.instances[0].axis[1], 0), 'axis y must normalize -0.0 to +0');
  assert.equal(d10.label, '\u00D8 10.00 mm Hole \u00D72');

  const d20 = catalog.categories.holes.find((g) => !g.isHole);
  assert.ok(d20, 'D20 boss group must exist');
  assert.equal(d20.count, 1);
  assert.equal(d20.icon, 'cylinderFeature');
  assert.equal(d20.label, '\u00D8 20.00 mm Boss');

  const d6 = catalog.categories.holes.find((g) => g.isHole && Math.abs(g.diameterMm - 6) < 0.1);
  assert.ok(d6, 'D6 fallback edge hole must exist');
  assert.equal(d6.count, 1);
  assert.ok(catalog.allItemsById.has(d10.id));
  assert.ok(catalog.allItemsById.has(d10.instances[0].id));
});

test('2. Paired 180 deg slot faces collapse into one slot and suppress rim arcs + fillets duplication', () => {
  const faceSlotBody = {
    id: 'slot-body-1',
    name: 'SlottedPlate',
    data: {
      brepFaces: [
        {
          id: 1,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 6,
            diameter: 12,
            depth: 10,
            center: [-10, 0, 5],
            axis: [0, 0, 1],
            arcSpanDeg: 180,
            isFullCircle: false
          }
        },
        {
          id: 2,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 6,
            diameter: 12,
            depth: 10,
            center: [10, 0, 5],
            axis: [0, 0, 1],
            arcSpanDeg: 180,
            isFullCircle: false
          }
        }
      ],
      edgeFeatures: [
        // Top rim arcs directly on the slot faces -> must be suppressed
        { type: 'arc', center: [-10, 0, 10], normal: [0, 0, 1], radius: 6, diameter: 12, arcSpanDeg: 180, isSlotEnd: true, isConcave: true },
        { type: 'arc', center: [10, 0, 10], normal: [0, 0, 1], radius: 6, diameter: 12, arcSpanDeg: 180, isSlotEnd: true, isConcave: true }
      ]
    }
  };

  const catFace = buildDetectedFeaturesCatalog([faceSlotBody]);
  assert.equal(catFace.categories.slots.length, 1);
  assert.equal(catFace.categories.fillets.length, 0, 'Consumed slot ends must NOT appear in fillets');
  const slot = catFace.categories.slots[0];
  assert.equal(slot.icon, 'extrudeCut');
  assertNear(slot.radiusMm, 6, 1e-4, 'slot radiusMm');
  assertNear(slot.widthMm, 12, 1e-4, 'slot widthMm');
  assertNear(slot.pitchMm, 20, 1e-4, 'slot pitchMm');
  assertNear(slot.overallLengthMm, 32, 1e-4, 'slot overallLengthMm');
  assertNear(slot.depthMm, 10, 1e-4, 'slot depthMm');
  assert.equal(slot.isConcave, true);
  assert.deepEqual(slot.faceIndices, [0, 1]);
  assert.deepEqual(slot.center, [0, 0, 5]);
  assert.equal(slot.label, 'R 6.00 mm \u00B7 Pitch 20.00 \u00B7 L 32.00 mm');

  // Through-slot represented purely by top and bottom rim arc pairs (4 arcs -> 1 slot with depthMm = 14)
  const edgeSlotBody = {
    id: 'slot-body-2',
    name: 'EdgeSlotPlate',
    data: {
      brepFaces: [],
      edgeFeatures: [
        { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 6, arcSpanDeg: 180, isSlotEnd: true, isConcave: true },
        { type: 'arc', center: [20, 0, 0], normal: [0, 0, 1], radius: 6, arcSpanDeg: 180, isSlotEnd: true, isConcave: true },
        // Reversed order on top rim
        { type: 'arc', center: [20, 0, 14], normal: [0, 0, 1], radius: 6, arcSpanDeg: 180, isSlotEnd: true, isConcave: true },
        { type: 'arc', center: [0, 0, 14], normal: [0, 0, 1], radius: 6, arcSpanDeg: 180, isSlotEnd: true, isConcave: true },
        // Unpaired single 180 deg arc -> falls through to fillets
        { type: 'arc', center: [60, 0, 14], normal: [0, 0, 1], radius: 4, arcSpanDeg: 180, isSlotEnd: false, isConcave: false }
      ]
    }
  };

  const catEdge = buildDetectedFeaturesCatalog([edgeSlotBody]);
  assert.equal(catEdge.categories.slots.length, 1, 'Top & bottom rim pairs must merge into 1 through-slot');
  assertNear(catEdge.categories.slots[0].widthMm, 12, 1e-4, 'edge slot widthMm');
  assertNear(catEdge.categories.slots[0].pitchMm, 20, 1e-4, 'edge slot pitchMm');
  assertNear(catEdge.categories.slots[0].overallLengthMm, 32, 1e-4, 'edge slot overallLengthMm');
  assertNear(catEdge.categories.slots[0].depthMm, 14, 1e-4, 'edge slot depthMm');
  assertNear(catEdge.categories.slots[0].center[2], 7, 1e-4, 'edge slot midpoint z');
  assert.equal(catEdge.categories.slots[0].arcFeatures.length, 4);
  assert.equal(catEdge.categories.fillets.length, 1, 'Only unpaired 180 deg arc should enter fillets');
  assertNear(catEdge.categories.fillets[0].radiusMm, 4, 1e-4, 'unpaired arc fillet radius');
});

test('3. Internal 90 deg fillets group with isConcave: true without duplicating matching rim arcs', () => {
  const body = {
    id: 'fillet-body',
    name: 'Bracket',
    data: {
      brepFaces: [
        {
          id: 1,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 3,
            diameter: 6,
            depth: 15,
            center: [10, 10, 7.5],
            axis: [0, 0, 1],
            arcSpanDeg: 90,
            isFullCircle: false
          }
        },
        {
          id: 2,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: true,
            radius: 3.03,
            diameter: 6.06,
            depth: 15,
            center: [-10, 10, 7.5],
            axis: [0, 0, 1],
            arcSpanDeg: 90,
            isFullCircle: false
          }
        },
        {
          id: 3,
          surfaceType: 'cylinder',
          cylinder: {
            isHole: false,
            radius: 3,
            diameter: 6,
            depth: 15,
            center: [25, 0, 7.5],
            axis: [0, 0, 1],
            arcSpanDeg: 90,
            isFullCircle: false
          }
        }
      ],
      edgeFeatures: [
        // Rim arc directly on fillet face #1 -> must be deduplicated
        { type: 'arc', center: [10, 10, 15], normal: [0, 0, 1], radius: 3.02, arcSpanDeg: 90, isConcave: true },
        // Distinct edge-only fillet arc -> kept
        { type: 'arc', center: [50, 50, 15], normal: [0, 0, 1], radius: 5, arcSpanDeg: 90, isConcave: true }
      ]
    }
  };

  const catalog = buildDetectedFeaturesCatalog([body]);
  assert.equal(catalog.categories.fillets.length, 3, 'R3 concave x2, R5 concave x1, R3 convex x1');
  const r3Concave = catalog.categories.fillets.find((g) => g.isConcave && Math.abs(g.radiusMm - 3) < 0.1);
  assert.ok(r3Concave);
  assert.equal(r3Concave.count, 2);
  assert.deepEqual(r3Concave.faceIndices, [0, 1]);
  assert.equal(r3Concave.label, 'R 3.00 mm Fillet (90\u00B0) \u00D72');

  const r3Convex = catalog.categories.fillets.find((g) => !g.isConcave);
  assert.ok(r3Convex);
  assert.equal(r3Convex.count, 1);
  assert.equal(r3Convex.label, 'R 3.00 mm Round (90\u00B0)');
});

test('4. Planar chamfers (45 deg & asymmetric) and conical countersink / shaft chamfer populate accurately', () => {
  const body = {
    id: 'chamfer-body',
    name: 'TurnedHousing',
    data: {
      brepFaces: [
        // Planar symmetric C 2.0 x 45 deg
        {
          id: 1,
          surfaceType: 'plane',
          normal: [0.70710678, 0.70710678, 0],
          chamfer: {
            isSymmetric45: true,
            size: 2.0,
            leg1: 2.0,
            leg2: 2.0,
            bevelWidth: 2.8284,
            angleDeg: 45,
            center: [19, 19, 5]
          }
        },
        // Planar asymmetric 2.0 x 3.0 mm
        {
          id: 2,
          surfaceType: 'plane',
          normal: [0.5547, 0.8321, 0],
          chamfer: {
            isSymmetric45: false,
            size: 2.0,
            leg1: 2.0,
            leg2: 3.0,
            bevelWidth: 3.6056,
            angleDeg: 33.7,
            center: [-10, 15, 5]
          }
        },
        // Conical 90 deg countersink (height > 0.65 * rMax -> subKind: 'countersink')
        {
          id: 3,
          surfaceType: 'cone',
          cone: {
            apex: [0, 0, 10],
            axis: [0, 0, -1],
            halfAngleDeg: 45,
            radiusMin: 2,
            radiusMax: 6,
            height: 4,
            isHole: true
          }
        },
        // Conical 45 deg shaft chamfer (isHole: false, height <= 0.65 * rMax -> subKind: 'shaft_chamfer_45')
        {
          id: 4,
          surfaceType: 'cone',
          cone: {
            apex: [20, 0, 0],
            axis: [0, 0, 1],
            halfAngleDeg: 45,
            radiusMin: 8,
            radiusMax: 10,
            height: 2,
            isHole: false
          }
        },
        // Conical 45 deg hole chamfer (isHole: true, height <= 0.65 * rMax -> subKind: 'hole_chamfer_45')
        {
          id: 5,
          surfaceType: 'cone',
          cone: {
            apex: [50, 0, 0],
            axis: [0, 0, 1],
            halfAngleDeg: 45,
            radiusMin: 5,
            radiusMax: 6,
            height: 1,
            isHole: true
          }
        }
      ],
      edgeFeatures: []
    }
  };

  const catalog = buildDetectedFeaturesCatalog([body]);
  assert.equal(catalog.categories.chamfers.length, 5);

  const sym = catalog.categories.chamfers.find((g) => g.subKind === 'planar_chamfer' && g.isSymmetric45);
  assert.ok(sym);
  assert.equal(sym.label, 'C 2.00 mm x 45\u00B0');
  assertNear(sym.sizeMm, 2.0, 1e-4, 'sym sizeMm');

  const asym = catalog.categories.chamfers.find((g) => g.subKind === 'planar_chamfer' && !g.isSymmetric45);
  assert.ok(asym);
  assert.equal(asym.label, '2.00 x 3.00 mm (33.7\u00B0)');
  assertNear(asym.leg1Mm, 2.0, 1e-4, 'asym leg1Mm');
  assertNear(asym.leg2Mm, 3.0, 1e-4, 'asym leg2Mm');

  const csk = catalog.categories.chamfers.find((g) => g.subKind === 'countersink');
  assert.ok(csk);
  assertNear(csk.includedAngleDeg, 90, 1e-4, 'csk includedAngleDeg');
  assertNear(csk.chamferLegMm, 4, 1e-4, 'csk chamferLegMm');
  assertNear(csk.diameterMaxMm, 12, 1e-4, 'csk diameterMaxMm');
  assertNear(csk.diameterMinMm, 4, 1e-4, 'csk diameterMinMm');
  // Frustum midpoint along axis [0,0,-1] from apex [0,0,10]: midDist = (2 + 6) / (2 * tan(45)) = 4 -> z = 6
  assertNear(csk.instances[0].center[2], 6, 1e-4, 'csk frustum midpoint z');
  assert.equal(csk.label, '90.0\u00B0 CSK \u00D812.00 / \u00D84.00 mm');

  const shaftCh = catalog.categories.chamfers.find((g) => g.subKind === 'shaft_chamfer_45');
  assert.ok(shaftCh);
  assertNear(shaftCh.chamferLegMm, 2, 1e-4, 'shaft chamferLegMm');
  // Frustum midpoint along axis [0,0,1] from apex [20,0,0]: midDist = (8 + 10) / 2 = 9
  assertNear(shaftCh.instances[0].center[0], 20, 1e-4, 'shaft center x');
  assertNear(shaftCh.instances[0].center[2], 9, 1e-4, 'shaft center z');

  const holeCh = catalog.categories.chamfers.find((g) => g.subKind === 'hole_chamfer_45');
  assert.ok(holeCh);
  assertNear(holeCh.chamferLegMm, 1, 1e-4, 'hole chamferLegMm');
});

test('5. Spherical fillets and balls group by (isConcave, radiusMm)', () => {
  const body = {
    id: 'sph-body',
    name: 'BallJoint',
    data: {
      brepFaces: [
        { id: 1, surfaceType: 'sphere', sphere: { center: [0, 0, 0], radius: 4, diameter: 8, isConcave: true } },
        { id: 2, surfaceType: 'sphere', sphere: { center: [20, 0, 0], radius: 4.02, diameter: 8.04, isConcave: true } },
        { id: 3, surfaceType: 'sphere', sphere: { center: [40, 0, 0], radius: 4, diameter: 8, isConcave: false } }
      ],
      edgeFeatures: []
    }
  };

  const catalog = buildDetectedFeaturesCatalog([body]);
  assert.equal(catalog.categories.spheres.length, 2);
  const concave = catalog.categories.spheres.find((g) => g.isConcave);
  const convex = catalog.categories.spheres.find((g) => !g.isConcave);
  assert.ok(concave && convex);
  assert.equal(concave.count, 2);
  assert.equal(concave.icon, 'fillet');
  assert.equal(concave.label, 'R 4.00 mm Ball Fillet \u00D72');
  assert.equal(convex.count, 1);
  assert.equal(convex.label, 'R 4.00 mm Sphere');
});

test('6. isSwNodeDirectlyInteractive & matchSwHistoryKindToFeatureCategory link valid nodes cleanly', () => {
  assert.equal(matchSwHistoryKindToFeatureCategory('fillet', 'Fillet1'), 'fillets');
  assert.equal(matchSwHistoryKindToFeatureCategory('chamfer', 'Chamfer1'), 'chamfers');
  assert.equal(matchSwHistoryKindToFeatureCategory('holeWizard', 'CBORE M6'), 'holes');
  assert.equal(matchSwHistoryKindToFeatureCategory('extrudeCut', 'Cut-Extrude Slot1'), 'slots');
  assert.equal(matchSwHistoryKindToFeatureCategory('extrudeCut', 'Cut-Extrude1'), null);
  assert.equal(matchSwHistoryKindToFeatureCategory('sketch', 'Sketch1'), null);
  assert.equal(matchSwHistoryKindToFeatureCategory('extrudeBoss', 'Boss-Extrude1'), null);
  assert.equal(matchSwHistoryKindToFeatureCategory('mateConcentric', 'Concentric1'), null);

  const catalogWithFillet = buildDetectedFeaturesCatalog([
    {
      id: 'b1',
      data: {
        brepFaces: [
          {
            id: 1,
            surfaceType: 'cylinder',
            cylinder: { isHole: true, radius: 3, diameter: 6, depth: 10, center: [0, 0, 5], axis: [0, 0, 1], arcSpanDeg: 90, isFullCircle: false }
          },
          {
            id: 2,
            surfaceType: 'cone',
            cone: { apex: [0, 0, 10], axis: [0, 0, -1], halfAngleDeg: 45, radiusMin: 2, radiusMax: 6, height: 4, isHole: true }
          }
        ],
        edgeFeatures: []
      }
    }
  ]);

  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'Front Plane', kind: 'plane' }, catalogWithFillet),
    { interactive: true, mode: 'ref_plane', target: 'front' }
  );
  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'Top Plane', kind: 'plane' }, catalogWithFillet),
    { interactive: true, mode: 'ref_plane', target: 'top' }
  );
  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'Right Plane', kind: 'plane' }, catalogWithFillet),
    { interactive: true, mode: 'ref_plane', target: 'right' }
  );
  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'Origin', kind: 'origin' }, catalogWithFillet),
    { interactive: true, mode: 'ref_origin', target: 'origin' }
  );
  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'Fillet1', kind: 'fillet', suppressed: false }, catalogWithFillet),
    { interactive: true, mode: 'category_link', category: 'fillets', count: 1 }
  );
  // HoleWizard falls back to chamfers when holes is empty and chamfers has a countersink
  assert.deepEqual(
    isSwNodeDirectlyInteractive({ name: 'CSK M6', kind: 'holeWizard', suppressed: false }, catalogWithFillet),
    { interactive: true, mode: 'category_link', category: 'chamfers', count: 1 }
  );

  const supCh = isSwNodeDirectlyInteractive({ name: 'Chamfer1', kind: 'chamfer', suppressed: true }, catalogWithFillet);
  assert.equal(supCh.interactive, false);
  assert.equal(supCh.mode, 'history_only');

  const sk = isSwNodeDirectlyInteractive({ name: 'Sketch1', kind: 'sketch', suppressed: false }, catalogWithFillet);
  assert.equal(sk.interactive, false);
  assert.equal(sk.mode, 'history_only');

  const boss = isSwNodeDirectlyInteractive({ name: 'Boss-Extrude1', kind: 'extrudeBoss', suppressed: false }, catalogWithFillet);
  assert.equal(boss.interactive, false);
  assert.equal(boss.mode, 'history_only');
});

test('7. Unit-aware label formatting, empty/Map input safety, and zero em dashes', () => {
  const emptyCat = buildDetectedFeaturesCatalog(null);
  assert.equal(emptyCat.totalCount, 0);
  assert.equal(emptyCat.allItemsById.size, 0);

  const mapBodies = new Map([
    ['m1', {
      id: 'm1',
      data: {
        brepFaces: [
          {
            id: 1,
            surfaceType: 'cylinder',
            cylinder: { isHole: true, radius: 12.7, diameter: 25.4, depth: 10, center: [0, 0, 5], axis: [0, 0, 1], arcSpanDeg: 360, isFullCircle: true }
          }
        ],
        edgeFeatures: []
      }
    }]
  ]);

  const inchCat = buildDetectedFeaturesCatalog(mapBodies, {
    unitId: 'in',
    convertFromMmFn: (v) => v / 25.4
  });
  assert.equal(inchCat.totalCount, 1);
  assert.equal(inchCat.categories.holes[0].label, '\u00D8 1.00 in Hole');

  const cskLabel = formatDetectedFeatureSummary(
    { category: 'chamfers', subKind: 'countersink', includedAngleDeg: 90, diameterMaxMm: 12, diameterMinMm: 6, count: 1 },
    'mm'
  );
  assert.equal(cskLabel, '90.0\u00B0 CSK \u00D812.00 / \u00D86.00 mm');
  assert.ok(!cskLabel.includes('\u2014'), 'Labels must never contain em dashes');
  assert.equal(formatDetectedFeatureSummary(null, 'mm'), '');
});

console.log(`ALL ${passed} tests PASSED in test_v466_detected_features_catalog.js`);
