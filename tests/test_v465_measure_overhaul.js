/**
 * test_v465_measure_overhaul.js
 * Unit tests for Task T25 (MeasureEngine v2 Overhaul):
 *  - 0-arg indexModelVertices() + _getFeatureMesh via feat.mesh / feat.bodyId
 *  - findSnapTarget skips hidden bodies (mesh.visible === false)
 *  - Partial cylindrical arc (isFullCircle: false) reports Fillet / Arc R..., NOT Hole Ø
 *  - isWallThicknessMode bypasses vertex/edge snap & sub-mode exit restores Smart Measure
 *  - clearActiveMeasurement preserves pins; clearAllPins clears pins; modelCleared clears all
 *  - unitChanged refreshes active unpinned readout; pin badge respects postHostMessage fallback
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const THREE = require('three');

const { createCadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createMeasureEngine } = require(path.join(__dirname, '../src/web/tools/measureEngine.js'));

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

function makeEl(id = '') {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  return {
    id,
    style: {},
    innerText: '',
    innerHTML: '',
    textContent: '',
    className: '',
    children,
    parentNode: null,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, f) => { const n = f === undefined ? !classes.has(c) : Boolean(f); if (n) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c)
    },
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: (ch) => { ch.parentNode = this; children.push(ch); return ch; },
    removeChild: (ch) => { const i = children.indexOf(ch); if (i >= 0) children.splice(i, 1); },
    addEventListener: (ev, fn) => { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); },
    removeEventListener: () => {},
    querySelectorAll: () => [],
    dispatchClick: () => {
      for (const fn of (listeners.get('click') || [])) fn({ stopPropagation: () => {} });
    }
  };
}

function withMockDom(ids, fn) {
  const prevDoc = global.document;
  const prevNav = global.navigator;
  const map = new Map();
  for (const id of ids) map.set(id, makeEl(id));
  const badges = [];
  global.document = {
    body: makeEl('body'),
    getElementById: (id) => map.get(id) || null,
    createElement: (tag) => {
      const el = makeEl(`dyn-${tag}`);
      badges.push(el);
      return el;
    },
    querySelectorAll: () => []
  };
  let clipWrites = 0;
  Object.defineProperty(global, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: () => {
          clipWrites++;
          return Promise.resolve();
        }
      }
    }
  });
  try {
    return fn({ map, badges, getClipWrites: () => clipWrites });
  } finally {
    global.document = prevDoc;
    if (prevNav === undefined) delete global.navigator;
    else Object.defineProperty(global, 'navigator', { configurable: true, value: prevNav });
  }
}

console.log('\n=== T25: MeasureEngine v2 Overhaul ===');

test('0-arg indexModelVertices indexes modelBodies & skips partial arcs (<300 deg)', () => {
  const store = createCadStore();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  mesh.position.set(100, 0, 0);
  mesh.updateMatrixWorld(true);
  mesh.userData.brepFaces = [
    { id: 1, surfaceType: 'cylinder', cylinder: { isHole: true, radius: 5, diameter: 10, depth: 10, center: [2, 2, 0], axis: [0, 0, 1], arcSpanDeg: 360, isFullCircle: true } },
    { id: 2, surfaceType: 'cylinder', cylinder: { isHole: true, radius: 3, diameter: 6, depth: 10, center: [4, 4, 0], axis: [0, 0, 1], arcSpanDeg: 90, isFullCircle: false } }
  ];
  store.set('modelBodies', [{ id: 0, name: 'Part', mesh, isHidden: false }], { silent: true });
  store.set('modelEdgeFeatures', [
    { type: 'line', start: [0, 0, 0], end: [10, 0, 0], bodyId: 0, mesh }
  ], { silent: true });

  const eng = createMeasureEngine({ store });
  const verts = eng.indexModelVertices();
  assert.ok(verts.length >= 4, '0-arg indexModelVertices must index endpoints, midpoint, and full cylinder');
  assert.equal(verts.filter((v) => v.subType === 'center').length, 1, 'Partial 90-deg arc must NOT be indexed as Hole Center');
  eng.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('findSnapTarget skips hidden bodies and isWallThicknessMode bypasses vertex snaps', () => {
  const store = createCadStore();
  const hiddenMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  hiddenMesh.visible = false;
  hiddenMesh.updateMatrixWorld(true);
  const visibleMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  visibleMesh.visible = true;
  visibleMesh.updateMatrixWorld(true);

  const mg = new THREE.Group();
  mg.add(hiddenMesh);
  mg.add(visibleMesh);

  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  cam.position.set(0, 0, 80);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  const rend = {
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) }
  };

  store.set('isMeasureActive', true, { silent: true });
  store.set('modelBodies', [
    { id: 0, name: 'Hidden', mesh: hiddenMesh, isHidden: true },
    { id: 1, name: 'Visible', mesh: visibleMesh, isHidden: false }
  ], { silent: true });
  store.set('modelEdgeFeatures', [
    { type: 'line', start: [0, 0, 10], end: [5, 0, 10], bodyId: 0, mesh: hiddenMesh }
  ], { silent: true });

  const eng = createMeasureEngine({
    store,
    getModelGroup: () => mg,
    getCamera: () => cam,
    getRenderer: () => rend
  });
  eng.indexModelVertices();

  // Clicking center should NOT snap to the hidden mesh's vertex at (0,0,10)
  const snap = eng.findSnapTarget({ clientX: 400, clientY: 300 });
  assert.ok(snap && snap.mesh === visibleMesh, 'Snap must skip hidden body and hit visible surface');

  // Wall thickness mode bypasses vertices completely and delegates to probeWallThicknessRay
  let delegated = false;
  const engWall = createMeasureEngine({
    store,
    getModelGroup: () => mg,
    getCamera: () => cam,
    getRenderer: () => rend,
    wallThicknessEngine: {
      probeWallThicknessRay: (pt) => {
        delegated = true;
        return { hit: true, thicknessMm: 2.5, exitPoint: pt.clone() };
      }
    }
  });
  engWall.toggleWallThicknessMode(true);
  assert.equal(engWall.getActiveSubMode(), 'wall');
  const wallRes = engWall.measureWallThickness(new THREE.Vector3(0, 0, 10), new THREE.Vector3(0, 0, 1), visibleMesh);
  assert.equal(delegated, true);
  assert.equal(wallRes.thicknessMm, 2.5);

  withMockDom(['measure-card-title', 'measure-dist'], ({ map }) => {
    engWall.toggleWallThicknessMode(false);
    assert.equal(engWall.getActiveSubMode(), null);
    assert.equal(map.get('measure-card-title').innerText, 'Smart Measure');
    assert.equal(map.get('measure-dist').innerText, 'Select Point, Edge, or Hole');
  });

  eng.dispose();
  engWall.dispose();
  hiddenMesh.geometry.dispose();
  visibleMesh.geometry.dispose();
});

test('arc_surface displays Fillet / Arc R..., clearActiveMeasurement preserves pins, clearAllPins & modelCleared clear pins', () => {
  withMockDom(['measure-card', 'measure-card-title', 'measure-dist', 'measure-deltas', 'measure-extra', 'measure-angle', 'canvas-container', 'measure-pins-list'], ({ map, badges, getClipWrites }) => {
    const store = createCadStore();
    const mg = new THREE.Group();
    let hostPostResult = true;
    const eng = createMeasureEngine({
      store,
      getMeasureGroup: () => mg,
      postHostMessage: () => hostPostResult
    });
    assert.equal(eng.getPinnedMeasurements().length, 0);

    // Partial arc surface click shows Fillet / Arc R... (NOT Hole Ø!)
    eng.handleUnifiedClick({
      type: 'arc_surface',
      label: 'Fillet / Concave Arc',
      point: new THREE.Vector3(1, 2, 3),
      radius: 4.5,
      arcSpanDeg: 90,
      isFullCircle: false
    });
    assert.equal(map.get('measure-card-title').innerText, 'Fillet / Concave Arc');
    assert.ok(map.get('measure-dist').innerText.startsWith('R 4.50'));

    // Unit change refreshes active unpinned readout!
    store.set('currentUnit', 'in');
    assert.ok(map.get('measure-dist').innerText.includes('in'), 'Active unpinned readout must update on unitChanged');
    store.set('currentUnit', 'mm');

    // Pin creates NO 3D Sprite (only DOM badge)
    const pin = eng.pinMeasurement();
    assert.ok(pin);
    assert.equal(pin.group.children.filter((c) => c && c.isSprite).length, 0, 'Pinned 3D group must NOT duplicate label sprite');
    assert.equal(mg.userData.isViewportHelper, true, 'measureGroup must be tagged isViewportHelper=true');

    // Pin badge click respects Ban #7 (postHostMessage true -> zero clipboard write)
    const badgeEl = badges.find((b) => b.className === 'measure-pin-badge');
    assert.ok(badgeEl);
    badgeEl.dispatchClick();
    assert.equal(getClipWrites(), 0, 'Must NOT call clipboard.writeText when postHostMessage returns true');
    hostPostResult = false;
    badgeEl.dispatchClick();
    assert.equal(getClipWrites(), 1, 'Must fall back to clipboard.writeText when postHostMessage returns false');

    // clearActiveMeasurement preserves pins
    eng.clearActiveMeasurement(false);
    assert.equal(eng.getPinnedMeasurements().length, 1);

    // clearAllPins clears pins
    eng.clearAllPins();
    assert.equal(eng.getPinnedMeasurements().length, 0);

    // modelCleared clears pins automatically
    eng.pinMeasurement({ title: 'Test', valueText: '10 mm', points: [new THREE.Vector3(0, 0, 0)] });
    assert.equal(eng.getPinnedMeasurements().length, 1);
    store.emit('modelCleared', {});
    assert.equal(eng.getPinnedMeasurements().length, 0);

    eng.dispose();
  });
});

console.log(`\nPassed ${passed} tests.\n`);
