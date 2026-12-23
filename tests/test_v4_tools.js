/**
 * QuickLook CAD Studio v4 - Wave 2B Tools Test Suite
 * Tests measureEngine, cadAnalysisEngine, blueprintSvgEngine + blueprintWorker,
 * and modelExportEngine + exportWorker.
 *
 * Run: node tests/test_v4_tools.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const loadEsm = (relPath) => import(pathToFileURL(path.join(__dirname, '..', relPath)).href);

let passed = 0;
let failed = 0;
const pending = [];

function test(name, fn) {
  pending.push({ name, fn });
}

const near = (a, b, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `Expected ${a} ≈ ${b} (eps=${eps})`);

/**
 * Create a hollow rectangular tube (outer box with an inner through-hole along Z)
 * made of 4 watertight solid walls fused into a single closed manifold geometry,
 * OR a closed hollow square-ring mesh whose inner cavity spans [-innerHalf, +innerHalf] in X/Y.
 */
function createHollowRingGeometry(THREE, outerHalf = 10, innerHalf = 5, halfDepth = 5) {
  // Build a watertight square ring (8 outer + 8 inner vertices = 16 vertices, 32 triangles)
  const o = outerHalf;
  const i = innerHalf;
  const z = halfDepth;
  const verts = [
    // Front (+z) outer 0..3 (CCW looking from +z)
    -o, -o, z,   o, -o, z,   o,  o, z,  -o,  o, z,
    // Front (+z) inner 4..7
    -i, -i, z,   i, -i, z,   i,  i, z,  -i,  i, z,
    // Back (-z) outer 8..11
    -o, -o, -z,  o, -o, -z,  o,  o, -z, -o,  o, -z,
    // Back (-z) inner 12..15
    -i, -i, -z,  i, -i, -z,  i,  i, -z, -i,  i, -z
  ];

  const idx = [];
  const quad = (a, b, c, d) => { idx.push(a, b, c, a, c, d); };

  // Front face (+z normal): outer CCW -> inner
  quad(0, 1, 5, 4);
  quad(1, 2, 6, 5);
  quad(2, 3, 7, 6);
  quad(3, 0, 4, 7);

  // Back face (-z normal): reversed winding
  quad(8, 12, 13, 9);
  quad(9, 13, 14, 10);
  quad(10, 14, 15, 11);
  quad(11, 15, 12, 8);

  // Outer side walls (outward normals)
  quad(8, 9, 1, 0);   // -y
  quad(9, 10, 2, 1);  // +x
  quad(10, 11, 3, 2); // +y
  quad(11, 8, 0, 3);  // -x

  // Inner cavity walls (normals pointing INWARD toward cavity center)
  quad(4, 5, 13, 12); // +y (into cavity)
  quad(5, 6, 14, 13); // -x (into cavity)
  quad(6, 7, 15, 14); // -y (into cavity)
  quad(7, 4, 12, 15); // +x (into cavity)

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geom.setIndex(idx);
  geom.computeVertexNormals();
  return geom;
}

// =========================================================================
// 1. Measure Engine Tests
// =========================================================================
test('measureEngine: orthographic parallel-ray isPointOccluded casts along -camDir', async () => {
  const THREE = await import('three');
  const { createMeasureEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const modelGroup = new THREE.Group();
  const measureGroup = new THREE.Group();

  // Place a narrow occluder plate centered at x=40, y=0, z=10 (width 4 in X, 4 in Y, 2 in Z)
  const occluder = new THREE.Mesh(
    new THREE.BoxGeometry(4, 4, 2),
    new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  occluder.position.set(40, 0, 10);
  modelGroup.add(occluder);
  modelGroup.updateMatrixWorld(true);

  // Ortho camera at (0, 0, 100) looking along -Z.
  // A diverging ray from (0,0,100) to (40,0,0) passes through x=36 at z=10 -> MISSES occluder [38..42]!
  // A parallel ortho ray from (40,0,0) along -camDir = (0,0,+1) hits occluder at x=40, z=10!
  const orthoCam = new THREE.OrthographicCamera(-60, 60, 60, -60, 0.1, 500);
  orthoCam.position.set(0, 0, 100);
  orthoCam.lookAt(0, 0, 0);
  orthoCam.updateMatrixWorld(true);

  const engine = createMeasureEngine({ store, camera: orthoCam, modelGroup, measureGroup });

  assert.equal(engine.isPointOccluded(new THREE.Vector3(40, 0, 0)), true, 'Point behind off-center plate must be occluded in ortho');
  assert.equal(engine.isPointOccluded(new THREE.Vector3(40, 0, 20)), false, 'Point in front of plate must NOT be occluded in ortho');
  assert.equal(engine.isPointOccluded(new THREE.Vector3(20, 0, 0)), false, 'Unobstructed point must NOT be occluded');

  engine.dispose();
  occluder.geometry.dispose();
  occluder.material.dispose();
});

test('measureEngine: orthographic worldPerPx scaling in drawCADDimensionLine & drawCADCircleAnnotation', async () => {
  const THREE = await import('three');
  const { createMeasureEngine, computeWorldPerPixel } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const measureGroup = new THREE.Group();
  const orthoCam = new THREE.OrthographicCamera(-100, 100, 50, -50, 0.1, 500);
  orthoCam.zoom = 2.5;
  orthoCam.position.set(0, 0, 100);
  orthoCam.lookAt(0, 0, 0);
  orthoCam.updateMatrixWorld(true);

  // Expected: (50 - (-50)) / (2.5 * 800) = 100 / 2000 = 0.05
  near(computeWorldPerPixel(orthoCam, new THREE.Vector3(0, 0, 0), 800), 0.05, 1e-6);

  const fakeRenderer = { domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) } };
  const engine = createMeasureEngine({ store, camera: orthoCam, renderer: fakeRenderer, measureGroup });

  const dimRes = engine.drawCADDimensionLine(new THREE.Vector3(0, 0, 0), new THREE.Vector3(20, 0, 0), 20);
  near(dimRes.worldPerPx, 0.05, 1e-6);

  const circRes = engine.drawCADCircleAnnotation(new THREE.Vector3(0, 0, 0), 5, 10);
  near(circRes.worldPerPx, 0.05, 1e-6);

  engine.dispose();
});

