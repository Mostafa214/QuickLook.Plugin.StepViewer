/**
 * QuickLook CAD Studio v4.6.6 - T39 Divided SolidWorks Tree, Interactive 3D Reference Planes
 * & Unified Features Sub-Tab UI Tests.
 *
 * Run: node tests/test_v466_interactive_tree_and_features_ui.js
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
  if (s.includes(',')) return s.split(',').some((part) => matchesSelector(el, part));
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
  const attrM = s.match(/^([.#][a-zA-Z0-9_.-]+)\[([a-zA-Z0-9_-]+)(?:="([^"]+)")?\]$/);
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
      return this.children.map((c) => c.innerHTML || c.textContent).join('');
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
    get firstChild() { return this.children[0] || null; }
    appendChild(child) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        child.parentNode.children = child.parentNode.children.filter((x) => x !== child);
      }
      child.parentNode = this;
      this.children.push(child);
      if (child.id) byId.set(child.id, child);
      return child;
    }
    insertBefore(child, ref) {
      if (child.parentNode && Array.isArray(child.parentNode.children)) {
        child.parentNode.children = child.parentNode.children.filter((x) => x !== child);
      }
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      if (child.id) byId.set(child.id, child);
      return child;
    }
    remove() {
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
      }
      this.parentNode = null;
      if (this.id && byId.get(this.id) === this) byId.delete(this.id);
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
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (this.dataset[camel] !== undefined) return String(this.dataset[camel]);
      }
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (this.dataset[camel] !== undefined) return true;
      }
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
    click() { return this.dispatchEvent({ type: 'click' }); }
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
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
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
    byId, body, doc, win, ensure, MockEl,
    restore() {
      global.document = prev.document;
      global.window = prev.window;
      global.localStorage = prev.localStorage;
    }
  };
}

function collectAllText(el) {
  if (!el) return '';
  let out = el._innerHTML || el._textContent || '';
  for (const ch of el.children || []) out += ' ' + collectAllText(ch);
  return out.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function buildSampleBoxMesh(THREE, sx, sy, sz, tx = 0, ty = 0, tz = 0) {
  const geom = new THREE.BoxGeometry(sx, sy, sz);
  const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: 0x94a3b8 }));
  mesh.position.set(tx, ty, tz);
  mesh.updateMatrixWorld(true);
  return mesh;
}

(async () => {
  console.log('\n[v4.6.6 T39] Divided SW Tree, Interactive 3D Reference Planes & Unified Features UI');

  const THREE = await import('three');
  const { createCadStore } = await loadMod('src/web/core/cadStore.js');
  const { buildFormatProfile } = await loadMod('src/web/core/formatProfile.js');
  const { createReferenceGeometryEngine } = await loadMod('src/web/render/referenceGeometryEngine.js');
  const { createAssemblyTree } = await loadMod('src/web/ui/assemblyTree.js');
  const { createWorkbenchUI } = await loadMod('src/web/ui/workbenchUiEngine.js');
  const { createActiveStateRegistry } = await loadMod('src/web/core/activeStateRegistry.js');

  const html = fs.readFileSync(path.join(ROOT, 'Assets/viewer.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'Assets/css/viewer.css'), 'utf8');

  await test('1. HTML & CSS preserve legacy IDs, upgrade Features/Safe Auto-Frame labels, add ref-plane controls with zero emojis/em dashes', () => {
    assert.ok(html.includes('id="btn-tree-tab-holes"'), 'Legacy #btn-tree-tab-holes ID must remain');
    assert.ok(html.includes('id="tree-holes-badge"'), 'Legacy #tree-holes-badge ID must remain');
    assert.ok(html.includes('id="tree-holes-content"'), 'Legacy #tree-holes-content ID must remain');
    assert.ok(html.includes('data-tree-tab="holes"'), 'Legacy data-tree-tab="holes" must remain');
    assert.ok(html.includes('<span class="tree-subtab-label">Features</span>'), 'Visible subtab label must read Features');
    assert.ok(html.includes('id="snap-btn-autoframe"') && html.includes('<span>Safe Auto-Frame</span>'), 'Safe Auto-Frame button label must be updated');

    for (const id of [
      'ref-plane-action-bar',
      'ref-plane-action-label',
      'ref-plane-action-meta',
      'btn-refplane-normal-to',
      'btn-refplane-section',
      'btn-refplane-hide',
      'btn-ref-front',
      'btn-ref-top',
      'btn-ref-right',
      'btn-ref-origin'
    ]) {
      assert.ok(html.includes(`id="${id}"`), `Missing #${id} in Assets/viewer.html`);
    }

    assert.equal(html.includes('\u2014'), false, 'No em dashes allowed in Assets/viewer.html');
    for (const cls of [
      '.ref-plane-action-bar',
      '.sw-tree-divider',
      '.sw-row-interactive',
      '.sw-row-readonly',
      '.sw-row-live-cue',
      '.sw-row-category-pill',
      '.info-ref-geometry-grid',
      '.ref-geom-chip',
      '.feature-category-section',
      'body.clean-hud #ref-plane-action-bar',
      '[data-theme="light"] .ref-plane-action-bar'
    ]) {
      assert.ok(css.includes(cls), `Missing CSS rule for ${cls}`);
    }

    const fp = buildFormatProfile({ format: 'STL', bodyCount: 1, hasBrepFaces: false, detectedFeatureCount: 3 });
    assert.equal(fp.capabilities.showFeaturesSubtab, true, 'STL with detected features must enable Features subtab');
    assert.equal(fp.capabilities.showBrepFacesAccordion, true, 'STL with detected features must enable B-Rep/Features flag');
    const fpEmpty = buildFormatProfile({ format: 'STL', bodyCount: 1, hasBrepFaces: false, detectedFeatureCount: 0 });
    assert.equal(fpEmpty.capabilities.showFeaturesSubtab, false, 'Empty STL should keep showFeaturesSubtab false');
  });

  await test('2. Divided SolidWorks FeatureManager tree separates zones, links active Fillet/Material honestly, keeps Sketch & Suppressed read-only', () => {
    const dom = createMockDomEnv();
    try {
      const container = dom.ensure('tree-props-content');
      dom.ensure('tree-holes-content');
      dom.ensure('tree-holes-badge', 'span');
      const store = createCadStore();
      const scene = new THREE.Scene();
      const mesh = buildSampleBoxMesh(THREE, 40, 20, 10);
      scene.add(mesh);

      const bodies = [{
        id: 0,
        name: 'Bracket',
        mesh,
        data: {
          brepFaces: [
            {
              id: 0,
              surfaceType: 'cylinder',
              isConcave: true,
              triangles: [0, 1],
              areaMm2: 12,
              cylinder: { radius: 3, diameter: 6, arcSpanDeg: 90, isFullCircle: false, length: 20, center: [10, 0, 5], axis: [0, 1, 0], isHole: true }
            },
            {
              id: 1,
              surfaceType: 'cylinder',
              isConcave: true,
              triangles: [2, 3],
              areaMm2: 12,
              cylinder: { radius: 3, diameter: 6, arcSpanDeg: 90, isFullCircle: false, length: 20, center: [-10, 0, 5], axis: [0, 1, 0], isHole: true }
            }
          ],
          edgeFeatures: []
        }
      }];
      const swMeta = {
        fileName: 'Bracket.SLDPRT',
        material: '6061-T6 Aluminum',
        activeConfiguration: 'Default',
        configurations: [{ name: 'Default', isActive: true }]
      };
      const featureTree = {
        nodes: [
          { id: 'front-p', name: 'Front Plane', kind: 'plane', icon: 'plane' },
          { id: 'top-p', name: 'Top Plane', kind: 'plane', icon: 'plane' },
          { id: 'right-p', name: 'Right Plane', kind: 'plane', icon: 'plane' },
          { id: 'origin', name: 'Origin', kind: 'origin', icon: 'origin' },
          {
            id: 'boss1',
            name: 'Boss-Extrude1',
            kind: 'extrudeBoss',
            icon: 'extrudeBoss',
            defaultCollapsed: true,
            children: [{ id: 'sk1', name: 'Sketch1', kind: 'sketch', icon: 'sketch' }]
          },
          { id: 'fil1', name: 'Fillet1', kind: 'fillet', icon: 'fillet' },
          { id: 'ch1', name: 'Chamfer1', kind: 'chamfer', icon: 'chamfer', suppressed: true },
          {
            id: 'mates-folder',
            name: 'Mates',
            kind: 'folder',
            icon: 'folder',
            children: [{ id: 'm1', name: 'Concentric1', kind: 'mateConcentric', icon: 'mateConcentric' }]
          }
        ]
      };

      const group = new THREE.Group();
      group.add(mesh);
      const refGeo = createReferenceGeometryEngine({ store, getModelGroup: () => group });
      scene.add(refGeo.getGroup());

      const switchedTabs = [];
      const toasts = [];
      store.set('activeCadFormat', 'SLDPRT');
      store.set('modelBodies', bodies);
      store.set('featureTree', featureTree);
      store.set('swMetadata', swMeta);
      store.set('formatProfile', buildFormatProfile({ format: 'SLDPRT', bodyCount: 1, hasSwFeatures: true, hasSwMetadata: true }));

      const tree = createAssemblyTree({
        store,
        referenceGeometryEngine: refGeo,
        getScene: () => scene,
        getModelBodies: () => bodies,
        switchDrawerTab: (tab) => switchedTabs.push(tab),
        showToast: (m) => toasts.push(m)
      });

      tree.renderPropertiesTab(swMeta);

      // Dividers: one after Top Zone, one before Mates
      const dividers = container.querySelectorAll('.sw-tree-divider');
      assert.equal(dividers.length, 2, `Expected 2 .sw-tree-divider separators, got ${dividers.length}`);

      const treeList = container.querySelector('.sw-tree-list');
      const divIndices = [];
      for (let i = 0; i < treeList.children.length; i++) {
        if (treeList.children[i].classList.contains('sw-tree-divider')) divIndices.push(i);
      }
      const originIdx = treeList.children.findIndex((c) => c.querySelector?.('.sw-feature-row')?.dataset?.refOrigin === 'true');
      const bossIdx = treeList.children.findIndex((c) => c.querySelector?.('.sw-feature-row')?.dataset?.featureKind === 'extrudeBoss');
      const matesIdx = treeList.children.findIndex((c) => c.querySelector?.('.sw-feature-row')?.dataset?.folderRole === 'mates');
      assert.ok(originIdx >= 0 && originIdx < divIndices[0], 'Origin must be above first divider');
      assert.ok(bossIdx > divIndices[0] && bossIdx < divIndices[1], 'History nodes must sit between dividers');
      assert.ok(matesIdx > divIndices[1], 'Mates folder must sit below second divider');

      // Material row switches to Mass tab
      const matRow = container.querySelector('.sw-tree-material-row');
      assert.ok(matRow && matRow.classList.contains('sw-row-interactive'), 'Material row must be interactive');
      matRow.click();
      assert.deepEqual(switchedTabs, ['mass'], 'Clicking Material row must switch to mass tab');

      // Fillet1 honestly links to detected fillets category
      const filletRow = container.querySelectorAll('.sw-feature-row').find((r) => r.dataset.featureKind === 'fillet');
      assert.ok(filletRow && filletRow.classList.contains('sw-row-interactive'), 'Active Fillet1 must carry .sw-row-interactive');
      assert.equal(filletRow.dataset.linkedCategory, 'fillets');
      assert.ok(collectAllText(filletRow).includes('2 detected'), 'Fillet1 must display honest "2 detected" pill');

      filletRow.dispatchEvent({ type: 'mouseenter' });
      assert.ok(scene.children.some((c) => c.name === 'feature_highlight_preview'), 'Hovering Fillet1 must show 3D preview overlay');
      filletRow.dispatchEvent({ type: 'mouseleave' });
      assert.equal(scene.children.some((c) => c.name === 'feature_highlight_preview'), false, 'Mouseleave must clear 3D preview overlay');

      filletRow.click();
      assert.ok(scene.children.some((c) => c.name === 'feature_highlight_pinned'), 'Clicking Fillet1 must pin detected fillets in 3D');
      assert.ok(toasts.some((t) => /Showing 2 detected fillets in 3D/.test(t)), `Expected honest toast, got ${JSON.stringify(toasts)}`);

      // Sketch1 and suppressed Chamfer1 are strictly read-only with zero false highlights
      const sketchRow = container.querySelectorAll('.sw-feature-row').find((r) => r.dataset.featureKind === 'sketch');
      const chamferRow = container.querySelectorAll('.sw-feature-row').find((r) => r.dataset.featureKind === 'chamfer');
      assert.ok(sketchRow && sketchRow.classList.contains('sw-row-readonly'), 'Sketch1 must carry .sw-row-readonly');
      assert.ok(chamferRow && chamferRow.classList.contains('sw-row-readonly'), 'Suppressed Chamfer1 must carry .sw-row-readonly');

      tree.clearAllHighlights();
      sketchRow.dispatchEvent({ type: 'mouseenter' });
      sketchRow.click();
      chamferRow.dispatchEvent({ type: 'mouseenter' });
      chamferRow.click();
      assert.equal(scene.children.some((c) => c.name === 'feature_highlight_preview' || c.name === 'feature_highlight_pinned'), false, 'Read-only rows must trigger zero 3D highlights');

      // Clicking Front Plane pins plane via referenceGeometryEngine
      const frontRow = container.querySelectorAll('.sw-feature-row').find((r) => r.dataset.refPlane === 'front');
      assert.ok(frontRow && frontRow.classList.contains('sw-row-interactive'), 'Front Plane row must be interactive');
      frontRow.click();
      assert.deepEqual(refGeo.getState().pinnedPlanes, ['front']);
      assert.ok(frontRow.classList.contains('sw-row-pinned'), 'Pinned Front Plane row must light up');
    } finally {
      dom.restore();
    }
  });

  await test('3. Universal Reference Plane pill, View popover chips, Normal To / Section Here / Origin / Esc & non-SW Info card', () => {
    const dom = createMockDomEnv();
    try {
      const actionBar = dom.ensure('ref-plane-action-bar');
      const actionLbl = dom.ensure('ref-plane-action-label', 'span');
      const actionMeta = dom.ensure('ref-plane-action-meta', 'span');
      const btnNormal = dom.ensure('btn-refplane-normal-to', 'button');
      const btnSection = dom.ensure('btn-refplane-section', 'button');
      const btnHide = dom.ensure('btn-refplane-hide', 'button');
      const btnFront = dom.ensure('btn-ref-front', 'button');
      dom.ensure('btn-ref-top', 'button');
      dom.ensure('btn-ref-right', 'button');
      const btnOrigin = dom.ensure('btn-ref-origin', 'button');
      const propsContainer = dom.ensure('tree-props-content');

      const store = createCadStore();
      const group = new THREE.Group();
      const mesh = buildSampleBoxMesh(THREE, 20, 20, 20, 12, 0, 0);
      group.add(mesh);
      const refGeo = createReferenceGeometryEngine({ store, getModelGroup: () => group });
      refGeo.syncToModelBounds(new THREE.Box3().setFromObject(group));

      const alignCalls = [];
      const secCalls = [];
      const ui = createWorkbenchUI({
        store,
        referenceGeometryEngine: refGeo,
        cameraFraming: {
          alignNormalToFace: (n, pt) => alignCalls.push({ n: [n.x, n.y, n.z], pt: [pt.x, pt.y, pt.z] })
        },
        sectionEngine: {
          alignToFace: (n, pt) => secCalls.push({ n: [n.x, n.y, n.z], pt: [pt.x, pt.y, pt.z] }),
          getState: () => ({ sectionAxis: 'z' })
        }
      });
      ui.init();

      // View popover chip pins Front Plane and opens action bar
      btnFront.click();
      assert.equal(actionBar.style.display, 'flex');
      assert.equal(actionLbl.textContent, 'Front Plane (XY)');
      assert.equal(btnFront.classList.contains('active'), true);

      // Normal To and Section Here invoke exact engine methods
      btnNormal.click();
      assert.equal(alignCalls.length, 1);
      assert.deepEqual(alignCalls[0].n, [0, 0, 1]);
      btnSection.click();
      assert.equal(secCalls.length, 1);
      assert.deepEqual(secCalls[0].n, [0, 0, 1]);
      assert.equal(store.get('isSectionActive'), true);

      // Hide clears pinned plane
      btnHide.click();
      assert.equal(actionBar.style.display, 'none');
      assert.deepEqual(refGeo.getState().pinnedPlanes, []);

      // Origin displays offset distance and hides Normal To / Section Here
      btnOrigin.click();
      assert.equal(actionBar.style.display, 'flex');
      assert.equal(actionLbl.textContent, 'Origin (0, 0, 0)');
      assert.ok(actionMeta.textContent.includes('12.00 mm'), `Expected mm offset readout, got ${actionMeta.textContent}`);
      assert.equal(btnNormal.style.display, 'none');
      assert.equal(btnSection.style.display, 'none');

      store.set('currentUnit', 'in');
      assert.ok(actionMeta.textContent.includes('in'), `Expected inch readout after unit switch, got ${actionMeta.textContent}`);

      // Esc unpins reference geometry cleanly
      assert.equal(ui.handleEscapeKey(), 'reference-geometry');
      assert.equal(actionBar.style.display, 'none');

      // Non-SolidWorks STEP Info tab renders Reference Geometry card with 4 chips
      store.set('activeCadFormat', 'STEP');
      store.set('formatProfile', buildFormatProfile({ format: 'STEP', bodyCount: 1, hasBrepFaces: true }));
      const tree = createAssemblyTree({
        store,
        referenceGeometryEngine: refGeo,
        getModelBodies: () => [{ id: 0, name: 'Housing', mesh, data: {} }]
      });
      tree.renderPropertiesTab(null);
      const chips = propsContainer.querySelectorAll('.ref-geom-chip');
      assert.equal(chips.length, 4, `Expected 4 Reference Geometry chips for STEP Info tab, got ${chips.length}`);
      chips.find((c) => c.dataset.refPlane === 'right').click();
      assert.deepEqual(refGeo.getState().pinnedPlanes, ['right']);
      assert.equal(actionLbl.textContent, 'Right Plane (YZ)');

      ui.dispose();
    } finally {
      dom.restore();
    }
  });

  await test('4. Unified Features sub-tab renders all 5 categories, switches units without -0.0, and supports 3D hover/click toggle', () => {
    const dom = createMockDomEnv();
    try {
      const container = dom.ensure('tree-holes-content');
      const badge = dom.ensure('tree-holes-badge', 'span');
      const store = createCadStore();
      const scene = new THREE.Scene();
      const reg = createActiveStateRegistry();
      const mesh = buildSampleBoxMesh(THREE, 80, 40, 20);
      scene.add(mesh);

      const bodies = [{
        id: 0,
        name: 'MultiFeaturePlate',
        mesh,
        data: {
          brepFaces: [
            // 2 Holes (Ø10mm)
            { id: 0, surfaceType: 'cylinder', isConcave: true, triangles: [0, 1], cylinder: { radius: 5, diameter: 10, arcSpanDeg: 360, isFullCircle: true, length: 14, center: [-0.0001, 0, -0.0001], axis: [0, 0, 1], isHole: true } },
            { id: 1, surfaceType: 'cylinder', isConcave: true, triangles: [2, 3], cylinder: { radius: 5, diameter: 10, arcSpanDeg: 360, isFullCircle: true, length: 14, center: [30, 0, 0], axis: [0, 0, 1], isHole: true } },
            // 1 Slot (2 opposite 180 deg cylindrical ends)
            { id: 2, surfaceType: 'cylinder', isConcave: true, triangles: [4], cylinder: { radius: 6, diameter: 12, arcSpanDeg: 180, isFullCircle: false, length: 10, center: [-10, 12, 0], axis: [0, 0, 1], isHole: true } },
            { id: 3, surfaceType: 'cylinder', isConcave: true, triangles: [5], cylinder: { radius: 6, diameter: 12, arcSpanDeg: 180, isFullCircle: false, length: 10, center: [10, 12, 0], axis: [0, 0, 1], isHole: true } },
            // 2 Fillets (R3mm, 90 deg)
            { id: 4, surfaceType: 'cylinder', isConcave: true, triangles: [6], cylinder: { radius: 3, diameter: 6, arcSpanDeg: 90, isFullCircle: false, length: 20, center: [-25, -10, 0], axis: [0, 1, 0], isHole: true } },
            { id: 5, surfaceType: 'cylinder', isConcave: true, triangles: [7], cylinder: { radius: 3, diameter: 6, arcSpanDeg: 90, isFullCircle: false, length: 20, center: [25, -10, 0], axis: [0, 1, 0], isHole: true } },
            // 1 Countersink Cone + 1 Planar Chamfer
            { id: 6, surfaceType: 'cone', isConcave: true, triangles: [8], cone: { apex: [0, 0, -5], axis: [0, 0, 1], halfAngleDeg: 45, includedAngleDeg: 90, radiusMax: 6, radiusMin: 3, height: 3, isHole: true } },
            // 1 Sphere
            { id: 7, surfaceType: 'sphere', isConcave: true, triangles: [9], sphere: { center: [0, -15, 0], radius: 8, isHole: true } }
          ],
          edgeFeatures: []
        }
      }];
      store.set('modelBodies', bodies);
      store.set('scene', scene);

      const tree = createAssemblyTree({
        store,
        activeStateRegistry: reg,
        getScene: () => scene,
        getModelBodies: () => bodies
      });

      const holeGroups = tree.renderHolesAndFacesTab();
      assert.equal(holeGroups.length, 1, 'Two Ø10mm holes must group into 1 hole group');
      assert.equal(holeGroups[0].items.length, 2, 'Hole group must hold 2 instances');

      const txtMm = collectAllText(container);
      for (const heading of [
        'Holes & Cylinders',
        'Slots',
        'Fillets & Rounds',
        'Chamfers & Countersinks',
        'Spheres'
      ]) {
        assert.ok(txtMm.includes(heading), `Expected category heading "${heading}" in Features subtab`);
      }
      assert.ok(txtMm.includes('×2'), 'Grouped hole count ×2 must remain present');
      assert.equal(txtMm.includes('-0.0'), false, 'No -0.0 values allowed in mm output');
      assert.equal(badge.textContent, '7', `Expected 7 total features (2 holes + 1 slot + 2 fillets + 1 CSK + 1 sphere), got ${badge.textContent}`);

      // Hover & click on Fillet group highlights in 3D and toggles OFF on re-click
      const filletHeader = container.querySelectorAll('.feature-group-header').find((el) => el.dataset.featureCategory === 'fillets');
      assert.ok(filletHeader, 'Fillet group header missing');
      filletHeader.dispatchEvent({ type: 'mouseenter' });
      const prevGrp = scene.children.find((c) => c.name === 'feature_highlight_preview');
      assert.ok(prevGrp && prevGrp.userData.isViewportHelper === true, 'Preview highlight must mount as viewport helper');
      filletHeader.dispatchEvent({ type: 'mouseleave' });
      assert.equal(scene.children.some((c) => c.name === 'feature_highlight_preview'), false);

      filletHeader.click();
      const pinGrp = scene.children.find((c) => c.name === 'feature_highlight_pinned');
      assert.ok(pinGrp && pinGrp.userData.isViewportHelper === true, 'Pinned feature highlight must mount as viewport helper');
      assert.ok(dom.doc.getElementById('btn-clear-hole-highlight'), 'Clear Highlight button must render for feature highlight');
      filletHeader.click();
      assert.equal(scene.children.some((c) => c.name === 'feature_highlight_pinned'), false, 'Second click must toggle feature highlight OFF');

      // Unit switching (mm -> in) updates rendered feature dimensions without -0.0
      store.set('currentUnit', 'in');
      tree.renderHolesAndFacesTab();
      const txtIn = collectAllText(container);
      assert.ok(txtIn.includes('in'), 'Unit switch to in must re-render feature summaries in inches');
      assert.equal(txtIn.includes('-0.0'), false, 'No -0.0 values allowed in inch output');
    } finally {
      dom.restore();
    }
  });

  console.log(`\nT39 Interactive Tree & Features UI Tests: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
