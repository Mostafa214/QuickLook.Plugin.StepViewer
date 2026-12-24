/**
 * QuickLook CAD Studio v4.5 - Task T03 Workbench Shell UI & Bespoke CAD Icons Suite
 * Verifies:
 *   1. cadIcons.js bespoke 29-icon technical SVG library (zero emojis, zero CDN, aria-hidden)
 *   2. Collapsible/resizable Inspector Drawer (320px..480px), edge handle & Tab/] hotkeys
 *   3. Multi-tool coexistence across Section, Measure, Explode + status dots + pill toggles
 *   4. View Controls popover, Scene overlays, Orbit/Up-Axis/Edge Style, Display Modes & RealView v3
 *   5. Hierarchical Esc, Camera Bookmarks (Shift+1..5 / Alt+1..5), Info Badge, Hints, Live Ctrl+K search
 *   6. Static CSP, Dark/Light tokens, zero emojis/em-dashes & full HTML ID wiring audit
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');

(async () => {
  const { createCadStore } = await import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', 'cadStore.js')).href);
  const { CAD_ICONS, CAD_ICON_NAMES, renderCadIcon } = await import(
    pathToFileURL(path.join(ROOT, 'src', 'web', 'ui', 'cadIcons.js')).href
  );
  const { createWorkbenchUI } = await import(
    pathToFileURL(path.join(ROOT, 'src', 'web', 'ui', 'workbenchUiEngine.js')).href
  );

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

  function createMockElement(id = '', tagName = 'DIV') {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const styleProps = new Map();
    const styleObj = {
      setProperty: (k, v) => styleProps.set(k, String(v)),
      getPropertyValue: (k) => styleProps.get(k) || ''
    };
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      type: tagName.toUpperCase() === 'INPUT' ? 'checkbox' : '',
      style: styleObj,
      dataset: {},
      value: '',
      textContent: '',
      innerText: '',
      innerHTML: '',
      checked: false,
      disabled: false,
      offsetWidth: 0,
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
      setAttribute: (k, v) => {
        attrs.set(k, String(v));
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = String(v);
        }
      },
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
        const eventObj = Object.assign({ target: el, preventDefault() {}, stopPropagation() {} }, evt);
        for (const fn of list.slice()) fn(eventObj);
      },
      click: () => el.dispatchEvent({ type: 'click', target: el }),
      focus: () => {},
      blur: () => {},
      scrollIntoView: () => {},
      contains: (node) => node === el || el.children.includes(node),
      querySelectorAll: () => [],
      querySelector: () => null,
      appendChild: (child) => {
        child.parentNode = el;
        el.children.push(child);
        return child;
      }
    };
    return el;
  }

  function installShellMockDom(extraIds = []) {
    const baseIds = [
      'info-badge', 'badge-format-pill', 'badge-filename', 'badge-sw-desc',
      'btn-reveal-file', 'btn-open-external', 'btn-collapse-badge',
      'badge-dim', 'dim-text', 'isolate-banner',
      'toolbar-dock', 'btn-reset', 'btn-view-iso', 'btn-view-top', 'btn-view-front', 'btn-view-right',
      'btn-edges', 'btn-wireframe', 'btn-realview', 'btn-autorotate',
      'btn-section', 'btn-explode', 'btn-measure', 'btn-props', 'btn-analysis', 'btn-snapshot', 'btn-tree', 'btn-blueprint-dock',
      'realview-studio-popover', 'realview-scene-badge', 'btn-realview-master-toggle',
      'btn-rv-scene-light', 'btn-rv-scene-dark', 'btn-rv-scene-showroom', 'btn-rv-scene-workshop', 'btn-rv-scene-cove',
      'rv-env-rot-slider', 'rv-env-rot-val', 'rv-floor-blur-slider', 'rv-floor-blur-val', 'rv-floor-refl-slider', 'rv-floor-refl-val',
      'chk-ssao-toggle', 'btn-ssao-toggle',
      'view-menu-wrap', 'btn-view-menu', 'view-controls-popover', 'btn-clean-hud', 'btn-exit-clean-hud',
      'chk-view-grid', 'chk-view-shadow', 'chk-view-origin', 'chk-view-bbox', 'chk-view-cube', 'chk-view-triad',
      'btn-input-mouse', 'btn-input-trackpad',
      'btn-orbit-free', 'btn-orbit-turntable',
      'btn-up-axis-auto', 'btn-up-axis-y', 'btn-up-axis-z', 'btn-up-axis-x', 'btn-up-axis-flip',
      'btn-edge-style-auto', 'btn-edge-style-dark', 'btn-edge-style-light', 'btn-edge-style-subtle',
      'btn-dm-shaded-edges', 'btn-dm-shaded', 'btn-dm-wireframe', 'btn-dm-hlr', 'btn-dm-matcap', 'btn-dm-zebra', 'btn-dm-xray-all',
      'view-matcap-row', 'btn-matcap-clay', 'btn-matcap-wax', 'btn-matcap-chrome', 'btn-matcap-ceramic',
      'view-zebra-row', 'zebra-freq-slider', 'zebra-freq-val', 'btn-zebra-horiz', 'btn-zebra-vert',
      'unit-selector-wrap', 'btn-units', 'unit-indicator', 'unit-menu-popover',
      'btn-theme-switch', 'theme-icon-sun', 'theme-icon-moon', 'theme-btn-label',
      'btn-bbox-hud', 'btn-cmd-palette', 'command-palette-modal', 'cmd-palette-input', 'cmd-palette-list',
      'viewcube-container', 'triad-container', 'vc-btn-home', 'vc-btn-persp', 'vc-btn-roll-ccw', 'vc-btn-roll-cw',
      'btn-drawer-edge-toggle', 'inspector-drawer', 'drawer-resize-handle', 'btn-close-drawer',
      'tree-panel', 'measure-card', 'section-panel', 'props-card', 'analysis-panel', 'snapshot-panel',
      'btn-measure-active-toggle', 'btn-section-active-toggle',
      'hints-bar', 'hints-bar-items', 'btn-toggle-hints',
      'blueprint-preview-modal', 'shortcuts-overlay-modal', 'btn-toggle-shortcuts', 'btn-close-shortcuts-modal',
      'hint-version-text', 'app-version-badge', 'explode-slider', 'explode-percent-label', 'btn-explode-toggle'
    ];
    const byId = new Map();
    for (const id of new Set([...baseIds, ...extraIds])) {
      const tag = id.startsWith('chk-') || id.endsWith('-input') || id.endsWith('-slider')
        ? 'INPUT'
        : id.startsWith('btn-') || id.startsWith('vc-btn-')
          ? 'BUTTON'
          : 'DIV';
      const el = createMockElement(id, tag);
      if (id.endsWith('-slider')) el.type = 'range';
      if (id === 'cmd-palette-input') el.type = 'text';
      byId.set(id, el);
    }

    // Build tabs & status dots cleanly inside inspector-drawer
    const drawer = byId.get('inspector-drawer');
    const tabDots = new Map();
    const tabButtons = [];
    const tabPanes = [];
    for (const tab of ['tree', 'measure', 'section', 'mass', 'analysis', 'export']) {
      const btn = createMockElement('', 'BUTTON');
      btn.setAttribute('data-tab', tab);
      btn.classList.add('drawer-tab');
      const dot = createMockElement('', 'SPAN');
      dot.classList.add('drawer-tab-dot');
      btn.appendChild(dot);
      tabDots.set(tab, dot);
      tabButtons.push(btn);

      const pane = createMockElement(`drawer-tab-${tab}`, 'DIV');
      pane.setAttribute('data-tab', tab);
      pane.classList.add('drawer-tab-content');
      byId.set(`drawer-tab-${tab}`, pane);
      tabPanes.push(pane);
    }
    drawer.querySelectorAll = (sel) => {
      if (sel === '.drawer-tab') return tabButtons;
      if (sel.includes('.drawer-tab-content')) return tabPanes;
      return [];
    };

    const storageMap = new Map();
    const winListeners = new Map();
    const docListeners = new Map();

    const selectorMap = {
      '[data-input-mode]': [byId.get('btn-input-mouse'), byId.get('btn-input-trackpad')],
      '[data-orbit-mode]': [byId.get('btn-orbit-free'), byId.get('btn-orbit-turntable')],
      '[data-up-axis]': [byId.get('btn-up-axis-auto'), byId.get('btn-up-axis-y'), byId.get('btn-up-axis-z'), byId.get('btn-up-axis-x')],
      '[data-edge-style]': [byId.get('btn-edge-style-auto'), byId.get('btn-edge-style-dark'), byId.get('btn-edge-style-light'), byId.get('btn-edge-style-subtle')],
      '[data-matcap-preset]': [byId.get('btn-matcap-clay'), byId.get('btn-matcap-wax'), byId.get('btn-matcap-chrome'), byId.get('btn-matcap-ceramic')],
      '[data-zebra-dir]': [byId.get('btn-zebra-horiz'), byId.get('btn-zebra-vert')],
      '.realview-scene-btn[data-realview-scene]': [
        byId.get('btn-rv-scene-light'), byId.get('btn-rv-scene-dark'),
        byId.get('btn-rv-scene-showroom'), byId.get('btn-rv-scene-workshop'), byId.get('btn-rv-scene-cove')
      ]
    };
    byId.get('btn-input-mouse').setAttribute('data-input-mode', 'mouse');
    byId.get('btn-input-trackpad').setAttribute('data-input-mode', 'trackpad');
    byId.get('btn-orbit-free').setAttribute('data-orbit-mode', 'free');
    byId.get('btn-orbit-turntable').setAttribute('data-orbit-mode', 'turntable');
    byId.get('btn-up-axis-auto').setAttribute('data-up-axis', 'auto');
    byId.get('btn-up-axis-y').setAttribute('data-up-axis', 'Y');
    byId.get('btn-up-axis-z').setAttribute('data-up-axis', 'Z');
    byId.get('btn-up-axis-x').setAttribute('data-up-axis', 'X');
    byId.get('btn-edge-style-auto').setAttribute('data-edge-style', 'auto');
    byId.get('btn-edge-style-dark').setAttribute('data-edge-style', 'dark');
    byId.get('btn-edge-style-light').setAttribute('data-edge-style', 'light');
    byId.get('btn-edge-style-subtle').setAttribute('data-edge-style', 'subtle');
    byId.get('btn-matcap-clay').setAttribute('data-matcap-preset', 'industrial_clay');
    byId.get('btn-matcap-wax').setAttribute('data-matcap-preset', 'red_wax');
    byId.get('btn-matcap-chrome').setAttribute('data-matcap-preset', 'chrome_inspect');
    byId.get('btn-matcap-ceramic').setAttribute('data-matcap-preset', 'studio_ceramic');
    byId.get('btn-zebra-horiz').setAttribute('data-zebra-dir', 'horizontal');
    byId.get('btn-zebra-vert').setAttribute('data-zebra-dir', 'vertical');
    byId.get('btn-rv-scene-light').setAttribute('data-realview-scene', 'sw_studio_light');
    byId.get('btn-rv-scene-dark').setAttribute('data-realview-scene', 'industrial_dark');
    byId.get('btn-rv-scene-showroom').setAttribute('data-realview-scene', 'showroom');
    byId.get('btn-rv-scene-workshop').setAttribute('data-realview-scene', 'warm_workshop');
    byId.get('btn-rv-scene-cove').setAttribute('data-realview-scene', 'white_cyclorama');

    const mockDoc = {
      documentElement: createMockElement('html', 'HTML'),
      body: createMockElement('body', 'BODY'),
      getElementById: (id) => byId.get(id) || null,
      querySelectorAll: (sel) => selectorMap[sel] || [],
      querySelector: (sel) => {
        const m = sel.match(/\.drawer-tab\[data-tab="([^"]+)"\]\s+\.drawer-tab-dot/);
        return m ? (tabDots.get(m[1]) || null) : null;
      },
      createElement: (tag) => createMockElement('', tag),
      addEventListener: (t, fn) => {
        if (!docListeners.has(t)) docListeners.set(t, []);
        docListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        const l = docListeners.get(t);
        if (l) {
          const i = l.indexOf(fn);
          if (i >= 0) l.splice(i, 1);
        }
      }
    };
    const mockWin = {
      chrome: { webview: { addEventListener() {} } },
      addEventListener: (t, fn) => {
        if (!winListeners.has(t)) winListeners.set(t, []);
        winListeners.get(t).push(fn);
      },
      removeEventListener: (t, fn) => {
        const l = winListeners.get(t);
        if (l) {
          const i = l.indexOf(fn);
          if (i >= 0) l.splice(i, 1);
        }
      },
      dispatchKeyDown: (evt) => {
        const list = winListeners.get('keydown') || [];
        const full = Object.assign({ preventDefault() {}, stopPropagation() {} }, evt);
        for (const fn of list.slice()) fn(full);
      },
      dispatchPointerMove: (evt) => {
        const list = winListeners.get('pointermove') || [];
        for (const fn of list.slice()) fn(evt);
      },
      dispatchPointerUp: (evt) => {
        const list = winListeners.get('pointerup') || [];
        for (const fn of list.slice()) fn(evt);
      }
    };
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    };

    const prevDoc = global.document;
    const prevWin = global.window;
    const prevStorage = global.localStorage;
    global.document = mockDoc;
    global.window = mockWin;
    global.localStorage = mockStorage;

    return {
      byId,
      tabDots,
      storageMap,
      mockDoc,
      mockWin,
      restore() {
        global.document = prevDoc;
        global.window = prevWin;
        global.localStorage = prevStorage;
      }
    };
  }

  console.log('=== QuickLook CAD Studio v4.5 T03 Workbench Shell UI Tests ===');

  // -------------------------------------------------------------------------
  // Test 1: cadIcons.js bespoke 29-icon library
  // -------------------------------------------------------------------------
  await runTest('1. cadIcons.js exports all 29 technical CAD SVGs with aria-hidden and zero emojis', () => {
    const requiredIcons = [
      'part', 'assembly', 'subassembly', 'solidBody', 'surfaceBody', 'sketch',
      'extrudeBoss', 'extrudeCut', 'revolve', 'sweep', 'loft', 'fillet', 'chamfer',
      'holeWizard', 'shell', 'pattern', 'mirror', 'rib', 'draft', 'plane', 'origin',
      'mateCoincident', 'mateConcentric', 'mateDistance', 'config', 'suppressed',
      'folder', 'holeFeature', 'cylinderFeature'
    ];
    assert.equal(requiredIcons.length, 29);
    assert.ok(Array.isArray(CAD_ICON_NAMES));

    const emojiRegex = /[\u{1F000}-\u{1FAFF}]/u;
    for (const name of requiredIcons) {
      assert.ok(CAD_ICONS[name], `Missing CAD_ICONS.${name}`);
      const svg = renderCadIcon(name, { size: 16, className: 'test-cad-icon' });
      assert.ok(svg.startsWith('<svg '), `${name} must render <svg> root`);
      assert.ok(svg.includes('aria-hidden="true"'), `${name} must enforce aria-hidden="true"`);
      assert.ok(svg.includes('width="16"') && svg.includes('height="16"'), `${name} must honor size=16`);
      assert.ok(svg.includes('--token-'), `${name} must use theme-calibrated CSS color tokens`);
      assert.equal(emojiRegex.test(svg), false, `${name} must contain zero emojis`);
      assert.equal(/https?:\/\//i.test(svg), false, `${name} must contain zero external URLs`);
    }

    const fallbackSvg = renderCadIcon('unknown_custom_node');
    assert.ok(fallbackSvg.startsWith('<svg ') && fallbackSvg.includes('aria-hidden="true"'));
  });

  // -------------------------------------------------------------------------
  // Test 2: Drawer edge toggle, Tab/] hotkeys & 320..480 drag resize + persistence
  // -------------------------------------------------------------------------
  await runTest('2. Collapsible/resizable drawer (#btn-drawer-edge-toggle, Tab/], #drawer-resize-handle 320..480px)', () => {
    const dom = installShellMockDom();
    try {
      const store = createCadStore();
      const insetLog = [];
      const ui = createWorkbenchUI({
        store,
        cameraFraming: { setActiveViewportInset: (px, imm) => insetLog.push({ px, imm }) }
      });
      ui.init();

      const edgeBtn = dom.byId.get('btn-drawer-edge-toggle');
      assert.equal(ui.isDrawerOpen(), false);
      assert.equal(edgeBtn.getAttribute('aria-expanded'), 'false');

      edgeBtn.click();
      assert.equal(ui.isDrawerOpen(), true);
      assert.equal(edgeBtn.getAttribute('aria-expanded'), 'true');
      assert.equal(insetLog[insetLog.length - 1].px, 360);

      // Tab key toggles drawer closed when focus is on body / non-input
      dom.mockWin.dispatchKeyDown({ key: 'Tab', code: 'Tab', target: dom.mockDoc.body });
      assert.equal(ui.isDrawerOpen(), false);

      // Tab key MUST NOT toggle drawer when focused inside a text input or button
      const textInput = dom.byId.get('cmd-palette-input');
      dom.mockWin.dispatchKeyDown({ key: 'Tab', code: 'Tab', target: textInput });
      assert.equal(ui.isDrawerOpen(), false);
      dom.mockWin.dispatchKeyDown({ key: 'Tab', code: 'Tab', target: edgeBtn });
      assert.equal(ui.isDrawerOpen(), false);

      // ']' hotkey toggles drawer open
      dom.mockWin.dispatchKeyDown({ key: ']', code: 'BracketRight', target: dom.mockDoc.body });
      assert.equal(ui.isDrawerOpen(), true);

      // Drag resize handle left by 60px (360 -> 420) and clamp at limits
      const handle = dom.byId.get('drawer-resize-handle');
      handle.dispatchEvent({ type: 'pointerdown', clientX: 700 });
      dom.mockWin.dispatchPointerMove({ clientX: 640 });
      assert.equal(ui.getDrawerWidthPx(), 420);
      assert.equal(dom.mockDoc.documentElement.style.getPropertyValue('--token-drawer-width'), '420px');
      assert.equal(insetLog[insetLog.length - 1].px, 420);

      dom.mockWin.dispatchPointerMove({ clientX: 400 }); // +300 => clamps to 480
      assert.equal(ui.getDrawerWidthPx(), 480);
      dom.mockWin.dispatchPointerMove({ clientX: 950 }); // clamps to 320
      assert.equal(ui.getDrawerWidthPx(), 320);

      // Set back to 410 and release to persist
      dom.mockWin.dispatchPointerMove({ clientX: 650 });
      dom.mockWin.dispatchPointerUp({ clientX: 650 });
      assert.equal(ui.getDrawerWidthPx(), 410);

      // Verify persistence in a fresh workbench instance
      ui.dispose();
      const ui2 = createWorkbenchUI({ store: createCadStore() });
      ui2.init();
      assert.equal(ui2.getDrawerWidthPx(), 410);
      ui2.dispose();
    } finally {
      dom.restore();
    }
  });

  // -------------------------------------------------------------------------
  // Test 3: Multi-Tool Coexistence (Section + Measure + Explode) & Status Dots
  // -------------------------------------------------------------------------
  await runTest('3. Multi-tool coexistence preserves Section, Measure & Explode across tabs & drawer close', () => {
    const dom = installShellMockDom();
    try {
      const store = createCadStore();
      const ui = createWorkbenchUI({
        store,
        sectionEngine: {
          toggleSectionView: (v) => {
            const next = typeof v === 'boolean' ? v : !store.get('isSectionActive');
            store.set('isSectionActive', next);
            return next;
          }
        },
        measureEngine: {
          toggleMeasureMode: (v) => {
            const next = typeof v === 'boolean' ? v : !store.get('isMeasureActive');
            store.set('isMeasureActive', next);
            return next;
          },
          getPinnedMeasurements: () => [{ id: 1, text: '12.50 mm' }]
        }
      });
      ui.init();

      ui.openDrawer('section');
      assert.equal(store.get('isSectionActive'), false, 'Manual activation: browsing Section tab does not auto-enable');
      dom.byId.get('btn-section-active-toggle').click();
      assert.equal(store.get('isSectionActive'), true);
      assert.equal(dom.byId.get('btn-section-active-toggle').textContent, 'Section: ON');
      assert.equal(dom.tabDots.get('section').classList.contains('tool-active'), true);

      // Switch to Measure -> Section MUST remain active! Measure requires explicit toggle ON
      ui.switchDrawerTab('measure');
      assert.equal(store.get('isSectionActive'), true, 'Section must stay ON when switching to Measure');
      assert.equal(store.get('isMeasureActive'), false, 'Manual activation: browsing Measure tab does not auto-enable');
      dom.byId.get('btn-measure-active-toggle').click();
      assert.equal(store.get('isMeasureActive'), true, 'Measure must turn ON cleanly');
      assert.equal(dom.tabDots.get('section').classList.contains('tool-active'), true);
      assert.equal(dom.tabDots.get('measure').classList.contains('tool-active'), true);

      // Switch to Capture & close drawer -> BOTH Section and Measure MUST remain active!
      ui.switchDrawerTab('export');
      assert.equal(store.get('isSectionActive'), true);
      assert.equal(store.get('isMeasureActive'), true);

      ui.closeDrawer();
      assert.equal(store.get('isSectionActive'), true, 'Closing drawer must keep Section active');
      assert.equal(store.get('isMeasureActive'), true, 'Closing drawer must keep Measure active');

      // Explicit toggle pill disables Measure while keeping #measure-card visible inside Measure tab
      ui.openDrawer('measure');
      dom.byId.get('btn-measure-active-toggle').click();
      assert.equal(store.get('isMeasureActive'), false);
      assert.equal(dom.byId.get('btn-measure-active-toggle').textContent, 'Measure: OFF');
      assert.equal(dom.byId.get('measure-card').style.display, 'flex');
      assert.equal(store.get('isSectionActive'), true, 'Section still active');

      // Explode progress lights Tree tab dot
      store.set('currentExplodePercent', 50);
      assert.equal(dom.tabDots.get('tree').classList.contains('tool-active'), true);

      // Explicit Section pill disables Section
      dom.byId.get('btn-section-active-toggle').click();
      assert.equal(store.get('isSectionActive'), false);
      assert.equal(dom.byId.get('btn-section-active-toggle').textContent, 'Section: OFF');
      ui.dispose();
    } finally {
      dom.restore();
    }
  });

  // -------------------------------------------------------------------------
  // Test 4: View Popover, Grid [G], Clean HUD [H], Drawing [D], Normal To [N], RealView v3
  // -------------------------------------------------------------------------
  await runTest('4. View Popover toggles, G/H/D/N hotkeys, Display modes, RealView 5 scenes & sliders', () => {
    const dom = installShellMockDom();
    try {
      const store = createCadStore();
      const calls = {
        grid: [],
        orbit: [],
        upAxis: [],
        edgeStyle: [],
        matcap: [],
        zebra: [],
        rvScene: [],
        envRot: [],
        floorBlur: [],
        floorRefl: [],
        blueprint: 0,
        normalTo: 0,
        displayMode: []
      };
      const ui = createWorkbenchUI({
        store,
        setGridVisible: (v) => calls.grid.push(v),
        setOrbitMode: (m) => calls.orbit.push(m),
        setUpAxisMode: (a) => calls.upAxis.push(a),
        setEdgeStyle: (s) => calls.edgeStyle.push(s),
        setMatcapPreset: (p) => calls.matcap.push(p),
        setZebraOptions: (o) => calls.zebra.push(o),
        displayModes: { setDisplayMode: (m) => { calls.displayMode.push(m); store.set('displayMode', m); return m; } },
        realView: {
          setRealViewScene: (id) => { calls.rvScene.push(id); return id; },
          setEnvRotation: (d) => calls.envRot.push(d),
          setFloorBlur: (b) => calls.floorBlur.push(b),
          setFloorReflectivity: (r) => calls.floorRefl.push(r)
        },
        blueprintEngine: { openBlueprintPreview: () => { calls.blueprint++; } },
        cameraFraming: {
          alignNormalToFace: () => { calls.normalTo++; },
          setActiveViewportInset: () => {}
        },
        getCamera: () => ({ position: { clone: () => ({ sub: () => ({ lengthSq: () => 1, normalize() {}, x: 0, y: 0, z: 1 }) }) } }),
        getControls: () => ({ target: { clone: () => ({ x: 0, y: 0, z: 0 }) } })
      });
      ui.init();

      // G toggles gridVisible
      assert.equal(store.get('gridVisible'), true);
      dom.mockWin.dispatchKeyDown({ key: 'g', code: 'KeyG', target: dom.mockDoc.body });
      assert.equal(store.get('gridVisible'), false);
      assert.equal(dom.byId.get('chk-view-grid').checked, false);
      assert.equal(calls.grid[calls.grid.length - 1], false);

      // H toggles Clean HUD + #btn-exit-clean-hud; clicking exit restores
      dom.mockWin.dispatchKeyDown({ key: 'h', code: 'KeyH', target: dom.mockDoc.body });
      assert.equal(ui.isCleanHudMode(), true);
      assert.equal(dom.mockDoc.body.classList.contains('clean-hud'), true);
      assert.equal(dom.byId.get('btn-exit-clean-hud').style.display, 'inline-flex');
      dom.byId.get('btn-exit-clean-hud').click();
      assert.equal(ui.isCleanHudMode(), false);

      // D & N hotkeys
      dom.mockWin.dispatchKeyDown({ key: 'd', code: 'KeyD', target: dom.mockDoc.body });
      assert.equal(calls.blueprint, 1);
      dom.mockWin.dispatchKeyDown({ key: 'n', code: 'KeyN', target: dom.mockDoc.body });
      assert.equal(calls.normalTo, 1);

      // View popover controls: Orbit Mode, Up-Axis, Edge Style, Display Modes, Matcap, Zebra
      dom.byId.get('btn-orbit-turntable').click();
      assert.equal(calls.orbit[calls.orbit.length - 1], 'turntable');
      assert.equal(store.get('orbitMode'), 'turntable');

      dom.byId.get('btn-up-axis-z').click();
      assert.equal(calls.upAxis[calls.upAxis.length - 1], 'Z');

      dom.byId.get('btn-edge-style-light').click();
      assert.equal(calls.edgeStyle[calls.edgeStyle.length - 1], 'light');

      dom.byId.get('btn-dm-xray-all').click();
      assert.equal(calls.displayMode[calls.displayMode.length - 1], 'xray_all');

      dom.byId.get('btn-matcap-wax').click();
      assert.equal(calls.matcap[calls.matcap.length - 1], 'red_wax');
      assert.equal(store.get('displayMode'), 'matcap');

      const zSlider = dom.byId.get('zebra-freq-slider');
      zSlider.value = '34';
      zSlider.dispatchEvent({ type: 'input' });
      dom.byId.get('btn-zebra-vert').click();
      assert.deepEqual(calls.zebra[calls.zebra.length - 1], { frequency: 34, direction: 'vertical' });

      // RealView v3 5 presets + sliders
      dom.byId.get('btn-rv-scene-workshop').click();
      assert.equal(calls.rvScene[calls.rvScene.length - 1], 'warm_workshop');
      dom.byId.get('btn-rv-scene-cove').click();
      assert.equal(calls.rvScene[calls.rvScene.length - 1], 'white_cyclorama');

      const rotSlider = dom.byId.get('rv-env-rot-slider');
      rotSlider.value = '135';
      rotSlider.dispatchEvent({ type: 'input' });
      assert.equal(dom.byId.get('rv-env-rot-val').textContent, '135°');
      assert.equal(calls.envRot[calls.envRot.length - 1], 135);

      const blurSlider = dom.byId.get('rv-floor-blur-slider');
      blurSlider.value = '0.6';
      blurSlider.dispatchEvent({ type: 'input' });
      assert.equal(dom.byId.get('rv-floor-blur-val').textContent, '60%');
      assert.equal(calls.floorBlur[calls.floorBlur.length - 1], 0.6);

      const reflSlider = dom.byId.get('rv-floor-refl-slider');
      reflSlider.value = '0.75';
      reflSlider.dispatchEvent({ type: 'input' });
      assert.equal(dom.byId.get('rv-floor-refl-val').textContent, '75%');
      assert.equal(calls.floorRefl[calls.floorRefl.length - 1], 0.75);

      // Preferences round-trip through localStorage
      ui.dispose();
      const uiReloaded = createWorkbenchUI({ store: createCadStore() });
      uiReloaded.init();
      assert.equal(dom.byId.get('chk-view-grid').checked, false);
      assert.equal(dom.byId.get('rv-env-rot-val').textContent, '135°');
      assert.equal(dom.byId.get('rv-floor-blur-val').textContent, '60%');
      assert.equal(dom.byId.get('rv-floor-refl-val').textContent, '75%');
      assert.equal(dom.byId.get('realview-scene-badge').textContent, 'White Cove');
      uiReloaded.dispose();
    } finally {
      dom.restore();
    }
  });

  // -------------------------------------------------------------------------
  // Test 5: Esc Precedence, Bookmarks, Badge, Hints & Live Ctrl+K Body Search
  // -------------------------------------------------------------------------
  await runTest('5. Esc closes view-popover & clean-hud first; Ctrl+K searches bodies; badge & hints work', () => {
    const dom = installShellMockDom();
    try {
      const store = createCadStore();
      const focusedBodies = [];
      const savedSlots = [];
      const recalledSlots = [];
      const ipcMsgs = [];

      const ui = createWorkbenchUI({
        store,
        getModelName: () => 'Pump_Housing.SLDASM',
        getModelBodies: () => [
          { id: 1, name: 'Housing_Top' },
          { id: 2, name: 'Impeller_Blade' },
          { id: 3, name: 'Drive_Shaft' }
        ],
        assemblyTree: { selectAndFocusBody: (id) => focusedBodies.push(id) },
        cameraFraming: {
          saveCameraBookmark: (slot) => savedSlots.push(slot),
          recallCameraBookmark: (slot) => { recalledSlots.push(slot); return true; },
          setActiveViewportInset: () => {}
        },
        postHostMessage: (m) => { ipcMsgs.push(m); return true; }
      });
      ui.init();

      // View popover + Clean HUD + Drawer precedence on Esc
      ui.openDrawer('tree');
      ui.toggleCleanHudMode(true, { silent: true });
      ui.setViewPopoverOpen(true);

      assert.equal(ui.handleEscapeKey(), 'view-popover');
      assert.equal(ui.handleEscapeKey(), 'clean-hud');
      assert.equal(ui.handleEscapeKey(), 'drawer');
      assert.equal(ui.handleEscapeKey(), 'REQUEST_CLOSE_PREVIEW');

      // Bookmarks Shift+3 save & Alt+3 recall
      dom.mockWin.dispatchKeyDown({ key: '#', code: 'Digit3', shiftKey: true, target: dom.mockDoc.body });
      dom.mockWin.dispatchKeyDown({ key: '3', code: 'Digit3', altKey: true, target: dom.mockDoc.body });
      assert.deepEqual(savedSlots, [3]);
      assert.deepEqual(recalledSlots, [3]);

      // Badge actions & collapse
      dom.byId.get('badge-filename').textContent = 'Pump_Housing.SLDASM';
      dom.byId.get('badge-filename').click();
      dom.byId.get('btn-reveal-file').click();
      dom.byId.get('btn-open-external').click();
      assert.ok(ipcMsgs.some((m) => m.type === 'COPY_TEXT' && m.text === 'Pump_Housing.SLDASM'));
      assert.ok(ipcMsgs.some((m) => m.type === 'REVEAL_FILE'));
      assert.ok(ipcMsgs.some((m) => m.type === 'OPEN_EXTERNAL'));

      dom.byId.get('btn-collapse-badge').click();
      assert.equal(dom.byId.get('info-badge').classList.contains('collapsed'), true);

      // Hints bar collapse persists
      dom.byId.get('btn-toggle-hints').click();
      assert.equal(dom.byId.get('hints-bar').classList.contains('hints-collapsed'), true);
      assert.equal(ui.isHintsExpanded(), false);

      // Ctrl+K Command Palette includes live body search results
      ui.openCommandPalette();
      const input = dom.byId.get('cmd-palette-input');
      input.value = 'Impeller';
      input.dispatchEvent({ type: 'input' });
      const listChildren = dom.byId.get('cmd-palette-list').children;
      const bodyBtn = listChildren.find((c) => c.getAttribute?.('data-cmd-id') === 'body-2');
      assert.ok(bodyBtn, 'Command palette must surface matching loaded body Impeller_Blade');
      bodyBtn.click();
      assert.deepEqual(focusedBodies, [2]);
      ui.dispose();
    } finally {
      dom.restore();
    }
  });

  // -------------------------------------------------------------------------
  // Test 6: Static CSP, Theme Tokens, Zero Emojis/Em-Dashes & Full HTML ID Wiring
  // -------------------------------------------------------------------------
  await runTest('6. Static CSP, Dark/Light CAD tokens, zero emojis/em-dashes & zero dead HTML IDs', () => {
    const html = fs.readFileSync(path.join(ROOT, 'Assets', 'viewer.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'Assets', 'css', 'viewer.css'), 'utf8');
    const iconsJs = fs.readFileSync(path.join(ROOT, 'src', 'web', 'ui', 'cadIcons.js'), 'utf8');
    const uiJs = fs.readFileSync(path.join(ROOT, 'src', 'web', 'ui', 'workbenchUiEngine.js'), 'utf8');

    // Zero emojis & zero em dashes across all T03 artifacts
    const emojiRe = /[\u{1F000}-\u{1FAFF}]/u;
    for (const [label, content] of [['viewer.html', html], ['viewer.css', css], ['cadIcons.js', iconsJs], ['workbenchUiEngine.js', uiJs]]) {
      assert.equal(content.includes('\u2014'), false, `${label} must contain zero em dashes (—)`);
      assert.equal(emojiRe.test(content), false, `${label} must contain zero emojis`);
      assert.equal(content.includes('#38bdf8'), false, `${label} must not reference legacy #38bdf8`);
    }

    // Strict CSP & no inline scripts/handlers in viewer.html
    assert.ok(html.includes('Content-Security-Policy'), 'viewer.html must include CSP meta');
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'viewer.html must contain zero inline event handlers');
    const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => m[2].trim().length > 0);
    assert.equal(inlineScripts.length, 0, 'viewer.html must contain zero inline scripts');

    // Removed 3 duplicate inner close buttons
    assert.equal(html.includes('id="btn-close-tree"'), false);
    assert.equal(html.includes('id="btn-close-props"'), false);
    assert.equal(html.includes('id="btn-close-snapshot"'), false);

    // CAD color tokens defined in both Dark and Light themes
    for (const tok of ['--token-cad-body', '--token-cad-feature', '--token-cad-sketch', '--token-cad-plane', '--token-cad-mate']) {
      assert.ok(css.includes(tok), `viewer.css must define ${tok}`);
    }
    assert.ok(css.includes('prefers-reduced-motion: reduce'), 'viewer.css must respect reduced motion');

    // Hints updated cleanly (Left: Pan, Right: Menu)
    assert.ok(html.includes('Left: Pan') && html.includes('Right: Menu'));

    // Every <button|input|select id="..."> in viewer.html must appear in src/web/ (or be in known class-delegated sets)
    const srcCorpus = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) srcCorpus.push(fs.readFileSync(full, 'utf8'));
      }
    };
    walk(path.join(ROOT, 'src', 'web'));
    const allSrc = srcCorpus.join('\n');
    const EXCLUDED_IDS = new Set(['snap-tb-badge']);
    const CLASS_DELEGATED_SELECTORS = [
      'snap-tb-btn', 'snap-mode-btn', 'snap-res-btn', 'snap-aspect-btn',
      'snap-format-btn', 'snap-angle-btn', 'sec-dual-axis-btn',
      'explode-mode-btn', 'model-export-btn', 'realview-scene-btn', 'btn-preset-infill'
    ];
    for (const m of html.matchAll(/<(button|input|select)\b([^>]*)>/gi)) {
      const attrs = m[2] || '';
      const idMatch = attrs.match(/\bid="([^"]+)"/i);
      if (!idMatch) continue;
      const id = idMatch[1];
      if (EXCLUDED_IDS.has(id) || allSrc.includes(id)) continue;
      const clsMatch = attrs.match(/\bclass="([^"]+)"/i);
      const classes = clsMatch ? clsMatch[1].split(/\s+/) : [];
      const wiredByClass = classes.some((c) => CLASS_DELEGATED_SELECTORS.includes(c) && allSrc.includes(`.${c}`));
      assert.ok(wiredByClass, `HTML interactive control #${id} must be wired in src/web/`);
    }
  });

  console.log(`\nT03 Workbench Shell UI Tests Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
})();
