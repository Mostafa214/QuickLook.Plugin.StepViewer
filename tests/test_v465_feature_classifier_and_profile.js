/**
 * test_v465_feature_classifier_and_profile.js
 * Unit tests for Task T20:
 *  - True angular-sweep cylinder classification (>= 300 deg for holes/cylinders)
 *  - stepWorker.extractEdgeFeatures closed 12+ vertex circularity & boss-rim normal classification
 *  - meshFeatureDetector 1-based brepFaces IDs & topology counts
 *  - formatProfile.buildFormatProfile capability matrix
 *  - brandingStore unified persistence, legacy migration, metadata seeding & clearLogo()
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const {
  detectFaceCylinder,
  extractEdgeFeatures,
  FULL_CIRCLE_MIN_SWEEP_DEG
} = require(path.join(__dirname, '../src/web/workers/stepWorker.js'));

const { MeshFeatureDetector } = require(path.join(__dirname, '../src/web/loaders/meshFeatureDetector.js'));
const {
  FORMAT_FAMILIES,
  UNITLESS_MESH_FORMATS,
  resolveFormatFamily,
  buildFormatProfile
} = require(path.join(__dirname, '../src/web/core/formatProfile.js'));
const {
  BRANDING_STORAGE_KEYS,
  DEFAULT_BRANDING,
  createBrandingStore
} = require(path.join(__dirname, '../src/web/core/brandingStore.js'));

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
 * Build a cylindrical arc or full cylinder strip around Z axis.
 * @param {{ radius: number, height: number, spanDeg: number, segments: number, inward: boolean }} opts
 */
function buildCylinderArcMesh(opts) {
  const { radius, height, spanDeg, segments, inward } = opts;
  const closed = spanDeg >= 360 - 1e-6;
  const cols = closed ? segments : segments + 1;
  const positions = [];
  const normals = [];
  const indices = [];
  const spanRad = spanDeg * (Math.PI / 180);

  for (let i = 0; i < cols; i++) {
    const theta = (i / segments) * spanRad;
    const cx = Math.cos(theta);
    const sy = Math.sin(theta);
    const nx = inward ? -cx : cx;
    const ny = inward ? -sy : sy;
    // Bottom ring
    positions.push(radius * cx, radius * sy, 0);
    normals.push(nx, ny, 0);
    // Top ring
    positions.push(radius * cx, radius * sy, height);
    normals.push(nx, ny, 0);
  }

  for (let i = 0; i < segments; i++) {
    const a = i * 2;
    const b = i * 2 + 1;
    const nextCol = closed ? ((i + 1) % segments) : (i + 1);
    const c = nextCol * 2;
    const d = nextCol * 2 + 1;
    if (inward) {
      indices.push(a, b, c, b, d, c);
    } else {
      indices.push(a, c, b, b, c, d);
    }
  }

  return {
    pos: new Float32Array(positions),
    norm: new Float32Array(normals),
    idx: new Uint32Array(indices),
    triCount: indices.length / 3
  };
}

/**
 * Build an edge-loop polygon in XY plane with optional split wall vertices.
 */
function buildEdgeLoop({ radius, sides, closed = true, capNormalsOnly = false, wallInward = false }) {
  const positions = [];
  const normals = [];
  const edgeIndices = [];

  // Push flat top cap vertices first (mimics OCCT weldToOrig picking cap vertex)
  for (let i = 0; i < sides; i++) {
    const theta = (i / sides) * Math.PI * 2;
    positions.push(radius * Math.cos(theta), radius * Math.sin(theta), 10);
    normals.push(0, 0, 1);
  }

  const segCount = closed ? sides : sides - 1;
  for (let i = 0; i < segCount; i++) {
    edgeIndices.push(i, (i + 1) % sides);
  }

  if (!capNormalsOnly) {
    // Push wall vertices at identical (x, y, z) positions later in the buffer
    for (let i = 0; i < sides; i++) {
      const theta = (i / sides) * Math.PI * 2;
      const cx = Math.cos(theta), sy = Math.sin(theta);
      positions.push(radius * cx, radius * sy, 10);
      normals.push(wallInward ? -cx : cx, wallInward ? -sy : sy, 0);
    }
  }

  return {
    pos: new Float32Array(positions),
    norm: new Float32Array(normals),
    edgeIdx: new Uint32Array(edgeIndices)
  };
}

function createMemoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    dump: () => Object.fromEntries(map.entries())
  };
}

console.log('\n=== T20: Angular-Sweep Feature Classifier, FormatProfile & BrandingStore ===');

