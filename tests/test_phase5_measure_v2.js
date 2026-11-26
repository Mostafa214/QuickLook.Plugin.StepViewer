/**
 * Phase 5 Verification Suite: Smart Measure v2
 * (Multi-Dimension Pinning, Wall Thickness Probe, Minimum Body Clearance)
 * File: tests/test_phase5_measure_v2.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const THREE = require('three');
const MeshBVHLib = require('three-mesh-bvh');
const { createCadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createMeasureEngine } = require(path.join(__dirname, '../src/web/tools/measureEngine.js'));

function createMockElement(id) {
  return {
    id,
    innerText: '',
    innerHTML: '',
    style: { display: '' },
    children: [],
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
        } else if (force) this._set.add(c);
        else this._set.delete(c);
      },
      contains(c) { return this._set.has(c); }
    },
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k]; },
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentNode = null;
    },
    querySelectorAll() { return []; },
    addEventListener() {},
    getContext() {
      return {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        beginPath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        fillRect() {},
        fillText() {}
      };
    }
  };
}

function createSandbox(withBvh = true) {
  const domElements = {
    'measure-card': createMockElement('measure-card'),
    'measure-card-title': createMockElement('measure-card-title'),
    'measure-dist': createMockElement('measure-dist'),
    'measure-deltas': createMockElement('measure-deltas'),
    'measure-extra': createMockElement('measure-extra'),
    'measure-angle': createMockElement('measure-angle'),
    'measure-pins-list': createMockElement('measure-pins-list'),
    'canvas-container': createMockElement('canvas-container'),
    'btn-measure': createMockElement('btn-measure'),
    'btn-measure-wall': createMockElement('btn-measure-wall'),
    'btn-measure-clearance': createMockElement('btn-measure-clearance')
  };

  const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 1000);
  cam.position.set(0, 20, 60);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);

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
    isFinite,
    innerWidth: 800,
    innerHeight: 600,
    camera: cam,
    scene: new THREE.Scene(),
    modelGroup: new THREE.Group(),
    measureGroup: new THREE.Group(),
    controls: { addEventListener: () => {} },
    renderer: {
      domElement: {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 })
      }
    },
    modelBodies: [],
    modelEdgeFeatures: [],
    modelCadVertices: [],
    selectedCadEntities: [],
    measurePoints: [],
    selectedFeatures: [],
    rubberbandLine: null,
    snapIndicator: null,
    hoverEdgeMesh: null,
    currentHoverFeature: null,
    currentHoverTarget: null,
    currentMeasuredValue: '',
    currentUnit: 'mm',
    currentModelDistance: 50,
    isMeasureActive: true,
    isEdgesActive: true,
    isWireframeActive: false,
    isAutoRotateActive: false,
    initialCameraState: { position: new THREE.Vector3(), target: new THREE.Vector3() },
    currentModelCenter: new THREE.Vector3(),
    formatDim: (v) => {
      const u = (sandbox.CadStore && sandbox.CadStore.get && sandbox.CadStore.get('currentUnit')) || 'mm';
      if (u === 'in') return `${(Number(v) / 25.4).toFixed(3)} in`;
      return `${Number(v).toFixed(2)} mm`;
    },
    formatCoord: (v) => Number(v).toFixed(2),
    document: {
      getElementById: (id) => domElements[id] || null,
      createElement: (tag) => createMockElement(tag)
    },
    module: { exports: {} }
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox._domElements = domElements;

  const store = createCadStore();
  store.patch({
    scene: sandbox.scene,
    camera: sandbox.camera,
    renderer: sandbox.renderer,
    modelGroup: sandbox.modelGroup,
    measureGroup: sandbox.measureGroup,
    modelBodies: sandbox.modelBodies,
    modelEdgeFeatures: sandbox.modelEdgeFeatures,
    modelCadVertices: sandbox.modelCadVertices,
    currentUnit: sandbox.currentUnit,
    isMeasureActive: sandbox.isMeasureActive
  }, { silent: true });

  const storeProxy = {
    get: (k) => (sandbox.CadStore && sandbox.CadStore !== storeProxy ? sandbox.CadStore.get(k) : store.get(k)),
    set: (k, v, o) => (sandbox.CadStore && sandbox.CadStore !== storeProxy ? sandbox.CadStore.set(k, v, o) : store.set(k, v, o)),
    patch: (obj, o) => {
      if (sandbox.CadStore && sandbox.CadStore !== storeProxy) {
        if (typeof sandbox.CadStore.patch === 'function') return sandbox.CadStore.patch(obj, o);
        if (obj && typeof obj === 'object') Object.keys(obj).forEach((k) => sandbox.CadStore.set(k, obj[k], o));
        return;
      }
      return store.patch(obj, o);
    },
    on: (ev, fn) => (sandbox.CadStore && sandbox.CadStore !== storeProxy ? sandbox.CadStore.on(ev, fn) : store.on(ev, fn)),
    off: (ev, fn) => (sandbox.CadStore && sandbox.CadStore !== storeProxy ? sandbox.CadStore.off(ev, fn) : store.off(ev, fn)),
    emit: (ev, p) => (sandbox.CadStore && sandbox.CadStore !== storeProxy ? sandbox.CadStore.emit(ev, p) : store.emit(ev, p)),
    formatDimension: (mm) => (sandbox.CadStore && sandbox.CadStore !== storeProxy && typeof sandbox.CadStore.formatDimension === 'function' ? sandbox.CadStore.formatDimension(mm) : store.formatDimension(mm)),
    convertFromMm: (mm) => (sandbox.CadStore && sandbox.CadStore !== storeProxy && typeof sandbox.CadStore.convertFromMm === 'function' ? sandbox.CadStore.convertFromMm(mm) : store.convertFromMm(mm))
  };

  for (const k of ['isMeasureActive', 'currentUnit', 'snapIndicator', 'modelBodies', 'modelEdgeFeatures', 'modelCadVertices']) {
    Object.defineProperty(sandbox, k, {
      get: () => storeProxy.get(k),
      set: (v) => storeProxy.set(k, v),
      configurable: true,
      enumerable: true
    });
  }
  Object.defineProperty(sandbox, 'rubberbandLine', {
    get: () => storeProxy.get('rubberbandLine') || sandbox.measureGroup.children.find((c) => c && c.isLine) || null,
    set: (v) => storeProxy.set('rubberbandLine', v),
    configurable: true,
    enumerable: true
  });

  global.document = sandbox.document;
  global.window = sandbox;
  sandbox.MeshBVHLib = withBvh ? MeshBVHLib : null;

  const engine = createMeasureEngine({
    store: storeProxy,
    getCamera: () => sandbox.camera,
    getRenderer: () => sandbox.renderer,
    getModelGroup: () => sandbox.modelGroup,
    getMeasureGroup: () => sandbox.measureGroup,
    getModelBodies: () => storeProxy.get('modelBodies'),
    getModelEdgeFeatures: () => storeProxy.get('modelEdgeFeatures'),
    getModelDistance: () => sandbox.currentModelDistance,
    getActiveSectionPlanes: () => (sandbox.isSectionActive && sandbox.sectionPlane ? [sandbox.sectionPlane] : []),
    requestRender: () => {}
  });
  Object.assign(sandbox, engine);
  sandbox.MeasureEngine = engine;
  sandbox.module.exports = engine;
  sandbox.CadStore = store;

  return sandbox;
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
    console.error(`  [FAIL] ${name}: ${err.stack || err.message}`);
  }
}

console.log('================================================================');
console.log('  PHASE 5: SMART MEASURE V2 VERIFICATION SUITE                  ');
console.log('================================================================\n');

runTest('Test 1: Window & module.exports expose all Smart Measure v2 APIs', () => {
  const sb = createSandbox(true);
  const expectedApis = [
    'pinMeasurement',
    'removePinnedMeasurement',
    'clearPinnedMeasurements',
    'getPinnedMeasurements',
    'updatePinnedBadgePositions',
    'measureWallThickness',
    'toggleWallThicknessMode',
    'measureMinClearance',
    'toggleClearanceMode'
  ];
  for (const api of expectedApis) {
    assert.strictEqual(typeof sb.MeasureEngine[api], 'function', `window.MeasureEngine.${api} must be a function`);
    assert.strictEqual(typeof sb.module.exports[api], 'function', `module.exports.${api} must be a function`);
    assert.strictEqual(typeof sb[api], 'function', `window.${api} must be a function`);
  }
});

runTest('Test 2: Multi-Dimension Pinning add / clearActiveMeasurement preservation / remove / clear', () => {
  const sb = createSandbox(true);

  // Perform a 2-point measurement via handleUnifiedClick
  sb.MeasureEngine.handleUnifiedClick({
    type: 'point',
    subType: 'corner',
    point: new THREE.Vector3(0, 0, 0)
  });
  sb.MeasureEngine.handleUnifiedClick({
    type: 'point',
    subType: 'corner',
    point: new THREE.Vector3(12, 0, 0)
  });

  const pin1 = sb.MeasureEngine.pinMeasurement();
  assert.ok(pin1 && pin1.id, 'pinMeasurement() should return a pin object with id');

  const pin2 = sb.MeasureEngine.pinMeasurement({
    title: 'Custom Span',
    valueText: '25.00 mm',
    distanceMm: 25,
    points: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 25, 0)]
  });
  assert.ok(pin2 && pin2.id && pin2.id !== pin1.id, 'Second pin must have a distinct id');

  let pins = sb.MeasureEngine.getPinnedMeasurements();
  assert.strictEqual(pins.length, 2, `Expected 2 pins, got ${pins.length}`);
  assert.ok(pins[0].screenPos && typeof pins[0].screenPos.x === 'number', 'Projected 2D badge position should be computed');
  assert.ok(sb._domElements['measure-pins-list'].innerHTML.includes(pin1.id), '#measure-pins-list should render pin1');
  assert.ok(sb._domElements['measure-pins-list'].innerHTML.includes(pin2.id), '#measure-pins-list should render pin2');

  // Clearing active measurement must preserve pinned measurements
  sb.MeasureEngine.clearActiveMeasurement(false);
  pins = sb.MeasureEngine.getPinnedMeasurements();
  assert.strictEqual(pins.length, 2, 'clearActiveMeasurement must preserve pinned measurements');

  const pinnedGroup = sb.measureGroup.getObjectByName('pinned_measure_group');
  assert.ok(pinnedGroup && pinnedGroup.children.length === 2, '3D pinned_measure_group should contain 2 pin groups');

  // Remove individual pin
  const removed = sb.MeasureEngine.removePinnedMeasurement(pin1.id);
  assert.strictEqual(removed, true, 'removePinnedMeasurement should return true for existing id');
  pins = sb.MeasureEngine.getPinnedMeasurements();
  assert.strictEqual(pins.length, 1, 'Expected 1 pin remaining after remove');
  assert.strictEqual(pins[0].id, pin2.id, 'Remaining pin should be pin2');

  // Clear all pins
  sb.MeasureEngine.clearPinnedMeasurements();
  pins = sb.MeasureEngine.getPinnedMeasurements();
  assert.strictEqual(pins.length, 0, 'Expected 0 pins after clearPinnedMeasurements');
  assert.strictEqual(pinnedGroup.children.length, 0, '3D pinned_measure_group should be empty after clear');
});

runTest('Test 3: Wall Thickness Probe on 10mm-thick box returns ~10.0mm (BVH & Raycaster fallback)', () => {
  // 3a: With MeshBVH
  const sbBvh = createSandbox(true);
  const slabBvh = new THREE.Mesh(new THREE.BoxGeometry(40, 10, 40), new THREE.MeshStandardMaterial());
  slabBvh.name = 'TestSlab';
  slabBvh.updateMatrixWorld(true);

  assert.strictEqual(sbBvh.MeasureEngine.toggleWallThicknessMode(true), true, 'toggleWallThicknessMode(true) should enable mode');
  const resBvh = sbBvh.MeasureEngine.measureWallThickness(
    new THREE.Vector3(0, 5, 0),
    new THREE.Vector3(0, 1, 0),
    slabBvh
  );
  assert.ok(resBvh, 'measureWallThickness with BVH should return a result');
  assert.ok(Math.abs(resBvh.thicknessMm - 10.0) < 0.01, `Expected ~10.0mm with BVH, got ${resBvh.thicknessMm}`);
  assert.ok(slabBvh.geometry.boundsTree, 'BVH boundsTree should be built on targetMesh');
  assert.strictEqual(sbBvh.MeasureEngine.toggleWallThicknessMode(false), false, 'toggleWallThicknessMode(false) should disable mode');

  // 3b: Without MeshBVH (THREE.Raycaster fallback)
  const sbFallback = createSandbox(false);
  const slabFallback = new THREE.Mesh(new THREE.BoxGeometry(40, 10, 40), new THREE.MeshStandardMaterial());
  slabFallback.updateMatrixWorld(true);

  const resFallback = sbFallback.MeasureEngine.measureWallThickness(
    new THREE.Vector3(0, 5, 0),
    new THREE.Vector3(0, 1, 0),
    slabFallback
  );
  assert.ok(resFallback, 'measureWallThickness fallback should return a result');
  assert.ok(Math.abs(resFallback.thicknessMm - 10.0) < 0.01, `Expected ~10.0mm with Raycaster fallback, got ${resFallback.thicknessMm}`);
});

runTest('Test 4: Minimum Clearance Distance between two separated boxes (5mm gap -> ~5.0mm)', () => {
  const sb = createSandbox(true);
  const boxA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const boxB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  boxA.name = 'BoxA';
  boxB.name = 'BoxB';
  // BoxA spans x in [-5, 5]; BoxB spans x in [10, 20] -> exact gap = 5.0mm
  boxA.position.set(0, 0, 0);
  boxB.position.set(15, 0, 0);
  boxA.updateMatrixWorld(true);
  boxB.updateMatrixWorld(true);

  assert.strictEqual(sb.MeasureEngine.toggleClearanceMode(true), true, 'toggleClearanceMode(true) should enable mode');
  const res = sb.MeasureEngine.measureMinClearance(boxA, boxB);
  assert.ok(res, 'measureMinClearance should return a result');
  assert.ok(Math.abs(res.distanceMm - 5.0) < 0.01, `Expected ~5.0mm clearance, got ${res.distanceMm}`);
  assert.ok(res.pointA && res.pointB, 'pointA and pointB must be returned');
  assert.ok(Math.abs(res.pointA.x - 5.0) < 0.01, `Expected pointA.x ~ 5.0, got ${res.pointA.x}`);
  assert.ok(Math.abs(res.pointB.x - 10.0) < 0.01, `Expected pointB.x ~ 10.0, got ${res.pointB.x}`);

  const lineObj = sb.measureGroup.children.find(c => c.isLine && c.material && c.material.isLineDashedMaterial);
  assert.ok(lineObj, 'A dashed clearance line should be added to measureGroup');
  assert.strictEqual(sb.MeasureEngine.toggleClearanceMode(false), false, 'toggleClearanceMode(false) should disable mode');
});

runTest('Test 5 (Wave 3): toggleMeasureMode(false) stays false & setupToolbar is removed from measureEngine', () => {
  const sb = createSandbox(true);
  assert.strictEqual(typeof sb.setupToolbar, 'undefined', 'Unrelated setupToolbar must not exist in measureEngine');
  assert.strictEqual(typeof sb.MeasureEngine.initMeasureEngine, 'function', 'initMeasureEngine must be exported');

  sb.MeasureEngine.toggleMeasureMode(true);
  assert.strictEqual(sb.isMeasureActive, true);
  sb.MeasureEngine.toggleMeasureMode(false);
  assert.strictEqual(sb.isMeasureActive, false, 'toggleMeasureMode(false) must NOT be reset to true by clearActiveMeasurement');
  assert.strictEqual(sb._domElements['btn-measure'].classList.contains('active'), false, '#btn-measure must not stay active');
});

runTest('Test 6 (Wave 3): Single-entity click (edge, hole, face) populates lastActiveMeasurement and can be pinned', () => {
  const sb = createSandbox(true);
  sb.MeasureEngine.handleUnifiedClick({
    type: 'line',
    feature: { type: 'line', start: [0, 0, 0], end: [15, 0, 0], length: 15 }
  });
  const edgePin = sb.MeasureEngine.pinMeasurement();
  assert.ok(edgePin && Math.abs(edgePin.distanceMm - 15) < 1e-4, 'Single-click edge must be pinnable');

  sb.MeasureEngine.clearActiveMeasurement(false);
  sb.MeasureEngine.handleUnifiedClick({
    type: 'circle',
    feature: { type: 'circle', center: [5, 5, 0], radius: 4, diameter: 8, normal: [0, 0, 1], isHole: true }
  });
  const holePin = sb.MeasureEngine.pinMeasurement();
  assert.ok(holePin && holePin.valueText.includes('8.00'), 'Single-click hole must be pinnable');

  sb.MeasureEngine.clearActiveMeasurement(false);
  sb.MeasureEngine.handleUnifiedClick({
    type: 'surface',
    subType: 'surface',
    point: new THREE.Vector3(0, 0, 5),
    normal: new THREE.Vector3(0, 0, 1),
    areaMm2: 200
  });
  const facePin = sb.MeasureEngine.pinMeasurement();
  assert.ok(facePin && facePin.valueText.includes('200'), 'Single-click planar face must be pinnable');
});

runTest('Test 7 (Wave 3): Parallel face-to-face dimension line spans perpendicular gap (proj2 -> e2.point)', () => {
  const sb = createSandbox(true);
  // Two parallel planes at z=0 and z=10, clicked at laterally offset points (0,0,0) and (20,0,10)
  sb.MeasureEngine.handleUnifiedClick({
    type: 'surface', subType: 'surface',
    point: new THREE.Vector3(0, 0, 0),
    normal: new THREE.Vector3(0, 0, 1),
    areaMm2: 100
  });
  sb.MeasureEngine.handleUnifiedClick({
    type: 'surface', subType: 'surface',
    point: new THREE.Vector3(20, 0, 10),
    normal: new THREE.Vector3(0, 0, -1),
    areaMm2: 100
  });
  const pin = sb.MeasureEngine.pinMeasurement();
  assert.ok(pin && pin.points.length === 2, 'Parallel face measurement must store 2 gap endpoints');
  // proj2 should be (20, 0, 0) and e2.point is (20, 0, 10) -> perpendicular across gap = 10mm!
  assert.ok(Math.abs(pin.points[0].x - 20) < 1e-4 && Math.abs(pin.points[0].z - 0) < 1e-4, `Expected proj2=(20,0,0), got ${pin.points[0].toArray()}`);
  assert.ok(Math.abs(pin.points[1].x - 20) < 1e-4 && Math.abs(pin.points[1].z - 10) < 1e-4, `Expected e2=(20,0,10), got ${pin.points[1].toArray()}`);
  assert.ok(Math.abs(pin.distanceMm - 10) < 1e-4, `Expected gap 10mm, got ${pin.distanceMm}`);
});

runTest('Test 8 (Wave 3): Connected-component BFS coplanar area respects cos(7 deg) & world scale; rubberband & pin geometry reused', () => {
  const sb = createSandbox(true);
  const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  box.scale.set(2, 2, 2); // 20x20x20 world box -> each face is 400 mm^2
  box.updateMatrixWorld(true);
  const area = sb.MeasureEngine.computeCoplanarArea(box, 0, new THREE.Vector3(1, 0, 0), new THREE.Vector3(10, 0, 0));
  assert.ok(Math.abs(area - 400) < 0.5, `Expected scaled face area ~400 mm^2, got ${area}`);

  // Rubberband reuse (zero GC churn)
  sb.MeasureEngine.updateRubberband(new THREE.Vector3(0, 0, 0), new THREE.Vector3(5, 0, 0));
  const rb1 = sb.rubberbandLine;
  const geom1 = rb1.geometry;
  sb.MeasureEngine.updateRubberband(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 5, 0));
  assert.strictEqual(sb.rubberbandLine, rb1, 'Rubberband Line must be reused');
  assert.strictEqual(sb.rubberbandLine.geometry, geom1, 'Rubberband BufferGeometry must be reused');
  sb.MeasureEngine.removeRubberband();
  assert.strictEqual(sb.rubberbandLine.visible, false, 'removeRubberband must hide without disposing');

  // Shared pin SphereGeometry
  const p1 = sb.MeasureEngine.drawPointPin(new THREE.Vector3(0, 0, 0));
  const p2 = sb.MeasureEngine.drawPointPin(new THREE.Vector3(5, 0, 0));
  assert.strictEqual(p1.geometry, p2.geometry, 'Pins must share a single SphereGeometry');
});

runTest('Test 9 (Wave 3): Geometric fixes — hole planar pitch, clamped point-to-edge, skew line distance, wall normal guard, BVH overlap point', () => {
  const sb = createSandbox(true);

  // 9a. Parallel hole planar pitch along X-axis (offset in X=10 axial, Y=20 radial -> planar pitch MUST be 20, not hypot(10,20)=22.36!)
  sb.MeasureEngine.handleUnifiedClick({
    type: 'circle',
    feature: { type: 'circle', center: [0, 0, 0], radius: 3, diameter: 6, normal: [1, 0, 0], isHole: true }
  });
  sb.MeasureEngine.handleUnifiedClick({
    type: 'circle',
    feature: { type: 'circle', center: [10, 20, 0], radius: 3, diameter: 6, normal: [1, 0, 0], isHole: true }
  });
  assert.ok(sb._domElements['measure-extra'].innerHTML.includes('Planar Pitch: <strong>20.00 mm</strong>'),
    `Expected Planar Pitch 20.00 mm (radialOffset), got: ${sb._domElements['measure-extra'].innerHTML}`);

  // 9b. Point-to-Edge clamped to segment endpoints [0, 1]
  sb.MeasureEngine.clearActiveMeasurement(false);
  sb.MeasureEngine.handleUnifiedClick({ type: 'point', subType: 'corner', point: new THREE.Vector3(15, 4, 0) });
  sb.MeasureEngine.handleUnifiedClick({ type: 'line', feature: { type: 'line', start: [0, 0, 0], end: [10, 0, 0], length: 10 } });
  const clampedPin = sb.MeasureEngine.pinMeasurement();
  // Clamped endpoint is (10,0,0), dist to (15,4,0) is hypot(5,4) = 6.4031 (NOT unclamped 4.0!)
  assert.ok(Math.abs(clampedPin.distanceMm - Math.hypot(5, 4)) < 1e-3, `Expected clamped dist ~6.403, got ${clampedPin.distanceMm}`);

  // 9c. True 3D skew line-to-line minimum distance + angle
  sb.MeasureEngine.clearActiveMeasurement(false);
  sb.MeasureEngine.handleUnifiedClick({ type: 'line', feature: { type: 'line', start: [0, 0, 0], end: [10, 0, 0], length: 10 } });
  sb.MeasureEngine.handleUnifiedClick({ type: 'line', feature: { type: 'line', start: [5, -5, 7], end: [5, 5, 7], length: 10 } });
  const skewPin = sb.MeasureEngine.pinMeasurement();
  assert.ok(Math.abs(skewPin.distanceMm - 7.0) < 1e-3, `Expected skew min distance 7.0mm, got ${skewPin.distanceMm}`);
  assert.ok(skewPin.valueText.includes('90.0°'), `Expected 90.0 deg angle, got ${skewPin.valueText}`);

  // 9d. Wall thickness rejects vertex/edge with no face normal cleanly
  sb.MeasureEngine.toggleWallThicknessMode(true);
  sb.MeasureEngine.clearActiveMeasurement(false);
  sb.MeasureEngine.handleUnifiedClick({ type: 'point', subType: 'corner', point: new THREE.Vector3(0, 0, 0) });
  assert.ok(sb._domElements['measure-dist'].innerText.includes('Select a surface face'), 'Wall thickness must reject clicks without face normal');
  sb.MeasureEngine.toggleWallThicknessMode(false);

  // 9e. measureMinClearance on intersecting meshes returns a point INSIDE the overlap region (not distant vertsA[0]!)
  const boxA = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial()); // [-10,10]^3
  const boxB = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial()); // [8,28] x [-10,10]^2
  boxA.position.set(0, 0, 0);
  boxB.position.set(18, 0, 0);
  boxA.updateMatrixWorld(true);
  boxB.updateMatrixWorld(true);
  const overlapRes = sb.MeasureEngine.measureMinClearance(boxA, boxB);
  assert.strictEqual(overlapRes.distanceMm, 0, 'Intersecting meshes must return distanceMm === 0');
  assert.ok(overlapRes.pointA.x >= 7.9 && overlapRes.pointA.x <= 10.1,
    `Intersection pointA.x must lie in overlap region [8, 10], got ${overlapRes.pointA.x}`);
});

runTest('Test 10 (Wave 3): Live CadStore unit refresh on pins, section-plane clipping & Pro Inspection Tools (3-Pt Angle, Arc Radius, Bounding Envelope)', () => {
  const sb = createSandbox(true);
  sb.MeasureEngine.dispose();
  const listeners = {};
  const storeState = { unit: 'mm', isMeasureActive: false };
  sb.CadStore = {
    on(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    off(ev, fn) { if (listeners[ev]) listeners[ev] = listeners[ev].filter(f => f !== fn); },
    emit(ev, payload) { (listeners[ev] || []).forEach(fn => fn(payload)); },
    get(k) { return k === 'currentUnit' ? storeState.unit : storeState[k]; },
    set(k, v) { if (k === 'currentUnit') storeState.unit = v; storeState[k] = v; },
    formatDimension(mm) {
      return storeState.unit === 'in' ? `${(mm / 25.4).toFixed(3)} in` : `${Number(mm).toFixed(2)} mm`;
    },
    convertFromMm(mm) { return storeState.unit === 'in' ? mm / 25.4 : mm; }
  };
  sb.MeasureEngine.initMeasureEngine();

  // Standalone CadStore (without legacy window.isMeasureActive proxy) must sync toggleMeasureMode(true/false)
  delete sb.isMeasureActive;
  sb.MeasureEngine.toggleMeasureMode(true);
  assert.strictEqual(storeState.isMeasureActive, true, 'toggleMeasureMode(true) must write CadStore isMeasureActive=true');
  assert.strictEqual(sb.MeasureEngine.isMeasureActive(), true, 'isMeasureActive() must return true with standalone CadStore');
  sb.MeasureEngine.toggleMeasureMode(false);
  assert.strictEqual(storeState.isMeasureActive, false, 'toggleMeasureMode(false) must write CadStore isMeasureActive=false');
  assert.strictEqual(sb.MeasureEngine.isMeasureActive(), false, 'isMeasureActive() must return false after toggleMeasureMode(false)');
  sb.MeasureEngine.toggleMeasureMode(true);

  // Pin a 25.4 mm measurement, then emit unitChanged -> must refresh to 1.000 in!
  const p = sb.MeasureEngine.pinMeasurement({
    title: 'Exact Inch',
    distanceMm: 25.4,
    points: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(25.4, 0, 0)]
  });
  assert.strictEqual(p.valueText, '25.40 mm');
  storeState.unit = 'in';
  sb.CadStore.emit('unitChanged', 'in');
  const refreshed = sb.MeasureEngine.getPinnedMeasurements().find(x => x.id === p.id);
  assert.strictEqual(refreshed.valueText, '1.000 in', `Expected live pin refresh to 1.000 in, got ${refreshed.valueText}`);
  storeState.unit = 'mm';

  // Section-plane awareness: point behind sectionPlane (x > 0 clipped by normal (-1,0,0), constant 0) is clipped!
  sb.isSectionActive = true;
  sb.sectionPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0); // keeps x <= 0
  const box = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  box.updateMatrixWorld(true);
  sb.modelGroup.add(box);
  assert.strictEqual(sb.MeasureEngine.isPointOccluded(new THREE.Vector3(5, 0, 0)), true, 'Clipped point (x=5) must be rejected by section plane');
  sb.isSectionActive = false;

  // Pro Tool 1: 3-Point Angle (exact 90 deg)
  const ang = sb.MeasureEngine.measureThreePointAngle(
    new THREE.Vector3(10, 0, 0),
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, 10, 0)
  );
  assert.ok(ang && Math.abs(ang.angleDeg - 90.0) < 1e-4, `Expected 90 deg, got ${ang && ang.angleDeg}`);

  // Pro Tool 2: Partial Arc / Fillet Radius (3 points on R=10 circle centered at (5,5,0))
  const arc = sb.MeasureEngine.measureThreePointArc(
    new THREE.Vector3(15, 5, 0),
    new THREE.Vector3(5 + 10 * Math.cos(Math.PI / 4), 5 + 10 * Math.sin(Math.PI / 4), 0),
    new THREE.Vector3(5, 15, 0)
  );
  assert.ok(arc && Math.abs(arc.radiusMm - 10.0) < 1e-3, `Expected R=10.0mm, got ${arc && arc.radiusMm}`);
  assert.ok(Math.abs(arc.center.x - 5.0) < 1e-3 && Math.abs(arc.center.y - 5.0) < 1e-3, 'Arc center must be (5, 5, 0)');

  // Pro Tool 3: 3D Bounding Envelope toggle
  const envOn = sb.MeasureEngine.toggleBoundingEnvelope(true);
  assert.strictEqual(envOn.active, true);
  assert.ok(Math.abs(envOn.sizeMm.x - 20) < 1e-3 && Math.abs(envOn.sizeMm.y - 20) < 1e-3);
  assert.ok(sb.measureGroup.getObjectByName('bounding_envelope_group'), 'Bounding envelope group must be added');
  const envOff = sb.MeasureEngine.toggleBoundingEnvelope(false);
  assert.strictEqual(envOff.active, false);
  assert.strictEqual(sb.measureGroup.getObjectByName('bounding_envelope_group'), undefined, 'Bounding envelope must be disposed on off');
});

console.log(`\nResults: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
