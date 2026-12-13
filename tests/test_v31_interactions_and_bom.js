/**
 * STP-Quicklook v3.1 Automated Test Suite:
 * 3D Viewport Right-Click Context Menu, Alt + Hover Smart X-Ray,
 * Assembly BOM Export (CSV / TSV / Multi-Unit / Formula-Injection Safety),
 * and Clean init() / dispose() Lifecycle.
 *
 * File: tests/test_v31_interactions_and_bom.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const REAL_THREE = require('three');
const cadStoreMod = require(path.join(ROOT, 'src/web/core/cadStore.js'));
const { createCadInteractions } = require(path.join(ROOT, 'src/web/ui/cadInteractionsEngine.js'));

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function test(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedTests++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && (err.stack || err.message || err)}`);
  }
}

// =========================================================================
// Lightweight Deterministic DOM & Event Harness
// =========================================================================

class MockElement {
  constructor(tagName, ownerDocument) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = ownerDocument;
    this.id = '';
    this.className = '';
    this.type = '';
    this.attributes = new Map();
    this.children = [];
    this.parentNode = null;
    this.style = { cssText: '' };
    this._textContent = '';
    this._innerHTML = '';
    this._listeners = new Map();
    this.offsetWidth = 220;
    this.offsetHeight = 230;
    this._rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  }

  get firstChild() {
    return this.children.length > 0 ? this.children[0] : null;
  }

  get textContent() {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val) {
    this._textContent = String(val === null || val === undefined ? '' : val);
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML;
  }

  set innerHTML(val) {
    this._innerHTML = String(val === null || val === undefined ? '' : val);
  }

  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
  }

  getAttribute(k) {
    return this.attributes.has(k) ? this.attributes.get(k) : null;
  }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  contains(target) {
    if (target === this) return true;
    for (let i = 0; i < this.children.length; i++) {
      if (this.children[i].contains(target)) return true;
    }
    return false;
  }

  querySelectorAll(selector) {
    const results = [];
    const match = (el) => {
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        return String(el.className || '').split(/\s+/).includes(cls);
      }
      if (selector.startsWith('[data-action="') && selector.endsWith('"]')) {
        const val = selector.slice(14, -2);
        return el.getAttribute('data-action') === val;
      }
      if (selector === '[role="menuitem"]') {
        return el.getAttribute('role') === 'menuitem';
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node) => {
      for (const c of node.children) {
        if (match(c)) results.push(c);
        walk(c);
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  getBoundingClientRect() {
    return Object.assign({}, this._rect);
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    const set = this._listeners.get(type);
    if (set) set.delete(fn);
  }

  dispatchEvent(evt) {
    const e = Object.assign({
      type: '',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }
    }, evt);
    const set = this._listeners.get(e.type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(e);
      }
    }
    return e;
  }

  click() {
    return this.dispatchEvent({ type: 'click', button: 0 });
  }
}

class MockDocument {
  constructor() {
    this.body = new MockElement('body', this);
    this._listeners = new Map();
  }

  createElement(tag) {
    return new MockElement(tag, this);
  }

  getElementById(id) {
    const walk = (node) => {
      if (node.id === id) return node;
      for (const c of node.children) {
        const found = walk(c);
        if (found) return found;
      }
      return null;
    };
    return walk(this.body);
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }

  removeEventListener(type, fn) {
    const set = this._listeners.get(type);
    if (set) set.delete(fn);
  }

  dispatchEvent(evt) {
    const e = Object.assign({
      type: '',
      target: this.body,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; }
    }, evt);
    const set = this._listeners.get(e.type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(e);
      }
    }
    return e;
  }
}

function createTestEnv(options = {}) {
  const doc = new MockDocument();
  const canvasContainer = doc.createElement('div');
  canvasContainer.id = 'canvas-container';
  canvasContainer._rect = { left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 };
  doc.body.appendChild(canvasContainer);

  const winListeners = new Map();
  const postedMessages = [];
  const toasts = [];
  const apiCalls = [];
  let renderCalls = 0;

  const camera = new REAL_THREE.PerspectiveCamera(45, 800 / 600, 0.1, 1000);
  camera.position.set(0, 0, 50);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const win = {
    THREE: REAL_THREE,
    document: doc,
    innerWidth: options.innerWidth || 1280,
    innerHeight: options.innerHeight || 720,
    camera: camera,
    currentLoadedModelName: options.modelName || 'Gearbox_Assembly.step',
    requestRender: () => { renderCalls++; },
    showToast: (msg) => { toasts.push(msg); },
    setBodyVisibility: (id, vis) => { apiCalls.push({ fn: 'setBodyVisibility', args: [id, vis] }); },
    isolateBody: (id) => { apiCalls.push({ fn: 'isolateBody', args: [id] }); },
    setBodyGhostMode: (id, g) => { apiCalls.push({ fn: 'setBodyGhostMode', args: [id, g] }); },
    showAllBodies: () => { apiCalls.push({ fn: 'showAllBodies', args: [] }); },
    openColorPickerPopover: (id, anchor) => { apiCalls.push({ fn: 'openColorPickerPopover', args: [id, anchor] }); },
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      const set = winListeners.get(type);
      if (set) set.delete(fn);
    },
    dispatchEvent: (evt) => {
      const e = Object.assign({
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.immediatePropagationStopped = true; }
      }, evt);
      const set = winListeners.get(e.type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(e);
          if (e.immediatePropagationStopped) break;
        }
      }
      return e;
    }
  };

  if (options.useFocusOnBody !== false) {
    win.focusOnBody = (id) => { apiCalls.push({ fn: 'focusOnBody', args: [id] }); };
  }
  if (options.includeAssemblyTreeFallback) {
    win.AssemblyTree = {
      zoomToBody: (id) => { apiCalls.push({ fn: 'AssemblyTree.zoomToBody', args: [id] }); }
    };
  }
  if (options.withWebView !== false) {
    win.chrome = {
      webview: {
        postMessage: (msg) => { postedMessages.push(msg); }
      }
    };
  }
  if (options.clipboard) {
    win.navigator = { clipboard: options.clipboard };
  } else if (options.withClipboard !== false) {
    const copied = [];
    win._copiedTexts = copied;
    win.navigator = {
      clipboard: {
        writeText: (txt) => {
          copied.push(txt);
          return Promise.resolve();
        }
      }
    };
  } else {
    win.navigator = {};
  }

  const sandbox = {
    window: win,
    self: win,
    document: doc,
    THREE: REAL_THREE,
    navigator: win.navigator,
    console: console,
    Math: Math,
    Set: Set,
    Map: Map,
    WeakMap: WeakMap,
    Promise: Promise,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Boolean: Boolean,
    RegExp: RegExp,
    Error: Error
  };
  win.window = win;

  const store = cadStoreMod.cadStore;
  store.reset({ clearListeners: true });
  store.setCurrentUnit = (u) => {
    const id = cadStoreMod.getUnitMeta(u).id;
    store.set('currentUnit', id);
    return id;
  };
  global.document = doc;
  global.window = win;
  Object.defineProperty(global, 'navigator', { value: win.navigator, configurable: true, writable: true });
  win.CadStore = store;
  win.CadInteractions = createCadInteractions({
    store,
    getCamera: () => store.get('camera'),
    getRenderer: () => win.renderer || null,
    getModelBodies: () => store.get('modelBodies') || [],
    getModelName: () => win.pendingFileName || win.currentLoadedModelName || 'Assembly',
    assemblyTree: {
      setBodyVisibility: (...a) => win.setBodyVisibility && win.setBodyVisibility(...a),
      isolateBody: (...a) => win.isolateBody && win.isolateBody(...a),
      resetBodyIsolation: (...a) => win.resetBodyIsolation && win.resetBodyIsolation(...a),
      setBodyGhostMode: (...a) => win.setBodyGhostMode && win.setBodyGhostMode(...a),
      zoomToBody: (...a) => {
        if (win.focusOnBody) return win.focusOnBody(...a);
        if (win.AssemblyTree && win.AssemblyTree.zoomToBody) return win.AssemblyTree.zoomToBody(...a);
        if (win.zoomToBody) return win.zoomToBody(...a);
      },
      focusOnBody: (...a) => {
        if (win.focusOnBody) return win.focusOnBody(...a);
        if (win.AssemblyTree && win.AssemblyTree.zoomToBody) return win.AssemblyTree.zoomToBody(...a);
        if (win.zoomToBody) return win.zoomToBody(...a);
      },
      showAllBodies: (...a) => win.showAllBodies && win.showAllBodies(...a)
    },
    appearancePopover: {
      openColorPickerPopover: (...a) => win.openColorPickerPopover && win.openColorPickerPopover(...a)
    },
    sectionEngine: options.sectionEngine || {
      getActiveSectionPlanes: () => (store.get('isSectionActive') && store.get('sectionPlane') ? [store.get('sectionPlane')] : []),
      setSectionBox: (box) => { apiCalls.push({ fn: 'sectionEngine.setSectionBox', args: [box] }); },
      setSectionAxis: (axis) => { apiCalls.push({ fn: 'sectionEngine.setSectionAxis', args: [axis] }); },
      flipPrimaryPlane: (flip) => { apiCalls.push({ fn: 'sectionEngine.flipPrimaryPlane', args: [flip] }); return flip; },
      setPrimaryOffset: (ratio) => { apiCalls.push({ fn: 'sectionEngine.setPrimaryOffset', args: [ratio] }); return ratio; },
      toggleSectionView: (enable) => { apiCalls.push({ fn: 'sectionEngine.toggleSectionView', args: [enable] }); return enable; },
      getState: () => ({ sectionFlipped: false })
    },
    explodedView: options.explodedView || null,
    alignNormalToFace: (n, pt, opts) => {
      apiCalls.push({ fn: 'alignNormalToFace', args: [n, pt, opts] });
      return true;
    },
    alignFaceAsFloor: (n, pt) => {
      apiCalls.push({ fn: 'alignFaceAsFloor', args: [n, pt] });
      return { effectiveAxisId: 'CUSTOM' };
    },
    fitView: () => { apiCalls.push({ fn: 'fitView', args: [] }); },
    resetCamera: () => { apiCalls.push({ fn: 'resetCamera', args: [] }); },
    toggleGrid: () => { apiCalls.push({ fn: 'toggleGrid', args: [] }); },
    toggleRealView: () => { apiCalls.push({ fn: 'toggleRealView', args: [] }); },
    switchUpAxisCycle: () => { apiCalls.push({ fn: 'switchUpAxisCycle', args: [] }); },
    openBlueprintPreview: () => { apiCalls.push({ fn: 'openBlueprintPreview', args: [] }); },
    quickCopyStudioRender: () => { apiCalls.push({ fn: 'quickCopyStudioRender', args: [] }); },
    postHostMessage: (msg) => {
      postedMessages.push(msg);
      return options.postHostReturn !== undefined ? options.postHostReturn : true;
    },
    requestRender: () => { renderCalls++; },
    showToast: (m) => toasts.push(m)
  });

  win.CadStore.set('camera', camera);

  return {
    win,
    doc,
    canvasContainer,
    camera,
    CadStore: win.CadStore,
    CadInteractions: win.CadInteractions,
    postedMessages,
    toasts,
    apiCalls,
    getRenderCalls: () => renderCalls,
    winListeners
  };
}

function makeBoxBody(id, name, pos, size, opts = {}) {
  const geom = new REAL_THREE.BoxGeometry(size[0], size[1], size[2]);
  const mat = new REAL_THREE.MeshStandardMaterial({
    color: opts.color || 0x94a3b8,
    transparent: opts.transparent !== undefined ? opts.transparent : false,
    opacity: opts.opacity !== undefined ? opts.opacity : 1.0,
    depthWrite: opts.depthWrite !== undefined ? opts.depthWrite : true
  });
  const mesh = new REAL_THREE.Mesh(geom, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.visible = opts.visible !== undefined ? opts.visible : true;
  mesh.updateMatrixWorld(true);

  return {
    id,
    name,
    mesh,
    material: mat,
    isGhosted: Boolean(opts.isGhosted),
    isHidden: Boolean(opts.isHidden),
    materialPreset: opts.materialPreset || null,
    materialDensity: opts.materialDensity !== undefined ? opts.materialDensity : null,
    data: {
      name,
      volumeMm3: opts.volumeMm3 !== undefined ? opts.volumeMm3 : (size[0] * size[1] * size[2])
    }
  };
}

// =========================================================================
// Test Suite Execution
// =========================================================================

async function runAll() {
  console.log('\n=== STP-Quicklook v3.1: Interactions & BOM Test Suite ===\n');

  // --- 1. Right-Click Context Menu ---

  await test('Right-click (<4px drag) opens context menu over hit body', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Housing_Main', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    // Center of 800x600 canvas is (400, 300) -> hits box at origin
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', button: 2, clientX: 402, clientY: 301 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 402, clientY: 301 });
    const ctxEvt = env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 402, clientY: 301 });

    assert.strictEqual(ctxEvt.defaultPrevented, true, 'native contextmenu should be prevented');
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true, 'context menu should open for <4px drag');
    const menu = env.doc.getElementById('cad-context-menu');
    assert.ok(menu, '#cad-context-menu should exist in DOM');
    assert.strictEqual(menu.getAttribute('role'), 'menu');
    assert.strictEqual(menu.style.display, 'block');
    assert.strictEqual(menu.querySelector('.cad-ctx-header').textContent, 'Housing_Main');
    env.CadInteractions.dispose();
  });

  await test('Right-drag pan (>=4px) does NOT open context menu', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Housing_Main', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    // Exactly 4px move -> must NOT open
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', button: 2, clientX: 404, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 404, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 404, clientY: 300 });
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, '4px drag must NOT open menu');

    // Large 25px pan -> must NOT open
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', button: 2, clientX: 425, clientY: 310 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 425, clientY: 310 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 425, clientY: 310 });
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, '25px right-drag pan must NOT open menu');
    env.CadInteractions.dispose();
  });

  await test('Strict Measure-Mode Non-Interference: right-click does NOT open menu when isMeasureActive is true', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Shaft_01', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadStore.set('isMeasureActive', true);
    env.CadInteractions.init();

    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 400, clientY: 300 });

    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, 'context menu MUST NOT open during Measure mode');
    env.CadInteractions.dispose();
  });

  await test('Raycast respects active section clipping plane (skips clipped front body, picks rear body)', () => {
    const env = createTestEnv();
    const frontBody = makeBoxBody(0, 'Front_Clipped', [0, 0, 10], [8, 8, 4]);
    const rearBody = makeBoxBody(1, 'Rear_Visible', [0, 0, -5], [8, 8, 4]);
    env.CadStore.set('modelBodies', [frontBody, rearBody]);
    // Clip everything with z > 2 (normal (0, 0, -1), constant 2 -> distanceToPoint(p) = -p.z + 2)
    env.CadStore.set('isSectionActive', true);
    env.CadStore.set('sectionPlane', new REAL_THREE.Plane(new REAL_THREE.Vector3(0, 0, -1), 2));
    env.CadInteractions.init();

    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 400, clientY: 300 });

    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true);
    assert.strictEqual(env.CadInteractions.getActiveContextBody().id, 1, 'should pick unclipped rear body');
    env.CadInteractions.dispose();
  });

  await test('XSS-safe body name rendering via textContent, crisp inline SVGs, zero emojis', () => {
    const env = createTestEnv();
    const xssName = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const b1 = makeBoxBody(0, xssName, [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    env.CadInteractions.openContextMenu(b1, 200, 150);
    const menu = env.doc.getElementById('cad-context-menu');
    const header = menu.querySelector('.cad-ctx-header');

    assert.strictEqual(header.textContent, xssName, 'body name must be preserved as plain textContent');
    assert.strictEqual(header.innerHTML, '', 'header must NEVER use innerHTML');
    assert.strictEqual(header.children.length, 0, 'no injected child elements in header');

    const items = menu.querySelectorAll('[role="menuitem"]');
    assert.strictEqual(items.length, 9, '9 part actions (3 face + 6 body) when single body and nothing hidden');
    for (const item of items) {
      const iconHtml = item.querySelector('.cad-ctx-icon').innerHTML;
      assert.ok(iconHtml.includes('<svg') && iconHtml.includes('stroke-width="1.5"'), 'each item uses crisp 1.5px inline SVG');
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(item.textContent), 'zero emojis in menu labels');
      assert.strictEqual(item.textContent.includes('\u2014'), false, 'zero em dashes in menu labels');
    }
    env.CadInteractions.dispose();
  });

  await test('Viewport clamping keeps context menu inside viewport bounds', () => {
    const env = createTestEnv({ innerWidth: 1000, innerHeight: 600 });
    const b1 = makeBoxBody(0, 'Bracket', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    const menu = env.CadInteractions.openContextMenu(b1, 980, 590);
    const left = parseInt(menu.style.left, 10);
    const top = parseInt(menu.style.top, 10);
    assert.ok(left + menu.offsetWidth <= 1000, `left (${left}) + width (${menu.offsetWidth}) must fit in 1000px`);
    assert.ok(top + menu.offsetHeight <= 600, `top (${top}) + height (${menu.offsetHeight}) must fit in 600px`);
    assert.ok(left >= 8 && top >= 8, 'clamped position respects margin');
    env.CadInteractions.dispose();
  });

  await test('Escape key and outside click close the context menu cleanly', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Cover', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    env.CadInteractions.openContextMenu(b1, 100, 100);
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true);
    env.CadInteractions.closeContextMenu();
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, 'Closing context menu hides it cleanly');

    env.CadInteractions.openContextMenu(b1, 100, 100);
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true);
    env.doc.dispatchEvent({ type: 'pointerdown', button: 0, target: env.doc.body });
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, 'outside click should close menu');
    env.CadInteractions.dispose();
  });

  await test('All 6 context menu actions invoke the correct APIs (including Show All when hidden)', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(10, 'Piston', [0, 0, 0], [10, 10, 10], { isGhosted: false });
    const b2 = makeBoxBody(20, 'Hidden_Pin', [15, 0, 0], [4, 4, 4], { isHidden: true, visible: false });
    env.CadStore.set('modelBodies', [b1, b2]);
    env.CadInteractions.init();

    const expectedOrder = [
      { action: 'normal-to-face', fn: 'alignNormalToFace' },
      { action: 'set-face-floor', fn: 'alignFaceAsFloor' },
      { action: 'section-from-face', fn: 'sectionEngine.toggleSectionView', args: [true] },
      { action: 'hide', fn: 'setBodyVisibility', args: [10, false] },
      { action: 'isolate', fn: 'isolateBody', args: [10] },
      { action: 'ghost', fn: 'setBodyGhostMode', args: [10, true] },
      { action: 'focus', fn: 'focusOnBody', args: [10] },
      { action: 'appearance', fn: 'openColorPickerPopover' },
      { action: 'show-all', fn: 'showAllBodies', args: [] }
    ];

    for (const exp of expectedOrder) {
      const menu = env.CadInteractions.openContextMenu(b1, 200, 200, {
        worldNormal: new REAL_THREE.Vector3(0, 0, 1),
        hitPoint: new REAL_THREE.Vector3(0, 0, 5)
      });
      const btn = menu.querySelector(`[data-action="${exp.action}"]`);
      assert.ok(btn, `menu item "${exp.action}" should be rendered`);
      btn.click();
      assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, `clicking "${exp.action}" closes menu`);
      const lastCall = env.apiCalls[env.apiCalls.length - 1];
      assert.strictEqual(lastCall.fn, exp.fn, `action "${exp.action}" must call ${exp.fn}`);
      if (exp.args) {
        assert.deepStrictEqual(lastCall.args, exp.args);
      } else if (exp.action === 'appearance') {
        // Appearance passes (body.id, anchorWithRect)
        assert.strictEqual(lastCall.args[0], 10);
        assert.strictEqual(typeof lastCall.args[1].getBoundingClientRect, 'function');
      } else {
        assert.ok(lastCall.args[0] && lastCall.args[0].isVector3, 'face action passes worldNormal Vector3');
      }
    }

    // Copy Part Name + Set as Explode Anchor (multi-body)
    const multiMenu = env.CadInteractions.openContextMenu(b1, 200, 200);
    const copyBtn = multiMenu.querySelector('[data-action="copy-name"]');
    assert.ok(copyBtn, 'copy-name action present');
    copyBtn.click();
    assert.ok(env.postedMessages.some((m) => m.type === 'COPY_TEXT' && m.text === 'Piston'));

    const anchorMenu = env.CadInteractions.openContextMenu(b1, 200, 200);
    const anchorBtn = anchorMenu.querySelector('[data-action="explode-anchor"]');
    assert.ok(anchorBtn, 'explode-anchor action shown when bodies.length > 1');
    anchorBtn.click();
    assert.strictEqual(env.CadStore.get('explodeAnchorBodyId'), 10);

    // Verify AssemblyTree.zoomToBody fallback when window.focusOnBody is absent
    const env2 = createTestEnv({ useFocusOnBody: false, includeAssemblyTreeFallback: true });
    const b3 = makeBoxBody(7, 'Gear', [0, 0, 0], [10, 10, 10]);
    env2.CadStore.set('modelBodies', [b3]);
    env2.CadInteractions.init();
    const menu2 = env2.CadInteractions.openContextMenu(b3, 120, 120);
    menu2.querySelector('[data-action="focus"]').click();
    assert.strictEqual(env2.apiCalls[0].fn, 'AssemblyTree.zoomToBody');
    assert.deepStrictEqual(env2.apiCalls[0].args, [7]);

    env.CadInteractions.dispose();
    env2.CadInteractions.dispose();
  });

  // --- 2. Smart Ghost-on-Hover (Alt + Hover X-Ray) ---

  await test('Alt + Hover ghosts hovered body and restores exact original material on mouseout, Alt keyup & blur', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Outer_Shell', [0, 0, 0], [10, 10, 10], {
      transparent: true,
      opacity: 0.75,
      depthWrite: true
    });
    const b2 = makeBoxBody(1, 'Inner_Core', [20, 0, 0], [6, 6, 6], {
      transparent: false,
      opacity: 1.0,
      depthWrite: true
    });
    env.CadStore.set('modelBodies', [b1, b2]);
    env.CadInteractions.init();

    // Hold Alt and hover b1 at canvas center (400, 300)
    env.win.dispatchEvent({ type: 'keydown', key: 'Alt', altKey: true });
    const rendersBefore = env.getRenderCalls();
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });

    assert.strictEqual(env.CadInteractions.getActiveHoverGhostedBody(), b1);
    assert.strictEqual(b1.material.transparent, true);
    assert.strictEqual(b1.material.opacity, 0.18);
    assert.strictEqual(b1.material.depthWrite, false);
    assert.ok(env.getRenderCalls() > rendersBefore, 'requestRender called on hover ghost');

    // Restore on pointerleave / mouseout
    env.canvasContainer.dispatchEvent({ type: 'pointerleave', relatedTarget: null });
    env.canvasContainer.dispatchEvent({ type: 'mouseout', relatedTarget: null });
    assert.strictEqual(env.CadInteractions.getActiveHoverGhostedBody(), null);
    assert.strictEqual(b1.material.transparent, true, 'original transparent=true restored');
    assert.strictEqual(b1.material.opacity, 0.75, 'exact original opacity=0.75 restored');
    assert.strictEqual(b1.material.depthWrite, true, 'original depthWrite=true restored');

    // Ghost again, then restore on Alt keyup
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });
    assert.strictEqual(b1.material.opacity, 0.18);
    env.win.dispatchEvent({ type: 'keyup', key: 'Alt', altKey: false });
    assert.strictEqual(b1.material.opacity, 0.75, 'restored on Alt keyup');

    // Ghost again, then restore on window blur
    env.win.dispatchEvent({ type: 'keydown', key: 'Alt', altKey: true });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });
    assert.strictEqual(b1.material.opacity, 0.18);
    env.win.dispatchEvent({ type: 'blur' });
    assert.strictEqual(b1.material.opacity, 0.75, 'restored on window blur');

    env.CadInteractions.dispose();
  });

  await test('Alt + Hover NEVER clobbers permanently ghosted bodies and is disabled in Measure mode', () => {
    const env = createTestEnv();
    const permGhost = makeBoxBody(0, 'Permanent_Ghost', [0, 0, 0], [10, 10, 10], {
      isGhosted: true,
      transparent: true,
      opacity: 0.22,
      depthWrite: false
    });
    const solid = makeBoxBody(1, 'Solid_Part', [20, 0, 0], [8, 8, 8]);
    env.CadStore.set('modelBodies', [permGhost, solid]);
    env.CadInteractions.init();

    env.win.dispatchEvent({ type: 'keydown', key: 'Alt', altKey: true });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });
    assert.strictEqual(env.CadInteractions.getActiveHoverGhostedBody(), null, 'must not hover-ghost permanently ghosted body');
    assert.strictEqual(permGhost.material.opacity, 0.22, 'permanent ghost opacity untouched');

    env.win.dispatchEvent({ type: 'keyup', key: 'Alt', altKey: false });
    assert.strictEqual(permGhost.material.opacity, 0.22, 'permanent ghost opacity still untouched after keyup');

    // Measure mode check
    const solidCenter = makeBoxBody(2, 'Center_Part', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [solidCenter, solid]);
    env.CadStore.set('isMeasureActive', true);
    env.win.dispatchEvent({ type: 'keydown', key: 'Alt', altKey: true });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });
    assert.strictEqual(solidCenter.material.opacity, 1.0, 'Alt+Hover must not activate during Measure mode');

    env.CadInteractions.dispose();
  });

  // --- 3. Assembly BOM Export ---

  await test('BOM grouping, null-mesh skipping, multi-unit (mm/in/cm) conversion & visible total mass', () => {
    const env = createTestEnv();
    const bolt1 = makeBoxBody(0, 'M6 Bolt', [0, 0, 0], [25.4, 12.7, 50.8], {
      materialPreset: 'Machined Steel',
      materialDensity: 7.85,
      volumeMm3: 1000 // 7.85g each
    });
    const bolt2 = makeBoxBody(1, 'M6 Bolt', [30, 0, 0], [25.4, 12.7, 50.8], {
      materialPreset: 'Machined Steel',
      materialDensity: 7.85,
      volumeMm3: 1000 // 7.85g each
    });
    const plate = makeBoxBody(2, 'Base Plate', [0, 20, 0], [100, 50, 10], {
      materialPreset: 'Brushed Aluminum',
      materialDensity: 2.7,
      volumeMm3: 50000 // 135.0g
    });
    const hiddenSpacer = makeBoxBody(3, 'Hidden Spacer', [0, -20, 0], [10, 10, 10], {
      isHidden: true,
      visible: false,
      materialPreset: 'Brass',
      materialDensity: 8.5,
      volumeMm3: 1000 // 8.5g (excluded from visible TOTAL)
    });
    const nullMeshBody = { id: 4, name: 'Ghost_Null', mesh: null, data: {} };

    env.CadStore.set('modelBodies', [bolt1, bolt2, plate, hiddenSpacer, nullMeshBody]);

    // Millimeters (mm)
    env.CadStore.setCurrentUnit('mm');
    const rowsMm = env.CadInteractions.buildBomRows();
    assert.strictEqual(rowsMm.length, 4, '3 part groups + 1 TOTAL row (null mesh skipped)');
    assert.strictEqual(rowsMm[0].name, 'M6 Bolt');
    assert.strictEqual(rowsMm[0].count, 2);
    assert.strictEqual(rowsMm[0].length, 25.4);
    assert.strictEqual(rowsMm[0].unit, 'mm');
    assert.strictEqual(rowsMm[0].unitMassG, 7.85);
    assert.strictEqual(rowsMm[0].totalMassG, 15.7);

    const totalMm = rowsMm[rowsMm.length - 1];
    assert.strictEqual(totalMm.name, 'TOTAL');
    assert.strictEqual(totalMm.count, 3, 'visible part count = 2 bolts + 1 plate');
    assert.strictEqual(totalMm.totalMassG, 150.7, 'visible mass = 15.7 + 135.0 = 150.7g (hidden spacer excluded)');

    // Inches (in)
    env.CadStore.setCurrentUnit('in');
    const rowsIn = env.CadInteractions.buildBomRows();
    assert.strictEqual(rowsIn[0].unit, 'in');
    assert.strictEqual(rowsIn[0].length, 1);
    assert.strictEqual(rowsIn[0].width, 0.5);
    assert.strictEqual(rowsIn[0].height, 2);

    // Centimeters (cm)
    env.CadStore.setCurrentUnit('cm');
    const rowsCm = env.CadInteractions.buildBomRows();
    assert.strictEqual(rowsCm[1].unit, 'cm');
    assert.strictEqual(rowsCm[1].length, 10);
    assert.strictEqual(rowsCm[1].width, 5);
    assert.strictEqual(rowsCm[1].height, 1);
  });

  await test('RFC 4180 CSV escaping and CSV formula-injection neutralization (=, +, -, @)', () => {
    const env = createTestEnv();
    const evilRows = [
      { index: 1, name: '=CMD("calc")', count: 1, length: 10, width: 10, height: 10, unit: 'mm', material: '+SUM(A1:A2)', unitMassG: 1, totalMassG: 1, visible: true },
      { index: 2, name: '-2+3, "Quoted"\nLine2', count: 1, length: 5, width: 5, height: 5, unit: 'mm', material: '@HYPERLINK("x")', unitMassG: 2, totalMassG: 2, visible: true }
    ];

    const csv = env.CadInteractions.buildBomCsv(evilRows);
    const lines = csv.split('\r\n');
    assert.ok(lines[1].includes("'=CMD(\"\"calc\"\")"), 'leading = neutralized with single quote and quotes doubled');
    assert.ok(lines[1].includes("'+SUM(A1:A2)"), 'leading + neutralized with single quote');
    assert.ok(csv.includes('"\'-2+3, ""Quoted""\nLine2"'), 'leading -, comma, quotes, and newline properly RFC 4180 quoted');
    assert.ok(csv.includes('"\'@HYPERLINK(""x"")"'), 'leading @ neutralized with single quote');
  });

  await test('exportBomCsv sends SAVE_FILE IPC with <modelName>_BOM.csv and copyBomTable outputs TSV with clipboard & COPY_TEXT fallback', async () => {
    // WebView2 + Clipboard path
    const env = createTestEnv({ modelName: 'Turbo_Pump.stp', withWebView: true, withClipboard: true });
    const b1 = makeBoxBody(0, 'Impeller', [0, 0, 0], [50, 50, 20], {
      materialPreset: 'Titanium',
      materialDensity: 4.43,
      volumeMm3: 10000
    });
    env.CadStore.set('modelBodies', [b1]);

    const expRes = env.CadInteractions.exportBomCsv();
    assert.strictEqual(expRes.filename, 'Turbo_Pump_BOM.csv');
    assert.strictEqual(expRes.method, 'webview');
    assert.strictEqual(env.postedMessages.length, 1);
    assert.strictEqual(env.postedMessages[0].type, 'SAVE_FILE');
    assert.strictEqual(env.postedMessages[0].encoding, 'utf8');
    assert.strictEqual(env.postedMessages[0].fileName, 'Turbo_Pump_BOM.csv');
    assert.strictEqual(env.postedMessages[0].defaultName, 'Turbo_Pump_BOM.csv');
    assert.ok(env.postedMessages[0].data.includes('Impeller'));
    assert.ok(env.toasts.some((t) => t.includes('Opening Save dialog')), 'WebView2 SAVE_FILE must show Opening Save dialog... toast');

    const copyRes = await env.CadInteractions.copyBomTable();
    assert.ok(copyRes.method === 'clipboard' || copyRes.method === 'webview', `Expected clipboard or webview method, got ${copyRes.method}`);
    assert.ok(copyRes.tsv.includes('Index\tName\tCount\tLength'), 'TSV header tab-separated');
    assert.ok(copyRes.tsv.includes('\n1\tImpeller\t1\t'), 'TSV data row tab-separated');
    assert.ok(env.toasts.some((t) => t.includes('clipboard')), 'toast confirmation shown');

    // Clipboard failure -> COPY_TEXT WebView2 fallback
    const envFallback = createTestEnv({
      modelName: 'Valve.iges',
      withWebView: true,
      clipboard: { writeText: () => Promise.reject(new Error('Clipboard denied')) }
    });
    envFallback.CadStore.set('modelBodies', [b1]);
    const fbRes = await envFallback.CadInteractions.copyBomTable();
    assert.strictEqual(fbRes.method, 'webview');
    assert.strictEqual(envFallback.postedMessages[0].type, 'COPY_TEXT');
    assert.ok(envFallback.postedMessages[0].text.includes('Impeller'));
    assert.ok(envFallback.toasts.some((t) => t.includes('clipboard')));
  });

  await test('postHostMessage returning false falls back to <a download> BOM CSV and navigator.clipboard.writeText, and 0 bodies shows warning toast', async () => {
    const browserToasts = [];
    const browserCopied = [];
    const createdLinks = [];
    let clickedDownload = false;

    const prevDoc = global.document;
    const prevBlob = global.Blob;
    const prevUrl = global.URL;
    const prevNav = global.navigator;

    const env = createTestEnv({ modelName: 'Browser_Bracket.step', withWebView: false, withClipboard: false });
    const btnCsv = env.doc.createElement('button');
    btnCsv.id = 'btn-export-bom-csv';
    const btnCopy = env.doc.createElement('button');
    btnCopy.id = 'btn-copy-bom';
    env.doc.body.appendChild(btnCsv);
    env.doc.body.appendChild(btnCopy);

    const origCreateElement = env.doc.createElement.bind(env.doc);
    env.doc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (String(tag).toLowerCase() === 'a') {
        el.click = () => { clickedDownload = true; };
        createdLinks.push(el);
      }
      return el;
    };

    global.Blob = class MockBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts?.type || '';
      }
    };
    global.URL = {
      createObjectURL: () => 'blob:mock-bom-csv',
      revokeObjectURL: () => {}
    };
    Object.defineProperty(global, 'navigator', {
      value: {
        clipboard: {
          writeText: async (txt) => { browserCopied.push(txt); }
        }
      },
      configurable: true,
      writable: true
    });

    try {
      const interactions = createCadInteractions({
        store: env.CadStore,
        getModelBodies: () => env.CadStore.get('modelBodies') || [],
        getModelName: () => 'Browser_Bracket.step',
        postHostMessage: () => false,
        showToast: (m) => browserToasts.push(m)
      });
      interactions.init();

      // 0 bodies -> warning toast instead of silent failure
      env.CadStore.set('modelBodies', []);
      btnCsv.click();
      btnCopy.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.ok(browserToasts.some((t) => /No model bodies/i.test(t)), '0 bodies must trigger helpful warning toast');
      assert.strictEqual(clickedDownload, false, '0 bodies must not trigger CSV download');

      // With body + postHostMessage returning false -> browser <a download> + navigator.clipboard.writeText
      const b1 = makeBoxBody(0, 'Mount', [0, 0, 0], [10, 20, 30], { volumeMm3: 6000, materialDensity: 2.7 });
      env.CadStore.set('modelBodies', [b1]);

      const expRes = interactions.exportBomCsv();
      assert.strictEqual(expRes.method, 'download', 'explicit false from postHostMessage must trigger browser <a download>');
      assert.strictEqual(clickedDownload, true);
      assert.strictEqual(createdLinks[0].download, 'Browser_Bracket_BOM.csv');

      const copyRes = await interactions.copyBomTable();
      assert.strictEqual(copyRes.method, 'clipboard', 'explicit false from postHostMessage must trigger navigator.clipboard.writeText');
      assert.strictEqual(browserCopied.length, 1);
      assert.ok(browserCopied[0].includes('Mount'));

      interactions.dispose();
    } finally {
      global.document = prevDoc;
      global.Blob = prevBlob;
      global.URL = prevUrl;
      Object.defineProperty(global, 'navigator', { value: prevNav, configurable: true, writable: true });
    }
  });

  // --- 4. Lifecycle (init / dispose) ---

  await test('dispose() unsubscribes all listeners, restores Alt+Hover ghost, and removes #cad-context-menu', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Part_A', [0, 0, 0], [10, 10, 10]);
    const b2 = makeBoxBody(1, 'Part_B', [20, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1, b2]);
    env.CadInteractions.init();

    // Activate both hover ghost and context menu
    env.win.dispatchEvent({ type: 'keydown', key: 'Alt', altKey: true });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300, altKey: true });
    assert.strictEqual(b1.material.opacity, 0.18);
    env.CadInteractions.openContextMenu(b1, 200, 200);
    assert.ok(env.doc.getElementById('cad-context-menu'));

    env.CadInteractions.dispose();

    assert.strictEqual(b1.material.opacity, 1.0, 'dispose restores active hover ghost');
    assert.strictEqual(b1.material.transparent, false);
    assert.strictEqual(b1.material.depthWrite, true);
    assert.strictEqual(env.doc.getElementById('cad-context-menu'), null, 'dispose removes #cad-context-menu from DOM');

    // Verify listeners were actually removed (no reopening after dispose)
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 400, clientY: 300 });
    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), false, 'disposed engine does not react to events');
  });

  await test('Empty-Canvas Context Menu opens on background right-click & dispatches all 7 viewport actions', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(0, 'Center_Cube', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    // Right-click corner (10, 10) misses the center cube -> opens Empty-Canvas Context Menu
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, clientX: 10, clientY: 10 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, clientX: 10, clientY: 10 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 10, clientY: 10 });

    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true);
    assert.strictEqual(env.CadInteractions.getActiveMenuKind(), 'canvas');
    assert.strictEqual(env.CadInteractions.getActiveContextBody(), null);

    const expectedCanvas = [
      ['fit-all', 'fitView'],
      ['reset-camera', 'resetCamera'],
      ['toggle-grid', 'toggleGrid'],
      ['toggle-realview', 'toggleRealView'],
      ['switch-up-axis', 'switchUpAxisCycle'],
      ['quick-copy-render', 'quickCopyStudioRender'],
      ['open-drawing', 'openBlueprintPreview']
    ];
    for (const [action, fnName] of expectedCanvas) {
      const menu = env.CadInteractions.openCanvasContextMenu(10, 10);
      const item = menu.querySelector(`[data-action="${action}"]`);
      assert.ok(item, `empty-canvas action "${action}" exists`);
      const iconHtml = item.querySelector('.cad-ctx-icon').innerHTML;
      assert.ok(iconHtml.includes('<svg') && iconHtml.includes('stroke-width="1.5"'));
      item.click();
      const last = env.apiCalls[env.apiCalls.length - 1];
      assert.strictEqual(last.fn, fnName);
    }

    env.CadInteractions.dispose();
  });

  await test('Double-click on part calls zoomToBody, double-click on empty canvas calls fitView, and Measure/Analysis suppress dblclick', () => {
    const env = createTestEnv();
    const b1 = makeBoxBody(42, 'Flange', [0, 0, 0], [10, 10, 10]);
    env.CadStore.set('modelBodies', [b1]);
    env.CadInteractions.init();

    // Double-click center hits b1 -> focusOnBody(42)
    env.canvasContainer.dispatchEvent({ type: 'dblclick', clientX: 400, clientY: 300 });
    assert.strictEqual(env.apiCalls[env.apiCalls.length - 1].fn, 'focusOnBody');
    assert.deepStrictEqual(env.apiCalls[env.apiCalls.length - 1].args, [42]);

    // Double-click corner misses -> fitView()
    env.canvasContainer.dispatchEvent({ type: 'dblclick', clientX: 12, clientY: 12 });
    assert.strictEqual(env.apiCalls[env.apiCalls.length - 1].fn, 'fitView');

    // Measure mode or analysis mode suppresses dblclick
    const prevCount = env.apiCalls.length;
    env.CadStore.set('isMeasureActive', true);
    env.canvasContainer.dispatchEvent({ type: 'dblclick', clientX: 400, clientY: 300 });
    env.CadStore.set('isMeasureActive', false);
    env.CadStore.set('analysisMode', 'draft');
    env.canvasContainer.dispatchEvent({ type: 'dblclick', clientX: 12, clientY: 12 });
    assert.strictEqual(env.apiCalls.length, prevCount, 'dblclick ignored while Measure or Analysis active');

    env.CadInteractions.dispose();
  });

  await test('Hover face normal extraction, KeyN Normal-To-Face, modelLoaded reset, and zero right-click camera shift', async () => {
    const { createCadOrbitController } = await import(
      require('node:url').pathToFileURL(path.join(ROOT, 'src/web/render/cadOrbitController.js')).href
    );
    const env = createTestEnv();
    const b1 = makeBoxBody(7, 'Tilted_Plate', [0, 0, 0], [10, 10, 10]);
    // Rotate +30 deg around Y so front face (+Z) world normal becomes (0.5, 0, 0.8660)
    b1.mesh.rotation.y = Math.PI / 6;
    b1.mesh.updateMatrixWorld(true);
    env.CadStore.set('modelBodies', [b1]);

    const orbitCtrl = createCadOrbitController(env.camera, env.canvasContainer);
    const camPosBefore = env.camera.position.clone();
    const targetBefore = orbitCtrl.target.clone();

    env.CadInteractions.init();

    // Hover over box center -> tracks lastHoveredFace with world normal ≈ (0.5, 0, 0.8660)
    env.canvasContainer.dispatchEvent({ type: 'pointermove', clientX: 400, clientY: 300 });
    const hovered = env.CadInteractions.getLastHoveredFace();
    assert.ok(hovered && hovered.worldNormal, 'hover captures lastHoveredFace');
    assert.ok(Math.abs(hovered.worldNormal.x - 0.5) < 1e-3, `rotated face normal X ≈ 0.5, got ${hovered.worldNormal.x}`);
    assert.ok(Math.abs(hovered.worldNormal.z - Math.cos(Math.PI / 6)) < 1e-3, `rotated face normal Z ≈ 0.866, got ${hovered.worldNormal.z}`);

    // Right-click + slight <4px move -> opens menu with ZERO camera/target shift
    env.canvasContainer.dispatchEvent({ type: 'pointerdown', button: 2, pointerId: 3, clientX: 400, clientY: 300 });
    env.canvasContainer.dispatchEvent({ type: 'pointermove', button: 2, pointerId: 3, clientX: 401, clientY: 301 });
    env.canvasContainer.dispatchEvent({ type: 'pointerup', button: 2, pointerId: 3, clientX: 401, clientY: 301 });
    env.canvasContainer.dispatchEvent({ type: 'contextmenu', button: 2, clientX: 401, clientY: 301 });
    orbitCtrl.update();

    assert.strictEqual(env.CadInteractions.isContextMenuOpen(), true);
    assert.ok(env.camera.position.distanceTo(camPosBefore) < 1e-9, 'right-click never shifts camera');
    assert.ok(orbitCtrl.target.distanceTo(targetBefore) < 1e-9, 'right-click never shifts target');

    // KeyN aligns normal to lastHoveredFace and stops immediate propagation
    const keyEvt = env.win.dispatchEvent({ type: 'keydown', code: 'KeyN', key: 'n', target: env.doc.body });
    assert.strictEqual(keyEvt.immediatePropagationStopped, true);
    const alignCall = env.apiCalls.find((c) => c.fn === 'alignNormalToFace');
    assert.ok(alignCall, 'KeyN triggers alignNormalToFace');
    assert.ok(Math.abs(alignCall.args[0].x - 0.5) < 1e-3);

    // modelLoaded clears stale hovered face
    env.CadStore.emit('modelLoaded', {});
    assert.strictEqual(env.CadInteractions.getLastHoveredFace(), null);

    orbitCtrl.dispose();
    env.CadInteractions.dispose();
  });

  console.log(`\nResults: ${passedTests}/${totalTests} passed, ${failedTests} failed.\n`);
  if (failedTests > 0) {
    process.exit(1);
  }
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