test('FULL_CIRCLE_MIN_SWEEP_DEG is 300', () => {
  assert.equal(FULL_CIRCLE_MIN_SWEEP_DEG, 300);
});

test('stepWorker.detectFaceCylinder classifies 90, 120, 180 deg arcs as non-full-circle', () => {
  for (const spanDeg of [90, 120, 180]) {
    const mesh = buildCylinderArcMesh({ radius: 8, height: 15, spanDeg, segments: 24, inward: true });
    const res = detectFaceCylinder(mesh.pos, mesh.norm, mesh.idx, 0, mesh.triCount - 1, 25);
    assert.ok(res, `Expected analytic cylinder result for ${spanDeg} deg concave arc`);
    assert.ok(Math.abs(res.arcSpanDeg - spanDeg) < 2, `Expected arcSpanDeg ~${spanDeg}, got ${res.arcSpanDeg}`);
    assert.equal(res.isFullCircle, false, `${spanDeg} deg arc must NOT be full circle`);
    assert.equal(res.isHole, true);
    assert.equal(res.featureKind, 'concave_arc');
  }

  const convexArc = buildCylinderArcMesh({ radius: 10, height: 12, spanDeg: 180, segments: 24, inward: false });
  const convexRes = detectFaceCylinder(convexArc.pos, convexArc.norm, convexArc.idx, 0, convexArc.triCount - 1, 25);
  assert.ok(convexRes);
  assert.equal(convexRes.isFullCircle, false);
  assert.equal(convexRes.isHole, false);
  assert.equal(convexRes.featureKind, 'convex_arc');
});

test('stepWorker.detectFaceCylinder classifies 360 deg hole and shaft as full circle', () => {
  const holeMesh = buildCylinderArcMesh({ radius: 5, height: 20, spanDeg: 360, segments: 32, inward: true });
  const holeRes = detectFaceCylinder(holeMesh.pos, holeMesh.norm, holeMesh.idx, 0, holeMesh.triCount - 1, 30);
  assert.ok(holeRes);
  assert.ok(holeRes.arcSpanDeg >= 330, `Expected >= 330 deg, got ${holeRes.arcSpanDeg}`);
  assert.equal(holeRes.isFullCircle, true);
  assert.equal(holeRes.isHole, true);
  assert.equal(holeRes.featureKind, 'hole');

  const shaftMesh = buildCylinderArcMesh({ radius: 12, height: 25, spanDeg: 360, segments: 32, inward: false });
  const shaftRes = detectFaceCylinder(shaftMesh.pos, shaftMesh.norm, shaftMesh.idx, 0, shaftMesh.triCount - 1, 30);
  assert.ok(shaftRes);
  assert.ok(shaftRes.arcSpanDeg >= 330);
  assert.equal(shaftRes.isFullCircle, true);
  assert.equal(shaftRes.isHole, false);
  assert.equal(shaftRes.featureKind, 'cylinder');
});

test('meshFeatureDetector classifies 90/120/180 deg arcs vs 360 deg hole & uses 1-based face IDs', () => {
  for (const spanDeg of [90, 120, 180]) {
    const mesh = buildCylinderArcMesh({ radius: 8, height: 15, spanDeg, segments: 24, inward: true });
    const det = MeshFeatureDetector.detectFeatures({ position: mesh.pos, index: mesh.idx });
    const cylFace = det.brepFaces.find((f) => f.surfaceType === 'cylinder');
    assert.ok(cylFace && cylFace.cylinder, `Expected cylinder patch for ${spanDeg} deg mesh arc`);
    assert.ok(Math.abs(cylFace.cylinder.arcSpanDeg - spanDeg) < 2, `Expected ~${spanDeg}, got ${cylFace.cylinder.arcSpanDeg}`);
    assert.equal(cylFace.cylinder.isFullCircle, false);
    assert.equal(cylFace.cylinder.featureKind, 'concave_arc');
    assert.equal(det.topology.isWatertight, false);
    assert.ok(det.topology.openEdgeCount > 0);
  }

  const holeMesh = buildCylinderArcMesh({ radius: 6, height: 18, spanDeg: 360, segments: 32, inward: true });
  const holeDet = MeshFeatureDetector.detectFeatures({ position: holeMesh.pos, index: holeMesh.idx });
  assert.ok(holeDet.brepFaces.length >= 1);
  assert.equal(holeDet.brepFaces[0].id, 1, 'brepFaces IDs must be 1-based');
  const fullCyl = holeDet.brepFaces.find((f) => f.surfaceType === 'cylinder');
  assert.ok(fullCyl && fullCyl.cylinder);
  assert.ok(fullCyl.cylinder.arcSpanDeg >= 330);
  assert.equal(fullCyl.cylinder.isFullCircle, true);
  assert.equal(fullCyl.cylinder.isHole, true);
  assert.equal(fullCyl.cylinder.featureKind, 'hole');
  assert.equal(typeof holeDet.topology.inconsistentOrientationEdgeCount, 'number');
});

