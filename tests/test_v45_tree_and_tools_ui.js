/**
 * QuickLook CAD Studio v4.5 - Pro 4-Tab Tree, FeatureManager, Holes & Wave 4 Tools UI Suite (T13)
 * Run: node tests/test_v45_tree_and_tools_ui.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const ROOT_DIR = path.resolve(__dirname, '..');
const loadModule = (relPath) => import(pathToFileURL(path.join(ROOT_DIR, relPath)).href);

/**
 * Create a lightweight deterministic DOM mock supporting CSS-class queries,
 * attributes, dataset, children, event listeners, and HTML snippet inspection.
 */
function createMockDom() {
  const byId = new Map();

  class MockClassList {
    constructor(el) {
      this.el = el;
    }
    _list() {
      return String(this.el.className || '').split(/\s+/).filter(Boolean);
    }
    _set(tokens) {
      this.el.className = Array.from(new Set(tokens)).join(' ');
    }
    add(...cls) {
      this._set([...this._list(), ...cls]);
    }
    remove(...cls) {
      const rm = new Set(cls);
      this._set(this._list().filter((c) => !rm.has(c)));
    }
    contains(c) {
      return this._list().includes(c);
    }
    toggle(c, force) {
      const has = this.contains(c);
      const next = force === undefined ? !has : Boolean(force);
      if (next && !has) this.add(c);
      if (!next && has) this.remove(c);
      return next;
    }
  }

  class MockElement {
    constructor(tagName = 'div', id = '') {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.id = id || '';
      this.className = '';
      this.classList = new MockClassList(this);
      this.style = {};
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.value = '';
      this.type = '';
      this.step = '';
      this.min = '';
      this.max = '';
      this._textContent = '';
      this._innerHTML = '';
      this.isContentEditable = false;
      this.scrolledIntoViewCount = 0;
      if (this.id) byId.set(this.id, this);
    }
    set innerHTML(val) {
      this._innerHTML = String(val ?? '');
      if (this._innerHTML === '') {
        this.children = [];
      }
    }
    get innerHTML() {
      if (this._innerHTML) return this._innerHTML;
      return this.children.map((c) => `<${c.tagName.toLowerCase()} class="${c.className}">${c.innerHTML || c.textContent}</${c.tagName.toLowerCase()}>`).join('');
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
      this._innerHTML = '';
      this.children = [];
    }
    get textContent() {
      if (this.children.length > 0) {
        return this.children.map((c) => c.textContent).join(' ');
      }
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
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
        this.parentNode = null;
      }
    }
    removeChild(child) {
      if (child && this.children.includes(child)) {
        this.children = this.children.filter((x) => x !== child);
        child.parentNode = null;
      }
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
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const arr = this.listeners.get(type);
      if (!arr) return;
      this.listeners.set(type, arr.filter((f) => f !== fn));
    }
    dispatchEvent(evt) {
      const event = Object.assign(
        {
          target: this,
          currentTarget: this,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          stopImmediatePropagation() {}
        },
        evt || {}
      );
      const arr = this.listeners.get(event.type) || [];
      for (const fn of arr.slice()) fn(event);
      return !event.defaultPrevented;
    }
    click() {
      return this.dispatchEvent({ type: 'click', target: this });
    }
    contains(other) {
      if (other === this) return true;
      for (const ch of this.children) {
        if (ch === other || ch.contains(other)) return true;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    scrollIntoView() {
      this.scrolledIntoViewCount++;
    }
    querySelectorAll(selector) {
      const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
      const out = [];
      const visit = (node) => {
        for (const ch of node.children) {
          if (parts.some((sel) => matchesSimpleSelector(ch, sel))) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1024, height: 768, right: 1024, bottom: 768 };
    }
  }

  function matchesSimpleSelector(el, sel) {
    const attrMatch = sel.match(/^(.*?)\[([^=\]]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, base, attr, val] = attrMatch;
      if (base && !matchesSimpleSelector(el, base)) return false;
      if (val !== undefined) return el.getAttribute(attr) === val;
      return el.hasAttribute(attr);
    }
    if (sel.startsWith('#')) return el.id === sel.slice(1);
    if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
    return el.tagName.toLowerCase() === sel.toLowerCase();
  }

  const rootDoc = new MockElement('html');
  const body = new MockElement('body');
  rootDoc.appendChild(body);
  const windowListeners = new Map();
  const docListeners = new Map();

  const mockDocument = {
    body,
    documentElement: rootDoc,
    activeElement: null,
    readyState: 'complete',
    createElement: (tag) => new MockElement(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => rootDoc.querySelectorAll(sel),
    querySelector: (sel) => rootDoc.querySelector(sel),
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      if (!docListeners.has(type)) return;
      docListeners.set(type, docListeners.get(type).filter((f) => f !== fn));
    },
    dispatchEvent: (evt) => {
      for (const fn of (docListeners.get(evt.type) || []).slice()) fn(evt);
    }
  };

  const mockWindow = {
    innerWidth: 1024,
    innerHeight: 768,
    devicePixelRatio: 1,
    addEventListener: (type, fn, capture = false) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push({ fn, capture: Boolean(capture) });
    },
    removeEventListener: (type, fn) => {
      if (!windowListeners.has(type)) return;
      windowListeners.set(type, windowListeners.get(type).filter((entry) => entry.fn !== fn));
    },
    dispatchEvent: (evt) => {
      let stopped = false;
      const event = Object.assign(
        {
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
          stopImmediatePropagation() { stopped = true; }
        },
        evt || {}
      );
      const list = windowListeners.get(event.type) || [];
      for (const entry of list.filter((e) => e.capture)) {
        entry.fn(event);
        if (stopped) return;
      }
      for (const entry of list.filter((e) => !e.capture)) {
        entry.fn(event);
        if (stopped) return;
      }
    }
  };

  function makeEl(tag, id, className = '', attrs = {}) {
    const el = new MockElement(tag, id);
    if (className) el.className = className;
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    body.appendChild(el);
    return el;
  }

  return { mockDocument, mockWindow, body, byId, makeEl };
}

/** Populate required Wave 4 DOM IDs in MockDOM */
function populateWave4Dom(dom) {
  const { makeEl } = dom;
  makeEl('div', 'canvas-container');
  makeEl('span', 'tree-body-count', 'tree-count-badge');
  makeEl('span', 'tree-visible-counter', 'tree-visible-counter');
  makeEl('div', 'tree-subtab-bar', 'tree-subtab-bar');

  const btnBodies = makeEl('button', 'btn-tree-tab-bodies', 'tree-subtab-btn active', { 'aria-selected': 'true', 'data-tree-tab': 'bodies' });
  const btnSw = makeEl('button', 'btn-tree-tab-sw', 'tree-subtab-btn', { 'aria-selected': 'false', 'data-tree-tab': 'sw' });
  makeEl('span', 'tree-sw-badge', 'tree-subtab-badge');
  const btnHoles = makeEl('button', 'btn-tree-tab-holes', 'tree-subtab-btn', { 'aria-selected': 'false', 'data-tree-tab': 'holes' });
  makeEl('span', 'tree-holes-badge', 'tree-subtab-badge');
  const btnProps = makeEl('button', 'btn-tree-tab-props', 'tree-subtab-btn', { 'aria-selected': 'false', 'data-tree-tab': 'props' });
  dom.byId.get('tree-subtab-bar').appendChild(btnBodies);
  dom.byId.get('tree-subtab-bar').appendChild(btnSw);
  dom.byId.get('tree-subtab-bar').appendChild(btnHoles);
  dom.byId.get('tree-subtab-bar').appendChild(btnProps);

  makeEl('div', 'tree-subpane-bodies', 'tree-subpane');
  makeEl('div', 'tree-subpane-sw', 'tree-subpane');
  makeEl('div', 'tree-subpane-holes', 'tree-subpane');
  makeEl('div', 'tree-subpane-props', 'tree-subpane');
  makeEl('div', 'tree-content', 'tree-content');
  makeEl('div', 'tree-sw-content', 'tree-content tree-sw-content');
  makeEl('div', 'tree-holes-content', 'tree-content tree-holes-content');
  makeEl('div', 'tree-props-content', 'tree-content tree-props-content');
  makeEl('button', 'btn-copy-sw-properties', 'tree-batch-btn');

  makeEl('input', 'tree-search-input', 'tree-search-input');
  makeEl('button', 'btn-tree-expand-all', 'tree-icon-btn');
  makeEl('button', 'btn-tree-collapse-all', 'tree-icon-btn');
  const fAll = makeEl('button', 'tree-filter-all', 'tree-filter-pill active', { 'data-tree-filter': 'all', 'aria-pressed': 'true' });
  const fVis = makeEl('button', 'tree-filter-visible', 'tree-filter-pill', { 'data-tree-filter': 'visible', 'aria-pressed': 'false' });
  const fHid = makeEl('button', 'tree-filter-hidden', 'tree-filter-pill', { 'data-tree-filter': 'hidden', 'aria-pressed': 'false' });
  const filterWrap = makeEl('div', 'tree-filter-wrap', 'tree-filter-pills');
  filterWrap.appendChild(fAll);
  filterWrap.appendChild(fVis);
  filterWrap.appendChild(fHid);

  makeEl('button', 'btn-tree-showall', 'tree-batch-btn');
  makeEl('button', 'btn-tree-solidall', 'tree-batch-btn');
  makeEl('button', 'btn-tree-invert', 'tree-batch-btn');
  makeEl('button', 'btn-tree-autocolor', 'tree-batch-btn');
  makeEl('button', 'btn-tree-resetiso', 'tree-batch-btn');
  makeEl('div', 'tree-multiselect-bar', 'tree-multiselect-bar');
  makeEl('div', 'tree-multiselect-summary', 'tree-multiselect-summary');
  makeEl('button', 'btn-tree-multi-hide', 'btn-xs');
  makeEl('button', 'btn-tree-multi-ghost', 'btn-xs');
  makeEl('button', 'btn-tree-multi-isolate', 'btn-xs');
  makeEl('button', 'btn-tree-multi-clear', 'btn-xs');
  makeEl('div', 'tree-explode-section', 'tree-explode-section');
  makeEl('button', 'btn-explode-play', 'btn-explode-action');

  // Section, Measure, Mass, Analysis Pro controls
  makeEl('button', 'btn-section-active-toggle', 'tool-pill');
  makeEl('button', 'btn-sec-align-face', 'btn-sm');
  makeEl('span', 'sec-area-readout', 'sec-offset-badge');
  makeEl('button', 'btn-sec-ratio-25', 'sec-quick-ratio-btn', { 'data-sec-ratio': '0.25' });
  makeEl('button', 'btn-sec-ratio-50', 'sec-quick-ratio-btn active', { 'data-sec-ratio': '0.5' });
  makeEl('button', 'btn-sec-ratio-75', 'sec-quick-ratio-btn', { 'data-sec-ratio': '0.75' });
  makeEl('button', 'btn-sec-cap-hatch', 'sec-cap-style-btn active', { 'data-cap-style': 'hatch' });
  makeEl('button', 'btn-sec-cap-solid', 'sec-cap-style-btn', { 'data-cap-style': 'solid' });
  makeEl('button', 'btn-sec-cap-per-body', 'sec-cap-style-btn', { 'data-cap-style': 'per_body' });
  makeEl('button', 'btn-export-pins', 'btn-xs');
  makeEl('button', 'btn-export-pins-csv', 'btn-xs');
  makeEl('div', 'mass-breakdown-list', 'mass-breakdown-list');
  makeEl('button', 'btn-copy-mass-report', 'btn-xs');
  const priceInput = makeEl('input', 'print-price-per-kg', 'sec-offset-input print-price-input');
  priceInput.value = '25.00';
  makeEl('strong', 'print-est-cost', 'infill-metric-val');
  makeEl('strong', 'print-est-mass', 'infill-metric-val');

  makeEl('button', 'btn-copy-com', 'btn-xs');
  makeEl('div', 'com-coords-readout', 'analysis-readout-accent');
  makeEl('button', 'btn-toggle-wall-thickness', 'btn-xs');
  const wtMin = makeEl('input', 'wt-min-slider', 'sec-slider');
  wtMin.value = '1.5';
  const wtTarget = makeEl('input', 'wt-target-slider', 'sec-slider');
  wtTarget.value = '3.0';
  makeEl('span', 'wt-min-val', 'draft-val-badge');
  makeEl('span', 'wt-target-val', 'draft-val-badge');
  makeEl('div', 'wall-thickness-stats', 'analysis-readout-muted');
  makeEl('div', 'wall-thickness-probe-readout', 'analysis-readout-accent');
  makeEl('div', 'wall-thickness-legend', 'draft-angle-legend wall-thickness-legend');
  makeEl('span', 'wt-legend-threshold-badge', 'legend-threshold-badge');
  makeEl('span', 'wt-legend-thin-label', 'legend-zone-text');
  makeEl('span', 'wt-legend-warn-label', 'legend-zone-text');
  makeEl('span', 'wt-legend-safe-label', 'legend-zone-text');
}

/** Build an open tubular annular cylinder geometry (with interior bore + outer wall) for Hole detection */
function createHollowPlateGeometry(innerR = 4.0, outerR = 14.0, height = 10.0, segs = 32, cx = 0, cz = 0) {
  const positions = [];
  const indices = [];
  const halfH = height / 2;
  // Build inner hole cylinder (inward-facing normals!) + outer boss cylinder (outward normals!)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    // Inner bore top/bot
    positions.push(cx + innerR * cos, halfH, cz + innerR * sin);
    positions.push(cx + innerR * cos, -halfH, cz + innerR * sin);
    // Outer wall top/bot
    positions.push(cx + outerR * cos, halfH, cz + outerR * sin);
    positions.push(cx + outerR * cos, -halfH, cz + outerR * sin);
  }
  for (let i = 0; i < segs; i++) {
    const b0 = i * 4;
    const b1 = (i + 1) * 4;
    // Inner face winding pointing inward toward (cx, y, cz)
    indices.push(b0 + 0, b1 + 0, b0 + 1);
    indices.push(b1 + 0, b1 + 1, b0 + 1);
    // Outer face winding pointing outward away from (cx, y, cz)
    indices.push(b0 + 2, b0 + 3, b1 + 2);
    indices.push(b1 + 2, b0 + 3, b1 + 3);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('T13-1: Bodies sub-tab filters (live search, visible/hidden pills, Invert), multi-select mass, context menu & SVG glyphs', async () => {
  const dom = createMockDom();
  populateWave4Dom(dom);
  global.document = dom.mockDocument;
  global.window = dom.mockWindow;
  global.navigator = { clipboard: { writeText: async () => {} } };

  const { createCadStore } = await loadModule('src/web/core/cadStore.js');
  const { createAssemblyTree } = await loadModule('src/web/ui/assemblyTree.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1.33, 0.1, 2000);
  camera.position.set(100, 80, 100);
  const controls = { target: new THREE.Vector3(), update() {} };

  const matA = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  const matB = new THREE.MeshStandardMaterial({ color: 0xf97316 });
  const matC = new THREE.MeshStandardMaterial({ color: 0x10b981 });
  const mA = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), matA);
  const mB = new THREE.Mesh(new THREE.BoxGeometry(20, 10, 10), matB);
  const mC = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), matC);
  scene.add(mA, mB, mC);

  const bodies = [
    { id: 0, name: 'Housing_Base', mesh: mA, material: matA, origMaterial: matA, origHex: 0x3b82f6, isHidden: false, isGhosted: false, volumeMm3: 10000, materialDensity: 2.7, faces: [] },
    { id: 1, name: 'Cover_Plate', mesh: mB, material: matB, origMaterial: matB, origHex: 0xf97316, isHidden: false, isGhosted: false, volumeMm3: 20000, materialDensity: 7.85, faces: [] },
    { id: 2, name: 'M6_Bolt_Hidden', mesh: mC, material: matC, origMaterial: matC, origHex: 0x10b981, isHidden: true, isGhosted: false, volumeMm3: 5000, materialDensity: 7.85, faces: [] }
  ];
  mC.visible = false;

  const anchorCalls = [];
  const postedIpc = [];
  let zooms = [];
  const tree = createAssemblyTree({
    store,
    getScene: () => scene,
    getCamera: () => camera,
    getControls: () => controls,
    getModelBodies: () => bodies,
    explodedView: { setAnchorBody: (id) => anchorCalls.push(id), hasOffsets: () => false },
    cadInteractions: { zoomToBody: (id) => zooms.push(id) },
    postHostMessage: (msg) => { postedIpc.push(msg); return true; },
    requestRender: () => {},
    showToast: () => {}
  });

  const asmHierarchy = {
    name: 'Gearbox_Assembly',
    type: 'Assembly',
    children: [
      { name: 'Frame_Sub', type: 'SubAssembly', children: [{ name: 'Housing_Base', bodyIndex: 0 }, { name: 'Cover_Plate', bodyIndex: 1 }] },
      { name: 'Fasteners', type: 'SubAssembly', children: [{ name: 'M6_Bolt_Hidden', bodyIndex: 2 }] }
    ]
  };
  tree.buildModelTree(bodies, asmHierarchy);
  tree.bindBatchButtons();

  // Visible counter & SVG glyphs check
  assert.equal(dom.byId.get('tree-visible-counter').textContent, '2 / 3 Visible');
  const treeHtml = dom.byId.get('tree-content').innerHTML;
  assert.ok(treeHtml.includes('<svg'), 'Tree nodes and subassemblies must render inline cadIcons SVGs');

  // Visibility filter pills
  const countVisibleTreeRows = () =>
    dom.byId.get('tree-content').querySelectorAll('.tree-node').filter((n) => n.style.display !== 'none').length;

  tree.setVisibilityFilter('hidden');
  assert.equal(countVisibleTreeRows(), 1);
  tree.setVisibilityFilter('visible');
  assert.equal(countVisibleTreeRows(), 2);
  tree.setVisibilityFilter('all');
  assert.equal(countVisibleTreeRows(), 3);

  // Live search
  tree.filterTreeNodes('Cover');
  assert.equal(countVisibleTreeRows(), 1);
  tree.filterTreeNodes('');

  // Multi-select (Ctrl+Click) & combined mass badge
  tree.selectBodyWithModifiers(0, { ctrlKey: false });
  tree.selectBodyWithModifiers(1, { ctrlKey: true });
  assert.deepEqual(tree.getSelectedBodyIds(), [0, 1]);
  const expectedMassG = (10000 / 1000) * 2.7 + (20000 / 1000) * 7.85; // 27 + 157 = 184 g
  assert.ok(Math.abs(tree.getSelectedCombinedMassGrams() - expectedMassG) < 0.01);
  assert.equal(dom.byId.get('tree-multiselect-bar').style.display, 'flex');
  assert.ok(dom.byId.get('tree-multiselect-summary').textContent.includes('2 Selected'));

  // Multi-select batch ghost
  tree.ghostSelectedBodies();
  assert.equal(bodies[0].isGhosted, true);
  assert.equal(bodies[1].isGhosted, true);
  tree.clearMultiSelection();
  assert.equal(dom.byId.get('tree-multiselect-bar').style.display, 'none');

  // Invert visibility (was: [true, true, false] -> now: [false, false, true])
  tree.invertBodyVisibility();
  assert.equal(mA.visible, false);
  assert.equal(bodies[0].isHidden, true);
  assert.equal(mB.visible, false);
  assert.equal(mC.visible, true);
  assert.equal(bodies[2].isHidden, false);
  assert.equal(dom.byId.get('tree-visible-counter').textContent, '1 / 3 Visible');

  // Right-click context menu: Set Explode Anchor & Copy Name
  const menu = tree.openTreeContextMenu(1, 240, 300);
  assert.equal(tree.isTreeContextMenuOpen(), true);
  const anchorItem = Array.from(menu.querySelectorAll('.tree-context-menu-item')).find((el) => el.textContent.includes('Explode Anchor'));
  assert.ok(anchorItem, 'Context menu must expose Set as Explode Anchor action');
  anchorItem.click();
  assert.deepEqual(anchorCalls, [1]);
  assert.equal(tree.isTreeContextMenuOpen(), false);

  const menu2 = tree.openTreeContextMenu(0, 100, 100);
  const copyNameItem = Array.from(menu2.querySelectorAll('.tree-context-menu-item')).find((el) => el.textContent.includes('Copy Name'));
  copyNameItem.click();
  assert.equal(postedIpc[0].type, 'COPY_TEXT');
  assert.equal(postedIpc[0].text, 'Housing_Base');

  // Collapse/Expand All & bi-directional scrollIntoView focus
  tree.collapseAllSubAssemblies();
  tree.selectAndFocusBody(0);
  assert.equal(tree.getActiveTreeSubTab() !== '', true);
});