test('measureEngine: dual-section plane awareness tests ALL active clipping planes', async () => {
  const THREE = await import('three');
  const { createMeasureEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const modelGroup = new THREE.Group();
  const box = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  modelGroup.add(box);
  modelGroup.updateMatrixWorld(true);

  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);

  // Primary plane keeps x >= 0; Secondary plane keeps y >= 0 (quarter-cut)
  const planePrimary = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  const planeSecondary = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  const engine = createMeasureEngine({
    store,
    camera: cam,
    modelGroup,
    getActiveSectionPlanes: () => [planePrimary, planeSecondary]
  });

  // Clipped by primary plane (x = -5, y = +5) -> treated as occluded/clipped
  assert.equal(engine.isPointOccluded(new THREE.Vector3(-5, 5, 15)), true, 'Point clipped by primary plane must be occluded');
  // Clipped ONLY by secondary plane (x = +5, y = -5) -> MUST ALSO be occluded!
  assert.equal(engine.isPointOccluded(new THREE.Vector3(5, -5, 15)), true, 'Point clipped by secondary plane must be occluded');
  // Kept by both planes (x = +5, y = +5, in front of box at z = 15) -> NOT occluded
  assert.equal(engine.isPointOccluded(new THREE.Vector3(5, 5, 15)), false, 'Unclipped point in front must NOT be occluded');

  engine.dispose();
  box.geometry.dispose();
  box.material.dispose();
});

test('measureEngine: clearModel() / resetAll() cleans pinnedMeasureGroup, DOM badges, and boundingEnvelopeGroup', async () => {
  const THREE = await import('three');
  const { createMeasureEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  // Minimal DOM mock for .measure-pin-badge tracking
  const badges = [];
  const fakeContainer = {
    appendChild(el) { el.parentNode = this; badges.push(el); return el; },
    removeChild(el) {
      const idx = badges.indexOf(el);
      if (idx !== -1) badges.splice(idx, 1);
      el.parentNode = null;
      return el;
    }
  };
  const origDoc = globalThis.document;
  globalThis.document = {
    getElementById(id) { return id === 'canvas-container' ? fakeContainer : null; },
    createElement(tag) {
      return {
        tagName: tag,
        className: '',
        style: {},
        attrs: {},
        innerText: '',
        setAttribute(k, v) { this.attrs[k] = v; },
        getAttribute(k) { return this.attrs[k]; },
        parentNode: null
      };
    },
    querySelectorAll(sel) { return sel === '.measure-pin-badge' ? badges.slice() : []; }
  };

  try {
    const store = createCadStore();
    const modelGroup = new THREE.Group();
    const measureGroup = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30), new THREE.MeshStandardMaterial());
    modelGroup.add(mesh);

    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 500);
    cam.position.set(0, 0, 100);
    cam.lookAt(0, 0, 0);

    const engine = createMeasureEngine({ store, camera: cam, modelGroup, measureGroup });

    // Create pin + bounding envelope + public 3-point angle & arc tools
    const pin = engine.pinMeasurement({
      title: 'Test Length',
      distanceMm: 25,
      points: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(25, 0, 0)]
    });
    assert.ok(pin);
    assert.equal(engine.getPinnedMeasurements().length, 1);
    assert.equal(badges.length, 1, 'DOM badge created');
    assert.ok(engine.getPinnedMeasureGroup(), 'pinnedMeasureGroup exists');

    const env = engine.toggleBoundingEnvelope(true);
    assert.equal(env.active, true);
    assert.ok(engine.getBoundingEnvelopeGroup(), 'boundingEnvelopeGroup exists');

    // Also verify public 3-point angle and partial arc radius APIs directly
    const ang = engine.measureThreePointAngle([10, 0, 0], [0, 0, 0], [0, 10, 0]);
    near(ang.angleDeg, 90, 1e-4);
    const arc = engine.measureThreePointArc([10, 0, 0], [0, 10, 0], [-10, 0, 0]);
    near(arc.radiusMm, 10, 1e-4);

    // clearModel() must completely wipe pinnedMeasureGroup, DOM badges, and boundingEnvelopeGroup
    engine.clearModel();
    assert.equal(engine.getPinnedMeasurements().length, 0);
    assert.equal(engine.getPinnedMeasureGroup(), null, 'pinnedMeasureGroup cleared');
    assert.equal(badges.length, 0, 'All DOM .measure-pin-badge overlays removed');
    assert.equal(engine.getBoundingEnvelopeGroup(), null, 'boundingEnvelopeGroup cleared');
    assert.equal(engine.isBoundingEnvelopeActive(), false);

    engine.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  } finally {
    globalThis.document = origDoc;
  }
});

test('measureEngine: zero #38bdf8 cyan and zero raw OS emojis in source', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'tools', 'measureEngine.js'), 'utf8');
  assert.equal(/38bdf8/i.test(src), false, 'Found forbidden #38bdf8 / 0x38bdf8 cyan');
  assert.equal(/56,\s*189,\s*248/.test(src), false, 'Found forbidden rgba(56, 189, 248) cyan');
  assert.equal(src.includes('0xF97316') && src.includes('#F97316'), true, 'Engineering Orange accent present');
  // Detect raw OS emojis (Extended Pictographic range)
  const emojiRegex = /\p{Extended_Pictographic}/u;
  assert.equal(emojiRegex.test(src), false, 'Found raw OS emoji in measureEngine.js');
});

// =========================================================================
// 2. CAD Analysis Engine Tests
// =========================================================================
test('cadAnalysisEngine: Draft & Overhang shaders include clipping chunks and clipping:true + activeCollisionMat planes', async () => {
  const THREE = await import('three');
  const {
    createCadAnalysisEngine,
    DRAFT_VERTEX_SHADER,
    DRAFT_FRAGMENT_SHADER,
    OVERHANG_VERTEX_SHADER,
    OVERHANG_FRAGMENT_SHADER
  } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  for (const vs of [DRAFT_VERTEX_SHADER, OVERHANG_VERTEX_SHADER]) {
    assert.ok(vs.includes('#include <clipping_planes_pars_vertex>'));
    assert.ok(vs.includes('#include <clipping_planes_vertex>'));
  }
  for (const fsSrc of [DRAFT_FRAGMENT_SHADER, OVERHANG_FRAGMENT_SHADER]) {
    assert.ok(fsSrc.includes('#include <clipping_planes_pars_fragment>'));
    assert.ok(fsSrc.includes('#include <clipping_planes_fragment>'));
  }

  const store = createCadStore();
  const scene = new THREE.Scene();
  const modelGroup = new THREE.Group();
  const m1 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const m2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  m2.position.set(5, 0, 0); // genuine overlap with m1
  modelGroup.add(m1, m2);
  scene.add(modelGroup);

  const activePlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const engine = createCadAnalysisEngine({
    store,
    scene,
    modelGroup,
    modelBodies: [
      { id: 0, name: 'PartA', mesh: m1 },
      { id: 1, name: 'PartB', mesh: m2 }
    ],
    getActiveSectionPlanes: () => [activePlane]
  });

  engine.toggleDraftAngleHeatmap(true, 'Z');
  const draftMat = engine.getActiveDraftMaterial();
  assert.ok(draftMat);
  assert.equal(draftMat.clipping, true);
  assert.deepEqual(draftMat.clippingPlanes, [activePlane]);
  engine.toggleDraftAngleHeatmap(false);

  engine.toggleOverhangHeatmap(true);
  const ovMat = engine.getActiveOverhangMaterial();
  assert.ok(ovMat);
  assert.equal(ovMat.clipping, true);
  assert.deepEqual(ovMat.clippingPlanes, [activePlane]);
  engine.toggleOverhangHeatmap(false);

  const collisions = engine.checkAssemblyInterferences();
  assert.equal(collisions.length, 1);
  const colMat = engine.getActiveCollisionMaterial();
  assert.ok(colMat);
  assert.deepEqual(colMat.clippingPlanes, [activePlane]);

  engine.dispose();
  m1.geometry.dispose(); m1.material.dispose();
  m2.geometry.dispose(); m2.material.dispose();
});

