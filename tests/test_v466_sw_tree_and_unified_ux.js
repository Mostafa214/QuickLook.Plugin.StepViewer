/**
 * QuickLook CAD Studio v4.6.6 - T33 Unified RealView (Option A), Touchpad Mode,
 * Shortcut Auto-Activation (M/S) & Authentic SolidWorks FeatureManager Tree Tests
 *
 * Run: node tests/test_v466_sw_tree_and_unified_ux.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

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

function matchesSelector(el, sel) {
  const s = sel.trim();
  if (!s) return false;
  if (s.startsWith('#')) return el.id === s.slice(1);
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1);
    const eq = inner.indexOf('=');
    if (eq >= 0) {
      const attr = inner.slice(0, eq).trim();
      const val = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      return el.getAttribute(attr) === val;
    }
    return el.hasAttribute(inner);
  }
  const attrM = s.match(/^([.#][a-zA-Z0-9_-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]+)")?\]$/);
  if (attrM) {
    if (!matchesSelector(el, attrM[1])) return false;
    return attrM[3] !== undefined ? el.getAttribute(attrM[2]) === attrM[3] : el.hasAttribute(attrM[2]);
  }
  if (s.startsWith('.')) {
    return s.slice(1).split('.').every((cls) => el.classList.contains(cls));
  }
  return el.tagName.toLowerCase() === s.toLowerCase();
}

function createMockDomEnv() {
  const byId = new Map();
  const winListeners = new Map();
  const docListeners = new Map();
  const storageMap = new Map();

  class MockEl {
    constructor(tag = 'div', id = '') {
      this.tagName = String(tag).toUpperCase();
      this.id = id;
      this.className = '';
      this.classList = new MockClassList(this);
      this.style = { display: '' };
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.type = '';
      this.value = '';
      this.checked = false;
      this.open = false;
      this._textContent = '';
      this._innerHTML = '';
      if (id) byId.set(id, this);
    }
    set innerHTML(val) {
      this._innerHTML = String(val ?? '');
      if (this._innerHTML === '') this.children = [];
    }
    get innerHTML() {
      if (this._innerHTML) return this._innerHTML;
      return this.children.map((c) => c.outerHTML || c.innerHTML || c.textContent).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this._innerHTML = '';
      this.children = [];
    }
    get textContent() {
      if (this.children.length > 0) return this.children.map((c) => c.textContent).join(' ');
      return this._textContent || this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }
    appendChild(child) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        child.parentNode.children = child.parentNode.children.filter((x) => x !== child);
      }
      child.parentNode = this;
      this.children.push(child);
      if (child.id) byId.set(child.id, child);
      return child;
    }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attributes.set(key, val);
      if (key === 'id') {
        this.id = val;
        byId.set(val, this);
      } else if (key === 'class') {
        this.className = val;
      } else if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      for (const ch of this.children) {
        if (ch.contains && ch.contains(target)) return true;
      }
      return false;
    }
    addEventListener(t, fn) {
      if (!this.listeners.has(t)) this.listeners.set(t, []);
      this.listeners.get(t).push(fn);
    }
    removeEventListener(t, fn) {
      const arr = this.listeners.get(t);
      if (arr) this.listeners.set(t, arr.filter((f) => f !== fn));
    }
    dispatchEvent(evt) {
      const e = Object.assign({
        type: 'click',
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {}
      }, evt || {});
      for (const fn of (this.listeners.get(e.type) || []).slice()) fn(e);
      return e;
    }
    click() {
      return this.dispatchEvent({ type: 'click' });
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (matchesSelector(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    getBoundingClientRect() {
      return { left: 260, top: 700, right: 360, bottom: 734, width: 100, height: 34 };
    }
  }

  const body = new MockEl('body');
  const htmlEl = new MockEl('html');
  htmlEl.appendChild(body);

  const ensure = (id, tag = 'div', attrs = {}) => {
    let el = byId.get(id);
    if (!el) {
      el = new MockEl(tag, id);
      body.appendChild(el);
    }
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };

  const doc = {
    documentElement: htmlEl,
    body,
    activeElement: body,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockEl(tag),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const a = docListeners.get(t);
      if (a) docListeners.set(t, a.filter((f) => f !== fn));
    }
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: (t, fn) => {
      const a = winListeners.get(t);
      if (a) winListeners.set(t, a.filter((f) => f !== fn));
    },
    dispatchKey: (ev) => {
      const e = Object.assign({
        target: body,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {}
      }, ev || {});
      for (const fn of (winListeners.get('keydown') || []).slice()) fn(e);
      return e;
    }
  };
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(String(k), String(v)),
    removeItem: (k) => storageMap.delete(k)
  };

  const prev = { document: global.document, window: global.window, localStorage: global.localStorage };
  global.document = doc;
  global.window = win;
  global.localStorage = storage;

  return {
    byId, body, doc, win, storage, storageMap, ensure, MockEl,
    restore() {
      global.document = prev.document;
      global.window = prev.window;
      global.localStorage = prev.localStorage;
    }
  };
}

function collectHtmlDeep(el) {
  let out = el._innerHTML || '';
  for (const ch of el.children || []) out += collectHtmlDeep(ch);
  return out;
}

(async () => {
  console.log('\n[v4.6.6 T33] Unified RealView, Touchpad Mode, M/S Shortcuts & SW FeatureManager Tree');

  const { createCadStore } = await loadMod('src/web/core/cadStore.js');
  const { createWorkbenchUI } = await loadMod('src/web/ui/workbenchUiEngine.js');
  const { createAssemblyTree } = await loadMod('src/web/ui/assemblyTree.js');
  const { CAD_ICONS, CAD_ICON_NAMES } = await loadMod('src/web/ui/cadIcons.js');

  const html = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'Assets/css/viewer.css'), 'utf8');

  await test('1. HTML shell has single #btn-realview, zero #btn-realview-menu, master switch, input mode buttons, material icon', () => {
    const rvMatches = html.match(/id="btn-realview"/g) || [];
    assert.equal(rvMatches.length, 1, 'Expected exactly one #btn-realview button');
    assert.equal(html.includes('id="btn-realview-menu"'), false, 'Duplicate #btn-realview-menu must be removed');
    assert.ok(html.includes('aria-controls="realview-studio-popover"'), 'Unified RealView must control popover');
    assert.ok(html.includes('id="btn-realview-master-toggle"') && html.includes('role="switch"'), 'Master ON/OFF switch missing');

    const popIdx = html.indexOf('id="realview-studio-popover"');
    const masterIdx = html.indexOf('id="btn-realview-master-toggle"');
    const viewPopIdx = html.indexOf('id="view-controls-popover"');
    const mouseIdx = html.indexOf('id="btn-input-mouse"');
    const trackpadIdx = html.indexOf('id="btn-input-trackpad"');
    assert.ok(masterIdx > popIdx && masterIdx < viewPopIdx, 'Master switch must sit inside #realview-studio-popover');
    assert.ok(mouseIdx > viewPopIdx && trackpadIdx > viewPopIdx, 'Input device buttons must sit inside #view-controls-popover');

    assert.ok(CAD_ICON_NAMES.includes('material') && CAD_ICONS.material.includes('<svg '), 'material icon missing from cadIcons.js');
    assert.ok(css.includes('.btn-realview-unified') && css.includes('.realview-master-toggle'), 'RealView CSS classes missing');
    assert.ok(css.includes('.sw-tree-children') && css.includes('--token-cad-body'), 'SW tree connector/token CSS missing');
    assert.equal(html.slice(popIdx, popIdx + 600).includes('\u2014'), false, 'No em dashes allowed in RealView popover');
  });

  await test('2. Unified RealView Option A state machine + Shift/Right-Click quick toggle + preset slider sync', () => {
    const dom = createMockDomEnv();
    try {
      const btnRv = dom.ensure('btn-realview', 'button', { 'aria-expanded': 'false', 'aria-pressed': 'false' });
      const rvPop = dom.ensure('realview-studio-popover', 'div', { 'aria-hidden': 'true' });
      const master = dom.ensure('btn-realview-master-toggle', 'button', { role: 'switch', 'aria-checked': 'false' });
      const badge = dom.ensure('realview-scene-badge', 'span');
      const showroomBtn = dom.ensure('btn-rv-scene-showroom', 'button', { class: 'realview-scene-btn', 'data-realview-scene': 'showroom' });
      const blurSlider = dom.ensure('rv-floor-blur-slider', 'input');
      const blurVal = dom.ensure('rv-floor-blur-val', 'span');
      const reflSlider = dom.ensure('rv-floor-refl-slider', 'input');
      const reflVal = dom.ensure('rv-floor-refl-val', 'span');
      rvPop.appendChild(master);
      rvPop.appendChild(badge);
      rvPop.appendChild(showroomBtn);
      rvPop.appendChild(blurSlider);
      rvPop.appendChild(blurVal);
      rvPop.appendChild(reflSlider);
      rvPop.appendChild(reflVal);

      let rvActive = false;
      let activeScene = 'industrial_dark';
      const presets = {
        industrial_dark: { floorBlur: 0.48, reflectivity: 0.34 },
        showroom: { floorBlur: 0.14, reflectivity: 0.56 }
      };
      const ui = createWorkbenchUI({
        store: createCadStore(),
        realView: {
          REALVIEW_SCENE_PRESETS: presets,
          isActive: () => rvActive,
          toggleRealViewMode: (force) => {
            rvActive = typeof force === 'boolean' ? force : !rvActive;
            return rvActive;
          },
          setRealViewScene: (id, opts) => {
            activeScene = id;
            if (opts?.enableRealView) rvActive = true;
            return { presetId: id, active: rvActive };
          },
          getFloorBlur: () => presets[activeScene].floorBlur,
          getFloorReflectivity: () => presets[activeScene].reflectivity
        }
      });
      ui.init();

      // OFF -> click enables RealView AND opens popover
      btnRv.click();
      assert.equal(rvActive, true);
      assert.equal(rvPop.classList.contains('open'), true);
      assert.equal(btnRv.classList.contains('active'), true);
      assert.equal(btnRv.getAttribute('aria-expanded'), 'true');
      assert.equal(master.getAttribute('aria-checked'), 'true');
      assert.equal(master.textContent, 'ON');

      // ON & open -> click closes popover, keeps RealView ON
      btnRv.click();
      assert.equal(rvActive, true);
      assert.equal(rvPop.classList.contains('open'), false);
      assert.equal(btnRv.classList.contains('active'), true);
      assert.equal(btnRv.getAttribute('aria-expanded'), 'false');

      // ON & closed -> click opens popover
      btnRv.click();
      assert.equal(rvActive, true);
      assert.equal(rvPop.classList.contains('open'), true);

      // Master switch turns RealView OFF cleanly
      master.click();
      assert.equal(rvActive, false);
      assert.equal(btnRv.classList.contains('active'), false);
      assert.equal(btnRv.getAttribute('aria-pressed'), 'false');
      assert.equal(master.getAttribute('aria-checked'), 'false');
      assert.equal(master.textContent, 'OFF');

      // Selecting Showroom auto-enables RealView & syncs preset sliders (14% blur / 56% refl)
      showroomBtn.click();
      assert.equal(rvActive, true);
      assert.equal(btnRv.classList.contains('active'), true);
      assert.equal(master.textContent, 'ON');
      assert.equal(blurVal.textContent, '14%');
      assert.equal(reflVal.textContent, '56%');

      // Shift+Click toggles OFF immediately & closes popover
      btnRv.dispatchEvent({ type: 'click', shiftKey: true });
      assert.equal(rvActive, false);
      assert.equal(rvPop.classList.contains('open'), false);

      // Right-click (contextmenu) toggles ON without opening popover
      const ctxEvt = btnRv.dispatchEvent({ type: 'contextmenu' });
      assert.equal(ctxEvt.defaultPrevented, true);
      assert.equal(rvActive, true);
      assert.equal(rvPop.classList.contains('open'), false);

      ui.dispose();
    } finally {
      dom.restore();
    }
  });

  await test('3. Input device toggle switches orbitController, persists localStorage, updates hint bar', () => {
    const dom = createMockDomEnv();
    try {
      const viewPop = dom.ensure('view-controls-popover');
      const btnMouse = dom.ensure('btn-input-mouse', 'button', { class: 'view-seg-btn active', 'data-input-mode': 'mouse', 'aria-pressed': 'true' });
      const btnTrackpad = dom.ensure('btn-input-trackpad', 'button', { class: 'view-seg-btn', 'data-input-mode': 'trackpad', 'aria-pressed': 'false' });
      const hintsItems = dom.ensure('hints-bar-items', 'div');
      viewPop.appendChild(btnMouse);
      viewPop.appendChild(btnTrackpad);

      const calls = [];
      const store = createCadStore();
      const ui = createWorkbenchUI({
        store,
        setInputMode: (m) => calls.push(m)
      });
      ui.init();

      btnTrackpad.click();
      assert.equal(calls[calls.length - 1], 'trackpad');
      assert.equal(store.get('inputMode'), 'trackpad');
      assert.equal(dom.storageMap.get('stepviewer_input_mode'), 'trackpad');
      assert.equal(btnTrackpad.classList.contains('active'), true);
      assert.equal(btnMouse.getAttribute('aria-pressed'), 'false');
      assert.ok(hintsItems.innerHTML.includes('2-Finger: Rotate') && hintsItems.innerHTML.includes('Pinch: Zoom'));

      btnMouse.click();
      assert.equal(calls[calls.length - 1], 'mouse');
      assert.equal(dom.storageMap.get('stepviewer_input_mode'), 'mouse');
      assert.ok(hintsItems.innerHTML.includes('Middle / Alt+Drag: Rotate'));

      // Reload persistence
      dom.storageMap.set('stepviewer_input_mode', 'trackpad');
      ui.dispose();
      const calls2 = [];
      const ui2 = createWorkbenchUI({ store: createCadStore(), setInputMode: (m) => calls2.push(m) });
      ui2.init();
      assert.equal(calls2[calls2.length - 1], 'trackpad');
      assert.equal(btnTrackpad.classList.contains('active'), true);
      ui2.dispose();
    } finally {
      dom.restore();
    }
  });

  await test('4. Info tab renders authentic recursive SolidWorks FeatureManager tree with nesting, icons, filter & body select', () => {
    const dom = createMockDomEnv();
    try {
      const container = dom.ensure('tree-props-content', 'div');
      const store = createCadStore();
      store.set('activeCadFormat', 'SLDASM');
      store.set('modelName', 'Gearbox_Assembly.SLDASM');

      const bodies = [
        { id: 0, name: 'Housing', mesh: { visible: true, material: { color: null } }, data: { color: [0.4, 0.5, 0.6], volumeMm3: 1000, areaMm2: 600 } },
        { id: 1, name: 'Input_Shaft', mesh: { visible: true, material: { color: null } }, data: { color: [0.7, 0.7, 0.7], volumeMm3: 500, areaMm2: 300 } }
      ];
      const swMetadata = {
        fileName: 'Gearbox_Assembly.SLDASM',
        material: 'AISI 304',
        configurations: [{ name: 'Default', isActive: true }]
      };
      const featureTree = {
        nodes: [
          { id: 'f-plane-front', name: 'Front Plane', kind: 'plane', icon: 'plane' },
          { id: 'f-origin', name: 'Origin', kind: 'origin', icon: 'origin' },
          {
            id: 'f-ext1',
            name: 'Boss-Extrude1',
            kind: 'extrudeBoss',
            icon: 'extrudeBoss',
            defaultCollapsed: true,
            children: [{ id: 'f-sk1', name: 'Sketch1', kind: 'sketch', icon: 'sketch' }]
          },
          { id: 'f-fil1', name: 'Fillet1', kind: 'fillet', icon: 'fillet', suppressed: true },
          {
            id: 'mates-folder',
            name: 'Mates',
            kind: 'folder',
            icon: 'folder',
            children: [
              { id: 'm-1', name: 'Coincident1', kind: 'mateCoincident', icon: 'mateCoincident' },
              { id: 'm-2', name: 'Concentric1', kind: 'mateConcentric', icon: 'mateConcentric' }
            ]
          }
        ]
      };

      store.set('swMetadata', swMetadata);
      store.set('featureTree', featureTree);
      store.set('modelBodies', bodies);

      const tree = createAssemblyTree({
        store,
        getModelBodies: () => bodies,
        focusBodyById: () => {}
      });
      tree.renderPropertiesTab(swMetadata);

      const fullHtml = collectHtmlDeep(container);
      assert.ok(fullHtml.includes('FeatureManager Design Tree'), 'Info tab missing FeatureManager Design Tree heading');
      assert.ok(fullHtml.includes('Material &lt;AISI 304&gt;'), 'Material node missing');
      assert.ok(fullHtml.includes('<svg '), 'Nodes must render SVG CAD icons');
      assert.ok(container.querySelector('.sw-tree-root'), 'Missing .sw-tree-root');

      // Absorbed Sketch1 stays nested & initially collapsed inside Boss-Extrude1 .sw-tree-children
      const nestedChildren = container.querySelectorAll('.sw-tree-children');
      assert.ok(nestedChildren.length >= 3, 'Expected Solid Bodies, Boss-Extrude1 absorbed sketch, and Mates nested containers');
      const extrudeWrap = container.querySelectorAll('.sw-feature-node-wrap').find((w) => {
        const r = w.querySelector('.sw-feature-row');
        return r && (r.dataset.featureKind === 'extrudeBoss' || r.getAttribute('data-feature-kind') === 'extrudeBoss');
      });
      assert.ok(extrudeWrap, 'Missing Boss-Extrude1 node wrapper');
      const extrudeKids = extrudeWrap.querySelector('.sw-tree-children');
      assert.ok(extrudeKids && extrudeKids.style.display === 'none', 'Absorbed sketch should honor defaultCollapsed: true');
      assert.ok(collectHtmlDeep(extrudeKids).includes('Sketch1'), 'Sketch1 must stay nested inside Boss-Extrude1');

      // Suppressed feature marker
      const suppressedRows = container.querySelectorAll('.sw-feature-suppressed');
      assert.ok(suppressedRows.length === 1 && collectHtmlDeep(suppressedRows[0]).includes('Fillet1'), 'Fillet1 must carry .sw-feature-suppressed');

      // Expand All & Collapse All buttons
      const btnExpand = dom.byId.get('btn-sw-tree-expand-all');
      const btnCollapse = dom.byId.get('btn-sw-tree-collapse-all');
      assert.ok(btnExpand && btnCollapse, 'Expand/Collapse all buttons missing');
      btnExpand.click();
      assert.equal(extrudeKids.style.display, 'flex', 'Expand All must reveal nested absorbed sketch');
      btnCollapse.click();
      assert.equal(extrudeKids.style.display, 'none', 'Collapse All must collapse nested folders');

      // Inline filter auto-expands matching parent folder
      const filterInput = dom.byId.get('sw-tree-filter-input');
      assert.ok(filterInput, 'Filter input should appear when >= 6 nodes');
      filterInput.value = 'Concentric';
      filterInput.dispatchEvent({ type: 'input' });
      const matesWrap = container.querySelectorAll('.sw-feature-node-wrap').find((w) => {
        const r = w.querySelector('.sw-feature-row');
        return r && (r.dataset.folderRole === 'mates' || r.getAttribute('data-folder-role') === 'mates');
      });
      assert.ok(matesWrap && matesWrap.querySelector('.sw-tree-children').style.display === 'flex', 'Filter must auto-expand Mates folder');
      assert.equal(extrudeWrap.style.display, 'none', 'Non-matching Boss-Extrude1 should be filtered out');

      // Body row selection works
      const bodyRow = container.querySelector('.sw-tree-body-row');
      assert.ok(bodyRow, 'Interactive body row missing inside Solid Bodies folder');
      bodyRow.click();
      assert.equal(store.get('selectedBodyId'), 0, 'Clicking Solid Body row must select body in viewport');
    } finally {
      dom.restore();
    }
  });

  await test('5. KeyM / KeyS auto-activate tools while passive drawer tab clicks stay inactive', () => {
    const dom = createMockDomEnv();
    try {
      const drawer = dom.ensure('inspector-drawer');
      dom.ensure('measure-card');
      dom.ensure('btn-measure-active-toggle', 'button');
      dom.ensure('btn-section-active-toggle', 'button');
      const chkMeas = dom.ensure('chk-measure-active', 'input');
      const chkSec = dom.ensure('chk-section-active', 'input');
      for (const tab of ['tree', 'measure', 'section']) {
        const btn = new dom.MockEl('button');
        btn.classList.add('drawer-tab');
        btn.setAttribute('data-tab', tab);
        drawer.appendChild(btn);
      }

      const store = createCadStore();
      const measLog = [];
      const secLog = [];
      const ui = createWorkbenchUI({
        store,
        measureEngine: { toggleMeasureMode: (v) => { measLog.push(v); store.set('isMeasureActive', Boolean(v)); } },
        sectionEngine: { toggleSectionView: (v) => { secLog.push(v); store.set('isSectionActive', Boolean(v)); }, getState: () => ({ sectionAxis: 'x' }) }
      });
      ui.init();

      // Passive drawer opens MUST keep tools OFF
      ui.openDrawer('measure');
      assert.equal(store.get('isMeasureActive'), false);
      assert.equal(measLog.length, 0);
      ui.switchDrawerTab('section');
      assert.equal(store.get('isSectionActive'), false);
      assert.equal(secLog.length, 0);
      ui.closeDrawer();

      // KeyM opens measure tab AND activates Measure
      dom.win.dispatchKey({ code: 'KeyM', key: 'm' });
      assert.equal(ui.isDrawerOpen(), true);
      assert.equal(ui.getActiveTab(), 'measure');
      assert.equal(store.get('isMeasureActive'), true);
      assert.equal(chkMeas.checked, true);

      // Switching away while Measure stays ON, pressing KeyM focuses tab without turning Measure OFF
      ui.switchDrawerTab('tree');
      dom.win.dispatchKey({ code: 'KeyM', key: 'm' });
      assert.equal(ui.getActiveTab(), 'measure');
      assert.equal(store.get('isMeasureActive'), true);

      // Pressing KeyM again on measure tab toggles Measure OFF
      dom.win.dispatchKey({ code: 'KeyM', key: 'm' });
      assert.equal(store.get('isMeasureActive'), false);
      assert.equal(chkMeas.checked, false);

      // KeyS opens section tab AND activates Section; 2nd press toggles OFF
      dom.win.dispatchKey({ code: 'KeyS', key: 's' });
      assert.equal(ui.getActiveTab(), 'section');
      assert.equal(store.get('isSectionActive'), true);
      assert.equal(chkSec.checked, true);
      dom.win.dispatchKey({ code: 'KeyS', key: 's' });
      assert.equal(store.get('isSectionActive'), false);
      assert.equal(chkSec.checked, false);

      ui.dispose();
    } finally {
      dom.restore();
    }
  });

  console.log(`\nT33 Unified UX & SW FeatureManager Tree Tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
