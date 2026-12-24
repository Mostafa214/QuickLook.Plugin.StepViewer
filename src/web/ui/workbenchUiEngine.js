/**
 * QuickLook CAD Studio v4 - Unified Workbench UI, Toolbar, Command Palette,
 * Hierarchical Esc & Host IPC Engine (ES module, Three.js 0.187.0)
 *
 * - Toolbar controls & hotkeys (1-4, E, W, R, F, G, H, N, D, V, Tab/], Shift+1..5, Auto-Rotate).
 * - Multi-tool coexistence across Section, Measure, Explode, Capture & Drawing.
 * - Collapsible/resizable Inspector Drawer (320px..480px) with active tool status dots.
 * - View & Scene Controls Popover + RealView Studio 5-preset & lighting/blur/reflectivity popover.
 * - No duplicate setDisplayMode(): delegates exclusively to displayModes.js.
 * - All HUD bbox & unit formatting routed through cadStore.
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
import { renderCadIcon } from './cadIcons.js';

const PREFS_KEY = 'quicklook_cad_prefs_v1';
const LEGACY_THEME_KEY = 'quicklook_stp_theme';
const INPUT_MODE_STORAGE_KEY = 'stepviewer_input_mode';

const DRAWER_MIN_WIDTH_PX = 320;
const DRAWER_MAX_WIDTH_PX = 480;
const DRAWER_DEFAULT_WIDTH_PX = 360;

const REALVIEW_SCENE_LABELS = Object.freeze({
  sw_studio_light: '3-Point Light',
  industrial_dark: 'Dark Studio',
  showroom: 'Showroom',
  warm_workshop: 'Warm Workshop',
  white_cyclorama: 'White Cove'
});

const DISPLAY_MODE_LABELS = Object.freeze({
  shaded_edges: 'Shaded + B-Rep Edges',
  shaded: 'Shaded (No Edges)',
  wireframe: 'Wireframe Mesh',
  hlr: 'Hidden Line Removed (HLR)',
  matcap: 'Matcap Studio Clay',
  zebra: 'Zebra Continuity Stripes',
  xray_all: 'X-Ray All Bodies'
});

const MATCAP_PRESET_IDS = ['industrial_clay', 'red_wax', 'chrome_inspect', 'studio_ceramic'];
const ORBIT_MODES = ['free', 'turntable'];
const INPUT_MODES = ['mouse', 'trackpad'];
const UP_AXIS_MODES = ['auto', 'Y', 'Z', 'X'];
const EDGE_STYLE_MODES = ['auto', 'dark', 'light', 'subtle'];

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

/** @param {string} [fileName] */
function inferCadFormatLabel(fileName) {
  if (!fileName || typeof fileName !== 'string') return 'STEP';
  const ext = fileName.trim().toLowerCase().split('.').pop();
  if (ext === 'sldprt') return 'SLDPRT';
  if (ext === 'sldasm') return 'SLDASM';
  if (ext === 'stl') return 'STL';
  if (ext === 'iges' || ext === 'igs') return 'IGES';
  if (ext === '3mf') return '3MF';
  if (ext === 'obj') return 'OBJ';
  if (ext === 'ply') return 'PLY';
  if (ext === 'glb') return 'GLB';
  if (ext === 'gltf') return 'GLTF';
  if (ext === 'brep') return 'BREP';
  return 'STEP';
}

/**
 * Create the v4 Workbench UI engine with dependency injection (no static ../tools/* imports).
 * @param {Record<string, any>} [deps]
 */
