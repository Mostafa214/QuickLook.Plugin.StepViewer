/**
 * Phase 3A Verification Suite: Exact BVH Mesh Interference & True Tetrahedron CoM
 * File: tests/test_phase3_analysis_bvh.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const THREE = require('three');
const MeshBVHLib = require('three-mesh-bvh');
const { cadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createCadAnalysisEngine } = require(path.join(__dirname, '../src/web/tools/cadAnalysisEngine.js'));

const sandbox = {
  THREE,
  console,
  Math,
  Set,
  Map,
  Float32Array,
  Uint16Array,
  Uint32Array,
  Array,
  Object,
  Number,
  String,
  Boolean,
  Error,
  TypeError,
  document: {
    getElementById: () => null,
    createElement: () => ({
      width: 128,
      height: 128,
      getContext: () => ({
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        fillRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        stroke: () => {}
      })
    })
  }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.modelBodies = [];
sandbox.scene = new THREE.Scene();

vm.createContext(sandbox);

// Wire v4 ESM cadAnalysisEngine + three-mesh-bvh
global.document = sandbox.document;
sandbox.MeshBVHLib = MeshBVHLib;
sandbox.CadAnalysis = createCadAnalysisEngine({
  store: {
    get: (k) => (sandbox.CadStore && sandbox.CadStore.get ? sandbox.CadStore.get(k) : cadStore.get(k)),
    set: (k, v, o) => cadStore.set(k, v, o),
    emit: (e, p) => cadStore.emit(e, p),
    on: (e, h) => cadStore.on(e, h)
  },
  getScene: () => sandbox.scene,
  getModelBodies: () => sandbox.modelBodies,
  materialsEngine: {
    getSelectedMaterial: () => (sandbox.MaterialsEngine && sandbox.MaterialsEngine.getSelectedMaterial ? sandbox.MaterialsEngine.getSelectedMaterial() : { density: 7.85 }),
    getBodyDensity: (b) => (sandbox.MaterialsEngine && sandbox.MaterialsEngine.getBodyDensity ? sandbox.MaterialsEngine.getBodyDensity(b) : undefined),
    getInfill: () => (sandbox.MaterialsEngine && sandbox.MaterialsEngine.getInfill ? sandbox.MaterialsEngine.getInfill() : 100)
  }
});

function createClosedLBracketGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(20, 0);
  shape.lineTo(20, 5);
  shape.lineTo(5, 5);
  shape.lineTo(5, 20);
  shape.lineTo(0, 20);
  shape.closePath();

  return new THREE.ExtrudeGeometry(shape, {
    depth: 10,
    bevelEnabled: false,
    curveSegments: 1
  });
}

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

console.log('================================================================');
console.log('  PHASE 3A: BVH INTERFERENCE & TETRAHEDRON CoM TEST SUITE       ');
console.log('================================================================\n');

runTest('Test 1: Overlapping AABBs with non-intersecting L-bracket & box return 0 collisions', () => {
  assert.ok(sandbox.MeshBVHLib && typeof sandbox.MeshBVHLib.MeshBVH === 'function', 'MeshBVHLib.MeshBVH must be loaded');

  const lMesh = new THREE.Mesh(createClosedLBracketGeometry(), new THREE.MeshStandardMaterial());
  const notchBox = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  // L-bracket occupies [0,20]x[0,5]x[0,10] and [0,5]x[5,20]x[0,10].
  // Notch box occupies [8,18]x[8,18]x[0,10] -> AABBs overlap by 1000 mm^3, triangles do NOT intersect.
  notchBox.position.set(13, 13, 5);
  lMesh.updateMatrixWorld(true);
  notchBox.updateMatrixWorld(true);

  sandbox.modelBodies = [
    { id: 1, name: 'L-Bracket', mesh: lMesh },
    { id: 2, name: 'Notch-Block', mesh: notchBox }
  ];

  const results = sandbox.CadAnalysis.checkCollisions();
  assert.strictEqual(results.length, 0, `Expected 0 collisions, got ${results.length}`);
  assert.ok(lMesh.geometry.boundsTree, 'boundsTree should be cached on L-bracket geometry');
  assert.ok(notchBox.geometry.boundsTree, 'boundsTree should be cached on box geometry');
});

runTest('Test 2: Actually intersecting boxes return 1 collision and clearCollisionHighlights restores state', () => {
  const boxA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const boxB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  boxA.position.set(0, 0, 0);
  boxB.position.set(5, 0, 0);
  boxA.updateMatrixWorld(true);
  boxB.updateMatrixWorld(true);

  const origMatA = boxA.material;
  sandbox.modelBodies = [
    { id: 1, name: 'Box-A', mesh: boxA },
    { id: 2, name: 'Box-B', mesh: boxB }
  ];

  const results = sandbox.CadAnalysis.checkCollisions();
  assert.strictEqual(results.length, 1, `Expected 1 collision, got ${results.length}`);
  assert.notStrictEqual(boxA.material, origMatA, 'Colliding body should receive highlight material');

  sandbox.CadAnalysis.clearCollisions();
  assert.strictEqual(boxA.material, origMatA, 'clearCollisionHighlights should restore original material');
});

runTest('Test 3: Asymmetric L-shaped mesh CoM matches analytical volumetric centroid (not AABB center)', () => {
  const lMesh = new THREE.Mesh(createClosedLBracketGeometry(), new THREE.MeshStandardMaterial());
  lMesh.position.set(100, -50, 20);
  lMesh.updateMatrixWorld(true);

  // Analytical centroid of L-shape:
  // Leg 1: [0,20]x[0,5]x[0,10], V1=1000, C1=(10, 2.5, 5)
  // Leg 2: [0,5]x[5,20]x[0,10], V2=750, C2=(2.5, 12.5, 5)
  // Total V=1750, local C=(11875/1750, 11875/1750, 5) = (6.7857142857, 6.7857142857, 5)
  const expectedLocal = 11875 / 1750;
  const expectedWorldX = 100 + expectedLocal;
  const expectedWorldY = -50 + expectedLocal;
  const expectedWorldZ = 20 + 5;

  sandbox.MaterialsEngine = {
    getSelectedMaterial: () => ({ name: 'Aluminum 6061', density: 2.70 })
  };
  sandbox.modelBodies = [
    { id: 1, name: 'L-Bracket', mesh: lMesh }
  ];

  const com = sandbox.CadAnalysis.computeCoM();
  assert.ok(Math.abs(com.x - expectedWorldX) < 1e-4, `CoM X mismatch: ${com.x} vs ${expectedWorldX}`);
  assert.ok(Math.abs(com.y - expectedWorldY) < 1e-4, `CoM Y mismatch: ${com.y} vs ${expectedWorldY}`);
  assert.ok(Math.abs(com.z - expectedWorldZ) < 1e-4, `CoM Z mismatch: ${com.z} vs ${expectedWorldZ}`);

  const expectedMassKg = 1750 * 2.70e-6;
  assert.ok(Math.abs(com.totalMassKg - expectedMassKg) < 1e-7, `Mass mismatch: ${com.totalMassKg} vs ${expectedMassKg}`);
});

runTest('Test 4 (Wave 3): Unified Material Stack restores original PBR material regardless of toggle order', () => {
  const origMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), origMat);
  box.updateMatrixWorld(true);
  sandbox.modelBodies = [{ id: 1, name: 'StackBox', mesh: box }];

  const realViewMat = new THREE.MeshStandardMaterial({ color: 0x999999 });
  sandbox.CadAnalysis.pushMaterialOverride('realview', box, realViewMat);
  assert.strictEqual(box.material, realViewMat);

  sandbox.CadAnalysis.toggleDraftHeatmap(true);
  assert.strictEqual(box.material.isShaderMaterial, true, 'Draft shader should sit on top');

  sandbox.CadAnalysis.toggleOverhangHeatmap(true);
  const overhangMat = box.material;
  assert.strictEqual(overhangMat.isShaderMaterial, true, 'Overhang shader should sit on top');

  // Toggle OFF out-of-order: Draft first -> Overhang stays active
  sandbox.CadAnalysis.toggleDraftHeatmap(false);
  assert.strictEqual(box.material, overhangMat, 'Overhang should remain active after Draft pops underneath');

  // Pop realview underneath -> Overhang still stays active
  sandbox.CadAnalysis.popMaterialOverride('realview');
  assert.strictEqual(box.material, overhangMat, 'Overhang should remain active after RealView pops underneath');

  // Toggle Overhang OFF -> exact original PBR material restored
  sandbox.CadAnalysis.toggleOverhangHeatmap(false);
  assert.strictEqual(box.material, origMat, 'Exact original PBR material must be restored after all modes pop');
  realViewMat.dispose();
});

runTest('Test 5 (Wave 3): Draft shader evaluates flat faces before undercut, handles gl_FrontFacing & USE_INSTANCING', () => {
  const frag = sandbox.CadAnalysis._shaders.DRAFT_FRAGMENT_SHADER;
  const vert = sandbox.CadAnalysis._shaders.DRAFT_VERTEX_SHADER;
  const flatIdx = frag.indexOf('abs(cosAlpha) > 0.98');
  const undercutIdx = frag.indexOf('cosAlpha < -0.01');
  assert.ok(flatIdx !== -1 && undercutIdx !== -1 && flatIdx < undercutIdx, 'Flat face check must precede negative cosAlpha undercut check');
  assert.ok(frag.includes('gl_FrontFacing'), 'Draft fragment shader must handle gl_FrontFacing');
  assert.ok(vert.includes('USE_INSTANCING'), 'Draft vertex shader must support InstancedMesh');
  assert.ok(vert.includes('computeCofactor3'), 'Draft vertex shader must use inverse-transpose cofactor normal matrix');
});

runTest('Test 6 (Wave 3): Zero-clearance surface mate returns 0 collisions; thin overlap (< 0.05 mm3) is detected; true volume < AABB volume', () => {
  // 6a. Exact zero-clearance flush surface mate (x=5 plane)
  const mA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const mB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  mA.position.set(0, 0, 0);   // x in [-5, 5]
  mB.position.set(10, 0, 0);  // x in [5, 15] -> touching flush at x = 5.0
  mA.updateMatrixWorld(true);
  mB.updateMatrixWorld(true);
  sandbox.modelBodies = [{ id: 1, name: 'MateA', mesh: mA }, { id: 2, name: 'MateB', mesh: mB }];
  const mateRes = sandbox.CadAnalysis.checkCollisions();
  assert.strictEqual(mateRes.length, 0, `Exact surface mate must return 0 collisions, got ${mateRes.length}`);

  // 6b. Thin genuine overlap: 0.02 x 2.0 x 0.5 = 0.02 mm^3 (< old 0.05 mm^3 skip threshold!)
  const tA = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.5), new THREE.MeshStandardMaterial());
  const tB = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 0.5), new THREE.MeshStandardMaterial());
  tA.position.set(0, 0, 0);
  tB.position.set(1.98, 0, 0); // 0.02 mm overlap -> 0.02 mm^3
  tA.updateMatrixWorld(true);
  tB.updateMatrixWorld(true);
  sandbox.modelBodies = [{ id: 1, name: 'ThinA', mesh: tA }, { id: 2, name: 'ThinB', mesh: tB }];
  const thinRes = sandbox.CadAnalysis.checkCollisions();
  assert.strictEqual(thinRes.length, 1, 'Thin genuine overlap (< 0.05 mm^3) must be detected');
  sandbox.CadAnalysis.clearCollisions();

  // 6c. True overlap volume vs inflated AABB volume (L-bracket vs box intersecting only one corner)
  const lMesh = new THREE.Mesh(createClosedLBracketGeometry(), new THREE.MeshStandardMaterial());
  const cornerBox = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  // Box spans [2,12]x[2,12]x[0,10]. Inside L-bracket: [2,12]x[2,5]x[0,10] (300) + [2,5]x[5,12]x[0,10] (210) = 510 mm^3
  // Overlap AABB is [2,12]x[2,12]x[0,10] = 1000 mm^3. True volume (~510) must be substantially less than 1000!
  cornerBox.position.set(7, 7, 5);
  lMesh.updateMatrixWorld(true);
  cornerBox.updateMatrixWorld(true);
  sandbox.modelBodies = [{ id: 1, name: 'L', mesh: lMesh }, { id: 2, name: 'Box', mesh: cornerBox }];
  const volRes = sandbox.CadAnalysis.checkCollisions();
  assert.strictEqual(volRes.length, 1);
  assert.ok(volRes[0].overlapVolMm3 > 400 && volRes[0].overlapVolMm3 < 650,
    `Expected true voxel overlap ~510 mm^3 (not 1000 mm^3 AABB), got ${volRes[0].overlapVolMm3.toFixed(1)}`);
  sandbox.CadAnalysis.clearCollisions();
});

runTest('Test 7 (Wave 3): CoM skips hidden bodies, unifies density units, returns 0 mass if all hidden, and syncs gizmo on refreshCoM', () => {
  const b1 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const b2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  b1.position.set(0, 0, 0);
  b2.position.set(100, 0, 0);
  b2.visible = false; // Hidden!
  b1.updateMatrixWorld(true);
  b2.updateMatrixWorld(true);

  // Return g/cm^3 from getBodyDensity (tests unit normalization!)
  sandbox.MaterialsEngine = {
    getSelectedMaterial: () => ({ name: 'Steel', density: 7.85 }),
    getBodyDensity: () => 2.70 // g/cm^3 -> must normalize to 2.70e-6 kg/mm^3!
  };
  sandbox.modelBodies = [
    { id: 1, name: 'VisibleBox', mesh: b1 },
    { id: 2, name: 'HiddenBox', mesh: b2 }
  ];

  const com = sandbox.CadAnalysis.computeCoM();
  assert.ok(Math.abs(com.x - 0) < 1e-4, `Hidden body must not pull CoM X, got ${com.x}`);
  assert.ok(Math.abs(com.totalMassKg - 1000 * 2.70e-6) < 1e-7, `Expected 0.0027 kg, got ${com.totalMassKg}`);

  // Activate gizmo, then make b2 visible and call refreshCoM -> gizmo position must sync to X=50!
  sandbox.CadAnalysis.toggleCoM(true);
  const gizmo = sandbox.scene.getObjectByName('centerOfMassGizmoGroup');
  assert.ok(gizmo && Math.abs(gizmo.position.x - 0) < 1e-4, 'Initial gizmo at X=0');
  b2.visible = true;
  sandbox.CadAnalysis.refreshCoM();
  assert.ok(Math.abs(gizmo.position.x - 50) < 1e-4, `Gizmo must sync to X=50 on refreshCoM, got ${gizmo.position.x}`);

  // Hide all bodies -> totalMassKg must be 0 (not fabricated 1.0!)
  b1.visible = false;
  b2.visible = false;
  const emptyCom = sandbox.CadAnalysis.computeCoM();
  assert.strictEqual(emptyCom.totalMassKg, 0, 'Hidden-all CoM must return totalMassKg === 0 (not fake 1.0)');

  // Toggle CoM off -> gizmo removed and disposed
  sandbox.CadAnalysis.toggleCoM(false);
  assert.strictEqual(sandbox.scene.getObjectByName('centerOfMassGizmoGroup'), undefined, 'Gizmo must be removed on toggle off');

  // Verify CoM readout reads CadStore.get('currentUnit') / getUnitMeta even when window.currentUnit is 'mm'
  const readoutEl = { innerHTML: '', innerText: '' };
  const origGetById = sandbox.document.getElementById;
  sandbox.document.getElementById = (id) => (id === 'com-coords-readout' ? readoutEl : origGetById(id));
  sandbox.currentUnit = 'mm';
  sandbox.CadStore = {
    get: (k) => (k === 'currentUnit' ? 'in' : undefined),
    getUnitMeta: () => ({ label: 'in', factor: 1 / 25.4, decimals: 3 }),
    emit: () => {},
    on: () => {}
  };
  b1.visible = true;
  b1.position.set(25.4, 0, 0);
  b1.updateMatrixWorld(true);
  sandbox.CadAnalysis.toggleCoM(true);
  assert.ok(readoutEl.innerHTML.includes('X: 1.000') && readoutEl.innerHTML.includes(' in<'),
    `CoM readout must read CadStore currentUnit (in), got: ${readoutEl.innerHTML}`);
  sandbox.CadAnalysis.toggleCoM(false);
  delete sandbox.CadStore;
  sandbox.document.getElementById = origGetById;
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
