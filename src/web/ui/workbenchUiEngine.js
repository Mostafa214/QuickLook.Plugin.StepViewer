/**
 * QuickLook CAD Studio v4 - Unified Workbench UI, Toolbar, Command Palette,
 * Hierarchical Esc & Host IPC Engine (ES module, Three.js 0.187.0)
 *
 * Wave 3 upgrades:
 * - P0 #1: Restores all 8 toolbar buttons & hotkeys (1-4, E, W, R, F, Auto-Rotate) via initToolbarControls().
 * - P0 #1: Surfaces pro tools (3-Point Angle, Partial Arc Radius, 3D Bounding Envelope, Axial X/Y/Z Explode,
 *          Secondary Section Plane Offset/Flip, categorized '?' Shortcuts Overlay).
 * - P0 #2: Clean 3D model export through injected exportCadModel(modelGroup, format, fileName).
 * - P0 #5: No duplicate setDisplayMode() — delegates exclusively to displayModes.js.
 * - P0 #5: All HUD bbox & unit formatting routed through cadStore (convertFromMm, getUnitMeta, formatLength).
 * - Q3:    Hierarchical Esc (Context Menu -> Popovers -> Modals -> Command Palette -> Drawer -> Tools -> REQUEST_CLOSE_PREVIEW)
 *          plus immediate Space close when no text input is focused, and clean _isInputFocused clearing.
 * - Theme toggle preserves RealView gradient backdrop when RealView is active.
 */

import * as THREE from 'three';
import {
  APP_CURRENT_VERSION,
  SUPPORTED_UNITS,
  cadStore,
  convertFromMm,
  formatLength,
  getUnitMeta
} from '../core/cadStore.js';

const PREFS_KEY = 'quicklook_cad_prefs_v1';
const LEGACY_THEME_KEY = 'quicklook_stp_theme';

const REALVIEW_SCENE_LABELS = Object.freeze({
  sw_studio_light: '3-Point Light',
  industrial_dark: 'Dark Studio',
  showroom: 'Showroom'
});

const DISPLAY_MODE_LABELS = Object.freeze({
  shaded_edges: 'Shaded + B-Rep Edges',
  shaded: 'Shaded (No Edges)',
  wireframe: 'Wireframe Mesh',
  hlr: 'Hidden Line Removed (HLR)',
  matcap: 'Matcap Studio Clay',
  zebra: 'Zebra Continuity Stripes'
});

const MAP_TOOL_TO_TAB = Object.freeze({
  'btn-tree': 'tree',
  'btn-measure': 'measure',
  'btn-section': 'section',
  'btn-props': 'mass',
  'btn-analysis': 'analysis',
  'btn-snapshot': 'export'
});

const MAP_TAB_TO_TOOL = Object.freeze({
  tree: 'btn-tree',
  measure: 'btn-measure',
  section: 'btn-section',
  mass: 'btn-props',
  analysis: 'btn-analysis',
  export: 'btn-snapshot'
});

/**
 * Create the v4 Workbench UI engine with dependency injection (no static ../tools/* imports).
 * @param {Record<string, any>} [deps]
 */