test('cadAnalysisEngine: hollow/concave flush-mate has ZERO false collision, genuine penetration detected', async () => {
  const THREE = await import('three');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const scene = new THREE.Scene();

  // Hollow square ring: outer [-10..10], inner cavity [-5..5], z [-5..5]
  const ringMesh = new THREE.Mesh(createHollowRingGeometry(THREE, 10, 5, 5), new THREE.MeshStandardMaterial());
  // Exact flush-mating square peg: [-5..5] x [-5..5] x [-5..5]
  // With old bbox-center shrinking, shrinking ring toward (0,0,0) pulled its inner wall into the peg -> FALSE POSITIVE!
  // With local surface-normal erosion, inner wall erodes OUTWARD (into ring solid) and peg erodes INWARD -> ZERO false positive!
  const flushPeg = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());

  const engine = createCadAnalysisEngine({
    store,
    scene,
    modelBodies: [
      { id: 0, name: 'HollowRing', mesh: ringMesh },
      { id: 1, name: 'FlushPeg', mesh: flushPeg }
    ]
  });

  const flushResult = engine.checkAssemblyInterferences();
  assert.equal(flushResult.length, 0, 'Hollow ring + flush inner peg must NOT report false collision');

  // Now expand peg by 0.2 mm so it genuinely penetrates the ring's inner wall by 0.1 mm on each side
  const oversizedPeg = new THREE.Mesh(new THREE.BoxGeometry(10.2, 10.2, 10), new THREE.MeshStandardMaterial());
  const penResult = engine.checkAssemblyInterferences([
    { id: 0, name: 'HollowRing', mesh: ringMesh },
    { id: 1, name: 'OversizedPeg', mesh: oversizedPeg }
  ]);
  assert.equal(penResult.length, 1, 'Genuine 0.1 mm interference into hollow ring MUST be detected');

  engine.dispose();
  ringMesh.geometry.dispose(); ringMesh.material.dispose();
  flushPeg.geometry.dispose(); flushPeg.material.dispose();
  oversizedPeg.geometry.dispose(); oversizedPeg.material.dispose();
});

test('cadAnalysisEngine: 90-bin overhang histogram updates slider in O(1) without rebuilding', async () => {
  const THREE = await import('three');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const modelGroup = new THREE.Group();
  // Elevated cube sitting above a base pad so its bottom face (90 deg overhang) is above minBedCoord
  const base = new THREE.Mesh(new THREE.BoxGeometry(4, 2, 4), new THREE.MeshStandardMaterial());
  base.position.set(0, 1, 0);
  const overhangBox = new THREE.Mesh(new THREE.BoxGeometry(20, 4, 20), new THREE.MeshStandardMaterial());
  overhangBox.position.set(0, 6, 0);
  modelGroup.add(base, overhangBox);

  const engine = createCadAnalysisEngine({ store, modelGroup });
  const stats45 = engine.toggleOverhangHeatmap(true);
  assert.ok(stats45.overhangTriangles > 0, 'Elevated bottom face detected as overhang');
  assert.equal(engine.getOverhangHistogramBuildCount(), 1, 'Histogram built once');
  const hist = engine.getOverhangHistogram();
  assert.equal(hist.triBins.length, 90, 'Histogram has exactly 90 degree bins');

  // Dragging threshold slider 5 times must NOT rebuild the histogram
  for (const deg of [20, 35, 50, 60, 75]) {
    const s = engine.setOverhangThreshold(deg);
    assert.equal(s.thresholdDeg, deg);
  }
  assert.equal(engine.getOverhangHistogramBuildCount(), 1, 'Slider updates are O(1) with zero histogram rebuilds');

  engine.dispose();
  base.geometry.dispose(); base.material.dispose();
  overhangBox.geometry.dispose(); overhangBox.material.dispose();
});

test('cadAnalysisEngine: cached local CoM updates on Exploded View without re-integrating triangles', async () => {
  const THREE = await import('three');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const m1 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const m2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  m1.position.set(0, 0, 0);
  m2.position.set(20, 0, 0);

  const engine = createCadAnalysisEngine({
    store,
    modelBodies: [
      { id: 0, name: 'A', mesh: m1 },
      { id: 1, name: 'B', mesh: m2 }
    ]
  });

  const c1 = engine.computeCenterOfMass();
  near(c1.x, 10, 1e-4);
  assert.equal(engine.getComCacheStats().integrations, 2);

  // Simulate Exploded View moving m2 to x = 60
  m2.position.set(60, 0, 0);
  const c2 = engine.computeCenterOfMass();
  near(c2.x, 30, 1e-4);
  assert.equal(engine.getComCacheStats().integrations, 2, 'Zero triangle re-integration on explode tick');
  assert.equal(engine.getComCacheStats().cacheHits, 2, 'Both bodies served from local mass cache');

  engine.dispose();
  m1.geometry.dispose(); m1.material.dispose();
  m2.geometry.dispose(); m2.material.dispose();
});

