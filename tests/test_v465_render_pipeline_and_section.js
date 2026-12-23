/**
 * test_v465_render_pipeline_and_section.js
 * Integration tests for Task T22:
 *  - SectionEngine local-clip (renderer.clippingPlanes stays empty), 4-bit stencil masks 0x0F / 0xF0
 *  - per_body renderOrder < 2.0 even for 200 bodies
 *  - getState().isDualSectionActive === getState().dual & isFaceAligned
 *  - centerSectionPlane() & applyOffsetInUnit() after alignToFace()
 *  - Handle-only onPointerDown (ignores glass plane hits)
 *  - Reflector hides userData.isViewportHelper & sectionStencilGroup and restores after render
 *  - DisplayModes + RealView theme refresh, HLR background match, gridVisible restore, L1 persistence
 *  - SsaoPipeline bypasses xray_all/zebra/matcap and hides isViewportHelper in prepass
 *  - RendererCore mesh.userData.brepFaces + non-destructive setSourceUnitScale('in')
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const THREE = require('three');

const { createCadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createMaterialPipeline } = require(path.join(__dirname, '../src/web/render/materialPipeline.js'));
const {
  createSectionEngine,
  STENCIL_MASK_PRIMARY,
  STENCIL_MASK_SECONDARY
} = require(path.join(__dirname, '../src/web/render/sectionEngine.js'));
const { Reflector } = require(path.join(__dirname, '../src/web/render/reflector.js'));
const {
  createDisplayModes,
  getHlrDisplayMaterial
} = require(path.join(__dirname, '../src/web/render/displayModes.js'));
const { createRealViewEngine } = require(path.join(__dirname, '../src/web/render/realViewEngine.js'));
const {
  createSsaoPipeline,
  shouldBypassSsaoForDisplayMode
} = require(path.join(__dirname, '../src/web/render/ssaoPipeline.js'));
const { createRendererCore } = require(path.join(__dirname, '../src/web/render/rendererCore.js'));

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

function makeMockRenderer() {
  let rt = null;
  let clearAlpha = 1;
  const clearColor = new THREE.Color(0x000000);
  const renders = [];
  return {
    renders,
    localClippingEnabled: false,
    clippingPlanes: [],
    shadowMap: { enabled: true, autoUpdate: true, needsUpdate: false },
    xr: { enabled: false },
    capabilities: { isWebGL2: true, maxSamples: 4 },
    getContext: () => ({
      getParameter: () => 4
    }),
    getPixelRatio: () => 1,
    getSize: (out) => out.set(800, 600),
    getRenderTarget: () => rt,
    setRenderTarget: (next) => { rt = next; },
    getClearColor: (out) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c, a = 1) => { clearColor.set(c); clearAlpha = a; },
    clear: () => {},
    render: (scene, camera) => {
      renders.push({
        scene,
        camera,
        visibleStates: (() => {
          const map = new Map();
          scene.traverse((obj) => map.set(obj.name || obj.uuid, obj.visible));
          return map;
        })()
      });
    },
    renderLists: { dispose: () => {} },
    state: {
      buffers: { depth: { setMask: () => {} } },
      viewport: () => {}
    },
    dispose: () => {}
  };
}

console.log('\n=== T22: Render Pipeline, Local-Clip SectionEngine v2, Reflector & SSAO ===');

test('SectionEngine uses local clippingPlanes, 4-bit stencil masks 0x0F/0xF0 & per_body renderOrder < 2.0 for 200 bodies', () => {
  assert.equal(STENCIL_MASK_PRIMARY, 0x0F);
  assert.equal(STENCIL_MASK_SECONDARY, 0xF0);

  const store = createCadStore();
  const renderer = makeMockRenderer();
  const modelGroup = new THREE.Group();
  const bodies = [];
  const boxGeom = new THREE.BoxGeometry(10, 10, 10);
  for (let i = 0; i < 200; i++) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x64748b });
    const mesh = new THREE.Mesh(boxGeom, mat);
    mesh.position.x = (i % 20) * 12;
    mesh.position.y = Math.floor(i / 20) * 12;
    modelGroup.add(mesh);
    bodies.push({ id: i, name: `B${i}`, mesh, material: mat, isGhosted: false });
  }
  const stencilGroup = new THREE.Group();
  const pipeline = createMaterialPipeline({ store, getBodies: () => bodies });
  bodies.forEach((b) => pipeline.registerBody(b));

  const section = createSectionEngine({
    store,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getSectionStencilGroup: () => stencilGroup,
    getMaterialPipeline: () => pipeline
  });
  section.setSectionBox(new THREE.Box3().setFromObject(modelGroup));
  section.setCapStyle('per_body');
  section.toggleSectionView(true);

  assert.equal(renderer.localClippingEnabled, true);
  assert.equal(renderer.clippingPlanes.length, 0, 'Global renderer.clippingPlanes must remain empty');
  assert.ok(bodies[0].mesh.material.clippingPlanes && bodies[0].mesh.material.clippingPlanes.length === 1);

  const perBodyCaps = stencilGroup.children.filter((c) => c.userData && c.userData.isPerBodyCap);
  assert.equal(perBodyCaps.length, 200);
  const maxOrder = Math.max(...perBodyCaps.map((c) => c.renderOrder));
  assert.ok(maxOrder < 2.0, `Expected max per_body cap renderOrder < 2.0, got ${maxOrder}`);

  const dualState = section.toggleDualSectionPlane(true);
  assert.equal(dualState.isDualSectionActive, true);
  assert.equal(dualState.dual, dualState.isDualSectionActive);
  assert.equal(section.getState().isDualSectionActive, true);
  assert.equal(section.getState().isFaceAligned, false);
  assert.equal(stencilGroup.userData.isViewportHelper, true);

  store.set('displayMode', 'wireframe');
  assert.equal(stencilGroup.visible, false, 'Section caps must hide in wireframe mode');
  store.set('displayMode', 'shaded_edges');
  assert.equal(stencilGroup.visible, true, 'Section caps must restore in shaded_edges mode');

  section.dispose();
  boxGeom.dispose();
});

test('SectionEngine alignToFace, orthogonal dual plane, centerSectionPlane, applyOffsetInUnit & handle-only pointerdown', () => {
  const store = createCadStore();
  const modelGroup = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(100, 60, 40), new THREE.MeshStandardMaterial());
  modelGroup.add(mesh);
  const stencilGroup = new THREE.Group();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 0, 200);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();

  const section = createSectionEngine({
    store,
    getCamera: () => camera,
    getModelGroup: () => modelGroup,
    getModelBodies: () => [{ id: 0, mesh, material: mesh.material }],
    getSectionStencilGroup: () => stencilGroup
  });
  section.setSectionBox(new THREE.Box3(new THREE.Vector3(-50, -30, -20), new THREE.Vector3(50, 30, 20)));

  // Align to an angled face normal
  const angledNormal = new THREE.Vector3(1, 1, 0).normalize();
  section.alignToFace(angledNormal, new THREE.Vector3(10, 10, 0));
  assert.equal(section.getState().isFaceAligned, true);

  // Dual plane must stay orthogonal to customBaseNormal
  section.toggleDualSectionPlane(true);
  const planes = section.getActiveSectionPlanes();
  assert.equal(planes.length, 2);
  assert.ok(Math.abs(planes[0].normal.dot(planes[1].normal)) < 1e-4, 'Dual plane must be orthogonal to face-aligned primary plane');

  // centerSectionPlane & applyOffsetInUnit clear customAnchorPoint and move smoothly along primary normal
  const centeredRatio = section.centerSectionPlane();
  assert.equal(centeredRatio, 0.5);
  const offsetBefore = section.getState().offsetMm;
  assert.ok(Math.abs(offsetBefore) < 0.05, `Expected centered offset ~0, got ${offsetBefore}`);
  assert.equal(section.applyOffsetInUnit(10, 'mm'), true);
  assert.ok(Math.abs(Math.abs(section.getState().offsetMm) - 10) < 0.5, `Expected |offsetMm| ~10, got ${section.getState().offsetMm}`);

  // nudgeOffsetStep scales sensibly
  const prevRatio = section.getState().sectionRatio;
  const nudged = section.nudgeOffsetStep(1);
  assert.ok(nudged > prevRatio);

  // Handle-only pointerdown must NOT stop propagation when clicking glass plane away from handle
  const listeners = new Map();
  const fakeCanvas = {
    style: {},
    width: 800,
    height: 600,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (ev, fn) => listeners.set(ev, fn),
    removeEventListener: (ev) => listeners.delete(ev)
  };
  section.bindDomAndGizmo(fakeCanvas);
  const glass = stencilGroup.children.find((c) => c.userData && c.userData.role === 'glass_plane');
  assert.ok(glass);
  let stopped = false;
  const pDown = listeners.get('pointerdown');
  // Click at center of viewport where the translucent glass sits, not on edge handle
  pDown({
    button: 0,
    pointerId: 1,
    clientX: 400,
    clientY: 300,
    stopPropagation: () => { stopped = true; },
    stopImmediatePropagation: () => { stopped = true; },
    preventDefault: () => {}
  });
  assert.equal(stopped, false, 'Clicking through the translucent glass plane must NOT hijack pointerdown');

  section.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('Reflector hides userData.isViewportHelper & sectionStencilGroup during reflection pass and restores them', () => {
  const geom = new THREE.PlaneGeometry(100, 100);
  const reflector = new Reflector(geom, { textureWidth: 64, textureHeight: 64 });
  reflector.rotation.x = -Math.PI / 2;
  reflector.updateMatrixWorld(true);

  const scene = new THREE.Scene();
  scene.add(reflector);

  const helperObj = new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5), new THREE.MeshBasicMaterial());
  helperObj.name = 'custom_helper';
  helperObj.userData.isViewportHelper = true;
  scene.add(helperObj);

  const stencilGroup = new THREE.Group();
  stencilGroup.name = 'sectionStencilGroup';
  scene.add(stencilGroup);

  const modelObj = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial());
  modelObj.name = 'cad_model';
  scene.add(modelObj);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  camera.position.set(0, 50, 100);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  const renderer = makeMockRenderer();
  reflector.onBeforeRender(renderer, scene, camera);

  assert.ok(renderer.renders.length >= 1);
  const reflPass = renderer.renders[0].visibleStates;
  assert.equal(reflPass.get('custom_helper'), false, 'Viewport helper must be hidden during reflection pass');
  assert.equal(reflPass.get('sectionStencilGroup'), false, 'sectionStencilGroup must be hidden during reflection pass');
  assert.equal(reflPass.get('cad_model'), true, 'CAD model must remain visible during reflection pass');

  assert.equal(helperObj.visible, true, 'Viewport helper visibility must be restored after reflection pass');
  assert.equal(stencilGroup.visible, true, 'sectionStencilGroup visibility must be restored after reflection pass');

  reflector.dispose();
  geom.dispose();
});

test('DisplayModes + RealView: HLR bg match, themeChanged refresh, gridVisible & L1 persistence across RealView OFF', () => {
  const store = createCadStore();
  store.set('theme', 'dark', { silent: true });
  store.set('gridVisible', false, { silent: true });
  store.set('contactShadowVisible', false, { silent: true });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111317);
  const modelGroup = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, metalness: 0.2, roughness: 0.5, opacity: 1.0 });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), baseMat);
  modelGroup.add(mesh);
  scene.add(modelGroup);

  const gridHelper = new THREE.GridHelper(100, 10);
  gridHelper.visible = false;
  const contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.ShadowMaterial());
  contactShadow.visible = false;

  const bodies = [{ id: 0, name: 'Part1', mesh, material: baseMat, isGhosted: false }];
  const pipeline = createMaterialPipeline({ store, getBodies: () => bodies });
  pipeline.registerBody(bodies[0]);

  const renderer = makeMockRenderer();
  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getLights: () => ({ ambientLight: null, keyLight: null, fillLight: null, rimLight: null }),
    getGridHelper: () => gridHelper,
    getContactShadowMesh: () => contactShadow,
    getMaterialPipeline: () => pipeline
  });

  const dm = createDisplayModes({
    store,
    getModelBodies: () => bodies,
    getGridHelper: () => gridHelper,
    getContactShadowMesh: () => contactShadow,
    getRenderer: () => renderer,
    getMaterialPipeline: () => pipeline,
    isRealViewActive: () => rv.isActive()
  });

  // HLR dark fill matches dark background 0x111317
  dm.setDisplayMode('hlr');
  assert.equal(getHlrDisplayMaterial(false).color.getHex(), 0x111317);
  assert.equal(getHlrDisplayMaterial(false).userData.isDisplayModeOverride, true);
  // Theme switch refreshes HLR fill color
  store.set('theme', 'light');
  assert.equal(getHlrDisplayMaterial(true).color.getHex(), 0xf8fafc);

  // Back to shaded_edges, test RealView ON -> L1 edit -> Theme switch -> RealView OFF
  dm.setDisplayMode('shaded_edges');
  store.set('theme', 'dark');
  rv.toggleRealViewMode(true);
  pipeline.setAppearanceOverride(0, { colorHex: '#ea580c', opacity: 0.72, metalness: 0.85 });
  assert.equal(mesh.material.isMeshPhysicalMaterial, true);
  store.set('theme', 'light');
  rv.toggleRealViewMode(false);

  // Grid & contact shadow must stay hidden (respecting user preference!)
  assert.equal(gridHelper.visible, false, 'RealView OFF must NOT resurrect user-hidden grid');
  assert.equal(contactShadow.visible, false, 'RealView OFF must NOT resurrect user-hidden contact shadow');
  // Background restores Light canvas (#f1f4f9)
  assert.equal(scene.background.getHex(), 0xf1f4f9, 'RealView OFF after mid-session Light switch must restore #f1f4f9');
  // L1 edits survive RealView OFF
  assert.equal(mesh.material.color.getHexString(), 'ea580c');
  assert.ok(Math.abs(mesh.material.opacity - 0.72) < 1e-4);
  assert.equal(mesh.material.metalness, 0.85);

  dm.dispose();
  rv.dispose();
  mesh.geometry.dispose();
  baseMat.dispose();
});

test('SsaoPipeline bypasses wireframe/hlr/xray_all/zebra/matcap', () => {
  for (const mode of ['wireframe', 'hlr', 'xray_all', 'zebra', 'matcap']) {
    assert.equal(shouldBypassSsaoForDisplayMode(mode), true, `SSAO must bypass ${mode}`);
  }
  assert.equal(shouldBypassSsaoForDisplayMode('shaded_edges'), false);
  assert.equal(shouldBypassSsaoForDisplayMode('shaded'), false);

  const ssao = createSsaoPipeline({ store: createCadStore() });
  assert.ok(ssao);
  ssao.dispose();
});

test('RendererCore populates mesh.userData.brepFaces and scales unitless meshes non-destructively via setSourceUnitScale', () => {
  const store = createCadStore();
  const core = createRendererCore({ store });
  const positions = new Float32Array([
    0, 0, 0,  10, 0, 0,  10, 10, 0,
    0, 0, 0,  10, 10, 0,  0, 10, 0,
    0, 0, 0,  0, 10, 0,   0, 10, 10
  ]);
  const brepFaces = [{ id: 1, surfaceType: 'plane', first: 0, last: 1, areaMm2: 100 }];

  core.ingestTessellatedModel({
    format: 'STL',
    fileName: 'part.stl',
    meshes: [{
      name: 'Bracket',
      position: positions,
      brepFaces,
      volumeMm3: 1000,
      areaMm2: 600
    }]
  });

  const bodies = core.getModelBodies();
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].mesh.userData.brepFaces, brepFaces);
  assert.equal(bodies[0].mesh.userData.originalOpacity, 1);
  assert.equal(bodies[0].mesh.userData.originalTransparent, false);
  assert.equal(store.get('formatProfile').family, 'mesh_print');
  assert.equal(store.get('formatProfile').capabilities.showSourceUnitScale, true);

  let scaleEvent = null;
  store.on('sourceUnitScaleChanged', (p) => { scaleEvent = p; });
  core.setSourceUnitScale('in');
  const scaled = store.get('modelPhysicalProps');
  const s = 25.4;
  assert.ok(Math.abs(scaled.bbox.x - 10 * s) < 1e-3);
  assert.ok(Math.abs(scaled.areaMm2 - 600 * s * s) < 1e-1);
  assert.ok(Math.abs(scaled.volumeMm3 - 1000 * s * s * s) < 1);
  assert.deepEqual(scaleEvent, { unit: 'in', factor: 25.4 });
  assert.equal(core.getSourceUnitScale(), 'in');
  assert.equal(bodies[0].mesh.geometry.attributes.position.array[3], 10, 'Raw vertex buffer must NOT be mutated');

  core.dispose();
});

console.log(`\nPassed ${passed} tests.\n`);
