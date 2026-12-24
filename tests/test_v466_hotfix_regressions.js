/**
 * test_v466_hotfix_regressions.js
 * Deterministic regression tests for v4.6.6 hotfixes:
 *  1. Coarse SolidWorks tessellation (5-facet 36 deg & 6-facet 30 deg slot ends):
 *     detects 180 deg cylinder faces + clean Taubin rim arcs + 1 unified slot + 0 interior curved seams
 *  2. ModelCache_v8 FEATURE_SCHEMA_VERSION invalidation for legacy pre-v4.6.6 cache entries
 *  3. Strict isFullCircle classification (60 deg concave fillet / 90 deg outer round / missing arcSpanDeg never enter holes)
 *  4. 3D-coincident duplicate feature deduplication across overlapping assembly bodies (while preserving stacked coaxial holes)
 *  5. resetUiForNewModel() turns off Measure, Section, Analysis, and Explode while preserving user preferences
 *  6. CATIA Ctrl + Middle-Drag = PAN (plain Middle-Drag = ROTATE, Right-Click = no-op)
 *  7. mergeAnalyticAndPaintedFaces preserves planar chamfer metadata
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const ROOT = path.resolve(__dirname, '..');
const loadMod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err && (err.stack || err.message || err)}`);
  }
}

/**
 * Build a watertight manifold 3D slotted plate (80 x 156 x 16 mm) with a through-slot
 * whose 180 deg semicircles use an arbitrary facet count (e.g. 5 or 6 facets for coarse SolidWorks meshes).
 * Slot radius = 10 mm, center-to-center pitch = 24 mm (straight sidewall = 24 mm), depth = 16 mm.
 * @param {number} arcFacetsPerEnd
 */
function buildCoarseSlottedPlateMesh(arcFacetsPerEnd) {
  const seg = Math.max(4, Math.floor(arcFacetsPerEnd));
  const half = Math.floor(seg / 2);
  const R = 10;
  const halfPitch = 12; // straight length = 24 mm
  const z0 = 0;
  const z1 = 16;

  /** @type {number[]} */
  const positions = [];
  /** @type {number[]} */
  const indices = [];
  /** @type {Map<string, number>} */
  const vMap = new Map();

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
  const tri = (a, b, c) => { indices.push(a, b, c); };

  const buildRing = (z) => {
    const TL = addV(-40, 78, z), TM1 = addV(-halfPitch, 78, z), TM2 = addV(halfPitch, 78, z), TR = addV(40, 78, z);
    const MR = addV(40, 0, z), ML = addV(-40, 0, z);
    const BL = addV(-40, -78, z), BM1 = addV(-halfPitch, -78, z), BM2 = addV(halfPitch, -78, z), BR = addV(40, -78, z);

    const rArc = [];
    for (let k = 0; k <= seg; k++) {
      const th = Math.PI / 2 - (k / seg) * Math.PI;
      rArc.push(addV(halfPitch + R * Math.cos(th), R * Math.sin(th), z));
    }
    const lArc = [];
    for (let k = 0; k <= seg; k++) {
      const th = -Math.PI / 2 - (k / seg) * Math.PI;
      lArc.push(addV(-halfPitch + R * Math.cos(th), R * Math.sin(th), z));
    }
    return {
      outer: [BL, BM1, BM2, BR, MR, TR, TM2, TM1, TL, ML],
      slot: [...rArc, ...lArc],
      TL, TM1, TM2, TR, MR, ML, BL, BM1, BM2, BR, rArc, lArc
    };
  };

  const bot = buildRing(z0);
  const top = buildRing(z1);

  const emitCap = (r, flip) => {
    const t = flip ? (a, b, c) => tri(a, c, b) : (a, b, c) => tri(a, b, c);
    t(r.lArc[seg], r.rArc[0], r.TM2);
    t(r.lArc[seg], r.TM2, r.TM1);
    t(r.rArc[seg], r.lArc[0], r.BM1);
    t(r.rArc[seg], r.BM1, r.BM2);

    t(r.rArc[0], r.TR, r.TM2);
    for (let k = 0; k < half; k++) t(r.rArc[k], r.rArc[k + 1], r.TR);
    t(r.rArc[half], r.MR, r.TR);
    t(r.rArc[half], r.BR, r.MR);
    for (let k = half; k < seg; k++) t(r.rArc[k], r.rArc[k + 1], r.BR);
    t(r.rArc[seg], r.BM2, r.BR);

    t(r.lArc[0], r.BL, r.BM1);
    for (let k = 0; k < half; k++) t(r.lArc[k], r.lArc[k + 1], r.BL);
    t(r.lArc[half], r.ML, r.BL);
    t(r.lArc[half], r.TL, r.ML);
    for (let k = half; k < seg; k++) t(r.lArc[k], r.lArc[k + 1], r.TL);
    t(r.lArc[seg], r.TM1, r.TL);
  };

  emitCap(top, false);
  emitCap(bot, true);

  // Outer perimeter walls
  for (let i = 0; i < bot.outer.length; i++) {
    const j = (i + 1) % bot.outer.length;
    tri(bot.outer[i], bot.outer[j], top.outer[j]);
    tri(bot.outer[i], top.outer[j], top.outer[i]);
  }
  // Inner through-slot walls (inward normals)
  for (let i = 0; i < bot.slot.length; i++) {
    const j = (i + 1) % bot.slot.length;
    tri(bot.slot[i], bot.slot[j], top.slot[j]);
    tri(bot.slot[i], top.slot[j], top.slot[i]);
  }

  return {
    position: new Float32Array(positions),
    index: new Uint32Array(indices)
  };
}

