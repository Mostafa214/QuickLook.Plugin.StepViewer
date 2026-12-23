/**
 * QuickLook CAD Studio v4.6.5 - Analysis & Wall Thickness DFM Test Suite (T24)
 *
 * Covers:
 * 1. Wall thickness shader aValid + safe sentinel + tonemapping/colorspace + probeWallThicknessRay grazing rejection
 * 2. cadAnalysisEngine.resetAnalysisState() clearing all 6 active modes, gizmos, legends & #collision-results DOM on modelCleared
 * 3. Overhang 6 signed cardinal vectors (-Z, -Y, +X, -X) + mirrored detSign + formatted overhangArea
 * 4. Interference check guards (Exploded View > 0%, single body < 2, open shell warning) + clearCollisionHighlights({ clearResults: true })
 * 5. CoM updates on materialsChanged, uses computeAssemblyMassSummary, toggles #btn-toggle-com.active & CSS classes (no inline #eab308)
 * 6. Manifold reports invertedOrientationCount (eSameDir) alongside naked & non-manifold edges with amber overlay
 * 7. Switching Overhang -> Draft keeps button .active & aria-pressed synchronized + materialPipeline L5 routing
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const loadCadStore = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', 'cadStore.js')).href);
const loadMaterialPipeline = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', 'materialPipeline.js')).href);
const loadWallThickness = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'wallThicknessEngine.js')).href);
const loadAnalysis = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'cadAnalysisEngine.js')).href);

function createMockElement(id, tagName = 'div') {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  return {
    id,
    tagName: tagName.toUpperCase(),
    style: {},
    dataset: {},
    innerHTML: '',
    innerText: '',
    textContent: '',
    value: '',
    options: [],
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains: (c) => classes.has(c)
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    appendChild: () => {},
    dispatchEvent: (ev) => {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    },
    closest: () => null
  };
}

function installMockDocument(elementIds) {
  const prevDoc = globalThis.document;
  const elements = new Map();
  for (const id of elementIds) {
    const tag = id.includes('select') ? 'select' : (id.startsWith('btn-') ? 'button' : 'div');
    elements.set(id, createMockElement(id, tag));
  }
  const mockDoc = {
    body: createMockElement('body', 'body'),
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => createMockElement(`dyn-${tag}`, tag)
  };
  globalThis.document = mockDoc;
  return {
    elements,
    restore: () => {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }
  };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('T24-1: wallThicknessEngine uses aValid + safe sentinel, includes tonemapping/colorspace fragments, routes through materialPipeline & rejects grazing side-wall hits', async () => {
  const dom = installMockDocument([
    'wall-thickness-stats',
    'wall-thickness-legend',
    'wt-legend-thin-label',
    'wt-legend-warn-label',
    'wt-legend-safe-label',
    'wall-thickness-probe-readout'
  ]);
  try {
    const { createCadStore } = await loadCadStore();
    const { createMaterialPipeline } = await loadMaterialPipeline();
    const {
      createWallThicknessEngine,
      WALL_THICKNESS_VERTEX_SHADER,
      WALL_THICKNESS_FRAGMENT_SHADER,
      probeWallThicknessRay
    } = await loadWallThickness();

    assert.ok(WALL_THICKNESS_VERTEX_SHADER.includes('attribute float aValid'), 'Vertex shader must declare aValid attribute');
    assert.ok(WALL_THICKNESS_VERTEX_SHADER.includes('varying float vValid'), 'Vertex shader must pass vValid varying');
    assert.ok(WALL_THICKNESS_FRAGMENT_SHADER.includes('vValid < 0.5'), 'Fragment shader must gate unbounded fragments on vValid < 0.5');
    assert.ok(WALL_THICKNESS_FRAGMENT_SHADER.includes('#include <tonemapping_fragment>'), 'Fragment shader must include tonemapping_fragment');
    assert.ok(WALL_THICKNESS_FRAGMENT_SHADER.includes('#include <colorspace_fragment>'), 'Fragment shader must include colorspace_fragment');

    const store = createCadStore();
    const openPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(20, 20),
      new THREE.MeshStandardMaterial({ color: 0x64748b })
    );
    openPlane.name = 'OpenPlane';

    // Build an L-shaped grazing wall mesh: horizontal face at z=0 with normal +Z, side wall at x=1 with normal -X
    const grazingGeom = new THREE.BufferGeometry();
    grazingGeom.setAttribute('position', new THREE.Float32BufferAttribute([
      0, -5, -10,  0, 5, -10,  0, -5, 10,
      0, 5, -10,   0, 5, 10,   0, -5, 10
    ], 3));
    grazingGeom.computeVertexNormals();
    const grazingWall = new THREE.Mesh(grazingGeom, new THREE.MeshStandardMaterial());
    const grazingHit = probeWallThicknessRay(
      new THREE.Vector3(0.05, 0, 0),
      new THREE.Vector3(0, 0, 1),
      grazingWall
    );
    assert.equal(grazingHit, null, 'probeWallThicknessRay must reject perpendicular grazing side-wall hits');

    // Valid closed box probe check
    const plate = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 4), new THREE.MeshStandardMaterial({ color: 0x60a5fa }));
    const plateHit = probeWallThicknessRay(
      new THREE.Vector3(0, 0, 2),
      new THREE.Vector3(0, 0, 1),
      plate
    );
    assert.ok(plateHit !== null && Math.abs(plateHit - 4.0) <= 0.1, `Expected 4.0 mm hit on box plate, got ${plateHit}`);

    const pipeline = createMaterialPipeline({
      getModelBodies: () => [{ id: 0, name: 'OpenPlane', mesh: openPlane }]
    });
    pipeline.registerBody({ id: 0, name: 'OpenPlane', mesh: openPlane });

    const wt = createWallThicknessEngine({
      store,
      materialPipeline: pipeline,
      getModelBodies: () => [{ id: 0, name: 'OpenPlane', mesh: openPlane }]
    });

    wt.toggleWallThicknessHeatmap(true, { minMm: 2.0, targetMm: 4.0, sync: true });
    assert.equal(wt.isActive(), true);
    assert.equal(openPlane.material, wt.getActiveMaterial(), 'Heatmap must be routed through materialPipeline');

    const aValid = openPlane.geometry.getAttribute('aValid');
    const aThickness = openPlane.geometry.getAttribute('aThickness');
    assert.ok(aValid && aThickness, 'aValid and aThickness attributes must be attached');
    for (let i = 0; i < aValid.count; i++) {
      assert.equal(aValid.getX(i), 0.0, 'Open plane vertices must have aValid === 0.0');
      assert.ok(aThickness.getX(i) >= 8.0, `Unbounded vertices must use safe sentinel >= targetMm*2.0 (8.0), got ${aThickness.getX(i)}`);
    }

    // Unit change refreshes legend & stats formatting
    store.set('currentUnit', 'in');
    assert.ok(dom.elements.get('wt-legend-thin-label').textContent.includes('in'), 'Legend must format thresholds in active unit');

    wt.toggleWallThicknessHeatmap(false);
    assert.notEqual(openPlane.material, wt.getActiveMaterial());
    wt.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-2: cadAnalysisEngine.resetAnalysisState() clears all 6 active modes, gizmos, legends & #collision-results DOM on modelCleared', async () => {
  const dom = installMockDocument([
    'collision-results',
    'com-coords-readout',
    'draft-angle-legend',
    'draft-controls-panel',
    'overhang-stats',
    'overhang-legend',
    'manifold-stats',
    'btn-toggle-draft',
    'btn-toggle-overhang',
    'btn-toggle-com',
    'btn-toggle-manifold',
    'wall-thickness-stats',
    'wall-thickness-legend'
  ]);
  try {
    const { createCadStore } = await loadCadStore();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    const boxA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const boxB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    boxB.position.set(5, 0, 0);
    group.add(boxA, boxB);
    scene.add(group);

    const analysis = createCadAnalysisEngine({
      store,
      scene,
      modelGroup: group,
      modelBodies: [
        { id: 0, name: 'A', mesh: boxA },
        { id: 1, name: 'B', mesh: boxB }
      ]
    });

    // Activate collision, CoM, manifold, draft
    const hits = analysis.checkAssemblyInterferences();
    assert.equal(hits.length, 1);
    assert.ok(dom.elements.get('collision-results').innerHTML.includes('Interference'));
    analysis.toggleCenterOfMassGizmo(true);
    analysis.toggleManifoldEdges(true);
    analysis.toggleDraftAngleHeatmap(true);

    // Every analysis helper group must carry userData.isViewportHelper = true
    const helpers = scene.children.filter((c) => c.userData && c.userData._isAnalysisOverlay);
    assert.ok(helpers.length >= 2, 'Expected analysis helper groups in scene');
    for (const h of helpers) {
      assert.equal(h.userData.isViewportHelper, true, `Helper "${h.name}" must set userData.isViewportHelper = true`);
    }

    // Trigger modelCleared -> resetAnalysisState()
    store.emit('modelCleared');

    assert.equal(analysis.hasCollisionHighlights(), false);
    assert.equal(analysis.getCollisionResults().length, 0);
    assert.ok(!dom.elements.get('collision-results').innerHTML.includes('#1 Interference'), 'Stale red collision cards must be cleared');
    assert.equal(analysis.isComActive(), false);
    assert.equal(analysis.isDraftAngleActive(), false);
    assert.equal(analysis.isOverhangActive(), false);
    assert.equal(analysis.isWallThicknessActive(), false);
    assert.equal(analysis.isManifoldActive(), false);
    assert.equal(dom.elements.get('draft-angle-legend').style.display, 'none');
    assert.equal(dom.elements.get('overhang-legend').style.display, 'none');
    assert.equal(store.get('analysisMode'), null);

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-3: Overhang supports -Z, -Y, +X, -X (no 180 deg inversion), syncs #overhang-axis-select, handles mirrored detSign & displays overhangArea', async () => {
  const dom = installMockDocument([
    'overhang-stats',
    'overhang-legend',
    'overhang-axis-select',
    'btn-toggle-overhang'
  ]);
  const sel = dom.elements.get('overhang-axis-select');
  sel.options = [
    { value: 'Y' }, { value: '-Y' },
    { value: 'Z' }, { value: '-Z' },
    { value: 'X' }, { value: '-X' }
  ];
  try {
    const { createCadStore } = await loadCadStore();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();
    const group = new THREE.Group();

    // Box raised off the build plate along all axes so bottom/top faces are free overhangs
    const box = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30), new THREE.MeshStandardMaterial());
    box.position.set(0, 20, 0);
    // Thin tall pedestal touching lower corners so upper faces are overhangs on -Z/-Y/+X/-X tests
    const pedestal = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
    pedestal.position.set(-20, -20, -20);
    group.add(box, pedestal);
    scene.add(group);

    const analysis = createCadAnalysisEngine({
      store,
      scene,
      modelGroup: group,
      modelBodies: [
        { id: 0, name: 'MainBox', mesh: box },
        { id: 1, name: 'Ped', mesh: pedestal }
      ]
    });

    analysis.toggleOverhangHeatmap(true);
    assert.equal(dom.elements.get('overhang-legend').style.display, 'flex');

    // +Z: XY face area = 10*20 = 200 mm^2 on box (+ 4 on pedestal)
    analysis.setOverhangAxis('Z');
    assert.equal(analysis.getOverhangAxis(), 'Z');
    assert.equal(sel.value, 'Z');
    const zMat = analysis.getActiveOverhangMaterial();
    assert.deepEqual(zMat.uniforms.uUpAxis.value.toArray(), [0, 0, 1]);

    // -Z: must flip uUpAxis to (0, 0, -1), NOT fall back to (0, 1, 0)
    analysis.setOverhangAxis('-Z');
    assert.equal(analysis.getOverhangAxis(), '-Z');
    assert.equal(sel.value, '-Z');
    assert.deepEqual(zMat.uniforms.uUpAxis.value.toArray(), [0, 0, -1]);

    // -Y, +X, -X
    analysis.setOverhangAxis('-Y');
    assert.equal(analysis.getOverhangAxis(), '-Y');
    assert.deepEqual(zMat.uniforms.uUpAxis.value.toArray(), [0, -1, 0]);

    analysis.setOverhangAxis('+X');
    assert.equal(analysis.getOverhangAxis(), 'X');
    assert.deepEqual(zMat.uniforms.uUpAxis.value.toArray(), [1, 0, 0]);

    analysis.setOverhangAxis('-X');
    assert.equal(analysis.getOverhangAxis(), '-X');
    assert.deepEqual(zMat.uniforms.uUpAxis.value.toArray(), [-1, 0, 0]);

    const statsText = dom.elements.get('overhang-stats').textContent;
    assert.ok(statsText.includes('mm²') || statsText.includes('cm²'), `Overhang stats must display formatted area, got: ${statsText}`);

    // Mirrored mesh (negative X scale) must still produce positive valid overhang area via detSign fix
    const mirroredBox = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    mirroredBox.scale.set(-1, 1, 1);
    mirroredBox.position.set(0, 10, 0);
    const mirrorGroup = new THREE.Group();
    mirrorGroup.add(mirroredBox);
    // Floor marker below mirrored box so bottom face is above minBedCoord
    const floorMark = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshStandardMaterial());
    floorMark.position.set(0, -10, 0);
    mirrorGroup.add(floorMark);

    analysis.setOverhangAxis('Y');
    const mirrorStats = analysis.toggleOverhangHeatmap(true, mirrorGroup);
    assert.ok(mirrorStats.overhangAreaMm2 > 95 && mirrorStats.overhangAreaMm2 < 110, `Expected ~104 mm^2 overhang area on mirrored box, got ${mirrorStats.overhangAreaMm2}`);

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-4: Interference Check guards Exploded View > 0%, single body < 2, warns on open shell & clearCollisionHighlights wipes DOM + overlays', async () => {
  const dom = installMockDocument(['collision-results']);
  try {
    const { createCadStore } = await loadCadStore();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();
    const boxA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const boxB = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    boxB.position.set(6, 0, 0);
    const group = new THREE.Group();
    group.add(boxA, boxB);
    scene.add(group);

    const toasts = [];
    const analysis = createCadAnalysisEngine({
      store,
      scene,
      modelGroup: group,
      modelBodies: [
        { id: 0, name: 'BoxA', mesh: boxA },
        { id: 1, name: 'BoxB', mesh: boxB }
      ],
      showToast: (m) => toasts.push(m)
    });

    // Guard 1: Exploded View > 0%
    store.set('currentExplodePercent', 35, { silent: true });
    const expRes = analysis.checkAssemblyInterferences();
    assert.equal(expRes.length, 0);
    assert.ok(dom.elements.get('collision-results').innerHTML.includes('Collapse Exploded View to 0%'));
    assert.ok(!dom.elements.get('collision-results').innerHTML.includes('No collisions detected'));

    // Guard 2: Single body
    store.set('currentExplodePercent', 0, { silent: true });
    const singleRes = analysis.checkAssemblyInterferences([{ id: 0, name: 'Only', mesh: boxA }]);
    assert.equal(singleRes.length, 0);
    assert.ok(dom.elements.get('collision-results').innerHTML.includes('At least 2 solid bodies'));

    // Normal check with open shell flag warning
    const openRes = analysis.checkAssemblyInterferences([
      { id: 0, name: 'ShellA', mesh: boxA, data: { isWatertight: false } },
      { id: 1, name: 'SolidB', mesh: boxB, data: { isWatertight: true } }
    ]);
    assert.equal(openRes.length, 1);
    assert.ok(dom.elements.get('collision-results').innerHTML.includes('non-watertight shell'), 'Open shell warning banner must appear');

    // Clear removes both 3D overlays and DOM cards
    analysis.clearCollisionHighlights({ clearResults: true });
    assert.equal(analysis.hasCollisionHighlights(), false);
    assert.equal(analysis.getCollisionResults().length, 0);
    assert.ok(!dom.elements.get('collision-results').innerHTML.includes('collision-pair-row'), 'Cleared collision DOM must remove interference cards');
    assert.ok(!dom.elements.get('collision-results').innerHTML.includes('#1 Interference'), 'Cleared collision DOM must remove interference item text');

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-5: CoM uses computeAssemblyMassSummary, reacts to materialsChanged, toggles #btn-toggle-com.active & uses CSS classes', async () => {
  const dom = installMockDocument(['com-coords-readout', 'btn-toggle-com']);
  try {
    const { createCadStore } = await loadCadStore();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const group = new THREE.Group();
    group.add(box);
    scene.add(group);

    let mockMassKg = 2.5;
    let mockComX = 12.0;
    const materialsEngine = {
      computeAssemblyMassSummary: () => ({
        hasValidVolume: true,
        totalMassKg: mockMassKg,
        centerOfMass: { x: mockComX, y: 3.0, z: 4.0 }
      })
    };

    const analysis = createCadAnalysisEngine({
      store,
      scene,
      modelGroup: group,
      modelBodies: [{ id: 0, name: 'Part', mesh: box }],
      materialsEngine
    });

    analysis.toggleCenterOfMassGizmo(true);
    const btn = dom.elements.get('btn-toggle-com');
    const readout = dom.elements.get('com-coords-readout');

    assert.equal(btn.classList.contains('active'), true);
    assert.equal(btn.getAttribute('aria-pressed'), 'true');
    assert.equal(btn.textContent, 'Hide CoM');
    assert.ok(readout.innerHTML.includes('com-axis-x'), 'Readout must use CSS class com-axis-x');
    assert.ok(readout.innerHTML.includes('com-mass-val'), 'Readout must use CSS class com-mass-val');
    assert.ok(!readout.innerHTML.includes('#eab308'), 'Readout must NOT use hardcoded inline #eab308 color');
    assert.ok(!readout.innerHTML.includes('#22c55e'), 'Readout must NOT use hardcoded inline #22c55e color');
    assert.ok(readout.innerHTML.includes('2.500 kg'), `Expected 2.500 kg mass readout, got ${readout.innerHTML}`);

    // Emit materialsChanged -> CoM auto-refreshes
    mockMassKg = 0.5;
    mockComX = 25.0;
    store.emit('materialsChanged');
    assert.ok(readout.innerHTML.includes('500.00 g'), `Expected updated 500.00 g readout, got ${readout.innerHTML}`);
    assert.ok(readout.innerHTML.includes('25.00'), `Expected updated X=25.00 readout, got ${readout.innerHTML}`);

    analysis.toggleCenterOfMassGizmo(false);
    assert.equal(btn.classList.contains('active'), false);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(btn.textContent, 'Show CoM');

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-6: Manifold surfaces invertedOrientationCount (eSameDir) with amber edge overlay alongside naked & non-manifold edges', async () => {
  const dom = installMockDocument(['manifold-stats', 'btn-toggle-manifold']);
  try {
    const { createCadStore } = await loadCadStore();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();

    // Two triangles sharing edge (1,0)-(0,1) traversed in the SAME direction => inverted winding
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0,  10, 0, 0,  0, 10, 0,
      10, 0, 0,  0, 10, 0,  10, 10, 0
    ], 3));
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
    const group = new THREE.Group();
    group.add(mesh);
    scene.add(group);

    const analysis = createCadAnalysisEngine({
      store,
      scene,
      modelGroup: group,
      modelBodies: [{ id: 0, name: 'InvertedQuad', mesh }]
    });

    const stats = analysis.toggleManifoldEdges(true);
    assert.equal(analysis.isManifoldActive(), true);
    assert.equal(stats.boundaryEdges, 4);
    assert.equal(stats.invertedOrientationCount, 1, 'Expected 1 inconsistent orientation edge from eSameDir');
    assert.equal(stats.inconsistentOrientationEdgeCount, 1);

    const overlay = scene.children.find((c) => c.name === 'manifoldEdgeOverlay');
    assert.ok(overlay && overlay.userData.isViewportHelper === true);
    const invChild = overlay.children.find((c) => c.name === 'manifoldInvertedEdges');
    assert.ok(invChild, 'Amber inverted edge lines must be rendered');
    assert.equal(invChild.material.color.getHex(), 0xf59e0b);

    const btn = dom.elements.get('btn-toggle-manifold');
    assert.equal(btn.classList.contains('active'), true);
    assert.equal(btn.textContent, 'Hide Mesh Edges');
    assert.ok(dom.elements.get('manifold-stats').textContent.includes('Inverted: 1'));

    analysis.toggleManifoldEdges(false);
    assert.equal(btn.classList.contains('active'), false);
    assert.equal(btn.textContent, 'Check Mesh');

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

test('T24-7: Switching Overhang -> Draft keeps button .active & aria-pressed synchronized with zero inversion and single materialPipeline handoff', async () => {
  const dom = installMockDocument([
    'btn-toggle-draft',
    'btn-toggle-overhang',
    'overhang-stats',
    'overhang-legend',
    'draft-angle-legend',
    'draft-controls-panel'
  ]);
  try {
    const { createCadStore } = await loadCadStore();
    const { createMaterialPipeline } = await loadMaterialPipeline();
    const { createCadAnalysisEngine } = await loadAnalysis();

    const store = createCadStore();
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0x3b82f6 }));
    const origMat = box.material;
    const group = new THREE.Group();
    group.add(box);
    scene.add(group);

    const pipeline = createMaterialPipeline({
      getModelBodies: () => [{ id: 0, name: 'Cube', mesh: box }]
    });
    pipeline.registerBody({ id: 0, name: 'Cube', mesh: box });

    const events = [];
    store.on('analysisModeChanged', (ev) => events.push(ev));

    const analysis = createCadAnalysisEngine({
      store,
      scene,
      materialPipeline: pipeline,
      modelGroup: group,
      modelBodies: [{ id: 0, name: 'Cube', mesh: box }]
    });

    const btnDraft = dom.elements.get('btn-toggle-draft');
    const btnOverhang = dom.elements.get('btn-toggle-overhang');

    analysis.toggleOverhangHeatmap(true);
    assert.equal(analysis.isOverhangActive(), true);
    assert.equal(btnOverhang.classList.contains('active'), true);
    assert.equal(btnDraft.classList.contains('active'), false);
    assert.equal(box.material, analysis.getActiveOverhangMaterial());

    analysis.toggleDraftAngleHeatmap(true);
    assert.equal(analysis.isDraftAngleActive(), true);
    assert.equal(analysis.isOverhangActive(), false);
    assert.equal(btnDraft.classList.contains('active'), true);
    assert.equal(btnDraft.getAttribute('aria-pressed'), 'true');
    assert.equal(btnOverhang.classList.contains('active'), false);
    assert.equal(btnOverhang.getAttribute('aria-pressed'), 'false');
    assert.equal(box.material, analysis.getActiveDraftMaterial());
    assert.equal(store.get('analysisMode'), 'draft');

    const lastEv = events.at(-1);
    assert.equal(lastEv.mode, 'draft');
    assert.equal(lastEv.draft, true);
    assert.equal(lastEv.overhang, false);

    analysis.toggleDraftAngleHeatmap(false);
    assert.equal(box.material, origMat, 'L0 original material must be restored when exiting Draft');
    assert.equal(store.get('analysisMode'), null);

    analysis.dispose();
  } finally {
    dom.restore();
  }
});

(async () => {
  let passed = 0;
  let failed = 0;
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