test('cadAnalysisEngine: analyzeManifoldEdges uses Float64 collision-free meshTopology.js keys at large coords', async () => {
  const THREE = await import('three');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  // Place watertight cube at coordinates > 2.5e5 mm (exceeds 32-bit quantized int at 1e4/mm!)
  const geom = new THREE.BoxGeometry(10, 10, 10);
  geom.translate(300000, -300000, 300000);
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
  const group = new THREE.Group();
  group.add(mesh);

  const engine = createCadAnalysisEngine({ store, modelGroup: group });
  const stats = engine.analyzeManifoldEdges(group, false);
  assert.equal(stats.isWatertight, true);
  assert.equal(stats.isManifold, true);
  assert.equal(stats.boundaryEdges, 0);
  assert.equal(stats.nonManifoldEdges, 0);

  engine.dispose();
  geom.dispose();
  mesh.material.dispose();
});

// =========================================================================
// 3. Blueprint SVG Engine & Worker Tests
// =========================================================================
test('blueprintSvgEngine & blueprintWorker: shared blueprintCore integration, section clipping & BVH caching', async () => {
  const THREE = await import('three');
  const { createBlueprintSvgEngine, TITLE_BLOCK_VERSION } = await loadEsm('src/web/tools/index.js');
  const {
    handleBlueprintMessage,
    clearBlueprintWorkerCache,
    getBlueprintWorkerCacheStats
  } = await loadEsm('src/web/workers/blueprintWorker.js');
  const { createCadStore, APP_CURRENT_VERSION } = await loadEsm('src/web/core/cadStore.js');

  const expectedVer = APP_CURRENT_VERSION.replace(/^(v?\d+\.\d+).*$/, '$1');
  assert.equal(TITLE_BLOCK_VERSION, expectedVer);

  const store = createCadStore();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(40, 20, 10), new THREE.MeshStandardMaterial());
  mesh.updateMatrixWorld(true);

  const sectionPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  const bpEngine = createBlueprintSvgEngine({
    store,
    modelBodies: [{ id: 0, name: 'Bracket<>&"', mesh }],
    getActiveSectionPlanes: () => [sectionPlane]
  });

  const svg = bpEngine.generateBlueprintSvg({ projection: 'first', showHiddenLines: true });
  assert.ok(svg && svg.startsWith('<?xml'));
  assert.ok(svg.includes(expectedVer), `Title block includes ${expectedVer}`);
  assert.ok(!svg.includes('REV 3.0'), 'Legacy REV 3.0 removed');
  assert.ok(svg.includes('data-section="true"'), 'Active section plane propagated');
  assert.ok(svg.includes('Bracket&lt;&gt;&amp;&quot;'), 'Part name XML-escaped');
  // Exact ISO 128-30 truncated-cone trapezoid (4 points, NOT legacy 3-point triangle)
  assert.ok(svg.includes('polygon points="2,7.5 14,10.5 14,17.5 2,20.5"'));

  // Test blueprintWorker BVH caching across repeated requests for same modelKey
  clearBlueprintWorkerCache();
  const posArr = new Float32Array(mesh.geometry.attributes.position.array);
  const idxArr = new Uint32Array(mesh.geometry.index.array);
  const matArr = Array.from(mesh.matrixWorld.elements);

  const res1 = handleBlueprintMessage({
    type: 'GENERATE_BLUEPRINT',
    id: 1,
    payload: {
      modelKey: 'model-key-A',
      bodies: [{ positions: posArr, indices: idxArr, matrixWorld: matArr }],
      meta: { projection: 'first', partName: 'CachedPart' }
    }
  });
  assert.equal(res1.ok, true);
  assert.ok(res1.svg && res1.svg.includes(expectedVer));
  const st1 = getBlueprintWorkerCacheStats();
  assert.equal(st1.bvhBuildCount, 1);

  // Second request with same modelKey & no geometry re-upload hits cached BVH
  const res2 = handleBlueprintMessage({
    type: 'GENERATE_BLUEPRINT',
    id: 2,
    payload: {
      modelKey: 'model-key-A',
      bodyMatrices: [matArr],
      meta: { projection: 'third', partName: 'CachedPart' }
    }
  });
  assert.equal(res2.ok, true);
  assert.ok(res2.svg && res2.svg.includes('projection-symbol-third'));
  const st2 = getBlueprintWorkerCacheStats();
  assert.equal(st2.bvhBuildCount, 1, 'BVH was NOT rebuilt on cache hit');
  assert.equal(st2.bvhCacheHitCount, 1, 'Cache hit recorded');

  clearBlueprintWorkerCache();
  bpEngine.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

// =========================================================================
// 4. Model Export Engine & Export Worker Tests
// =========================================================================
test('modelExportEngine: clean-material cloning strips ghost/draft/overhang shaders & exports .stl/.obj/.glb', async () => {
  const THREE = await import('three');
  const {
    createModelExportEngine,
    createCadAnalysisEngine,
    cloneCleanMaterial
  } = await loadEsm('src/web/tools/index.js');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');

  const store = createCadStore();
  const modelGroup = new THREE.Group();
  modelGroup.name = 'TestAssembly';

  const origMat = new THREE.MeshStandardMaterial({ color: 0x2266aa, metalness: 0.7, roughness: 0.3 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 10, 5), origMat);
  mesh.name = 'MainBlock';
  modelGroup.add(mesh);

  // Activate Draft Angle ShaderMaterial override on mesh
  const analysis = createCadAnalysisEngine({ store, modelGroup, modelBodies: [{ id: 0, name: 'MainBlock', mesh }] });
  analysis.toggleDraftAngleHeatmap(true, 'Z');
  assert.equal(mesh.material.isShaderMaterial, true, 'Draft shader currently active on mesh');

  // Clone clean material via analysis.getOriginalMaterial -> must recover clean PBR color, NOT ShaderMaterial!
  const cleaned = cloneCleanMaterial(mesh, analysis.getOriginalMaterial);
  assert.equal(cleaned.isMeshStandardMaterial, true);
  assert.equal(cleaned.isShaderMaterial, undefined);
  assert.equal(cleaned.color.getHex(), 0x2266aa);
  assert.equal(cleaned.clippingPlanes.length, 0);
  cleaned.dispose();

  // Also test exporting .stl, .obj, and .glb while draft shader is STILL active on mesh
  const exporter = createModelExportEngine({
    getOriginalMaterial: analysis.getOriginalMaterial
  });

  const stl = await exporter.serializeModel('stl', modelGroup);
  assert.equal(stl.format, 'stl');
  assert.ok(stl.byteLength >= 84 + 12 * 50, 'Binary STL header + 12 triangles');

  const obj = await exporter.serializeModel('obj', modelGroup);
  assert.equal(obj.format, 'obj');
  const objText = Buffer.from(obj.buffer).toString('utf8');
  assert.ok(objText.includes('v ') && objText.includes('f '), 'Valid Wavefront OBJ');

  const glb = await exporter.serializeModel('glb', modelGroup);
  assert.equal(glb.format, 'glb');
  assert.ok(glb.byteLength > 100);
  // Check glTF binary magic header "glTF" (0x46546C67)
  const magic = new DataView(glb.buffer).getUint32(0, true);
  assert.equal(magic, 0x46546C67, 'Valid GLB magic header');

  // Verify embedded GLB JSON chunk contains our clean PBR baseColorFactor (blueish 0x2266aa), NOT shader/ghost
  const jsonChunkLen = new DataView(glb.buffer).getUint32(12, true);
  const jsonStr = Buffer.from(glb.buffer, 20, jsonChunkLen).toString('utf8');
  const gltfJson = JSON.parse(jsonStr);
  assert.ok(Array.isArray(gltfJson.materials) && gltfJson.materials.length === 1);
  const pbr = gltfJson.materials[0].pbrMetallicRoughness;
  near(pbr.metallicFactor, 0.7, 1e-3);
  near(pbr.roughnessFactor, 0.3, 1e-3);
  assert.ok(pbr.baseColorFactor[2] > pbr.baseColorFactor[0], 'Original blue baseColor preserved in GLB');

  analysis.dispose();
  exporter.dispose();
  mesh.geometry.dispose();
  origMat.dispose();
});

test('measureEngine: live 3D hover snapIndicator, hoverEdgeMesh, updateRubberband & dimension group attachment', async () => {
  const THREE = await import('three');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');
  const { createMeasureEngine } = await loadEsm('src/web/tools/measureEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.1, 500);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const boxGeom = new THREE.BoxGeometry(10, 10, 10);
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x8899aa });
  const boxMesh = new THREE.Mesh(boxGeom, boxMat);
  const modelGroup = new THREE.Group();
  modelGroup.add(boxMesh);
  scene.add(modelGroup);

  const edgeFeatures = [
    {
      type: 'line',
      start: [0, 0, 5],
      end: [10, 0, 5],
      points: [0, 0, 5, 10, 0, 5],
      mesh: boxMesh
    }
  ];

  const listeners = new Map();
  const canvasEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
    }
  };
  const renderer = { domElement: canvasEl };
  let renderCount = 0;

  const me = createMeasureEngine({
    store,
    getScene: () => scene,
    getCamera: () => cam,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    getModelEdgeFeatures: () => edgeFeatures,
    requestRender: () => { renderCount++; }
  });

  me.toggleMeasureMode(true);
  // Project midpoint (5, 0, 5) to screen coordinates in 800x600
  const proj = new THREE.Vector3(5, 0, 5).project(cam);
  const clientX = (proj.x * 0.5 + 0.5) * 800;
  const clientY = (-proj.y * 0.5 + 0.5) * 600;

  canvasEl.dispatchEvent({ type: 'pointermove', clientX, clientY });

  const snapInd = me._getSnapIndicator();
  const hoverEdge = me._getHoverEdgeMesh();
  assert.ok(snapInd, 'snapIndicator must be created');
  assert.equal(snapInd.visible, true, 'snapIndicator must be visible on hover');
  assert.equal(snapInd.renderOrder, 1000, 'snapIndicator renderOrder must be 1000');
  assert.ok(snapInd.parent && snapInd.parent.parent === scene, 'snapIndicator must attach to measureGroup in scene');
  assert.ok(hoverEdge, 'hoverEdgeMesh must be created');
  assert.equal(hoverEdge.visible, true, 'hoverEdgeMesh must be visible when hovering edge feature');
  assert.equal(hoverEdge.renderOrder, 999, 'hoverEdgeMesh renderOrder must be 999');
  assert.ok(renderCount > 0, 'hover visual update must request render');

  // Click 1st point, then move to 2nd point to verify rubberband
  canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX, clientY });
  canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX, clientY });
  const proj2 = new THREE.Vector3(0, 0, 5).project(cam);
  canvasEl.dispatchEvent({
    type: 'pointermove',
    clientX: (proj2.x * 0.5 + 0.5) * 800,
    clientY: (-proj2.y * 0.5 + 0.5) * 600
  });
  const mg = snapInd.parent;
  const rubberband = mg.children.find((c) => c.name === 'rubberband');
  assert.ok(rubberband && rubberband.visible === true, 'rubberband must be visible after 1st click hover');

  const rendersBeforeDim = renderCount;
  const dimRes = me.drawCADDimensionLine(new THREE.Vector3(0, 0, 5), new THREE.Vector3(5, 0, 5), 5);
  assert.ok(dimRes && dimRes.dimLines && dimRes.dimLines.parent === mg, 'drawCADDimensionLine must attach to measureGroup');
  assert.ok(renderCount > rendersBeforeDim, 'drawCADDimensionLine must request render');

  me.toggleMeasureMode(false);
  assert.equal(snapInd.visible, false, 'snapIndicator must hide when measure closes');
  assert.equal(hoverEdge.visible, false, 'hoverEdgeMesh must hide when measure closes');
  assert.equal(rubberband.visible, false, 'rubberband must hide when measure closes');

  me.dispose();
  boxGeom.dispose();
  boxMat.dispose();
});