test('T13-2: SW Features, Holes & Faces (Ø grouping + focus), Properties & Markdown export', async () => {
  const dom = createMockDom();
  populateWave4Dom(dom);
  global.document = dom.mockDocument;
  global.window = dom.mockWindow;
  global.navigator = { clipboard: { writeText: async () => {} } };

  const { createCadStore } = await loadModule('src/web/core/cadStore.js');
  const { createAssemblyTree } = await loadModule('src/web/ui/assemblyTree.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1.33, 0.1, 2000);
  camera.position.set(120, 90, 120);
  const controls = { target: new THREE.Vector3(), update() {} };

  // Bracket with two Ø8.00 mm holes (r = 4.0 mm) at (-15, 0) and (+15, 0)
  const g1 = createHollowPlateGeometry(4.0, 12.0, 8.0, 28, -15, 0);
  const g2 = createHollowPlateGeometry(4.0, 12.0, 8.0, 28, 15, 0);
  const mat = new THREE.MeshStandardMaterial({ color: 0x94a3b8 });
  const m1 = new THREE.Mesh(g1, mat);
  const m2 = new THREE.Mesh(g2, mat);
  scene.add(m1, m2);

  const bodies = [
    {
      id: 0,
      name: 'Bracket_Left',
      mesh: m1,
      material: mat,
      origMaterial: mat,
      volumeMm3: 3217,
      isHidden: false,
      faces: [],
      data: {
        brepFaces: [
          { surfaceType: 'cylinder', cylinder: { diameter: 8.0, radius: 4.0, center: [-15, 0, 0], axis: [0, 1, 0], depth: 8.0, isHole: true } },
          { surfaceType: 'cylinder', cylinder: { diameter: 24.0, radius: 12.0, center: [-15, 0, 0], axis: [0, 1, 0], depth: 8.0, isHole: false } }
        ]
      }
    },
    {
      id: 1,
      name: 'Bracket_Right',
      mesh: m2,
      material: mat,
      origMaterial: mat,
      volumeMm3: 3217,
      isHidden: false,
      faces: [],
      data: {
        edgeFeatures: [
          { type: 'circle', diameter: 8.0, radius: 4.0, center: [15, 0, 0], normal: [0, 1, 0], depth: 8.0, isHole: true }
        ]
      }
    }
  ];

  const swMetadata = {
    sourceFormat: 'SLDASM',
    solidWorksVersion: 'SOLIDWORKS 2024',
    partNo: 'AX-4090-B',
    description: 'Mounting Bracket Assembly',
    material: '6061-T6 Aluminum',
    author: 'M. Designer',
    activeConfig: 'Machined_RevB',
    configurations: [
      { name: 'Default', isActive: false },
      { name: 'Machined_RevB', isActive: true },
      { name: 'Cast_Raw', isActive: false }
    ],
    customProperties: [
      { name: 'Finish', value: 'Clear Anodize', scope: 'document' },
      { name: 'Vendor', value: 'PrecisionFab', scope: 'Machined_RevB' }
    ],
    savedMassProperties: {
      massGrams: 17.37,
      volumeMm3: 6434,
      areaMm2: 1850
    },
    featureTree: {
      nodes: [
        { id: 'f1', name: 'Boss-Extrude1', type: 'Extrude', iconKey: 'bossExtrude', suppressed: false, children: [] },
        { id: 'f2', name: 'Cut-Extrude1', type: 'CutExtrude', iconKey: 'cutExtrude', suppressed: true, children: [] },
        {
          id: 'f3',
          name: 'Mates',
          type: 'MatesFolder',
          iconKey: 'matesFolder',
          suppressed: false,
          children: [
            { id: 'm1', name: 'Concentric1 (Bolt<1>, Bracket<1>)', type: 'Concentric', iconKey: 'mateConcentric', suppressed: false, children: [] }
          ]
        }
      ]
    }
  };

  store.set('modelPhysicalProps', { volumeMm3: 6434, areaMm2: 1850, surfaceAreaMm2: 1850, massGrams: 17.37 });

  const postedIpc = [];
  const tree = createAssemblyTree({
    store,
    getScene: () => scene,
    getCamera: () => camera,
    getControls: () => controls,
    getModelBodies: () => bodies,
    postHostMessage: (msg) => { postedIpc.push(msg); return true; },
    requestRender: () => {},
    showToast: () => {}
  });

  store.set('activeCadFormat', 'SLDPRT');
  tree.buildModelTree(bodies, null, { swMetadata, featureTree: swMetadata.featureTree });
  tree.bindBatchButtons();

  // SW Features tab checks
  assert.equal(dom.byId.get('tree-sw-badge').textContent, '4');
  const swHtml = dom.byId.get('tree-sw-content').innerHTML;
  assert.ok(swHtml.includes('Boss-Extrude1'));
  assert.ok(swHtml.includes('sw-feature-suppressed') && swHtml.includes('Suppressed'));
  assert.ok(swHtml.includes('Mates') && swHtml.includes('Concentric1'));

  // Holes & Faces detection + Ø8.00 mm grouping
  const groups = tree.detectHolesAndCylinders();
  assert.ok(groups.length >= 1, 'Must detect cylindrical hole features on hollow test meshes');
  const d8Group = groups.find((g) => Math.abs(g.diameterMm - 8.0) < 0.35 && g.isHole);
  assert.ok(d8Group, `Expected an Ø8.00 mm hole group, got ${JSON.stringify(groups.map((g) => ({ d: g.diameterMm, h: g.isHole, n: g.items.length })))}`);
  assert.equal(d8Group.items.length, 2, 'Two concentric Ø8.00 mm holes must group together');
  assert.ok(dom.byId.get('tree-holes-content').innerHTML.includes('×2'));

  // Focusing a hole adds temporary ring + axis highlight in scene & moves camera target
  const okFocus = tree.focusHoleFeature(d8Group.items[0].id);
  assert.equal(okFocus, true);
  const highlightObj = scene.children.find((c) => c.name === 'hole_feature_highlight')
    || bodies.flatMap((b) => b.mesh?.children || []).find((c) => c.name === 'hole_feature_highlight');
  assert.ok(highlightObj, 'Hole focus must mount 3D ring + axis highlight (parented to body mesh or scene)');

  // Properties tab & Markdown export
  const propsHtml = dom.byId.get('tree-props-content').innerHTML;
  assert.ok(propsHtml.includes('AX-4090-B') && propsHtml.includes('Machined_RevB'));
  assert.ok(propsHtml.includes('SW Saved vs Computed Mass'));
  const md = tree.copyPropertiesMarkdown();
  assert.ok(md.includes('AX-4090-B') && md.includes('Machined_RevB'));
  assert.equal(postedIpc[0].type, 'COPY_TEXT');
  assert.equal(postedIpc[0].text, md);

  // Switching tabs updates aria-selected & pane visibility
  tree.setActiveTreeSubTab('sw');
  assert.equal(dom.byId.get('btn-tree-tab-sw').getAttribute('aria-selected'), 'true');
  assert.equal(dom.byId.get('tree-subpane-sw').style.display, 'flex');
  assert.equal(dom.byId.get('tree-subpane-bodies').style.display, 'none');
});

test('T13-3: End-to-end bootstrapCadStudio Wave 4 controls (Wall Thickness, Section Pro, Explode Play, Measure Export, Mass Cost)', async () => {
  const dom = createMockDom();
  populateWave4Dom(dom);
  global.document = dom.mockDocument;
  global.window = dom.mockWindow;
  global.navigator = { clipboard: { writeText: async () => {} } };
  global.requestAnimationFrame = () => 1;
  global.cancelAnimationFrame = () => {};

  const { cadStore } = await loadModule('src/web/core/cadStore.js');
  const { createMaterialsEngine } = await loadModule('src/web/render/materialsEngine.js');
  const { createSectionEngine } = await loadModule('src/web/render/sectionEngine.js');
  const { createExplodedView } = await loadModule('src/web/render/explodedView.js');
  const { createCadAnalysisEngine } = await loadModule('src/web/tools/cadAnalysisEngine.js');
  const { createMeasureEngine } = await loadModule('src/web/tools/measureEngine.js');

  cadStore.reset?.();
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const m1 = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 4), new THREE.MeshStandardMaterial({ color: 0x60a5fa }));
  const m2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0xf97316 }));
  m2.position.set(25, 0, 0);
  group.add(m1, m2);
  scene.add(group);

  const bodies = [
    { id: 0, name: 'ThinPlate', mesh: m1, visible: true, volumeMm3: 1600, materialDensity: 1.24, materialPreset: 'PLA' },
    { id: 1, name: 'HubBlock', mesh: m2, visible: true, volumeMm3: 1000, materialDensity: 2.7, materialPreset: 'Aluminum' }
  ];
  cadStore.set('modelBodies', bodies, { silent: true });

  const camera = new THREE.PerspectiveCamera(45, 1.33, 0.1, 2000);
  camera.position.set(80, 60, 80);
  const posted = [];
  const matEng = createMaterialsEngine({ store: cadStore, getModelGroup: () => group, getModelBodies: () => bodies });
  const secEng = createSectionEngine({ store: cadStore, getScene: () => scene, getModelGroup: () => group, getModelBodies: () => bodies });
  secEng.setSectionBox(new THREE.Box3(new THREE.Vector3(-10, -10, -2), new THREE.Vector3(30, 10, 5)));
  const expView = createExplodedView({ store: cadStore, getModelGroup: () => group, getModelBodies: () => bodies });
  const analysis = createCadAnalysisEngine({
    store: cadStore,
    getScene: () => scene,
    getCamera: () => camera,
    getModelGroup: () => group,
    getModelBodies: () => bodies,
    getActiveSectionPlanes: () => secEng.getActiveSectionPlanes(),
    materialsEngine: matEng,
    sectionEngine: secEng,
    postHostMessage: (m) => { posted.push(m); return true; }
  });
  const measure = createMeasureEngine({
    store: cadStore,
    getScene: () => scene,
    getCamera: () => camera,
    getModelGroup: () => group,
    getModelBodies: () => bodies,
    sectionEngine: secEng,
    postHostMessage: (m) => { posted.push(m); return true; }
  });

  // Wall Thickness UI stats + legend + thresholds (sync:true for deterministic headless test)
  analysis.toggleWallThicknessHeatmap(true, { minMm: 5.0, targetMm: 8.0, sync: true });
  assert.equal(dom.byId.get('wall-thickness-legend').style.display, 'flex');
  assert.ok(dom.byId.get('wt-legend-thin-label').textContent.includes('5.0'));
  assert.ok(dom.byId.get('wall-thickness-stats').textContent.includes('Min:'));
  analysis.probeWallThicknessAtPointer(new THREE.Vector3(0, 0, 2), new THREE.Vector3(0, 0, 1), m1);
  assert.ok(dom.byId.get('wall-thickness-probe-readout').textContent.includes('mm'));

  // Mass breakdown + 3D print price/kg calculation
  matEng.setFilamentPricePerKg(40);
  cadStore.set('modelPhysicalProps', { volumeMm3: 2600, surfaceAreaMm2: 1400, massGrams: 10 });
  matEng.updatePhysicalPropertiesCard();
  assert.ok(dom.byId.get('print-est-cost').textContent.includes('$'), 'Estimated print cost must update');
  const breakdown = matEng.getAssemblyMassBreakdown();
  assert.equal(breakdown.length, 2);
  assert.ok(Math.abs(breakdown[0].percentOfTotal + breakdown[1].percentOfTotal - 100) < 0.01);

  // Section cap style & offset nudge + Cut area readout
  secEng.toggleSectionView(true);
  secEng.setCapStyle('per_body');
  assert.equal(secEng.getState().capStyle, 'per_body');
  assert.ok(dom.byId.get('btn-sec-cap-per-body').classList.contains('active'));
  assert.ok(dom.byId.get('sec-area-readout').textContent.startsWith('Area:'));
  const beforeMm = secEng.getState().offsetMm;
  secEng.nudgeOffsetMm(0.5);
  assert.ok(Math.abs(secEng.getState().offsetMm - (beforeMm + 0.5)) < 0.05);

  // Explode Play/Pause toggle & CoM Copy
  assert.equal(expView.togglePlayExplode(true), true);
  assert.equal(expView.isPlaying(), true);
  assert.equal(expView.togglePlayExplode(false), false);
  await analysis.copyComCoordinates();
  assert.equal(posted.some((p) => p.type === 'COPY_TEXT' && p.text.startsWith('CoM:')), true);
  measure.exportPinnedDimensions('csv');
});