test('stepWorker.extractEdgeFeatures rejects polygons (<12 sides / low circularity) and open arcs', () => {
  const hex = buildEdgeLoop({ radius: 10, sides: 6, closed: true });
  assert.equal(extractEdgeFeatures(hex.pos, hex.edgeIdx, 20, hex.norm).filter((f) => f.type === 'circle').length, 0);

  const oct = buildEdgeLoop({ radius: 10, sides: 8, closed: true });
  assert.equal(extractEdgeFeatures(oct.pos, oct.edgeIdx, 20, oct.norm).filter((f) => f.type === 'circle').length, 0);

  const openArc = buildEdgeLoop({ radius: 10, sides: 24, closed: false });
  assert.equal(extractEdgeFeatures(openArc.pos, openArc.edgeIdx, 20, openArc.norm).filter((f) => f.type === 'circle').length, 0);
});

test('stepWorker.extractEdgeFeatures classifies boss rim & cap-only loop accurately (never blind isHole=true)', () => {
  const boss = buildEdgeLoop({ radius: 10, sides: 24, closed: true, capNormalsOnly: false, wallInward: false });
  const bossCircles = extractEdgeFeatures(boss.pos, boss.edgeIdx, 20, boss.norm).filter((f) => f.type === 'circle');
  assert.equal(bossCircles.length, 1);
  assert.equal(bossCircles[0].isHole, false, 'Protruding boss rim must be isHole=false even when cap verts appear first');
  assert.equal(bossCircles[0].isFullCircle, true);
  assert.equal(bossCircles[0].arcSpanDeg, 360);

  const bore = buildEdgeLoop({ radius: 6, sides: 24, closed: true, capNormalsOnly: false, wallInward: true });
  const boreCircles = extractEdgeFeatures(bore.pos, bore.edgeIdx, 20, bore.norm).filter((f) => f.type === 'circle');
  assert.equal(boreCircles.length, 1);
  assert.equal(boreCircles[0].isHole, true, 'Internal bore rim must be isHole=true');

  const capOnly = buildEdgeLoop({ radius: 8, sides: 24, closed: true, capNormalsOnly: true });
  const capOnlyCircles = extractEdgeFeatures(capOnly.pos, capOnly.edgeIdx, 20, capOnly.norm).filter((f) => f.type === 'circle');
  assert.equal(capOnlyCircles.length, 1);
  assert.equal(capOnlyCircles[0].isHole, false, 'Cap-only rim with wallSamples===0 must not default to isHole=true');
  assert.equal(capOnlyCircles[0].isHoleUncertain, true);
});