test('cadAnalysisEngine: bindCanvasListeners(<4px click) invokes handleFacePick, sets pull direction, arrow & draft heatmap', async () => {
  const THREE = await import('three');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/cadAnalysisEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 500);
  cam.position.set(0, 0, 50);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const boxGeom = new THREE.BoxGeometry(10, 10, 10);
  const boxMat = new THREE.MeshStandardMaterial({ color: 0x8899aa });
  const boxMesh = new THREE.Mesh(boxGeom, boxMat);
  boxMesh.updateMatrixWorld(true);
  const modelGroup = new THREE.Group();
  modelGroup.add(boxMesh);
  scene.add(modelGroup);

  const listeners = new Map();
  const canvasEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
    }
  };

  let renderCount = 0;
  const analysis = createCadAnalysisEngine({
    store,
    getScene: () => scene,
    getCamera: () => cam,
    getModelGroup: () => modelGroup,
    requestRender: () => { renderCount++; }
  });

  assert.equal(analysis.bindCanvasListeners(canvasEl), true);
  assert.equal(analysis.bindCanvasListeners(canvasEl), true, 'bindCanvasListeners must be idempotent');

  analysis.startFacePicking();
  assert.equal(analysis.isPickingFace(), true);

  // Drag >= 4px should NOT pick
  canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 400, clientY: 300 });
  canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX: 410, clientY: 300 });
  assert.equal(analysis.isPickingFace(), true, 'Drag >= 4px must not trigger face pick');

  // Click (<4px) at center of canvas hits +Z face
  canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 400, clientY: 300 });
  canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX: 401, clientY: 301 });

  assert.equal(analysis.isPickingFace(), false, 'Face picking must stop after valid face click');
  assert.equal(analysis.isDraftActive(), true, 'Draft heatmap must activate after face pick');
  assert.ok(analysis.getCurrentPullVector().z > 0.9, 'Pull vector must match +Z face normal');
  assert.ok(scene.children.some((c) => c instanceof THREE.ArrowHelper), '3D pull arrow must be added to scene');
  assert.ok(renderCount > 0, 'Face pick must request render');

  analysis.dispose();
  boxGeom.dispose();
  boxMat.dispose();
});