function createMinimalMockIdb() {
  const stores = new Map();
  const makeReq = (executor) => {
    const req = { result: undefined, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (n) => {
      if (!stores.has(n)) stores.set(n, new Map());
      return { createIndex: () => {} };
    },
    transaction: (_names) => {
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
      let pending = 0;
      const finishOne = () => {
        pending--;
        if (pending === 0 && typeof tx.oncomplete === 'function') tx.oncomplete();
      };
      tx.objectStore = (name) => {
        if (!stores.has(name)) stores.set(name, new Map());
        const map = stores.get(name);
        const wrap = (fn) => {
          pending++;
          const r = makeReq(fn);
          const origOk = () => finishOne();
          queueMicrotask(() => origOk());
          return r;
        };
        return {
          get: (k) => wrap(() => map.get(k)),
          put: (v) => wrap(() => { map.set(v.key, v); return v.key; }),
          delete: (k) => wrap(() => { map.delete(k); }),
          getAll: () => wrap(() => Array.from(map.values())),
          clear: () => wrap(() => { map.clear(); })
        };
      };
      return tx;
    },
    close: () => {}
  };
  return {
    stores,
    open: () => {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

(async () => {
  console.log('\n[v4.6.6 Hotfix] Regression Suite');

  const { detectFeatures } = await loadMod('src/web/loaders/meshFeatureDetector.js');
  const { buildDetectedFeaturesCatalog } = await loadMod('src/web/core/detectedFeaturesCatalog.js');
  const { mergeAnalyticAndPaintedFaces } = await loadMod('src/web/loaders/solidworksLoader.js');
  const {
    FEATURE_SCHEMA_VERSION,
    saveCachedModel,
    getCachedModel,
    closeConnection,
    setIndexedDBProvider
  } = await loadMod('src/web/core/modelCache.js');
  const { createCadStore } = await loadMod('src/web/core/cadStore.js');
  const { createWorkbenchUI } = await loadMod('src/web/ui/workbenchUiEngine.js');
  const { createAssemblyTree } = await loadMod('src/web/ui/assemblyTree.js');
  const { createMeasureEngine } = await loadMod('src/web/tools/measureEngine.js');
  const { createCadOrbitController } = await loadMod('src/web/render/cadOrbitController.js');

  await test('1. Coarse 6-facet (30 deg) & 5-facet (36 deg) SolidWorks slotted plate detects slot cylinders, rim arcs & 1 unified slot', () => {
    for (const facets of [6, 5]) {
      const mesh = buildCoarseSlottedPlateMesh(facets);
      const res = detectFeatures(mesh);
      assert.equal(res.topology.isWatertight, true, `${facets}-facet slotted plate must be watertight`);

      const cylFaces = res.brepFaces.filter((f) => f.surfaceType === 'cylinder');
      assert.equal(cylFaces.length, 2, `${facets}-facet slot must detect 2 semicircular cylinder faces (got ${cylFaces.length})`);
      for (const cf of cylFaces) {
        assert.equal(cf.cylinder.isHole, true, `${facets}-facet slot wall must be concave (isHole: true)`);
        assert.equal(cf.cylinder.isFullCircle, false, `${facets}-facet slot end must NOT be full circle`);
        assert.ok(Math.abs(cf.cylinder.radius - 10) < 0.08, `${facets}-facet radius expected 10, got ${cf.cylinder.radius}`);
        assert.ok(cf.cylinder.arcSpanDeg >= 165 && cf.cylinder.arcSpanDeg <= 195, `${facets}-facet span expected ~180, got ${cf.cylinder.arcSpanDeg}`);
      }

      const arcEdges = res.edgeFeatures.filter((e) => e.type === 'arc');
      assert.equal(arcEdges.length, 4, `${facets}-facet slot must emit 4 clean rim arcs (top+bottom x 2 ends), got ${arcEdges.length}`);
      for (const ae of arcEdges) {
        assert.equal(ae.isSlotEnd, true, `${facets}-facet rim arc must have isSlotEnd=true`);
        assert.equal(ae.isConcave, true, `${facets}-facet rim arc must have isConcave=true`);
        assert.ok(Math.abs(ae.radius - 10) < 0.08, `${facets}-facet rim arc radius expected 10, got ${ae.radius}`);
      }

      // Zero micro-line fragments on curved rims: total line edges should be strictly box (12) + slot straight rims (4) = 16
      const lineEdges = res.edgeFeatures.filter((e) => e.type === 'line');
      assert.equal(lineEdges.length, 16, `${facets}-facet slot must NOT break curves into micro-lines (expected 16 straight edges, got ${lineEdges.length})`);

      const catalog = buildDetectedFeaturesCatalog([{
        id: `coarse-slot-${facets}`,
        name: 'Base2',
        data: { brepFaces: res.brepFaces, edgeFeatures: res.edgeFeatures }
      }]);
      assert.equal(catalog.categories.slots.length, 1, `${facets}-facet catalog must detect 1 unified slot`);
      assert.equal(catalog.categories.holes.length, 0, `${facets}-facet catalog must have 0 false holes`);
      assert.equal(catalog.categories.fillets.length, 0, `${facets}-facet catalog must have 0 duplicate fillets`);
      assert.ok(Math.abs(catalog.categories.slots[0].widthMm - 20) < 0.15);
      assert.ok(Math.abs(catalog.categories.slots[0].pitchMm - 24) < 0.15);
      assert.ok(Math.abs(catalog.categories.slots[0].overallLengthMm - 44) < 0.15);
      assert.ok(Math.abs(catalog.categories.slots[0].depthMm - 16) < 0.15);
    }
  });

  await test('2. ModelCache_v8 stamps FEATURE_SCHEMA_VERSION and main.js rejects stale pre-v4.6.6 cached payloads', async () => {
    assert.ok(Number.isInteger(FEATURE_SCHEMA_VERSION) && FEATURE_SCHEMA_VERSION >= 2);
    const mockIdb = createMinimalMockIdb();
    setIndexedDBProvider(mockIdb);
    closeConnection();
    try {
      const ok = await saveCachedModel('Base2.SLDPRT_1234_abcd_v8', {
        format: 'SLDPRT',
        fileName: 'Base2.SLDPRT',
        meshes: [{ name: 'Base2', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }]
      });
      assert.equal(ok, true);
      const restored = await getCachedModel('Base2.SLDPRT_1234_abcd_v8');
      assert.ok(restored);
      assert.equal(restored.featureSchemaVersion, FEATURE_SCHEMA_VERSION);

      // Legacy entry without featureSchemaVersion fails schema check
      mockIdb.stores.get('payloads').set('Legacy.SLDPRT_100_0000_v8', {
        key: 'Legacy.SLDPRT_100_0000_v8',
        meshes: [{ name: 'Legacy', position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]) }],
        format: 'SLDPRT',
        fileName: 'Legacy.SLDPRT'
      });
      const legacy = await getCachedModel('Legacy.SLDPRT_100_0000_v8');
      assert.notEqual(legacy.featureSchemaVersion, FEATURE_SCHEMA_VERSION);
    } finally {
      closeConnection();
      setIndexedDBProvider(null);
    }

    const mainSrc = fs.readFileSync(path.join(ROOT, 'src/web/main.js'), 'utf8');
    assert.ok(
      mainSrc.includes('cached.featureSchemaVersion === FEATURE_SCHEMA_VERSION'),
      'main.js must require matching FEATURE_SCHEMA_VERSION on ModelCache hit'
    );
  });

  await test('3. Strict isFullCircle prevents 60 deg concave fillet, 90 deg outer round, and legacy undefined-span faces from entering holes', () => {
    const body = {
      id: 'pos-body',
      name: 'PosItsSelf',
      data: {
        brepFaces: [
          // 60 deg concave corner fillet (Image 3 bug)
          {
            id: 1,
            surfaceType: 'cylinder',
            cylinder: { isHole: true, radius: 13.395, diameter: 26.79, depth: 79.88, center: [0, 62.5, 33.2], axis: [1, 0, 0], arcSpanDeg: 60, isFullCircle: false }
          },
          // 90 deg outer convex round (Image 4 bug)
          {
            id: 2,
            surfaceType: 'cylinder',
            cylinder: { isHole: false, radius: 35.395, diameter: 70.79, depth: 20, center: [0, 10, 50], axis: [1, 0, 0], arcSpanDeg: 90, isFullCircle: false }
          },
          // Legacy stale cylinder missing arcSpanDeg and isFullCircle
          {
            id: 3,
            surfaceType: 'cylinder',
            cylinder: { isHole: true, radius: 12, diameter: 24, depth: 10, center: [10, 10, 10], axis: [0, 0, 1] }
          },
          // True 360 deg full hole
          {
            id: 4,
            surfaceType: 'cylinder',
            cylinder: { isHole: true, radius: 2.75, diameter: 5.5, depth: 8, center: [-24.9, 156.7, 28.5], axis: [0, 0, 1], arcSpanDeg: 360, isFullCircle: true }
          }
        ],
        edgeFeatures: []
      }
    };

    const catalog = buildDetectedFeaturesCatalog([body]);
    assert.equal(catalog.categories.holes.length, 1, 'Only true 360 deg hole should enter holes');
    assert.ok(Math.abs(catalog.categories.holes[0].diameterMm - 5.5) < 0.01);
    assert.equal(catalog.categories.fillets.length, 2, '60 deg concave + 90 deg convex partial cylinders must route to fillets');
    assert.equal(catalog.categories.fillets.filter((f) => f.isConcave).length, 1);
    assert.equal(catalog.categories.fillets.filter((f) => !f.isConcave).length, 1);
  });

  await test('4. 3D-coincident duplicates across overlapping bodies collapse while stacked coaxial holes stay distinct', () => {
    const holeCoords = [
      [-24.9, 156.7, 28.5, 8],
      [-24.9, 121.7, 28.5, 8],
      [24.9, 121.7, 28.5, 8],
      [24.9, 156.7, 28.5, 8]
    ];
    const makeFace = (c, idx) => ({
      id: idx + 1,
      surfaceType: 'cylinder',
      cylinder: { isHole: true, radius: 2.75, diameter: 5.5, depth: c[3], center: [c[0], c[1], c[2]], axis: [0, 0, 1], arcSpanDeg: 360, isFullCircle: true }
    });
    const bodies = [
      { id: 'b1', name: 'Copy of Base2-1', data: { brepFaces: holeCoords.map(makeFace), edgeFeatures: [] } },
      // Overlapping duplicate body with exact same 4 holes
      { id: 'b2', name: 'Copy of PosItsSelf-2', data: { brepFaces: holeCoords.map(makeFace), edgeFeatures: [] } },
      // Distinct stacked plate at Z = 20.5 (8 mm below) with coaxial hole -> MUST NOT be deduplicated
      { id: 'b3', name: 'LowerPlate-1', data: { brepFaces: [makeFace([-24.9, 156.7, 20.5, 8], 0)], edgeFeatures: [] } }
    ];

    const catalog = buildDetectedFeaturesCatalog(bodies);
    assert.equal(catalog.categories.holes.length, 1);
    assert.equal(catalog.categories.holes[0].count, 5, '4 unique upper holes + 1 distinct stacked lower hole = 5 (not 9)');
  });

  await test('5. resetUiForNewModel() turns OFF Measure, Section, Analysis & Explode while preserving user preferences', () => {
    const store = createCadStore();
    store.set('currentUnit', 'in');
    store.set('isMeasureActive', true);
    store.set('measureSnapFilter', 'edge');
    store.set('isSectionActive', true);
    store.set('currentExplodePercent', 45);

    const calls = { measure: null, section: null, analysisReset: 0, explodeReset: 0 };
    const ui = createWorkbenchUI({
      store,
      measureEngine: { toggleMeasureMode: (v) => { calls.measure = v; store.set('isMeasureActive', v); } },
      sectionEngine: { toggleSectionView: (v) => { calls.section = v; store.set('isSectionActive', v); } },
      cadAnalysis: { resetAnalysisState: () => { calls.analysisReset++; } },
      explodedView: { resetExplodedView: () => { calls.explodeReset++; } }
    });

    ui.resetUiForNewModel();
    assert.equal(calls.measure, false, 'Measure mode must be turned off on new file load');
    assert.equal(calls.section, false, 'Section mode must be turned off on new file load');
    assert.equal(calls.analysisReset, 1, 'Analysis state must be reset on new file load');
    assert.equal(calls.explodeReset, 1, 'Explode view must be reset on new file load');
    assert.equal(store.get('isMeasureActive'), false);
    assert.equal(store.get('measureSnapFilter'), 'auto');
    assert.equal(store.get('isSectionActive'), false);
    assert.equal(store.get('currentExplodePercent'), 0);
    assert.equal(store.get('currentUnit'), 'in', 'Real user preference (unit) must remain preserved');
  });

  await test('6. CATIA Ctrl + Middle-Drag pans while plain Middle-Drag rotates and Right-Click is ignored', () => {
    const listeners = new Map();
    const domEl = {
      clientWidth: 1000,
      clientHeight: 800,
      style: {},
      addEventListener: (t, fn) => {
        if (!listeners.has(t)) listeners.set(t, []);
        listeners.get(t).push(fn);
      },
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 })
    };
    const emit = (t, ev) => (listeners.get(t) || []).forEach((fn) => fn(ev));

    const cam = new THREE.PerspectiveCamera(45, 1.25, 0.1, 5000);
    cam.position.set(0, 0, 100);
    const ctrl = createCadOrbitController(cam, domEl);
    ctrl.enableDamping = false;
    ctrl.update();

    // 1. Ctrl + Middle-Drag => PAN (target moves with camera)
    const targetBeforePan = ctrl.target.clone();
    emit('pointerdown', { button: 1, ctrlKey: true, pointerId: 1, clientX: 500, clientY: 400 });
    emit('pointermove', { button: 1, ctrlKey: true, pointerId: 1, clientX: 580, clientY: 420 });
    emit('pointerup', { button: 1, ctrlKey: true, pointerId: 1 });
    ctrl.update();
    assert.ok(ctrl.target.distanceTo(targetBeforePan) > 0.5, 'Ctrl + Middle-Drag must pan (move target)');

    // 2. Plain Middle-Drag => ROTATE (target stays fixed, camera orbits)
    const targetBeforeRot = ctrl.target.clone();
    const camBeforeRot = cam.position.clone();
    emit('pointerdown', { button: 1, ctrlKey: false, pointerId: 2, clientX: 500, clientY: 400 });
    emit('pointermove', { button: 1, ctrlKey: false, pointerId: 2, clientX: 620, clientY: 440 });
    emit('pointerup', { button: 1, ctrlKey: false, pointerId: 2 });
    ctrl.update();
    assert.ok(ctrl.target.distanceTo(targetBeforeRot) < 1e-6, 'Plain Middle-Drag must rotate without moving target');
    assert.ok(cam.position.distanceTo(camBeforeRot) > 0.5, 'Plain Middle-Drag must rotate camera');

    // 3. Right-Click Drag => ignored (zero movement)
    const camBeforeRmb = cam.position.clone();
    const targetBeforeRmb = ctrl.target.clone();
    emit('pointerdown', { button: 2, ctrlKey: false, pointerId: 3, clientX: 500, clientY: 400 });
    emit('pointermove', { button: 2, ctrlKey: false, pointerId: 3, clientX: 700, clientY: 500 });
    emit('pointerup', { button: 2, ctrlKey: false, pointerId: 3 });
    ctrl.update();
    assert.ok(cam.position.distanceTo(camBeforeRmb) < 1e-6 && ctrl.target.distanceTo(targetBeforeRmb) < 1e-6, 'Right-Click drag must not move camera');

    ctrl.dispose();
  });

  await test('7. mergeAnalyticAndPaintedFaces preserves planar chamfer metadata on painted SolidWorks faces', () => {
    const painted = [{ id: 1, first: 0, last: 1, color: [0.2, 0.3, 0.4], surfaceType: 'freeform' }];
    const analytic = [{
      id: 1,
      surfaceType: 'plane',
      normal: [0.707, 0.707, 0],
      centroid: [1, 1, 0],
      triangles: new Uint32Array([0, 1]),
      chamfer: { leg1: 2, leg2: 2, size: 2, isSymmetric45: true, angleDeg: 45 }
    }];
    const merged = mergeAnalyticAndPaintedFaces(painted, analytic);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].surfaceType, 'plane');
    assert.ok(merged[0].chamfer && merged[0].chamfer.size === 2, 'Painted face must preserve analytic chamfer metadata');
  });

  await test('8. assemblyTree.detectHolesAndCylinders resolves bodyId in modelEdgeFeatures, dedupes 3D-coincident assembly holes, and rejects undefined-span/partial cylinders', () => {
    const store = createCadStore();
    const m0 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    m0.updateMatrixWorld(true);
    m1.updateMatrixWorld(true);
    m2.updateMatrixWorld(true);

    const holeRimTop = { type: 'circle', diameter: 5.5, radius: 2.75, center: [-24.9, 156.7, 32.5], normal: [0, 0, 1], isClosed: true, isFullCircle: true, isHole: true };
    const holeRimBot = { type: 'circle', diameter: 5.5, radius: 2.75, center: [-24.9, 156.7, 24.5], normal: [0, 0, 1], isClosed: true, isFullCircle: true, isHole: true };

    const bodies = [
      {
        id: 0,
        name: 'Copy of Base2^PosStand_Rev2-1',
        mesh: m0,
        data: {
          brepFaces: [
            // Overlapping duplicate of body 2's hole at exact same 3D coords
            { id: 1, surfaceType: 'cylinder', cylinder: { diameter: 5.5, radius: 2.75, depth: 8, center: [-24.9, 156.7, 28.5], axis: [0, 0, 1], isHole: true, isFullCircle: true, arcSpanDeg: 360 } }
          ],
          edgeFeatures: []
        }
      },
      {
        id: 1,
        name: 'Copy of Grippers2^PosStand_Rev2-1',
        mesh: m1,
        data: {
          brepFaces: [
            // Distinct stacked coaxial hole 8 mm below (must NOT be deduplicated)
            { id: 2, surfaceType: 'cylinder', cylinder: { diameter: 5.5, radius: 2.75, depth: 8, center: [-24.9, 156.7, 20.5], axis: [0, 0, 1], isHole: true, isFullCircle: true, arcSpanDeg: 360 } }
          ],
          edgeFeatures: []
        }
      },
      {
        id: 2,
        name: 'Copy of PosItsSelf^PosStand_Rev2-2',
        mesh: m2,
        data: {
          brepFaces: [
            { id: 3, surfaceType: 'cylinder', cylinder: { diameter: 5.5, radius: 2.75, depth: 8, center: [-24.9, 156.7, 28.5], axis: [0, 0, 1], isHole: true, isFullCircle: true, arcSpanDeg: 360 } },
            // 60 deg concave fillet -> MUST NOT enter Holes & Cylinders
            { id: 4, surfaceType: 'cylinder', cylinder: { diameter: 26.79, radius: 13.395, depth: 79.88, center: [0, 62.5, 33.2], axis: [1, 0, 0], isHole: true, isFullCircle: false, arcSpanDeg: 60 } },
            // 90 deg outer convex round -> MUST NOT enter Holes & Cylinders
            { id: 5, surfaceType: 'cylinder', cylinder: { diameter: 70.79, radius: 35.395, depth: 79.88, center: [0, 10, 50], axis: [1, 0, 0], isHole: false, isFullCircle: false, arcSpanDeg: 90 } },
            // Partial cylinder tagged concave_arc without explicit arcSpanDeg -> MUST NOT enter Holes & Cylinders
            { id: 6, surfaceType: 'cylinder', cylinder: { diameter: 14, radius: 7, depth: 10, center: [5, 5, 5], axis: [0, 0, 1], isHole: true, featureKind: 'concave_arc' } }
          ],
          edgeFeatures: [holeRimTop, holeRimBot]
        }
      }
    ];

    // Simulate rendererCore modelEdgeFeatures populated with bodyId (without bodyIndex)
    store.set('modelBodies', bodies);
    store.set('modelEdgeFeatures', [
      { ...holeRimTop, bodyId: 2, mesh: m2 },
      { ...holeRimBot, bodyId: 2, mesh: m2 }
    ]);

    const tree = createAssemblyTree({ store, getModelBodies: () => bodies });
    const groups = tree.detectHolesAndCylinders(bodies);
    assert.equal(groups.length, 1, 'Only true Ø5.50 mm hole group should exist (zero partial fillets / undefined-span cylinders)');
    assert.equal(groups[0].diameterMm, 5.5);
    assert.equal(groups[0].items.length, 2, 'Overlapping duplicate + bodyId globalEdges must collapse to 1 upper hole + 1 distinct stacked lower hole = 2');
  });

  await test('9. Dismissing Measure / Section / Analysis via #active-tools-strip X chip or Reset All keeps docked tab panels visible (never blank)', () => {
    const byId = new Map();
    class MockEl {
      constructor(tag = 'div', id = '') {
        this.tagName = String(tag).toUpperCase();
        this.id = id;
        this.className = '';
        this.style = { display: '' };
        this.dataset = {};
        this.attributes = new Map();
        this.children = [];
        this.parentNode = null;
        this.listeners = new Map();
        this._textContent = '';
        this.innerText = '';
        this.innerHTML = '';
        this.classList = {
          _arr: () => String(this.className || '').split(/\s+/).filter(Boolean),
          add: (...c) => { this.className = Array.from(new Set([...this.classList._arr(), ...c])).join(' '); },
          remove: (...c) => { const s = new Set(c); this.className = this.classList._arr().filter((x) => !s.has(x)).join(' '); },
          contains: (c) => this.classList._arr().includes(c),
          toggle: (c, force) => {
            const has = this.classList.contains(c);
            const next = force === undefined ? !has : Boolean(force);
            if (next && !has) this.classList.add(c);
            if (!next && has) this.classList.remove(c);
            return next;
          }
        };
        if (id) byId.set(id, this);
      }
      get textContent() { return this._textContent; }
      set textContent(v) { this._textContent = String(v ?? ''); if (this._textContent === '') this.children = []; }
      appendChild(c) { c.parentNode = this; this.children.push(c); if (c.id) byId.set(c.id, c); return c; }
      setAttribute(k, v) { this.attributes.set(k, String(v)); }
      getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
      addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
      removeEventListener() {}
      dispatchEvent(e) { (this.listeners.get(e.type) || []).forEach((fn) => fn(e)); }
      closest(sel) {
        let cur = this;
        const parts = String(sel).split(',').map((s) => s.trim());
        while (cur) {
          for (const p of parts) {
            if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
            if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      }
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) out.push(ch);
            else if (sel.startsWith('#') && ch.id === sel.slice(1)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      }
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
      getBoundingClientRect() { return { left: 10, top: 10, right: 200, bottom: 50, width: 190, height: 40 }; }
    }

    const prevDoc = global.document;
    const prevWin = global.window;
    const body = new MockEl('body');
    const drawer = body.appendChild(new MockEl('div', 'inspector-drawer'));
    const measPane = drawer.appendChild(new MockEl('div', 'drawer-tab-measure'));
    measPane.classList.add('drawer-tab-pane');
    measPane.dataset.tab = 'measure';
    const measCard = measPane.appendChild(new MockEl('div', 'measure-card'));
    measCard.style.display = 'flex';
    measCard.appendChild(new MockEl('div', 'measure-card-title'));
    measCard.appendChild(new MockEl('div', 'measure-dist'));
    measCard.appendChild(new MockEl('div', 'measure-deltas'));

    const secPane = drawer.appendChild(new MockEl('div', 'drawer-tab-section'));
    secPane.classList.add('drawer-tab-pane');
    secPane.dataset.tab = 'section';
    const secPanel = secPane.appendChild(new MockEl('div', 'section-panel'));
    secPanel.style.display = 'flex';

    const anaPane = drawer.appendChild(new MockEl('div', 'drawer-tab-analysis'));
    anaPane.classList.add('drawer-tab-pane');
    anaPane.dataset.tab = 'analysis';
    const anaPanel = anaPane.appendChild(new MockEl('div', 'analysis-panel'));
    anaPanel.style.display = 'flex';

    const strip = body.appendChild(new MockEl('div', 'active-tools-strip'));

    global.document = {
      body,
      documentElement: { style: { setProperty: () => {}, getPropertyValue: () => '' } },
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => new MockEl(tag),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      querySelector: (sel) => body.querySelector(sel),
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    global.window = { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} };

    try {
      const store = createCadStore();
      const measureEngine = createMeasureEngine({ store, requestRender: () => {}, showToast: () => {} });
      let draftOn = false;
      const ui = createWorkbenchUI({
        store,
        measureEngine,
        sectionEngine: { toggleSectionView: (v) => store.set('isSectionActive', v), getState: () => ({ sectionAxis: 'x' }) },
        cadAnalysis: {
          isDraftActive: () => draftOn,
          toggleDraftAngle: (v) => { draftOn = Boolean(v); }
        }
      });

      // 1. Measure tab open + Measure ON -> click X on Measure chip -> #measure-card MUST stay 'flex'
      ui.openDrawer('measure');
      measureEngine.toggleMeasureMode(true);
      store.set('isMeasureActive', true);
      ui.syncToolActiveStateUi();
      const measClose = strip.querySelector('.active-tool-chip-close');
      assert.ok(measClose, 'Measure chip close button must render');
      measClose.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      assert.equal(store.get('isMeasureActive'), false);
      assert.equal(measCard.style.display, 'flex', 'Docked #measure-card must stay visible after dismissing Measure chip');
      assert.equal(byId.get('measure-card-title').innerText, 'Smart Measure');

      // 2. Measure ON + Section ON -> click Reset All while on Measure tab -> #measure-card stays 'flex'
      measureEngine.toggleMeasureMode(true);
      store.set('isMeasureActive', true);
      store.set('isSectionActive', true);
      ui.syncToolActiveStateUi();
      const resetBtn = byId.get('btn-reset-workspace-tools');
      assert.ok(resetBtn, 'Reset All button must render when >=2 chips active');
      resetBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      assert.equal(store.get('isMeasureActive'), false);
      assert.equal(store.get('isSectionActive'), false);
      assert.equal(measCard.style.display, 'flex', 'Docked #measure-card must stay visible after Reset All');

      // 3. Section tab open + Section ON -> click X on Section chip -> #section-panel stays 'flex'
      ui.switchDrawerTab('section');
      store.set('isSectionActive', true);
      ui.syncToolActiveStateUi();
      const secClose = strip.querySelector('.active-tool-chip-close');
      assert.ok(secClose);
      secClose.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      assert.equal(store.get('isSectionActive'), false);
      assert.equal(secPanel.style.display, 'flex', '#section-panel must stay visible after dismissing Section chip');

      // 4. Analysis tab open + Draft ON -> click X on Draft chip -> #analysis-panel stays 'flex'
      ui.switchDrawerTab('analysis');
      draftOn = true;
      ui.syncToolActiveStateUi();
      const draftClose = strip.querySelector('.active-tool-chip-close');
      assert.ok(draftClose);
      draftClose.dispatchEvent({ type: 'click', stopPropagation: () => {} });
      assert.equal(draftOn, false);
      assert.equal(anaPanel.style.display, 'flex', '#analysis-panel must stay visible after dismissing Draft chip');
    } finally {
      global.document = prevDoc;
      global.window = prevWin;
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
})();
