/**
 * QuickLook CAD Studio v4 - Wave 3 UI & Styling Verification Suite
 * Static + DOM-mocked tests verifying P0 #1-#3, #5-#6, Q3 Hierarchical Esc,
 * GPU highlight buffer isolation, CSP cleanliness, and design token hygiene.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

(async () => {
  const THREE = await import('three');
  const { createCadStore } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', 'cadStore.js')).href);
  const {
    createWorkbenchUI,
    createCaptureStudio,
    formatBoundingEnvelope,
    computeAssemblyMassAndMaterial,
    buildFaceHighlightGroupFromBody,
    getBodySwatchHex,
    createAppearancePopover,
    computeBodyEnvelopeMm,
    buildBomRows,
    buildBomCsv,
    createCadInteractions
  } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'ui', 'index.js')).href);

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
    failed++;
  }
}

// =========================================================================
// Minimal DOM Mock Helper
// =========================================================================
function createMockElement(id = '', tagName = 'DIV') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const el = {
    id,
    tagName: tagName.toUpperCase(),
    style: {},
    dataset: {},
    value: '',
    textContent: '',
    innerText: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    offsetWidth: 360,
    offsetHeight: 240,
    children: [],
    parentNode: null,
    classList: {
      add: (...cls) => cls.forEach((c) => classes.add(c)),
      remove: (...cls) => cls.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const next = force !== undefined ? Boolean(force) : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      }
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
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
    dispatchEvent: (evt) => {
      const list = listeners.get(evt.type) || [];
      for (const fn of list.slice()) fn(evt);
    },
    click: () => el.dispatchEvent({ type: 'click', target: el, preventDefault() {}, stopPropagation() {} }),
    focus: () => {},
    blur: () => {},
    contains: (node) => node === el,
    querySelectorAll: () => [],
    querySelector: () => null,
    appendChild: (child) => {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild: (child) => {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    getBoundingClientRect: () => ({ left: 100, top: 100, right: 460, bottom: 340, width: 360, height: 240 })
  };
  return el;
}

function installMockDom(ids = []) {
  const byId = new Map();
  for (const id of ids) byId.set(id, createMockElement(id));
  const winListeners = new Map();
  const docListeners = new Map();

  const mockDoc = {
    documentElement: createMockElement('html', 'HTML'),
    body: createMockElement('body', 'BODY'),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: (tag) => createMockElement('', tag),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = docListeners.get(type);
      if (list) {
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
    }
  };

  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = winListeners.get(type);
      if (list) {
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      }
    },
    dispatchKey: (key, extra = {}) => {
      const evt = Object.assign({ type: 'keydown', key, preventDefault() {}, stopPropagation() {} }, extra);
      for (const fn of (winListeners.get('keydown') || []).slice()) fn(evt);
    }
  };

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = /** @type {any} */ (mockDoc);
  globalThis.window = /** @type {any} */ (mockWin);

  return {
    byId,
    mockDoc,
    mockWin,
    restore: () => {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  };
}

console.log('Running Wave 3 UI & Styling Verification Suite...');