export function createWorkbenchUI(deps = {}) {
  const store = deps.store || cadStore;
  const activeStateRegistry = deps.activeStateRegistry || null;

  /** @type {'dark'|'light'} */
  let activeTheme = 'dark';
  let isDrawerOpen = false;
  let activeTab = 'tree';
  let drawerWidthPx = DRAWER_DEFAULT_WIDTH_PX;
  let isBoundingBoxActive = false;
  let isCleanHudMode = false;
  let isHintsExpanded = true;
  let isBadgeCollapsed = false;
  let activeMatcapPreset = 'industrial_clay';
  let activeZebraFreq = 22;
  /** @type {'horizontal'|'vertical'} */
  let activeZebraDirection = 'horizontal';
  let activeRealViewEnvRot = 0;
  let activeRealViewFloorBlur = 0.35;
  let activeRealViewFloorRefl = 0.40;
  let isRealViewActiveState = false;
  /** @type {'mouse'|'trackpad'} */
  let activeInputMode = 'mouse';
  /** @type {THREE.Group | null} */
  let bboxHelperGroup = null;
  let isApplyingSavedPrefs = false;
  let isCmdPaletteOpen = false;
  let isShortcutsModalOpen = false;
  let cmdPaletteSelectedIndex = 0;
  /** @type {Array<{id:string,category:string,label:string,shortcut:string,iconSvg?:string,action:Function}>} */
  let filteredCommands = [];
  let isSectionTiltSnap15 = false;
  let userPausedMeasure = false;
  let userPausedSection = false;
  let _isInputFocused = false;
  let _captureSpace = false;
  let _captureArrows = false;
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
      return deps.postHostMessage(payload) !== false;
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

  function getReferenceGeometryEngine() {
    return deps.referenceGeometryEngine || store.get('referenceGeometryEngine') || null;
  }

  function getAutoUpdater() {
    return deps.autoUpdater || null;
  }

  function getMaterialsEngine() {
    return deps.materialsEngine || null;
  }

  function getRendererCore() {
    return (typeof deps.getRendererCore === 'function' ? deps.getRendererCore() : deps.rendererCore) || null;
  }

  function getViewCubeEngine() {
    return (
      (typeof deps.getViewCubeEngine === 'function' ? deps.getViewCubeEngine() : deps.viewCubeEngine) ||
      getRendererCore()?.viewCubeEngine ||
      null
    );
  }

  function getCamera() {
    return (
      (typeof deps.getCamera === 'function' ? deps.getCamera() : deps.camera) ||
      getRendererCore()?.getCamera?.() ||
      store.get('camera') ||
      null
    );
  }

  function getControls() {
    return (
      (typeof deps.getControls === 'function' ? deps.getControls() : deps.controls) ||
      getRendererCore()?.getControls?.() ||
      store.get('controls') ||
      null
    );
  }

  // =========================================================================
  // 1. Preferences & Early CSP-Safe Theme Bootstrap
  // =========================================================================
  function clampDrawerWidth(/** @type {unknown} */ val) {
    const n = Number(val);
    if (!isFinite(n) || n <= 0) return DRAWER_DEFAULT_WIDTH_PX;
    return Math.max(DRAWER_MIN_WIDTH_PX, Math.min(DRAWER_MAX_WIDTH_PX, Math.round(n)));
  }

  function loadPreferences() {
    const defaults = {
      defaultUnit: 'mm',
      showHlrEdges: true,
      defaultCameraMode: 'ortho',
      theme: 'dark',
      gridVisible: true,
      contactShadowVisible: true,
      originAxesVisible: false,
      viewCubeVisible: true,
      triadVisible: true,
      orbitMode: 'free',
      inputMode: 'mouse',
      upAxisMode: 'auto',
      edgeStyle: 'auto',
      drawerWidthPx: DRAWER_DEFAULT_WIDTH_PX,
      hintsExpanded: true,
      realViewScene: 'industrial_dark',
      envRotation: 0,
      realViewFloorBlur: 0.35,
      realViewFloorReflectivity: 0.40,
      matcapPreset: 'industrial_clay',
      zebraFreq: 22,
      zebraDirection: 'horizontal'
    };
    try {
      const storage = typeof localStorage !== 'undefined' && localStorage ? localStorage : null;
      const raw = storage ? storage.getItem(PREFS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : {};
      let fallbackTheme = 'dark';
      let persistedInputMode = defaults.inputMode;
      if (storage) {
        const legacyTheme = storage.getItem(LEGACY_THEME_KEY);
        if (legacyTheme === 'light' || legacyTheme === 'dark') fallbackTheme = legacyTheme;
        const storedInput = String(storage.getItem(INPUT_MODE_STORAGE_KEY) || '').toLowerCase();
        if (INPUT_MODES.includes(storedInput)) persistedInputMode = storedInput;
        else if (INPUT_MODES.includes(parsed.inputMode)) persistedInputMode = parsed.inputMode;
      } else if (INPUT_MODES.includes(parsed.inputMode)) {
        persistedInputMode = parsed.inputMode;
      }
      const rvScene = typeof parsed.realViewScene === 'string' && Object.prototype.hasOwnProperty.call(REALVIEW_SCENE_LABELS, parsed.realViewScene)
        ? parsed.realViewScene
        : defaults.realViewScene;
      const envRot = Number(parsed.envRotation);
      const floorBlur = Number(parsed.realViewFloorBlur);
      const floorRefl = Number(parsed.realViewFloorReflectivity);
      const zFreq = Number(parsed.zebraFreq);
      return {
        defaultUnit: SUPPORTED_UNITS.includes(parsed.defaultUnit) ? parsed.defaultUnit : defaults.defaultUnit,
        showHlrEdges: typeof parsed.showHlrEdges === 'boolean' ? parsed.showHlrEdges : defaults.showHlrEdges,
        defaultCameraMode: parsed.defaultCameraMode === 'persp' ? 'persp' : defaults.defaultCameraMode,
        theme: parsed.theme === 'light' || parsed.theme === 'dark' ? parsed.theme : fallbackTheme,
        gridVisible: typeof parsed.gridVisible === 'boolean' ? parsed.gridVisible : defaults.gridVisible,
        contactShadowVisible: typeof parsed.contactShadowVisible === 'boolean' ? parsed.contactShadowVisible : defaults.contactShadowVisible,
        originAxesVisible: typeof parsed.originAxesVisible === 'boolean' ? parsed.originAxesVisible : defaults.originAxesVisible,
        viewCubeVisible: typeof parsed.viewCubeVisible === 'boolean' ? parsed.viewCubeVisible : defaults.viewCubeVisible,
        triadVisible: typeof parsed.triadVisible === 'boolean' ? parsed.triadVisible : defaults.triadVisible,
        orbitMode: ORBIT_MODES.includes(parsed.orbitMode) ? parsed.orbitMode : defaults.orbitMode,
        inputMode: persistedInputMode,
        upAxisMode: UP_AXIS_MODES.includes(parsed.upAxisMode) ? parsed.upAxisMode : defaults.upAxisMode,
        edgeStyle: EDGE_STYLE_MODES.includes(parsed.edgeStyle) ? parsed.edgeStyle : defaults.edgeStyle,
        drawerWidthPx: parsed.drawerWidthPx !== undefined ? clampDrawerWidth(parsed.drawerWidthPx) : defaults.drawerWidthPx,
        hintsExpanded: typeof parsed.hintsExpanded === 'boolean' ? parsed.hintsExpanded : defaults.hintsExpanded,
        realViewScene: rvScene,
        envRotation: isFinite(envRot) ? Math.max(0, Math.min(360, envRot)) : defaults.envRotation,
        realViewFloorBlur: isFinite(floorBlur) ? Math.max(0, Math.min(1, floorBlur)) : defaults.realViewFloorBlur,
        realViewFloorReflectivity: isFinite(floorRefl) ? Math.max(0, Math.min(1, floorRefl)) : defaults.realViewFloorReflectivity,
        matcapPreset: MATCAP_PRESET_IDS.includes(parsed.matcapPreset) ? parsed.matcapPreset : defaults.matcapPreset,
        zebraFreq: isFinite(zFreq) ? Math.max(6, Math.min(48, zFreq)) : defaults.zebraFreq,
        zebraDirection: parsed.zebraDirection === 'vertical' ? 'vertical' : defaults.zebraDirection
      };
    } catch (_) {
      return defaults;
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
  // 2. Display Mode Delegation (Zero Duplicate setDisplayMode, delegates to displayModes.js)
  // =========================================================================
  /**
   * Delegate display mode changes exclusively to displayModes.js.
   * @param {string} mode
   * @param {{ silent?: boolean }} [options]
   */
  function delegateDisplayMode(mode, options) {
    const dm = getDisplayModes();
    const dmResult = dm && typeof dm.setDisplayMode === 'function' ? dm.setDisplayMode(mode) : null;
    const nextMode = dmResult || store.set('displayMode', mode);
    if (store.get('displayMode') !== nextMode) {
      store.set('displayMode', nextMode);
    }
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
    const dmButtons = [
      { id: 'btn-dm-shaded-edges', dm: 'shaded_edges' },
      { id: 'btn-dm-shaded', dm: 'shaded' },
      { id: 'btn-dm-wireframe', dm: 'wireframe' },
      { id: 'btn-dm-hlr', dm: 'hlr' },
      { id: 'btn-dm-matcap', dm: 'matcap' },
      { id: 'btn-dm-zebra', dm: 'zebra' },
      { id: 'btn-dm-xray-all', dm: 'xray_all' }
    ];
    for (const item of dmButtons) {
      const btn = document.getElementById(item.id);
      if (btn) {
        const isActive = mode === item.dm;
        btn.classList?.toggle('active', isActive);
        btn.setAttribute?.('aria-pressed', isActive ? 'true' : 'false');
      }
    }
    const matcapRow = document.getElementById('view-matcap-row');
    if (matcapRow) matcapRow.style.display = mode === 'matcap' ? 'flex' : 'none';
    const zebraRow = document.getElementById('view-zebra-row');
    if (zebraRow) zebraRow.style.display = mode === 'zebra' ? 'flex' : 'none';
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
        btn.title = `Units: ${meta.fullName} - Cycle (mm / cm / m / in / ft) [U]`;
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

  function positionUnitPopover() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const popover = document.getElementById('unit-menu-popover');
    const btn = document.getElementById('btn-units');
    if (!popover || !popover.classList?.contains('open') || !btn || typeof btn.getBoundingClientRect !== 'function') return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const btnRect = btn.getBoundingClientRect();
    if (!btnRect || btnRect.width <= 0) return;
    const popW = popover.offsetWidth || 180;
    const rightBound = (isDrawerOpen ? vw - getDrawerWidthPx() : vw) - 12;
    const left = Math.max(12, Math.min(btnRect.right - popW, rightBound - popW));
    const top = Math.round(btnRect.bottom + 6);
    popover.style.position = 'fixed';
    popover.style.left = `${Math.round(left)}px`;
    popover.style.right = 'auto';
    popover.style.top = `${Math.round(top)}px`;
    popover.style.maxHeight = `${Math.max(160, vh - top - 16)}px`;
  }

  /** @param {boolean} isOpen */
  function setUnitPopoverOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const popover = document.getElementById('unit-menu-popover');
    const btn = document.getElementById('btn-units');
    if (!popover) return false;
    const open = Boolean(isOpen);
    if (open) {
      setViewPopoverOpen(false);
      setRealViewPopoverOpen(false);
      setDockOverflowOpen(false);
    }
    popover.classList?.toggle('open', open);
    popover.setAttribute?.('aria-hidden', open ? 'false' : 'true');
    btn?.setAttribute?.('aria-expanded', open ? 'true' : 'false');
    if (open) positionUnitPopover();
    return open;
  }

  function positionRealViewPopover() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const popover = document.getElementById('realview-studio-popover');
    const anchor = document.getElementById('btn-realview');
    if (!popover || !popover.classList?.contains('open')) return;
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') return;
    const rect = anchor.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const popW = popover.offsetWidth || 292;
    const rightBound = (isDrawerOpen ? vw - getDrawerWidthPx() : vw) - 12;
    const idealLeft = rect.left + rect.width * 0.5 - popW * 0.5;
    const clampedLeft = Math.max(12, Math.min(idealLeft, Math.max(12, rightBound - popW)));
    let bottomPx = 66;
    const hintsEl = document.getElementById('hints-bar');
    if (
      hintsEl &&
      !hintsEl.classList?.contains('hints-collapsed') &&
      !hintsEl.classList?.contains('hints-hidden') &&
      typeof hintsEl.getBoundingClientRect === 'function'
    ) {
      const hRect = hintsEl.getBoundingClientRect();
      const overlapsX = hRect.width > 0 && clampedLeft < hRect.right && (clampedLeft + popW) > hRect.left;
      if (overlapsX && hRect.height > 0 && hRect.top > 0) {
        bottomPx = Math.max(66, Math.round(vh - hRect.top + 8));
      }
    }
    popover.style.left = `${Math.round(clampedLeft)}px`;
    popover.style.bottom = `${bottomPx}px`;
  }

  function positionViewPopover() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const popover = document.getElementById('view-controls-popover');
    const btn = document.getElementById('btn-view-menu');
    if (!popover || !popover.classList?.contains('open') || !btn || typeof btn.getBoundingClientRect !== 'function') return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const btnRect = btn.getBoundingClientRect();
    if (!btnRect || btnRect.width <= 0) return;

    const popW = popover.offsetWidth || 304;
    const rightBound = (isDrawerOpen ? vw - getDrawerWidthPx() : vw) - 12;
    let left = Math.max(12, Math.min(btnRect.right - popW, rightBound - popW));
    let top = Math.round(btnRect.bottom + 6);

    // Prevent overlap with top-left #info-badge on compact widths (e.g. 1024x768 with drawer open)
    const infoBadge = document.getElementById('info-badge');
    if (infoBadge && typeof infoBadge.getBoundingClientRect === 'function') {
      const badgeRect = infoBadge.getBoundingClientRect();
      if (badgeRect.width > 0 && badgeRect.height > 0) {
        const overlapsX = left < badgeRect.right + 8 && left + popW > badgeRect.left - 8;
        const overlapsY = top < badgeRect.bottom + 6;
        if (overlapsX && overlapsY) {
          // Prefer shifting right if space permits before pushing below badge
          const shiftedLeft = badgeRect.right + 10;
          if (shiftedLeft + popW <= rightBound) {
            left = shiftedLeft;
          } else {
            top = Math.ceil(badgeRect.bottom + 8);
          }
        }
      }
    }

    popover.style.position = 'fixed';
    popover.style.left = `${Math.round(left)}px`;
    popover.style.right = 'auto';
    popover.style.top = `${Math.round(top)}px`;
    popover.style.maxHeight = `${Math.max(200, vh - top - 16)}px`;
  }

  /** @param {boolean} isOpen */
  function setRealViewPopoverOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const popover = document.getElementById('realview-studio-popover');
    const btnRv = document.getElementById('btn-realview');
    if (!popover) return false;
    const next = Boolean(isOpen);
    if (next) {
      setViewPopoverOpen(false);
      setUnitPopoverOpen(false);
      setDockOverflowOpen(false);
    }
    popover.classList?.toggle('open', next);
    popover.setAttribute?.('aria-hidden', next ? 'false' : 'true');
    btnRv?.setAttribute?.('aria-expanded', next ? 'true' : 'false');
    if (next) positionRealViewPopover();
    return next;
  }

  /** @param {boolean} isOpen */
  function setViewPopoverOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const popover = document.getElementById('view-controls-popover');
    const btn = document.getElementById('btn-view-menu');
    if (!popover) return false;
    const next = Boolean(isOpen);
    if (next) {
      setDockOverflowOpen(false);
      const unitPop = document.getElementById('unit-menu-popover');
      if (unitPop?.classList?.contains('open')) {
        unitPop.classList.remove('open');
        unitPop.setAttribute?.('aria-hidden', 'true');
        document.getElementById('btn-units')?.setAttribute?.('aria-expanded', 'false');
      }
      const rvPop = document.getElementById('realview-studio-popover');
      if (rvPop?.classList?.contains('open')) {
        rvPop.classList.remove('open');
        rvPop.setAttribute?.('aria-hidden', 'true');
        document.getElementById('btn-realview')?.setAttribute?.('aria-expanded', 'false');
      }
    }
    popover.classList?.toggle('open', next);
    popover.setAttribute?.('aria-hidden', next ? 'false' : 'true');
    btn?.setAttribute?.('aria-expanded', next ? 'true' : 'false');
    btn?.classList?.toggle('active', next);
    if (next) positionViewPopover();
    return next;
  }

  // Responsive Overflow Dock Manager (Zero silent clipping on 1024x768 / 800x600)
  /** @type {Array<{ id: string, btn: HTMLElement, homeParent: HTMLElement, nextSibling: Node | null }>} */
  const dockOverflowRegistry = [];
  let dockOverflowInitialized = false;

  const DOCK_OVERFLOW_PRIORITY_IDS = [
    'btn-blueprint-dock',
    'btn-snapshot',
    'btn-props',
    'btn-tree',
    'btn-analysis',
    'btn-measure',
    'btn-explode',
    'btn-section',
    'btn-autorotate',
    'btn-realview',
    'btn-wireframe',
    'btn-edges',
    'btn-view-right',
    'btn-view-front',
    'btn-view-top'
  ];

  function positionDockOverflowPopover() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const pop = document.getElementById('dock-overflow-popover');
    const moreBtn = document.getElementById('btn-dock-more');
    if (!pop || !pop.classList?.contains('open') || !moreBtn || typeof moreBtn.getBoundingClientRect !== 'function') return;
    const rect = moreBtn.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const vw = window.innerWidth || 1280;
    const popW = pop.offsetWidth || 260;
    const rightBound = (isDrawerOpen ? vw - getDrawerWidthPx() : vw) - 12;
    const left = Math.max(12, Math.min(rect.right - popW, rightBound - popW));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.bottom = '66px';
  }

  /** @param {boolean} isOpen */
  function setDockOverflowOpen(isOpen) {
    if (typeof document === 'undefined') return false;
    const pop = document.getElementById('dock-overflow-popover');
    const moreBtn = document.getElementById('btn-dock-more');
    if (!pop) return false;
    const next = Boolean(isOpen);
    if (next) {
      setViewPopoverOpen(false);
      setUnitPopoverOpen(false);
      setRealViewPopoverOpen(false);
    }
    pop.classList?.toggle('open', next);
    pop.setAttribute?.('aria-hidden', next ? 'false' : 'true');
    moreBtn?.setAttribute?.('aria-expanded', next ? 'true' : 'false');
    moreBtn?.classList?.toggle('active', next);
    if (next) positionDockOverflowPopover();
    return next;
  }

  function syncDockOverflowActiveHighlight() {
    if (typeof document === 'undefined') return;
    const pop = document.getElementById('dock-overflow-popover');
    const moreBtn = document.getElementById('btn-dock-more');
    if (!pop || !moreBtn) return;
    const hasActiveChild = Boolean(pop.querySelector?.('.btn.active'));
    moreBtn.classList?.toggle('has-active-tool', hasActiveChild);
  }

  function initDockOverflowRegistry() {
    if (dockOverflowInitialized || typeof document === 'undefined') return;
    dockOverflowInitialized = true;
    for (const id of DOCK_OVERFLOW_PRIORITY_IDS) {
      const btn = document.getElementById(id);
      if (btn && btn.parentElement) {
        dockOverflowRegistry.push({
          id,
          btn,
          homeParent: btn.parentElement,
          nextSibling: btn.nextSibling
        });
      }
    }
    const moreBtn = /** @type {any} */ (document.getElementById('btn-dock-more'));
    if (moreBtn && !moreBtn._v4OverflowBound) {
      moreBtn._v4OverflowBound = true;
      moreBtn.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        const pop = document.getElementById('dock-overflow-popover');
        setDockOverflowOpen(!Boolean(pop?.classList?.contains('open')));
      });
    }
    const pop = /** @type {any} */ (document.getElementById('dock-overflow-popover'));
    if (pop && !pop._v4OverflowBound) {
      pop._v4OverflowBound = true;
      pop.addEventListener('click', (/** @type {any} */ e) => {
        const t = /** @type {HTMLElement | null} */ (e?.target || null);
        if (t && typeof t.closest === 'function' && t.closest('button')) {
          setDockOverflowOpen(false);
        }
      });
    }
  }

  function reflowToolbarDock() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const toolbar = document.getElementById('toolbar-dock');
    const pop = document.getElementById('dock-overflow-popover');
    const moreBtn = document.getElementById('btn-dock-more');
    if (!toolbar || !pop || !moreBtn) return;
    initDockOverflowRegistry();
    if (dockOverflowRegistry.length === 0) return;

    // 1. Restore all buttons back to their home segments in original order
    for (let i = dockOverflowRegistry.length - 1; i >= 0; i--) {
      const entry = dockOverflowRegistry[i];
      if (entry.btn.parentElement !== entry.homeParent) {
        if (entry.nextSibling && entry.nextSibling.parentNode === entry.homeParent) {
          entry.homeParent.insertBefore(entry.btn, entry.nextSibling);
        } else {
          entry.homeParent.appendChild(entry.btn);
        }
      }
    }
    // Restore segment & divider visibility
    toolbar.querySelectorAll?.('.toolbar-segment, .toolbar-divider')?.forEach((el) => {
      /** @type {HTMLElement} */ (el).style.display = '';
    });
    moreBtn.style.display = 'none';

    const availW = toolbar.clientWidth;
    if (!availW || availW <= 0) return; // Safe no-op in headless/mock DOM environments

    // Compute strict available width relative to viewport & bottom-right HUD cluster
    const vw = window.innerWidth || 1280;
    const drawerW = isDrawerOpen ? getDrawerWidthPx() : 0;
    const bottomHud = document.getElementById('bottom-hud-cluster');
    const bottomHudW = bottomHud?.getBoundingClientRect ? Math.ceil(bottomHud.getBoundingClientRect().width) : 96;
    const maxDockW = Math.max(180, vw - drawerW - bottomHudW - 36);
    toolbar.style.maxWidth = `${Math.floor(maxDockW)}px`;

    let movedCount = 0;
    if (toolbar.scrollWidth > Math.floor(maxDockW) + 1) {
      moreBtn.style.display = 'flex';
      for (const entry of dockOverflowRegistry) {
        if (toolbar.scrollWidth <= Math.floor(maxDockW) + 1) break;
        pop.insertBefore(entry.btn, pop.firstChild);
        movedCount++;
        // Hide emptied segment and its preceding divider
        const seg = entry.homeParent;
        if (seg && seg.querySelectorAll('button').length === 0) {
          seg.style.display = 'none';
          const prev = /** @type {HTMLElement | null} */ (seg.previousElementSibling);
          if (prev && prev.classList?.contains('toolbar-divider')) {
            prev.style.display = 'none';
          }
        }
      }
    }

    const countEl = document.getElementById('dock-more-count');
    if (countEl) countEl.textContent = movedCount > 0 ? `+${movedCount}` : 'More';
    moreBtn.title = movedCount > 0 ? `More Tools (${movedCount})` : 'More Tools';
    if (movedCount === 0) {
      moreBtn.style.display = 'none';
      setDockOverflowOpen(false);
    } else if (pop.classList?.contains('open')) {
      positionDockOverflowPopover();
    }
    syncDockOverflowActiveHighlight();
  }

  function repositionOpenPopovers() {
    positionRealViewPopover();
    positionViewPopover();
    positionDockOverflowPopover();
  }

  // =========================================================================
  // 4. Toolbar Buttons, Standard Views, Normal To & Camera Step Orbit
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

  function triggerBlueprintToggle() {
    if (typeof document !== 'undefined') {
      const bpModal = document.getElementById('blueprint-preview-modal');
      if (bpModal && bpModal.style?.display && bpModal.style.display !== 'none') {
        getBlueprintEngine()?.closeBlueprintPreview?.();
        return false;
      }
    }
    const bp = getBlueprintEngine();
    if (bp && typeof bp.openBlueprintPreview === 'function') {
      bp.openBlueprintPreview();
      return true;
    }
    toast('2D Drawing Studio is ready once a CAD model loads');
    return false;
  }

  function triggerNormalToView() {
    const framing = getCameraFraming();
    if (!framing || typeof framing.alignNormalToFace !== 'function') return false;

    const tree = getAssemblyTree();
    const faceInfo = tree?.getSelectedFaceInfo?.() || store.get('selectedFaceInfo') || null;
    if (faceInfo && faceInfo.mesh && Array.isArray(faceInfo.faceIndices) && faceInfo.faceIndices.length > 0) {
      const geom = faceInfo.mesh.geometry;
      const posAttr = geom?.attributes?.position;
      const normAttr = geom?.attributes?.normal;
      const indexAttr = geom?.index;
      if (posAttr && normAttr) {
        const normalSum = new THREE.Vector3();
        const centroid = new THREE.Vector3();
        let vertCount = 0;
        const vPos = new THREE.Vector3();
        const vNorm = new THREE.Vector3();
        for (const triIdx of faceInfo.faceIndices) {
          for (let corner = 0; corner < 3; corner++) {
            const vIdx = indexAttr ? indexAttr.getX(triIdx * 3 + corner) : (triIdx * 3 + corner);
            if (vIdx >= 0 && vIdx < posAttr.count) {
              vPos.fromBufferAttribute(posAttr, vIdx);
              centroid.add(vPos);
              vNorm.fromBufferAttribute(normAttr, vIdx);
              normalSum.add(vNorm);
              vertCount++;
            }
          }
        }
        if (vertCount > 0 && normalSum.lengthSq() > 1e-8) {
          faceInfo.mesh.updateMatrixWorld?.(true);
          const normalMat = new THREE.Matrix3().getNormalMatrix(faceInfo.mesh.matrixWorld);
          const worldNormal = normalSum.applyMatrix3(normalMat).normalize();
          const worldPoint = centroid.divideScalar(vertCount).applyMatrix4(faceInfo.mesh.matrixWorld);
          framing.alignNormalToFace(worldNormal, worldPoint, { duration: 350 });
          toast('Aligned Normal To Selected Face');
          return true;
        }
      }
    }

    const camera = getCamera();
    const controls = getControls();
    const target = controls?.target?.clone ? controls.target.clone() : new THREE.Vector3();
    const dir = camera?.position
      ? camera.position.clone().sub(target)
      : new THREE.Vector3(0, 0, 1);
    if (dir.lengthSq() < 1e-8) dir.set(0, 0, 1);
    dir.normalize();
    const ax = Math.abs(dir.x);
    const ay = Math.abs(dir.y);
    const az = Math.abs(dir.z);
    const orthoNormal = new THREE.Vector3(
      ax >= ay && ax >= az ? (dir.x >= 0 ? 1 : -1) : 0,
      ay > ax && ay >= az ? (dir.y >= 0 ? 1 : -1) : 0,
      az > ax && az > ay ? (dir.z >= 0 ? 1 : -1) : 0
    );
    framing.alignNormalToFace(orthoNormal, target, { duration: 350 });
    toast('Aligned Normal To Nearest Orthogonal Plane');
    return true;
  }

  /** @param {number} deltaYaw @param {number} deltaPitch */
  function stepOrbitByArrow(deltaYaw, deltaPitch) {
    const controls = getControls();
    const camera = getCamera();
    if (!camera || !camera.position) return false;
    const target = controls?.target ? controls.target : new THREE.Vector3();
    const offset = camera.position.clone().sub(target);
    if (offset.lengthSq() < 1e-10) return false;

    const upVec = (getRendererCore()?.upAxisController?.getEffectiveUpVector?.() || new THREE.Vector3(0, 1, 0)).clone().normalize();
    if (deltaYaw !== 0) {
      offset.applyAxisAngle(upVec, deltaYaw);
    }
    if (deltaPitch !== 0) {
      const rightVec = new THREE.Vector3().crossVectors(upVec, offset);
      if (rightVec.lengthSq() > 1e-8) {
        rightVec.normalize();
        const nextOffset = offset.clone().applyAxisAngle(rightVec, deltaPitch);
        const dot = Math.abs(nextOffset.clone().normalize().dot(upVec));
        if (dot < 0.996) {
          offset.copy(nextOffset);
        }
      }
    }
    camera.position.copy(target).add(offset);
    camera.lookAt(target);
    controls?.update?.();
    reqRender(2);
    return true;
  }

  /** @param {number} slot */
  function triggerBookmarkSave(slot) {
    const framing = getCameraFraming();
    if (framing && typeof framing.saveCameraBookmark === 'function') {
      framing.saveCameraBookmark(slot);
      toast(`Saved Camera Bookmark ${slot}`);
      return true;
    }
    return false;
  }

  /** @param {number} slot */
  function triggerBookmarkRecall(slot) {
    const framing = getCameraFraming();
    if (framing && typeof framing.recallCameraBookmark === 'function') {
      const ok = framing.recallCameraBookmark(slot, { duration: 350 });
      toast(ok ? `Recalled Camera Bookmark ${slot}` : `Bookmark ${slot} is empty (Save with Shift+${slot})`);
      return Boolean(ok);
    }
    return false;
  }

  /** @param {Record<string, any>} [meta] */
  function syncInfoBadgeMetadata(meta = {}) {
    if (typeof document === 'undefined') return;
    const fileEl = document.getElementById('badge-filename');
    const fileName = String(
      meta.fileName ||
      deps.getModelName?.() ||
      store.get('modelName') ||
      fileEl?.textContent ||
      ''
    ).trim();
    if (fileEl && meta.fileName && fileEl.textContent !== meta.fileName) {
      fileEl.textContent = meta.fileName;
    }

    const format = String(
      meta.format ||
      store.get('activeCadFormat') ||
      inferCadFormatLabel(fileName)
    ).toUpperCase();
    const pill = document.getElementById('badge-format-pill');
    if (pill) {
      pill.textContent = format;
      pill.setAttribute?.('data-format', format.toLowerCase());
    }

    const descRaw = meta.description !== undefined
      ? meta.description
      : store.get('modelDescription');
    const descEl = document.getElementById('badge-sw-desc');
    if (descEl) {
      const descText = typeof descRaw === 'string' ? descRaw.trim() : '';
      descEl.textContent = descText;
      descEl.style.display = descText ? 'block' : 'none';
    }
  }

  /** @param {boolean} collapsed @param {{ silent?: boolean }} [options] */
  function setBadgeCollapsed(collapsed, options) {
    isBadgeCollapsed = Boolean(collapsed);
    if (typeof document !== 'undefined') {
      const badge = document.getElementById('info-badge');
      badge?.classList?.toggle('collapsed', isBadgeCollapsed);
      const btn = document.getElementById('btn-collapse-badge');
      if (btn) {
        btn.setAttribute?.('aria-expanded', isBadgeCollapsed ? 'false' : 'true');
        btn.title = isBadgeCollapsed ? 'Expand Info Badge' : 'Collapse Info Badge';
      }
    }
    if (!(options && options.silent)) {
      toast(isBadgeCollapsed ? 'Info Badge Collapsed' : 'Info Badge Expanded');
    }
    return isBadgeCollapsed;
  }

  /** @param {boolean} expanded @param {{ silent?: boolean }} [options] */
  function setHintsExpanded(expanded, options) {
    isHintsExpanded = Boolean(expanded);
    if (typeof document !== 'undefined') {
      const bar = document.getElementById('hints-bar');
      bar?.classList?.toggle('hints-collapsed', !isHintsExpanded);
      const btn = document.getElementById('btn-toggle-hints');
      if (btn) {
        btn.setAttribute?.('aria-expanded', isHintsExpanded ? 'true' : 'false');
        btn.title = isHintsExpanded ? 'Collapse shortcuts hints bar' : 'Expand shortcuts hints bar';
      }
    }
    if (!(options && options.silent)) {
      savePreferences({ hintsExpanded: isHintsExpanded });
    }
    return isHintsExpanded;
  }

  /** @param {boolean} [forceState] @param {{ silent?: boolean }} [options] */
  function toggleCleanHudMode(forceState, options) {
    const next = typeof forceState === 'boolean' ? forceState : !isCleanHudMode;
    isCleanHudMode = next;
    if (next) {
      setViewPopoverOpen(false);
      setUnitPopoverOpen(false);
      setRealViewPopoverOpen(false);
    }
    if (typeof document !== 'undefined') {
      document.body?.classList?.toggle('clean-hud', next);
      const btnClean = document.getElementById('btn-clean-hud');
      btnClean?.classList?.toggle('active', next);
      btnClean?.setAttribute?.('aria-pressed', next ? 'true' : 'false');
      const exitBtn = document.getElementById('btn-exit-clean-hud');
      if (exitBtn) exitBtn.style.display = next ? 'inline-flex' : 'none';
    }
    notifyViewportInset(isDrawerOpen && !next, false);
    if (!(options && options.silent)) {
      toast(next ? 'Clean Presentation Mode: ON (Press H or Esc to restore)' : 'HUD Restored');
    }
    return next;
  }

  function syncViewControlsUi() {
    if (typeof document === 'undefined') return;
    const setChk = (/** @type {string} */ id, /** @type {boolean} */ val) => {
      const el = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
      if (el) el.checked = Boolean(val);
    };
    setChk('chk-view-grid', store.get('gridVisible') !== false);
    setChk('chk-view-shadow', store.get('contactShadowVisible') !== false);
    setChk('chk-view-origin', Boolean(store.get('originAxesVisible')));
    setChk('chk-view-bbox', isBoundingBoxActive);
    setChk('chk-view-cube', store.get('viewCubeVisible') !== false);
    setChk('chk-view-triad', store.get('triadVisible') !== false);

    const inputMode = INPUT_MODES.includes(String(store.get('inputMode') || activeInputMode))
      ? String(store.get('inputMode') || activeInputMode)
      : 'mouse';
    document.querySelectorAll?.('[data-input-mode]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.inputMode || el.getAttribute?.('data-input-mode')) === inputMode;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });
    const btnMouse = document.getElementById('btn-input-mouse');
    const btnTrackpad = document.getElementById('btn-input-trackpad');
    if (btnMouse) {
      btnMouse.classList?.toggle('active', inputMode === 'mouse');
      btnMouse.setAttribute?.('aria-pressed', inputMode === 'mouse' ? 'true' : 'false');
    }
    if (btnTrackpad) {
      btnTrackpad.classList?.toggle('active', inputMode === 'trackpad');
      btnTrackpad.setAttribute?.('aria-pressed', inputMode === 'trackpad' ? 'true' : 'false');
    }

    const orbitMode = String(store.get('orbitMode') || 'free');
    document.querySelectorAll?.('[data-orbit-mode]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.orbitMode || el.getAttribute?.('data-orbit-mode')) === orbitMode;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });

    const upMode = String(store.get('upAxisMode') || 'auto');
    document.querySelectorAll?.('[data-up-axis]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.upAxis || el.getAttribute?.('data-up-axis')) === upMode;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });
    const flipBtn = document.getElementById('btn-up-axis-flip');
    if (flipBtn) {
      const flipped = Boolean(store.get('upAxisFlipped'));
      flipBtn.classList?.toggle('active', flipped);
      flipBtn.setAttribute?.('aria-pressed', flipped ? 'true' : 'false');
    }

    const edgeStyle = String(store.get('edgeStyle') || 'auto');
    document.querySelectorAll?.('[data-edge-style]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.edgeStyle || el.getAttribute?.('data-edge-style')) === edgeStyle;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });

    document.querySelectorAll?.('[data-matcap-preset]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.matcapPreset || el.getAttribute?.('data-matcap-preset')) === activeMatcapPreset;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });

    const zSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('zebra-freq-slider'));
    if (zSlider) zSlider.value = String(activeZebraFreq);
    const zVal = document.getElementById('zebra-freq-val');
    if (zVal) zVal.textContent = String(activeZebraFreq);
    document.querySelectorAll?.('[data-zebra-dir]').forEach((b) => {
      const el = /** @type {HTMLElement} */ (b);
      const active = (el.dataset?.zebraDir || el.getAttribute?.('data-zebra-dir')) === activeZebraDirection;
      el.classList?.toggle('active', active);
      el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    });

    syncDisplayModeToolbarUi(getDisplayModes()?.getDisplayMode?.() || store.get('displayMode') || 'shaded_edges');
    syncReferenceGeometryUi();
  }

  function positionActiveToolsStrip() {
    if (typeof document === 'undefined') return;
    const strip = document.getElementById('active-tools-strip');
    if (!strip || strip.style?.display === 'none') return;
    let topPx = 76;
    const badge = document.getElementById('info-badge');
    if (badge && typeof badge.getBoundingClientRect === 'function') {
      const bRect = badge.getBoundingClientRect();
      if (bRect && bRect.height > 0 && bRect.bottom > 0) {
        topPx = Math.max(topPx, Math.ceil(bRect.bottom + 8));
      }
    }
    strip.style.top = `${topPx}px`;
  }

  function positionRefPlaneActionBar() {
    if (typeof document === 'undefined') return;
    const bar = document.getElementById('ref-plane-action-bar');
    if (!bar || bar.style?.display === 'none') return;
    let topPx = 76;
    const badge = document.getElementById('info-badge');
    if (badge && typeof badge.getBoundingClientRect === 'function') {
      const bRect = badge.getBoundingClientRect();
      if (bRect && bRect.height > 0 && bRect.bottom > 0) {
        topPx = Math.max(topPx, Math.ceil(bRect.bottom + 8));
      }
    }
    const strip = document.getElementById('active-tools-strip');
    if (strip && strip.style?.display && strip.style.display !== 'none' && typeof strip.getBoundingClientRect === 'function') {
      const sRect = strip.getBoundingClientRect();
      if (sRect && sRect.height > 0 && sRect.bottom > 0) {
        topPx = Math.max(topPx, Math.ceil(sRect.bottom + 8));
      }
    }
    bar.style.top = `${topPx}px`;
  }

  /** @param {any} [stateArg] */
  function syncReferenceGeometryUi(stateArg) {
    if (typeof document === 'undefined') return;
    const refGeo = getReferenceGeometryEngine();
    const st = stateArg || refGeo?.getState?.() || {};
    const pinnedPlanes = Array.isArray(st.pinnedPlanes) ? st.pinnedPlanes : [];
    const pinnedSet = new Set(pinnedPlanes);
    const originPinned = Boolean(st.originPinned);

    for (const pid of ['front', 'top', 'right']) {
      const btn = document.getElementById(`btn-ref-${pid}`);
      if (btn) {
        const active = pinnedSet.has(pid);
        btn.classList?.toggle('active', active);
        btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      }
    }
    const originBtn = document.getElementById('btn-ref-origin');
    if (originBtn) {
      originBtn.classList?.toggle('active', originPinned);
      originBtn.setAttribute?.('aria-pressed', originPinned ? 'true' : 'false');
    }

    const bar = document.getElementById('ref-plane-action-bar');
    if (!bar) return;
    const labelEl = document.getElementById('ref-plane-action-label');
    const metaEl = document.getElementById('ref-plane-action-meta');
    const btnNormal = document.getElementById('btn-refplane-normal-to');
    const btnSection = document.getElementById('btn-refplane-section');

    if (pinnedPlanes.length > 0) {
      const activeId = pinnedPlanes[pinnedPlanes.length - 1];
      /** @type {Record<string, string>} */
      const planeLabels = {
        front: 'Front Plane (XY)',
        top: 'Top Plane (XZ)',
        right: 'Right Plane (YZ)'
      };
      bar.style.display = 'flex';
      bar.dataset.activeRef = `plane:${activeId}`;
      if (labelEl) labelEl.textContent = planeLabels[activeId] || 'Reference Plane';
      if (metaEl) metaEl.style.display = 'none';
      if (btnNormal) btnNormal.style.display = '';
      if (btnSection) btnSection.style.display = '';
    } else if (originPinned) {
      bar.style.display = 'flex';
      bar.dataset.activeRef = 'origin';
      if (labelEl) labelEl.textContent = 'Origin (0, 0, 0)';
      if (metaEl) {
        const dist = Number(st.originOffsetMm?.dist || 0);
        const unit = store.get('currentUnit') || 'mm';
        metaEl.textContent = dist < 0.05 ? 'Centered on Origin' : `Part Center \u0394: ${formatLength(dist, unit)}`;
        metaEl.style.display = 'inline';
      }
      if (btnNormal) btnNormal.style.display = 'none';
      if (btnSection) btnSection.style.display = 'none';
      positionRefPlaneActionBar();
    } else {
      bar.style.display = 'none';
      if (bar.dataset) delete bar.dataset.activeRef;
    }
    if (bar.style.display === 'flex') positionRefPlaneActionBar();
  }

  /** @param {boolean} visible @param {{ silent?: boolean }} [options] */
  function setGridVisibleState(visible, options) {
    const next = Boolean(visible);
    if (typeof deps.setGridVisible === 'function') {
      deps.setGridVisible(next);
    } else if (typeof getRendererCore()?.setGridVisible === 'function') {
      getRendererCore().setGridVisible(next);
    } else {
      const gh = getGridHelper();
      if (gh) gh.visible = next;
    }
    if (store.get('gridVisible') !== next) store.set('gridVisible', next);
    savePreferences({ gridVisible: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) toast(`Floor Grid: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {boolean} visible @param {{ silent?: boolean }} [options] */
  function setContactShadowVisibleState(visible, options) {
    const next = Boolean(visible);
    if (typeof deps.setContactShadowVisible === 'function') {
      deps.setContactShadowVisible(next);
    } else if (typeof getRendererCore()?.setContactShadowVisible === 'function') {
      getRendererCore().setContactShadowVisible(next);
    }
    if (store.get('contactShadowVisible') !== next) store.set('contactShadowVisible', next);
    savePreferences({ contactShadowVisible: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) toast(`Contact Shadow: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {boolean} visible @param {{ silent?: boolean }} [options] */
  function setOriginAxesVisibleState(visible, options) {
    const next = Boolean(visible);
    if (typeof deps.setOriginAxesVisible === 'function') {
      deps.setOriginAxesVisible(next);
    } else if (typeof getRendererCore()?.setOriginAxesVisible === 'function') {
      getRendererCore().setOriginAxesVisible(next);
    }
    if (store.get('originAxesVisible') !== next) store.set('originAxesVisible', next);
    savePreferences({ originAxesVisible: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) toast(`Origin Axes: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {boolean} visible @param {{ silent?: boolean }} [options] */
  function setViewCubeVisibleState(visible, options) {
    const next = Boolean(visible);
    if (typeof deps.setViewCubeVisible === 'function') {
      deps.setViewCubeVisible(next);
    }
    if (typeof document !== 'undefined') {
      const vc = document.getElementById('viewcube-container');
      if (vc) vc.style.display = next ? 'flex' : 'none';
    }
    if (store.get('viewCubeVisible') !== next) store.set('viewCubeVisible', next);
    savePreferences({ viewCubeVisible: next });
    syncViewControlsUi();
    if (!(options && options.silent)) toast(`ViewCube: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {boolean} visible @param {{ silent?: boolean }} [options] */
  function setTriadVisibleState(visible, options) {
    const next = Boolean(visible);
    if (typeof deps.setTriadVisible === 'function') {
      deps.setTriadVisible(next);
    }
    if (typeof document !== 'undefined') {
      const triad = document.getElementById('triad-container');
      if (triad) triad.style.display = next ? 'block' : 'none';
    }
    if (store.get('triadVisible') !== next) store.set('triadVisible', next);
    savePreferences({ triadVisible: next });
    syncViewControlsUi();
    if (!(options && options.silent)) toast(`Axis Triad: ${next ? 'ON' : 'OFF'}`);
    return next;
  }

  /** @param {'mouse'|'trackpad'} mode */
  function syncInputModeHintsUi(mode) {
    if (typeof document === 'undefined') return;
    const itemsEl = document.getElementById('hints-bar-items');
    if (!itemsEl) return;
    const prevClear = document.getElementById('hint-measure-clear');
    const clearDisplay = prevClear?.style?.display || 'none';
    const isTrackpad = mode === 'trackpad';
    const baseText = isTrackpad
      ? '<span>2-Finger: Rotate</span><span class="hint-sep">|</span>' +
        '<span>Left-Drag: Pan</span><span class="hint-sep">|</span>' +
        '<span>Pinch: Zoom</span><span class="hint-sep">|</span>' +
        '<span class="hint-drawer-compact">Right: Menu</span>'
      : '<span>Left: Pan</span><span class="hint-sep">|</span>' +
        '<span>Middle / Alt+Drag: Rotate</span><span class="hint-sep">|</span>' +
        '<span class="hint-drawer-compact">Right: Menu</span><span class="hint-sep hint-drawer-compact">|</span>' +
        '<span>Pinch / Wheel: Zoom</span>';
    itemsEl.innerHTML =
      baseText +
      `<span id="hint-measure-clear" class="hint-measure-active" style="display: ${clearDisplay};">` +
      `<span class="hint-sep">|</span><span class="hint-key-accent">[C] Clear Measure</span></span>`;
  }

  /** @param {'mouse'|'trackpad'|string} mode @param {{ silent?: boolean }} [options] */
  function setInputModeState(mode, options) {
    const next = /** @type {'mouse'|'trackpad'} */ (String(mode || '').toLowerCase() === 'trackpad' ? 'trackpad' : 'mouse');
    activeInputMode = next;
    if (typeof deps.setInputMode === 'function') {
      deps.setInputMode(next);
    } else {
      getRendererCore()?.orbitController?.setInputMode?.(next);
    }
    if (store.get('inputMode') !== next) store.set('inputMode', next);
    if (!isApplyingSavedPrefs) {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) {
          localStorage.setItem(INPUT_MODE_STORAGE_KEY, next);
        }
      } catch (_) {
        // ignore restricted storage
      }
      savePreferences({ inputMode: next });
    }
    syncInputModeHintsUi(next);
    syncViewControlsUi();
    if (!(options && options.silent)) {
      toast(next === 'trackpad'
        ? 'Input Mode: Trackpad (2-Finger Rotate, Pinch Zoom)'
        : 'Input Mode: Mouse (Middle/Alt+Drag Rotate, Left Pan)');
    }
    return next;
  }

  function getRealViewActiveState() {
    const rv = getRealView();
    if (rv && typeof rv.isActive === 'function') {
      return Boolean(rv.isActive());
    }
    return isRealViewActiveState;
  }

  /** @param {boolean} [forceState] */
  function syncRealViewStateUi(forceState) {
    const active = typeof forceState === 'boolean' ? forceState : getRealViewActiveState();
    isRealViewActiveState = active;
    if (typeof document === 'undefined') return active;
    const btnRv = document.getElementById('btn-realview');
    if (btnRv) {
      btnRv.classList?.toggle('active', active);
      btnRv.setAttribute?.('aria-pressed', active ? 'true' : 'false');
    }
    const masterBtn = document.getElementById('btn-realview-master-toggle');
    if (masterBtn) {
      masterBtn.classList?.toggle('active', active);
      masterBtn.setAttribute?.('aria-checked', active ? 'true' : 'false');
      masterBtn.textContent = active ? 'ON' : 'OFF';
    }
    return active;
  }

  /** @param {string} sceneId */
  function syncRealViewSlidersFromEngine(sceneId) {
    const rv = /** @type {any} */ (getRealView());
    const preset = rv?.REALVIEW_SCENE_PRESETS?.[sceneId] || null;
    const blur = typeof rv?.getFloorBlur === 'function'
      ? Number(rv.getFloorBlur())
      : (preset && isFinite(Number(preset.floorBlur)) ? Number(preset.floorBlur) : NaN);
    const refl = typeof rv?.getFloorReflectivity === 'function'
      ? Number(rv.getFloorReflectivity())
      : (preset && isFinite(Number(preset.reflectivity)) ? Number(preset.reflectivity) : NaN);
    if (isFinite(blur)) {
      const clampedBlur = Math.max(0, Math.min(1, blur));
      activeRealViewFloorBlur = clampedBlur;
      if (typeof document !== 'undefined') {
        const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('rv-floor-blur-slider'));
        if (slider) slider.value = String(clampedBlur);
        const out = document.getElementById('rv-floor-blur-val');
        if (out) out.textContent = `${Math.round(clampedBlur * 100)}%`;
      }
      savePreferences({ realViewFloorBlur: clampedBlur });
    }
    if (isFinite(refl)) {
      const clampedRefl = Math.max(0, Math.min(1, refl));
      activeRealViewFloorRefl = clampedRefl;
      if (typeof document !== 'undefined') {
        const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('rv-floor-refl-slider'));
        if (slider) slider.value = String(clampedRefl);
        const out = document.getElementById('rv-floor-refl-val');
        if (out) out.textContent = `${Math.round(clampedRefl * 100)}%`;
      }
      savePreferences({ realViewFloorReflectivity: clampedRefl });
    }
  }

  /** @param {'free'|'turntable'} mode @param {{ silent?: boolean }} [options] */
  function setOrbitModeState(mode, options) {
    const next = ORBIT_MODES.includes(mode) ? mode : 'free';
    if (typeof deps.setOrbitMode === 'function') {
      deps.setOrbitMode(next);
    } else {
      getRendererCore()?.orbitController?.setOrbitMode?.(next);
    }
    if (store.get('orbitMode') !== next) store.set('orbitMode', next);
    savePreferences({ orbitMode: next });
    syncViewControlsUi();
    if (!(options && options.silent)) {
      toast(`Orbit Mode: ${next === 'turntable' ? 'Turntable' : 'Free CAD'}`);
    }
    return next;
  }

  /** @param {'auto'|'Y'|'Z'|'X'} mode @param {{ silent?: boolean }} [options] */
  function setUpAxisModeState(mode, options) {
    const next = UP_AXIS_MODES.includes(mode) ? mode : 'auto';
    if (typeof deps.setUpAxisMode === 'function') {
      deps.setUpAxisMode(next);
    } else {
      getRendererCore()?.upAxisController?.setMode?.(next);
    }
    if (store.get('upAxisMode') !== next) store.set('upAxisMode', next);
    savePreferences({ upAxisMode: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) {
      toast(`Up-Axis: ${next === 'auto' ? 'Auto' : next}`);
    }
    return next;
  }

  /** @param {{ silent?: boolean }} [options] */
  function toggleUpAxisFlipState(options) {
    if (typeof deps.toggleUpAxisFlip === 'function') {
      deps.toggleUpAxisFlip();
    } else if (typeof getRendererCore()?.upAxisController?.toggleFlip === 'function') {
      getRendererCore().upAxisController.toggleFlip();
    } else {
      store.set('upAxisFlipped', !Boolean(store.get('upAxisFlipped')));
    }
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) {
      toast(`Up-Axis Flip: ${store.get('upAxisFlipped') ? 'Inverted' : 'Normal'}`);
    }
    return Boolean(store.get('upAxisFlipped'));
  }

  /** @param {'auto'|'dark'|'light'|'subtle'} style @param {{ silent?: boolean }} [options] */
  function setEdgeStyleState(style, options) {
    const next = EDGE_STYLE_MODES.includes(style) ? style : 'auto';
    if (typeof deps.setEdgeStyle === 'function') {
      deps.setEdgeStyle(next);
    } else if (typeof getRendererCore()?.setEdgeStyle === 'function') {
      getRendererCore().setEdgeStyle(next);
    }
    if (store.get('edgeStyle') !== next) store.set('edgeStyle', next);
    savePreferences({ edgeStyle: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) {
      toast(`Edge Style: ${next.toUpperCase()}`);
    }
    return next;
  }

  /** @param {string} preset @param {{ silent?: boolean, keepDisplayMode?: boolean }} [options] */
  function setMatcapPresetState(preset, options) {
    const next = MATCAP_PRESET_IDS.includes(preset) ? preset : 'industrial_clay';
    activeMatcapPreset = next;
    if (typeof deps.setMatcapPreset === 'function') {
      deps.setMatcapPreset(next);
    } else {
      /** @type {any} */ (getDisplayModes())?.setMatcapPreset?.(next);
    }
    if (!(options && options.keepDisplayMode) && store.get('displayMode') !== 'matcap') {
      delegateDisplayMode('matcap', { silent: true });
    }
    savePreferences({ matcapPreset: next });
    syncViewControlsUi();
    reqRender(2);
    if (!(options && options.silent)) toast(`Matcap Preset: ${next.replace('_', ' ')}`);
    return next;
  }

  /** @param {{ frequency?: number, direction?: 'horizontal'|'vertical' }} [opts] @param {{ silent?: boolean, keepDisplayMode?: boolean }} [options] */
  function setZebraOptionsState(opts = {}, options) {
    if (typeof opts.frequency === 'number' && isFinite(opts.frequency)) {
      activeZebraFreq = Math.max(6, Math.min(48, Math.round(opts.frequency)));
    }
    if (opts.direction === 'horizontal' || opts.direction === 'vertical') {
      activeZebraDirection = opts.direction;
    }
    const payload = { frequency: activeZebraFreq, direction: activeZebraDirection };
    if (typeof deps.setZebraOptions === 'function') {
      deps.setZebraOptions(payload);
    } else {
      /** @type {any} */ (getDisplayModes())?.setZebraOptions?.(payload);
    }
    if (!(options && options.keepDisplayMode) && store.get('displayMode') !== 'zebra') {
      delegateDisplayMode('zebra', { silent: true });
    }
    savePreferences({ zebraFreq: activeZebraFreq, zebraDirection: activeZebraDirection });
    syncViewControlsUi();
    reqRender(2);
    return payload;
  }

  /** @param {number} deg @param {{ silent?: boolean }} [options] */
  function setRealViewEnvRotation(deg, options) {
    const val = Math.max(0, Math.min(360, Math.round(Number(deg) || 0)));
    activeRealViewEnvRot = val;
    if (typeof document !== 'undefined') {
      const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('rv-env-rot-slider'));
      if (slider) slider.value = String(val);
      const out = document.getElementById('rv-env-rot-val');
      if (out) out.textContent = `${val}°`;
    }
    const rv = /** @type {any} */ (getRealView());
    if (typeof deps.setRealViewEnvRotation === 'function') deps.setRealViewEnvRotation(val);
    else rv?.setEnvRotation?.(val);
    if (!(options && options.silent)) savePreferences({ envRotation: val });
    reqRender(2);
    return val;
  }

  /** @param {number} blur @param {{ silent?: boolean }} [options] */
  function setRealViewFloorBlur(blur, options) {
    const num = Number(blur);
    const val = Math.max(0, Math.min(1, isFinite(num) ? num : 0.35));
    activeRealViewFloorBlur = val;
    if (typeof document !== 'undefined') {
      const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('rv-floor-blur-slider'));
      if (slider) slider.value = String(val);
      const out = document.getElementById('rv-floor-blur-val');
      if (out) out.textContent = `${Math.round(val * 100)}%`;
    }
    const rv = /** @type {any} */ (getRealView());
    if (typeof deps.setRealViewFloorBlur === 'function') deps.setRealViewFloorBlur(val);
    else rv?.setFloorBlur?.(val);
    if (!(options && options.silent)) savePreferences({ realViewFloorBlur: val });
    reqRender(2);
    return val;
  }

  /** @param {number} refl @param {{ silent?: boolean }} [options] */
  function setRealViewFloorReflectivity(refl, options) {
    const num = Number(refl);
    const val = Math.max(0, Math.min(1, isFinite(num) ? num : 0.4));
    activeRealViewFloorRefl = val;
    if (typeof document !== 'undefined') {
      const slider = /** @type {HTMLInputElement | null} */ (document.getElementById('rv-floor-refl-slider'));
      if (slider) slider.value = String(val);
      const out = document.getElementById('rv-floor-refl-val');
      if (out) out.textContent = `${Math.round(val * 100)}%`;
    }
    const rv = /** @type {any} */ (getRealView());
    if (typeof deps.setRealViewFloorReflectivity === 'function') deps.setRealViewFloorReflectivity(val);
    else rv?.setFloorReflectivity?.(val);
    if (!(options && options.silent)) savePreferences({ realViewFloorReflectivity: val });
    reqRender(2);
    return val;
  }

  /**
   * Bind all toolbar buttons, ViewCube mini controls, Info Badge actions, Hints toggle & Clean HUD button cleanly.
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
    bindClick('btn-blueprint-dock', () => { triggerBlueprintToggle(); });
    bindClick('btn-exit-clean-hud', () => { toggleCleanHudMode(false); });
    bindClick('btn-toggle-hints', () => { setHintsExpanded(!isHintsExpanded); });

    // Top-left Info Badge interactions
    bindClick('badge-filename', () => {
      const name = String(document.getElementById('badge-filename')?.textContent || deps.getModelName?.() || store.get('modelName') || '').trim();
      if (!name || name === 'Loading STEP Model...') return;
      const sent = postHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text: name });
      if (!sent && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(name).catch(() => {});
      }
      toast(`Copied filename: ${name}`);
    });
    bindClick('btn-reveal-file', () => {
      const fileName = String(deps.getModelName?.() || store.get('modelName') || document.getElementById('badge-filename')?.textContent || '').trim();
      const sent = postHost({ type: 'REVEAL_FILE', action: 'REVEAL_FILE', fileName });
      if (!sent) toast('Reveal in Explorer requires QuickLook desktop host');
    });
    bindClick('btn-open-external', () => {
      const fileName = String(deps.getModelName?.() || store.get('modelName') || document.getElementById('badge-filename')?.textContent || '').trim();
      const sent = postHost({ type: 'OPEN_EXTERNAL', action: 'OPEN_EXTERNAL', fileName });
      if (!sent) toast('Open in CAD app requires QuickLook desktop host');
    });
    bindClick('btn-collapse-badge', () => { setBadgeCollapsed(!isBadgeCollapsed); });

    // ViewCube Home, Roll & Ortho/Persp buttons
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
    const vc = getViewCubeEngine();
    if (!vc || typeof vc.getHitboxes !== 'function' || vc.getHitboxes().length === 0) {
      bindClick('vc-btn-roll-ccw', () => { getViewCubeEngine()?.rollCamera?.(-Math.PI / 2); });
      bindClick('vc-btn-roll-cw', () => { getViewCubeEngine()?.rollCamera?.(Math.PI / 2); });
    }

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
    syncInfoBadgeMetadata();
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
    if (pct > 0) {
      const sec = document.getElementById('tree-explode-section');
      sec?.classList?.remove('collapsed');
      document.getElementById('btn-explode-collapse')?.setAttribute?.('aria-expanded', 'true');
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
      { id: 'mode-xray-all', category: 'Display Modes', label: 'Display: X-Ray All Bodies', shortcut: '', action: () => delegateDisplayMode('xray_all') },
      { id: 'mode-realview', category: 'Display Modes', label: 'Toggle RealView Studio PBR Reflections', shortcut: '', action: () => document.getElementById('btn-realview')?.click() },
      { id: 'rv-scene-light', category: 'Display Modes', label: 'RealView Scene: 3-Point Light Studio', shortcut: '', action: () => selectRealViewScene('sw_studio_light') },
      { id: 'rv-scene-dark', category: 'Display Modes', label: 'RealView Scene: Dark Studio', shortcut: '', action: () => selectRealViewScene('industrial_dark') },
      { id: 'rv-scene-showroom', category: 'Display Modes', label: 'RealView Scene: Showroom Reflections', shortcut: '', action: () => selectRealViewScene('showroom') },
      { id: 'rv-scene-workshop', category: 'Display Modes', label: 'RealView Scene: Warm Workshop', shortcut: '', action: () => selectRealViewScene('warm_workshop') },
      { id: 'rv-scene-cove', category: 'Display Modes', label: 'RealView Scene: White Cyclorama Cove', shortcut: '', action: () => selectRealViewScene('white_cyclorama') },
      { id: 'rv-ssao-toggle', category: 'Display Modes', label: 'Toggle GTAO Ambient Occlusion', shortcut: '', action: () => toggleSsaoControl() },

      { id: 'scene-view-menu', category: 'Scene & View Controls', label: 'Open View & Display Settings Popover', shortcut: 'V', action: () => setViewPopoverOpen(true) },
      { id: 'scene-grid', category: 'Scene & View Controls', label: 'Toggle Floor Grid', shortcut: 'G', action: () => setGridVisibleState(!(store.get('gridVisible') !== false)) },
      { id: 'scene-shadow', category: 'Scene & View Controls', label: 'Toggle Ground Contact Shadow', shortcut: '', action: () => setContactShadowVisibleState(!(store.get('contactShadowVisible') !== false)) },
      { id: 'scene-origin', category: 'Scene & View Controls', label: 'Toggle Origin Axes (0,0,0)', shortcut: '', action: () => setOriginAxesVisibleState(!Boolean(store.get('originAxesVisible'))) },
      { id: 'scene-viewcube', category: 'Scene & View Controls', label: 'Toggle 3D ViewCube', shortcut: '', action: () => setViewCubeVisibleState(!(store.get('viewCubeVisible') !== false)) },
      { id: 'scene-triad', category: 'Scene & View Controls', label: 'Toggle Axis Triad', shortcut: '', action: () => setTriadVisibleState(!(store.get('triadVisible') !== false)) },
      { id: 'scene-clean-hud', category: 'Scene & View Controls', label: 'Toggle Clean Presentation Mode', shortcut: 'H', action: () => toggleCleanHudMode() },
      { id: 'scene-orbit-free', category: 'Scene & View Controls', label: 'Orbit Mode: Free CAD', shortcut: '', action: () => setOrbitModeState('free') },
      { id: 'scene-orbit-turntable', category: 'Scene & View Controls', label: 'Orbit Mode: Turntable', shortcut: '', action: () => setOrbitModeState('turntable') },
      { id: 'input-mode-mouse', category: 'Scene & View Controls', label: 'Input Mode: Mouse (Default)', shortcut: '', action: () => setInputModeState('mouse') },
      { id: 'input-mode-trackpad', category: 'Scene & View Controls', label: 'Input Mode: Trackpad (2-Finger Orbit)', shortcut: '', action: () => setInputModeState('trackpad') },

      { id: 'tool-drawer', category: 'Workbench Tools', label: 'Toggle Inspector Drawer', shortcut: 'Tab', action: () => toggleDrawer(activeTab || 'tree') },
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
      { id: 'tool-blueprint', category: 'Workbench Tools', label: 'Open 2D Engineering Blueprint Studio', shortcut: 'D', action: () => triggerBlueprintToggle() },
      { id: 'tool-bom-csv', category: 'Workbench Tools', label: 'Export Assembly BOM (CSV)', shortcut: '', action: () => getCadInteractions()?.exportBomCsv?.() },
      { id: 'tool-bom-copy', category: 'Workbench Tools', label: 'Copy Assembly BOM Table', shortcut: '', action: () => getCadInteractions()?.copyBomTable?.() },
      { id: 'tool-explode', category: 'Workbench Tools', label: 'Toggle Exploded Assembly View', shortcut: 'X', action: () => document.getElementById('btn-explode')?.click() },
      { id: 'tool-explode-axial-x', category: 'Workbench Tools', label: 'Explode Mode: Axial X', shortcut: '', action: () => selectExplodeMode('axial_x') },
      { id: 'tool-explode-axial-y', category: 'Workbench Tools', label: 'Explode Mode: Axial Y', shortcut: '', action: () => selectExplodeMode('axial_y') },
      { id: 'tool-explode-axial-z', category: 'Workbench Tools', label: 'Explode Mode: Axial Z', shortcut: '', action: () => selectExplodeMode('axial_z') },
      { id: 'tool-bbox', category: 'Workbench Tools', label: 'Toggle 3D Bounding Envelope', shortcut: 'B', action: () => toggleBoundingBox() },
      { id: 'tool-undo', category: 'Workbench Tools', label: 'Undo Last Workspace Action', shortcut: 'Ctrl+Z', action: () => triggerUndo() },
      { id: 'tool-redo', category: 'Workbench Tools', label: 'Redo Last Workspace Action', shortcut: 'Ctrl+Y', action: () => triggerRedo() },
      { id: 'tool-reset-all', category: 'Workbench Tools', label: 'Reset All Active Tools & Overlays', shortcut: '', action: () => resetWorkspaceTools() },

      { id: 'cap-quick-copy', category: 'Capture Studio', label: 'Quick Copy 2× Studio Render to Clipboard', shortcut: 'Ctrl+Shift+C', action: () => getCaptureStudio()?.quickCopyStudioRender?.() },
      { id: 'cap-mode-studio', category: 'Capture Studio', label: 'Capture Studio: Mode 1: Studio Render', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-none')?.click(); } },
      { id: 'cap-mode-review', category: 'Capture Studio', label: 'Capture Studio: Mode 2: Engineering Review Shot', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-review')?.click(); } },
      { id: 'cap-mode-iso', category: 'Capture Studio', label: 'Capture Studio: Mode 3: ISO 7200 Spec Sheet', shortcut: '', action: () => { openDrawer('export'); document.getElementById('snap-tb-full')?.click(); } },

      { id: 'view-fit', category: 'Camera & Navigation', label: 'Zoom to Fit All', shortcut: 'F / R', action: () => triggerFitView() },
      { id: 'view-normal-to', category: 'Camera & Navigation', label: 'Normal To Selected Face / Nearest Plane', shortcut: 'N', action: () => triggerNormalToView() },
      { id: 'view-iso', category: 'Camera & Navigation', label: 'Camera: Isometric View', shortcut: '1', action: () => triggerStandardView('iso') },
      { id: 'view-top', category: 'Camera & Navigation', label: 'Camera: Top Plan View', shortcut: '2', action: () => triggerStandardView('top') },
      { id: 'view-front', category: 'Camera & Navigation', label: 'Camera: Front Elevation View', shortcut: '3', action: () => triggerStandardView('front') },
      { id: 'view-right', category: 'Camera & Navigation', label: 'Camera: Right Profile View', shortcut: '4', action: () => triggerStandardView('right') },
      { id: 'view-ortho', category: 'Camera & Navigation', label: 'Toggle Orthographic / Perspective Camera', shortcut: 'O', action: () => document.getElementById('vc-btn-persp')?.click() },
      { id: 'view-autorotate', category: 'Camera & Navigation', label: 'Toggle Auto-Rotate', shortcut: '', action: () => triggerAutoRotateToggle() },
      { id: 'view-bookmark-save-1', category: 'Camera & Navigation', label: 'Save Camera Bookmark Slot 1', shortcut: 'Shift+1', action: () => triggerBookmarkSave(1) },
      { id: 'view-bookmark-recall-1', category: 'Camera & Navigation', label: 'Recall Camera Bookmark Slot 1', shortcut: 'Alt+1', action: () => triggerBookmarkRecall(1) },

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

    const bodies = getModelBodies();
    if (q && bodies.length > 0) {
      /** @type {Array<{id:string,category:string,label:string,shortcut:string,iconSvg:string,action:Function}>} */
      const bodyCmds = [];
      for (const b of bodies) {
        const bName = String(b?.name || b?.displayName || `Body ${b?.id ?? ''}`).trim();
        if (bName && bName.toLowerCase().includes(q)) {
          const isSurface = Boolean(b?.isSurface);
          bodyCmds.push({
            id: `body-${b.id}`,
            category: 'Model Parts & Bodies',
            label: bName,
            shortcut: 'Focus',
            iconSvg: renderCadIcon(isSurface ? 'surfaceBody' : 'solidBody', { size: 14 }),
            action: () => {
              const tree = getAssemblyTree();
              if (tree && typeof tree.selectAndFocusBody === 'function') {
                if (store.get('selectedBodyId') === b.id && typeof tree.zoomToBody === 'function') {
                  tree.zoomToBody(b.id);
                } else {
                  tree.selectAndFocusBody(b.id);
                }
              } else {
                store.set('selectedBodyId', b.id);
              }
            }
          });
          if (bodyCmds.length >= 16) break;
        }
      }
      if (bodyCmds.length > 0) {
        filteredCommands = [...bodyCmds, ...filteredCommands];
      }
    }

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

      const labelWrap = document.createElement('span');
      labelWrap.className = 'cmd-palette-item-main';
      if (cmd.iconSvg) {
        const iconSpan = document.createElement('span');
        iconSpan.className = 'cmd-palette-item-icon';
        iconSpan.setAttribute('aria-hidden', 'true');
        iconSpan.innerHTML = cmd.iconSvg;
        labelWrap.appendChild(iconSpan);
      }
      const labelSpan = document.createElement('span');
      labelSpan.textContent = cmd.label;
      labelWrap.appendChild(labelSpan);
      btn.appendChild(labelWrap);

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
  function hasAnyBlockingModalOpen() {
    if (activeStateRegistry?.hasBlockingModalOpen?.()) return true;
    if (isCmdPaletteOpen || isShortcutsModalOpen) return true;
    if (typeof document === 'undefined') return false;
    const bpModal = document.getElementById('blueprint-preview-modal');
    if (bpModal && (bpModal.classList?.contains('open') || (bpModal.style?.display && bpModal.style.display !== 'none'))) return true;
    const scModal = document.getElementById('shortcuts-overlay-modal');
    if (scModal && (scModal.classList?.contains('open') || (scModal.style?.display && scModal.style.display !== 'none'))) return true;
    const cpModal = document.getElementById('command-palette-modal');
    if (cpModal && (cpModal.classList?.contains('open') || (cpModal.style?.display && cpModal.style.display !== 'none'))) return true;
    return false;
  }

  /** @param {any} el */
  function computeFocusCaptureFlags(el) {
    const editable = isEditableElement(el);
    const modalOpen = hasAnyBlockingModalOpen();
    const tag = el?.tagName ? String(el.tagName).toUpperCase() : '';
    const inputType = tag === 'INPUT' ? String(el.type || el.getAttribute?.('type') || '').toLowerCase() : '';
    const role = typeof el?.getAttribute === 'function' ? String(el.getAttribute('role') || '').toLowerCase() : '';
    const isSpaceControl = tag === 'BUTTON' || tag === 'A' || inputType === 'checkbox' || inputType === 'radio' || role === 'tab' || role === 'button';
    const isArrowControl = inputType === 'range';
    return {
      isFocused: editable,
      captureSpace: editable || modalOpen || isSpaceControl,
      captureArrows: editable || modalOpen || isArrowControl
    };
  }

  /**
   * @param {boolean} isFocused
   * @param {{ captureSpace?: boolean, captureArrows?: boolean }} [opts]
   */
  function reportInputFocus(isFocused, opts = undefined) {
    const next = Boolean(isFocused);
    const modalOpen = hasAnyBlockingModalOpen();
    const nextCapSpace = opts && typeof opts.captureSpace === 'boolean' ? opts.captureSpace : (next || modalOpen);
    const nextCapArrows = opts && typeof opts.captureArrows === 'boolean' ? opts.captureArrows : (next || modalOpen);
    if (_isInputFocused === next && _captureSpace === nextCapSpace && _captureArrows === nextCapArrows) return;
    _isInputFocused = next;
    _captureSpace = nextCapSpace;
    _captureArrows = nextCapArrows;
    store.set('isInputFocused', next, { silent: true });
    postHost({
      type: 'INPUT_FOCUS_STATE',
      action: 'INPUT_FOCUS_STATE',
      isFocused: next,
      captureSpace: nextCapSpace,
      captureArrows: nextCapArrows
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
      const viewPop = document.getElementById('view-controls-popover');
      if (viewPop && viewPop.classList?.contains('open')) {
        setViewPopoverOpen(false);
        return 'view-popover';
      }
      const dockPop = document.getElementById('dock-overflow-popover');
      if (dockPop && dockPop.classList?.contains('open')) {
        setDockOverflowOpen(false);
        return 'dock-overflow-popover';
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

    // 4b. Clean Presentation HUD
    if (isCleanHudMode) {
      toggleCleanHudMode(false, { silent: true });
      return 'clean-hud';
    }

    // 4c. Active Hole / Face / Body highlight
    const tree = getAssemblyTree();
    if (store.get('activeHoleId')) {
      tree?.clearHoleHighlight?.();
      syncToolActiveStateUi();
      return 'hole-highlight';
    }
    if (store.get('activeFeatureId')) {
      tree?.clearFeatureHighlight?.();
      syncToolActiveStateUi();
      return 'feature-highlight';
    }
    if (store.get('selectedFaceInfo') || store.get('selectedFaceGroup')) {
      tree?.deselectFace?.();
      syncToolActiveStateUi();
      return 'face-selection';
    }

    // 4d. Pinned Reference Plane / Origin
    const refGeo = getReferenceGeometryEngine();
    const refSt = refGeo?.getState?.();
    if (refSt && ((Array.isArray(refSt.pinnedPlanes) && refSt.pinnedPlanes.length > 0) || refSt.originPinned)) {
      refGeo.clearAll?.();
      syncReferenceGeometryUi(refGeo.getState?.());
      return 'reference-geometry';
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
      syncToolActiveStateUi();
      return 'measure-tool';
    }
    if (store.get('isSectionActive')) {
      getSectionEngine()?.toggleSectionView?.(false);
      store.set('isSectionActive', false);
      syncToolActiveStateUi();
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
    userPausedMeasure = false;
    userPausedSection = false;

    // Deactivate transient inspection tools so they never leak from a previous file
    const meas = getMeasureEngine();
    if (meas) {
      if (typeof meas.toggleMeasureMode === 'function') meas.toggleMeasureMode(false);
      else if (typeof meas.resetAll === 'function') meas.resetAll();
    }
    store.set('isMeasureActive', false);
    store.set('measureSnapFilter', 'auto');

    if (store.get('isSectionActive')) {
      getSectionEngine()?.toggleSectionView?.(false);
    }
    store.set('isSectionActive', false);

    getCadAnalysis()?.resetAnalysisState?.();

    if (Number(store.get('currentExplodePercent')) > 0) {
      getExplodedView()?.resetExplodedView?.();
    }
    store.set('currentExplodePercent', 0);

    getCadInteractions()?.closeContextMenu?.();
    getAppearancePopover()?.closeColorPickerPopover?.();
    setUnitPopoverOpen(false);
    setRealViewPopoverOpen(false);
    setViewPopoverOpen(false);
    if (isCleanHudMode) toggleCleanHudMode(false, { silent: true });
    setBadgeCollapsed(false, { silent: true });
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
    getReferenceGeometryEngine()?.clearAll?.();
    syncReferenceGeometryUi();

    if (isBoundingBoxActive) {
      toggleBoundingBox(false);
    }

    if (typeof document !== 'undefined') {
      const dimText = document.getElementById('dim-text');
      if (dimText) dimText.textContent = '';
      const badgeDim = document.getElementById('badge-dim');
      if (badgeDim) badgeDim.style.display = 'none';
      const swDesc = document.getElementById('badge-sw-desc');
      if (swDesc) {
        swDesc.textContent = '';
        swDesc.style.display = 'none';
      }
      const formatPill = document.getElementById('badge-format-pill');
      if (formatPill) formatPill.textContent = 'STEP';
      const isoBanner = document.getElementById('isolate-banner');
      if (isoBanner) isoBanner.style.display = 'none';
      const verEl = document.getElementById('hint-version-text');
      if (verEl) verEl.textContent = getAutoUpdater()?.getCurrentVersion?.() || APP_CURRENT_VERSION;
      const appBadge = document.getElementById('app-version-badge');
      if (appBadge) appBadge.textContent = getAutoUpdater()?.getCurrentVersion?.() || APP_CURRENT_VERSION;
    }

    syncToolActiveStateUi();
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
        const flags = computeFocusCaptureFlags(e?.target);
        reportInputFocus(flags.isFocused, {
          captureSpace: flags.captureSpace,
          captureArrows: flags.captureArrows
        });
      });
      document.addEventListener('focusout', () => {
        const modalOpen = hasAnyBlockingModalOpen();
        reportInputFocus(false, { captureSpace: modalOpen, captureArrows: modalOpen });
      });
    }
  }

  // =========================================================================
  // 9. Right Inspector Drawer, Resize/Edge Handle, Multi-Tool Coexistence & RealView v3
  // =========================================================================
  function getDrawerWidthPx() {
    if (typeof document !== 'undefined') {
      const docStyle = /** @type {any} */ (document.documentElement?.style);
      const inlineRaw = docStyle
        ? (typeof docStyle.getPropertyValue === 'function'
            ? docStyle.getPropertyValue('--token-drawer-width')
            : docStyle['--token-drawer-width'])
        : '';
      if (inlineRaw) {
        const parsedInline = parseFloat(inlineRaw);
        if (isFinite(parsedInline) && parsedInline > 0) return clampDrawerWidth(parsedInline);
      }
      const drawer = document.getElementById('inspector-drawer');
      if (drawer && typeof drawer.offsetWidth === 'number' && drawer.offsetWidth > 0) {
        return clampDrawerWidth(drawer.offsetWidth);
      }
    }
    return drawerWidthPx;
  }

  /** @param {number} widthPx @param {{ persist?: boolean }} [options] */
  function applyDrawerWidthPx(widthPx, options) {
    const w = clampDrawerWidth(widthPx);
    drawerWidthPx = w;
    if (typeof document !== 'undefined') {
      const docStyle = /** @type {any} */ (document.documentElement?.style);
      if (docStyle) {
        if (typeof docStyle.setProperty === 'function') {
          docStyle.setProperty('--token-drawer-width', `${w}px`);
        } else {
          docStyle['--token-drawer-width'] = `${w}px`;
        }
      }
      const handle = document.getElementById('drawer-resize-handle');
      handle?.setAttribute?.('aria-valuenow', String(w));
    }
    if (isDrawerOpen && !isCleanHudMode) {
      notifyViewportInset(true, false);
    }
    if (!options || options.persist !== false) {
      savePreferences({ drawerWidthPx: w });
    }
    reflowToolbarDock();
    repositionOpenPopovers();
    return w;
  }

  function syncDrawerEdgeAndResizeUi() {
    if (typeof document === 'undefined') return;
    const edgeBtn = document.getElementById('btn-drawer-edge-toggle');
    if (edgeBtn) {
      edgeBtn.classList?.toggle('open', isDrawerOpen);
      edgeBtn.setAttribute?.('aria-expanded', isDrawerOpen ? 'true' : 'false');
      edgeBtn.title = isDrawerOpen ? 'Collapse Inspector [Tab]' : 'Expand Inspector [Tab]';
    }
    const handle = document.getElementById('drawer-resize-handle');
    handle?.setAttribute?.('aria-valuenow', String(getDrawerWidthPx()));
  }

  function syncToolActiveStateUi() {
    if (typeof document === 'undefined') return;
    const isSecOn = Boolean(store.get('isSectionActive'));
    const isMeasOn = Boolean(store.get('isMeasureActive'));
    const pinnedList = getMeasureEngine()?.getPinnedMeasurements?.();
    const hasPins = Array.isArray(pinnedList) && pinnedList.length > 0;
    const isExplodeOn = Number(store.get('currentExplodePercent')) > 0;
    const isolatedId = store.get('isolatedBodyId');
    const isIsolated = isolatedId !== null && isolatedId !== undefined && isolatedId !== -1;
    const analysis = /** @type {any} */ (getCadAnalysis());
    const isAnalysisOn = Boolean(
      store.get('analysisMode') ||
      analysis?.isWallThicknessActive?.() ||
      analysis?.isDraftActive?.() ||
      analysis?.isOverhangActive?.() ||
      analysis?.isManifoldActive?.() ||
      analysis?.isComActive?.() ||
      analysis?.hasCollisionHighlights?.()
    );

    const btnSecPill = document.getElementById('btn-section-active-toggle');
    if (btnSecPill) {
      btnSecPill.classList?.toggle('active', isSecOn);
      btnSecPill.setAttribute?.('aria-pressed', isSecOn ? 'true' : 'false');
      btnSecPill.textContent = isSecOn ? 'Section: ON' : 'Section: OFF';
    }
    const btnMeasPill = document.getElementById('btn-measure-active-toggle');
    if (btnMeasPill) {
      btnMeasPill.classList?.toggle('active', isMeasOn);
      btnMeasPill.setAttribute?.('aria-pressed', isMeasOn ? 'true' : 'false');
      btnMeasPill.textContent = isMeasOn ? 'Measure: ON' : 'Measure: OFF';
    }
    const chkMeas = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-measure-active'));
    if (chkMeas) chkMeas.checked = isMeasOn;
    const chkSec = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-section-active'));
    if (chkSec) chkSec.checked = isSecOn;

    const dotStates = {
      tree: isExplodeOn || isIsolated,
      measure: isMeasOn || hasPins,
      section: isSecOn,
      analysis: isAnalysisOn
    };
    Object.entries(dotStates).forEach(([tabName, isActiveTool]) => {
      const tabBtn = document.querySelector?.(`.drawer-tab[data-tab="${tabName}"]`);
      tabBtn?.classList?.toggle('tool-active', Boolean(isActiveTool));
      const dot = document.querySelector?.(`.drawer-tab[data-tab="${tabName}"] .drawer-tab-dot`);
      dot?.classList?.toggle('tool-active', Boolean(isActiveTool));
    });

    const targetToolId = isDrawerOpen
      ? ((/** @type {Record<string, string>} */ (MAP_TAB_TO_TOOL))[activeTab] || null)
      : null;
    Object.entries(MAP_TOOL_TO_TAB).forEach(([btnId]) => {
      const btn = document.getElementById(btnId);
      if (!btn) return;
      const toolLive =
        (btnId === 'btn-measure' && (isMeasOn || hasPins)) ||
        (btnId === 'btn-section' && isSecOn) ||
        (btnId === 'btn-analysis' && isAnalysisOn);
      btn.classList?.toggle('active', btnId === targetToolId || toolLive);
    });
    syncDockOverflowActiveHighlight();
    syncActiveToolsStrip();

    // Keep the currently visible drawer tab's inner panel mounted even when its tool is turned OFF
    // via an #active-tools-strip chip, Reset All, Esc, or shortcut key.
    if (isDrawerOpen) {
      /** @type {Record<string, string>} */
      const activeInnerPanels = {
        tree: 'tree-panel',
        measure: 'measure-card',
        section: 'section-panel',
        mass: 'props-card',
        analysis: 'analysis-panel',
        export: 'snapshot-panel'
      };
      const innerId = activeInnerPanels[activeTab];
      if (innerId) {
        const innerEl = document.getElementById(innerId);
        if (innerEl && innerEl.style) innerEl.style.display = 'flex';
      }
    }
  }

  function resetWorkspaceTools() {
    if (store.get('isSectionActive')) {
      getSectionEngine()?.toggleSectionView?.(false);
      store.set('isSectionActive', false);
    }
    const meas = getMeasureEngine();
    if (meas) {
      meas.clearAllPins?.();
      meas.clearActiveMeasurement?.(false);
      if (store.get('isMeasureActive')) {
        meas.toggleMeasureMode?.(false);
        store.set('isMeasureActive', false);
      }
    }
    if (Number(store.get('currentExplodePercent')) > 0) {
      getExplodedView()?.animateExplodeTo?.(0);
    }
    const analysis = /** @type {any} */ (getCadAnalysis());
    if (analysis) {
      if (analysis.isWallThicknessActive?.()) analysis.toggleWallThicknessHeatmap?.(false);
      if (analysis.isDraftActive?.()) analysis.toggleDraftAngle?.(false);
      if (analysis.isOverhangActive?.()) analysis.toggleOverhangHeatmap?.(false);
      if (analysis.isManifoldActive?.()) analysis.toggleManifoldEdges?.(false);
      if (analysis.isComActive?.()) analysis.toggleCenterOfMass?.(false);
      analysis.clearCollisionHighlights?.();
    }
    const tree = getAssemblyTree();
    tree?.showAllBodies?.();
    tree?.clearHoleHighlight?.();
    tree?.clearFeatureHighlight?.();
    getReferenceGeometryEngine()?.clearAll?.();
    syncReferenceGeometryUi();
    if (isBoundingBoxActive) toggleBoundingBox(false);
    syncToolActiveStateUi();
    toast('Workspace reset: all active overlays cleared');
  }

  function syncActiveToolsStrip() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const strip = document.getElementById('active-tools-strip');
    if (!strip || typeof document.createElement !== 'function') return;

    /** @type {Array<{ id: string, label: string, tab?: string, subtab?: string, onDismiss: () => void }>} */
    const chips = [];

    if (store.get('isSectionActive')) {
      const secSt = getSectionEngine()?.getState?.() || {};
      const axisLbl = secSt.isDualSectionActive
        ? `Quarter ${(secSt.sectionAxis || 'X').toUpperCase()}+${(secSt.secondarySectionAxis || 'Y').toUpperCase()}`
        : `Section ${(secSt.sectionAxis || 'X').toUpperCase()}`;
      chips.push({
        id: 'section',
        label: axisLbl,
        tab: 'section',
        onDismiss: () => {
          userPausedSection = true;
          getSectionEngine()?.toggleSectionView?.(false);
          store.set('isSectionActive', false);
          syncToolActiveStateUi();
        }
      });
    }

    const pinnedList = getMeasureEngine()?.getPinnedMeasurements?.();
    const pinCount = Array.isArray(pinnedList) ? pinnedList.length : 0;
    const isMeasOn = Boolean(store.get('isMeasureActive'));
    if (isMeasOn || pinCount > 0) {
      chips.push({
        id: 'measure',
        label: pinCount > 0 ? `Measure (${pinCount} pin${pinCount > 1 ? 's' : ''})` : 'Measure',
        tab: 'measure',
        onDismiss: () => {
          userPausedMeasure = true;
          getMeasureEngine()?.clearAllPins?.();
          getMeasureEngine()?.clearActiveMeasurement?.(false);
          getMeasureEngine()?.toggleMeasureMode?.(false);
          store.set('isMeasureActive', false);
          syncToolActiveStateUi();
        }
      });
    }

    const explodePct = Math.round(Number(store.get('currentExplodePercent')) || 0);
    if (explodePct > 0) {
      chips.push({
        id: 'explode',
        label: `Explode ${explodePct}%`,
        tab: 'tree',
        onDismiss: () => {
          getExplodedView()?.animateExplodeTo?.(0);
          syncToolActiveStateUi();
        }
      });
    }

    const analysis = /** @type {any} */ (getCadAnalysis());
    if (analysis?.isWallThicknessActive?.()) {
      chips.push({
        id: 'wall',
        label: 'Wall DFM',
        tab: 'analysis',
        onDismiss: () => {
          analysis.toggleWallThicknessHeatmap?.(false);
          syncToolActiveStateUi();
        }
      });
    }
    if (analysis?.isDraftActive?.()) {
      chips.push({
        id: 'draft',
        label: 'Draft Angle',
        tab: 'analysis',
        onDismiss: () => {
          analysis.toggleDraftAngle?.(false);
          syncToolActiveStateUi();
        }
      });
    }
    if (analysis?.isOverhangActive?.()) {
      chips.push({
        id: 'overhang',
        label: 'Overhangs',
        tab: 'analysis',
        onDismiss: () => {
          analysis.toggleOverhangHeatmap?.(false);
          syncToolActiveStateUi();
        }
      });
    }
    if (analysis?.isComActive?.()) {
      chips.push({
        id: 'com',
        label: 'CoM Gizmo',
        tab: 'analysis',
        onDismiss: () => {
          analysis.toggleCenterOfMass?.(false);
          syncToolActiveStateUi();
        }
      });
    }
    if (analysis?.hasCollisionHighlights?.()) {
      chips.push({
        id: 'collision',
        label: 'Collisions',
        tab: 'analysis',
        onDismiss: () => {
          analysis.clearCollisionHighlights?.({ clearResults: true });
          syncToolActiveStateUi();
        }
      });
    }

    if (isBoundingBoxActive) {
      chips.push({
        id: 'bbox',
        label: '3D BBox',
        onDismiss: () => {
          toggleBoundingBox(false);
          syncToolActiveStateUi();
        }
      });
    }

    const bodies = getModelBodies();
    const hiddenCount = bodies.filter((b) => b && (b.isHidden === true || b.mesh?.visible === false)).length;
    const isolatedId = store.get('isolatedBodyId');
    const isIsolated = isolatedId !== null && isolatedId !== undefined && isolatedId !== -1;
    if (isIsolated) {
      const isoBody = bodies.find((b) => b && b.id === isolatedId);
      chips.push({
        id: 'isolated',
        label: `Isolated: ${isoBody?.name || 'Body'}`,
        tab: 'tree',
        onDismiss: () => {
          getAssemblyTree()?.resetBodyIsolation?.();
          syncToolActiveStateUi();
        }
      });
    } else if (hiddenCount > 0) {
      chips.push({
        id: 'hidden',
        label: `Hidden: ${hiddenCount}`,
        tab: 'tree',
        onDismiss: () => {
          getAssemblyTree()?.showAllBodies?.();
          syncToolActiveStateUi();
        }
      });
    }

    if (activeStateRegistry && typeof activeStateRegistry.getActiveChips === 'function') {
      const existingIds = new Set(chips.map((c) => c.id));
      for (const rc of activeStateRegistry.getActiveChips()) {
        if (!rc || existingIds.has(rc.id)) continue;
        chips.push({
          id: rc.id,
          label: rc.label,
          tab: rc.tab || undefined,
          subtab: rc.subtab || undefined,
          onDismiss: () => {
            rc.onDismiss?.();
            syncToolActiveStateUi();
          }
        });
      }
    }

    strip.textContent = '';
    if (chips.length === 0) {
      strip.style.display = 'none';
      document.body?.classList?.remove('has-active-tools-strip');
      return;
    }
    document.body?.classList?.add('has-active-tools-strip');
    positionActiveToolsStrip();
    positionRefPlaneActionBar();

    for (const c of chips) {
      const chipEl = document.createElement('span');
      chipEl.className = 'active-tool-chip';
      chipEl.dataset.toolChip = c.id;

      const dot = document.createElement('span');
      dot.className = 'active-tool-chip-dot';
      dot.setAttribute('aria-hidden', 'true');

      const lbl = document.createElement('button');
      lbl.type = 'button';
      lbl.className = 'active-tool-chip-label';
      lbl.textContent = c.label;
      if (c.tab) {
        lbl.title = `Open ${c.tab} tab`;
        lbl.addEventListener('click', (ev) => {
          ev?.stopPropagation?.();
          openDrawer(c.tab);
          if (c.subtab && c.tab === 'tree') {
            getAssemblyTree()?.setActiveTreeSubTab?.(c.subtab);
          }
        });
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'active-tool-chip-close';
      closeBtn.textContent = '×';
      closeBtn.title = `Turn off ${c.label}`;
      closeBtn.setAttribute('aria-label', `Turn off ${c.label}`);
      closeBtn.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        c.onDismiss();
      });

      chipEl.appendChild(dot);
      chipEl.appendChild(lbl);
      chipEl.appendChild(closeBtn);
      strip.appendChild(chipEl);
    }

    if (chips.length >= 2) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.id = 'btn-reset-workspace-tools';
      resetBtn.className = 'active-tool-reset-btn';
      resetBtn.textContent = 'Reset All';
      resetBtn.title = 'Clear all active overlays and restore visibility';
      resetBtn.addEventListener('click', (ev) => {
        ev?.stopPropagation?.();
        resetWorkspaceTools();
      });
      strip.appendChild(resetBtn);
    }

    strip.style.display = 'flex';
  }

  function triggerUndo() {
    const mgr = deps.undoManager || null;
    if (mgr && typeof mgr.undo === 'function') {
      const res = mgr.undo();
      if (res && res.ok) {
        toast(`Undo: ${res.label || 'Last Action'}`);
        syncToolActiveStateUi();
        return true;
      }
      toast('Nothing to undo');
      return false;
    }
    if (typeof deps.onUndo === 'function') return Boolean(deps.onUndo());
    return false;
  }

  function triggerRedo() {
    const mgr = deps.undoManager || null;
    if (mgr && typeof mgr.redo === 'function') {
      const res = mgr.redo();
      if (res && res.ok) {
        toast(`Redo: ${res.label || 'Action'}`);
        syncToolActiveStateUi();
        return true;
      }
      toast('Nothing to redo');
      return false;
    }
    if (typeof deps.onRedo === 'function') return Boolean(deps.onRedo());
    return false;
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
      notifyViewportInset(!isCleanHudMode, true);
    } else {
      if (isDrawerOpen) closeDrawer();
      notifyViewportInset(false, true);
    }
  }

  function createDrawerStructure() {
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll?.('.drawer-tab')?.forEach((tabBtn) => {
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

    const edgeToggle = /** @type {any} */ (document.getElementById('btn-drawer-edge-toggle'));
    if (edgeToggle && !edgeToggle._v4EdgeBound) {
      edgeToggle._v4EdgeBound = true;
      edgeToggle.addEventListener('click', (/** @type {any} */ e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        toggleDrawer(activeTab || 'tree');
      });
    }

    const resizeHandle = /** @type {any} */ (document.getElementById('drawer-resize-handle'));
    if (resizeHandle && !resizeHandle._v4ResizeBound) {
      resizeHandle._v4ResizeBound = true;
      const startDrag = (/** @type {any} */ startEvent) => {
        if (typeof startEvent?.clientX !== 'number') return;
        startEvent.preventDefault?.();
        const startX = startEvent.clientX;
        const startWidth = getDrawerWidthPx();
        document.body?.classList?.add('drawer-resizing');

        const onMove = (/** @type {any} */ moveEvent) => {
          const clientX = typeof moveEvent?.clientX === 'number' ? moveEvent.clientX : startX;
          applyDrawerWidthPx(startWidth + (startX - clientX), { persist: false });
        };
        const onUp = () => {
          document.body?.classList?.remove('drawer-resizing');
          savePreferences({ drawerWidthPx });
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('mouseup', onUp);
          }
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('pointermove', onMove);
          window.addEventListener('mousemove', onMove);
          window.addEventListener('pointerup', onUp);
          window.addEventListener('mouseup', onUp);
        }
      };
      resizeHandle.addEventListener('pointerdown', startDrag);
      resizeHandle.addEventListener('mousedown', startDrag);
      resizeHandle.addEventListener('keydown', (/** @type {any} */ e) => {
        const key = e?.key || '';
        const step = e?.shiftKey ? 48 : 16;
        if (key === 'ArrowLeft') {
          e.preventDefault?.();
          applyDrawerWidthPx(getDrawerWidthPx() + step);
        } else if (key === 'ArrowRight') {
          e.preventDefault?.();
          applyDrawerWidthPx(getDrawerWidthPx() - step);
        } else if (key === 'Home') {
          e.preventDefault?.();
          applyDrawerWidthPx(DRAWER_MIN_WIDTH_PX);
        } else if (key === 'End') {
          e.preventDefault?.();
          applyDrawerWidthPx(DRAWER_MAX_WIDTH_PX);
        }
      });
    }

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
    syncDrawerEdgeAndResizeUi();
    syncToolActiveStateUi();
  }

  /** @param {'measure'|'section'} tabName */
  function triggerShortcutTabAndTool(tabName) {
    if (tabName === 'measure') {
      const isOn = Boolean(store.get('isMeasureActive'));
      if (!isOn) {
        openDrawer('measure');
        userPausedMeasure = false;
        getMeasureEngine()?.toggleMeasureMode?.(true);
        if (!store.get('isMeasureActive')) store.set('isMeasureActive', true);
      } else if (!isDrawerOpen || activeTab !== 'measure') {
        openDrawer('measure');
      } else {
        getMeasureEngine()?.toggleMeasureMode?.(false);
        if (store.get('isMeasureActive')) store.set('isMeasureActive', false);
        userPausedMeasure = true;
      }
      syncToolActiveStateUi();
      return;
    }
    if (tabName === 'section') {
      const isOn = Boolean(store.get('isSectionActive'));
      if (!isOn) {
        openDrawer('section');
        userPausedSection = false;
        getSectionEngine()?.toggleSectionView?.(true);
        if (!store.get('isSectionActive')) store.set('isSectionActive', true);
      } else if (!isDrawerOpen || activeTab !== 'section') {
        openDrawer('section');
      } else {
        getSectionEngine()?.toggleSectionView?.(false);
        if (store.get('isSectionActive')) store.set('isSectionActive', false);
        userPausedSection = true;
      }
      syncToolActiveStateUi();
    }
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
    notifyViewportInset(!isCleanHudMode, false);
    switchDrawerTab(tabName);
    syncDrawerEdgeAndResizeUi();
    reflowToolbarDock();
    repositionOpenPopovers();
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

    drawer.querySelectorAll?.('.drawer-tab')?.forEach((t) => t.classList?.remove('active'));

    // Multi-tool coexistence: closing drawer preserves active Section View, Measure/Pins & Exploded View.
    if (closingTab === 'export') {
      getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(false);
    }
    const analysis = getCadAnalysis();
    if (analysis && analysis.isPickingFace?.()) {
      analysis.stopFacePicking?.();
    }
    syncDrawerEdgeAndResizeUi();
    syncToolActiveStateUi();
    reflowToolbarDock();
    repositionOpenPopovers();
    reportInputFocus(false);
  }

  /** @param {string} tabName */
  function switchDrawerTab(tabName) {
    const previousTab = activeTab;
    activeTab = tabName;
    if (typeof document === 'undefined') return;
    const drawer = document.getElementById('inspector-drawer');
    if (!drawer) return;

    drawer.querySelectorAll?.('.drawer-tab')?.forEach((t) => {
      const el = /** @type {HTMLElement} */ (t);
      const isNowActive = el.dataset?.tab === tabName;
      el.classList?.toggle('active', isNowActive);
      if (isNowActive && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ inline: 'nearest', behavior: 'smooth' });
      }
    });

    drawer.querySelectorAll?.('.drawer-tab-content, .drawer-tab-pane')?.forEach((c) => {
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

    // Multi-tool coexistence: switching tabs preserves active Section View, Measure/Pins & Exploded View.
    if (previousTab !== tabName) {
      if (previousTab === 'export') {
        getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(false);
      }
      const analysis = getCadAnalysis();
      if (analysis && analysis.isPickingFace?.()) {
        analysis.stopFacePicking?.();
      }
    }

    // Manual tool activation: browsing Measure or Section tabs NEVER auto-activates them.
    if (tabName === 'measure') {
      const mc = document.getElementById('measure-card');
      if (mc) mc.style.display = 'flex';
    } else if (tabName === 'mass') {
      getMaterialsEngine()?.updatePhysicalPropertiesCard?.();
    } else if (tabName === 'export') {
      getCaptureStudio()?.init?.();
      getCaptureStudio()?.onCaptureStudioVisibilityChanged?.(isDrawerOpen);
    }
    syncToolActiveStateUi();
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

  /** @param {string} sceneId @param {{ silent?: boolean }} [options] */
  function selectRealViewScene(sceneId, options) {
    const normalized = String(sceneId || 'industrial_dark').trim().toLowerCase();
    const enable = !(options && options.silent);
    const rv = getRealView();
    rv?.setRealViewScene?.(normalized, { enableRealView: enable });
    syncRealViewSceneUi(normalized);
    if (enable) {
      isRealViewActiveState = true;
      syncRealViewStateUi(true);
      syncRealViewSlidersFromEngine(normalized);
      toast(`RealView Studio: ${(/** @type {Record<string, string>} */ (REALVIEW_SCENE_LABELS))[normalized] || normalized}`);
    }
    savePreferences({ realViewScene: normalized });
  }

  /** @param {boolean} enabled */
  function syncSsaoUi(enabled) {
    if (typeof document === 'undefined') return;
    const isOn = Boolean(enabled);
    const chk = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-ssao-toggle'));
    if (chk) chk.checked = isOn;
    const hint = document.getElementById('realview-ssao-hint');
    if (hint) {
      hint.textContent = isOn ? 'Auto-disabled >150K tris' : 'Disabled';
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

    const btnMeasureActiveToggle = /** @type {any} */ (document.getElementById('btn-measure-active-toggle'));
    if (btnMeasureActiveToggle && !btnMeasureActiveToggle._v4MeasureBound) {
      btnMeasureActiveToggle._v4MeasureBound = true;
      btnMeasureActiveToggle.addEventListener('click', () => {
        const next = !Boolean(store.get('isMeasureActive'));
        userPausedMeasure = !next;
        getMeasureEngine()?.toggleMeasureMode?.(next);
        if (store.get('isMeasureActive') !== next) store.set('isMeasureActive', next);
        const mc = document.getElementById('measure-card');
        if (mc && isDrawerOpen && activeTab === 'measure') mc.style.display = 'flex';
        syncToolActiveStateUi();
      });
    }

    const snapFilterButtonDefs = [
      { id: 'btn-snap-auto', mode: 'auto' },
      { id: 'btn-snap-vertex', mode: 'vertex' },
      { id: 'btn-snap-edge', mode: 'edge' },
      { id: 'btn-snap-face', mode: 'face' }
    ];
    const snapFilterButtons = /** @type {any[]} */ (
      snapFilterButtonDefs
        .map(({ id, mode }) => {
          const el = /** @type {any} */ (document.getElementById(id));
          if (el && !el._snapMode) el._snapMode = mode;
          return el;
        })
        .filter(Boolean)
    );
    const syncSnapFilterUi = (activeMode) => {
      const normalized = ['auto', 'vertex', 'edge', 'face'].includes(activeMode) ? activeMode : 'auto';
      snapFilterButtons.forEach((btn) => {
        const mode = btn._snapMode || btn.dataset?.snapFilter || btn.getAttribute?.('data-snap-filter') || 'auto';
        const isAct = mode === normalized;
        btn.classList?.toggle('active', isAct);
        btn.setAttribute?.('aria-pressed', isAct ? 'true' : 'false');
      });
    };
    if (snapFilterButtons.length > 0) {
      syncSnapFilterUi(String(store.get('measureSnapFilter') || 'auto'));
      snapFilterButtons.forEach((btn) => {
        if (btn._v466SnapBound) return;
        btn._v466SnapBound = true;
        btn.addEventListener('click', () => {
          const mode = btn._snapMode || btn.dataset?.snapFilter || btn.getAttribute?.('data-snap-filter') || 'auto';
          const normalized = ['auto', 'vertex', 'edge', 'face'].includes(mode) ? mode : 'auto';
          store.set('measureSnapFilter', normalized);
          syncSnapFilterUi(normalized);
        });
      });
    }

    const btnSectionActiveToggle = /** @type {any} */ (document.getElementById('btn-section-active-toggle'));
    if (btnSectionActiveToggle && !btnSectionActiveToggle._v4Bound) {
      btnSectionActiveToggle._v4Bound = true;
      btnSectionActiveToggle.addEventListener('click', () => {
        const next = !Boolean(store.get('isSectionActive'));
        userPausedSection = !next;
        getSectionEngine()?.toggleSectionView?.(next);
        if (store.get('isSectionActive') !== next) store.set('isSectionActive', next);
        syncToolActiveStateUi();
      });
    }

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
      });
    }

    const modeButtons = [
      { id: 'btn-measure-wall', fn: 'toggleWallThicknessMode', altFn: null },
      { id: 'btn-measure-clearance', fn: 'toggleClearanceMode', altFn: null },
      { id: 'btn-measure-angle', fn: 'toggleThreePointAngleMode', altFn: null },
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

    // Collapsible Exploded View header toggle (keeps tree list above fold at 768px)
    const btnExplodeCollapse = /** @type {any} */ (document.getElementById('btn-explode-collapse'));
    if (btnExplodeCollapse && !btnExplodeCollapse._v4Bound) {
      btnExplodeCollapse._v4Bound = true;
      btnExplodeCollapse.addEventListener('click', () => {
        const sec = document.getElementById('tree-explode-section');
        if (!sec) return;
        const collapsed = sec.classList?.toggle('collapsed');
        btnExplodeCollapse.setAttribute?.('aria-expanded', collapsed ? 'false' : 'true');
      });
    }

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

    const toggleRealViewQuick = () => {
      const rv = getRealView();
      const targetNext = !getRealViewActiveState();
      const res = rv && typeof rv.toggleRealViewMode === 'function'
        ? rv.toggleRealViewMode(targetNext)
        : targetNext;
      const active = typeof res === 'boolean' ? res : targetNext;
      syncRealViewStateUi(active);
      toast(active ? 'RealView Studio: ON (PBR Reflections & Shadows)' : 'RealView Studio: OFF');
      return active;
    };

    // Unified single RealView button (Option A: OFF -> ON + open popover; ON -> toggle popover; Shift/Right-Click -> quick toggle)
    const btnRealView = /** @type {any} */ (document.getElementById('btn-realview'));
    if (btnRealView && !btnRealView._v4Bound) {
      btnRealView._v4Bound = true;
      btnRealView.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        if (e?.shiftKey) {
          e?.preventDefault?.();
          setRealViewPopoverOpen(false);
          toggleRealViewQuick();
          return;
        }
        const pop = document.getElementById('realview-studio-popover');
        const isPopOpen = Boolean(pop?.classList?.contains('open'));
        if (!getRealViewActiveState()) {
          const rv = getRealView();
          const res = rv && typeof rv.toggleRealViewMode === 'function' ? rv.toggleRealViewMode(true) : true;
          const active = typeof res === 'boolean' ? res : true;
          syncRealViewStateUi(active);
          setRealViewPopoverOpen(true);
          if (active) toast('RealView Studio: ON (PBR Reflections & Shadows)');
        } else {
          setRealViewPopoverOpen(!isPopOpen);
        }
      });
      btnRealView.addEventListener('contextmenu', (/** @type {any} */ e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        setRealViewPopoverOpen(false);
        toggleRealViewQuick();
      });
    }

    const btnRvMaster = /** @type {any} */ (document.getElementById('btn-realview-master-toggle'));
    if (btnRvMaster && !btnRvMaster._v4Bound) {
      btnRvMaster._v4Bound = true;
      btnRvMaster.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        toggleRealViewQuick();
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
      { id: 'btn-rv-scene-showroom', scene: 'showroom' },
      { id: 'btn-rv-scene-workshop', scene: 'warm_workshop' },
      { id: 'btn-rv-scene-cove', scene: 'white_cyclorama' }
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

    const bindRvSlider = (/** @type {string} */ id, /** @type {(v: number) => void} */ handler) => {
      const slider = /** @type {any} */ (document.getElementById(id));
      if (!slider || slider._v4Bound) return;
      slider._v4Bound = true;
      slider.addEventListener('input', () => {
        const val = parseFloat(slider.value);
        if (isFinite(val)) handler(val);
      });
    };
    bindRvSlider('rv-env-rot-slider', (v) => setRealViewEnvRotation(v));
    bindRvSlider('rv-floor-blur-slider', (v) => setRealViewFloorBlur(v));
    bindRvSlider('rv-floor-refl-slider', (v) => setRealViewFloorReflectivity(v));

    const chkSsao = /** @type {any} */ (document.getElementById('chk-ssao-toggle'));
    if (chkSsao && !chkSsao._v4Bound) {
      chkSsao._v4Bound = true;
      chkSsao.addEventListener('change', () => toggleSsaoControl(Boolean(chkSsao.checked)));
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
        target !== btnRealView &&
        !rvPop.contains?.(target) &&
        !btnRealView?.contains?.(target)
      ) {
        setRealViewPopoverOpen(false);
      }
      const viewPop = document.getElementById('view-controls-popover');
      const viewWrap = document.getElementById('view-menu-wrap');
      if (viewPop?.classList?.contains('open') && (!viewWrap || !target || !viewWrap.contains?.(target))) {
        setViewPopoverOpen(false);
      }
      const dockPop = document.getElementById('dock-overflow-popover');
      const moreBtn = document.getElementById('btn-dock-more');
      if (
        dockPop?.classList?.contains('open') &&
        target &&
        target !== dockPop &&
        target !== moreBtn &&
        !dockPop.contains?.(target) &&
        !moreBtn?.contains?.(target)
      ) {
        setDockOverflowOpen(false);
      }
    });
  }

  function setupViewControlsPopover() {
    if (typeof document === 'undefined') return;

    const btnViewMenu = /** @type {any} */ (document.getElementById('btn-view-menu'));
    if (btnViewMenu && !btnViewMenu._v4ViewBound) {
      btnViewMenu._v4ViewBound = true;
      btnViewMenu.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        const pop = document.getElementById('view-controls-popover');
        setViewPopoverOpen(!Boolean(pop?.classList?.contains('open')));
      });
    }

    const btnCleanHud = /** @type {any} */ (document.getElementById('btn-clean-hud'));
    if (btnCleanHud && !btnCleanHud._v4ViewBound) {
      btnCleanHud._v4ViewBound = true;
      btnCleanHud.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        toggleCleanHudMode();
      });
    }

    const bindChk = (/** @type {string} */ id, /** @type {(checked: boolean) => void} */ fn) => {
      const chk = /** @type {any} */ (document.getElementById(id));
      if (!chk || chk._v4ViewBound) return;
      chk._v4ViewBound = true;
      chk.addEventListener('change', () => fn(Boolean(chk.checked)));
    };
    bindChk('chk-view-grid', (v) => setGridVisibleState(v));
    bindChk('chk-view-shadow', (v) => setContactShadowVisibleState(v));
    bindChk('chk-view-origin', (v) => setOriginAxesVisibleState(v));
    bindChk('chk-view-bbox', (v) => toggleBoundingBox(v));
    bindChk('chk-view-cube', (v) => setViewCubeVisibleState(v));
    bindChk('chk-view-triad', (v) => setTriadVisibleState(v));

    const bindIdList = (/** @type {Array<[string, () => void]>} */ pairs) => {
      for (const [id, fn] of pairs) {
        const el = /** @type {any} */ (document.getElementById(id));
        if (!el || el._v4ViewBound) continue;
        el._v4ViewBound = true;
        el.addEventListener('click', (/** @type {any} */ e) => {
          e?.stopPropagation?.();
          fn();
        });
      }
    };

    bindIdList([
      ['btn-input-mouse', () => setInputModeState('mouse')],
      ['btn-input-trackpad', () => setInputModeState('trackpad')],
      ['btn-orbit-free', () => setOrbitModeState('free')],
      ['btn-orbit-turntable', () => setOrbitModeState('turntable')],
      ['btn-up-axis-auto', () => setUpAxisModeState('auto')],
      ['btn-up-axis-y', () => setUpAxisModeState('Y')],
      ['btn-up-axis-z', () => setUpAxisModeState('Z')],
      ['btn-up-axis-x', () => setUpAxisModeState('X')],
      ['btn-up-axis-flip', () => toggleUpAxisFlipState()],
      ['btn-edge-style-auto', () => setEdgeStyleState('auto')],
      ['btn-edge-style-dark', () => setEdgeStyleState('dark')],
      ['btn-edge-style-light', () => setEdgeStyleState('light')],
      ['btn-edge-style-subtle', () => setEdgeStyleState('subtle')],
      ['btn-dm-shaded-edges', () => delegateDisplayMode('shaded_edges')],
      ['btn-dm-shaded', () => delegateDisplayMode('shaded')],
      ['btn-dm-wireframe', () => delegateDisplayMode('wireframe')],
      ['btn-dm-hlr', () => delegateDisplayMode('hlr')],
      ['btn-dm-matcap', () => delegateDisplayMode('matcap')],
      ['btn-dm-zebra', () => delegateDisplayMode('zebra')],
      ['btn-dm-xray-all', () => delegateDisplayMode('xray_all')],
      ['btn-matcap-clay', () => setMatcapPresetState('industrial_clay')],
      ['btn-matcap-wax', () => setMatcapPresetState('red_wax')],
      ['btn-matcap-chrome', () => setMatcapPresetState('chrome_inspect')],
      ['btn-matcap-ceramic', () => setMatcapPresetState('studio_ceramic')],
      ['btn-zebra-horiz', () => setZebraOptionsState({ direction: 'horizontal' })],
      ['btn-zebra-vert', () => setZebraOptionsState({ direction: 'vertical' })]
    ]);

    const zSlider = /** @type {any} */ (document.getElementById('zebra-freq-slider'));
    if (zSlider && !zSlider._v4ViewBound) {
      zSlider._v4ViewBound = true;
      zSlider.addEventListener('input', () => {
        const freq = parseFloat(zSlider.value);
        if (isFinite(freq)) setZebraOptionsState({ frequency: freq });
      });
    }

    setupReferenceGeometryControls();
  }

  function setupReferenceGeometryControls() {
    if (typeof document === 'undefined') return;
    /** @type {Array<[string, 'front' | 'top' | 'right']>} */
    const planeBtns = [
      ['btn-ref-front', 'front'],
      ['btn-ref-top', 'top'],
      ['btn-ref-right', 'right']
    ];
    for (const [id, planeId] of planeBtns) {
      const btn = /** @type {any} */ (document.getElementById(id));
      if (!btn || btn._v4RefBound) continue;
      btn._v4RefBound = true;
      btn.addEventListener('mouseenter', () => getReferenceGeometryEngine()?.hoverPlane?.(planeId));
      btn.addEventListener('mouseleave', () => getReferenceGeometryEngine()?.hoverPlane?.(null));
      btn.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        getReferenceGeometryEngine()?.togglePinPlane?.(planeId);
        syncReferenceGeometryUi();
      });
    }

    const originBtn = /** @type {any} */ (document.getElementById('btn-ref-origin'));
    if (originBtn && !originBtn._v4RefBound) {
      originBtn._v4RefBound = true;
      originBtn.addEventListener('mouseenter', () => getReferenceGeometryEngine()?.hoverOrigin?.(true));
      originBtn.addEventListener('mouseleave', () => getReferenceGeometryEngine()?.hoverOrigin?.(false));
      originBtn.addEventListener('click', (/** @type {any} */ e) => {
        e?.stopPropagation?.();
        getReferenceGeometryEngine()?.togglePinOrigin?.();
        syncReferenceGeometryUi();
      });
    }

    const btnNormal = /** @type {any} */ (document.getElementById('btn-refplane-normal-to'));
    if (btnNormal && !btnNormal._v4RefBound) {
      btnNormal._v4RefBound = true;
      btnNormal.addEventListener('click', () => {
        const plane = getReferenceGeometryEngine()?.getActivePinnedPlane?.();
        if (!plane) return;
        const framing = getCameraFraming();
        if (typeof framing?.alignNormalToFace === 'function') {
          framing.alignNormalToFace(plane.normal, plane.point);
        } else if (typeof framing?.setStandardView === 'function') {
          framing.setStandardView(plane.id);
        }
      });
    }

    const btnSection = /** @type {any} */ (document.getElementById('btn-refplane-section'));
    if (btnSection && !btnSection._v4RefBound) {
      btnSection._v4RefBound = true;
      btnSection.addEventListener('click', () => {
        const plane = getReferenceGeometryEngine()?.getActivePinnedPlane?.();
        if (!plane) return;
        const sec = getSectionEngine();
        if (typeof sec?.alignToFace === 'function') {
          sec.alignToFace(plane.normal, plane.point);
        } else {
          sec?.toggleSectionView?.(true);
        }
        store.set('isSectionActive', true);
        syncToolActiveStateUi();
      });
    }

    const btnHide = /** @type {any} */ (document.getElementById('btn-refplane-hide'));
    if (btnHide && !btnHide._v4RefBound) {
      btnHide._v4RefBound = true;
      btnHide.addEventListener('click', () => {
        const refGeo = getReferenceGeometryEngine();
        if (!refGeo) return;
        const plane = refGeo.getActivePinnedPlane?.();
        if (plane) {
          refGeo.togglePinPlane?.(plane.id, false);
        } else if (refGeo.getState?.()?.originPinned) {
          refGeo.togglePinOrigin?.(false);
        } else {
          refGeo.clearAll?.();
        }
        syncReferenceGeometryUi(refGeo.getState?.());
      });
    }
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
    bind('btn-clear-collision', () => getCadAnalysis()?.clearCollisionHighlights?.());
    bind('btn-toggle-com', () => getCadAnalysis()?.toggleCenterOfMass?.());
    bind('btn-toggle-draft', () => getCadAnalysis()?.toggleDraftAngle?.());
    bind('btn-preview-blueprint', () => getBlueprintEngine()?.openBlueprintPreview?.());
    bind('btn-close-blueprint-modal', () => {
      getBlueprintEngine()?.closeBlueprintPreview?.();
      reportInputFocus(false);
    });
    bind('btn-explode-reset-anchor', () => {
      getExplodedView()?.resetAnchorBody?.();
      toast('Reset explode anchor to automatic floor part');
    });
    bind('btn-reset-native-colors', () => {
      if (typeof getMaterialsEngine()?.resetToCadNativeColors === 'function') {
        getMaterialsEngine().resetToCadNativeColors();
      } else {
        getAppearancePopover()?.resetAllColors?.();
      }
      toast('Restored native CAD colors');
    });
    bind('chk-apply-mat-color', (e) => {
      getMaterialsEngine()?.setApplyMaterialColorTo3D?.(Boolean(e?.target?.checked));
    }, 'change');
    bind('btn-print-fdm', () => {
      getMaterialsEngine()?.setPrintProcessMode?.('fdm');
      const fdmWrap = document.getElementById('fdm-controls-wrap');
      const slaWrap = document.getElementById('sla-controls-wrap');
      if (fdmWrap) fdmWrap.style.display = '';
      if (slaWrap) slaWrap.style.display = 'none';
      document.getElementById('btn-print-fdm')?.classList?.add('active');
      document.getElementById('btn-print-fdm')?.setAttribute?.('aria-pressed', 'true');
      document.getElementById('btn-print-sla')?.classList?.remove('active');
      document.getElementById('btn-print-sla')?.setAttribute?.('aria-pressed', 'false');
    });
    bind('btn-print-sla', () => {
      getMaterialsEngine()?.setPrintProcessMode?.('sla');
      const fdmWrap = document.getElementById('fdm-controls-wrap');
      const slaWrap = document.getElementById('sla-controls-wrap');
      if (fdmWrap) fdmWrap.style.display = 'none';
      if (slaWrap) slaWrap.style.display = '';
      document.getElementById('btn-print-sla')?.classList?.add('active');
      document.getElementById('btn-print-sla')?.setAttribute?.('aria-pressed', 'true');
      document.getElementById('btn-print-fdm')?.classList?.remove('active');
      document.getElementById('btn-print-fdm')?.setAttribute?.('aria-pressed', 'false');
    });
    bind('fdm-wall-input', (e) => {
      const v = parseFloat(e?.target?.value);
      if (Number.isFinite(v)) getMaterialsEngine()?.setFdmWallMm?.(v);
    }, 'input');
    bind('fdm-diam-select', (e) => {
      const v = parseFloat(e?.target?.value);
      if (Number.isFinite(v)) getMaterialsEngine()?.setFilamentDiameterMm?.(v);
    }, 'change');
    bind('btn-sla-solid', () => {
      getMaterialsEngine()?.setResinMode?.('solid');
      document.getElementById('btn-sla-solid')?.classList?.add('active');
      document.getElementById('btn-sla-solid')?.setAttribute?.('aria-pressed', 'true');
      document.getElementById('btn-sla-hollow')?.classList?.remove('active');
      document.getElementById('btn-sla-hollow')?.setAttribute?.('aria-pressed', 'false');
    });
    bind('btn-sla-hollow', () => {
      getMaterialsEngine()?.setResinMode?.('hollowed');
      document.getElementById('btn-sla-hollow')?.classList?.add('active');
      document.getElementById('btn-sla-hollow')?.setAttribute?.('aria-pressed', 'true');
      document.getElementById('btn-sla-solid')?.classList?.remove('active');
      document.getElementById('btn-sla-solid')?.setAttribute?.('aria-pressed', 'false');
    });
    bind('sla-wall-input', (e) => {
      const v = parseFloat(e?.target?.value);
      if (Number.isFinite(v)) getMaterialsEngine()?.setResinWallMm?.(v);
    }, 'input');
    bind('print-price-per-liter', (e) => {
      const v = parseFloat(e?.target?.value);
      if (Number.isFinite(v)) getMaterialsEngine()?.setResinPricePerLiter?.(v);
    }, 'input');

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
      const chk = /** @type {HTMLInputElement | null} */ (document.getElementById('chk-view-bbox'));
      if (chk) chk.checked = isBoundingBoxActive;
    }

    const scene = getScene();
    if (!bboxHelperGroup && scene) {
      bboxHelperGroup = new THREE.Group();
      bboxHelperGroup.name = 'bboxCalloutGroup';
      bboxHelperGroup.userData = { ...(bboxHelperGroup.userData || {}), isViewportHelper: true };
      scene.add(bboxHelperGroup);
    }
    if (!bboxHelperGroup) return isBoundingBoxActive;

    disposeBboxGroupChildren();

    const modelGroup = getModelGroup();
    const visibleBodies = getModelBodies().filter((b) => b && b.mesh && b.mesh.visible !== false && !b.isHidden);
    if (!isBoundingBoxActive || (!modelGroup && visibleBodies.length === 0)) {
      syncActiveToolsStrip();
      reqRender(2);
      return isBoundingBoxActive;
    }

    const box = new THREE.Box3();
    if (visibleBodies.length > 0) {
      for (const b of visibleBodies) {
        const bb = new THREE.Box3().setFromObject(b.mesh);
        if (!bb.isEmpty()) box.union(bb);
      }
    } else if (modelGroup) {
      box.setFromObject(modelGroup);
    }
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

    syncActiveToolsStrip();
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

    if (count > 1) {
      btnExplode.disabled = false;
      btnExplode.removeAttribute('disabled');
      btnExplode.classList.remove('disabled');
      btnExplode.style.opacity = '1';
      btnExplode.style.pointerEvents = 'auto';
      btnExplode.style.cursor = 'pointer';
      btnExplode.title = 'Exploded Assembly View [X]';
    } else {
      btnExplode.disabled = true;
      btnExplode.setAttribute('disabled', 'true');
      btnExplode.classList.add('disabled');
      btnExplode.style.opacity = isSingleStl ? '0.4' : '0.45';
      btnExplode.style.pointerEvents = 'none';
      btnExplode.style.cursor = 'not-allowed';
      btnExplode.title = isSingleStl
        ? 'Exploded view requires a multi-body assembly'
        : 'Exploded View (Requires Assembly with 2+ parts)';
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

      // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y: Non-destructive Workspace Undo / Redo
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !isEditableElement(e.target)) {
        if ((code === 'KeyZ' || normKey === 'z') && !e.shiftKey) {
          e.preventDefault?.();
          triggerUndo();
          return;
        }
        if ((code === 'KeyY' || normKey === 'y') || ((code === 'KeyZ' || normKey === 'z') && e.shiftKey)) {
          e.preventDefault?.();
          triggerRedo();
          return;
        }
      }

      // Hierarchical Escape (works even when input is focused inside palette/modals)
      if (code === 'Escape' || rawKey === 'Escape') {
        e.preventDefault?.();
        e.stopPropagation?.();
        handleEscapeKey();
        return;
      }

      // '?' / Persian '؟' / Shift+Slash: Shortcuts modal (allowed even while shortcuts modal itself is open)
      if (!e.ctrlKey && !e.altKey && !e.metaKey && (rawKey === '?' || rawKey === '؟' || (e.shiftKey && code === 'Slash'))) {
        if (!isEditableElement(e.target) && (!hasAnyBlockingModalOpen() || isShortcutsModalOpen)) {
          e.preventDefault?.();
          toggleShortcutsModal();
          return;
        }
      }

      // Skip single-key shortcuts when typing in editable text inputs or a blocking modal is open
      if (isEditableElement(e.target) || hasAnyBlockingModalOpen()) return;

      // Alt+1..5: Recall Camera Bookmark
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const m = code.match(/^(?:Digit|Numpad)([1-5])$/);
        const slot = m ? Number(m[1]) : (/^[1-5]$/.test(normKey) ? Number(normKey) : 0);
        if (slot >= 1 && slot <= 5) {
          e.preventDefault?.();
          triggerBookmarkRecall(slot);
          return;
        }
      }

      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // '?' / Persian '؟' / Shift+Slash already handled above before modal lock

      // Shift+1..5: Save Camera Bookmark | Shift+Arrows: Step Orbit 15 deg
      if (e.shiftKey) {
        const m = code.match(/^(?:Digit|Numpad)([1-5])$/);
        if (m) {
          e.preventDefault?.();
          triggerBookmarkSave(Number(m[1]));
          return;
        }
        const step = Math.PI / 12;
        if (code === 'ArrowLeft' || rawKey === 'ArrowLeft') { e.preventDefault?.(); stepOrbitByArrow(step, 0); return; }
        if (code === 'ArrowRight' || rawKey === 'ArrowRight') { e.preventDefault?.(); stepOrbitByArrow(-step, 0); return; }
        if (code === 'ArrowUp' || rawKey === 'ArrowUp') { e.preventDefault?.(); stepOrbitByArrow(0, step); return; }
        if (code === 'ArrowDown' || rawKey === 'ArrowDown') { e.preventDefault?.(); stepOrbitByArrow(0, -step); return; }
      }

      // Tab (when focus is not inside a UI control/input) or ']': Toggle Inspector Drawer
      if (code === 'Tab' || rawKey === 'Tab') {
        const tgt = /** @type {any} */ (e.target);
        const tag = tgt?.tagName ? String(tgt.tagName).toUpperCase() : '';
        const isUiControl =
          tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' ||
          (typeof tgt?.getAttribute === 'function' && tgt.getAttribute('tabindex') !== null && Number(tgt.getAttribute('tabindex')) >= 0);
        if (!isUiControl && !isCmdPaletteOpen && !isShortcutsModalOpen) {
          e.preventDefault?.();
          toggleDrawer(activeTab || 'tree');
        }
        return;
      }
      if (code === 'BracketRight' || rawKey === ']') {
        e.preventDefault?.();
        toggleDrawer(activeTab || 'tree');
        return;
      }

      // Space: Immediate QuickLook close unless focus is on an activatable control (button/checkbox/link)
      if (code === 'Space' || rawKey === ' ') {
        const tgt = /** @type {any} */ (e.target);
        const tag = tgt?.tagName ? String(tgt.tagName).toUpperCase() : '';
        const inputType = tag === 'INPUT' ? String(tgt.type || tgt.getAttribute?.('type') || '').toLowerCase() : '';
        const role = typeof tgt?.getAttribute === 'function' ? String(tgt.getAttribute('role') || '').toLowerCase() : '';
        const isSpaceActivatable =
          tag === 'BUTTON' ||
          tag === 'A' ||
          tag === 'SUMMARY' ||
          inputType === 'checkbox' ||
          inputType === 'radio' ||
          inputType === 'button' ||
          inputType === 'submit' ||
          inputType === 'reset' ||
          role === 'button' ||
          role === 'tab' ||
          role === 'menuitem' ||
          role === 'menuitemradio' ||
          role === 'switch' ||
          role === 'checkbox';
        if (isSpaceActivatable) return;
        e.preventDefault?.();
        postHost({ type: 'REQUEST_CLOSE_PREVIEW', action: 'REQUEST_CLOSE_PREVIEW' });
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
        case 'KeyG':
          setGridVisibleState(!(store.get('gridVisible') !== false));
          return;
        case 'KeyH':
          toggleCleanHudMode();
          return;
        case 'KeyN':
          triggerNormalToView();
          return;
        case 'KeyD':
          triggerBlueprintToggle();
          return;
        case 'KeyV': {
          const pop = document.getElementById('view-controls-popover');
          setViewPopoverOpen(!Boolean(pop?.classList?.contains('open')));
          return;
        }
        case 'KeyT':
          toggleDrawer('tree');
          return;
        case 'KeyM':
          triggerShortcutTabAndTool('measure');
          return;
        case 'KeyS':
          triggerShortcutTabAndTool('section');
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
        case 'g':
          setGridVisibleState(!(store.get('gridVisible') !== false));
          break;
        case 'h':
          toggleCleanHudMode();
          break;
        case 'n':
          triggerNormalToView();
          break;
        case 'd':
          triggerBlueprintToggle();
          break;
        case 'v': {
          const pop = document.getElementById('view-controls-popover');
          setViewPopoverOpen(!Boolean(pop?.classList?.contains('open')));
          break;
        }
        case 't':
          toggleDrawer('tree');
          break;
        case 'm':
          triggerShortcutTabAndTool('measure');
          break;
        case 's':
          triggerShortcutTabAndTool('section');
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
        syncReferenceGeometryUi();
        savePreferences({ defaultUnit: unit });
      })
    );
    unsubscribers.push(
      store.on('referenceGeometryChanged', (/** @type {any} */ payload) => {
        syncReferenceGeometryUi(payload);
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
        syncInfoBadgeMetadata(payload || {});
        updateBoundingBoxBadge();
        syncToolActiveStateUi();
        syncViewControlsUi();
        if (isBoundingBoxActive) toggleBoundingBox(true);
      })
    );
    unsubscribers.push(
      store.on('sectionChanged', (/** @type {any} */ payload) => {
        syncSectionV31Ui(payload);
        syncToolActiveStateUi();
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
        syncToolActiveStateUi();
      })
    );
    unsubscribers.push(
      store.on('upAxisChanged', () => {
        syncViewControlsUi();
      })
    );
    unsubscribers.push(
      store.on('selectionChanged', () => {
        syncToolActiveStateUi();
      })
    );
    unsubscribers.push(
      store.on('visibilityChanged', () => {
        syncToolActiveStateUi();
      })
    );
    unsubscribers.push(
      store.on('analysisModeChanged', () => {
        syncToolActiveStateUi();
      })
    );
    unsubscribers.push(
      store.on('change', (/** @type {any} */ payload) => {
        const k = payload?.key;
        if (!k) return;
        if (
          k === 'isMeasureActive' ||
          k === 'isSectionActive' ||
          k === 'isolatedBodyId' ||
          k === 'analysisMode' ||
          k === 'activeHoleId'
        ) {
          syncToolActiveStateUi();
        } else if (
          k === 'gridVisible' ||
          k === 'contactShadowVisible' ||
          k === 'originAxesVisible' ||
          k === 'viewCubeVisible' ||
          k === 'triadVisible' ||
          k === 'orbitMode' ||
          k === 'upAxisMode' ||
          k === 'upAxisFlipped' ||
          k === 'edgeStyle'
        ) {
          syncViewControlsUi();
        } else if (k === 'modelName' || k === 'activeCadFormat' || k === 'modelDescription') {
          syncInfoBadgeMetadata();
        }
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
      applyDrawerWidthPx(prefs.drawerWidthPx, { persist: false });
      setHintsExpanded(prefs.hintsExpanded, { silent: true });
      setGridVisibleState(prefs.gridVisible, { silent: true });
      setContactShadowVisibleState(prefs.contactShadowVisible, { silent: true });
      setOriginAxesVisibleState(prefs.originAxesVisible, { silent: true });
      setViewCubeVisibleState(prefs.viewCubeVisible, { silent: true });
      setTriadVisibleState(prefs.triadVisible, { silent: true });
      setOrbitModeState(/** @type {'free'|'turntable'} */ (prefs.orbitMode), { silent: true });
      setInputModeState(/** @type {'mouse'|'trackpad'} */ (prefs.inputMode), { silent: true });
      setUpAxisModeState(/** @type {'auto'|'Y'|'Z'|'X'} */ (prefs.upAxisMode), { silent: true });
      setEdgeStyleState(/** @type {'auto'|'dark'|'light'|'subtle'} */ (prefs.edgeStyle), { silent: true });
      setMatcapPresetState(prefs.matcapPreset, { silent: true, keepDisplayMode: true });
      setZebraOptionsState(
        { frequency: prefs.zebraFreq, direction: /** @type {'horizontal'|'vertical'} */ (prefs.zebraDirection) },
        { silent: true, keepDisplayMode: true }
      );
      syncRealViewSceneUi(prefs.realViewScene);
      setRealViewEnvRotation(prefs.envRotation, { silent: true });
      setRealViewFloorBlur(prefs.realViewFloorBlur, { silent: true });
      setRealViewFloorReflectivity(prefs.realViewFloorReflectivity, { silent: true });
      syncViewControlsUi();
      syncToolActiveStateUi();
      syncDrawerEdgeAndResizeUi();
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
    setupViewControlsPopover();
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
    initDockOverflowRegistry();
    reflowToolbarDock();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onResizeLayout = () => {
        reflowToolbarDock();
        repositionOpenPopovers();
        positionActiveToolsStrip();
        positionRefPlaneActionBar();
      };
      window.addEventListener('resize', onResizeLayout);
      unsubscribers.push(() => window.removeEventListener('resize', onResizeLayout));
    }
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
    applyDrawerWidthPx,
    setViewPopoverOpen,
    toggleCleanHudMode,
    isCleanHudMode: () => isCleanHudMode,
    setHintsExpanded,
    isHintsExpanded: () => isHintsExpanded,
    setBadgeCollapsed,
    syncInfoBadgeMetadata,
    syncToolActiveStateUi,
    syncActiveToolsStrip,
    syncReferenceGeometryUi,
    resetWorkspaceTools,
    reflowToolbarDock,
    setDockOverflowOpen,
    triggerUndo,
    triggerRedo,
    syncViewControlsUi,
    setGridVisibleState,
    setContactShadowVisibleState,
    setOriginAxesVisibleState,
    setViewCubeVisibleState,
    setTriadVisibleState,
    setOrbitModeState,
    setInputModeState,
    syncRealViewStateUi,
    triggerShortcutTabAndTool,
    setUpAxisModeState,
    toggleUpAxisFlipState,
    setEdgeStyleState,
    setMatcapPresetState,
    setZebraOptionsState,
    setRealViewEnvRotation,
    setRealViewFloorBlur,
    setRealViewFloorReflectivity,
    triggerNormalToView,
    triggerBlueprintToggle,
    isInputFocused: () => _isInputFocused,
    setInputFocused: reportInputFocus
  };
}
