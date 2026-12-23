/**
 * QuickLook CAD Studio v4.5 - Wall Thickness DFM & Engineering Tools Pro Suite (T12)
 * Run: node tests/test_v45_dfm_and_tools_pro.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const loadCadStore = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', 'cadStore.js')).href);
const loadWallThickness = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'wallThicknessEngine.js')).href);
const loadAnalysis = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'cadAnalysisEngine.js')).href);
const loadMeasure = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'measureEngine.js')).href);
const loadSection = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', 'sectionEngine.js')).href);
const loadExploded = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', 'explodedView.js')).href);

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('T12-1: Wall Thickness DFM measures 20x20x4 mm plate (~4.0 mm), flags <5 mm thin, updates stats at 60 FPS & restores materials', async () => {
  const { createCadStore } = await loadCadStore();
  const { createWallThicknessEngine } = await loadWallThickness();

  const store = createCadStore();
  const plateGeom = new THREE.BoxGeometry(20, 20, 4);
  const origMat = new THREE.MeshStandardMaterial({ color: 0x60a5fa });
  const plateMesh = new THREE.Mesh(plateGeom, origMat);
  plateMesh.name = 'Plate_4mm';
  const group = new THREE.Group();
  group.add(plateMesh);

  const wt = createWallThicknessEngine({
    store,
    getModelGroup: () => group,
    getModelBodies: () => [{ id: 0, name: 'Plate_4mm', mesh: plateMesh }]
  });

  const tMap = wt.computeBodyThicknessMap(plateMesh);
  assert.equal(tMap.length, plateGeom.attributes.position.count);

  const statsHigh = wt.toggleWallThicknessHeatmap(true, { minMm: 5.0, targetMm: 8.0 });
  assert.equal(wt.isActive(), true);
  assert.notEqual(plateMesh.material, origMat, 'Heatmap override material should be applied');
  assert.ok(Math.abs(statsHigh.minMm - 4.0) <= 0.1, `Expected minMm ~= 4.0, got ${statsHigh.minMm}`);
  assert.ok(Math.abs(statsHigh.maxMm - 20.0) <= 0.2, `Expected maxMm ~= 20.0, got ${statsHigh.maxMm}`);
  assert.ok(statsHigh.thinAreaPercent > 65 && statsHigh.thinAreaPercent < 78, `Expected ~71.4% thin area, got ${statsHigh.thinAreaPercent}`);

  const probed = wt.probeThicknessAtPointer(
    new THREE.Vector3(0, 0, 2),
    new THREE.Vector3(0, 0, 1),
    plateMesh
  );
  assert.ok(probed !== null && Math.abs(probed - 4.0) <= 0.1, `Expected pointer probe ~= 4.0 mm, got ${probed}`);

  // Fast threshold update drops thinAreaPercent to 0% without recomputing BVH
  const statsLow = wt.setThresholds(3.0, 6.0);
  assert.equal(statsLow.thinAreaPercent, 0);
  assert.equal(wt.getActiveMaterial().uniforms.uMinMm.value, 3.0);
  assert.equal(wt.getActiveMaterial().uniforms.uTargetMm.value, 6.0);

  wt.toggleWallThicknessHeatmap(false);
  assert.equal(wt.isActive(), false);
  assert.equal(plateMesh.material, origMat, 'Original material must be restored losslessly on disable');
});

test('T12-2: cadAnalysisEngine integrates Wall Thickness exclusivity, Overhang upAxisChanged sync, focusCollisionPair & copyComCoordinates', async () => {
  const { createCadStore } = await loadCadStore();
  const { createCadAnalysisEngine } = await loadAnalysis();

  const store = createCadStore();
  const boxA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
  const boxB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0xf97316 }));
  boxB.position.set(6, 0, 0); // overlaps boxA by 4x10x10
  const boxC = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0x10b981 }));
  boxC.position.set(50, 0, 0); // non-colliding body

  const scene = new THREE.Scene();
  const group = new THREE.Group();
  group.add(boxA, boxB, boxC);
  scene.add(group);

  const camera = new THREE.PerspectiveCamera(45, 1.33, 0.1, 2000);
  camera.position.set(100, 100, 100);
  const controls = { target: new THREE.Vector3(), update() {} };

  const postedIpc = [];
  const analysis = createCadAnalysisEngine({
    store,
    scene,
    camera,
    controls,
    modelGroup: group,
    modelBodies: [
      { id: 0, name: 'PartA', mesh: boxA },
      { id: 1, name: 'PartB', mesh: boxB },
      { id: 2, name: 'PartC', mesh: boxC }
    ],
    postHostMessage: (msg) => { postedIpc.push(msg); return true; }
  });

  // Mutual exclusivity between Draft and Wall Thickness
  analysis.toggleDraftAngleHeatmap(true);
  assert.equal(analysis.isDraftAngleActive(), true);
  analysis.toggleWallThicknessHeatmap(true, { minMm: 5, targetMm: 8 });
  assert.equal(analysis.isWallThicknessActive(), true);
  assert.equal(analysis.isDraftAngleActive(), false);
  analysis.toggleWallThicknessHeatmap(false);

  // Overhang auto-syncs with global upAxisChanged
  assert.equal(analysis.getOverhangAxis(), 'Y');
  store.set('effectiveUpAxis', 'Z', { silent: true });
  store.emit('upAxisChanged', { effectiveAxisId: 'Z', up: new THREE.Vector3(0, 0, 1) });
  assert.equal(analysis.getOverhangAxis(), 'Z');

  // Collision scan + jump-to-pair
  const collisions = analysis.checkAssemblyInterferences();
  assert.equal(collisions.length, 1);
  const focused = analysis.focusCollisionPair(0);
  assert.ok(focused && focused.index === 0);
  assert.ok(boxC.material.transparent && boxC.material.opacity < 0.25, 'Non-colliding body should be ghosted');
  assert.ok(controls.target.distanceTo(collisions[0].overlapCenter) < 1e-4, 'Camera target must focus overlap center');
  analysis.clearCollisionHighlights();

  // Copy CoM coordinates
  const comText = await analysis.copyComCoordinates();
  assert.ok(comText.startsWith('CoM: X=') && comText.endsWith(' mm'), `Unexpected CoM text: ${comText}`);
  assert.equal(postedIpc.at(-1).type, 'COPY_TEXT');
  assert.equal(postedIpc.at(-1).text, comText);

  analysis.dispose();
});

test('T12-3: measureEngine Face-to-Face (parallel distance & dihedral angle), active section cut raycast filtering & pinned CSV/Markdown export + focus', async () => {
  const { createCadStore } = await loadCadStore();
  const { createMeasureEngine } = await loadMeasure();

  const store = createCadStore();
  const scene = new THREE.Scene();
  const measureGroup = new THREE.Group();
  scene.add(measureGroup);

  const camera = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 2000);
  camera.position.set(0, 0, 50);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const controls = { target: new THREE.Vector3(0, 0, 0), update() {}, addEventListener() {}, removeEventListener() {} };

  // Two parallel plates: outer at z=10 (clipped when section active at z=5), inner at z=0
  const outerWall = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 2), new THREE.MeshStandardMaterial());
  outerWall.position.set(0, 0, 10);
  outerWall.updateMatrixWorld(true);
  const innerWall = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 2), new THREE.MeshStandardMaterial());
  innerWall.position.set(0, 0, 0);
  innerWall.updateMatrixWorld(true);

  const modelGroup = new THREE.Group();
  modelGroup.add(outerWall, innerWall);
  scene.add(modelGroup);

  const sectionPlanes = [];
  const postedIpc = [];

  const me = createMeasureEngine({
    store,
    scene,
    camera,
    controls,
    renderer: {
      domElement: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
      }
    },
    modelGroup,
    measureGroup,
    getActiveSectionPlanes: () => sectionPlanes,
    postHostMessage: (msg) => { postedIpc.push(msg); return true; }
  });
  me.toggleMeasureMode(true);

  // 1. Face-to-face parallel distance: z=0 and z=10 => 10.00 mm
  me.handleUnifiedClick({
    type: 'surface',
    subType: 'planar',
    point: new THREE.Vector3(2, 3, 0),
    normal: new THREE.Vector3(0, 0, 1),
    mesh: innerWall
  });
  me.handleUnifiedClick({
    type: 'surface',
    subType: 'planar',
    point: new THREE.Vector3(-4, 1, 10),
    normal: new THREE.Vector3(0, 0, 1),
    mesh: outerWall
  });
  assert.ok(store.get('currentMeasuredValue').includes('10.00 mm'), `Expected 10.00 mm, got ${store.get('currentMeasuredValue')}`);
  const pin1 = me.pinMeasurement();
  assert.ok(pin1 && Math.abs(pin1.distanceMm - 10) < 1e-4);

  // 2. Face-to-face perpendicular dihedral angle => 90.0 deg
  me.handleUnifiedClick({
    type: 'surface',
    subType: 'planar',
    point: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1),
    mesh: innerWall
  });
  me.handleUnifiedClick({
    type: 'surface',
    subType: 'planar',
    point: new THREE.Vector3(5, 0, 0),
    normal: new THREE.Vector3(1, 0, 0),
    mesh: innerWall
  });
  assert.ok(store.get('currentMeasuredValue').includes('90.0°'), `Expected 90.0°, got ${store.get('currentMeasuredValue')}`);
  const pin2 = me.pinMeasurement();

  // 3. Active section cut raycast filtering: plane keeps z <= 5 (normal (0,0,-1), constant 5)
  const hitBefore = me.findSurfaceTarget({ clientX: 400, clientY: 300 });
  assert.ok(hitBefore && Math.abs(hitBefore.point.z - 11) < 0.1, `Without section, expected outer wall z=11, got ${hitBefore?.point?.z}`);

  sectionPlanes.push(new THREE.Plane(new THREE.Vector3(0, 0, -1), 5));
  const hitAfter = me.findSurfaceTarget({ clientX: 400, clientY: 300 });
  assert.ok(hitAfter && Math.abs(hitAfter.point.z - 1) < 0.1, `With section cut at z=5, expected inner wall z=1, got ${hitAfter?.point?.z}`);

  // 4. Export pinned CSV & Markdown + focusPinnedMeasurement
  const csv = me.exportPinnedDimensions('csv');
  assert.ok(csv.includes('ID,Title,Value') && csv.includes(pin1.id) && csv.includes('10.00 mm'));
  assert.equal(postedIpc.at(-1).type, 'SAVE_FILE');

  const md = me.exportPinnedDimensions('markdown');
  assert.ok(md.includes('| ID | Title | Value |') && md.includes(pin2.id));

  assert.equal(me.focusPinnedMeasurement(pin1.id), true);
  assert.ok(controls.target.distanceTo(pin1.anchorPoint) < 1e-4, 'focusPinnedMeasurement must center controls.target on pin anchor');
  assert.equal(me.focusPinnedMeasurement('missing-pin'), false);

  me.dispose();
});

test('T12-4: sectionEngine alignToFace, setCapStyle(per_body), computeApproximateCutAreaMm2 (~100 mm2 on 10x10x10 cube) & nudgeOffsetMm', async () => {
  const { createCadStore } = await loadCadStore();
  const { createSectionEngine } = await loadSection();

  const store = createCadStore();
  const cubeA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
  const cubeB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0xef4444 }));
  cubeB.position.set(15, 0, 0);
  cubeB.updateMatrixWorld(true);

  const renderer = { clippingPlanes: [], shadowMap: { needsUpdate: false } };
  const modelGroup = new THREE.Group();
  modelGroup.add(cubeA);

  let bodies = [{ id: 0, name: 'CubeA', mesh: cubeA, customColor: '#3b82f6' }];

  const sec = createSectionEngine({
    store,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies
  });

  sec.setSectionBox(new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5)));
  sec.toggleSectionView(true);
  sec.setSectionAxis('x');
  sec.setOffsetRatio(0.5);

  const area = sec.computeApproximateCutAreaMm2();
  assert.ok(Math.abs(area - 100.0) <= 0.5, `Expected ~100 mm^2 cut area on 10x10x10 cube, got ${area}`);

  // Fine nudge +0.5 mm
  const offBefore = sec.getState().offsetMm;
  const offAfter = sec.nudgeOffsetMm(0.5);
  assert.ok(Math.abs((offAfter - offBefore) - 0.5) <= 1e-4, `Expected +0.5 mm nudge, got ${offAfter - offBefore}`);

  // Per-body cap style on 2-body assembly (zero clippingPlanes mutation)
  bodies.push({ id: 1, name: 'CubeB', mesh: cubeB, customColor: '#ef4444' });
  modelGroup.add(cubeB);
  const prevClipLen = renderer.clippingPlanes.length;
  sec.setCapStyle('per_body');
  assert.equal(sec.getCapStyle(), 'per_body');
  assert.equal(renderer.clippingPlanes.length, prevClipLen);
  const capMeshes = sec.getCapMeshes();
  assert.equal(capMeshes.primaryPerBodyCaps.length, 2);
  assert.notEqual(
    capMeshes.primaryPerBodyCaps[0].material.userData.bodyCapColor,
    capMeshes.primaryPerBodyCaps[1].material.userData.bodyCapColor
  );

  // Align to arbitrary oblique face normal
  const faceNormal = new THREE.Vector3(1, 1, 0).normalize();
  const hitPt = new THREE.Vector3(2, 2, 0);
  const aligned = sec.alignToFace(faceNormal, hitPt);
  assert.ok(aligned);
  const plane = sec.getPlanes().primaryPlane;
  assert.ok(Math.abs(plane.distanceToPoint(hitPt)) < 1e-4, 'Aligned plane must pass through hitPoint');
  assert.ok(Math.abs(Math.abs(plane.normal.dot(faceNormal)) - 1) < 1e-4, 'Aligned plane normal must be parallel to faceNormal');

  sec.dispose();
});

test('T12-5: explodedView Z-up floor anchor at minZ, setAnchorBody override & togglePlayExplode', async () => {
  const { createCadStore } = await loadCadStore();
  const { createExplodedView } = await loadExploded();

  const store = createCadStore();
  store.set('effectiveUpAxis', 'Z', { silent: true });

  const baseMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 4));
  baseMesh.position.set(0, 0, 2); // Z span [0..4]
  const topMesh = new THREE.Mesh(new THREE.BoxGeometry(8, 8, 6));
  topMesh.position.set(0, 0, 7); // Z span [4..10]

  const bodies = [
    { id: 'base', name: 'BasePlate', mesh: baseMesh, data: { volumeMm3: 1600 } },
    { id: 'top', name: 'TopCap', mesh: topMesh, data: { volumeMm3: 384 } }
  ];

  const ex = createExplodedView({
    store,
    getModelBodies: () => bodies
  });

  assert.equal(ex.initExplodeVectors(), true);
  assert.equal(ex.getAnchorBodyId(), 'base', 'Grounded Z-up base at minZ=0 should be anchor');

  ex.setExplodeProgress(100, false);
  const topBox = new THREE.Box3().setFromObject(topMesh);
  assert.ok(topBox.min.z >= -1e-4, `Z-up exploded part must never clip below minZ=0, got ${topBox.min.z}`);
  assert.ok(topMesh.position.z > 7, 'TopCap should explode upward along +Z');
  assert.equal(baseMesh.position.z, 2, 'Anchor body must remain fixed');

  // Manual anchor override to 'top'
  ex.setAnchorBody('top');
  assert.equal(ex.getAnchorBodyId(), 'top');
  assert.equal(topMesh.position.z, 7, 'Manually anchored body must stay at homePosition');

  // Animated Play / Pause toggle
  assert.equal(ex.isPlaying(), false);
  assert.equal(ex.togglePlayExplode(true), true);
  assert.equal(ex.isPlaying(), true);
  assert.equal(ex.togglePlayExplode(false), false);
  assert.equal(ex.isPlaying(), false);

  ex.dispose();
});

(async () => {
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  [PASS] ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`  [FAIL] ${t.name}`);
      console.error(`         ${err.stack || err.message}`);
      failed++;
    }
  }
  console.log(`\n${passed}/${passed + failed} tests passed`);
  if (failed > 0) process.exit(1);
})();
