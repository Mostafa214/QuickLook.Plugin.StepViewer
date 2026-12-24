/**
 * test_v466_measure_v3_smart_matrix.js
 * Deterministic unit tests for Task T36 (MeasureEngine v3 Complete Smart CAD Matrix):
 *  - arc / cone / sphere centers indexed as subType='arc_center' (NEVER 'center')
 *  - 1-click inspection: Slot Arc, Symmetric & Asymmetric Planar Chamfers, Countersink Cone, Sphere
 *  - 2-click matrix: Slot Pitch/Overall/Width/Gap, Hole+Face Center/Min/Max, Angled Edge+Face, Chamfer+Top Dihedral, 3rd-click reset
 *  - Shift+Click multi-edge/arc cumulative Chain Length
 *  - Snap Filter ('face'/'edge'/'vertex') + Auto 5.5px narrow-feature yield to chamfer_surface
 *  - Unit switching (mm -> in) refreshes pinned arc, chamfer, cone, and sphere badges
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
  const el = {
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
      toggle: (c, f) => {
        const n = f === undefined ? !classes.has(c) : Boolean(f);
        if (n) classes.add(c); else classes.delete(c);
      },
      contains: (c) => classes.has(c)
    },
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: (ch) => { ch.parentNode = el; children.push(ch); return ch; },
    removeChild: (ch) => {
      const i = children.indexOf(ch);
      if (i >= 0) children.splice(i, 1);
    },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: () => {},
    querySelectorAll: () => []
  };
  return el;
}

function withMockDom(fn) {
  const prevDoc = global.document;
  const ids = [
    'measure-card',
    'measure-card-title',
    'measure-dist',
    'measure-deltas',
    'measure-extra',
    'measure-angle',
    'canvas-container',
    'measure-pins-list',
    'measure-tooltip'
  ];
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
  try {
    return fn({ map, badges });
  } finally {
    global.document = prevDoc;
  }
}

function makeArcPoints(cx, cy, cz, r, startDeg, endDeg, segs = 16) {
  const arr = new Float32Array((segs + 1) * 3);
  for (let i = 0; i <= segs; i++) {
    const a = THREE.MathUtils.degToRad(startDeg + (endDeg - startDeg) * (i / segs));
    arr[i * 3] = cx + Math.cos(a) * r;
    arr[i * 3 + 1] = cy + Math.sin(a) * r;
    arr[i * 3 + 2] = cz;
  }
  return arr;
}

console.log('\n=== T36: MeasureEngine v3 Smart CAD Matrix ===');

test('indexModelVertices isolates arc, cone, and sphere centers as arc_center (keeps center strictly for >=300 deg circles)', () => {
  const store = createCadStore();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  mesh.updateMatrixWorld(true);
  mesh.userData.brepFaces = [
    {
      id: 1,
      surfaceType: 'cylinder',
      cylinder: { isHole: true, radius: 4, diameter: 8, depth: 10, center: [0, 0, 0], axis: [0, 0, 1], arcSpanDeg: 360, isFullCircle: true }
    },
    {
      id: 2,
      surfaceType: 'cylinder',
      cylinder: { isHole: true, radius: 3, diameter: 6, depth: 10, center: [10, 0, 0], axis: [0, 0, 1], arcSpanDeg: 90, isFullCircle: false }
    },
    {
      id: 3,
      surfaceType: 'sphere',
      sphere: { center: [20, 0, 0], radius: 8, diameter: 16, isConcave: true }
    },
    {
      id: 4,
      surfaceType: 'cone',
      cone: { apex: [30, 0, 0], axis: [0, 0, 1], halfAngleDeg: 45, radiusMin: 3, radiusMax: 6, height: 3, isHole: true }
    }
  ];

  const arcPts = makeArcPoints(40, 0, 0, 5, 90, 270, 12);
  store.set('modelBodies', [{ id: 0, name: 'Multi', mesh, isHidden: false }], { silent: true });
  store.set('modelEdgeFeatures', [
    {
      type: 'arc',
      center: [40, 0, 0],
      normal: [0, 0, 1],
      radius: 5,
      diameter: 10,
      arcSpanDeg: 180,
      arcLength: 5 * Math.PI,
      start: [40, 5, 0],
      midpoint: [35, 0, 0],
      end: [40, -5, 0],
      isFullCircle: false,
      isHole: true,
      isSlotEnd: true,
      points: arcPts,
      bodyId: 0,
      mesh
    }
  ], { silent: true });

  const eng = createMeasureEngine({ store });
  const verts = eng.indexModelVertices();

  assert.equal(verts.filter((v) => v.subType === 'center').length, 1, 'Only full 360-deg cylinder should be subType=center');
  assert.equal(verts.filter((v) => v.subType === 'arc_center').length, 4, 'Partial cyl, sphere, cone, and arc feature must be subType=arc_center');
  assert.ok(verts.some((v) => v.subType === 'arc_center' && v.label === 'Sphere Center'));
  assert.ok(verts.some((v) => v.subType === 'arc_center' && v.label === 'Cone Center'));
  assert.ok(verts.some((v) => v.subType === 'arc_center' && v.label === 'Arc Center'));

  eng.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('1-click smart inspection covers Slot Arc, Symmetric & Asymmetric Chamfer, Countersink Cone, and Sphere', () => {
  withMockDom(({ map }) => {
    const store = createCadStore();
    const mg = new THREE.Group();
    const eng = createMeasureEngine({ store, getMeasureGroup: () => mg });

    // Slot Arc
    const slotPts = makeArcPoints(0, 0, 0, 5, 90, 270, 12);
    eng.handleUnifiedClick({
      type: 'arc',
      feature: {
        type: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 5,
        diameter: 10,
        arcSpanDeg: 180,
        arcLength: Math.PI * 5,
        start: [0, 5, 0],
        midpoint: [-5, 0, 0],
        end: [0, -5, 0],
        isHole: true,
        isSlotEnd: true,
        points: slotPts
      },
      point: new THREE.Vector3(-5, 0, 0),
      center: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 0, 1),
      radius: 5,
      diameter: 10,
      arcSpanDeg: 180,
      arcLength: Math.PI * 5,
      isHole: true,
      isSlotEnd: true
    });
    assert.equal(map.get('measure-card-title').innerText, 'Slot End Arc');
    assert.equal(map.get('measure-dist').innerText, 'R 5.00 mm (Ø 10.00 mm)');
    assert.ok(map.get('measure-deltas').innerHTML.includes('Sweep: <strong>180&deg;</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('15.71 mm'));
    assert.ok(mg.children.some((c) => c.userData && c.userData.isRadiusLeader), 'Arc inspection must draw radius leader line');
    const arcPin = eng.pinMeasurement();
    assert.ok(arcPin && arcPin.canonical.kind === 'arc');
    eng.clearActiveMeasurement(false);

    // Symmetric 45 deg Chamfer
    eng.handleUnifiedClick({
      type: 'chamfer_surface',
      point: new THREE.Vector3(10, 0, 10),
      normal: new THREE.Vector3(0, 0.7071, 0.7071),
      areaMm2: 56.57,
      chamfer: {
        leg1: 2,
        leg2: 2,
        size: 2,
        bevelWidth: 2.828,
        stripLength: 20,
        angleDeg: 45,
        parentAngleDeg: 90,
        isSymmetric45: true,
        pMinWidth: new THREE.Vector3(10, -1, 11),
        pMaxWidth: new THREE.Vector3(10, 1, 9),
        center: new THREE.Vector3(10, 0, 10)
      }
    });
    assert.equal(map.get('measure-card-title').innerText, 'Planar Chamfer');
    assert.equal(map.get('measure-dist').innerText, 'C 2.00 mm x 45°');
    assert.ok(map.get('measure-deltas').innerHTML.includes('2.83 mm'));
    const symPin = eng.pinMeasurement();
    assert.ok(symPin && symPin.canonical.kind === 'chamfer');
    eng.clearActiveMeasurement(false);

    // Asymmetric Chamfer
    eng.handleUnifiedClick({
      type: 'chamfer_surface',
      point: new THREE.Vector3(10, 0, 10),
      normal: new THREE.Vector3(0, 0.5547, 0.8321),
      areaMm2: 72.11,
      chamfer: {
        leg1: 2,
        leg2: 3,
        size: 2,
        bevelWidth: 3.606,
        stripLength: 20,
        angleDeg: 33.69,
        parentAngleDeg: 90,
        isSymmetric45: false,
        pMinWidth: new THREE.Vector3(10, -1, 11),
        pMaxWidth: new THREE.Vector3(10, 2, 9),
        center: new THREE.Vector3(10, 0.5, 10)
      }
    });
    assert.equal(map.get('measure-dist').innerText, '2.00 mm x 3.00 mm (33.7°)');
    const asymPin = eng.pinMeasurement();
    assert.ok(asymPin && asymPin.canonical.kind === 'chamfer');
    eng.clearActiveMeasurement(false);

    // 90 deg Countersink Cone
    eng.handleUnifiedClick({
      type: 'cone_surface',
      point: new THREE.Vector3(4.5, 0, 4.5),
      normal: new THREE.Vector3(-0.7071, 0, 0.7071),
      apex: new THREE.Vector3(0, 0, 0),
      axis: new THREE.Vector3(0, 0, 1),
      center: new THREE.Vector3(0, 0, 4.5),
      halfAngleDeg: 45,
      includedAngleDeg: 90,
      radiusMin: 3,
      radiusMax: 6,
      diameterMin: 6,
      diameterMax: 12,
      height: 3,
      chamferLeg: 3,
      isHole: true,
      isCountersink: true,
      isChamfer45: true
    });
    assert.ok(map.get('measure-card-title').innerText.includes('Countersink'));
    assert.ok(map.get('measure-dist').innerText.includes('C 3.00 mm x 45°'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Ø Max: <strong>12.00 mm</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Ø Min: <strong>6.00 mm</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Depth: <strong>3.00 mm</strong>'));
    const conePin = eng.pinMeasurement();
    assert.ok(conePin && conePin.canonical.kind === 'cone');
    eng.clearActiveMeasurement(false);

    // Concave Sphere
    eng.handleUnifiedClick({
      type: 'sphere_surface',
      point: new THREE.Vector3(8, 0, 0),
      center: new THREE.Vector3(0, 0, 0),
      radius: 8,
      diameter: 16,
      isConcave: true
    });
    assert.equal(map.get('measure-card-title').innerText, 'Spherical Corner Fillet');
    assert.equal(map.get('measure-dist').innerText, 'R 8.00 mm (Ø 16.00 mm)');
    const spherePin = eng.pinMeasurement();
    assert.ok(spherePin && spherePin.canonical.kind === 'sphere');

    // Unit switch mm -> in updates all pinned new canonical kinds cleanly
    store.set('currentUnit', 'in');
    assert.ok(arcPin.valueText.includes('in'), 'Pinned arc must convert to inches');
    assert.ok(symPin.valueText.includes('in'), 'Pinned symmetric chamfer must convert to inches');
    assert.ok(asymPin.valueText.includes('in'), 'Pinned asymmetric chamfer must convert to inches');
    assert.ok(conePin.valueText.includes('in'), 'Pinned cone must convert to inches');
    assert.ok(spherePin.valueText.includes('in'), 'Pinned sphere must convert to inches');

    eng.dispose();
  });
});

test('2-click smart pairwise matrix: Slot pair, Hole+Parallel Face, Angled Edge+Face, Chamfer+Top, 3rd-click reset', () => {
  withMockDom(({ map }) => {
    const store = createCadStore();
    const mg = new THREE.Group();
    const eng = createMeasureEngine({ store, getMeasureGroup: () => mg });

    // Slot Arc + Slot Arc (20 mm C-C, R = 5 mm)
    const slot1 = {
      type: 'arc',
      center: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 0, 1),
      radius: 5,
      diameter: 10,
      arcSpanDeg: 180,
      arcLength: Math.PI * 5,
      isHole: true,
      isSlotEnd: true,
      feature: { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 5, arcSpanDeg: 180, isHole: true, isSlotEnd: true }
    };
    const slot2 = {
      type: 'arc',
      center: new THREE.Vector3(20, 0, 0),
      normal: new THREE.Vector3(0, 0, 1),
      radius: 5,
      diameter: 10,
      arcSpanDeg: 180,
      arcLength: Math.PI * 5,
      isHole: true,
      isSlotEnd: true,
      feature: { type: 'arc', center: [20, 0, 0], normal: [0, 0, 1], radius: 5, arcSpanDeg: 180, isHole: true, isSlotEnd: true }
    };
    eng.handleUnifiedClick(slot1);
    eng.handleUnifiedClick(slot2);
    assert.equal(map.get('measure-card-title').innerText, 'Slot Pitch & Overall Length');
    assert.ok(map.get('measure-dist').innerText.includes('Pitch: 20.00 mm'));
    assert.ok(map.get('measure-dist').innerText.includes('Overall: 30.00 mm'));
    assert.ok(map.get('measure-extra').innerHTML.includes('Slot Width:</strong> 10.00 mm'));
    assert.ok(map.get('measure-extra').innerHTML.includes('Min Inner Gap:</strong> 10.00 mm'));

    const pinned = eng.pinMeasurement();
    assert.ok(pinned);

    // Hole + Parallel Face (dist = 15, R = 5 -> Center 15, Min 10, Max 20)
    eng.handleUnifiedClick({
      type: 'cylinder',
      center: new THREE.Vector3(0, 15, 0),
      axis: new THREE.Vector3(0, 0, 1),
      radius: 5,
      diameter: 10,
      depth: 10,
      isHole: true,
      point: new THREE.Vector3(0, 15, 0)
    });
    eng.handleUnifiedClick({
      type: 'surface',
      point: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 1, 0),
      areaMm2: 100
    });
    assert.ok(map.get('measure-deltas').innerHTML.includes('Center: <strong>15.00 mm</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Min: <strong>10.00 mm</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Max: <strong>20.00 mm</strong>'));

    // Angled Straight Edge + Planar Face (30 deg tilt)
    const sin30 = 0.5;
    const cos30 = Math.sqrt(3) / 2;
    eng.handleUnifiedClick({
      type: 'line',
      point: new THREE.Vector3(0, 10, 0),
      feature: {
        type: 'line',
        start: [0, 5, 0],
        end: [20 * cos30, 5 + 20 * sin30, 0]
      }
    });
    eng.handleUnifiedClick({
      type: 'surface',
      point: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 1, 0),
      areaMm2: 200
    });
    assert.ok(map.get('measure-dist').innerText.includes('30.0°'), `Expected 30.0° angle, got ${map.get('measure-dist').innerText}`);
    assert.ok(map.get('measure-deltas').innerHTML.includes('Min: <strong>5.00 mm</strong>'));
    assert.ok(map.get('measure-deltas').innerHTML.includes('Max: <strong>15.00 mm</strong>'));

    // Chamfer Face + Adjacent Top Face (45 deg dihedral)
    eng.handleUnifiedClick({
      type: 'chamfer_surface',
      point: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, Math.SQRT1_2, Math.SQRT1_2),
      chamfer: { leg1: 2, leg2: 2, size: 2, bevelWidth: 2.83, stripLength: 20, angleDeg: 45, parentAngleDeg: 90, isSymmetric45: true }
    });
    eng.handleUnifiedClick({
      type: 'surface',
      point: new THREE.Vector3(0, 0, 10),
      normal: new THREE.Vector3(0, 0, 1),
      areaMm2: 400
    });
    assert.equal(map.get('measure-card-title').innerText, 'Face-to-Face Dihedral Angle');
    assert.ok(map.get('measure-dist').innerText.includes('45.0° (135.0° suppl)'));

    // 3rd click cleanly resets into a fresh 1st-click inspection while preserving pinned dimensions
    eng.handleUnifiedClick({
      type: 'point',
      subType: 'corner',
      point: new THREE.Vector3(1, 2, 3)
    });
    assert.equal(map.get('measure-card-title').innerText, 'Point 1 Selected');
    assert.equal(eng.getPinnedMeasurements().length, 1, 'Pinned measurement must survive 3rd-click reset');

    eng.dispose();
  });
});

test('Shift+Click accumulates multi-edge/arc Chain Length (20 + 20 + 15.71 = 55.71 mm)', () => {
  withMockDom(({ map }) => {
    const store = createCadStore();
    const mg = new THREE.Group();
    const eng = createMeasureEngine({ store, getMeasureGroup: () => mg });

    const line1 = {
      type: 'line',
      feature: { type: 'line', start: [0, 0, 0], end: [20, 0, 0] },
      point: new THREE.Vector3(10, 0, 0)
    };
    const line2 = {
      type: 'line',
      feature: { type: 'line', start: [20, 10, 0], end: [0, 10, 0] },
      point: new THREE.Vector3(10, 10, 0)
    };
    const arc1 = {
      type: 'arc',
      feature: {
        type: 'arc',
        center: [20, 5, 0],
        normal: [0, 0, 1],
        radius: 5,
        arcSpanDeg: 180,
        arcLength: Math.PI * 5,
        start: [20, 0, 0],
        end: [20, 10, 0],
        midpoint: [25, 5, 0],
        isHole: true,
        isSlotEnd: true,
        points: makeArcPoints(20, 5, 0, 5, -90, 90, 12)
      },
      point: new THREE.Vector3(25, 5, 0)
    };

    eng.handleUnifiedClick(line1, { shiftKey: false });
    eng.handleUnifiedClick(line2, { shiftKey: true });
    eng.handleUnifiedClick(arc1, { shiftKey: true });

    assert.equal(map.get('measure-card-title').innerText, 'Chain Length (Multi-Edge)');
    assert.equal(map.get('measure-dist').innerText, 'Total: 55.71 mm');
    assert.ok(map.get('measure-deltas').innerHTML.includes('3 segments'));

    eng.dispose();
  });
});

test('Snap Filter restricts tiers & Auto mode yields to chamfer_surface when >5.5px from straight edge', () => {
  const store = createCadStore();
  // Create a flat chamfer quad facing +Z centered at (0,0,0), spanning X:[-10,10], Y:[-10,10]
  const quadGeom = new THREE.PlaneGeometry(20, 20);
  const quadMesh = new THREE.Mesh(quadGeom, new THREE.MeshStandardMaterial());
  quadMesh.updateMatrixWorld(true);
  quadMesh.userData.brepFaces = [
    {
      id: 1,
      surfaceType: 'plane',
      normal: [0, 0, 1],
      triangles: [0, 1],
      chamfer: {
        leg1: 2,
        leg2: 2,
        size: 2,
        bevelWidth: 2.828,
        stripLength: 20,
        angleDeg: 45,
        parentAngleDeg: 90,
        isSymmetric45: true,
        pMinWidth: [0, -1, 0],
        pMaxWidth: [0, 1, 0],
        center: [0, 0, 0]
      }
    }
  ];

  const mg = new THREE.Group();
  mg.add(quadMesh);

  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  const rend = {
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }) }
  };

  store.set('isMeasureActive', true, { silent: true });
  store.set('modelBodies', [{ id: 0, name: 'ChamferQuad', mesh: quadMesh, isHidden: false }], { silent: true });
  // Straight edge along Y = 0
  store.set('modelEdgeFeatures', [
    { type: 'line', start: [-10, 0, 0], end: [10, 0, 0], bodyId: 0, mesh: quadMesh }
  ], { silent: true });

  const eng = createMeasureEngine({
    store,
    getModelGroup: () => mg,
    getCamera: () => cam,
    getRenderer: () => rend
  });
  eng.indexModelVertices();

  // Pointer 30px right of midpoint and 7px above the straight edge (400+30, 400-7)
  const testEvt = { clientX: 430, clientY: 393 };
  // Pointer 7px above the midpoint at (400, 393)
  const vertexEvt = { clientX: 400, clientY: 393 };

  // Auto mode: 7px from line over chamfer_surface must yield to chamfer_surface!
  store.set('measureSnapFilter', 'auto', { silent: true });
  const autoSnap = eng.findSnapTarget(testEvt);
  assert.ok(autoSnap, 'Expected snap in auto mode');
  assert.equal(autoSnap.type, 'chamfer_surface', 'Auto mode must yield to chamfer_surface when >5.5px from straight edge');

  // Face filter: always snaps to chamfer_surface
  store.set('measureSnapFilter', 'face', { silent: true });
  const faceSnap = eng.findSnapTarget({ clientX: 400, clientY: 400 });
  assert.ok(faceSnap && faceSnap.type === 'chamfer_surface', 'Face filter must skip vertices/edges');

  // Edge filter: snaps only to the line edge even at 7px away
  store.set('measureSnapFilter', 'edge', { silent: true });
  const edgeSnap = eng.findSnapTarget(testEvt);
  assert.ok(edgeSnap && edgeSnap.type === 'line', 'Edge filter must return straight line edge');

  // Vertex filter: pointer 7px from midpoint snaps to vertex/midpoint (14px radius)
  store.set('measureSnapFilter', 'vertex', { silent: true });
  const vSnap = eng.findSnapTarget(vertexEvt);
  assert.ok(vSnap && vSnap.type === 'point' && vSnap.subType === 'midpoint', 'Vertex filter must snap to midpoint within 14px');

  eng.dispose();
  quadGeom.dispose();
  quadMesh.material.dispose();
});

test('6. Concave internal fillet arc (isConcave=true, isHole=false) displays Internal Fillet Radius', () => {
  withMockDom((els) => {
    const store = createCadStore();
    store.set('isMeasureActive', true, { silent: true });
    const eng = createMeasureEngine({ store, getModelGroup: () => new THREE.Group() });
    const filletArc = {
      type: 'arc',
      feature: {
        type: 'arc',
        center: [0, 0, 0],
        normal: [0, 0, 1],
        radius: 3,
        diameter: 6,
        arcSpanDeg: 90,
        arcLength: 3 * Math.PI * 0.5,
        midpoint: [3 * Math.SQRT1_2, 3 * Math.SQRT1_2, 0],
        isHole: false,
        isConcave: true,
        isFullCircle: false
      },
      point: new THREE.Vector3(3 * Math.SQRT1_2, 3 * Math.SQRT1_2, 0),
      center: new THREE.Vector3(0, 0, 0),
      normal: new THREE.Vector3(0, 0, 1),
      radius: 3,
      diameter: 6,
      arcSpanDeg: 90,
      arcLength: 3 * Math.PI * 0.5,
      isHole: false,
      isConcave: true
    };
    eng.handleUnifiedClick(filletArc);
    assert.equal(document.getElementById('measure-card-title').innerText, 'Internal Fillet Radius');
    assert.ok(document.getElementById('measure-dist').innerText.includes('R 3.00 mm'));
    eng.dispose();
  });
});

console.log(`\nALL ${passed} T36 MEASURE V3 SMART MATRIX TESTS PASSED\n`);
