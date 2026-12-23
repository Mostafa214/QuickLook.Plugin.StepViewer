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
  const { createMeasureEngine } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'tools', 'measureEngine.js')).href);
  const {
    createWorkbenchUI,
    createCaptureStudio,
    formatBoundingEnvelope,
    computeAssemblyMassAndMaterial,
    buildFaceHighlightGroupFromBody,
    getBodySwatchHex,
    createAppearancePopover,
    createAssemblyTree,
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
  assert.equal(ipcMessages[0].type, 'COPY_SNAPSHOT_CLIPBOARD', 'Clipboard export must dispatch COPY_SNAPSHOT_CLIPBOARD IPC');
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
  const { APP_CURRENT_VERSION } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', 'cadStore.js')).href);
  const expectedBadgeVersion = APP_CURRENT_VERSION.startsWith('v') ? APP_CURRENT_VERSION : `v${APP_CURRENT_VERSION}`;
  assert.equal(html.includes(expectedBadgeVersion), true, `Assets/viewer.html version badges must be updated to ${expectedBadgeVersion}`);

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

  // Bottom hint pill updated for Left Pan + Right Menu + v4.5 shortcuts
  assert.equal(html.includes('Left: Pan'), true, 'Assets/viewer.html hints bar must show Left: Pan');
  assert.equal(html.includes('Right: Menu'), true, 'Assets/viewer.html hints bar must show Right: Menu');
  assert.equal(html.includes('G: Grid'), true, 'Assets/viewer.html hints bar must show G: Grid');
});

