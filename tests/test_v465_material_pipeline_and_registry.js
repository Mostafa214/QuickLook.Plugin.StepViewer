/**
 * QuickLook CAD Studio v4.6.5 - Material Pipeline, Active State Registry & Store Reset Tests
 * Run: node tests/test_v465_material_pipeline_and_registry.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const coreMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', f)).href);
const renderMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'render', f)).href);

let passed = 0;
let failed = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function makeMockColor(hex = '#94a3b8') {
  let value = String(hex).replace(/^#/, '').toLowerCase().padStart(6, '0');
  return {
    isColor: true,
    set(v) {
      if (typeof v === 'string') {
        value = v.trim().replace(/^#/, '').toLowerCase();
      } else if (typeof v === 'number') {
        value = (v >>> 0).toString(16).padStart(6, '0');
      } else if (v && typeof v.getHexString === 'function') {
        value = v.getHexString().toLowerCase();
      }
      return this;
    },
    clone() {
      return makeMockColor('#' + value);
    },
    getHexString() {
      return value;
    },
    getHex() {
      return parseInt(value, 16);
    }
  };
}

function makeMockMat(opts = {}) {
  const mat = {
    name: opts.name || 'mock_mat',
    color: makeMockColor(opts.color || '#336699'),
    opacity: opts.opacity !== undefined ? opts.opacity : 1.0,
    transparent: Boolean(opts.transparent),
    depthWrite: opts.depthWrite !== undefined ? Boolean(opts.depthWrite) : true,
    vertexColors: Boolean(opts.vertexColors),
    metalness: opts.metalness !== undefined ? opts.metalness : 0.2,
    roughness: opts.roughness !== undefined ? opts.roughness : 0.45,
    clearcoat: opts.clearcoat !== undefined ? opts.clearcoat : 0,
    clearcoatRoughness: opts.clearcoatRoughness !== undefined ? opts.clearcoatRoughness : 0.5,
    wireframe: Boolean(opts.wireframe),
    map: opts.map !== undefined ? opts.map : null,
    clippingPlanes: opts.clippingPlanes !== undefined ? opts.clippingPlanes : null,
    needsUpdate: false,
    userData: opts.userData ? { ...opts.userData } : {},
    disposed: false,
    disposeCount: 0,
    dispose() {
      this.disposed = true;
      this.disposeCount++;
    },
    clone() {
      return makeMockMat({
        name: this.name + '_clone',
        color: '#' + this.color.getHexString(),
        opacity: this.opacity,
        transparent: this.transparent,
        depthWrite: this.depthWrite,
        vertexColors: this.vertexColors,
        metalness: this.metalness,
        roughness: this.roughness,
        clearcoat: this.clearcoat,
        clearcoatRoughness: this.clearcoatRoughness,
        wireframe: this.wireframe,
        map: this.map,
        clippingPlanes: this.clippingPlanes,
        userData: this.userData
      });
    }
  };
  return mat;
}

function makeBody(id, matOpts = {}) {
  const baseMat = makeMockMat(matOpts);
  return {
    id,
    name: 'Body_' + id,
    mesh: { material: baseMat },
    _baseMat: baseMat
  };
}

test('MP-0: LAYER_PRIORITY exposes strict 0..5 ascending order', async () => {
  const { LAYER_PRIORITY } = await renderMod('materialPipeline.js');
  assert.equal(LAYER_PRIORITY.CAD_NATIVE, 0);
  assert.equal(LAYER_PRIORITY.APPEARANCE, 1);
  assert.equal(LAYER_PRIORITY.REALVIEW_PBR, 2);
  assert.equal(LAYER_PRIORITY.GHOST, 3);
  assert.equal(LAYER_PRIORITY.DISPLAY_MODE, 4);
  assert.equal(LAYER_PRIORITY.ANALYSIS_HEATMAP, 5);
});

test('MP-1: Zebra -> Draft -> Shaded+Edges -> Draft OFF resolves back to L0 base material', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const body = makeBody(0, { name: 'cad_base', color: '#2b5f8c' });
  const zebraMat = makeMockMat({ name: 'zebra_singleton', color: '#111111' });
  const draftMat = makeMockMat({ name: 'draft_singleton', color: '#ff0000' });

  let renderCount = 0;
  const pipeline = createMaterialPipeline({
    getBodies: () => [body],
    requestRender: () => { renderCount++; }
  });
  pipeline.registerBody(body);

  pipeline.setDisplayModeProvider('zebra', () => zebraMat);
  assert.equal(body.mesh.material, zebraMat, 'Zebra should attach L4 material');

  pipeline.setAnalysisProvider('draft', () => draftMat);
  assert.equal(body.mesh.material, draftMat, 'Draft should override Zebra at L5');
  assert.equal(zebraMat.disposed, true, 'Old L4 Zebra material disposed after L5 assignment');

  // Switch display mode underneath while L5 Draft is active.
  pipeline.setDisplayModeProvider('shaded_edges', null);
  assert.equal(body.mesh.material, draftMat, 'Draft stays active until cleared');

  // Turn Draft OFF: must NOT fall back to stale Zebra.
  pipeline.setAnalysisProvider(null, null);
  assert.equal(body.mesh.material, body._baseMat, 'Must resolve directly back to L0 base material');
  assert.equal(body._baseMat.disposed, false, 'L0 base material must never be disposed');
  assert.equal(draftMat.disposed, true, 'Old L5 Draft material disposed after restoring L0');
  assert.ok(renderCount >= 4, 'Render should be requested on layer changes');
});

test('MP-2: RealView ON -> Analysis ON -> RealView OFF -> Analysis OFF avoids UAF and preserves L1 edits', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const body = makeBody('part_a', { name: 'cad_part', color: '#4a77aa', metalness: 0.1, roughness: 0.6 });
  const createdL2 = [];
  const createdL5 = [];

  const pipeline = createMaterialPipeline({ getBodies: () => [body] });
  pipeline.registerBody(body);

  const rvProvider = (_b, effectiveL1Mat) => {
    const phys = effectiveL1Mat.clone();
    phys.name = 'rv_phys';
    phys.clearcoat = 0.7;
    createdL2.push(phys);
    return phys;
  };
  const analysisProvider = () => {
    const hm = makeMockMat({ name: 'wall_thickness_hm', color: '#ef4444' });
    createdL5.push(hm);
    return hm;
  };

  pipeline.setRealViewProvider(rvProvider);
  assert.equal(body.mesh.material.name, 'rv_phys', 'RealView attaches L2 material');

  // Edit L1 while RealView is ON.
  pipeline.setAppearanceOverride('part_a', { colorHex: '#ea580c', metalness: 0.9, roughness: 0.2, opacity: 0.8 });
  assert.equal(body.mesh.material.color.getHexString(), 'ea580c');
  assert.equal(body.mesh.material.metalness, 0.9);
  assert.equal(body.mesh.material.opacity, 0.8);

  // Turn Analysis ON while RealView is ON.
  pipeline.setAnalysisProvider('wall_thickness', analysisProvider);
  assert.equal(body.mesh.material, createdL5[0], 'Analysis takes L5 priority');
  assert.equal(body.mesh.material.disposed, false, 'Active L5 material must be live');

  // Turn RealView OFF while Analysis is ON.
  pipeline.setRealViewProvider(null);
  assert.equal(body.mesh.material, createdL5[0], 'Active L5 material remains live after RealView OFF');
  assert.equal(body.mesh.material.disposed, false, 'Must never reference a disposed material');

  // All old L2 materials must be safely disposed.
  for (const l2Mat of createdL2) {
    assert.equal(l2Mat.disposed, true, 'Old L2 material should be disposed');
  }

  // Turn Analysis OFF: must resolve to a live L0+L1 material retaining edits made during RealView ON.
  pipeline.setAnalysisProvider(null, null);
  assert.equal(body.mesh.material.disposed, false, 'Resolved L0+L1 material must be live');
  assert.notEqual(body.mesh.material, body._baseMat, 'L1 override should produce derived material');
  assert.equal(body.mesh.material.color.getHexString(), 'ea580c', 'L1 color must persist after RealView OFF');
  assert.equal(body.mesh.material.metalness, 0.9, 'L1 metalness must persist');
  assert.equal(body.mesh.material.roughness, 0.2, 'L1 roughness must persist');
  assert.equal(body.mesh.material.opacity, 0.8, 'L1 opacity must persist');
  assert.equal(body.mesh.material.transparent, true, 'L1 opacity < 1 enables transparent');
  assert.equal(body._baseMat.color.getHexString(), '4a77aa', 'L0 base material color must remain untouched');
  assert.equal(createdL5[0].disposed, true, 'Cleared L5 material should be disposed');
});

test('MP-3: Ghost / Appearance Reset during Matcap/Zebra/HLR/Draft never mutates singletons and preserves L0 transparency', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const glassBody = makeBody('glass', {
    name: 'glass_base',
    color: '#88ccee',
    opacity: 0.45,
    transparent: true,
    depthWrite: false
  });
  const sharedMatcap = makeMockMat({ name: 'matcap_shared', color: '#808080', opacity: 1.0, transparent: false, depthWrite: true });
  const sharedZebra = makeMockMat({ name: 'zebra_shared', color: '#222222', opacity: 1.0, transparent: false, depthWrite: true });
  const sharedHlr = makeMockMat({ name: 'hlr_shared', color: '#ffffff', opacity: 1.0, transparent: false, depthWrite: true });
  const sharedDraft = makeMockMat({ name: 'draft_shared', color: '#00cc44', opacity: 1.0, transparent: false, depthWrite: true });

  // Prevent disposal check confusion across reused shared singletons during this test.
  for (const s of [sharedMatcap, sharedZebra, sharedHlr, sharedDraft]) {
    s.userData.disposeManaged = false;
  }

  const pipeline = createMaterialPipeline({ getBodies: () => [glassBody] });
  pipeline.registerBody(glassBody);

  // Set L1 override changing opacity & color.
  pipeline.setAppearanceOverride('glass', { colorHex: '#ff5500', opacity: 1.0 });
  assert.equal(glassBody.mesh.material.opacity, 1.0);
  assert.equal(glassBody.mesh.material.transparent, false);

  const checkImmutableSingleton = (singleton, label) => {
    pipeline.setGhostState('glass', true);
    pipeline.resetAppearanceOverride('glass');
    pipeline.setGhostState('glass', false);
    assert.equal(singleton.opacity, 1.0, `${label} opacity must not be mutated`);
    assert.equal(singleton.transparent, false, `${label} transparent must not be mutated`);
    assert.equal(singleton.depthWrite, true, `${label} depthWrite must not be mutated`);
  };

  pipeline.setDisplayModeProvider('matcap', () => sharedMatcap);
  checkImmutableSingleton(sharedMatcap, 'matcap');

  pipeline.setDisplayModeProvider('zebra', () => sharedZebra);
  checkImmutableSingleton(sharedZebra, 'zebra');

  pipeline.setDisplayModeProvider('hlr', () => sharedHlr);
  checkImmutableSingleton(sharedHlr, 'hlr');

  pipeline.setAnalysisProvider('draft', () => sharedDraft);
  checkImmutableSingleton(sharedDraft, 'draft');

  // Clear L5 and L4: original native glass transparency must be intact!
  pipeline.setDisplayModeProvider('shaded_edges', null);
  pipeline.setAnalysisProvider(null, null);
  assert.equal(glassBody.mesh.material, glassBody._baseMat, 'Should return to L0 glass material');
  assert.equal(glassBody.mesh.material.opacity, 0.45, 'Native opacity 0.45 preserved after L1 reset');
  assert.equal(glassBody.mesh.material.transparent, true, 'Native transparent=true preserved after L1 reset');
  assert.equal(glassBody.mesh.material.depthWrite, false, 'Native depthWrite=false preserved after L1 reset');
  assert.equal(glassBody.mesh.material.color.getHexString(), '88ccee', 'Native color preserved');
});

test('MP-4: resolveExportMaterial returns true L0+L1 CAD color during HLR/Zebra/Draft/Ghost', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const body = makeBody('export_body', {
    color: '#1e90ff',
    opacity: 0.75,
    transparent: true,
    metalness: 0.65,
    roughness: 0.25,
    vertexColors: true
  });
  const pipeline = createMaterialPipeline({ getBodies: () => [body] });
  pipeline.registerBody(body);

  pipeline.setGhostState('export_body', true);
  pipeline.setDisplayModeProvider('hlr', () => makeMockMat({ color: '#f8fafc' }));
  pipeline.setAnalysisProvider('overhang', () => makeMockMat({ color: '#ff0000' }));

  const exp0 = pipeline.resolveExportMaterial(body);
  assert.equal(exp0.colorHex, '#1e90ff', 'Export must use true L0 color, not HLR/Overhang');
  assert.equal(exp0.opacity, 0.75, 'Export must ignore Ghost 0.22 opacity');
  assert.equal(exp0.transparent, true);
  assert.equal(exp0.metalness, 0.65);
  assert.equal(exp0.roughness, 0.25);
  assert.equal(exp0.hasVertexColors, true);
  assert.equal(exp0.material, body._baseMat);

  // Apply L1 appearance override: export must reflect L0+L1 while still ignoring L3/L4/L5.
  pipeline.setAppearanceOverride('export_body', { colorHex: '#22c55e', roughness: 0.1 });
  const exp1 = pipeline.resolveExportMaterial(body);
  assert.equal(exp1.colorHex, '#22c55e', 'Export must include L1 color override');
  assert.equal(exp1.roughness, 0.1, 'Export must include L1 roughness override');
  assert.equal(exp1.opacity, 0.75, 'Export must preserve L0 opacity when L1 omits it');
  assert.equal(exp1.transparent, true);
  assert.notEqual(exp1.material, body.mesh.material, 'Export material must not be the active L5 heatmap');
});

test('MP-5: setClippingPlanes propagates to active and newly resolved materials without mutating L0', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const body = makeBody('clip_body', { color: '#64748b' });
  const pipeline = createMaterialPipeline({ getBodies: () => [body] });
  pipeline.registerBody(body);

  const planeA = { normal: [1, 0, 0], constant: 0 };
  const planeB = { normal: [0, 1, 0], constant: 5 };

  pipeline.setClippingPlanes([planeA]);
  assert.notEqual(body.mesh.material, body._baseMat, 'L0 must be cloned before applying clippingPlanes');
  assert.equal(body._baseMat.clippingPlanes, null, 'L0 base material must remain unmutated');
  assert.deepEqual(body.mesh.material.clippingPlanes, [planeA]);
  assert.equal(body.mesh.material.needsUpdate, true, 'Toggling clipping ON sets needsUpdate');

  // Updating planes while already clipping should not flip needsUpdate back on.
  body.mesh.material.needsUpdate = false;
  pipeline.setClippingPlanes([planeB]);
  assert.deepEqual(body.mesh.material.clippingPlanes, [planeB]);
  assert.equal(body.mesh.material.needsUpdate, false, 'Staying clipped avoids unnecessary shader recompile');

  // Newly resolved L1/L4/L5 materials inherit active clipping planes automatically.
  pipeline.setAppearanceOverride('clip_body', { colorHex: '#f97316' });
  assert.deepEqual(body.mesh.material.clippingPlanes, [planeB], 'Newly resolved L1 clone inherits clipping planes');

  const draftMat = makeMockMat({ color: '#ff00ff' });
  pipeline.setAnalysisProvider('draft', () => draftMat);
  assert.deepEqual(body.mesh.material.clippingPlanes, [planeB], 'Newly resolved L5 material inherits clipping planes');

  // Clearing clipping planes restores L0 cleanly once L5/L1 cleared.
  pipeline.setAnalysisProvider(null, null);
  pipeline.resetAppearanceOverride('clip_body');
  pipeline.setClippingPlanes(null);
  assert.equal(body.mesh.material, body._baseMat, 'Clearing clipping restores L0 directly');
  assert.equal(body._baseMat.clippingPlanes, null);
});

test('MP-6: resolveCaptureOverride bypasses L4/L5 cleanly and restore() brings them back', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const body = makeBody('cap_body', { color: '#38bdf8' });
  const zebraMat = makeMockMat({ name: 'zebra_cap', color: '#000000' });
  const draftMat = makeMockMat({ name: 'draft_cap', color: '#ffaa00' });
  let captureRvCreated = null;

  const pipeline = createMaterialPipeline({ getBodies: () => [body] });
  pipeline.registerBody(body);
  pipeline.setDisplayModeProvider('zebra', () => zebraMat);
  pipeline.setAnalysisProvider('draft', () => draftMat);
  assert.equal(body.mesh.material, draftMat);

  const restore = pipeline.resolveCaptureOverride({
    forceRealView: true,
    realViewProvider: (_b, eff) => {
      captureRvCreated = eff.clone();
      captureRvCreated.name = 'capture_rv_phys';
      return captureRvCreated;
    }
  });

  assert.equal(body.mesh.material.name, 'capture_rv_phys', 'Capture override must bypass L4/L5 and apply capture RV');
  assert.equal(draftMat.disposed, false, 'Retained L5 material must not be prematurely disposed during capture');

  restore();
  assert.equal(body.mesh.material, draftMat, 'restore() must bring back L5 Draft material');
  assert.equal(body.mesh.material.disposed, false);
  assert.equal(captureRvCreated.disposed, true, 'Temporary capture RV material disposed on restore()');

  // Calling restore() a second time must be idempotent.
  restore();
  assert.equal(body.mesh.material, draftMat);
});

test('MP-7: Multi-material array support, wireframe safety, and unregisterAll({ disposeBase: false })', async () => {
  const { createMaterialPipeline } = await renderMod('materialPipeline.js');
  const mat0 = makeMockMat({ color: '#aa0000' });
  const mat1 = makeMockMat({ color: '#00aa00' });
  const body = { id: 'multi', mesh: { material: [mat0, mat1] } };

  const pipeline = createMaterialPipeline({ getBodies: () => [body] });
  pipeline.registerBody(body);

  pipeline.setDisplayModeProvider('wireframe', null);
  assert.ok(Array.isArray(body.mesh.material), 'Multi-material array preserved');
  assert.equal(body.mesh.material[0].wireframe, true);
  assert.equal(body.mesh.material[1].wireframe, true);
  assert.equal(mat0.wireframe, false, 'L0 slot 0 must not be mutated by wireframe');
  assert.equal(mat1.wireframe, false, 'L0 slot 1 must not be mutated by wireframe');

  const wireClone0 = body.mesh.material[0];
  const wireClone1 = body.mesh.material[1];
  pipeline.unregisterAll({ disposeBase: false });
  assert.equal(wireClone0.disposed, true);
  assert.equal(wireClone1.disposed, true);
  assert.equal(mat0.disposed, false, 'L0 slot 0 preserved when disposeBase=false');
  assert.equal(mat1.disposed, false, 'L0 slot 1 preserved when disposeBase=false');
  assert.deepEqual(body.mesh.material, [mat0, mat1], 'Body restored to L0 array');
});

test('ASR-1: Strict 10-layer single-step Escape ordering, modal detection, chips, tabs & resets', async () => {
  const { ESC_PRIORITY, createActiveStateRegistry } = await coreMod('activeStateRegistry.js');

  assert.equal(ESC_PRIORITY.RECORDING, 10);
  assert.equal(ESC_PRIORITY.PICK_MODE, 20);
  assert.equal(ESC_PRIORITY.CONTEXT_MENU, 30);
  assert.equal(ESC_PRIORITY.POPOVER, 40);
  assert.equal(ESC_PRIORITY.MODAL, 50);
  assert.equal(ESC_PRIORITY.CLEAN_HUD, 60);
  assert.equal(ESC_PRIORITY.HIGHLIGHT, 70);
  assert.equal(ESC_PRIORITY.DRAWER, 80);
  assert.equal(ESC_PRIORITY.VIEWPORT_TOOL, 90);

  let changeCount = 0;
  const registry = createActiveStateRegistry({ onChange: () => { changeCount++; } });

  const state = {
    recording: true,
    pick_mode: true,
    context_menu: true,
    popover: true,
    modal: true,
    clean_hud: true,
    highlight: true,
    drawer: true,
    viewport_tool: true
  };
  const navigated = [];
  const customResetCalls = [];

  // Register deliberately out of priority order.
  const specs = [
    { id: 'section', category: 'viewport_tool', tab: 'section', subtab: 'plane', label: 'Section X' },
    { id: 'drawer_main', category: 'drawer', tab: null, subtab: null, label: '', includeInResetAll: false },
    { id: 'face_hl', category: 'highlight', tab: 'tree', subtab: null, label: 'Face Selected' },
    { id: 'hud_clean', category: 'clean_hud', tab: null, subtab: null, label: 'Clean HUD' },
    { id: 'shortcuts_modal', category: 'modal', tab: null, subtab: null, label: '' },
    { id: 'appearance_pop', category: 'popover', tab: 'mass', subtab: null, label: '' },
    { id: 'ctx_menu', category: 'context_menu', tab: null, subtab: null, label: '' },
    { id: 'measure_pick', category: 'pick_mode', tab: 'measure', subtab: 'dist', label: 'Measure Active' },
    { id: 'turntable_rec', category: 'recording', tab: 'export', subtab: 'video', label: 'Recording' }
  ];

  for (const s of specs) {
    registry.register({
      id: s.id,
      category: s.category,
      tab: s.tab,
      subtab: s.subtab,
      isActive: () => state[s.category],
      getChipLabel: s.label ? () => s.label : null,
      onNavigate: () => { navigated.push(s.id); },
      onDismiss: () => { state[s.category] = false; },
      resetOnNewModel: () => {
        customResetCalls.push(s.id);
        state[s.category] = false;
      },
      includeInResetAll: s.includeInResetAll
    });
  }

  assert.equal(registry.hasBlockingModalOpen(), true);
  const tabs = registry.getActiveTabs();
  assert.ok(tabs.has('section') && tabs.has('tree') && tabs.has('measure') && tabs.has('export'));
  assert.equal(tabs.has('analysis'), false);

  const chips = registry.getActiveChips();
  assert.equal(chips.length, 5, 'Only active entries with non-empty chip labels appear');
  const sectionChip = chips.find((c) => c.id === 'section');
  assert.ok(sectionChip);
  assert.equal(sectionChip.tab, 'section');
  assert.equal(sectionChip.subtab, 'plane');
  sectionChip.onNavigate();
  assert.deepEqual(navigated, ['section']);

  const expectedOrder = [
    ['turntable_rec', 'recording'],
    ['measure_pick', 'pick_mode'],
    ['ctx_menu', 'context_menu'],
    ['appearance_pop', 'popover'],
    ['shortcuts_modal', 'modal'],
    ['hud_clean', 'clean_hud'],
    ['face_hl', 'highlight'],
    ['drawer_main', 'drawer'],
    ['section', 'viewport_tool']
  ];

  for (const [expectedId, expectedCat] of expectedOrder) {
    const res = registry.handleEscape();
    assert.deepEqual(res, { handled: true, id: expectedId, category: expectedCat });
    if (expectedCat === 'modal') {
      assert.equal(registry.hasBlockingModalOpen(), false, 'Modal closed after its Escape step');
    }
  }

  // 10th Escape: nothing left active -> REQUEST_CLOSE_PREVIEW
  const finalEsc = registry.handleEscape();
  assert.deepEqual(finalEsc, { handled: false, id: 'REQUEST_CLOSE_PREVIEW', category: 'close_preview' });
  assert.ok(changeCount >= 9);

  // Test resetAllWorkspaceTools respects includeInResetAll: false
  state.viewport_tool = true;
  state.pick_mode = true;
  state.drawer = true;
  const cleared = registry.resetAllWorkspaceTools();
  assert.equal(cleared, 2, 'Should clear viewport_tool and pick_mode, skipping drawer with includeInResetAll=false');
  assert.equal(state.viewport_tool, false);
  assert.equal(state.pick_mode, false);
  assert.equal(state.drawer, true, 'Drawer excluded from resetAllWorkspaceTools');

  // Test resetForNewModel invokes resetOnNewModel on EVERY entry (including drawer).
  state.viewport_tool = true;
  registry.resetForNewModel();
  assert.equal(customResetCalls.length, specs.length, 'resetForNewModel must hit every registered entry');
  assert.equal(state.drawer, false, 'Drawer reset on new model');
  assert.equal(state.viewport_tool, false);
});

test('CS-1: cadStore.resetForNewModel resets all 7 v4.6.5 per-model keys and keeps synced APP_CURRENT_VERSION', async () => {
  const { APP_CURRENT_VERSION, createCadStore } = await coreMod('cadStore.js');
  const expectedVersion = 'v' + JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  assert.equal(APP_CURRENT_VERSION, expectedVersion, 'APP_CURRENT_VERSION must stay synced with package.json');

  const store = createCadStore();
  const initial = store.get();
  assert.equal(initial.swMetadata, null);
  assert.equal(initial.featureTree, null);
  assert.equal(initial.formatProfile, null);
  assert.equal(initial.sourceUnitScale, 'mm');
  assert.equal(initial.stepHeaderMetadata, null);
  assert.equal(initial.activeHoleId, null);
  assert.equal(initial.isTurntableRecording, false);

  store.patch({
    theme: 'light',
    currentUnit: 'in',
    swMetadata: { author: 'Test' },
    featureTree: [{ name: 'Extrude1' }],
    formatProfile: 'SOLIDWORKS',
    sourceUnitScale: 'm',
    stepHeaderMetadata: { schema: 'AP242' },
    activeHoleId: 'hole_7',
    isTurntableRecording: true
  });

  const afterReset = store.resetForNewModel();
  assert.equal(afterReset.swMetadata, null);
  assert.equal(afterReset.featureTree, null);
  assert.equal(afterReset.formatProfile, null);
  assert.equal(afterReset.sourceUnitScale, 'mm');
  assert.equal(afterReset.stepHeaderMetadata, null);
  assert.equal(afterReset.activeHoleId, null);
  assert.equal(afterReset.isTurntableRecording, false);
  // Viewport preferences remain preserved.
  assert.equal(afterReset.theme, 'light');
  assert.equal(afterReset.currentUnit, 'in');
});

(async () => {
  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL: ${t.name}\n  ${err && err.stack ? err.stack : err}`);
    }
  }
  console.log(`\n=== v4.6.5 Material Pipeline & Active State Registry Suite: ${passed}/${tests.length} passed ===`);
  if (failed > 0) process.exit(1);
})();