test('T13-4: HTML, CSS & UI asset hygiene verification (no emojis, no em dashes, both themes, clean-hud, all Wave 4 hooks)', () => {
  const html = fs.readFileSync(path.join(ROOT_DIR, 'Assets', 'viewer.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT_DIR, 'Assets', 'css', 'viewer.css'), 'utf8');
  const treeSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'web', 'ui', 'assemblyTree.js'), 'utf8');
  const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'src', 'web', 'main.js'), 'utf8');

  assert.ok(mainSrc.includes('wireWave4ProControls'), 'main.js must wire Wave 4 controls');
  assert.ok(mainSrc.includes('pendingSwCacheExtras'), 'main.js must preserve swMetadata & featureTree on ModelCache save');
  assert.ok(mainSrc.includes('alignToFace') && mainSrc.includes('toggleWallThicknessHeatmap'), 'main.js must bind Align to Face and Wall Thickness');

  const requiredIds = [
    'wall-thickness-legend',
    'tree-subtab-bar',
    'btn-tree-tab-bodies',
    'btn-tree-tab-sw',
    'btn-tree-tab-holes',
    'btn-tree-tab-props',
    'tree-visible-counter',
    'tree-filter-all',
    'tree-filter-visible',
    'tree-filter-hidden',
    'btn-tree-invert',
    'tree-multiselect-bar',
    'btn-explode-play',
    'btn-export-pins',
    'btn-export-pins-csv',
    'btn-sec-align-face',
    'sec-area-readout',
    'btn-sec-cap-hatch',
    'btn-sec-cap-solid',
    'btn-sec-cap-per-body',
    'mass-breakdown-list',
    'btn-copy-mass-report',
    'print-price-per-kg',
    'btn-copy-com',
    'btn-toggle-wall-thickness',
    'wt-min-slider',
    'wt-target-slider',
    'wall-thickness-probe-readout'
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `Missing Wave 4 element #${id} in Assets/viewer.html`);
  }

  // Zero em dashes in UI markup and rendered strings
  assert.equal(html.includes('\u2014'), false, 'Assets/viewer.html must contain ZERO em dashes');
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(html), false, 'Assets/viewer.html must contain ZERO emoji characters');
  assert.equal(/[\u{1F300}-\u{1FAFF}]/u.test(treeSrc), false, 'assemblyTree.js must contain ZERO emoji characters');

  // CSS tokens, themes, and clean-hud suppression
  assert.ok(css.includes('--token-accent-primary'), 'CSS must use theme tokens');
  assert.ok(css.includes('.tree-subtab-bar') && css.includes('.tree-context-menu'), 'CSS must style tree subtabs and context menu');
  assert.ok(css.includes('#wall-thickness-legend') && css.includes('body.clean-hud #wall-thickness-legend'), 'CSS must style and hide wall-thickness legend in clean-hud');
  assert.ok(css.includes('[data-theme="light"]') || css.includes('.theme-light'), 'CSS must define light theme support');
});

(async () => {
  let passed = 0;
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${t.name}`);
      console.error(err && err.stack ? err.stack : err);
      failed++;
    }
  }
  console.log(`\nT13 Summary: ${passed}/${tests.length} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