// -------------------------------------------------------------------------
// Test 8: Layout-Independent Persian/EN e.code Shortcuts & triggerStandardView({ duration: 350 })
// -------------------------------------------------------------------------
await runTest('v4 Shortcuts: Persian e.code (Digit1..4 w/ ۱, KeyF w/ ب, Shift+Slash/?/؟) & { duration: 350 }', async () => {
  const dom = installMockDom([
    'inspector-drawer',
    'command-palette-modal',
    'cmd-palette-input',
    'cmd-palette-list',
    'shortcuts-overlay-modal',
    'btn-toggle-shortcuts',
    'btn-view-iso',
    'btn-view-top',
    'btn-view-front',
    'btn-view-right'
  ]);
  try {
    const store = createCadStore();
    const viewCalls = [];
    let fitCount = 0;
    let quickCopyCount = 0;

    const ui = createWorkbenchUI({
      store,
      cameraFraming: {
        setStandardView: (v, opts) => viewCalls.push({ v, opts }),
        fitView: () => fitCount++
      },
      captureStudio: {
        quickCopyStudioRender: () => quickCopyCount++
      }
    });
    ui.init();

    // Persian layout: Digit1..4 with Persian digits '۱'..'۴', KeyF with 'ب'
    dom.mockWin.dispatchKey('۱', { code: 'Digit1' });
    dom.mockWin.dispatchKey('۲', { code: 'Digit2' });
    dom.mockWin.dispatchKey('۳', { code: 'Digit3' });
    dom.mockWin.dispatchKey('۴', { code: 'Digit4' });
    dom.mockWin.dispatchKey('ب', { code: 'KeyF' });
    // Also fallback when only Persian key is provided without code
    dom.mockWin.dispatchKey('۱', {});

    assert.equal(viewCalls.length, 5);
    assert.deepEqual(viewCalls.map((c) => c.v), ['iso', 'top', 'front', 'right', 'iso']);
    for (const c of viewCalls) {
      assert.deepEqual(c.opts, { duration: 350 }, 'triggerStandardView must pass { duration: 350 } (never boolean true)');
    }
    assert.equal(fitCount, 1, 'KeyF with Persian key "ب" must trigger fitView');

    // Ctrl+K (Persian 'ن') and Ctrl+Shift+C (Persian 'ز')
    dom.mockWin.dispatchKey('ن', { code: 'KeyK', ctrlKey: true });
    assert.equal(ui.isCommandPaletteOpen(), true, 'Ctrl+KeyK must open Command Palette regardless of keyboard layout');
    ui.closeCommandPalette();

    dom.mockWin.dispatchKey('ز', { code: 'KeyC', ctrlKey: true, shiftKey: true });
    assert.equal(quickCopyCount, 1, 'Ctrl+Shift+KeyC must trigger quickCopyStudioRender regardless of layout');

    // Persian question mark '؟' & Shift+Slash toggle shortcuts modal
    dom.mockWin.dispatchKey('؟', { code: 'Slash', shiftKey: true });
    assert.equal(ui.isShortcutsModalOpen(), true, 'Persian ؟ / Shift+Slash must open shortcuts modal');
    dom.mockWin.dispatchKey('?', {});
    assert.equal(ui.isShortcutsModalOpen(), false, '? must close shortcuts modal');

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 9: isEditableElement Range/Checkbox Exemption (Never Locks INPUT_FOCUS_STATE)
// -------------------------------------------------------------------------
await runTest('v4 Input Focus: range slider & checkbox are NOT editable and never lock INPUT_FOCUS_STATE', async () => {
  const dom = installMockDom(['inspector-drawer']);
  const docFocusInHandlers = [];
  const origAdd = dom.mockDoc.addEventListener;
  dom.mockDoc.addEventListener = (type, fn) => {
    if (type === 'focusin') docFocusInHandlers.push(fn);
    origAdd(type, fn);
  };
  try {
    const store = createCadStore();
    const ipc = [];
    const ui = createWorkbenchUI({
      store,
      postHostMessage: (m) => ipc.push(m)
    });
    ui.init();

    const rangeEl = Object.assign(createMockElement('explode-slider', 'INPUT'), { type: 'range' });
    const chkEl = Object.assign(createMockElement('chk-explode-trails', 'INPUT'), { type: 'checkbox' });
    const radioEl = Object.assign(createMockElement('rad-opt', 'INPUT'), { type: 'radio' });
    const colorEl = Object.assign(createMockElement('popover-color-input', 'INPUT'), { type: 'color' });
    const textEl = Object.assign(createMockElement('mat-search', 'INPUT'), { type: 'text' });
    const numEl = Object.assign(createMockElement('sec-offset-input', 'INPUT'), { type: 'number' });
    const selectEl = createMockElement('props-body-select', 'SELECT');
    const textareaEl = createMockElement('notes', 'TEXTAREA');

    assert.equal(ui.isEditableElement(rangeEl), false, 'input[type=range] must NOT be treated as editable');
    assert.equal(ui.isEditableElement(chkEl), false, 'input[type=checkbox] must NOT be treated as editable');
    assert.equal(ui.isEditableElement(radioEl), false, 'input[type=radio] must NOT be treated as editable');
    assert.equal(ui.isEditableElement(colorEl), false, 'input[type=color] must NOT be treated as editable');
    assert.equal(ui.isEditableElement(textEl), true, 'input[type=text] MUST be treated as editable');
    assert.equal(ui.isEditableElement(numEl), true, 'input[type=number] MUST be treated as editable');
    assert.equal(ui.isEditableElement(selectEl), true, 'SELECT MUST be treated as editable');
    assert.equal(ui.isEditableElement(textareaEl), true, 'TEXTAREA MUST be treated as editable');

    // Focusing range slider must NOT send INPUT_FOCUS_STATE: true
    for (const fn of docFocusInHandlers) fn({ target: rangeEl });
    assert.equal(ui.isInputFocused(), false, 'focusin on range slider must not set isInputFocused');
    assert.equal(ipc.some((m) => m.type === 'INPUT_FOCUS_STATE' && m.isFocused === true), false);

    // Space key while range slider is focused still closes QuickLook preview
    dom.mockWin.dispatchKey(' ', { code: 'Space', target: rangeEl });
    assert.equal(ipc.some((m) => m.type === 'REQUEST_CLOSE_PREVIEW'), true, 'Space on range slider must not be blocked');

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 10: 2-Stage Explode (0 -> 25 -> 100 -> 0) + Side-Panel Controls
// -------------------------------------------------------------------------
await runTest('v4 Explode: 2-stage cycle (0 -> 25 -> 100 -> 0) + #explode-slider, #btn-explode-reset, #chk-explode-trails', async () => {
  const dom = installMockDom([
    'inspector-drawer',
    'btn-explode',
    'btn-explode-toggle',
    'explode-slider',
    'explode-percent-label',
    'btn-explode-reset',
    'chk-explode-trails'
  ]);
  try {
    const store = createCadStore();
    store.set('modelBodies', [{ id: 1 }, { id: 2 }]);
    let pct = 0;
    let trails = true;
    const animateTargets = [];

    const mockExplodedView = {
      getExplodePercent: () => pct,
      setExplodeProgress: (val) => {
        pct = val;
        store.emit('explodeChanged', { percent: pct });
      },
      animateExplodeTo: (target) => {
        animateTargets.push(target);
        pct = target;
        store.emit('explodeChanged', { percent: pct });
      },
      setTrailsActive: (active) => {
        trails = Boolean(active);
      }
    };

    const ui = createWorkbenchUI({
      store,
      explodedView: mockExplodedView
    });
    ui.init();

    // 0 -> 25 -> 100 -> 0 via #btn-explode, #btn-explode-toggle, and KeyX
    dom.byId.get('btn-explode').click();
    assert.equal(pct, 25);
    assert.equal(dom.byId.get('explode-percent-label').textContent, '25%');
    assert.equal(dom.byId.get('explode-slider').value, '25');
    assert.equal(dom.byId.get('btn-explode-toggle').textContent, 'Explode 100%');
    assert.equal(dom.byId.get('btn-explode').classList.contains('active'), true);

    dom.byId.get('btn-explode-toggle').click();
    assert.equal(pct, 100);
    assert.equal(dom.byId.get('btn-explode-toggle').textContent, 'Collapse 0%');

    dom.mockWin.dispatchKey('x', { code: 'KeyX' });
    assert.equal(pct, 0);
    assert.equal(dom.byId.get('btn-explode-toggle').textContent, 'Explode 25%');
    assert.equal(dom.byId.get('btn-explode').classList.contains('active'), false);
    assert.deepEqual(animateTargets, [25, 100, 0]);

    // #explode-slider input
    const slider = dom.byId.get('explode-slider');
    slider.value = '60';
    slider.dispatchEvent({ type: 'input', target: slider });
    assert.equal(pct, 60);
    assert.equal(dom.byId.get('explode-percent-label').textContent, '60%');

    // #btn-explode-reset
    dom.byId.get('btn-explode-reset').click();
    assert.equal(pct, 0);

    // #chk-explode-trails
    const chk = dom.byId.get('chk-explode-trails');
    chk.checked = false;
    chk.dispatchEvent({ type: 'change', target: chk });
    assert.equal(trails, false);

    ui.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 11: Appearance Popover Close Button, Idempotency & getAssemblyTree Swatch Sync
// -------------------------------------------------------------------------
await runTest('v4 Appearance Popover: #btn-close-color-popover closes immediately & getAssemblyTree updates swatches', async () => {
  const dom = installMockDom([
    'color-picker-popover',
    'btn-close-color-popover',
    'btn-reset-orig-color',
    'popover-color-input',
    'popover-color-hex-val',
    'popover-opacity-slider',
    'popover-opacity-val',
    'color-popover-body-name',
    'popover-orig-swatch',
    'popover-orig-hex'
  ]);
  try {
    const store = createCadStore();
    const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#94a3b8') });
    const body = { id: 7, name: 'Flange', mesh: new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), mat) };
    store.set('modelBodies', [body]);

    const treeUpdates = [];
    const mockTree = { updateTreeItemState: (id) => treeUpdates.push(id) };
    const ap = createAppearancePopover({
      store,
      getAssemblyTree: () => mockTree
    });

    // Idempotent setupListeners
    ap.setupListeners();
    ap.setupListeners();

    ap.openColorPickerPopover(7);
    assert.equal(ap.isOpen(), true);
    assert.equal(dom.byId.get('color-picker-popover').style.display, 'flex');

    // Change color -> updates tree swatch via getAssemblyTree()
    ap.setBodyColor(7, '#f97316');
    assert.deepEqual(treeUpdates, [7], 'setBodyColor must notify getAssemblyTree().updateTreeItemState()');

    // Close button immediately hides popover & resets state
    dom.byId.get('btn-close-color-popover').click();
    assert.equal(ap.isOpen(), false);
    assert.equal(dom.byId.get('color-picker-popover').style.display, 'none');

    // Verify assemblyTree exports bindBatchButtons
    const tree = createAssemblyTree({ store });
    assert.equal(typeof tree.bindBatchButtons, 'function', 'assemblyTree must export bindBatchButtons');

    body.mesh.geometry.dispose();
    mat.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 12: Measure Copy / Clear & < 4px Pointer Drag Threshold + Capture Studio Listeners
// -------------------------------------------------------------------------
await runTest('v4 Measure & Capture: #btn-copy-measure, #btn-clear-measure, <4px drag threshold & Capture setupListeners', async () => {
  const dom = installMockDom([
    'inspector-drawer',
    'canvas-container',
    'btn-copy-measure',
    'btn-clear-measure',
    'measure-dist',
    'copy-text',
    'snap-btn-copy',
    'snap-btn-save',
    'snap-btn-autoframe',
    'snap-opt-shadow',
    'snap-opt-dims',
    'snap-opt-scalebar',
    'snap-opt-mat',
    'snap-opt-4view',
    'snap-opt-qr',
    'snap-review-callout',
    'snap-qr-note'
  ]);
  try {
    const store = createCadStore();
    const ipc = [];
    const me = createMeasureEngine({
      store,
      postHostMessage: (m) => ipc.push(m)
    });
    const ui = createWorkbenchUI({
      store,
      measureEngine: me,
      postHostMessage: (m) => ipc.push(m)
    });
    ui.init();

    store.set('currentMeasuredValue', '42.50 mm');
    dom.byId.get('btn-copy-measure').click();
    assert.ok(
      ipc.some((m) => m.type === 'COPY_TEXT' && m.text === '42.50 mm'),
      '#btn-copy-measure must dispatch COPY_TEXT IPC with current measurement'
    );

    dom.byId.get('btn-clear-measure').click();
    assert.equal(store.get('currentMeasuredValue'), '', '#btn-clear-measure must clear currentMeasuredValue');

    // Enforce < 4px drag threshold on canvas clicks
    assert.equal(me.DRAG_THRESHOLD_PX, 4, 'Measure engine must export 4px drag threshold');
    store.set('isMeasureActive', true);
    const canvasEl = dom.byId.get('canvas-container');
    // Dispatch a 12px drag — should NOT trigger measurement click
    canvasEl.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100 });
    canvasEl.dispatchEvent({ type: 'pointerup', button: 0, clientX: 112, clientY: 100 });
    assert.equal(store.get('currentMeasuredValue'), '', 'Drag >= 4px must NOT trigger measure click');

    // Capture Studio idempotent setupListeners
    const cap = createCaptureStudio({ store, postHostMessage: (m) => ipc.push(m) });
    cap.setupListeners();
    cap.setupListeners();
    const optQr = dom.byId.get('snap-opt-qr');
    optQr.checked = true;
    optQr.dispatchEvent({ type: 'change', target: optQr });
    assert.equal(cap.getState().snapExportIncludeQR, true, 'Capture Studio #snap-opt-qr listener must update state');

    ui.dispose();
    me.dispose();
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 13: Static DOM-to-JS Wiring Audit (Every Interactive Element in viewer.html)
// -------------------------------------------------------------------------
await runTest('v4 DOM Audit: every interactive HTML element in Assets/viewer.html is referenced in src/web/', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');
  const walkJs = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkJs(full));
      else if (entry.name.endsWith('.js')) out.push(fs.readFileSync(full, 'utf8'));
    }
    return out;
  };
  const allSrc = walkJs(path.join(ROOT, 'src/web')).join('\n');

  // Allowed hidden/stub Capture buttons or class-delegated controls
  // Pending T28 removal from Assets/viewer.html: btn-tree-resetiso, snap-preset-spec
  const EXCLUDED_IDS = new Set(['snap-tb-badge', 'btn-tree-resetiso', 'snap-preset-spec']);
  // On isolated UI-only branch before render worker lands bindDomAndGizmo/initMassPanel,
  // allow render-owned section/mass DOM IDs only if those render initializers are not yet present.
  const sectionSrc = fs.readFileSync(path.join(ROOT, 'src/web/render/sectionEngine.js'), 'utf8');
  const materialsSrc = fs.readFileSync(path.join(ROOT, 'src/web/render/materialsEngine.js'), 'utf8');
  if (!sectionSrc.includes('bindDomAndGizmo')) {
    ['btn-sec-x', 'btn-sec-y', 'btn-sec-z', 'btn-sec-flip', 'btn-sec-center', 'sec-slider', 'sec-offset-input', 'btn-sec-cap', 'btn-sec-plane'].forEach((id) =>
      EXCLUDED_IDS.add(id)
    );
  }
  if (!materialsSrc.includes('initMassPanel')) {
    ['infill-slider', 'mat-search', 'btn-toggle-custom', 'custom-mat-name', 'custom-mat-density', 'btn-cancel-custom', 'btn-save-custom'].forEach((id) =>
      EXCLUDED_IDS.add(id)
    );
  }
  const CLASS_DELEGATED_SELECTORS = [
    'snap-tb-btn',
    'snap-mode-btn',
    'snap-res-btn',
    'snap-aspect-btn',
    'snap-format-btn',
    'snap-angle-btn',
    'sec-dual-axis-btn',
    'explode-mode-btn',
    'model-export-btn',
    'realview-scene-btn',
    'btn-preset-infill'
  ];

  const unreferenced = [];
  for (const match of html.matchAll(/<(button|input|select)\b([^>]*)>/gi)) {
    const attrs = match[2] || '';
    const idMatch = attrs.match(/\bid="([^"]+)"/i);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (EXCLUDED_IDS.has(id)) continue;

    if (allSrc.includes(id)) continue;

    // Check if element is wired via one of its known class selectors in src/web/
    const clsMatch = attrs.match(/\bclass="([^"]+)"/i);
    const classes = clsMatch ? clsMatch[1].split(/\s+/) : [];
    const wiredByClass = classes.some(
      (c) => CLASS_DELEGATED_SELECTORS.includes(c) && allSrc.includes(`.${c}`)
    );
    if (!wiredByClass) {
      unreferenced.push(id);
    }
  }

  assert.deepEqual(
    unreferenced,
    [],
    `Unreferenced interactive HTML elements in Assets/viewer.html: ${unreferenced.join(', ')}`
  );
});

// -------------------------------------------------------------------------
// Test 14: P2 Tools & UI IPC/Method Wiring
// -------------------------------------------------------------------------
await runTest('v4 P2 Wiring: SAVE_FILE.fileName, SAVE_SNAPSHOT/COPY_SNAPSHOT_CLIPBOARD & toggleThreePointAngleMode', async () => {
  const dom = installMockDom([
    'inspector-drawer',
    'canvas-container',
    'btn-measure-angle'
  ]);
  try {
    const store = createCadStore();
    const ipc = [];
    const origWindow = globalThis.window;
    globalThis.window = {
      chrome: {
        webview: {
          postMessage: (m) => ipc.push(m)
        }
      }
    };

    try {
      const interactions = createCadInteractions({
        store,
        postHostMessage: (m) => ipc.push(m)
      });
      const bomRes = interactions.exportBomCsv({
        modelName: 'Bracket.step',
        rows: [{ index: 1, name: 'Body 1', count: 1, length: 10, width: 10, height: 10, unit: 'mm', material: 'Steel', unitMassG: 5, totalMassG: 5, visible: true }]
      });
      assert.equal(bomRes.method, 'webview');
      const saveFileMsg = ipc.find((m) => m.type === 'SAVE_FILE');
      assert.ok(saveFileMsg, 'exportBomCsv must send SAVE_FILE IPC');
      assert.equal(saveFileMsg.fileName, 'Bracket_BOM.csv', 'SAVE_FILE must include fileName at root');
      assert.equal(saveFileMsg.defaultName, 'Bracket_BOM.csv', 'SAVE_FILE must keep defaultName');

      // Verify captureStudioEngine sends SAVE_SNAPSHOT and COPY_SNAPSHOT_CLIPBOARD types
      const capSrc = fs.readFileSync(path.join(ROOT, 'src/web/ui/captureStudioEngine.js'), 'utf8');
      assert.ok(/type:\s*'SAVE_SNAPSHOT'/.test(capSrc), 'captureStudioEngine must send type: SAVE_SNAPSHOT');
      assert.ok(/type:\s*'COPY_SNAPSHOT_CLIPBOARD'/.test(capSrc), 'captureStudioEngine must send type: COPY_SNAPSHOT_CLIPBOARD');
      assert.equal(/type:\s*'(SAVE_PNG|COPY_PNG)'/.test(capSrc), false, 'Legacy SAVE_PNG/COPY_PNG types must not remain');

      // Verify #btn-measure-angle calls toggleThreePointAngleMode (not toggleAngleMode)
      let angleCalls = 0;
      const ui = createWorkbenchUI({
        store,
        measureEngine: {
          toggleThreePointAngleMode: () => {
            angleCalls++;
            return true;
          }
        }
      });
      ui.init();
      dom.byId.get('btn-measure-angle').click();
      assert.equal(angleCalls, 1, '#btn-measure-angle must invoke toggleThreePointAngleMode');
      ui.dispose();
    } finally {
      globalThis.window = origWindow;
    }
  } finally {
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 15: Wave 1 Track A — Browser IPC False Propagation & Infill Presets
// -------------------------------------------------------------------------
await runTest('v4 Track A: postHost returning false falls back cleanly and materialsEngine wires .btn-preset-infill', async () => {
  const { createMaterialsEngine } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'render', 'materialsEngine.js')).href);
  const dom = installMockDom([
    'section-infill',
    'infill-slider',
    'infill-val',
    'print-est-mass',
    'print-est-length',
    'print-est-spool',
    'props-body-select'
  ]);
  const prevNav = globalThis.navigator;
  const prevBlob = globalThis.Blob;
  const prevUrl = globalThis.URL;
  try {
    const store = createCadStore();
    store.set('modelPhysicalProps', { volumeMm3: 10000, areaMm2: 1000, bbox: { x: 10, y: 10, z: 10 } });

    const btn50 = createMockElement('', 'BUTTON');
    btn50.classList.add('btn-preset-infill');
    btn50.dataset.infill = '50';
    btn50.setAttribute('data-infill', '50');
    dom.byId.get('section-infill').appendChild(btn50);
    dom.mockDoc.querySelectorAll = (sel) => (sel.includes('btn-preset-infill') ? [btn50] : []);

    const matEng = createMaterialsEngine({ store });
    matEng.selectMaterial('pla');
    const cleanup = matEng.initMassPanel();
    btn50.click();
    assert.equal(matEng.getInfill(), 50);
    assert.equal(dom.byId.get('infill-val').textContent, '50%');
    assert.equal(btn50.classList.contains('active'), true);
    // Shell-aware FDM: shell + 50% core = 6.94 g
    assert.equal(dom.byId.get('print-est-mass').textContent, '6.94 g');
    cleanup();

    // Browser fallback when postHostMessage returns false
    let downloadClicked = false;
    dom.mockDoc.createElement = (tag) => {
      const el = createMockElement('', tag);
      if (String(tag).toLowerCase() === 'a') el.click = () => { downloadClicked = true; };
      return el;
    };
    globalThis.Blob = /** @type {any} */ (class MockBlob {
      constructor(parts, opts) { this.parts = parts; this.opts = opts; }
    });
    globalThis.URL = /** @type {any} */ ({
      createObjectURL: () => 'blob:test',
      revokeObjectURL: () => {}
    });
    const copied = [];
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText: async (t) => copied.push(t) } },
      configurable: true,
      writable: true
    });

    const interactions = createCadInteractions({
      store,
      postHostMessage: () => false
    });
    const bom = interactions.exportBomCsv({
      modelName: 'Part.step',
      rows: [{ index: 1, name: 'Body', count: 1, length: 10, width: 10, height: 10, unit: 'mm', material: 'Steel', unitMassG: 5, totalMassG: 5, visible: true }]
    });
    assert.equal(bom.method, 'download');
    assert.equal(downloadClicked, true);
    const copiedRes = await interactions.copyBomTable({
      rows: [{ index: 1, name: 'Body', count: 1, length: 10, width: 10, height: 10, unit: 'mm', material: 'Steel', unitMassG: 5, totalMassG: 5, visible: true }]
    });
    assert.equal(copiedRes.method, 'clipboard');
    assert.equal(copied.length, 1);
  } finally {
    globalThis.Blob = prevBlob;
    globalThis.URL = prevUrl;
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true, writable: true });
    dom.restore();
  }
});