test('measureEngine: initMeasureEngine unbinds #canvas-container when rebinding <canvas> (no double-click) & hooks controls', async () => {
  const THREE = await import('three');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');
  const { createMeasureEngine } = await loadEsm('src/web/tools/measureEngine.js');

  function makeEventTarget() {
    const listeners = new Map();
    return {
      style: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type) || [];
        listeners.set(type, list.filter((f) => f !== fn));
      },
      listenerCount(type) {
        return (listeners.get(type) || []).length;
      },
      dispatch(ev) {
        for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev);
      }
    };
  }

  const containerEl = makeEventTarget();
  const canvasEl = makeEventTarget();
  const badges = [];
  containerEl.appendChild = (el) => { el.parentNode = containerEl; badges.push(el); return el; };
  containerEl.removeChild = (el) => {
    const idx = badges.indexOf(el);
    if (idx !== -1) badges.splice(idx, 1);
    el.parentNode = null;
    return el;
  };

  // Bubble pointer events from canvasEl -> containerEl just like real DOM!
  const dispatchBubbled = (ev) => {
    canvasEl.dispatch(ev);
    containerEl.dispatch(ev);
  };

  const origDoc = globalThis.document;
  const domMock = {
    'canvas-container': containerEl,
    'measure-tooltip': { style: {}, textContent: '', offsetWidth: 140, offsetHeight: 28 },
    'measure-card': { style: {} },
    'measure-card-title': { innerText: '' },
    'measure-dist': { innerText: '' },
    'measure-deltas': { innerHTML: '', innerText: '' },
    'measure-extra': { style: {}, innerHTML: '' },
    'measure-angle': { style: {} },
    'measure-pins-list': { innerHTML: '', querySelectorAll: () => [] },
    'btn-measure': { classList: { add() {}, remove() {}, toggle() {} } }
  };
  globalThis.document = {
    documentElement: { getAttribute: () => 'dark' },
    getElementById: (id) => domMock[id] || null,
    createElement: (tag) => ({
      tagName: tag, className: '', style: {}, attrs: {}, innerText: '', textContent: '',
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener() {},
      parentNode: null
    }),
    querySelectorAll: (sel) => (sel === '.measure-pin-badge' ? badges.slice() : [])
  };

  try {
    const store = createCadStore();
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 1000);
    cam.position.set(0, 0, 100);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);

    const modelGroup = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
    mesh.updateMatrixWorld(true);
    modelGroup.add(mesh);
    scene.add(modelGroup);

    const edgeFeatures = [{
      type: 'line',
      start: [-10, -10, 10],
      end: [10, -10, 10],
      points: [-10, -10, 10, 10, -10, 10],
      mesh
    }];

    // Phase 1 (main.js:244): renderer & controls do NOT exist yet!
    let renderer = null;
    let controls = null;
    const ctrlListeners = [];

    const me = createMeasureEngine({
      store,
      getScene: () => scene,
      getCamera: () => cam,
      getRenderer: () => renderer,
      getControls: () => controls,
      getModelGroup: () => modelGroup,
      getModelEdgeFeatures: () => edgeFeatures
    });

    // Phase 2 (main.js:617-620): renderer & controls created, then initMeasureEngine() called!
    renderer = { domElement: canvasEl };
    controls = {
      addEventListener(type, fn) { if (type === 'change') ctrlListeners.push(fn); },
      removeEventListener(type, fn) {
        const i = ctrlListeners.indexOf(fn);
        if (i !== -1) ctrlListeners.splice(i, 1);
      }
    };
    me.initMeasureEngine();

    assert.equal(containerEl.listenerCount('pointerup'), 0, '#canvas-container pointer listeners MUST be unbound when binding <canvas>');
    assert.equal(canvasEl.listenerCount('pointerup'), 1, '<canvas> must have exactly 1 pointerup listener');
    assert.equal(ctrlListeners.length, 1, 'controls change listener must hook in initMeasureEngine after initViewport');

    me.toggleMeasureMode(true);
    const projMid = new THREE.Vector3(0, -10, 10).project(cam);
    const cx = (projMid.x * 0.5 + 0.5) * 800;
    const cy = (-projMid.y * 0.5 + 0.5) * 600;

    // Dispatch SINGLE bubbled click -> must fire handleUnifiedClick ONCE (selectedCadEntities.length === 1, NOT 0!)
    dispatchBubbled({ type: 'pointerdown', button: 0, clientX: cx, clientY: cy });
    dispatchBubbled({ type: 'pointerup', button: 0, clientX: cx, clientY: cy });

    assert.equal(store.get('selectedCadEntities').length, 1, 'Single click must stay at 1st selection (NOT double-fire into self-to-self!)');
    assert.equal(domMock['measure-card-title'].innerText, 'Straight Edge');

    // Pin it and test controls 'change' tracks camera orbit smoothly on clickable badge
    const pin = me.pinMeasurement();
    assert.ok(pin && pin.badgeEl);
    assert.equal(pin.badgeEl.style.pointerEvents, 'auto', 'Pinned badge must be clickable');
    const prevLeft = pin.badgeEl.style.left;
    cam.position.set(30, 0, 100);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    ctrlListeners.forEach((fn) => fn());
    assert.notEqual(pin.badgeEl.style.left, prevLeft, 'Badge screen position must update on controls change');

    me.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  } finally {
    globalThis.document = origDoc;
  }
});