test('formatProfile covers all 4 format families and single vs assembly flags', () => {
  assert.equal(resolveFormatFamily('sldasm'), FORMAT_FAMILIES.SOLIDWORKS);
  assert.equal(resolveFormatFamily('.stp'), FORMAT_FAMILIES.BREP);
  assert.equal(resolveFormatFamily('stl'), FORMAT_FAMILIES.MESH_PRINT);
  assert.equal(resolveFormatFamily('glb'), FORMAT_FAMILIES.PBR_WEB);
  assert.ok(UNITLESS_MESH_FORMATS.has('STL') && UNITLESS_MESH_FORMATS.has('OBJ') && UNITLESS_MESH_FORMATS.has('PLY'));

  const swAsm = buildFormatProfile({
    format: 'sldasm',
    bodyCount: 4,
    hasBrepFaces: true,
    hasSwFeatures: true,
    hasSwConfigs: true,
    hasSwSavedMass: true,
    missingSwPartsCount: 1
  });
  assert.equal(swAsm.family, 'solidworks');
  assert.equal(swAsm.isAssembly, true);
  assert.equal(swAsm.capabilities.showExplode, true);
  assert.equal(swAsm.capabilities.showBom, true);
  assert.equal(swAsm.capabilities.showSwFeaturesInInfo, true);
  assert.equal(swAsm.capabilities.showSwConfigsInInfo, true);
  assert.equal(swAsm.capabilities.showSwSavedMass, true);
  assert.equal(swAsm.capabilities.showSwMissingPartsWarning, true);
  assert.equal(swAsm.capabilities.showSourceUnitScale, false);
  assert.equal(swAsm.capabilities.originalColorLabel, 'Original SLDASM Color');

  const stlSingle = buildFormatProfile({
    format: 'stl',
    bodyCount: 1,
    hasBrepFaces: true,
    analyticFaceCount: 0,
    isWatertight: false,
    openEdgeCount: 12
  });
  assert.equal(stlSingle.family, 'mesh_print');
  assert.equal(stlSingle.isAssembly, false);
  assert.equal(stlSingle.capabilities.showExplode, false);
  assert.equal(stlSingle.capabilities.showSourceUnitScale, true);
  assert.equal(stlSingle.capabilities.autoExpand3DPrinting, true);
  assert.equal(stlSingle.capabilities.defaultMaterialCategory, '3D Printing');
  assert.equal(stlSingle.capabilities.showMeshHealthBadge, true);
  assert.equal(stlSingle.capabilities.showBrepFacesAccordion, false);

  const stepSingle = buildFormatProfile({
    format: 'step',
    bodyCount: 1,
    hasBrepFaces: true,
    hasStepHeaderMeta: true
  });
  assert.equal(stepSingle.family, 'brep');
  assert.equal(stepSingle.capabilities.showStepHeaderInInfo, true);
  assert.equal(stepSingle.capabilities.showBrepFacesAccordion, true);
  assert.equal(stepSingle.capabilities.showSourceUnitScale, false);

  const glb = buildFormatProfile({ format: 'glb', bodyCount: 2, hasTextures: true });
  assert.equal(glb.family, 'pbr_web');
  assert.equal(glb.capabilities.showGltfMaterialsInInfo, true);
  assert.equal(glb.capabilities.preferRealViewLighting, true);
  assert.equal(glb.capabilities.showExplode, true);
});

test('brandingStore migrates legacy keys, syncs reactively, preserves user edits, and clears logo', () => {
  const storage = createMemoryStorage({
    [BRANDING_STORAGE_KEYS.COMPANY]: 'Legacy Corp',
    [BRANDING_STORAGE_KEYS.ENGINEER]: 'Ada',
    [BRANDING_STORAGE_KEYS.REVISION]: 'C',
    [BRANDING_STORAGE_KEYS.BP_PROJECTION]: 'asme'
  });
  const bs = createBrandingStore({ storage });

  const initial = bs.get();
  assert.equal(initial.company, 'Legacy Corp');
  assert.equal(initial.engineer, 'Ada');
  assert.equal(initial.revision, 'C');
  assert.equal(initial.projectionStandard, 'asme');

  let updates = 0;
  const unsub = bs.subscribe(() => { updates++; });

  bs.set({ company: 'Acme Precision', logoDataUrl: 'data:image/png;base64,AAA' });
  assert.equal(updates, 1);
  assert.equal(storage.getItem(BRANDING_STORAGE_KEYS.COMPANY), 'Acme Precision');
  const unified = JSON.parse(storage.getItem(BRANDING_STORAGE_KEYS.UNIFIED));
  assert.equal(unified.company, 'Acme Precision');
  assert.equal(unified.projectionStandard, 'asme');

  bs.seedFromModelMetadata({
    fileName: 'C:/cad/flange_plate.step',
    swMetadata: { company: 'OverwriteAttempt', author: 'Other', revision: 'Z', partNumber: 'PN-100' },
    activeMaterialName: 'Aluminum 6061-T6'
  });
  assert.equal(bs.get().company, 'Acme Precision', 'User-edited company must NOT be overwritten');
  assert.equal(bs.get().engineer, 'Ada', 'Migrated engineer must NOT be overwritten');
  assert.equal(bs.get().revision, 'C', 'Migrated revision must NOT be overwritten');
  assert.equal(bs.get().title, 'flange_plate');
  assert.equal(bs.get().drawingNo, 'PN-100');
  assert.equal(bs.get().material, 'Aluminum 6061-T6');

  bs.clearLogo();
  assert.equal(bs.get().logoDataUrl, '');
  assert.equal(storage.getItem(BRANDING_STORAGE_KEYS.LOGO), null);

  bs.resetModelFields();
  assert.equal(bs.get().title, DEFAULT_BRANDING.title);
  assert.equal(bs.get().drawingNo, DEFAULT_BRANDING.drawingNo);
  assert.equal(bs.get().material, DEFAULT_BRANDING.material);

  unsub();
});

console.log(`\nPassed ${passed} tests.\n`);
