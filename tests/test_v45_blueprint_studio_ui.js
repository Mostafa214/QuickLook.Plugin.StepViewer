/**
 * QuickLook CAD Studio v4.5 - Dedicated 2D Blueprint Studio UI & 5-Export Tests (T10)
 * Run: node tests/test_v45_blueprint_studio_ui.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const loadStore = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', 'cadStore.js')).href);
const loadBpEngine = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'blueprintSvgEngine.js')).href);

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function createMockElement(id, tagName = 'DIV') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = {};
  return {
    id,
    tagName,
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    style: {},
    attrs,
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) {
          classes.add(c);
        } else {
          classes.delete(c);
        }
      },
      contains: (c) => classes.has(c)
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 700 }; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter((f) => f !== fn));
    },
    dispatch(type, eventObj = {}) {
      const ev = { type, target: this, preventDefault: () => {}, ...eventObj };
      for (const fn of (listeners.get(type) || [])) {
        fn(ev);
      }
    },
    click() {
      this.dispatch('click');
    }
  };
}

function installBlueprintStudioDom() {
  const ids = [
    'blueprint-preview-modal', 'bp-modal-subtitle', 'bp-footer-paper-pill',
    'bp-studio-sidebar', 'btn-bp-toggle-sidebar', 'btn-close-blueprint-modal',
    'btn-bp-proj-first', 'btn-bp-proj-third', 'btn-bp-hlr-dashed', 'btn-bp-hlr-clean',
    'btn-bp-paper-a4', 'btn-bp-paper-a3', 'btn-bp-paper-a2',
    'btn-bp-orient-landscape', 'btn-bp-orient-portrait',
    'bp-scale-select', 'bp-up-axis-select', 'bp-front-dir-select',
    'chk-bp-view-front', 'chk-bp-view-top', 'chk-bp-view-right', 'chk-bp-view-left', 'chk-bp-view-iso',
    'btn-bp-iso-hlr', 'btn-bp-iso-realview',
    'chk-bp-hidden', 'chk-bp-centerlines', 'chk-bp-dims', 'chk-bp-hole-callouts', 'chk-bp-qr',
    'btn-bp-lw-iso', 'btn-bp-lw-bold', 'btn-bp-lw-hairline',
    'btn-bp-theme-paper', 'btn-bp-theme-blueprint', 'btn-bp-theme-dark',
    'bp-tb-title', 'bp-tb-drawing-no', 'bp-tb-revision', 'bp-tb-drawn-by', 'bp-tb-checked-by',
    'bp-tb-company', 'bp-tb-material', 'bp-tb-finish', 'bp-tb-tolerance', 'bp-tb-notes',
    'btn-bp-zoom-out', 'bp-zoom-readout', 'btn-bp-zoom-in', 'btn-bp-zoom-fit', 'btn-bp-zoom-100',
    'bp-loading-indicator', 'bp-error-banner', 'bp-stage-viewport', 'blueprint-preview-stage',
    'btn-bp-copy-png', 'btn-bp-export-png', 'btn-bp-export-pdf', 'btn-bp-export-svg', 'btn-bp-export-dxf'
  ];
  const map = new Map();
  for (const id of ids) {
    const tag = id.startsWith('chk-') || id.startsWith('bp-tb-') ? 'INPUT'
      : id.endsWith('-select') ? 'SELECT'
      : id.startsWith('btn-') ? 'BUTTON'
      : 'DIV';
    map.set(id, createMockElement(id, tag));
  }
  const winListeners = new Map();
  const storage = new Map();
  global.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v))
  };
  global.document = {
    getElementById: (id) => map.get(id) || null
  };
  global.window = {
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      if (!winListeners.has(t)) return;
      winListeners.set(t, winListeners.get(t).filter((f) => f !== fn));
    },
    dispatchWindow: (t, ev) => {
      for (const fn of (winListeners.get(t) || [])) fn(ev);
    }
  };
  return { map, storage };
}

function makeTestBodies() {
  const plate = new THREE.Mesh(new THREE.BoxGeometry(80, 12, 50), new THREE.MeshBasicMaterial());
  plate.updateMatrixWorld(true);
  const features = [
    { type: 'circle', diameter: 10, center: [-25, 6, 0], normal: [0, 1, 0], isHole: true },
    { type: 'circle', diameter: 10, center: [25, 6, 0], normal: [0, 1, 0], isHole: true }
  ];
  return { bodies: [{ id: 1, name: 'Motor_Plate', mesh: plate }], features };
}

test('T10-1: viewer.html includes all Blueprint Studio controls with zero emojis/em-dashes', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'Assets', 'viewer.html'), 'utf8');
  const bpModalSection = html.split('id="blueprint-preview-modal"')[1]?.split('id="shortcuts-overlay-modal"')[0] || '';
  assert.ok(bpModalSection.length > 500, 'Blueprint modal markup must exist');
  assert.ok(!bpModalSection.includes('—'), 'Blueprint Studio UI must contain zero em dashes');
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(bpModalSection), 'Blueprint Studio UI must contain zero emojis');

  const requiredIds = [
    'btn-blueprint-dock', 'btn-preview-blueprint', 'btn-generate-blueprint', 'btn-blueprint-pdf', 'btn-blueprint-svg',
    'btn-bp-paper-a4', 'btn-bp-paper-a3', 'btn-bp-paper-a2',
    'btn-bp-orient-landscape', 'btn-bp-orient-portrait',
    'bp-scale-select', 'bp-up-axis-select', 'bp-front-dir-select',
    'chk-bp-view-front', 'chk-bp-view-top', 'chk-bp-view-right', 'chk-bp-view-left', 'chk-bp-view-iso',
    'btn-bp-iso-hlr', 'btn-bp-iso-realview',
    'chk-bp-hidden', 'chk-bp-centerlines', 'chk-bp-dims', 'chk-bp-hole-callouts', 'chk-bp-qr',
    'btn-bp-lw-iso', 'btn-bp-lw-bold', 'btn-bp-lw-hairline',
    'btn-bp-theme-paper', 'btn-bp-theme-blueprint', 'btn-bp-theme-dark',
    'bp-tb-title', 'bp-tb-drawing-no', 'bp-tb-revision', 'bp-tb-drawn-by', 'bp-tb-checked-by',
    'bp-tb-company', 'bp-tb-material', 'bp-tb-finish', 'bp-tb-tolerance', 'bp-tb-notes',
    'btn-bp-zoom-out', 'bp-zoom-readout', 'btn-bp-zoom-in', 'btn-bp-zoom-fit', 'btn-bp-zoom-100',
    'btn-bp-copy-png', 'btn-bp-export-png', 'btn-bp-export-pdf', 'btn-bp-export-svg', 'btn-bp-export-dxf'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `viewer.html missing Blueprint Studio id="${id}"`);
  }
});

test('T10-2: Open Blueprint Studio, toggle Paper/Theme/HoleCallouts/QR/RealView-Iso & editable Title Block', async () => {
  const { map, storage } = installBlueprintStudioDom();
  const { createCadStore } = await loadStore();
  const { createBlueprintSvgEngine } = await loadBpEngine();

  const store = createCadStore();
  store.set('swMetadata', {
    customProperties: {
      Company: 'AeroTech Labs',
      DrawnBy: 'S. Karimi',
      PartNo: 'AT-450-MP'
    }
  });

  const { bodies, features } = makeTestBodies();
  const fakeIsoJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
  let rvCalls = 0;

  const engine = createBlueprintSvgEngine({
    store,
    getModelBodies: () => bodies,
    getModelEdgeFeatures: () => features,
    getLoadedFileName: () => 'Motor_Plate.sldprt',
    getUpAxis: () => 'Y',
    captureIsoRealViewRender: async () => {
      rvCalls++;
      return fakeIsoJpeg;
    }
  });

  const opened = engine.openBlueprintPreview();
  assert.equal(opened, true);
  assert.equal(map.get('blueprint-preview-modal').style.display, 'flex');
  assert.ok(map.get('blueprint-preview-stage').innerHTML.includes('<svg '));
  assert.equal(map.get('bp-tb-company').value, 'AeroTech Labs', 'SW customProperties must auto-seed Company');
  assert.equal(map.get('bp-tb-drawn-by').value, 'S. Karimi', 'SW customProperties must auto-seed Drawn By');
  assert.equal(map.get('bp-tb-drawing-no').value, 'AT-450-MP', 'SW customProperties must auto-seed Drawing No');

  // Toggle paper A2, portrait, theme blueprint, QR, RealView Iso
  map.get('btn-bp-paper-a2').click();
  map.get('btn-bp-orient-portrait').click();
  map.get('btn-bp-theme-blueprint').click();
  map.get('chk-bp-qr').checked = true;
  map.get('chk-bp-qr').dispatch('change');
  await engine.refreshBlueprintPreview({ isoMode: 'realview' });

  const stageSvg = map.get('blueprint-preview-stage').innerHTML;
  assert.ok(stageSvg.includes('data-paper="A2"'));
  assert.ok(stageSvg.includes('data-orientation="portrait"'));
  assert.ok(stageSvg.includes('data-theme="blueprint"'));
  assert.ok(stageSvg.includes('<g class="qr-code">'));
  assert.ok(stageSvg.includes('2× Ø10.00'));
  assert.ok(stageSvg.includes('data-iso-mode="realview"'));
  assert.equal(rvCalls, 1);

  // Edit title block via debounced input & verify localStorage branding sync
  const coInput = map.get('bp-tb-company');
  coInput.value = 'Precision Works Ltd';
  coInput.dispatch('input');
  assert.equal(storage.get('stepviewer_snap_company'), 'Precision Works Ltd');
  await new Promise((r) => setTimeout(r, 320));
  assert.ok(map.get('blueprint-preview-stage').innerHTML.includes('Precision Works Ltd'));

  engine.dispose();
});

test('T10-3: Pan/Zoom helpers clamp zoom [0.25..4.0], wheel zoom & Fit Sheet resets transform', async () => {
  const { map } = installBlueprintStudioDom();
  const { createCadStore } = await loadStore();
  const { createBlueprintSvgEngine } = await loadBpEngine();
  const { bodies } = makeTestBodies();

  const engine = createBlueprintSvgEngine({
    store: createCadStore(),
    getModelBodies: () => bodies
  });
  engine.openBlueprintPreview();

  assert.equal(engine.setZoom(10), 4.0, 'Zoom must clamp at 4.0 max');
  assert.equal(map.get('bp-zoom-readout').textContent, '400%');

  assert.equal(engine.setZoom(0.1), 0.25, 'Zoom must clamp at 0.25 min');
  assert.equal(map.get('bp-zoom-readout').textContent, '25%');

  map.get('btn-bp-zoom-in').click();
  assert.ok(engine.getStudioState().zoom > 0.25);

  const vp = map.get('bp-stage-viewport');
  vp.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  global.window.dispatchWindow('pointermove', { clientX: 160, clientY: 140 });
  global.window.dispatchWindow('pointerup', {});
  assert.equal(engine.getStudioState().panX, 60);
  assert.equal(engine.getStudioState().panY, 40);

  map.get('btn-bp-zoom-fit').click();
  const stateAfterFit = engine.getStudioState();
  assert.ok(stateAfterFit.zoom >= 0.25 && stateAfterFit.zoom <= 1.0, 'Fit Sheet should fit viewport');
  assert.equal(stateAfterFit.panX, 0);
  assert.equal(stateAfterFit.panY, 0);
  assert.equal(map.get('bp-zoom-readout').textContent, `${Math.round(stateAfterFit.zoom * 100)}%`);

  engine.dispose();
});

test('T10-4: All 5 Exports (Copy PNG, PNG, Vector PDF, SVG, DXF) dispatch exact IPC payloads', async () => {
  installBlueprintStudioDom();
  const { createCadStore } = await loadStore();
  const { createBlueprintSvgEngine } = await loadBpEngine();
  const { bodies, features } = makeTestBodies();

  const posted = [];
  const engine = createBlueprintSvgEngine({
    store: createCadStore(),
    getModelBodies: () => bodies,
    getModelEdgeFeatures: () => features,
    getLoadedFileName: () => 'Flange_Gearbox.step',
    postHostMessage: (msg) => {
      posted.push(msg);
      return true;
    }
  });

  engine.openBlueprintPreview();

  // 1. Copy PNG
  await engine.copyBlueprintPng();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'COPY_SNAPSHOT_CLIPBOARD');
  assert.equal(posted[0].format, 'png');

  // 2. PNG 300 DPI
  await engine.downloadPng();
  assert.equal(posted.length, 2);
  assert.equal(posted[1].type, 'SAVE_SNAPSHOT');
  assert.ok(posted[1].defaultName.endsWith('.png'));

  // 3. True Vector PDF 1.4
  await engine.downloadPdf();
  assert.equal(posted.length, 3);
  assert.equal(posted[2].type, 'SAVE_SNAPSHOT');
  assert.ok(posted[2].defaultName.endsWith('.pdf'));
  assert.ok(posted[2].data.startsWith('data:application/pdf;base64,'));
  const pdfRaw = Buffer.from(posted[2].data.split(',')[1], 'base64').toString('latin1');
  assert.ok(pdfRaw.startsWith('%PDF-1.4'), 'PDF export must be valid PDF 1.4');
  assert.ok(pdfRaw.includes('/Helvetica'), 'Vector PDF must include Helvetica Type1 font');
  assert.ok(pdfRaw.includes('xref') && pdfRaw.includes('%%EOF'), 'Vector PDF must include valid xref and EOF');

  // 4. Vector SVG
  await engine.downloadSvg();
  assert.equal(posted.length, 4);
  assert.equal(posted[3].type, 'SAVE_SNAPSHOT');
  assert.ok(posted[3].defaultName.endsWith('.svg'));

  // 5. Layered DXF via SAVE_FILE
  await engine.downloadDxf();
  assert.equal(posted.length, 5);
  assert.equal(posted[4].type, 'SAVE_FILE');
  assert.equal(posted[4].format, 'dxf');
  assert.ok(posted[4].fileName.endsWith('.dxf'));
  assert.ok(posted[4].data.includes('HEADER') && posted[4].data.includes('ENTITIES') && posted[4].data.includes('EOF'));
  assert.ok(posted[4].data.includes('VISIBLE') && posted[4].data.includes('DIMENSIONS'));

  engine.dispose();
});

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${(err && err.stack || err).toString().split('\n').slice(0, 6).join('\n        ')}`);
    }
  }
  console.log(`\nT10 Blueprint Studio UI: ${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