test('measureEngine: color-coded snaps, clamped tooltip + live readout, triad legs, planar normal & 10mm/2000mm scales', async () => {
  const THREE = await import('three');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');
  const { createMeasureEngine, computeWorldPerPixel } = await loadEsm('src/web/tools/measureEngine.js');

  const listeners = new Map();
  const canvasEl = {
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      for (const fn of (listeners.get(ev.type) || [])) fn(ev);
    }
  };
  const tooltipEl = { style: {}, textContent: '', offsetWidth: 200, offsetHeight: 30 };
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  globalThis.window = Object.assign({}, origWin, { innerWidth: 800, innerHeight: 600 });
  globalThis.document = {
    documentElement: { getAttribute: () => 'light' },
    getElementById: (id) => (id === 'measure-tooltip' ? tooltipEl : null),
    createElement: (tag) => ({ tagName: tag, style: {}, className: '', setAttribute() {}, addEventListener() {} }),
    querySelectorAll: () => []
  };

  try {
    for (const scaleSize of [10, 2000]) {
      for (const useOrtho of [true, false]) {
        const store = createCadStore();
        store.set('theme', 'light');
        const scene = new THREE.Scene();
        const cam = useOrtho
          ? new THREE.OrthographicCamera(-scaleSize, scaleSize, scaleSize, -scaleSize, 0.1, scaleSize * 10)
          : new THREE.PerspectiveCamera(45, 800 / 600, 0.1, scaleSize * 20);
        cam.position.set(0, 0, scaleSize * 3);
        cam.lookAt(0, 0, 0);
        cam.updateMatrixWorld(true);
        cam.updateProjectionMatrix();

        const box = new THREE.Mesh(
          new THREE.BoxGeometry(scaleSize, scaleSize, scaleSize),
          new THREE.MeshStandardMaterial()
        );
        box.updateMatrixWorld(true);
        const modelGroup = new THREE.Group();
        modelGroup.add(box);
        scene.add(modelGroup);

        const half = scaleSize * 0.5;
        const edgeFeatures = [
          { type: 'line', start: [-half, -half, half], end: [half, -half, half], points: [-half, -half, half, half, -half, half], mesh: box },
          { type: 'circle', center: [0, 0, half], normal: [0, 0, 1], radius: scaleSize * 0.15, diameter: scaleSize * 0.3, isHole: true, mesh: box }
        ];

        const me = createMeasureEngine({
          store,
          getScene: () => scene,
          getCamera: () => cam,
          getRenderer: () => ({ domElement: canvasEl }),
          getModelGroup: () => modelGroup,
          getModelEdgeFeatures: () => edgeFeatures
        });
        me.indexModelVertices();
        me.toggleMeasureMode(true);

        const toScreen = (v) => {
          const p = v.clone().project(cam);
          return { x: (p.x * 0.5 + 0.5) * 800, y: (-p.y * 0.5 + 0.5) * 600 };
        };

        // 1. Corner hover -> Orange (#F97316) + tooltip 'Corner'
        const sCorner = toScreen(new THREE.Vector3(-half, -half, half));
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sCorner.x, clientY: sCorner.y });
        const snapInd = me._getSnapIndicator();
        assert.equal(snapInd.visible, true);
        assert.equal(snapInd.userData.coreMesh.material.color.getHex(), 0xF97316, `Corner must be orange at ${scaleSize}mm`);
        assert.equal(tooltipEl.textContent, 'Corner');
        assert.equal(tooltipEl.style.background, '#F8FAFC', 'Light theme tooltip must have high contrast');

        // 2. Midpoint hover -> Emerald (#34D399) + tooltip 'Midpoint'
        const sMid = toScreen(new THREE.Vector3(0, -half, half));
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sMid.x, clientY: sMid.y });
        assert.equal(snapInd.userData.coreMesh.material.color.getHex(), 0x34d399, `Midpoint must be emerald at ${scaleSize}mm`);
        assert.equal(tooltipEl.textContent, 'Midpoint');

        // 3. Hole center hover -> Amber (#F59E0B) + crosshair + highlighted rim ring
        const sHole = toScreen(new THREE.Vector3(0, 0, half));
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sHole.x, clientY: sHole.y });
        assert.equal(snapInd.userData.coreMesh.material.color.getHex(), 0xf59e0b, `Hole must be amber at ${scaleSize}mm`);
        assert.equal(snapInd.userData.crosshairMesh.visible, true);
        assert.equal(me._getHoverEdgeMesh().visible, true);

        // 4. Planar surface hover -> normal tick visible + tooltip clamped inside viewport near bottom-right
        const sSurf = toScreen(new THREE.Vector3(half * 0.5, half * 0.5, half));
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sSurf.x, clientY: sSurf.y });
        assert.equal(snapInd.userData.normalTickLine.visible, true, 'Planar face hover must show normal tick');
        assert.equal(tooltipEl.textContent, 'Planar Face');

        // Verify tooltip clamping near bottom-right edge (795, 595)
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sCorner.x, clientY: sCorner.y });
        assert.ok(parseInt(tooltipEl.style.left, 10) >= 10 && parseInt(tooltipEl.style.left, 10) <= 800 - 200);

        // 5. Click 1 -> move -> live rubberband & delta readout -> Click 2 -> ΔX/ΔY/ΔZ triad legs
        me.clearActiveMeasurement(false);
        me.handleUnifiedClick({ type: 'point', subType: 'corner', point: new THREE.Vector3(0, 0, 0) });
        canvasEl.dispatchEvent({ type: 'pointermove', clientX: sCorner.x, clientY: sCorner.y });
        assert.ok(tooltipEl.textContent.includes('L:') && tooltipEl.textContent.includes('ΔX'), 'Live rubberband tooltip must include L & deltas');

        me.handleUnifiedClick({ type: 'point', subType: 'corner', point: new THREE.Vector3(scaleSize, scaleSize * 0.5, 0) });
        const mg = snapInd.parent;
        const triadLegs = mg.children.filter((c) => c.userData && c.userData.triadAxis);
        // dx = scaleSize > 1e-2, dy = 0.5*scaleSize > 1e-2, dz = 0 <= 1e-2 -> exactly 2 triad legs (x, y)!
        assert.equal(triadLegs.length, 2, `Expected 2 triad legs (X & Y, skip Z=0) at ${scaleSize}mm`);
        assert.equal(triadLegs[0].material.color.getHex(), 0xe05656);
        assert.equal(triadLegs[1].material.color.getHex(), 0x3eb86f);
        assert.equal(triadLegs[0].material.opacity, 0.72);
        assert.equal(triadLegs[0].material.depthTest, false);

        // Verify screen-scale proportionality at both 10mm and 2000mm
        const wpp = computeWorldPerPixel(cam, new THREE.Vector3(0, 0, half), 600);
        assert.ok(snapInd.scale.x > 0 && Math.abs(snapInd.scale.x - wpp * 6) < wpp * 0.25);

        // 6. Planar face single-click draws 3D normal indicator
        me.clearActiveMeasurement(false);
        me.handleUnifiedClick({
          type: 'surface', subType: 'surface',
          point: new THREE.Vector3(0, 0, half),
          normal: new THREE.Vector3(0, 0, 1),
          areaMm2: scaleSize * scaleSize
        });
        assert.ok(mg.children.some((c) => c.isLineSegments && c.renderOrder === 999), 'Planar click must draw 3D normal indicator');

        me.dispose();
        box.geometry.dispose();
        box.material.dispose();
      }
    }
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWin;
  }
});

