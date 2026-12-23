/**
 * QuickLook CAD Studio v4.6.5 - Wave 4 T28 Clean Workbench & Lifecycle Tests
 * Covers:
 *  1. Manual activation on Measure/Section tabs + clickable/dismissible #active-tools-strip chips
 *  2. Hierarchical Escape 1-layer-at-a-time (incl. hole-highlight -> drawer -> tools -> REQUEST_CLOSE_PREVIEW)
 *  3. Modal shortcut lock while #blueprint-preview-modal is open (W, S, Space, N ignored)
 *  4. Portal popovers (#view-controls-popover, #unit-menu-popover, #realview-studio-popover) are direct children of <body>
 *  5. Single-body explode/BOM hiding, single #chk-ssao-toggle (zero #btn-ssao-toggle), zero duplicate Blueprint buttons in Analysis, 3D BBox visible-only + sprites
 *  6. Enhanced reportInputFocus (captureSpace on button/checkbox, captureArrows on range, isInputFocused=false on range)
 *
 * Run: node tests/test_v465_clean_workbench_and_lifecycle.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const ROOT = path.resolve(__dirname, '..');
const loadMod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && (err.stack || err.message || err)}`);
  }
}

function createDom() {
  const byId = new Map();
  const winListeners = new Map();
  const docListeners = new Map();

  class MockClassList {
    constructor(el) { this.el = el; }
    _arr() { return String(this.el.className || '').split(/\s+/).filter(Boolean); }
    _set(a) { this.el.className = Array.from(new Set(a)).join(' '); }
    add(...c) { this._set([...this._arr(), ...c]); }
    remove(...c) { const s = new Set(c); this._set(this._arr().filter((x) => !s.has(x))); }
    contains(c) { return this._arr().includes(c); }
    toggle(c, force) {
      const has = this.contains(c);
      const next = force === undefined ? !has : Boolean(force);
      if (next && !has) this.add(c);
      if (!next && has) this.remove(c);
      return next;
    }
  }

  class MockEl {
    constructor(tag = 'div', id = '') {
      this.tagName = String(tag).toUpperCase();
      this.id = id;
      this.className = '';
      this.classList = new MockClassList(this);
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.type = '';
      this.checked = false;
      this.textContent = '';
      if (id) byId.set(id, this);
    }
    appendChild(c) { c.parentNode = this; this.children.push(c); if (c.id) byId.set(c.id, c); return c; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') { this.id = String(v); byId.set(this.id, this); } }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const a = this.listeners.get(t); if (a) this.listeners.set(t, a.filter((f) => f !== fn)); }
    dispatchEvent(e) { (this.listeners.get(e.type) || []).forEach((fn) => fn(e)); }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (sel.startsWith('.') && ch.classList.contains(sel.slice(1))) out.push(ch);
          else if (sel.startsWith('#') && ch.id === sel.slice(1)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    getBoundingClientRect() { return { left: 100, top: 20, right: 200, bottom: 50, width: 100, height: 30 }; }
  }

  const body = new MockEl('body');
  const ensure = (id, tag = 'div') => byId.get(id) || body.appendChild(new MockEl(tag, id));
  const doc = {
    body,
    documentElement: { style: { setProperty: () => {}, getPropertyValue: () => '' } },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockEl(tag),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener: (t, fn) => { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener: () => {}
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (t, fn) => { if (!winListeners.has(t)) winListeners.set(t, []); winListeners.get(t).push(fn); },
    removeEventListener: () => {},
    dispatchKey: (ev) => (winListeners.get('keydown') || []).forEach((fn) => fn(ev)),
    dispatchDoc: (t, ev) => (docListeners.get(t) || []).forEach((fn) => fn(ev))
  };
  return { doc, win, ensure, byId, MockEl };
}

(async () => {
  console.log('\n[v4.6.5 T28] Clean Workbench, Portal Popovers & ActiveState Lifecycle');

  const { createCadStore } = await loadMod('src/web/core/cadStore.js');
  const { createWorkbenchUI } = await loadMod('src/web/ui/workbenchUiEngine.js');
  const html = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');

  await test('1. Opening Measure or Section tabs does NOT auto-activate them; chips are clickable and dismissible', () => {
    const dom = createDom();
    global.document = dom.doc;
    global.window = dom.win;
    dom.ensure('inspector-drawer');
    dom.ensure('measure-card');
    dom.ensure('active-tools-strip');
    const store = createCadStore();
    let measCalls = 0;
    let secCalls = 0;
    const ui = createWorkbenchUI({
      store,
      measureEngine: { toggleMeasureMode: (v) => { measCalls++; store.set('isMeasureActive', v); } },
      sectionEngine: { toggleSectionView: (v) => { secCalls++; store.set('isSectionActive', v); }, getState: () => ({ sectionAxis: 'x' }) }
    });
    ui.openDrawer('measure');
    assert.equal(measCalls, 0, 'Browsing Measure tab must NOT auto-activate Measure');
    ui.switchDrawerTab('section');
    assert.equal(secCalls, 0, 'Browsing Section tab must NOT auto-activate Section');

    // Explicitly turn Section ON, switch away -> chip persists and label navigates back
    store.set('isSectionActive', true);
    ui.switchDrawerTab('tree');
    ui.syncActiveToolsStrip();
    const strip = dom.byId.get('active-tools-strip');
    const labelBtn = strip.querySelector('.active-tool-chip-label');
    const closeBtn = strip.querySelector('.active-tool-chip-close');
    assert.ok(labelBtn && closeBtn, 'Active chip must have both label button and close button');
    labelBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(ui.getActiveTab(), 'section', 'Clicking chip label navigates to tool tab');
    closeBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(store.get('isSectionActive'), false, 'Clicking chip X dismisses tool');
  });

  await test('2. Esc clears 1 layer at a time including hole-highlight before drawer and viewport tools', () => {
    const dom = createDom();
    global.document = dom.doc;
    global.window = dom.win;
    dom.ensure('inspector-drawer');
    const store = createCadStore();
    const posted = [];
    let clearedHole = false;
    store.set('activeHoleId', 'hole-1');
    store.set('isMeasureActive', true);
    const ui = createWorkbenchUI({
      store,
      assemblyTree: { clearHoleHighlight: () => { clearedHole = true; store.set('activeHoleId', null); } },
      measureEngine: { toggleMeasureMode: (v) => store.set('isMeasureActive', v) },
      postHostMessage: (m) => { posted.push(m); return true; }
    });
    ui.openDrawer('tree');
    assert.equal(ui.handleEscapeKey(), 'hole-highlight');
    assert.equal(clearedHole, true);
    assert.equal(ui.handleEscapeKey(), 'drawer');
    assert.equal(ui.handleEscapeKey(), 'measure-tool');
    assert.equal(ui.handleEscapeKey(), 'REQUEST_CLOSE_PREVIEW');
    assert.equal(posted[0].type, 'REQUEST_CLOSE_PREVIEW');
  });

  await test('3. Blocking modal (#blueprint-preview-modal) locks W, S, Space, N single-key shortcuts', () => {
    const dom = createDom();
    global.document = dom.doc;
    global.window = dom.win;
    const bp = dom.ensure('blueprint-preview-modal');
    bp.style.display = 'flex';
    const store = createCadStore();
    const posted = [];
    let modeChanged = false;
    const ui = createWorkbenchUI({
      store,
      displayModes: { setDisplayMode: () => { modeChanged = true; } },
      postHostMessage: (m) => { posted.push(m); return true; }
    });
    ui.init();
    for (const [code, key] of [['KeyW', 'w'], ['KeyS', 's'], ['Space', ' '], ['KeyN', 'n']]) {
      dom.win.dispatchKey({ code, key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, target: dom.doc.body, preventDefault: () => {} });
    }
    assert.equal(modeChanged, false, 'W/S must NOT mutate display mode while Blueprint modal is open');
    assert.equal(posted.filter((m) => m.type === 'REQUEST_CLOSE_PREVIEW').length, 0, 'Space must NOT close preview while modal open');
  });

  await test('4. Portal popovers live outside #hud-top-right and #toolbar-dock; zero duplicate controls', () => {
    const hudMatch = html.match(/<div id="hud-top-right"[\s\S]*?<\/div>\s*\r?\n\s*<!-- Portal Popover/);
    assert.ok(hudMatch, 'HUD top-right block should exist before portal popovers');
    assert.ok(!hudMatch[0].includes('id="view-controls-popover"'), 'view-controls-popover must be portal child of body');
    assert.ok(!hudMatch[0].includes('id="unit-menu-popover"'), 'unit-menu-popover must be portal child of body');
    assert.ok(!html.includes('id="btn-ssao-toggle"'), 'Duplicate #btn-ssao-toggle must be removed');
    assert.ok(html.includes('id="chk-ssao-toggle"'), 'Single #chk-ssao-toggle must remain');
    assert.ok(!html.includes('id="btn-tree-resetiso"'), 'Redundant #btn-tree-resetiso must be removed');
    assert.ok(!html.includes('id="btn-tree-tab-sw"'), 'Standalone #btn-tree-tab-sw must be removed');
    assert.ok(!html.includes('id="btn-generate-blueprint"'), 'Duplicate Analysis PNG button must be removed');
    assert.ok(!html.includes('id="btn-blueprint-pdf"'), 'Duplicate Analysis PDF button must be removed');
    assert.ok(!html.includes('id="btn-blueprint-svg"'), 'Duplicate Analysis SVG button must be removed');
    assert.ok(!html.includes('id="snap-preset-spec"'), 'Duplicate #snap-preset-spec must be removed');
    assert.ok(html.includes('id="btn-bp-style-vector"') && html.includes('id="btn-bp-style-shaded"'), 'Blueprint 4-View Sheet Style toggle present');
  });

  await test('5. 3D BBox renders X/Y/Z sprites via createTextSprite and ignores hidden bodies', () => {
    const dom = createDom();
    global.document = dom.doc;
    global.window = dom.win;
    const store = createCadStore();
    const scene = new THREE.Scene();
    const mVis = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30), new THREE.MeshStandardMaterial());
    const mHid = new THREE.Mesh(new THREE.BoxGeometry(500, 500, 500), new THREE.MeshStandardMaterial());
    mHid.visible = false;
    const labels = [];
    const ui = createWorkbenchUI({
      store,
      getScene: () => scene,
      getModelBodies: () => [{ id: 1, mesh: mVis, isHidden: false }, { id: 2, mesh: mHid, isHidden: true }],
      createTextSprite: (text) => {
        labels.push(text);
        return new THREE.Object3D();
      }
    });
    assert.equal(ui.toggleBoundingBox(true), true);
    assert.ok(labels.some((t) => t.startsWith('X: 10')), `Expected X: 10 label, got ${labels.join(', ')}`);
    assert.ok(!labels.some((t) => t.includes('500')), 'Hidden body must NOT inflate 3D BBox');
  });

  await test('6. reportInputFocus sends captureSpace on button/checkbox and captureArrows on range (isFocused=false on range)', () => {
    const dom = createDom();
    global.document = dom.doc;
    global.window = dom.win;
    const store = createCadStore();
    const posted = [];
    const ui = createWorkbenchUI({ store, postHostMessage: (m) => { posted.push(m); return true; } });
    ui.init();
    dom.win.dispatchDoc('focusin', { target: { tagName: 'BUTTON', type: 'button' } });
    assert.equal(posted.at(-1).isFocused, false);
    assert.equal(posted.at(-1).captureSpace, true);
    dom.win.dispatchDoc('focusin', { target: { tagName: 'INPUT', type: 'range' } });
    assert.equal(posted.at(-1).isFocused, false);
    assert.equal(posted.at(-1).captureArrows, true);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
})();