// -------------------------------------------------------------------------
// Test 16: Wave 1 v4.5 Integration (UI Barrel, main.js Wiring & View/RealView Sync)
// -------------------------------------------------------------------------
await runTest('v4.5 Wave 1 Integration: ui/index.js exports cadIcons, main.js wires all Wave 1 subsystems & Zebra orientation bridges cleanly', async () => {
  const uiIndex = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'ui', 'index.js')).href);
  assert.equal(typeof uiIndex.renderCadIcon, 'function', 'ui/index.js exports renderCadIcon');
  assert.ok(uiIndex.CAD_ICONS && uiIndex.CAD_ICON_NAMES.length >= 29, 'ui/index.js exports CAD_ICONS and CAD_ICON_NAMES');

  const mainSrc = fs.readFileSync(path.join(ROOT, 'src/web/main.js'), 'utf8');
  for (const sym of [
    'upAxisController',
    'orbitController',
    'setGridVisible',
    'setContactShadowVisible',
    'setOriginAxesVisible',
    'setEdgeStyle',
    'setRealViewEnvRotation',
    'setRealViewFloorBlur',
    'setRealViewFloorReflectivity',
    'setMatcapPreset',
    'setZebraOptions',
    'openBlueprintPreview',
    'alignNormalToFace',
    'alignFaceAsFloor',
    'quickCopyStudioRender',
    'badge-format-pill',
    'syncInfoBadgeMetadata'
  ]) {
    assert.ok(mainSrc.includes(sym), `main.js must wire Wave 1 symbol "${sym}"`);
  }

  const { createRendererCore } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'render', 'rendererCore.js')).href);
  const dom = installMockDom([
    'inspector-drawer',
    'canvas-container',
    'badge-filename',
    'badge-format-pill',
    'badge-sw-desc',
    'zebra-freq-slider',
    'zebra-freq-val',
    'rv-env-rot-slider',
    'rv-env-rot-val'
  ]);
  try {
    const store = createCadStore();
    const core = createRendererCore({ store });
    const mockRenderer = {
      capabilities: { isWebGL2: true, maxSamples: 4 },
      clippingPlanes: [],
      shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
      xr: { enabled: false },
      state: { buffers: { depth: { setMask() {} } }, viewport() {} },
      renderLists: { dispose() {} },
      _w: 1024,
      _h: 768,
      domElement: dom.byId.get('canvas-container'),
      getPixelRatio: () => 1,
      setPixelRatio: () => {},
      getSize: (o) => { o.set(1024, 768); return o; },
      setSize: () => {},
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      render: () => {},
      dispose: () => {}
    };
    const mockControls = {
      target: { set() {}, copy() {}, clone() { return this; } },
      mouseButtons: null,
      orbitMode: 'free',
      setOrbitMode(m) { this.orbitMode = m; },
      setUpAxisVector() {},
      setRaycastProvider() {},
      addEventListener() {},
      update: () => false,
      dispose: () => {}
    };
    core.initViewport(null, { renderer: mockRenderer, controls: mockControls });
    core.ingestTessellatedModel({
      format: 'SLDPRT',
      fileName: 'Housing.sldprt',
      meshes: [
        {
          name: 'Housing_Body',
          position: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10]),
          index: new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3])
        }
      ]
    });

    let bpOpened = 0;
    const ui = createWorkbenchUI({
      store,
      rendererCore: core,
      getRendererCore: () => core,
      displayModes: core.displayModes,
      realView: core.realViewEngine,
      cameraFraming: core.cameraFraming,
      upAxisController: core.upAxisController,
      orbitController: mockControls,
      setGridVisible: (v) => core.setGridVisible(v),
      setContactShadowVisible: (v) => core.setContactShadowVisible(v),
      setOriginAxesVisible: (v) => core.setOriginAxesVisible(v),
      setEdgeStyle: (s) => core.setEdgeStyle(s),
      setOrbitMode: (m) => mockControls.setOrbitMode(m),
      setUpAxisMode: (m) => core.upAxisController.setMode(m),
      toggleUpAxisFlip: () => core.upAxisController.toggleFlip(),
      setMatcapPreset: (p) => core.displayModes.setMatcapPreset(p),
      setZebraOptions: (opts) =>
        core.displayModes.setZebraOptions({
          frequency: opts?.frequency,
          orientation: opts?.orientation || opts?.direction
        }),
      setRealViewEnvRotation: (deg) => core.realViewEngine.setEnvRotation(deg),
      openBlueprintPreview: () => { bpOpened++; },
      blueprintEngine: { openBlueprintPreview: () => { bpOpened++; } }
    });
    ui.init();

    ui.setGridVisibleState(false);
    assert.equal(core.getGridHelper().visible, false);
    ui.setOriginAxesVisibleState(true);
    assert.equal(core.getOriginAxesGroup().visible, true);
    ui.setOrbitModeState('turntable');
    assert.equal(mockControls.orbitMode, 'turntable');
    ui.setUpAxisModeState('Z');
    assert.equal(core.upAxisController.getEffectiveAxisId(), 'Z');
    ui.setMatcapPresetState('chrome_inspect');
    assert.equal(core.displayModes.getMatcapPreset(), 'chrome_inspect');
    ui.setZebraOptionsState({ frequency: 24, direction: 'vertical' });
    assert.deepEqual(core.displayModes.getZebraOptions(), { frequency: 24, orientation: 'vertical' });
    ui.setRealViewEnvRotation(135);
    assert.equal(core.realViewEngine.getEnvRotation(), 135);
    ui.triggerBlueprintToggle();
    assert.equal(bpOpened, 1);

    ui.syncInfoBadgeMetadata({ fileName: 'Housing.sldprt', format: 'SLDPRT', description: 'Main Gearbox Housing' });
    assert.equal(dom.byId.get('badge-filename').textContent, 'Housing.sldprt');
    assert.equal(dom.byId.get('badge-format-pill').textContent, 'SLDPRT');
    assert.equal(dom.byId.get('badge-sw-desc').textContent, 'Main Gearbox Housing');

    ui.dispose();
    core.dispose();
  } finally {
    dom.restore();
  }
});

console.log(`\nWave 3 UI & Styling Results: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