test('cadAnalysisEngine: Pick Face Normal preserves CUSTOM vector, stops propagation in capture phase, works on non-indexed vertexColor meshes & section clipping', async () => {
  const THREE = await import('three');
  const { createCadStore } = await loadEsm('src/web/core/cadStore.js');
  const { createCadAnalysisEngine } = await loadEsm('src/web/tools/cadAnalysisEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 500);
  // Look straight down -X at the +X face of a non-indexed box with vertexColors!
  cam.position.set(50, 0, 0);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  const nonIdxGeom = new THREE.BoxGeometry(10, 10, 10).toNonIndexed();
  const posCount = nonIdxGeom.attributes.position.count;
  const vc = new Float32Array(posCount * 3).fill(0.5);
  nonIdxGeom.setAttribute('color', new THREE.BufferAttribute(vc, 3));
  const swMesh = new THREE.Mesh(nonIdxGeom, new THREE.MeshStandardMaterial({ vertexColors: true }));
  swMesh.updateMatrixWorld(true);
  const modelGroup = new THREE.Group();
  modelGroup.add(swMesh);
  scene.add(modelGroup);

  const captureListeners = new Map();
  const bubbleListeners = new Map();
  let bubbleFired = 0;
  let stopImmCalled = 0;
  let prevDefCalled = 0;

  const canvasEl = {
    style: {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener(type, fn, opts) {
      const target = (opts && opts.capture) ? captureListeners : bubbleListeners;
      if (!target.has(type)) target.set(type, []);
      target.get(type).push(fn);
    },
    removeEventListener(type, fn, opts) {
      const target = (opts && opts.capture) ? captureListeners : bubbleListeners;
      const list = target.get(type) || [];
      target.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent(ev) {
      let stopped = false;
      ev.stopImmediatePropagation = () => { stopped = true; stopImmCalled++; };
      ev.preventDefault = () => { prevDefCalled++; };
      for (const fn of (captureListeners.get(ev.type) || []).slice()) {
        fn(ev);
        if (stopped) return;
      }
      for (const fn of (bubbleListeners.get(ev.type) || []).slice()) {
        fn(ev);
        if (stopped) return;
      }
    }
  };
  canvasEl.addEventListener('pointerup', () => { bubbleFired++; });

  const containerEl = { style: {} };
  const readoutEl = { innerText: '' };
  const origDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'canvas-container' ? containerEl : (id === 'draft-pull-dir-readout' ? readoutEl : null)),
    createElement: (tag) => ({ tagName: tag, style: {}, className: '', setAttribute() {} })
  };

  try {
    let activeClip = [];
    const analysis = createCadAnalysisEngine({
      store,
      getScene: () => scene,
      getCamera: () => cam,
      getModelGroup: () => modelGroup,
      getActiveSectionPlanes: () => activeClip
    });

    analysis.bindCanvasListeners(canvasEl);
    analysis.startFacePicking();
    assert.equal(canvasEl.style.cursor, 'crosshair', 'Cursor must be crosshair on canvasEl');
    assert.equal(containerEl.style.cursor, 'crosshair', 'Cursor must be crosshair on #canvas-container');

    // Click center -> hits +X face normal (1, 0, 0), NOT default Z (0, 0, 1)
    canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 400, clientY: 300 });
    canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX: 400, clientY: 300 });

    assert.equal(stopImmCalled, 1, 'Capture-phase pointerup (<4px click) must call stopImmediatePropagation without swallowing pointerdown');
    assert.equal(prevDefCalled, 1, 'Capture-phase pointerup (<4px click) must call preventDefault without swallowing pointerdown');
    assert.equal(bubbleFired, 0, 'Bubble-phase pointerup face pick listener must NOT fire');
    assert.equal(analysis.isDraftActive(), true);
    assert.equal(analysis.getCurrentPullReference(), 'CUSTOM', 'Pull reference must stay CUSTOM (not reset to XY!)');
    assert.ok(analysis.getCurrentPullVector().x > 0.99, `Expected +X normal (1,0,0), got ${analysis.getCurrentPullVector().toArray()}`);
    assert.ok(readoutEl.innerText.startsWith('Face: (1.00, 0.00, 0.00)'), `Readout mismatch: ${readoutEl.innerText}`);
    assert.ok(analysis.getActiveDraftMaterial().uniforms.uPullAxis.value.x > 0.99, 'Draft shader uPullAxis must match +X');
    assert.equal(canvasEl.style.cursor, '', 'Canvas cursor restored after face pick');
    assert.equal(containerEl.style.cursor, '', 'Container cursor restored after face pick');

    // Toggle off & back on with no axis argument -> must preserve CUSTOM pull vector
    analysis.toggleDraftAngleHeatmap(false);
    analysis.toggleDraftAngleHeatmap(true);
    assert.equal(analysis.getCurrentPullReference(), 'CUSTOM');
    assert.ok(analysis.getCurrentPullVector().x > 0.99, 'Re-enabling draft without axis arg must preserve custom pull vector');

    // Section clipping test: clip x > 0 so front +X face is clipped; pick passes through to -X back face!
    activeClip = [new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0)]; // keeps x <= 0
    analysis.startFacePicking();
    canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 400, clientY: 300 });
    canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX: 400, clientY: 300 });
    assert.ok(analysis.getCurrentPullVector().x < -0.99, 'Section-clipped front face must be skipped, hitting back -X face');

    analysis.dispose();
    nonIdxGeom.dispose();
    swMesh.material.dispose();
  } finally {
    globalThis.document = origDoc;
  }
});

// =========================================================================
// Runner
// =========================================================================
(async () => {
  for (const t of pending) {
    try {
      await t.fn();
      passed++;
      console.log(`  PASS  ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`  FAIL  ${t.name}`);
      console.error('       ', err && err.stack ? err.stack : err);
    }
  }
  console.log(`\n[test_v4_tools] ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
