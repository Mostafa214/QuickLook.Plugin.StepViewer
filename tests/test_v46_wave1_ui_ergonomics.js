/**
 * QuickLook CAD Studio v4.6.0 - Wave 1 Zero-Collision UI, Ergonomics & Core Fixes Test Suite
 * Run: node tests/test_v46_wave1_ui_ergonomics.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const coreMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', f)).href);
const uiMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'ui', f)).href);
const renderMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'render', f)).href);
const toolsMod = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'tools', f)).href);

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function makeEl(id, tag = 'DIV', className = '') {
  const classes = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
  const attrs = new Map();
  const listeners = new Map();
  const children = [];
  const el = {
    id,
    tagName: tag.toUpperCase(),
    nodeName: tag.toUpperCase(),
    style: {},
    dataset: {},
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    title: '',
    type: '',
    children,
    parentElement: null,
    parentNode: null,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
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
    removeAttribute: (k) => attrs.delete(k),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const list = listeners.get(ev);
      if (list) listeners.set(ev, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev) => {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    },
    click: () => {
      const list = listeners.get('click') || [];
      for (const fn of list) fn({ target: el, stopPropagation() {}, preventDefault() {} });
    },
    appendChild: (child) => {
      child.parentElement = el;
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore: (child, ref) => {
      child.parentElement = el;
      child.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    contains: (node) => node === el || children.some((c) => c === node || (c.contains && c.contains(node))),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    focus: () => {},
    blur: () => {}
  };
  return el;
}

function installDom(ids = []) {
  const prevDoc = global.document;
  const prevWin = global.window;
  const byId = new Map();
  for (const id of ids) byId.set(id, makeEl(id));
  const winListeners = new Map();
  const docListeners = new Map();
  const body = makeEl('body', 'BODY');
  const docEl = makeEl('html', 'HTML');
  docEl.style.setProperty = (k, v) => { docEl.style[k] = v; };
  docEl.style.getPropertyValue = (k) => docEl.style[k] || '';

  const mockDoc = {
    body,
    documentElement: docEl,
    activeElement: body,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeEl('', tag),
    querySelector: (sel) => {
      const m = sel.match(/\.drawer-tab\[data-tab="([^"]+)"\]\s*\.drawer-tab-dot/);
      if (m) return byId.get(`dot-${m[1]}`) || null;
      const m2 = sel.match(/\.drawer-tab\[data-tab="([^"]+)"\]/);
      if (m2) return byId.get(`tab-${m2[1]}`) || null;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (ev, fn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, []);
      docListeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const list = docListeners.get(ev);
      if (list) docListeners.set(ev, list.filter((f) => f !== fn));
    }
  };
  const mockWin = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener: (ev, fn) => {
      const list = winListeners.get(ev);
      if (list) winListeners.set(ev, list.filter((f) => f !== fn));
    },
    dispatchKeyDown: (ev) => {
      const e = Object.assign({ preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} }, ev);
      for (const fn of (winListeners.get('keydown') || [])) fn(e);
      return e;
    }
  };
  global.document = mockDoc;
  global.window = mockWin;
  return {
    byId,
    mockDoc,
    mockWin,
    restore: () => {
      global.document = prevDoc;
      global.window = prevWin;
    }
  };
}

// 1. Undo/Redo Manager Core Contract
test('W1-1: undoManager supports push, undo, redo, maxDepth, and re-entrancy guard', async () => {
  const { createUndoManager } = await coreMod('undoManager.js');
  let val = 0;
  const states = [];
  const mgr = createUndoManager({ maxDepth: 3, onChange: (st) => states.push(st) });

  const setVal = (next, label) => {
    const prev = val;
    val = next;
    mgr.push({
      label,
      undo: () => { val = prev; mgr.push({ label: 'nested-ignored', undo() {}, redo() {} }); },
      redo: () => { val = next; }
    });
  };

  setVal(1, 'Step 1');
  setVal(2, 'Step 2');
  setVal(3, 'Step 3');
  setVal(4, 'Step 4'); // evicts Step 1 due to maxDepth=3

  assert.equal(mgr.getState().undoCount, 3);
  assert.equal(mgr.getState().undoLabel, 'Step 4');

  const u1 = mgr.undo();
  assert.equal(u1.ok, true);
  assert.equal(u1.label, 'Step 4');
  assert.equal(val, 3);
  assert.equal(mgr.getState().redoCount, 1);

  const r1 = mgr.redo();
  assert.equal(r1.ok, true);
  assert.equal(r1.label, 'Step 4');
  assert.equal(val, 4);

  mgr.clear();
  assert.equal(mgr.canUndo(), false);
  assert.equal(mgr.canRedo(), false);
  assert.ok(states.length >= 4);
});

// 2. Capture Studio: SW Array Custom Properties, Neutral Default Rev, Theme-Aware Spec Sheet
test('W1-2: extractSwMetadataSeeds reads SolidWorks Array customProperties & Spec Sheet adapts to Light theme', async () => {
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio, extractSwMetadataSeeds } = await uiMod('captureStudioEngine.js');

  const seeds = extractSwMetadataSeeds({
    customProperties: [
      { name: 'PartNo', value: 'GEAR-460-A', scope: 'document' },
      { name: 'Revision', value: 'REV C', scope: 'document' },
      { name: 'Company', value: 'Precision Aero', scope: 'document' },
      { name: 'Author', value: 'M. Engineer', scope: 'document' }
    ]
  });
  assert.equal(seeds.partName, 'GEAR-460-A');
  assert.equal(seeds.revision, 'REV C');
  assert.equal(seeds.companyName, 'Precision Aero');
  assert.equal(seeds.engineerName, 'M. Engineer');

  const store = createCadStore();
  store.set('theme', 'light');
  const cap = createCaptureStudio({ store });
  assert.equal(cap.getState().snapRevision, 'REV A');

  cap.applyStudioPreset('client_studio');
  assert.equal(cap.getState().snapSheetTheme, 'match', 'Client Studio must never force sticky light_paper theme');

  store.set('theme', 'dark');
  cap.applyStudioPreset('client_studio');
  assert.equal(cap.getState().snapSheetTheme, 'match', 'Client Studio must keep match sheet theme in Dark theme');
});

// 3. Assembly Tree: Coaxial STL Mesh Hole Deduplication + Negative-Zero Cleanup + Cylinder Sleeve Highlight
test('W1-3: assemblyTree merges coaxial mesh circles into 1 hole with depth & normalizes -0.0 coords', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createAssemblyTree } = await uiMod('assemblyTree.js');

  const dom = installDom(['tree-holes-badge', 'tree-holes-content']);
  try {
    const store = createCadStore();
    const scene = new THREE.Scene();
    const geom = new THREE.BoxGeometry(10, 12, 10);
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
    const bodies = [{
      id: 0,
      name: 'Flange_Ring',
      mesh,
      data: {
        edgeFeatures: [
          { type: 'circle', diameter: 16, radius: 8, center: [-0.0001, 0, -0.0001], normal: [0, 1, 0], isHole: true },
          { type: 'circle', diameter: 16, radius: 8, center: [-0.0001, 6, -0.0001], normal: [0, 1, 0], isHole: true },
          { type: 'circle', diameter: 16, radius: 8, center: [-0.0001, 12, -0.0001], normal: [0, 1, 0], isHole: true }
        ]
      }
    }];
    store.set('modelBodies', bodies);

    const tree = createAssemblyTree({
      store,
      getScene: () => scene,
      getModelBodies: () => bodies
    });

    const groups = tree.renderHolesAndFacesTab();
    assert.equal(groups.length, 1, '3 coaxial circles on one bore must merge into 1 hole group');
    assert.equal(groups[0].items.length, 1, 'Coaxial top/mid/bottom circles must deduplicate to 1 hole instance');
    assert.ok(Math.abs(groups[0].items[0].depthMm - 12) < 0.1, `Expected merged depth ~12mm, got ${groups[0].items[0].depthMm}`);

    const collectText = (node) => {
      if (!node) return '';
      let out = `${node.innerHTML || ''} ${node.textContent || ''}`;
      if (Array.isArray(node.children)) {
        for (const c of node.children) out += ' ' + collectText(c);
      }
      return out;
    };
    const renderedText = collectText(dom.byId.get('tree-holes-content'));
    assert.ok(!renderedText.includes('-0.0'), 'Negative zero (-0.0) must be normalized to 0.0');

    tree.focusHoleFeature(groups[0].items[0]);
    const hlGroup = scene.children.find((c) => c.name === 'hole_feature_highlight')
      || bodies[0].mesh.children.find((c) => c.name === 'hole_feature_highlight');
    assert.ok(hlGroup, 'focusHoleFeature must add hole_feature_highlight group (parented to body mesh or scene)');
    assert.ok(hlGroup.children.some((c) => c.isMesh), 'Hole highlight must include translucent cylinder sleeve mesh');
  } finally {
    dom.restore();
  }
});

// 4. Blueprint Core: Concentric Hole Callouts Do Not Overlap + ISO 7200 Row 4 Spacing
test('W1-4: blueprintCore separates concentric hole callouts & ISO 7200 DATE/REVISION spacing', async () => {
  const THREE = await import('three');
  const { assembleBlueprintDocument } = await coreMod('blueprintCore.js');
  const cylGeom = new THREE.CylinderGeometry(32, 32, 20, 24);
  const cylMesh = new THREE.Mesh(cylGeom, new THREE.MeshStandardMaterial());
  cylMesh.updateMatrixWorld(true);
  const doc = assembleBlueprintDocument([
    {
      name: 'Concentric_Housing',
      mesh: cylMesh,
      edgeFeatures: [
        { type: 'circle', diameter: 44, radius: 22, center: [0, 10, 0], normal: [0, 1, 0], isHole: true },
        { type: 'circle', diameter: 36, radius: 18, center: [0, 10, 0], normal: [0, 1, 0], isHole: true },
        { type: 'circle', diameter: 24.4, radius: 12.2, center: [0, 10, 0], normal: [0, 1, 0], isHole: true }
      ]
    }
  ], { paperSize: 'A3', orientation: 'landscape', showHoleCallouts: true });

  const svg = doc.svg;
  const dateLblMatch = svg.match(/<text[^>]*y="([0-9.]+)"[^>]*>DATE \/ REVISION:<\/text>/);
  const dateValMatch = svg.match(/<text[^>]*y="([0-9.]+)"[^>]*>[^<]*\/[^<]*<\/text>\s*<text[^>]*>DRAWN \/ CHECKED:/);
  assert.ok(dateLblMatch, 'DATE / REVISION label must exist in SVG');
  if (dateValMatch) {
    const gap = parseFloat(dateValMatch[1]) - parseFloat(dateLblMatch[1]);
    assert.ok(gap >= 12.5, `DATE / REVISION baseline gap must be >= 12.5px (got ${gap})`);
  }

  // Verify concentric hole callout text labels in top view are separated (not overlapping)
  const calloutMatches = [...svg.matchAll(/<text[^>]*x="([0-9.]+)"[^>]*y="([0-9.]+)"[^>]*>(?:\d+×\s*)?Ø(44\.00|36\.00|24\.40)<\/text>/g)];
  if (calloutMatches.length >= 2) {
    for (let i = 0; i < calloutMatches.length; i++) {
      for (let j = i + 1; j < calloutMatches.length; j++) {
        const dx = Math.abs(parseFloat(calloutMatches[i][1]) - parseFloat(calloutMatches[j][1]));
        const dy = Math.abs(parseFloat(calloutMatches[i][2]) - parseFloat(calloutMatches[j][2]));
        assert.ok(dx > 40 || dy >= 12, `Concentric callouts ${calloutMatches[i][3]} and ${calloutMatches[j][3]} collide (dx=${dx.toFixed(1)}, dy=${dy.toFixed(1)})`);
      }
    }
  }
});

// 5. Section Engine: Quarter Cut Area Calculation
test('W1-5: sectionEngine computes non-zero clipped cross-section area in Quarter Cut dual-plane mode', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createSectionEngine } = await renderMod('sectionEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const modelGroup = new THREE.Group();
  const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
  modelGroup.add(boxMesh);
  scene.add(modelGroup);

  const bodies = [{ id: 0, name: 'Cube20', mesh: boxMesh }];
  store.set('modelBodies', bodies);

  const sec = createSectionEngine({
    store,
    getScene: () => scene,
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getModelBounds: () => new THREE.Box3(new THREE.Vector3(-10, -10, -10), new THREE.Vector3(10, 10, 10))
  });

  sec.toggleSectionView(true);
  const singleArea = sec.computeApproximateCutAreaMm2();
  assert.ok(singleArea > 350 && singleArea < 450, `Expected single 20x20 cut area ~400 mm^2, got ${singleArea}`);

  sec.toggleDualSectionPlane(true);
  const dualArea = sec.computeApproximateCutAreaMm2();
  assert.ok(dualArea > 300 && dualArea < 500, `Expected Quarter Cut combined area ~400 mm^2 (2x 200 mm^2), got ${dualArea}`);
});

// 6. Analysis Engine: Interference Card Vertical Stack & Theme Tokens
test('W1-6: cadAnalysisEngine interference cards stack vertically & use theme tokens (zero dark-only inline colors)', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'web', 'tools', 'cadAnalysisEngine.js'), 'utf8');
  const fnBlock = src.slice(src.indexOf('function renderCollisionResultsUI'), src.indexOf('// 2. 3D Center of Mass'));
  assert.ok(fnBlock.includes('flex-direction: column'), 'Collision card must enforce flex-direction: column');
  assert.ok(!fnBlock.includes('#fca5a5') && !fnBlock.includes('#e2e8f0'), 'Collision card must not hardcode dark-only colors');
  assert.ok(fnBlock.includes('--token-status-error-text') && fnBlock.includes('--token-text-primary'), 'Collision card must use theme color tokens');
});

// 7. Workbench UI: Space R-32 Fix, Ctrl+Z/Y Undo/Redo, Active Tools Strip, Tab Dots & Single-Body Explode Disabled
test('W1-7: workbenchUiEngine Space on button/checkbox, Undo/Redo, Active Tools Strip, Tab Dots & Explode disabled', async () => {
  const { createCadStore } = await coreMod('cadStore.js');
  const { createUndoManager } = await coreMod('undoManager.js');
  const { createWorkbenchUI } = await uiMod('workbenchUiEngine.js');

  const dom = installDom([
    'inspector-drawer', 'btn-explode', 'active-tools-strip', 'dock-overflow-popover',
    'btn-dock-more', 'tab-section', 'dot-section', 'tab-measure', 'dot-measure'
  ]);
  try {
    const store = createCadStore();
    const ipc = [];
    let counter = 0;
    const undoManager = createUndoManager();
    undoManager.push({ label: 'Hide Bolt', undo: () => { counter -= 1; }, redo: () => { counter += 1; } });

    const ui = createWorkbenchUI({
      store,
      undoManager,
      postHostMessage: (m) => ipc.push(m),
      sectionEngine: { getState: () => ({ sectionAxis: 'x', isDualSectionActive: false }), toggleSectionView: (v) => store.set('isSectionActive', Boolean(v)) },
      measureEngine: { getPinnedMeasurements: () => [{ id: 1 }], clearAllPins() {}, clearActiveMeasurement() {}, toggleMeasureMode() {} },
      explodedView: { animateExplodeTo() {} }
    });
    ui.init();

    // Space on focused button or checkbox must NOT close QuickLook
    const btnEl = makeEl('any-btn', 'BUTTON');
    const chkEl = Object.assign(makeEl('any-chk', 'INPUT'), { type: 'checkbox' });
    dom.mockWin.dispatchKeyDown({ key: ' ', code: 'Space', target: btnEl });
    dom.mockWin.dispatchKeyDown({ key: ' ', code: 'Space', target: chkEl });
    assert.equal(ipc.some((m) => m.type === 'REQUEST_CLOSE_PREVIEW'), false, 'Space on button/checkbox must NOT close QuickLook');

    // Ctrl+Z and Ctrl+Y execute undoManager
    dom.mockWin.dispatchKeyDown({ key: 'z', code: 'KeyZ', ctrlKey: true, target: dom.mockDoc.body });
    assert.equal(counter, -1, 'Ctrl+Z must invoke undoManager.undo()');
    dom.mockWin.dispatchKeyDown({ key: 'y', code: 'KeyY', ctrlKey: true, target: dom.mockDoc.body });
    assert.equal(counter, 0, 'Ctrl+Y must invoke undoManager.redo()');

    // Active Tools Strip + Tab Dots sync
    store.set('isSectionActive', true);
    store.set('isMeasureActive', true);
    ui.syncToolActiveStateUi();
    assert.equal(dom.byId.get('tab-section').classList.contains('tool-active'), true, 'Parent .drawer-tab must receive .tool-active');
    assert.equal(dom.byId.get('dot-section').classList.contains('tool-active'), true, 'Child .drawer-tab-dot must receive .tool-active');
    assert.equal(dom.byId.get('active-tools-strip').style.display, 'flex', 'Active Tools Strip must show when tools are active');
    assert.ok(dom.byId.get('active-tools-strip').children.length >= 3, 'Active Tools Strip must include chips + Reset All button');

    // Single-body STEP disables #btn-explode properly (R-39)
    ui.updateExplodeToolState('STEP', 1);
    assert.equal(dom.byId.get('btn-explode').disabled, true, 'Single-body STEP must disable #btn-explode');
    assert.equal(dom.byId.get('btn-explode').style.cursor, 'not-allowed');

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// 8. Static HTML & CSS Structural Guards (Zero-Collision & Anti-Slop Locks)
test('W1-8: viewer.html & viewer.css enforce zero-collision HUD, blur cap, and zero lightning slop icon', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'Assets', 'viewer.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'Assets', 'css', 'viewer.css'), 'utf8');

  assert.ok(html.includes('id="active-tools-strip"'), 'viewer.html must include #active-tools-strip');
  assert.ok(html.includes('id="btn-dock-more"') && html.includes('id="dock-overflow-popover"'), 'viewer.html must include Responsive Overflow Dock controls');
  assert.ok(!html.includes('points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"'), 'viewer.html must not contain generic lightning bolt icon (R-04)');
  assert.ok(html.includes('value="REV A"'), 'viewer.html default capture revision must be REV A (not plugin version)');

  assert.ok(css.includes('.shortcuts-modal-header .drawer-close-btn'), 'Shortcuts modal close button must be anchored inside header');
  const shortcutsBlock = css.slice(css.indexOf('.shortcuts-modal-overlay'), css.indexOf('.shortcuts-modal-dialog'));
  assert.ok(!shortcutsBlock.includes('backdrop-filter'), 'Shortcuts overlay must not add a 3rd backdrop-filter blur (R-10)');
  assert.ok(css.includes('#wall-thickness-legend.wall-thickness-legend'), 'Wall thickness legend must have dedicated non-colliding specificity');
  assert.ok(css.includes('grid-template-columns: repeat(5, minmax(0, 1fr))'), 'Tree batch bar must hold all 5 buttons in 1 row');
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
  console.log(`\n=== Wave 1 v4.6.0 UI & Ergonomics Suite: ${passed}/${tests.length} passed ===`);
  if (failed > 0) process.exit(1);
})();
