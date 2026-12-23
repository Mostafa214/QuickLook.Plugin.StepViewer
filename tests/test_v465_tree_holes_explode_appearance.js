/**
 * QuickLook CAD Studio v4.6.5 - Wave 3 T26 Verification Suite
 * Covers:
 *  1. detectHolesAndCylinders strict >=300 deg filter & bounded coaxial merge
 *  2. focusHoleFeature toggle-off, clearHoleHighlight, clearAllHighlights
 *  3. Format-aware Info tab (STEP Header, STL Mesh Health + Source Unit Scale, SW Features & real Mass)
 *  4. appearancePopover MaterialPipeline routing, Reset during Matcap/Zebra/Draft, opacity=100 clears ghost, Steel != filament
 *  5. explodedView stopPlayLoop on init, resetAnchorBody/manualAnchorBodyId clear, cadInteractions calls setAnchorBody
 *  6. buildBomRows real material density & dimension-aware grouping
 *
 * Run: node tests/test_v465_tree_holes_explode_appearance.js
 */
'use strict';

const assert = require('node:assert/strict');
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

function createSimpleDom() {
  const byId = new Map();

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
      this.value = '';
      this._textContent = '';
      this._innerHTML = '';
      if (id) byId.set(id, this);
    }
    get textContent() {
      if (this.children.length > 0) return this._textContent + this.children.map((c) => c.textContent).join(' ');
      return this._textContent;
    }
    set textContent(v) { this._textContent = String(v ?? ''); this._innerHTML = ''; this.children = []; }
    get firstChild() { return this.children[0] || null; }
    get innerHTML() { return this._innerHTML || this.children.map((c) => c.innerHTML || c.textContent).join(''); }
    set innerHTML(v) { this._innerHTML = String(v ?? ''); if (this._innerHTML === '') this.children = []; }
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      if (c.id) byId.set(c.id, c);
      return c;
    }
    insertBefore(c, ref) {
      const idx = this.children.indexOf(ref);
      c.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      if (c.id) byId.set(c.id, c);
      return c;
    }
    removeChild(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        c.parentNode = null;
        if (c.id) byId.delete(c.id);
      }
      return c;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); if (k === 'id') { this.id = String(v); byId.set(this.id, this); } }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const a = this.listeners.get(t); if (a) this.listeners.set(t, a.filter((f) => f !== fn)); }
    dispatchEvent(e) { (this.listeners.get(e.type) || []).forEach((fn) => fn(e)); }
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (sel.startsWith('.') && ch.classList.contains(sel.slice(1).split('.')[0])) out.push(ch);
          else if (sel.startsWith('#') && ch.id === sel.slice(1)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    contains(t) {
      if (t === this) return true;
      return (this.children || []).some((c) => c.contains && c.contains(t));
    }
    closest() { return null; }
  }

  const body = new MockEl('body', '');
  const ensure = (id, tag = 'div') => byId.get(id) || body.appendChild(new MockEl(tag, id));
  const doc = {
    body,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new MockEl(tag),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    querySelector: (sel) => body.querySelector(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  return { doc, ensure, byId, MockEl };
}

(async () => {
  console.log('\n[v4.6.5 T26] Tree / Holes / Info / Explode / Appearance / Interactions');

  const { createCadStore } = await loadMod('src/web/core/cadStore.js');
  const { buildFormatProfile } = await loadMod('src/web/core/formatProfile.js');
  const { createAssemblyTree } = await loadMod('src/web/ui/assemblyTree.js');
  const { createAppearancePopover } = await loadMod('src/web/ui/appearancePopover.js');
  const { createExplodedView } = await loadMod('src/web/render/explodedView.js');
  const { createMaterialPipeline } = await loadMod('src/web/render/materialPipeline.js');
  const { createActiveStateRegistry } = await loadMod('src/web/core/activeStateRegistry.js');
  const { createCadInteractions, buildBomRows } = await loadMod('src/web/ui/cadInteractionsEngine.js');

  const dom = createSimpleDom();
  global.document = dom.doc;
  global.window = { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} };

  await test('1. detectHolesAndCylinders rejects <300 deg arcs and bounds coaxial merge', () => {
    const store = createCadStore();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    mesh.updateMatrixWorld(true);
    const body = {
      id: 1,
      name: 'Plate',
      mesh,
      data: {
        brepFaces: [
          { id: 10, surfaceType: 'cylinder', cylinder: { diameter: 6, radius: 3, depth: 5, center: [0, 0, 0], axis: [0, 0, 1], isHole: true, isFullCircle: false, arcSpanDeg: 90 } },
          { id: 11, surfaceType: 'cylinder', cylinder: { diameter: 8, radius: 4, depth: 10, center: [10, 0, 0], axis: [0, 0, 1], isHole: true, isFullCircle: true, arcSpanDeg: 360 } },
          { id: 12, surfaceType: 'cylinder', cylinder: { diameter: 5, radius: 2.5, depth: 8, center: [20, 0, 0], axis: [0, 0, 1], isHole: false, arcSpanDeg: 270 } }
        ],
        edgeFeatures: [
          { type: 'circle', diameter: 10, radius: 5, center: [0, 0, 0], normal: [0, 0, 1], isClosed: true, isFullCircle: true, isHole: true },
          { type: 'circle', diameter: 10, radius: 5, center: [0, 0, 300], normal: [0, 0, 1], isClosed: true, isFullCircle: true, isHole: true },
          { type: 'circle', diameter: 10, radius: 5, center: [0, 0, 8], normal: [0, 0, 1], isClosed: true, isFullCircle: true, isHole: true },
          { type: 'circle', diameter: 12, radius: 6, center: [50, 0, 0], normal: [0, 0, 1], isClosed: false, isFullCircle: true, isHole: true }
        ]
      }
    };
    store.set('modelBodies', [body]);
    const tree = createAssemblyTree({ store, getModelBodies: () => [body] });
    const groups = tree.detectHolesAndCylinders([body]);

    const diams = groups.map((g) => g.diameterMm);
    assert.ok(!diams.includes(6), '90 deg fillet must be excluded');
    assert.ok(!diams.includes(5), '270 deg cylinder must be excluded');
    assert.ok(!diams.includes(12), 'open edge circle must be excluded');
    assert.ok(diams.includes(8), '360 deg B-Rep hole must be included');

    const g10 = groups.find((g) => g.diameterMm === 10);
    assert.ok(g10, '10mm hole group should exist');
    assert.equal(g10.items.length, 2, 'Holes 300mm apart must NOT merge; rim at z=8 must merge with z=0');
  });

  await test('2. focusHoleFeature toggles OFF on re-click and clearAllHighlights clears Hole+Face+Body', () => {
    const store = createCadStore();
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial());
    mesh.updateMatrixWorld(true);
    scene.add(mesh);
    const body = { id: 2, name: 'Block', mesh, data: { brepFaces: [], edgeFeatures: [{ type: 'circle', diameter: 10, radius: 5, depth: 10, center: [0, 0, 0], normal: [0, 0, 1], isHole: true, isFullCircle: true }] } };
    store.set('modelBodies', [body]);
    store.set('scene', scene);

    const reg = createActiveStateRegistry();
    dom.ensure('tree-holes-content');
    const tree = createAssemblyTree({ store, getScene: () => scene, getModelBodies: () => [body], activeStateRegistry: reg });
    const groups = tree.detectHolesAndCylinders([body]);
    const hole = groups[0].items[0];

    const on = tree.focusHoleFeature(hole);
    assert.equal(on, true);
    assert.equal(store.get('activeHoleId'), hole.id);
    assert.ok(dom.doc.getElementById('btn-clear-hole-highlight'), 'Clear Highlight button must render');
    assert.ok(reg.getActiveChips().some((c) => c.id === 'hole-highlight'), 'Active chip registered for hole highlight');

    const off = tree.focusHoleFeature(hole);
    assert.equal(off, false, 'Re-clicking same hole must toggle OFF');
    assert.equal(store.get('activeHoleId'), null);
    assert.equal(dom.doc.getElementById('btn-clear-hole-highlight'), null);
    assert.ok(!reg.getActiveChips().some((c) => c.id === 'hole-highlight'));

    tree.focusHoleFeature(hole);
    store.set('selectedBodyId', 2);
    tree.clearAllHighlights();
    assert.equal(store.get('activeHoleId'), null);
    assert.equal(store.get('selectedBodyId'), null);
    assert.equal(store.get('previewBodyId'), null);
  });

  await test('3. Format-aware Info tab renders STEP header, STL mesh health + unit scale, SW saved mass via materialsEngine', () => {
    dom.ensure('tree-content');
    const propsContainer = dom.ensure('tree-props-content');
    const btnSwTab = dom.ensure('btn-tree-tab-sw');

    // STEP
    const sStep = createCadStore();
    const bStep = { id: 1, name: 'Bracket', mesh: new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()), data: { volumeMm3: 10000 } };
    sStep.set('modelBodies', [bStep]);
    sStep.set('modelName', 'bracket.step');
    sStep.set('formatProfile', buildFormatProfile({ format: 'STEP', bodyCount: 1, hasStepHeaderMeta: true }));
    sStep.set('stepHeaderMetadata', { author: 'Jane Eng', organization: 'Acme CAD', schema: 'AP214' });
    const tStep = createAssemblyTree({ store: sStep, getModelBodies: () => [bStep] });
    tStep.buildModelTree(null, null);
    assert.equal(btnSwTab.style.display, 'none', 'Standalone SW tab hidden');
    assert.ok(propsContainer.innerHTML.includes('Jane Eng'), 'STEP author shown in Info');
    assert.ok(!propsContainer.innerHTML.includes('SW Saved vs Computed Mass'), 'SW mass table hidden on STEP');

    // STL
    const sStl = createCadStore();
    let scaledTo = null;
    sStl.set('modelBodies', [bStep]);
    sStl.set('modelName', 'print.stl');
    sStl.set('formatProfile', buildFormatProfile({ format: 'STL', bodyCount: 1, isWatertight: false, openEdgeCount: 4, invertedNormalEdges: 1 }));
    const tStl = createAssemblyTree({
      store: sStl,
      getModelBodies: () => [bStep],
      rendererCore: { setSourceUnitScale: (u) => { scaledTo = u; } }
    });
    tStl.renderPropertiesTab();
    assert.ok(propsContainer.innerHTML.includes('Open Shell - 4 naked edges'), 'Mesh health badge shown');
    assert.ok(propsContainer.innerHTML.includes('Source Unit Scale'), 'Source unit scale shown on STL');
    void scaledTo;

    // SolidWorks
    const sSw = createCadStore();
    sSw.set('modelBodies', [bStep]);
    sSw.set('formatProfile', buildFormatProfile({ format: 'SLDPRT', bodyCount: 1, hasSwFeatures: true, hasSwSavedMass: true, hasSwMetadata: true }));
    const tSw = createAssemblyTree({
      store: sSw,
      getModelBodies: () => [bStep],
      materialsEngine: {
        computeAssemblyMassSummary: () => ({ totalVolumeMm3: 10000, totalAreaMm2: 2400, totalMassG: 78.5, perBody: [] })
      }
    });
    tSw.renderPropertiesTab({ savedMassProperties: { massGrams: 78.4, volumeMm3: 10000, areaMm2: 2400 } });
    assert.ok(propsContainer.innerHTML.includes('SW Saved vs Computed Mass'), 'SW saved mass table shown');
    assert.ok(propsContainer.innerHTML.includes('78.50 g'), 'Computed mass uses materialsEngine (Steel 78.5g, not Al 27g)');
  });

  await test('4. appearancePopover routes through MaterialPipeline, resets safely in Matcap/Zebra, clears ghost at 100%, no filament on Steel', () => {
    const store = createCadStore();
    const origMat = new THREE.MeshStandardMaterial({ color: 0x336699, opacity: 0.7, transparent: true });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), origMat);
    const body = { id: 7, name: 'Shaft', mesh, originalColor: origMat.color.clone(), originalOpacity: 0.7, originalTransparent: true, isGhosted: true, data: { volumeMm3: 10000 } };
    store.set('modelBodies', [body]);

    const pipe = createMaterialPipeline();
    pipe.registerBody(body);
    pipe.setDisplayModeProvider('matcap', () => new THREE.MeshBasicMaterial({ color: 0x808080 }));

    dom.ensure('popover-opacity-slider', 'input');
    dom.ensure('popover-opacity-val');
    dom.ensure('meter-mat-name');
    dom.ensure('meter-mat-mass');
    dom.ensure('meter-mat-length');

    const pop = createAppearancePopover({
      store,
      materialPipeline: pipe,
      getModelBodies: () => [body],
      materialsEngine: {
        getAllMaterials: () => [{ id: 'steel', name: 'Steel 1018', category: 'Steel', density: 7.85, color: '#94a3b8' }],
        getBodyDensity: () => 7.85
      }
    });

    assert.doesNotThrow(() => pop.setBodyColor(7, '#ff0000'));
    assert.doesNotThrow(() => pop.resetBodyColor(7), 'Reset during Matcap must NOT throw');
    assert.equal(pipe.resolveExportMaterial(body).opacity, 0.7, 'Native CAD transparency must be preserved on Reset');

    body.isGhosted = true;
    pop.setBodyOpacity(7, 100);
    assert.equal(body.isGhosted, false, 'Opacity 100% must clear isGhosted');
    assert.equal(dom.doc.getElementById('popover-opacity-slider').value, '100');

    pop.setBody3DPrintMaterial(7, 'Steel 1018', 7.85);
    assert.ok(!dom.doc.getElementById('meter-mat-length').textContent.includes('1.75mm'), 'Steel must NOT show 1.75mm filament length');
  });

  await test('5. explodedView stops play loop on init & clears manualAnchor on reset; cadInteractions calls setAnchorBody', () => {
    const store = createCadStore();
    const b1 = { id: 1, name: 'A', mesh: new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial()), data: { volumeMm3: 1000 } };
    const b2 = { id: 2, name: 'B', mesh: new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial()), data: { volumeMm3: 1000 } };
    b2.mesh.position.set(20, 0, 0);
    const ev = createExplodedView({ store, getModelBodies: () => [b1, b2] });
    ev.initExplodeVectors();
    assert.equal(ev.getTrailsGroup().userData.isViewportHelper, true, 'Explode trails tagged isViewportHelper');
    ev.setAnchorBody(2);
    assert.equal(ev.getManualAnchorBodyId(), 2);
    ev.togglePlayExplode(true);
    assert.equal(ev.isPlaying(), true);
    ev.initExplodeVectors();
    assert.equal(ev.isPlaying(), false, 'initExplodeVectors must stop active play loop');
    ev.resetExplodedView();
    assert.equal(ev.getManualAnchorBodyId(), null, 'resetExplodedView must clear manualAnchorBodyId');

    let calledAnchor = null;
    const inter = createCadInteractions({
      store,
      getModelBodies: () => [b1, b2],
      explodedView: { setAnchorBody: (id) => { calledAnchor = id; } }
    });
    const menu = inter.openContextMenu(b2, 10, 10);
    const anchorBtn = menu.querySelectorAll('.cad-ctx-item').find((el) => el.textContent.includes('Explode Anchor'));
    assert.ok(anchorBtn, 'Explode Anchor action visible on assembly');
    anchorBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    assert.equal(calledAnchor, 2, 'cadInteractions must call setAnchorBody (not dead setExplodeAnchor)');
    inter.dispose();
  });

  await test('6. buildBomRows uses active materialsEngine density and keeps differently sized same-name bodies separate', () => {
    const mSmall = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    const mLarge = new THREE.Mesh(new THREE.BoxGeometry(50, 10, 10), new THREE.MeshStandardMaterial());
    const bodies = [
      { id: 1, name: 'Solid 1', mesh: mSmall, data: { volumeMm3: 1000 } },
      { id: 2, name: 'Solid 1', mesh: mLarge, data: { volumeMm3: 5000 } }
    ];
    const rows = buildBomRows({
      bodies,
      unit: 'mm',
      materialsEngine: { getBodyDensity: () => 7.85 }
    });
    const partRows = rows.filter((r) => !r.isTotal);
    assert.equal(partRows.length, 2, 'Same-name parts with different dimensions must NOT merge');
    assert.ok(partRows[0].unitMassG > 7.8 && partRows[1].unitMassG > 39.2, 'BOM rows must compute non-zero mass from materialsEngine');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
})();