// -------------------------------------------------------------------------
// Test 1: P0 #1 — All 8 Toolbar Buttons & Hotkeys (1-4, E, W, R, F) Wired
// -------------------------------------------------------------------------
await runTest('P0 #1: All 8 toolbar buttons and hotkeys (1-4, E, W, R, F) wired cleanly', async () => {
  const dom = installMockDom([
    'btn-reset',
    'btn-view-iso',
    'btn-view-top',
    'btn-view-front',
    'btn-view-right',
    'btn-edges',
    'btn-wireframe',
    'btn-autorotate',
    'inspector-drawer',
    'btn-toggle-shortcuts',
    'shortcuts-overlay-modal'
  ]);
  try {
    const store = createCadStore();
    const calls = [];
    let autoRot = false;
    let mode = 'shaded_edges';

    const ui = createWorkbenchUI({
      store,
      cameraFraming: {
        fitView: () => calls.push('fit'),
        setStandardView: (v) => calls.push(`view:${v}`),
        setAutoRotate: (en) => {
          autoRot = en;
          calls.push(`autorotate:${en}`);
          return autoRot;
        },
        isAutoRotateActive: () => autoRot
      },
      displayModes: {
        setDisplayMode: (m) => {
          mode = m;
          calls.push(`mode:${m}`);
          return mode;
        },
        getDisplayMode: () => mode
      }
    });

    ui.init();

    // Direct clicks on all 8 toolbar buttons
    dom.byId.get('btn-reset').click();
    dom.byId.get('btn-view-iso').click();
    dom.byId.get('btn-view-top').click();
    dom.byId.get('btn-view-front').click();
    dom.byId.get('btn-view-right').click();
    dom.byId.get('btn-edges').click();
    dom.byId.get('btn-wireframe').click();
    dom.byId.get('btn-autorotate').click();

    assert.deepEqual(calls, [
      'fit',
      'view:iso',
      'view:top',
      'view:front',
      'view:right',
      'mode:shaded',
      'mode:wireframe',
      'autorotate:true'
    ]);

    // Hotkeys 1-4, E, W, R, F
    calls.length = 0;
    dom.mockWin.dispatchKey('1');
    dom.mockWin.dispatchKey('2');
    dom.mockWin.dispatchKey('3');
    dom.mockWin.dispatchKey('4');
    dom.mockWin.dispatchKey('e');
    dom.mockWin.dispatchKey('w');
    dom.mockWin.dispatchKey('r');
    dom.mockWin.dispatchKey('f');

    assert.deepEqual(calls, [
      'view:iso',
      'view:top',
      'view:front',
      'view:right',
      'mode:shaded_edges',
      'mode:wireframe',
      'fit',
      'fit'
    ]);

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 2: P0 #3 — BOM [x,y,z] Array & Object Handling Never Reports 0x0x0
// -------------------------------------------------------------------------
await runTest('P0 #3: BOM bbox handles [x,y,z] array, {x,y,z} object & THREE.Box3 fallback + IPC SAVE_FILE/COPY_TEXT', async () => {
  const geom = new THREE.BoxGeometry(40, 20, 10);
  const meshFallback = new THREE.Mesh(geom, new THREE.MeshStandardMaterial());
  const meshDummy = new THREE.Mesh();

  const envArray = computeBodyEnvelopeMm({ data: { bbox: [120, 60, 30] }, mesh: meshDummy });
  assert.deepEqual(envArray, { length: 120, width: 60, height: 30 });

  const envMinMaxArr = computeBodyEnvelopeMm({ data: { bbox: { min: [-10, -5, 0], max: [90, 45, 25] } }, mesh: meshDummy });
  assert.deepEqual(envMinMaxArr, { length: 100, width: 50, height: 25 });

  const envObj = computeBodyEnvelopeMm({ data: { bbox: { x: 80, y: 40, z: 20 } }, mesh: meshDummy });
  assert.deepEqual(envObj, { length: 80, width: 40, height: 20 });

  const envBox3 = computeBodyEnvelopeMm({ data: {}, mesh: meshFallback });
  assert.equal(Math.round(envBox3.length), 40);
  assert.equal(Math.round(envBox3.width), 20);
  assert.equal(Math.round(envBox3.height), 10);

  const rows = buildBomRows({
    unit: 'cm',
    bodies: [{ id: 1, name: 'Bracket', data: { bbox: [100, 50, 25], volumeMm3: 10000 }, materialDensity: 2.7, mesh: meshDummy }]
  });
  assert.equal(rows[0].length, 10);
  assert.equal(rows[0].width, 5);
  assert.equal(rows[0].height, 2.5);
  assert.equal(rows[0].unit, 'cm');

  const csv = buildBomCsv(rows);
  assert.ok(csv.includes('Bracket,1,10,5,2.5,cm'));

  const ipcMessages = [];
  const interactions = createCadInteractions({
    postHostMessage: (m) => ipcMessages.push(m)
  });
  interactions.exportBomCsv({ rows, modelName: 'test_part.step' });
  await interactions.copyBomTable({ rows });
  assert.equal(ipcMessages[0].type, 'SAVE_FILE');
  assert.equal(ipcMessages[1].type, 'COPY_TEXT');

  geom.dispose();
  meshFallback.material.dispose();
});

// -------------------------------------------------------------------------
// Test 3: P0 #5 — No Duplicate setDisplayMode & No window.cadGroup
// -------------------------------------------------------------------------
await runTest('P0 #2 & #5: workbenchUiEngine has zero duplicate setDisplayMode and zero window.cadGroup', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/ui/workbenchUiEngine.js'), 'utf8');
  assert.equal(/function\s+setDisplayMode\s*\(/.test(src), false, 'Duplicate setDisplayMode found in workbenchUiEngine.js');
  assert.equal(src.includes('window.cadGroup'), false, 'Broken window.cadGroup reference still present');
});

// -------------------------------------------------------------------------
// Test 4: P0 #6 — Capture Studio Clears camera.view, Hides RealView Disc, Uses IPC & Multi-Unit Mass
// -------------------------------------------------------------------------
await runTest('P0 #6: Capture Studio clears/restores camera.view, hides RealView floor on Transparent PNG & formats units/mass', async () => {
  const store = createCadStore();
  store.set('currentUnit', 'in');

  // Verify multi-unit envelope & canonical mass (no 27.6x bug)
  const envIn = formatBoundingEnvelope({ x: 25.4, y: 50.8, z: 76.2 }, 'in');
  assert.equal(envIn, '1.000 × 2.000 × 3.000 in');
  const envFt = formatBoundingEnvelope({ x: 304.8, y: 609.6, z: 914.4 }, 'ft');
  assert.equal(envFt, '1.0000 × 2.0000 × 3.0000 ft');

  // 100,000 mm^3 = 100 cm^3 * 2.70 g/cm^3 = 270 g (~9.524 oz in imperial)
  const massInfo = computeAssemblyMassAndMaterial(
    [{ id: 1, volumeMm3: 100000, materialDensity: 2.7, materialPreset: 'Aluminum 6061-T6', mesh: { visible: true } }],
    null,
    { unit: 'in' }
  );
  assert.ok(Math.abs(massInfo.totalMassGrams - 270) < 0.01, `Expected 270g, got ${massInfo.totalMassGrams}`);
  assert.ok(massInfo.massLabel.includes('oz'), `Expected imperial oz mass label, got ${massInfo.massLabel}`);

  // Verify camera.view cleared during render & restored in finally + RealView disc hidden on transparent
  const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 1000);
  cam.setViewOffset(1280, 800, 180, 0, 1280, 800);
  assert.equal(cam.view.enabled, true);

  const rvFloorDisc = { visible: true };
  const rvReflector = { visible: true };
  const secHelper = { visible: true };
  let viewEnabledDuringRender = true;
  let discVisibleDuringRender = true;
  let reflectorVisibleDuringRender = true;
  let secHelperVisibleDuringRender = true;

  const mockRenderer = {
    domElement: {},
    getPixelRatio: () => 2,
    setPixelRatio: () => {},
    setSize: () => {},
    getClearColor: (c) => c.setHex(0x111317),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    render: (_scene, cameraArg) => {
      if (discVisibleDuringRender === true) {
        viewEnabledDuringRender = Boolean(cameraArg.view && cameraArg.view.enabled);
        discVisibleDuringRender = rvFloorDisc.visible;
        reflectorVisibleDuringRender = rvReflector.visible;
        secHelperVisibleDuringRender = secHelper.visible;
      }
    }
  };

  const mockCtx = {
    save() {},
    restore() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    fillText() {},
    drawImage() {},
    measureText: () => ({ width: 50 })
  };

  const ipcMessages = [];
  const cap = createCaptureStudio({
    store,
    postHostMessage: (m) => ipcMessages.push(m),
    realView: { getFloorObjects: () => ({ realViewFloorDisc: rvFloorDisc, realViewReflector: rvReflector }) },
    sectionEngine: { getHelperMeshes: () => ({ primaryHelperMesh: secHelper, secondaryHelperMesh: null }) }
  });

  await cap.executeEngineeringExport('clipboard', '', {
    mode: 'transparent',
    titleBlockMode: 'none',
    scale: 1,
    scene: new THREE.Scene(),
    camera: cam,
    renderer: mockRenderer,
    createCanvas: () => ({
      width: 1280,
      height: 800,
      getContext: () => mockCtx,
      toDataURL: () => 'data:image/png;base64,AAAA'
    })
  });

  assert.equal(viewEnabledDuringRender, false, 'camera.view must be cleared before snapshot render');
  assert.equal(cam.view.enabled, true, 'camera.view must be restored in finally');
  assert.equal(cam.view.offsetX, 180, 'camera.view.offsetX must be restored in finally');
  assert.equal(discVisibleDuringRender, false, 'realViewFloorDisc must be hidden on Transparent PNG');
  assert.equal(reflectorVisibleDuringRender, false, 'realViewReflector must be hidden on Transparent PNG');
  assert.equal(secHelperVisibleDuringRender, false, 'sectionPlaneHelperMesh must be hidden during snapshot');
  assert.equal(rvFloorDisc.visible, true, 'realViewFloorDisc visibility must be restored in finally');
  assert.equal(rvReflector.visible, true, 'realViewReflector visibility must be restored in finally');
  assert.equal(secHelper.visible, true, 'sectionPlaneHelperMesh visibility must be restored in finally');
  assert.equal(ipcMessages[0].type, 'COPY_PNG', 'Clipboard export must dispatch COPY_PNG IPC');
});

// -------------------------------------------------------------------------
// Test 5: assemblyTree Copied Highlight Buffer Never Aliases Live posAttr
// -------------------------------------------------------------------------
await runTest('assemblyTree: face highlight copies vertex subset and never aliases live body posAttr', async () => {
  const geom = new THREE.BoxGeometry(10, 10, 10);
  const posAttr = geom.attributes.position;
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#f97316') });
  const mesh = new THREE.Mesh(geom, mat);
  const body = { id: 1, name: 'Cube', mesh, material: mat };
  const face = { id: 0, triangles: [0, 1], areaMm2: 100, triangleCount: 2 };

  const group = buildFaceHighlightGroupFromBody(body, face, false);
  assert.ok(group, 'Highlight group should be created');

  let checkedGeoms = 0;
  group.traverse((child) => {
    const obj = /** @type {any} */ (child);
    if (obj.geometry && obj.geometry.attributes && obj.geometry.attributes.position) {
      checkedGeoms++;
      assert.notEqual(
        obj.geometry.attributes.position,
        posAttr,
        'Highlight geometry MUST NOT alias source mesh posAttr!'
      );
      assert.notEqual(
        obj.geometry.attributes.position.array,
        posAttr.array,
        'Highlight Float32Array MUST NOT alias source mesh buffer!'
      );
    }
  });
  assert.ok(checkedGeoms >= 1, 'Expected at least 1 highlight geometry');

  // Verify linear -> sRGB swatch conversion produces #f97316
  const swatchHex = getBodySwatchHex(body);
  assert.equal(swatchHex.toLowerCase(), '#f97316');

  // Verify appearancePopover clears triplanar shader on resetBodyColor & notifies sectionEngine on setBodyOpacity
  let sectionRebuilt = 0;
  const store = createCadStore();
  store.set('modelBodies', [body]);
  store.set('isSectionActive', true);
  mat.userData.triplanarSurface = 'brushed_metal';
  mat.onBeforeCompile = () => {};
  const ap = createAppearancePopover({
    store,
    sectionEngine: { rebuildSectionStencilMeshes: () => sectionRebuilt++ }
  });
  ap.setBodyOpacity(1, 50);
  assert.equal(sectionRebuilt, 1, 'setBodyOpacity must notify Section Engine');
  ap.resetBodyColor(1);
  assert.equal(mat.userData.triplanarSurface, undefined, 'resetBodyColor must clear triplanar shader metadata');

  geom.dispose();
  mat.dispose();
});

// -------------------------------------------------------------------------
// Test 6: Q3 Hierarchical Esc Fires REQUEST_CLOSE_PREVIEW When Clear
// -------------------------------------------------------------------------
await runTest('Q3: Hierarchical Esc dismisses layers in order and fires REQUEST_CLOSE_PREVIEW when clear', async () => {
  const dom = installMockDom([
    'inspector-drawer',
    'command-palette-modal',
    'cmd-palette-input',
    'cmd-palette-list',
    'shortcuts-overlay-modal',
    'unit-menu-popover',
    'blueprint-preview-modal'
  ]);
  try {
    const store = createCadStore();
    const ipc = [];
    let ctxOpen = true;
    const ui = createWorkbenchUI({
      store,
      postHostMessage: (m) => ipc.push(m),
      cadInteractions: {
        isContextMenuOpen: () => ctxOpen,
        closeContextMenu: () => { ctxOpen = false; }
      },
      measureEngine: { toggleMeasureMode: () => store.set('isMeasureActive', false) }
    });
    ui.init();

    // Open multiple layers at once
    dom.byId.get('unit-menu-popover').classList.add('open');
    ui.openShortcutsModal();
    ui.openCommandPalette();
    ui.openDrawer('tree');
    store.set('isMeasureActive', true);

    assert.equal(ui.handleEscapeKey(), 'context-menu');
    assert.equal(ui.handleEscapeKey(), 'unit-popover');
    assert.equal(ui.handleEscapeKey(), 'shortcuts-modal');
    assert.equal(ui.handleEscapeKey(), 'command-palette');
    assert.equal(ui.handleEscapeKey(), 'drawer');
    assert.equal(ui.handleEscapeKey(), 'measure-tool');
    assert.equal(ui.handleEscapeKey(), 'REQUEST_CLOSE_PREVIEW');
    assert.ok(ipc.some((m) => m.type === 'REQUEST_CLOSE_PREVIEW'), 'Must post REQUEST_CLOSE_PREVIEW when all layers clear');

    // Theme toggle preserves RealView backdrop when RealView is active
    const mockScene = { background: 'REALVIEW_GRADIENT_TEX' };
    const uiRv = createWorkbenchUI({
      store,
      getScene: () => mockScene,
      realView: { isActive: () => true, updateThemeLighting: () => {} }
    });
    uiRv.toggleTheme('light', { silent: true });
    assert.equal(mockScene.background, 'REALVIEW_GRADIENT_TEX', 'RealView backdrop gradient must stay intact on theme toggle');

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 7: Static Hygiene — Zero Raw Emojis, Zero #38bdf8, CSP-Clean viewer.html
// -------------------------------------------------------------------------
await runTest('Hygiene & CSP: 0 raw OS emojis, 0 #38bdf8, strict CSP & dist/app.bundle.js in viewer.html', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'Assets/css/viewer.css'), 'utf8');
  const uiDir = path.join(ROOT, 'src/web/ui');
  const uiFiles = fs.readdirSync(uiDir).filter((f) => f.endsWith('.js'));

  // CSP checks
  const cspMatch = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, 'Assets/viewer.html must define a Content-Security-Policy meta tag');
  const cspDirectives = Object.fromEntries(
    cspMatch[1].split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
      const [name, ...rest] = d.split(/\s+/);
      return [name.toLowerCase(), rest.join(' ')];
    })
  );
  assert.ok(cspDirectives['script-src'], 'CSP must define script-src');
  assert.equal(cspDirectives['script-src'].includes("'unsafe-inline'"), false, "CSP script-src must NOT contain 'unsafe-inline'");
  assert.equal(cspDirectives['script-src'].includes("'unsafe-eval'"), false, "CSP script-src must NOT contain 'unsafe-eval'");
  assert.ok(cspDirectives['default-src'], 'CSP must define default-src');
  assert.equal(cspDirectives['default-src'].includes("'unsafe-inline'"), false, "CSP default-src must NOT contain 'unsafe-inline'");
  assert.ok(
    cspDirectives['style-src'] && cspDirectives['style-src'].includes("'self'") && cspDirectives['style-src'].includes("'unsafe-inline'"),
    "CSP style-src must allow 'self' 'unsafe-inline'"
  );
  assert.equal(html.includes('<script type="module" src="dist/app.bundle.js"></script>'), true, 'Assets/viewer.html must load dist/app.bundle.js');
  assert.equal(/<script\s+src="js\//i.test(html), false, 'Assets/viewer.html must NOT contain legacy <script src="js/..."> tags');
  assert.equal(html.includes('v4.0.0'), true, 'Assets/viewer.html version badges must be updated to v4.0.0');

  // CSS token check
  assert.equal(css.includes('--token-bg-surface:'), true, 'Assets/css/viewer.css must define --token-bg-surface');

  // Zero #38bdf8 and zero raw OS emojis (Extended_Pictographic) across HTML, CSS, and src/web/ui/*
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}\u{2700}-\u{270F}\u{2728}]/u;
  const checkClean = (label, text) => {
    assert.equal(/#38bdf8/i.test(text), false, `${label} must NOT contain #38bdf8 cyan`);
    assert.equal(emojiRe.test(text), false, `${label} must NOT contain raw OS emojis`);
  };

  checkClean('Assets/viewer.html', html);
  checkClean('Assets/css/viewer.css', css);
  for (const f of uiFiles) {
    checkClean(`src/web/ui/${f}`, fs.readFileSync(path.join(uiDir, f), 'utf8'));
  }
});

console.log(`\nWave 3 UI & Styling Results: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