export function createWorkbenchUI(deps = {}) {
  const store = deps.store || cadStore;

  /** @type {'dark'|'light'} */
  let activeTheme = 'dark';
  let isDrawerOpen = false;
  let activeTab = 'tree';
  let isBoundingBoxActive = false;
  /** @type {THREE.Group | null} */
  let bboxHelperGroup = null;
  let isApplyingSavedPrefs = false;
  let isCmdPaletteOpen = false;
  let isShortcutsModalOpen = false;
  let cmdPaletteSelectedIndex = 0;
  /** @type {Array<{id:string,category:string,label:string,shortcut:string,action:Function}>} */
  let filteredCommands = [];
  let isSectionTiltSnap15 = false;
  let _isInputFocused = false;
  let cadStoreSubscriptionsBound = false;
  let hostListenersBound = false;
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  // =========================================================================
  // Dependency Resolvers
  // =========================================================================
  function toast(/** @type {string} */ msg) {
    if (typeof deps.showToast === 'function') {
      deps.showToast(msg);
    } else if (typeof window !== 'undefined' && typeof (/** @type {any} */ (window)).showToast === 'function') {
      (/** @type {any} */ (window)).showToast(msg);
    }
  }

  function reqRender(frames = 2) {
    if (typeof deps.requestRender === 'function') {
      deps.requestRender(frames);
    } else {
      store.emit('renderRequested', { reason: 'workbenchUI', frames });
    }
  }

  /** @param {Record<string, any>} payload */
  function postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      deps.postHostMessage(payload);
      return true;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
      return true;
    }
    return false;
  }

  function getScene() {
    return (typeof deps.getScene === 'function' ? deps.getScene() : null) || store.get('scene') || null;
  }

  function getGridHelper() {
    return (typeof deps.getGridHelper === 'function' ? deps.getGridHelper() : null) || store.get('gridHelper') || null;
  }

  function getModelGroup() {
    return (typeof deps.getModelGroup === 'function' ? deps.getModelGroup() : null) || store.get('modelGroup') || null;
  }

  function getModelBodies() {
    const list = (typeof deps.getModelBodies === 'function' ? deps.getModelBodies() : null) || store.get('modelBodies');
    return Array.isArray(list) ? list : [];
  }

  function getCameraFraming() {
    return deps.cameraFraming || null;
  }

  function getDisplayModes() {
    return deps.displayModes || null;
  }

  function getRealView() {
    return deps.realView || null;
  }

  function getSsao() {
    return deps.ssao || null;
  }

  function getSectionEngine() {
    return deps.sectionEngine || null;
  }

  function getExplodedView() {
    return deps.explodedView || null;
  }

  function getMeasureEngine() {
    return deps.measureEngine || null;
  }

  function getCadAnalysis() {
    return deps.cadAnalysis || null;
  }

  function getBlueprintEngine() {
    return deps.blueprintEngine || null;
  }

  function getCaptureStudio() {
    return deps.captureStudio || null;
  }

  function getCadInteractions() {
    return deps.cadInteractions || null;
  }

  function getAssemblyTree() {
    return deps.assemblyTree || null;
  }

  function getAppearancePopover() {
    return deps.appearancePopover || null;
  }

  function getAutoUpdater() {
    return deps.autoUpdater || null;
  }

  function getMaterialsEngine() {
    return deps.materialsEngine || null;
  }

  // =========================================================================
  // 1. Preferences & Early CSP-Safe Theme Bootstrap
  // =========================================================================
  function loadPreferences() {
    try {
      const storage = typeof localStorage !== 'undefined' && localStorage ? localStorage : null;
      const raw = storage ? storage.getItem(PREFS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : {};
      let fallbackTheme = 'dark';
      if (storage) {
        const legacyTheme = storage.getItem(LEGACY_THEME_KEY);
        if (legacyTheme === 'light' || legacyTheme === 'dark') fallbackTheme = legacyTheme;
      }
      return {
        defaultUnit: SUPPORTED_UNITS.includes(parsed.defaultUnit) ? parsed.defaultUnit : 'mm',
        showHlrEdges: typeof parsed.showHlrEdges === 'boolean' ? parsed.showHlrEdges : true,
        defaultCameraMode: parsed.defaultCameraMode === 'persp' ? 'persp' : 'ortho',
        theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : fallbackTheme
      };
    } catch (_) {
      return { defaultUnit: 'mm', showHlrEdges: true, defaultCameraMode: 'ortho', theme: 'dark' };
    }
  }

  /** @param {Record<string, any>} partial */
  function savePreferences(partial) {
    if (isApplyingSavedPrefs) return loadPreferences();
    const next = Object.assign({}, loadPreferences(), partial || {});
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
        if (next.theme === 'light' || next.theme === 'dark') {
          localStorage.setItem(LEGACY_THEME_KEY, next.theme);
        }
      }
    } catch (_) {
      // ignore restricted storage
    }
    return next;
  }

  /** @param {'dark'|'light'} theme */
  function applyDomThemeAttributes(theme) {
    const isLight = theme === 'light';
    if (typeof document === 'undefined') return;
    if (document.documentElement) {
      document.documentElement.classList?.toggle('theme-light', isLight);
      document.documentElement.setAttribute?.('data-theme', isLight ? 'light' : 'dark');
    }
    if (document.body) {
      document.body.classList?.toggle('theme-light', isLight);
      document.body.setAttribute?.('data-theme', isLight ? 'light' : 'dark');
    }
  }

  // =========================================================================
  // 2. Display Mode Delegation (Zero Duplicate setDisplayMode — delegates to displayModes.js)
  // =========================================================================
  /**
   * Delegate display mode changes exclusively to displayModes.js.
   * @param {string} mode
   * @param {{ silent?: boolean }} [options]
   */
  function delegateDisplayMode(mode, options) {
    const dm = getDisplayModes();
    const nextMode = dm && typeof dm.setDisplayMode === 'function'
      ? dm.setDisplayMode(mode)
      : store.set('displayMode', mode);
    syncDisplayModeToolbarUi(nextMode);
    if (!(options && options.silent)) {
      const label = (/** @type {Record<string, string>} */ (DISPLAY_MODE_LABELS))[nextMode] || nextMode;
      toast(`Display Mode: ${label}`);
    }
    return nextMode;
  }

  /** @param {string} mode */
  function syncDisplayModeToolbarUi(mode) {
    if (typeof document === 'undefined') return;
    const btnEdges = document.getElementById('btn-edges');
    const btnWire = document.getElementById('btn-wireframe');
    if (btnEdges?.classList) {
      btnEdges.classList.toggle('active', mode === 'shaded_edges' || mode === 'hlr');
    }
    if (btnWire?.classList) {
      btnWire.classList.toggle('active', mode === 'wireframe');
    }
  }

  // =========================================================================
  // 3. Multi-Unit Formatting & HUD Bounding Box Badge (routed via cadStore)
  // =========================================================================
  function updateBoundingBoxBadge() {
    if (typeof document === 'undefined') return;
    const phys = store.get('modelPhysicalProps');
    const dimText = document.getElementById('dim-text');
    const badgeDim = document.getElementById('badge-dim');
    if (!dimText || !phys || !phys.bbox) return;

    const unit = store.get('currentUnit') || 'mm';
    const meta = getUnitMeta(unit);
    const bb = phys.bbox;
    const dx = convertFromMm(bb.x ?? bb.length ?? 0, meta.id).toFixed(meta.decimals);
    const dy = convertFromMm(bb.y ?? bb.width ?? 0, meta.id).toFixed(meta.decimals);
    const dz = convertFromMm(bb.z ?? bb.height ?? 0, meta.id).toFixed(meta.decimals);
    dimText.textContent = `${dx} × ${dy} × ${dz} ${meta.label}`;
    if (badgeDim) badgeDim.style.display = 'flex';
  }

  /** @param {string} [unit] */
  function syncUnitUi(unit) {
    const meta = getUnitMeta(unit || store.get('currentUnit') || 'mm');
    if (typeof document !== 'undefined') {
      const btn = document.getElementById('btn-units');
      if (btn) {
        const span = document.getElementById('unit-indicator') || btn.querySelector?.('span');
        if (span) {
          span.textContent = meta.badge;
          if (span.style) span.style.color = meta.color;
        }
        btn.title = `Units: ${meta.fullName} — Cycle (mm / cm / m / in / ft) [U]`;
      }

      const secUnitEl = document.getElementById('sec-offset-unit');
      if (secUnitEl) secUnitEl.textContent = meta.label;

      document.querySelectorAll?.('.unit-menu-item[data-unit]').forEach((item) => {
        const el = /** @type {HTMLElement} */ (item);
        const itemUnit = el.dataset?.unit || el.getAttribute?.('data-unit') || '';
        const isActive = itemUnit === meta.id;
        el.classList?.toggle('active', isActive);
        el.setAttribute?.('aria-checked', isActive ? 'true' : 'false');
      });
    }

    updateBoundingBoxBadge();
    getMaterialsEngine()?.updatePhysicalPropertiesCard?.();
    if (store.get('isSectionActive')) {
      getSectionEngine()?.updateSectionPlane?.();
    }
    if (isBoundingBoxActive) {
      toggleBoundingBox(true);
    }
    const analysis = getCadAnalysis();
    if (analysis?.isComActive?.()) {
      analysis.refreshCoM?.();
    }
  }

  function cycleUnitsMulti() {
    const current = getUnitMeta(store.get('currentUnit') || 'mm').id;
    const idx = SUPPORTED_UNITS.indexOf(current);
    const next = SUPPORTED_UNITS[(idx + 1) % SUPPORTED_UNITS.length];
    store.set('currentUnit', next);
    syncUnitUi(next);
    savePreferences({ defaultUnit: next });
    return next;
  }

  /** @param {boolean} isOpen */
  function setUnitPopoverOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const popover = document.getElementById('unit-menu-popover');
    const btn = document.getElementById('btn-units');
    if (!popover) return false;
    const open = Boolean(isOpen);
    popover.classList?.toggle('open', open);
    popover.setAttribute?.('aria-hidden', open ? 'false' : 'true');
    btn?.setAttribute?.('aria-expanded', open ? 'true' : 'false');
    return open;
  }

  /** @param {boolean} isOpen */
  function setRealViewPopoverOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const popover = document.getElementById('realview-studio-popover');
    const btnMenu = document.getElementById('btn-realview-menu');
    if (!popover) return false;
    const next = Boolean(isOpen);
    popover.classList?.toggle('open', next);
    popover.setAttribute?.('aria-hidden', next ? 'false' : 'true');
    btnMenu?.setAttribute?.('aria-expanded', next ? 'true' : 'false');
    btnMenu?.classList?.toggle('active', next);
    return next;
  }

  // =========================================================================
  // 4. P0 #1 — Restore ALL 8 Dead Toolbar Buttons & Standard Views
  // =========================================================================
  /** @param {string} activeView */
  function highlightViewButton(activeView) {
    if (typeof document === 'undefined') return;
    const views = ['iso', 'top', 'front', 'right'];
    for (const v of views) {
      const btn = document.getElementById(`btn-view-${v}`);
      btn?.classList?.toggle('active', v === activeView);
    }
  }

  function triggerStandardView(/** @type {'iso'|'top'|'front'|'right'} */ viewName) {
    const framing = getCameraFraming();
    if (framing && typeof framing.setStandardView === 'function') {
      framing.setStandardView(viewName, { duration: 350 });
    }
    highlightViewButton(viewName);
  }

  function triggerFitView() {
    const framing = getCameraFraming();
    if (framing && typeof framing.fitView === 'function') {
      framing.fitView();
    } else if (framing && typeof framing.autoFitCamera === 'function') {
      framing.autoFitCamera();
    }
  }

  function triggerEdgesToggle() {
    const current = getDisplayModes()?.getDisplayMode?.() || store.get('displayMode') || 'shaded_edges';
    const next = current === 'shaded_edges' ? 'shaded' : 'shaded_edges';
    delegateDisplayMode(next);
    savePreferences({ showHlrEdges: next === 'shaded_edges' });
  }

  function triggerWireframeToggle() {
    const current = getDisplayModes()?.getDisplayMode?.() || store.get('displayMode') || 'shaded_edges';
    const next = current === 'wireframe' ? 'shaded_edges' : 'wireframe';
    delegateDisplayMode(next);
  }

  function triggerAutoRotateToggle() {
    const framing = getCameraFraming();
    const btn = typeof document !== 'undefined' ? document.getElementById('btn-autorotate') : null;
    if (framing && typeof framing.setAutoRotate === 'function') {
      const current = typeof framing.isAutoRotateActive === 'function' ? framing.isAutoRotateActive() : false;
      const next = framing.setAutoRotate(!current);
      btn?.classList?.toggle('active', Boolean(next));
      toast(`Auto-Rotate: ${next ? 'ON' : 'OFF'}`);
      return Boolean(next);
    }
    if (btn) {
      const next = !btn.classList.contains('active');
      btn.classList.toggle('active', next);
      return next;
    }
    return false;
  }

  /**
   * Bind all 8 previously-dead toolbar buttons (#btn-reset, #btn-view-iso/top/front/right,
   * #btn-edges, #btn-wireframe, #btn-autorotate) cleanly.
   */
  function initToolbarControls() {
    if (typeof document === 'undefined') return;

    const bindClick = (/** @type {string} */ id, /** @type {() => void} */ handler) => {
      const el = /** @type {any} */ (document.getElementById(id));
      if (!el || el._v4ToolbarBound) return;
      el._v4ToolbarBound = true;
      el.addEventListener('click', (/** @type {any} */ e) => {
        e?.preventDefault?.();
        handler();
      });
    };

    bindClick('btn-reset', triggerFitView);
    bindClick('btn-view-iso', () => triggerStandardView('iso'));
    bindClick('btn-view-top', () => triggerStandardView('top'));
    bindClick('btn-view-front', () => triggerStandardView('front'));
    bindClick('btn-view-right', () => triggerStandardView('right'));
    bindClick('btn-edges', triggerEdgesToggle);
    bindClick('btn-wireframe', triggerWireframeToggle);
    bindClick('btn-autorotate', triggerAutoRotateToggle);

    // ViewCube Home & Ortho/Persp buttons
    bindClick('vc-btn-home', () => triggerStandardView('iso'));
    bindClick('vc-btn-persp', () => {
      const framing = getCameraFraming();
      if (framing && typeof framing.toggleProjectionMode === 'function') {
        const mode = framing.toggleProjectionMode();
        const isOrtho = mode === 'ortho';
        const btnPersp = document.getElementById('vc-btn-persp');
        if (btnPersp) {
          btnPersp.textContent = isOrtho ? 'Ortho' : 'Persp';
          btnPersp.classList?.toggle('active', isOrtho);
        }
        savePreferences({ defaultCameraMode: isOrtho ? 'ortho' : 'persp' });
      }
    });

    // Shortcuts '?' overlay button
    bindClick('btn-toggle-shortcuts', () => toggleShortcutsModal());
    bindClick('btn-close-shortcuts-modal', () => closeShortcutsModal());
    const scModal = /** @type {any} */ (document.getElementById('shortcuts-overlay-modal'));
    if (scModal && !scModal._v4Bound) {
      scModal._v4Bound = true;
      scModal.addEventListener('click', (/** @type {any} */ e) => {
        if (e && e.target === scModal) closeShortcutsModal();
      });
    }

    // Explode toolbar button (2-stage cycle: 0% -> 25% -> 100% -> 0%)
    bindClick('btn-explode', () => triggerExplodeCycle());
  }

  /**
   * 2-stage explode cycle: 0% -> 25% -> 100% -> 0%.
   */
  function triggerExplodeCycle() {
    if (isSingleBodyStlModel()) {
      toast('Exploded view requires a multi-body assembly with multiple parts');
      return 0;
    }
    const ev = getExplodedView();
    if (!ev) return 0;
    if (typeof ev.cycleExplodeStage === 'function') {
      return ev.cycleExplodeStage();
    }
    const cur =
      typeof ev.getExplodePercent === 'function'
        ? ev.getExplodePercent()
        : (Number(store.get('currentExplodePercent')) || 0);
    const next = cur < 20 ? 25 : cur < 90 ? 100 : 0;
    ev.animateExplodeTo?.(next);
    return next;
  }

  /** @param {number} percent */
  function syncExplodeUi(percent) {
    if (typeof document === 'undefined') return;
    const pct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    const lbl = document.getElementById('explode-percent-label');
    if (lbl) lbl.textContent = `${pct}%`;
    const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('explode-slider'));
    if (slider) slider.value = String(pct);
    const btnToolbar = document.getElementById('btn-explode');
    if (btnToolbar?.classList) btnToolbar.classList.toggle('active', pct > 0);
    const btnToggle = document.getElementById('btn-explode-toggle');
    if (btnToggle) {
      btnToggle.classList?.toggle('active', pct > 0);
      btnToggle.textContent = pct < 20 ? 'Explode 25%' : pct < 90 ? 'Explode 100%' : 'Collapse 0%';
    }
  }

  // =========================================================================
  // 5. Categorized '?' Shortcuts Overlay
  // =========================================================================
  function openShortcutsModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('shortcuts-overlay-modal');
    if (!modal) return;
    isShortcutsModalOpen = true;
    modal.style.display = 'flex';
    modal.setAttribute?.('aria-hidden', 'false');
    document.getElementById('btn-toggle-shortcuts')?.setAttribute?.('aria-expanded', 'true');
  }

  function closeShortcutsModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('shortcuts-overlay-modal');
    if (modal) {
      modal.style.display = 'none';
      modal.setAttribute?.('aria-hidden', 'true');
    }
    isShortcutsModalOpen = false;
    document.getElementById('btn-toggle-shortcuts')?.setAttribute?.('aria-expanded', 'false');
    reportInputFocus(false);
  }

  function toggleShortcutsModal() {
    if (isShortcutsModalOpen) closeShortcutsModal();
    else openShortcutsModal();
  }

  // =========================================================================
  // 6. Ctrl+K Command Palette (with all v4 pro tools)
  // =========================================================================
  function getCommandDefinitions() {
    return [
      { id: 'mode-shaded-edges', category: 'Display Modes', label: 'Display: Shaded with Edges', shortcut: 'E', action: () => delegateDisplayMode('shaded_edges') },
      { id: 'mode-shaded', category: 'Display Modes', label: 'Display: Shaded (No Edges)', shortcut: '', action: () => delegateDisplayMode('shaded') },
      { id: 'mode-wireframe', category: 'Display Modes', label: 'Display: Wireframe Mesh', shortcut: 'W', action: () => delegateDisplayMode('wireframe') },
      { id: 'mode-hlr', category: 'Display Modes', label: 'Display: Hidden Line Removed (HLR)', shortcut: '', action: () => delegateDisplayMode('hlr') },
      { id: 'mode-matcap', category: 'Display Modes', label: 'Display: Matcap Studio Clay', shortcut: '', action: () => delegateDisplayMode('matcap') },
      { id: 'mode-zebra', category: 'Display Modes', label: 'Display: Zebra Continuity Stripes', shortcut: '', action: () => delegateDisplayMode('zebra') },
      { id: 'mode-realview', category: 'Display Modes', label: 'Toggle RealView Studio PBR Reflections', shortcut: '', action: () => document.getElementById('btn-realview')?.click() },
      { id: 'rv-scene-light', category: 'Display Modes', label: 'RealView Scene: 3-Point Light Studio', shortcut: '', action: () => selectRealViewScene('sw_studio_light') },
      { id: 'rv-scene-dark', category: 'Display Modes', label: 'RealView Scene: Dark Studio', shortcut: '', action: () => selectRealViewScene('industrial_dark') },
      { id: 'rv-scene-showroom', category: 'Display Modes', label: 'RealView Scene: Showroom Reflections', shortcut: '', action: () => selectRealViewScene('showroom') },
      { id: 'rv-ssao-toggle', category: 'Display Modes', label: 'Toggle SSAO Ambient Occlusion', shortcut: '', action: () => toggleSsaoControl() },

      { id: 'tool-tree', category: 'Workbench Tools', label: 'Open Model & Assembly Tree', shortcut: 'T', action: () => openDrawer('tree') },
      { id: 'tool-measure', category: 'Workbench Tools', label: 'Open Smart Measure Caliper', shortcut: 'M', action: () => openDrawer('measure') },
      { id: 'tool-measure-angle', category: 'Workbench Tools', label: 'Measure: 3-Point Angle', shortcut: '', action: () => { openDrawer('measure'); document.getElementById('btn-measure-angle')?.click(); } },
      { id: 'tool-measure-arc', category: 'Workbench Tools', label: 'Measure: Partial Arc / Fillet Radius', shortcut: '', action: () => { openDrawer('measure'); document.getElementById('btn-measure-arc')?.click(); } },
      { id: 'tool-section', category: 'Workbench Tools', label: 'Open Cross-Section Plane Cut', shortcut: 'S', action: () => openDrawer('section') },
      { id: 'tool-section-dual', category: 'Workbench Tools', label: 'Section: Toggle Dual-Plane Quarter Cut', shortcut: '', action: () => { openDrawer('section'); invokeDualSectionToggle(); } },
      { id: 'tool-section-dual-flip', category: 'Workbench Tools', label: 'Section: Flip Secondary Plane', shortcut: '', action: () => { openDrawer('section'); getSectionEngine()?.flipSecondaryPlane?.(); } },
      { id: 'tool-section-tilt-reset', category: 'Workbench Tools', label: 'Section: Reset Tilt Angle (0°)', shortcut: '', action: () => invokeSectionTilt(0) },
      { id: 'tool-mass', category: 'Workbench Tools', label: 'Open Physical Properties & Mass', shortcut: 'P', action: () => openDrawer('mass') },
      { id: 'tool-analysis', category: 'Workbench Tools', label: 'Open Engineering CAD Analysis', shortcut: 'A', action: () => openDrawer('analysis') },
      { id: 'tool-capture', category: 'Workbench Tools', label: 'Open 3-Mode Capture Studio', shortcut: 'K', action: () => openDrawer('export') },
      { id: 'tool-blueprint', category: 'Workbench Tools', label: 'Open 2D Engineering Blueprint Studio', shortcut: '', action: () => getBlueprintEngine()?.openBlueprintPreview?.() },
      { id: 'tool-bom-csv', category: 'Workbench Tools', label: 'Export Assembly BOM (CSV)', shortcut: '', action: () => getCadInteractions()?.exportBomCsv?.() },
      { id: 'tool-bom-copy', category: 'Workbench Tools', label: 'Copy Assembly BOM Table', shortcut: '', action: () => getCadInteractions()?.copyBomTable?.() },
      { id: 'tool-explode', category: 'Workbench Tools', label: 'Toggle Exploded Assembly View', shortcut: 'X', action: () => document.getElementById('btn-explode')?.click() },
      { id: 'tool-explode-axial-x', category: 'Workbench Tools', label: 'Explode Mode: Axial X', shortcut: '', action: () => selectExplodeMode('axial_x') },
      { id: 'tool-explode-axial-y', category: 'Workbench Tools', label: 'Explode Mode: Axial Y', shortcut: '', action: () => selectExplodeMode('axial_y') },
      { id: 'tool-explode-axial-z', category: 'Workbench Tools', label: 'Explode Mode: Axial Z', shortcut: '', action: () => selectExplodeMode('axial_z') },
      { id: 'tool-bbox', category: 'Workbench Tools', label: 'Toggle 3D Bounding Envelope', shortcut: 'B', action: () => toggleBoundingBox() },

      { id: 'cap-quick-copy', category: 'Capture Studio', label: 'Quick Copy 2× Studio Render to Clipboard', shortcut: 'Ctrl+Shift+C', action: () => getCaptureStudio()?.quickCopyStudioRender?.() },
      { id: 'cap-mode-studio', category: 'Capture Studio', label: 'Capture Studio: Mode 1 — Studio Render', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-none')?.click(); } },
      { id: 'cap-mode-review', category: 'Capture Studio', label: 'Capture Studio: Mode 2 — Engineering Review Shot', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-review')?.click(); } },
      { id: 'cap-mode-iso', category: 'Capture Studio', label: 'Capture Studio: Mode 3 — ISO 7200 Spec Sheet', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-full')?.click(); } },

      { id: 'view-fit', category: 'Camera & Navigation', label: 'Zoom to Fit All', shortcut: 'F / R', action: () => triggerFitView() },
      { id: 'view-iso', category: 'Camera & Navigation', label: 'Camera: Isometric View', shortcut: '1', action: () => triggerStandardView('iso') },
      { id: 'view-top', category: 'Camera & Navigation', label: 'Camera: Top Plan View', shortcut: '2', action: () => triggerStandardView('top') },
      { id: 'view-front', category: 'Camera & Navigation', label: 'Camera: Front Elevation View', shortcut: '3', action: () => triggerStandardView('front') },
      { id: 'view-right', category: 'Camera & Navigation', label: 'Camera: Right Profile View', shortcut: '4', action: () => triggerStandardView('right') },
      { id: 'view-ortho', category: 'Camera & Navigation', label: 'Toggle Orthographic / Perspective Camera', shortcut: 'O', action: () => document.getElementById('vc-btn-persp')?.click() },
      { id: 'view-autorotate', category: 'Camera & Navigation', label: 'Toggle Auto-Rotate', shortcut: '', action: () => triggerAutoRotateToggle() },

      { id: 'pref-theme', category: 'Preferences', label: 'Toggle Theme (Industrial Dark / Studio Light)', shortcut: '', action: () => toggleTheme() },
      { id: 'pref-units', category: 'Preferences', label: 'Cycle Display Units (mm / cm / m / in / ft)', shortcut: 'U', action: () => cycleUnitsMulti() },
      { id: 'help-shortcuts', category: 'Help', label: 'Show Keyboard Shortcuts Overlay', shortcut: '?', action: () => openShortcutsModal() }
    ];
  }

  function renderCommandPaletteList(query = '') {
    if (typeof document === 'undefined') return;
    const listEl = document.getElementById('cmd-palette-list');
    if (!listEl) return;

    const q = String(query || '').trim().toLowerCase();
    const allCmds = getCommandDefinitions();
    filteredCommands = q
      ? allCmds.filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            c.category.toLowerCase().includes(q) ||
            c.shortcut.toLowerCase().includes(q)
        )
      : allCmds;

    if (cmdPaletteSelectedIndex >= filteredCommands.length) cmdPaletteSelectedIndex = 0;

    listEl.innerHTML = '';
    /** @type {string | null} */
    let lastCategory = null;

    filteredCommands.forEach((cmd, idx) => {
      if (cmd.category !== lastCategory) {
        lastCategory = cmd.category;
        const catEl = document.createElement('div');
        catEl.className = 'cmd-palette-category';
        catEl.textContent = cmd.category;
        listEl.appendChild(catEl);
      }

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-palette-item' + (idx === cmdPaletteSelectedIndex ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('data-cmd-id', cmd.id);

      const labelSpan = document.createElement('span');
      labelSpan.textContent = cmd.label;
      btn.appendChild(labelSpan);

      if (cmd.shortcut) {
        const kbd = document.createElement('span');
        kbd.className = 'cmd-palette-kbd';
        kbd.textContent = cmd.shortcut;
        btn.appendChild(kbd);
      }

      btn.addEventListener('click', () => {
        closeCommandPalette();
        cmd.action();
      });

      listEl.appendChild(btn);
    });
  }

  function openCommandPalette() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('command-palette-modal');
    if (!modal) return;
    isCmdPaletteOpen = true;
    cmdPaletteSelectedIndex = 0;
    modal.style.display = 'flex';
    modal.setAttribute('aria-hidden', 'false');
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById('cmd-palette-input'));
    if (input) {
      input.value = '';
      renderCommandPaletteList('');
      input.focus?.();
    } else {
      renderCommandPaletteList('');
    }
  }

  function closeCommandPalette() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('command-palette-modal');
    if (modal) {
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
    }
    const input = /** @type {HTMLInputElement | null} */ (document.getElementById('cmd-palette-input'));
    input?.blur?.();
    isCmdPaletteOpen = false;
    reportInputFocus(false);
  }

  function toggleCommandPalette() {
    if (isCmdPaletteOpen) closeCommandPalette();
    else openCommandPalette();
  }

  function setupCommandPalette() {
    if (typeof document === 'undefined') return;
    const btnCmd = /** @type {any} */ (document.getElementById('btn-cmd-palette'));
    if (btnCmd && !btnCmd._v4Bound) {
      btnCmd._v4Bound = true;
      btnCmd.addEventListener('click', () => toggleCommandPalette());
    }

    const modal = /** @type {any} */ (document.getElementById('command-palette-modal'));
    if (modal && !modal._v4Bound) {
      modal._v4Bound = true;
      modal.addEventListener('click', (/** @type {any} */ e) => {
        if (e && e.target === modal) closeCommandPalette();
      });
    }

    const input = /** @type {any} */ (document.getElementById('cmd-palette-input'));
    if (input && !input._v4Bound) {
      input._v4Bound = true;
      input.addEventListener('input', () => {
        cmdPaletteSelectedIndex = 0;
        renderCommandPaletteList(input.value);
      });
      input.addEventListener('keydown', (/** @type {KeyboardEvent} */ e) => {
        if (!isCmdPaletteOpen) return;
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (filteredCommands.length > 0) {
            cmdPaletteSelectedIndex = (cmdPaletteSelectedIndex + 1) % filteredCommands.length;
            renderCommandPaletteList(input.value);
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (filteredCommands.length > 0) {
            cmdPaletteSelectedIndex = (cmdPaletteSelectedIndex - 1 + filteredCommands.length) % filteredCommands.length;
            renderCommandPaletteList(input.value);
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const selected = filteredCommands[cmdPaletteSelectedIndex];
          if (selected) {
            closeCommandPalette();
            selected.action();
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeCommandPalette();
        }
      });
    }
  }

  // =========================================================================
  // 7. Q3 Hierarchical Esc, Space Close & Input Focus State Reporting
  // =========================================================================
  /** @param {boolean} isFocused */
  function reportInputFocus(isFocused) {
    const next = Boolean(isFocused);
    if (_isInputFocused === next) return;
    _isInputFocused = next;
    postHost({
      type: 'INPUT_FOCUS_STATE',
      action: 'INPUT_FOCUS_STATE',
      isFocused: next
    });
  }

  const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'color', 'button', 'submit', 'reset']);

  /** @param {any} el */
  function isEditableElement(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName ? String(el.tagName).toUpperCase() : '';
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag === 'INPUT') {
      const inputType = String(el.type || el.getAttribute?.('type') || 'text').toLowerCase();
      return !NON_TEXT_INPUT_TYPES.has(inputType);
    }
    return false;
  }

  /**
   * Ordered hierarchical Escape handler:
   * 1. Context Menu
   * 2. Popovers (Color Picker, Unit Menu, RealView Studio)
   * 3. Modals (Blueprint Preview, Shortcuts Overlay, WhatsNew, Export)
   * 4. Command Palette
   * 5. Right Inspector Drawer
   * 6. Active Measure or Section tools
   * 7. When all clear -> post REQUEST_CLOSE_PREVIEW to C# host
   *
   * @returns {string} The layer handled (or 'REQUEST_CLOSE_PREVIEW')
   */
  function handleEscapeKey() {
    // 1. Context Menu
    const interactions = getCadInteractions();
    if (interactions && typeof interactions.isContextMenuOpen === 'function' && interactions.isContextMenuOpen()) {
      interactions.closeContextMenu?.();
      return 'context-menu';
    }

    // 2. Popovers
    const apPopover = getAppearancePopover();
    if (apPopover && typeof apPopover.isOpen === 'function' && apPopover.isOpen()) {
      apPopover.closeColorPickerPopover?.();
      return 'appearance-popover';
    }
    if (typeof document !== 'undefined') {
      const colorPop = document.getElementById('color-picker-popover');
      if (colorPop && colorPop.style?.display && colorPop.style.display !== 'none') {
        colorPop.style.display = 'none';
        return 'appearance-popover';
      }
      const unitPop = document.getElementById('unit-menu-popover');
      if (unitPop && unitPop.classList?.contains('open')) {
        setUnitPopoverOpen(false);
        return 'unit-popover';
      }
      const rvPop = document.getElementById('realview-studio-popover');
      if (rvPop && rvPop.classList?.contains('open')) {
        setRealViewPopoverOpen(false);
        return 'realview-popover';
      }
    }

    // 3. Modals
    if (typeof document !== 'undefined') {
      const bpModal = document.getElementById('blueprint-preview-modal');
      if (bpModal && bpModal.style?.display && bpModal.style.display !== 'none') {
        const bp = getBlueprintEngine();
        if (bp && typeof bp.closeBlueprintPreview === 'function') {
          bp.closeBlueprintPreview();
        } else {
          bpModal.style.display = 'none';
          bpModal.setAttribute?.('aria-hidden', 'true');
        }
        reportInputFocus(false);
        return 'blueprint-modal';
      }

      if (isShortcutsModalOpen) {
        closeShortcutsModal();
        return 'shortcuts-modal';
      }
      const scModal = document.getElementById('shortcuts-overlay-modal');
      if (scModal && scModal.style?.display && scModal.style.display !== 'none') {
        closeShortcutsModal();
        return 'shortcuts-modal';
      }

      for (const modalId of ['whats-new-modal', 'export-modal']) {
        const m = document.getElementById(modalId);
        if (m && m.style?.display && m.style.display !== 'none') {
          m.style.display = 'none';
          m.setAttribute?.('aria-hidden', 'true');
          reportInputFocus(false);
          return modalId;
        }
      }
    }

    // 4. Command Palette
    if (isCmdPaletteOpen) {
      closeCommandPalette();
      return 'command-palette';
    }

    // 5. Right Inspector Drawer
    if (isDrawerOpen) {
      closeDrawer();
      return 'drawer';
    }

    // 6. Active Measure / Section tools
    if (store.get('isMeasureActive')) {
      getMeasureEngine()?.toggleMeasureMode?.(false);
      store.set('isMeasureActive', false);
      return 'measure-tool';
    }
    if (store.get('isSectionActive')) {
      getSectionEngine()?.toggleSectionView?.(false);
      store.set('isSectionActive', false);
      return 'section-tool';
    }

    // 7. All clear -> request C# host to close QuickLook preview window
    reportInputFocus(false);
    postHost({
      type: 'REQUEST_CLOSE_PREVIEW',
      action: 'REQUEST_CLOSE_PREVIEW'
    });
    return 'REQUEST_CLOSE_PREVIEW';
  }

  /**
   * Reset all UI state cleanly for pooled WebView2 RESET_SCENE / new model load.
   */
  function resetUiForNewModel() {
    getCadInteractions()?.closeContextMenu?.();
    getAppearancePopover()?.closeColorPickerPopover?.();
    setUnitPopoverOpen(false);
    setRealViewPopoverOpen(false);
    if (isCmdPaletteOpen) closeCommandPalette();
    if (isShortcutsModalOpen) closeShortcutsModal();
    if (isDrawerOpen) closeDrawer();

    const bp = getBlueprintEngine();
    if (bp && typeof bp.closeBlueprintPreview === 'function') {
      bp.closeBlueprintPreview();
    }

    const tree = getAssemblyTree();
    tree?.deselectFace?.();
    tree?.deselectBody?.();
    tree?.resetBodyIsolation?.();
    tree?.solidAllBodies?.();

    if (isBoundingBoxActive) {
      toggleBoundingBox(false);
    }

    if (typeof document !== 'undefined') {
      const dimText = document.getElementById('dim-text');
      if (dimText) dimText.textContent = '';
      const badgeDim = document.getElementById('badge-dim');
      if (badgeDim) badgeDim.style.display = 'none';
      const isoBanner = document.getElementById('isolate-banner');
      if (isoBanner) isoBanner.style.display = 'none';
      const verEl = document.getElementById('hint-version-text');
      if (verEl) verEl.textContent = getAutoUpdater()?.getCurrentVersion?.() || APP_CURRENT_VERSION;
      const appBadge = document.getElementById('app-version-badge');
      if (appBadge) appBadge.textContent = getAutoUpdater()?.getCurrentVersion?.() || APP_CURRENT_VERSION;
    }

    reportInputFocus(false);
  }

  // =========================================================================
  // 8. C# Host Typed IPC Message Handling
  // =========================================================================
  /** @param {any} rawMsg */
  function handleHostMessage(rawMsg) {
    if (!rawMsg) return false;
    let msg = rawMsg;
    if (typeof rawMsg === 'string') {
      try {
        msg = JSON.parse(rawMsg);
      } catch (_) {
        return false;
      }
    }
    if (!msg || typeof msg !== 'object') return false;

    const msgType = String(msg.type || msg.action || '').toUpperCase();
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : msg;

    switch (msgType) {
      case 'APP_VERSION': {
        const version = payload.version || msg.version;
        if (typeof version === 'string' && version.trim()) {
          const normalized = version.trim().startsWith('v') ? version.trim() : 'v' + version.trim();
          getAutoUpdater()?.setCurrentVersion?.(normalized);
          if (typeof document !== 'undefined') {
            const verEl = document.getElementById('hint-version-text');
            if (verEl) verEl.textContent = normalized;
            const appBadge = document.getElementById('app-version-badge');
            if (appBadge) appBadge.textContent = normalized;
          }
        }
        return true;
      }
      case 'HOST_TOAST': {
        const text = payload.message || msg.message;
        if (text) toast(String(text));
        return true;
      }
      case 'UPDATE_PROGRESS': {
        getAutoUpdater()?.onUpdateDownloadProgress?.(payload.percent, payload.receivedBytes, payload.totalBytes);
        return true;
      }
      case 'UPDATE_READY': {
        getAutoUpdater()?.onUpdateDownloadCompleted?.();
        return true;
      }
      case 'UPDATE_ERROR': {
        const errText = payload.error || payload.message || msg.error || 'Update error';
        getAutoUpdater()?.onUpdateError?.(errText);
        return true;
      }
      case 'RESET_SCENE': {
        resetUiForNewModel();
        if (typeof deps.clearModel === 'function') deps.clearModel();
        return true;
      }
      default:
        return false;
    }
  }

  function setupHostMessageListeners() {
    if (hostListenersBound || typeof window === 'undefined') return;
    hostListenersBound = true;

    const win = /** @type {any} */ (window);
    if (win.chrome?.webview && typeof win.chrome.webview.addEventListener === 'function') {
      win.chrome.webview.addEventListener('message', (/** @type {any} */ e) => {
        if (e && e.data) handleHostMessage(e.data);
      });
    }

    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('focusin', (e) => {
        if (isEditableElement(e?.target)) reportInputFocus(true);
      });
      document.addEventListener('focusout', (e) => {
        if (isEditableElement(e?.target)) reportInputFocus(false);
      });
    }
  }

  // =========================================================================
  // 9. Right Inspector Drawer, RealView v2, Section Dual-Plane & Pro Tools
  // =========================================================================
  function getDrawerWidthPx() {
    if (typeof document !== 'undefined') {
      const drawer = document.getElementById('inspector-drawer');
      if (drawer && typeof drawer.offsetWidth === 'number' && drawer.offsetWidth > 0) {
        return drawer.offsetWidth;
      }
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && document.documentElement) {
        const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--token-drawer-width');
        const parsed = parseFloat(raw);
        if (isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    return 360;
  }

  /** @param {boolean} openState @param {boolean} [immediate] */
  function notifyViewportInset(openState, immediate) {
    const framing = getCameraFraming();
    if (framing && typeof framing.setActiveViewportInset === 'function') {
      framing.setActiveViewportInset(openState ? getDrawerWidthPx() : 0, Boolean(immediate));
    }
  }

  /** @param {number} [bodyCount] */
  function applyDefaultDrawerForModel(bodyCount) {
    const count =
      typeof bodyCount === 'number' && isFinite(bodyCount) ? bodyCount : getModelBodies().length;
    if (count > 1) {
      openDrawer('tree');
      notifyViewportInset(true, true);
    } else {
      if (isDrawerOpen) closeDrawer();
      notifyViewportInset(false, true);
    }
  }

  function createDrawerStructure() {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll('.drawer-tab').forEach((tabBtn) => {
      const btn = /** @type {any} */ (tabBtn);
      if (btn._v4TabBound) return;
      btn._v4TabBound = true;
      btn.addEventListener('click', () => {
        const tab = btn.dataset?.tab || btn.getAttribute?.('data-tab');
        if (tab) switchDrawerTab(tab);
      });
    });

    ['btn-close-drawer', 'btn-close-tree', 'btn-close-props', 'btn-close-snapshot'].forEach((btnId) => {
      const btn = /** @type {any} */ (document.getElementById(btnId));
      if (btn && !btn._v4CloseBound) {
        btn._v4CloseBound = true;
        btn.addEventListener('click', (/** @type {any} */ e) => {
          e?.stopPropagation?.();
          closeDrawer();
        });
      }
    });

    Object.entries(MAP_TOOL_TO_TAB).forEach(([btnId, tabName]) => {
      const btn = /** @type {any} */ (document.getElementById(btnId));
      if (btn && !btn._v4DrawerToolBound) {
        btn._v4DrawerToolBound = true;
        btn.addEventListener('click', (/** @type {any} */ e) => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          toggleDrawer(tabName);
        });
      }
    });
  }

  function toggleDrawer(tabName = 'tree') {
    if (isDrawerOpen && activeTab === tabName) closeDrawer();
    else openDrawer(tabName);
  }

  function openDrawer(tabName = 'tree') {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;
    isDrawerOpen = true;
    drawer.classList?.add('open');
    document.body?.classList?.add('drawer-open');
    notifyViewportInset(true, false);
    switchDrawerTab(tabName);
  }

  function closeDrawer() {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;
    const closingTab = activeTab;
    isDrawerOpen = false;
    drawer.classList?.remove('open');
    document.body?.classList?.remove('drawer-open');
    notifyViewportInset(false, false);

    Object.keys(MAP_TOOL_TO_TAB).forEach((btnId) => {
      document.getElementById(btnId)?.classList?.remove('active');
    });
    drawer.querySelectorAll('.drawer-tab').forEach((t) => t.classList?.remove('active'));

    if (closingTab === 'measure' && store.get('isMeasureActive')) {
      getMeasureEngine()?.toggleMeasureMode?.(false);
    }
    if (closingTab === 'section' && store.get('isSectionActive')) {
      getSectionEngine()?.toggleSectionView?.(false);
    }
    if (closingTab === 'export') {
      getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(false);
    }
    const analysis = getCadAnalysis();
    if (analysis) {
      if (analysis.isPickingFace?.()) analysis.stopFacePicking?.();
      analysis.hideDraftLegend?.();
      if (analysis.isDraftActive?.()) analysis.toggleDraftAngle?.(false);
    }
    reportInputFocus(false);
  }

  /** @param {string} tabName */
  function switchDrawerTab(tabName) {
    const previousTab = activeTab;
    activeTab = tabName;
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll('.drawer-tab').forEach((t) => {
      const el = /** @type {HTMLElement} */ (t);
      const isNowActive = el.dataset?.tab === tabName;
      el.classList?.toggle('active', isNowActive);
      if (isNowActive && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ inline: 'nearest', behavior: 'smooth' });
      }
    });

    drawer.querySelectorAll('.drawer-tab-content, .drawer-tab-pane').forEach((c) => {
      const el = /** @type {HTMLElement} */ (c);
      const isActive = el.dataset?.tab === tabName;
      el.style.display = isActive ? 'flex' : 'none';
      el.classList?.toggle('active', isActive);
    });

    /** @type {Record<string, string>} */
    const innerPanels = {
      tree: 'tree-panel',
      measure: 'measure-card',
      section: 'section-panel',
      mass: 'props-card',
      analysis: 'analysis-panel',
      export: 'snapshot-panel'
    };
    const currentInner = innerPanels[tabName];
    if (currentInner) {
      const el = document.getElementById(currentInner);
      if (el) el.style.display = 'flex';
    }

    const targetToolId = (/** @type {Record<string, string>} */ (MAP_TAB_TO_TOOL))[tabName] || null;
    Object.keys(MAP_TOOL_TO_TAB).forEach((btnId) => {
      const btn = document.getElementById(btnId);
      btn?.classList?.toggle('active', isDrawerOpen && btnId === targetToolId);
    });

    if (previousTab !== tabName) {
      if (previousTab === 'measure' && store.get('isMeasureActive')) {
        getMeasureEngine()?.toggleMeasureMode?.(false);
      }
      if (previousTab === 'section' && store.get('isSectionActive')) {
        getSectionEngine()?.toggleSectionView?.(false);
      }
      if (previousTab === 'export') {
        getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(false);
      }
      const analysis = getCadAnalysis();
      if (analysis) {
        if (analysis.isPickingFace?.()) analysis.stopFacePicking?.();
        if (previousTab === 'analysis') {
          analysis.hideDraftLegend?.();
          if (analysis.isDraftActive?.()) analysis.toggleDraftAngle?.(false);
        }
      }
    }

    if (tabName === 'measure') {
      if (!store.get('isMeasureActive')) getMeasureEngine()?.toggleMeasureMode?.(true);
    } else if (tabName === 'section') {
      if (!store.get('isSectionActive')) getSectionEngine()?.toggleSectionView?.(true);
    } else if (tabName === 'mass') {
      getMaterialsEngine()?.updatePhysicalPropertiesCard?.();
    } else if (tabName === 'export') {
      getCaptureStudio()?.init?.();
      getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(isDrawerOpen);
    }
  }

  /** @param {string} sceneId */
  function syncRealViewSceneUi(sceneId) {
    if (typeof document === 'undefined') return;
    const normalized = String(sceneId || 'industrial_dark').toLowerCase();
    document.querySelectorAll?.('.realview-scene-btn[data-realview-scene]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const id = el.dataset?.realviewScene || el.getAttribute?.('data-realview-scene') || '';
      el.classList?.toggle('active', id === normalized);
    });
    const badge = document.getElementById('realview-scene-badge');
    if (badge) badge.textContent = (/** @type {Record<string, string>} */ (REALVIEW_SCENE_LABELS))[normalized] || normalized;
  }

  /** @param {string} sceneId */
  function selectRealViewScene(sceneId) {
    const normalized = String(sceneId || 'industrial_dark').trim().toLowerCase();
    getRealView()?.setRealViewScene?.(normalized, { enableRealView: true });
    syncRealViewSceneUi(normalized);
    document.getElementById('btn-realview')?.classList?.add('active');
    toast(`RealView Studio: ${(/** @type {Record<string, string>} */ (REALVIEW_SCENE_LABELS))[normalized] || normalized}`);
  }

  /** @param {boolean} enabled */
  function syncSsaoUi(enabled) {
    if (typeof document === 'undefined') return;
    const isOn = Boolean(enabled);
    const chk = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-ssao-toggle'));
    if (chk) chk.checked = isOn;
    const btn = document.getElementById('btn-ssao-toggle');
    if (btn) {
      btn.classList?.toggle('active', isOn);
      btn.setAttribute?.('aria-pressed', isOn ? 'true' : 'false');
      btn.textContent = isOn ? 'ON' : 'OFF';
    }
  }

  /** @param {boolean} [forceState] */
  function toggleSsaoControl(forceState) {
    const ssao = getSsao();
    const current = ssao && typeof ssao.isEnabled === 'function' ? Boolean(ssao.isEnabled()) : false;
    const next = typeof forceState === 'boolean' ? forceState : !current;
    ssao?.setEnabled?.(next);
    syncSsaoUi(next);
    toast(`SSAO Ambient Occlusion: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {'radial'|'axial_x'|'axial_y'|'axial_z'} mode */
  function selectExplodeMode(mode) {
    const ev = getExplodedView();
    if (ev && typeof ev.setExplodeMode === 'function') {
      ev.setExplodeMode(mode);
    }
    if (typeof document !== 'undefined') {
      document.querySelectorAll?.('.explode-mode-btn[data-explode-mode]').forEach((btn) => {
        const el = /** @type {HTMLElement} */ (btn);
        const m = el.dataset?.explodeMode || el.getAttribute?.('data-explode-mode') || '';
        el.classList?.toggle('active', m === mode);
      });
    }
    toast(`Explode Mode: ${mode.replace('_', ' ').toUpperCase()}`);
  }

  /** @param {boolean} [enable] @param {string} [secondaryAxis] */
  function invokeDualSectionToggle(enable, secondaryAxis) {
    const sec = getSectionEngine();
    if (!sec || typeof sec.toggleDualSectionPlane !== 'function') return null;
    const res = sec.toggleDualSectionPlane(enable, secondaryAxis);
    if (res && typeof res === 'object') {
      syncSectionV31Ui({ dual: res.active, secondaryAxis: res.secondaryAxis });
    }
    return res;
  }

  /** @param {number} degrees @param {any} [options] */
  function invokeSectionTilt(degrees, options) {
    const sec = getSectionEngine();
    if (!sec || typeof sec.setSectionTilt !== 'function') return degrees;
    const res = sec.setSectionTilt(degrees, options);
    syncSectionV31Ui({ tiltDeg: typeof res === 'number' ? res : degrees });
    return res;
  }

  /** @param {any} state */
  function syncSectionV31Ui(state) {
    if (typeof document === 'undefined' || !state) return;
    if (typeof state.dual === 'boolean') {
      document.getElementById('btn-sec-dual')?.classList?.toggle('active', state.dual);
      const dualControls = document.getElementById('sec-dual-controls');
      if (dualControls) dualControls.style.display = state.dual ? 'flex' : 'none';
    }
    if (state.secondaryAxis) {
      const axis = String(state.secondaryAxis).toLowerCase();
      document.querySelectorAll?.('.sec-dual-axis-btn[data-dual-axis]').forEach((b) => {
        const el = /** @type {HTMLElement} */ (b);
        const id = el.dataset?.dualAxis || el.getAttribute?.('data-dual-axis') || '';
        el.classList?.toggle('active', id === axis);
      });
    }
    if (typeof state.tiltDeg === 'number' && isFinite(state.tiltDeg)) {
      const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-tilt-slider'));
      if (slider) slider.value = String(state.tiltDeg);
      const valEl = document.getElementById('sec-tilt-val');
      if (valEl) valEl.textContent = `${state.tiltDeg > 0 ? '+' : ''}${state.tiltDeg.toFixed(0)}°`;
    }
  }

  function setupMeasureAndSectionControls() {
    if (typeof document === 'undefined') return;

    // Measure v2 + v4 pro tools (Pin, Clear Pins, Copy, Clear, Wall, Clearance, 3-Point Angle, Partial Arc Radius)
    const btnPinMeasure = /** @type {any} */ (document.getElementById('btn-pin-measure'));
    if (btnPinMeasure && !btnPinMeasure._v4MeasureBound) {
      btnPinMeasure._v4MeasureBound = true;
      btnPinMeasure.addEventListener('click', () => {
        const pinned = getMeasureEngine()?.pinMeasurement?.();
        if (!pinned) toast('Measure an edge, hole, or two points first to pin it.');
      });
    }
    const btnClearPins = /** @type {any} */ (document.getElementById('btn-clear-pins'));
    if (btnClearPins && !btnClearPins._v4MeasureBound) {
      btnClearPins._v4MeasureBound = true;
      btnClearPins.addEventListener('click', () => {
        getMeasureEngine()?.clearPinnedMeasurements?.();
      });
    }
    const btnCopyMeasure = /** @type {any} */ (document.getElementById('btn-copy-measure'));
    if (btnCopyMeasure && !btnCopyMeasure._v4MeasureBound) {
      btnCopyMeasure._v4MeasureBound = true;
      btnCopyMeasure.addEventListener('click', async () => {
        const me = getMeasureEngine();
        if (me && typeof me.copyCurrentMeasurement === 'function') {
          await me.copyCurrentMeasurement();
        } else {
          const val =
            store.get('currentMeasuredValue') ||
            document.getElementById('measure-dist')?.textContent ||
            '';
          if (val && val !== 'Select Edge or Point' && val !== 'Select Point, Edge, or Hole') {
            postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: String(val) });
            toast(`Copied measurement: ${val}`);
          } else {
            toast('No active measurement to copy.');
          }
        }
      });
    }
    const btnClearMeasure = /** @type {any} */ (document.getElementById('btn-clear-measure'));
    if (btnClearMeasure && !btnClearMeasure._v4MeasureBound) {
      btnClearMeasure._v4MeasureBound = true;
      btnClearMeasure.addEventListener('click', () => {
        const me = getMeasureEngine();
        me?.clearActiveMeasurement?.(true);
        me?.clearPinnedMeasurements?.();
      });
    }

    const modeButtons = [
      { id: 'btn-measure-wall', fn: 'toggleWallThicknessMode', altFn: null },
      { id: 'btn-measure-clearance', fn: 'toggleClearanceMode', altFn: null },
      { id: 'btn-measure-angle', fn: 'toggleThreePointAngleMode', altFn: 'toggleAngleMode' },
      { id: 'btn-measure-arc', fn: 'toggleArcRadiusMode', altFn: null }
    ];
    modeButtons.forEach(({ id, fn, altFn }) => {
      const btn = /** @type {any} */ (document.getElementById(id));
      if (!btn || btn._v4MeasureBound) return;
      btn._v4MeasureBound = true;
      btn.addEventListener('click', () => {
        const me = getMeasureEngine();
        const method = me && typeof me[fn] === 'function' ? me[fn] : (altFn && me && typeof me[altFn] === 'function' ? me[altFn] : null);
        const active = method ? method() : undefined;
        const isNowActive = typeof active === 'boolean' ? active : !btn.classList.contains('active');
        modeButtons.forEach((other) => {
          document.getElementById(other.id)?.classList?.toggle('active', other.id === id ? isNowActive : false);
        });
      });
    });

    // Dual-plane section controls + Secondary Offset Slider & Flip
    const btnDual = /** @type {any} */ (document.getElementById('btn-sec-dual'));
    if (btnDual && !btnDual._v4Bound) {
      btnDual._v4Bound = true;
      btnDual.addEventListener('click', () => invokeDualSectionToggle());
    }
    document.querySelectorAll?.('.sec-dual-axis-btn[data-dual-axis]').forEach((b) => {
      const btn = /** @type {any} */ (b);
      if (btn._v4Bound) return;
      btn._v4Bound = true;
      btn.addEventListener('click', () => {
        const axis = btn.dataset?.dualAxis || btn.getAttribute?.('data-dual-axis') || 'y';
        invokeDualSectionToggle(true, axis);
      });
    });

    const dualSlider = /** @type {any} */ (document.getElementById('sec-dual-slider'));
    if (dualSlider && !dualSlider._v4Bound) {
      dualSlider._v4Bound = true;
      dualSlider.addEventListener('input', () => {
        const pct = parseFloat(dualSlider.value);
        if (isFinite(pct)) {
          const ratio = Math.max(0, Math.min(1, pct / 100));
          getSectionEngine()?.setSecondaryOffset?.(ratio);
          const lbl = document.getElementById('sec-dual-offset-val');
          if (lbl) lbl.textContent = `${Math.round(pct)}%`;
        }
      });
    }

    const btnDualFlip = /** @type {any} */ (document.getElementById('btn-sec-dual-flip'));
    if (btnDualFlip && !btnDualFlip._v4Bound) {
      btnDualFlip._v4Bound = true;
      btnDualFlip.addEventListener('click', () => {
        getSectionEngine()?.flipSecondaryPlane?.();
        btnDualFlip.classList?.toggle('active');
      });
    }

    const tiltSlider = /** @type {any} */ (document.getElementById('sec-tilt-slider'));
    if (tiltSlider && !tiltSlider._v4Bound) {
      tiltSlider._v4Bound = true;
      tiltSlider.addEventListener('input', (/** @type {any} */ e) => {
        const raw = parseFloat(tiltSlider.value);
        invokeSectionTilt(raw, { snap: Boolean(isSectionTiltSnap15 || e?.shiftKey), step: 15 });
      });
    }

    const btnTiltSnap = /** @type {any} */ (document.getElementById('btn-sec-tilt-snap'));
    if (btnTiltSnap && !btnTiltSnap._v4Bound) {
      btnTiltSnap._v4Bound = true;
      btnTiltSnap.addEventListener('click', () => {
        isSectionTiltSnap15 = !isSectionTiltSnap15;
        btnTiltSnap.classList?.toggle('active', isSectionTiltSnap15);
        const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('sec-tilt-slider'));
        if (slider) {
          slider.step = isSectionTiltSnap15 ? '15' : '1';
          if (isSectionTiltSnap15) invokeSectionTilt(parseFloat(slider.value) || 0, { snap: true, step: 15 });
        }
      });
    }

    const btnTiltReset = /** @type {any} */ (document.getElementById('btn-sec-tilt-reset'));
    if (btnTiltReset && !btnTiltReset._v4Bound) {
      btnTiltReset._v4Bound = true;
      btnTiltReset.addEventListener('click', () => invokeSectionTilt(0));
    }

    // Side-panel Explode controls (#btn-explode-toggle, #explode-slider, #btn-explode-reset, #chk-explode-trails)
    const btnExplodeToggle = /** @type {any} */ (document.getElementById('btn-explode-toggle'));
    if (btnExplodeToggle && !btnExplodeToggle._v4Bound) {
      btnExplodeToggle._v4Bound = true;
      btnExplodeToggle.addEventListener('click', () => triggerExplodeCycle());
    }
    const explodeSlider = /** @type {any} */ (document.getElementById('explode-slider'));
    if (explodeSlider && !explodeSlider._v4Bound) {
      explodeSlider._v4Bound = true;
      explodeSlider.addEventListener('input', () => {
        const val = parseFloat(explodeSlider.value);
        if (isFinite(val)) {
          getExplodedView()?.setExplodeProgress?.(val, true);
          syncExplodeUi(val);
        }
      });
    }
    const btnExplodeReset = /** @type {any} */ (document.getElementById('btn-explode-reset'));
    if (btnExplodeReset && !btnExplodeReset._v4Bound) {
      btnExplodeReset._v4Bound = true;
      btnExplodeReset.addEventListener('click', () => {
        getExplodedView()?.animateExplodeTo?.(0);
      });
    }
    const chkExplodeTrails = /** @type {any} */ (document.getElementById('chk-explode-trails'));
    if (chkExplodeTrails && !chkExplodeTrails._v4Bound) {
      chkExplodeTrails._v4Bound = true;
      chkExplodeTrails.addEventListener('change', () => {
        getExplodedView()?.setTrailsActive?.(Boolean(chkExplodeTrails.checked));
      });
    }

    // Axial X/Y/Z Explode mode buttons
    document.querySelectorAll?.('.explode-mode-btn[data-explode-mode]').forEach((b) => {
      const btn = /** @type {any} */ (b);
      if (btn._v4Bound) return;
      btn._v4Bound = true;
      btn.addEventListener('click', () => {
        const mode = btn.dataset?.explodeMode || btn.getAttribute?.('data-explode-mode') || 'radial';
        selectExplodeMode(mode);
      });
    });

    // BOM export buttons
    const btnCsv = /** @type {any} */ (document.getElementById('btn-export-bom-csv'));
    if (btnCsv && !btnCsv._v4Bound) {
      btnCsv._v4Bound = true;
      btnCsv.addEventListener('click', () => getCadInteractions()?.exportBomCsv?.());
    }
    const btnCopy = /** @type {any} */ (document.getElementById('btn-copy-bom'));
    if (btnCopy && !btnCopy._v4Bound) {
      btnCopy._v4Bound = true;
      btnCopy.addEventListener('click', () => getCadInteractions()?.copyBomTable?.());
    }
  }

  function setupRealViewAndUnitPopovers() {
    if (typeof document === 'undefined') return;

    // RealView button & popover
    const btnRealView = /** @type {any} */ (document.getElementById('btn-realview'));
    if (btnRealView && !btnRealView._v4Bound) {
      btnRealView._v4Bound = true;
      btnRealView.addEventListener('click', () => {
        const rv = getRealView();
        if (rv && typeof rv.toggleRealViewMode === 'function') {
          const active = rv.toggleRealViewMode();
          btnRealView.classList?.toggle('active', Boolean(active));
          btnRealView.setAttribute?.('aria-pressed', active ? 'true' : 'false');
          toast(active ? 'RealView Studio: ON (PBR Reflections & Shadows)' : 'RealView Studio: OFF');
        }
      });
    }

    const btnRvMenu = /** @type {any} */ (document.getElementById('btn-realview-menu'));
    if (btnRvMenu && !btnRvMenu._v4Bound) {
      btnRvMenu._v4Bound = true;
      btnRvMenu.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        const pop = document.getElementById('realview-studio-popover');
        const isOpen = pop?.classList?.contains('open') || false;
        setRealViewPopoverOpen(!isOpen);
      });
    }

    document.querySelectorAll?.('.realview-scene-btn[data-realview-scene]').forEach((b) => {
      const btn = /** @type {any} */ (b);
      if (btn._v4Bound) return;
      btn._v4Bound = true;
      btn.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        const sceneId = btn.dataset?.realviewScene || btn.getAttribute?.('data-realview-scene') || 'industrial_dark';
        selectRealViewScene(sceneId);
      });
    });
    const rvSceneIdFallbacks = [
      { id: 'btn-rv-scene-light', scene: 'sw_studio_light' },
      { id: 'btn-rv-scene-dark', scene: 'industrial_dark' },
      { id: 'btn-rv-scene-showroom', scene: 'showroom' }
    ];
    rvSceneIdFallbacks.forEach(({ id, scene }) => {
      const btn = /** @type {any} */ (document.getElementById(id));
      if (btn && !btn._v4Bound) {
        btn._v4Bound = true;
        btn.addEventListener('click', (/** @type {any} */ e) => {
          e?.stopPropagation?.();
          selectRealViewScene(scene);
        });
      }
    });

    const chkSsao = /** @type {any} */ (document.getElementById('chk-ssao-toggle'));
    if (chkSsao && !chkSsao._v4Bound) {
      chkSsao._v4Bound = true;
      chkSsao.addEventListener('change', () => toggleSsaoControl(Boolean(chkSsao.checked)));
    }
    const btnSsao = /** @type {any} */ (document.getElementById('btn-ssao-toggle'));
    if (btnSsao && !btnSsao._v4Bound) {
      btnSsao._v4Bound = true;
      btnSsao.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        toggleSsaoControl();
      });
    }

    // Unit selector popover
    const btnUnits = /** @type {any} */ (document.getElementById('btn-units'));
    if (btnUnits && !btnUnits._v4Bound) {
      btnUnits._v4Bound = true;
      btnUnits.addEventListener('click', (/** @type {any} */ e) => {
        const pop = document.getElementById('unit-menu-popover');
        if (pop) {
          e?.stopPropagation?.();
          setUnitPopoverOpen(!pop.classList?.contains('open'));
        } else {
          cycleUnitsMulti();
        }
      });
    }
    document.querySelectorAll?.('.unit-menu-item[data-unit]').forEach((b) => {
      const item = /** @type {any} */ (b);
      if (item._v4Bound) return;
      item._v4Bound = true;
      item.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        const unit = item.dataset?.unit || item.getAttribute?.('data-unit') || 'mm';
        store.set('currentUnit', unit);
        syncUnitUi(unit);
        savePreferences({ defaultUnit: unit });
        setUnitPopoverOpen(false);
      });
    });

    // Outside click dismissal for popovers
    document.addEventListener?.('click', (e) => {
      const target = /** @type {Node | null} */ (e?.target || null);
      const unitPop = document.getElementById('unit-menu-popover');
      const unitWrap = document.getElementById('unit-selector-wrap');
      if (unitPop?.classList?.contains('open') && (!unitWrap || !target || !unitWrap.contains?.(target))) {
        setUnitPopoverOpen(false);
      }
      const rvPop = document.getElementById('realview-studio-popover');
      if (
        rvPop?.classList?.contains('open') &&
        target &&
        target !== rvPop &&
        target !== btnRvMenu &&
        !rvPop.contains?.(target) &&
        !btnRvMenu?.contains?.(target)
      ) {
        setRealViewPopoverOpen(false);
      }
    });
  }

  // =========================================================================
  // 10. Analysis, Blueprint & P0 #2 Clean 3D Model Export
  // =========================================================================
  function setupAnalysisAndExportListeners() {
    if (typeof document === 'undefined') return;

    const bind = (/** @type {string} */ id, /** @type {(e: any) => void} */ fn, evt = 'click') => {
      const el = /** @type {any} */ (document.getElementById(id));
      if (!el || el._v4AnalysisBound) return;
      el._v4AnalysisBound = true;
      el.addEventListener(evt, fn);
    };

    bind('btn-run-collision', () => getCadAnalysis()?.checkCollisions?.());
    bind('btn-toggle-com', () => getCadAnalysis()?.toggleCenterOfMass?.());
    bind('btn-toggle-draft', () => getCadAnalysis()?.toggleDraftAngle?.());
    bind('btn-preview-blueprint', () => getBlueprintEngine()?.openBlueprintPreview?.());
    bind('btn-generate-blueprint', () => getBlueprintEngine()?.downloadPng?.());
    bind('btn-blueprint-pdf', () => getBlueprintEngine()?.downloadPdf?.());
    bind('btn-blueprint-svg', () => getBlueprintEngine()?.downloadSvg?.());
    bind('btn-close-blueprint-modal', () => {
      getBlueprintEngine()?.closeBlueprintPreview?.();
      reportInputFocus(false);
    });
    bind('blueprint-preview-modal', (e) => {
      if (e?.target?.id === 'blueprint-preview-modal') {
        getBlueprintEngine()?.closeBlueprintPreview?.();
        reportInputFocus(false);
      }
    });
    bind('btn-bp-proj-first', () => getBlueprintEngine()?.refreshBlueprintPreview?.({ projection: 'first' }));
    bind('btn-bp-proj-third', () => getBlueprintEngine()?.refreshBlueprintPreview?.({ projection: 'third' }));
    bind('btn-bp-hlr-dashed', () => getBlueprintEngine()?.refreshBlueprintPreview?.({ showHiddenLines: true }));
    bind('btn-bp-hlr-clean', () => getBlueprintEngine()?.refreshBlueprintPreview?.({ showHiddenLines: false }));
    bind('btn-bp-export-png', () => getBlueprintEngine()?.downloadPng?.());
    bind('btn-bp-export-pdf', () => getBlueprintEngine()?.downloadPdf?.());
    bind('btn-bp-export-svg', () => getBlueprintEngine()?.downloadSvg?.());

    bind('btn-draft-plane-xy', () => getCadAnalysis()?.setPullPlane?.('XY'));
    bind('btn-draft-plane-yz', () => getCadAnalysis()?.setPullPlane?.('YZ'));
    bind('btn-draft-plane-zx', () => getCadAnalysis()?.setPullPlane?.('ZX'));
    bind('btn-draft-flip', () => getCadAnalysis()?.flipPullDirection?.());
    bind('btn-flip-draft-pull', () => getCadAnalysis()?.flipPullDirection?.());
    bind('btn-draft-pick-face', () => {
      const a = getCadAnalysis();
      if (a?.isPickingFace?.()) a.stopFacePicking?.();
      else a?.startFacePicking?.();
    });
    bind('draft-plane-select', (e) => getCadAnalysis()?.setPullPlane?.(e?.target?.value), 'change');
    bind('draft-angle-slider', (e) => {
      const val = parseFloat(e?.target?.value);
      if (!isNaN(val)) getCadAnalysis()?.setDraftThreshold?.(val);
    }, 'input');

    bind('btn-toggle-overhang', () => {
      const btn = document.getElementById('btn-toggle-overhang');
      const active = getCadAnalysis()?.toggleOverhangHeatmap?.();
      btn?.classList?.toggle('active', typeof active === 'boolean' ? active : !btn.classList.contains('active'));
    });
    bind('overhang-angle-slider', (e) => {
      const val = parseFloat(e?.target?.value);
      if (!isNaN(val)) {
        const badge = document.getElementById('overhang-angle-val');
        if (badge) badge.textContent = `${val}°`;
        getCadAnalysis()?.setOverhangThreshold?.(val);
      }
    }, 'input');
    bind('overhang-axis-select', (e) => getCadAnalysis()?.setOverhangAxis?.(e?.target?.value), 'change');
    bind('btn-toggle-manifold', () => {
      const btn = document.getElementById('btn-toggle-manifold');
      const active = getCadAnalysis()?.toggleManifoldEdges?.();
      btn?.classList?.toggle('active', typeof active === 'boolean' ? active : !btn.classList.contains('active'));
    });

    // P0 #2: Clean 3D Export via injected exportCadModel(modelGroup, format, fileName)
    document.querySelectorAll?.('.model-export-btn[data-export-format]').forEach((b) => {
      const btn = /** @type {any} */ (b);
      if (btn._v4ExportBound) return;
      btn._v4ExportBound = true;
      btn.addEventListener('click', async () => {
        const format = btn.getAttribute('data-export-format') || 'stl';
        const modelGroup = getModelGroup();
        const exportFn = deps.exportCadModel;
        if (typeof exportFn !== 'function') {
          toast('Model exporter is not ready.');
          return;
        }
        if (!modelGroup) {
          toast('No 3D model loaded to export.');
          return;
        }
        btn.disabled = true;
        try {
          const modelName = store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
          await exportFn(modelGroup, format, modelName);
        } catch (/** @type {any} */ err) {
          toast(`Export error: ${(err && err.message) || 'Failed to export 3D model'}`);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  // =========================================================================
  // 11. Theme Switcher (Preserves RealView Backdrop Gradient!)
  // =========================================================================
  /** @param {'dark'|'light'} [targetTheme] @param {{ silent?: boolean }} [options] */
  function toggleTheme(targetTheme, options) {
    activeTheme = targetTheme || (activeTheme === 'dark' ? 'light' : 'dark');
    const isLight = activeTheme === 'light';

    applyDomThemeAttributes(activeTheme);
    store.set('theme', activeTheme);

    const rv = getRealView();
    if (rv && typeof rv.updateThemeLighting === 'function') {
      rv.updateThemeLighting(isLight);
    }

    // Only set flat scene background when RealView is NOT active (preserves RealView gradient backdrop!)
    const isRealViewOn = Boolean(rv && typeof rv.isActive === 'function' && rv.isActive());
    const scene = getScene();
    if (scene && !isRealViewOn) {
      scene.background = new THREE.Color(isLight ? 0xf1f4f9 : 0x111317);
    }

    const gridHelper = getGridHelper();
    if (gridHelper && gridHelper.material) {
      const gridColor = new THREE.Color(isLight ? 0xcbd5e1 : 0x262b35);
      const centerColor = new THREE.Color(0xea580c);
      if (Array.isArray(gridHelper.material)) {
        if (gridHelper.material[0]?.color) gridHelper.material[0].color.copy(centerColor);
        if (gridHelper.material[1]?.color) gridHelper.material[1].color.copy(gridColor);
      } else if (gridHelper.material.color) {
        gridHelper.material.color.copy(gridColor);
      }
    }

    if (typeof document !== 'undefined') {
      const sunIcon = document.getElementById('theme-icon-sun');
      const moonIcon = document.getElementById('theme-icon-moon');
      const themeBtn = document.getElementById('btn-theme-switch');
      const label = document.getElementById('theme-btn-label');
      if (sunIcon && moonIcon) {
        sunIcon.style.display = isLight ? 'none' : 'block';
        moonIcon.style.display = isLight ? 'block' : 'none';
      }
      if (themeBtn) {
        themeBtn.title = isLight ? 'Switch to Industrial Dark Workbench' : 'Switch to Studio Light Workbench';
      }
      if (label) label.textContent = isLight ? 'Light' : 'Dark';
    }

    if (isBoundingBoxActive && bboxHelperGroup) {
      const bboxColorHex = isLight ? 0xea580c : 0xf97316;
      bboxHelperGroup.traverse((child) => {
        const ls = /** @type {any} */ (child);
        if (ls?.isLineSegments && ls.material?.color?.setHex) {
          ls.material.color.setHex(bboxColorHex);
        }
      });
    }

    savePreferences({ theme: activeTheme });
    reqRender(3);
    if (!(options && options.silent)) {
      toast(`Theme: ${isLight ? 'Studio Light Workbench' : 'Industrial Dark Workbench'}`);
    }
    return activeTheme;
  }

  // =========================================================================
  // 12. 3D Bounding Envelope Overlay
  // =========================================================================
  function disposeBboxGroupChildren() {
    if (!bboxHelperGroup) return;
    bboxHelperGroup.traverse((child) => {
      const obj = /** @type {any} */ (child);
      if (obj.geometry && typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (m?.map && typeof m.map.dispose === 'function') m.map.dispose();
          if (typeof m?.dispose === 'function') m.dispose();
        });
      }
    });
    bboxHelperGroup.clear();
  }

  /** @param {boolean} [enable] */
  function toggleBoundingBox(enable) {
    isBoundingBoxActive = enable !== undefined ? Boolean(enable) : !isBoundingBoxActive;
    if (typeof document !== 'undefined') {
      document.getElementById('btn-bbox-hud')?.classList?.toggle('active', isBoundingBoxActive);
    }

    const scene = getScene();
    if (!bboxHelperGroup && scene) {
      bboxHelperGroup = new THREE.Group();
      bboxHelperGroup.name = 'bboxCalloutGroup';
      scene.add(bboxHelperGroup);
    }
    if (!bboxHelperGroup) return isBoundingBoxActive;

    disposeBboxGroupChildren();

    const modelGroup = getModelGroup();
    if (!isBoundingBoxActive || !modelGroup) {
      reqRender(2);
      return isBoundingBoxActive;
    }

    const box = new THREE.Box3().setFromObject(modelGroup);
    if (box.isEmpty()) return isBoundingBoxActive;

    const bboxColorHex = activeTheme === 'light' ? 0xea580c : 0xf97316;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    const boxGeom = new THREE.BoxGeometry(size.x, size.y, size.z);
    const boxEdges = new THREE.EdgesGeometry(boxGeom);
    boxGeom.dispose();
    const boxMat = new THREE.LineBasicMaterial({
      color: bboxColorHex,
      transparent: true,
      opacity: 0.9
    });
    const boxLine = new THREE.LineSegments(boxEdges, boxMat);
    boxLine.position.copy(center);
    bboxHelperGroup.add(boxLine);

    const unit = store.get('currentUnit') || 'mm';
    const dimX = formatLength(size.x, unit);
    const dimY = formatLength(size.y, unit);
    const dimZ = formatLength(size.z, unit);

    if (typeof deps.createTextSprite === 'function') {
      const sX = deps.createTextSprite(`X: ${dimX}`);
      sX.position.set(center.x, box.min.y - 4, box.max.z + 4);
      bboxHelperGroup.add(sX);

      const sY = deps.createTextSprite(`Y: ${dimY}`);
      sY.position.set(box.max.x + 4, center.y, box.max.z + 4);
      bboxHelperGroup.add(sY);

      const sZ = deps.createTextSprite(`Z: ${dimZ}`);
      sZ.position.set(box.max.x + 4, box.min.y - 4, center.z);
      bboxHelperGroup.add(sZ);
    }

    reqRender(2);
    return isBoundingBoxActive;
  }

  // =========================================================================
  // 13. Explode Tool State & Global Keyboard Shortcuts
  // =========================================================================
  /** @param {string} [format] @param {number} [meshCount] */
  function isSingleBodyStlModel(format, meshCount) {
    const curFormat = format || store.get('activeCadFormat') || 'STEP';
    const count = meshCount !== undefined ? meshCount : getModelBodies().length || 1;
    return String(curFormat).toUpperCase() === 'STL' && count <= 1;
  }

  /** @param {string} [format] @param {number} [meshCount] */
  function updateExplodeToolState(format, meshCount) {
    if (typeof document === 'undefined') return;
    const btnExplode = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-explode'));
    if (!btnExplode) return;

    const count = meshCount !== undefined ? meshCount : getModelBodies().length;
    const isSingleStl = isSingleBodyStlModel(format, count);

    if (isSingleStl) {
      btnExplode.disabled = true;
      btnExplode.setAttribute('disabled', 'true');
      btnExplode.classList.add('disabled');
      btnExplode.style.opacity = '0.4';
      btnExplode.style.pointerEvents = 'none';
      btnExplode.style.cursor = 'not-allowed';
      btnExplode.title = 'Exploded view requires a multi-body assembly';
    } else if (count > 1) {
      btnExplode.disabled = false;
      btnExplode.removeAttribute('disabled');
      btnExplode.classList.remove('disabled');
      btnExplode.style.opacity = '1';
      btnExplode.style.pointerEvents = 'auto';
      btnExplode.style.cursor = 'pointer';
      btnExplode.title = 'Exploded Assembly View [X]';
    } else {
      btnExplode.disabled = false;
      btnExplode.removeAttribute('disabled');
      btnExplode.classList.remove('disabled');
      btnExplode.style.opacity = '0.45';
      btnExplode.style.pointerEvents = 'auto';
      btnExplode.style.cursor = 'pointer';
      btnExplode.title = 'Exploded View (Requires Assembly with 2+ parts)';
    }
  }

  function setupKeyboardShortcuts() {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;

    const PERSIAN_DIGIT_MAP = /** @type {Record<string, string>} */ ({
      '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
      '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9'
    });

    const onKeyDown = (/** @type {KeyboardEvent} */ e) => {
      if (!e) return;
      const code = e.code || '';
      const rawKey = e.key || '';
      const normKey = PERSIAN_DIGIT_MAP[rawKey] || rawKey.toLowerCase();

      // Ctrl+K / Cmd+K: Toggle Command Palette (layout-independent via e.code)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (code === 'KeyK' || normKey === 'k')) {
        e.preventDefault?.();
        toggleCommandPalette();
        return;
      }

      // Ctrl+Shift+C: Instant 2x Studio Render Quick Copy (layout-independent via e.code)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (code === 'KeyC' || normKey === 'c')) {
        e.preventDefault?.();
        getCaptureStudio()?.quickCopyStudioRender?.();
        return;
      }

      // Hierarchical Escape (works even when input is focused inside palette/modals)
      if (code === 'Escape' || rawKey === 'Escape') {
        e.preventDefault?.();
        handleEscapeKey();
        return;
      }

      // Skip single-key shortcuts when typing in editable text inputs
      if (isEditableElement(e.target)) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // Space: Immediate QuickLook close unless in text input
      if (code === 'Space' || rawKey === ' ') {
        e.preventDefault?.();
        postHost({ type: 'REQUEST_CLOSE_PREVIEW', action: 'REQUEST_CLOSE_PREVIEW' });
        return;
      }

      // '?' / Persian '؟' / Shift+Slash: Shortcuts modal
      if (rawKey === '?' || rawKey === '؟' || (e.shiftKey && code === 'Slash')) {
        e.preventDefault?.();
        toggleShortcutsModal();
        return;
      }

      // 1. Layout-independent physical key matching (e.code FIRST: English + Persian FA)
      switch (code) {
        case 'Digit1':
        case 'Numpad1':
          triggerStandardView('iso');
          return;
        case 'Digit2':
        case 'Numpad2':
          triggerStandardView('top');
          return;
        case 'Digit3':
        case 'Numpad3':
          triggerStandardView('front');
          return;
        case 'Digit4':
        case 'Numpad4':
          triggerStandardView('right');
          return;
        case 'KeyF':
        case 'KeyR':
          triggerFitView();
          return;
        case 'KeyE':
          triggerEdgesToggle();
          return;
        case 'KeyW':
          triggerWireframeToggle();
          return;
        case 'KeyO':
          document.getElementById('vc-btn-persp')?.click();
          return;
        case 'KeyU':
          cycleUnitsMulti();
          return;
        case 'KeyB':
          toggleBoundingBox();
          return;
        case 'KeyT':
          toggleDrawer('tree');
          return;
        case 'KeyM':
          toggleDrawer('measure');
          return;
        case 'KeyS':
          toggleDrawer('section');
          return;
        case 'KeyP':
          toggleDrawer('mass');
          return;
        case 'KeyA':
          toggleDrawer('analysis');
          return;
        case 'KeyK':
          toggleDrawer('export');
          return;
        case 'KeyX':
          triggerExplodeCycle();
          return;
        case 'KeyC':
          if (store.get('isMeasureActive')) {
            getMeasureEngine()?.clearActiveMeasurement?.(true);
          }
          return;
        default:
          break;
      }

      // 2. Fallback to normalized e.key (supports synthetic key-only events & Persian digits)
      switch (normKey) {
        case '1':
          triggerStandardView('iso');
          break;
        case '2':
          triggerStandardView('top');
          break;
        case '3':
          triggerStandardView('front');
          break;
        case '4':
          triggerStandardView('right');
          break;
        case 'r':
        case 'f':
          triggerFitView();
          break;
        case 'e':
          triggerEdgesToggle();
          break;
        case 'w':
          triggerWireframeToggle();
          break;
        case 'o':
          document.getElementById('vc-btn-persp')?.click();
          break;
        case 'u':
          cycleUnitsMulti();
          break;
        case 'b':
          toggleBoundingBox();
          break;
        case 't':
          toggleDrawer('tree');
          break;
        case 'm':
          toggleDrawer('measure');
          break;
        case 's':
          toggleDrawer('section');
          break;
        case 'p':
          toggleDrawer('mass');
          break;
        case 'a':
          toggleDrawer('analysis');
          break;
        case 'k':
          toggleDrawer('export');
          break;
        case 'x':
          triggerExplodeCycle();
          break;
        case 'c':
          if (store.get('isMeasureActive')) {
            getMeasureEngine()?.clearActiveMeasurement?.(true);
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    unsubscribers.push(() => window.removeEventListener('keydown', onKeyDown));
  }

  // =========================================================================
  // 14. CadStore Reactive Subscriptions & Init
  // =========================================================================
  function setupCadStoreSubscriptions() {
    if (cadStoreSubscriptionsBound) return;
    cadStoreSubscriptionsBound = true;

    unsubscribers.push(
      store.on('unitChanged', (/** @type {any} */ payload) => {
        const unit = payload?.value || store.get('currentUnit');
        syncUnitUi(unit);
        savePreferences({ defaultUnit: unit });
      })
    );
    unsubscribers.push(
      store.on('displayModeChanged', (/** @type {any} */ payload) => {
        const mode = payload?.value || store.get('displayMode') || 'shaded_edges';
        syncDisplayModeToolbarUi(mode);
      })
    );
    unsubscribers.push(
      store.on('modelLoaded', (/** @type {any} */ payload) => {
        const count = typeof payload?.bodyCount === 'number' ? payload.bodyCount : getModelBodies().length;
        updateExplodeToolState(undefined, count);
        applyDefaultDrawerForModel(count);
        updateBoundingBoxBadge();
        if (isBoundingBoxActive) toggleBoundingBox(true);
      })
    );
    unsubscribers.push(
      store.on('sectionChanged', (/** @type {any} */ payload) => {
        syncSectionV31Ui(payload);
      })
    );
    unsubscribers.push(
      store.on('explodeChanged', (/** @type {any} */ payload) => {
        const pct = typeof payload?.percent === 'number'
          ? payload.percent
          : (typeof payload?.value === 'number' ? payload.value : store.get('currentExplodePercent'));
        if (typeof pct === 'number') {
          syncExplodeUi(pct);
        }
        updateExplodeToolState();
      })
    );
  }

  function restoreSavedPreferences() {
    const prefs = loadPreferences();
    isApplyingSavedPrefs = true;
    try {
      activeTheme = prefs.theme === 'light' ? 'light' : 'dark';
      applyDomThemeAttributes(activeTheme);
      if (activeTheme === 'light') {
        toggleTheme('light', { silent: true });
      }
      if (prefs.defaultUnit && prefs.defaultUnit !== store.get('currentUnit')) {
        store.set('currentUnit', prefs.defaultUnit);
      }
      syncUnitUi(prefs.defaultUnit || 'mm');
      if (prefs.showHlrEdges === false) {
        delegateDisplayMode('shaded', { silent: true });
      }
      if (prefs.defaultCameraMode === 'persp') {
        getCameraFraming()?.setProjectionMode?.('persp', true);
      }
    } finally {
      isApplyingSavedPrefs = false;
    }
  }

  function init() {
    const initialPrefs = loadPreferences();
    activeTheme = initialPrefs.theme === 'light' ? 'light' : 'dark';
    applyDomThemeAttributes(activeTheme);

    initToolbarControls();
    createDrawerStructure();
    setupCommandPalette();
    setupRealViewAndUnitPopovers();
    setupMeasureAndSectionControls();
    setupAnalysisAndExportListeners();

    const themeBtn = /** @type {any} */ (document.getElementById('btn-theme-switch'));
    if (themeBtn && !themeBtn._v4ThemeBound) {
      themeBtn._v4ThemeBound = true;
      themeBtn.addEventListener('click', () => toggleTheme());
    }
    const bboxBtn = /** @type {any} */ (document.getElementById('btn-bbox-hud'));
    if (bboxBtn && !bboxBtn._v4BboxBound) {
      bboxBtn._v4BboxBound = true;
      bboxBtn.addEventListener('click', () => toggleBoundingBox());
    }

    setupKeyboardShortcuts();
    setupCadStoreSubscriptions();
    restoreSavedPreferences();
    setupHostMessageListeners();
    updateExplodeToolState();
    getAutoUpdater()?.bindDomListeners?.();
    getCadInteractions()?.init?.();
  }

  function dispose() {
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      try {
        fn?.();
      } catch (_) {
        // ignore
      }
    }
    disposeBboxGroupChildren();
    if (bboxHelperGroup) {
      getScene()?.remove?.(bboxHelperGroup);
      bboxHelperGroup = null;
    }
    cadStoreSubscriptionsBound = false;
  }

  return {
    init,
    initToolbarControls,
    dispose,
    openDrawer,
    closeDrawer,
    toggleDrawer,
    switchDrawerTab,
    isDrawerOpen: () => isDrawerOpen,
    getActiveTab: () => activeTab,
    getActiveTheme: () => activeTheme,
    toggleTheme,
    toggleBoundingBox,
    updateBoundingBoxBadge,
    updateExplodeToolState,
    triggerExplodeCycle,
    syncExplodeUi,
    isSingleBodyStlModel,
    isEditableElement,
    selectExplodeMode,
    openCommandPalette,
    closeCommandPalette,
    toggleCommandPalette,
    isCommandPaletteOpen: () => isCmdPaletteOpen,
    openShortcutsModal,
    closeShortcutsModal,
    toggleShortcutsModal,
    isShortcutsModalOpen: () => isShortcutsModalOpen,
    handleEscapeKey,
    handleHostMessage,
    resetUiForNewModel,
    selectRealViewScene,
    toggleSsaoControl,
    cycleUnitsMulti,
    syncUnitUi,
    applyDefaultDrawerForModel,
    getDrawerWidthPx,
    isInputFocused: () => _isInputFocused,
    setInputFocused: reportInputFocus
  };
}
