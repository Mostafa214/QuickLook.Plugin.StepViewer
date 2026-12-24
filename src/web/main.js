/**
 * QuickLook CAD Studio v4.0.0 - Unified ES Module Application Entry Point
 * Bundled by esbuild into `Assets/dist/app.bundle.js` with lazy chunks in `Assets/dist/chunks/`
 * and 6 standalone IIFE workers in `Assets/dist/workers/`.
 */

import * as THREE from 'three';
import { cadStore, APP_CURRENT_VERSION, formatLength, formatMass } from './core/cadStore.js';
import { createUndoManager } from './core/undoManager.js';
import { createBrandingStore } from './core/brandingStore.js';
import { createActiveStateRegistry } from './core/activeStateRegistry.js';
import { buildFormatProfile } from './core/formatProfile.js';
import { buildDetectedFeaturesCatalog } from './core/detectedFeaturesCatalog.js';
import {
  ModelCache,
  FEATURE_SCHEMA_VERSION,
  computeCacheKey,
  getCachedModel,
  setupCachePurgeButton
} from './core/modelCache.js';
import { createRendererCore, detectCadFormat } from './render/index.js';
import { createReferenceGeometryEngine } from './render/referenceGeometryEngine.js';
import {
  createMeasureEngine,
  createCadAnalysisEngine,
  createBlueprintSvgEngine
} from './tools/index.js';
import {
  createWorkbenchUI,
  createCaptureStudio,
  createAssemblyTree,
  createAppearancePopover,
  createCadInteractions,
  createAutoUpdater
} from './ui/index.js';

const WORKER_PATHS = Object.freeze({
  step: 'dist/workers/stepWorker.js',
  stl: 'dist/workers/stlWorker.js',
  solidworks: 'dist/workers/solidworksWorker.js',
  mesh: 'dist/workers/meshWorker.js',
  blueprint: 'dist/workers/blueprintWorker.js',
  export: 'dist/workers/exportWorker.js'
});

const STEP_WORKER_IDLE_TIMEOUT_MS = 45000;

/** @type {ReturnType<typeof setTimeout> | null} */
let toastTimer = null;

/**
 * Show a transient non-blocking HUD toast notification, optionally with an inline action button.
 * @param {string} msg
 * @param {{ level?: string, actionLabel?: string, onAction?: () => void, timeoutMs?: number } | string | null} [opts]
 */
export function showToast(msg, opts = null) {
  const options = typeof opts === 'string'
    ? { level: opts }
    : (opts && typeof opts === 'object' ? opts : {});
  if (typeof window !== 'undefined' && typeof (/** @type {any} */ (window)).onToastMessage === 'function') {
    (/** @type {any} */ (window)).onToastMessage(msg, options);
  }
  if (typeof document === 'undefined') return;
  const toastEl = document.getElementById('toast-notify');
  if (!toastEl) return;

  const hasAction = Boolean(options.actionLabel && typeof options.onAction === 'function');
  const canCreateDom = typeof document.createElement === 'function' && typeof toastEl.appendChild === 'function';
  if (canCreateDom) {
    toastEl.textContent = '';
    const textSpan = document.createElement('span');
    textSpan.textContent = String(msg || '');
    toastEl.appendChild(textSpan);

    if (hasAction) {
      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'toast-action-btn';
      actionBtn.textContent = String(options.actionLabel);
      actionBtn.style.cssText =
        'margin-left:10px;padding:3px 9px;border-radius:4px;border:1px solid var(--token-accent-primary,#EA580C);background:var(--token-accent-active,#C2410C);color:#fff;font-size:11px;font-weight:600;cursor:pointer;pointer-events:auto;';
      actionBtn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        try {
          options.onAction?.();
        } finally {
          toastEl.classList?.remove('show', 'has-action');
          if (toastEl.style) {
            toastEl.style.display = 'none';
            toastEl.style.pointerEvents = 'none';
          }
          if (toastTimer) {
            clearTimeout(toastTimer);
            toastTimer = null;
          }
        }
      });
      toastEl.appendChild(actionBtn);
      toastEl.classList?.add('has-action');
    } else {
      toastEl.classList?.remove('has-action');
    }
  } else {
    toastEl.textContent = String(msg || '');
  }

  if (toastEl.style) {
    toastEl.style.display = 'flex';
    toastEl.style.alignItems = 'center';
    toastEl.style.gap = '6px';
    toastEl.style.pointerEvents = hasAction ? 'auto' : 'none';
  }
  toastEl.classList?.add('show');

  const requestedTimeout = Number(options.timeoutMs);
  const durationMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
    ? requestedTimeout
    : (hasAction ? 4500 : 2600);
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList?.remove('show', 'has-action');
    if (toastEl.style) {
      toastEl.style.display = 'none';
      toastEl.style.pointerEvents = 'none';
    }
    toastTimer = null;
  }, durationMs);
}

/**
 * Extract stream token id from a `cad-stream.local` URL query string.
 * @param {string} url
 */
function extractStreamTokenId(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url, 'https://step-viewer.local');
    return parsed.searchParams.get('id') || '';
  } catch {
    return '';
  }
}

/**
 * Resolve which worker category handles a given CAD format.
 * @param {string} fmt
 * @returns {'stl'|'solidworks'|'mesh'|'step'}
 */
function resolveWorkerKind(fmt) {
  if (fmt === 'STL') return 'stl';
  if (fmt === 'SLDPRT' || fmt === 'SLDASM') return 'solidworks';
  if (fmt === '3MF' || fmt === 'OBJ' || fmt === 'PLY' || fmt === 'GLB' || fmt === 'GLTF') return 'mesh';
  return 'step';
}

/**
 * Bootstrap the QuickLook CAD Studio v4.0.0 runtime.
 */
export function bootstrapCadStudio() {
  let activeFileName = '';
  let activeFormat = 'STEP';
  let activeLoadId = 0;
  /** @type {{ swMetadata?: any, featureTree?: any[] | null }} */
  let pendingSwCacheExtras = {};

  /** @type {Worker | null} */
  let stepWorker = null;
  /** @type {Worker | null} */
  let stlWorker = null;
  /** @type {Worker | null} */
  let solidworksWorker = null;
  /** @type {Worker | null} */
  let meshWorker = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let stepIdleTimer = null;
  /** @type {any} */
  let lazyExportEngine = null;

  // -------------------------------------------------------------------------
  // HUD Telemetry & Error Helpers
  // -------------------------------------------------------------------------
  /** @param {string} fileName @param {string} statusText @param {boolean} loading */
  function updateHudStatus(fileName, statusText, loading) {
    if (typeof document === 'undefined') return;
    const nameEl = document.getElementById('badge-filename');
    if (nameEl && fileName) nameEl.textContent = fileName;
    const formatPill = document.getElementById('badge-format-pill');
    if (formatPill && activeFormat) formatPill.textContent = activeFormat;
    const statusEl = document.getElementById('status-text');
    if (statusEl && statusText !== undefined) statusEl.textContent = statusText;
    const spinnerEl = document.getElementById('spinner');
    if (spinnerEl) spinnerEl.style.display = loading ? 'inline-block' : 'none';
    const progressEl = document.getElementById('loading-progress-bar');
    if (progressEl) progressEl.style.display = loading ? 'block' : 'none';
  }

  function hideErrorOverlays() {
    if (typeof document === 'undefined') return;
    const errEl = document.getElementById('error-container');
    if (errEl) errEl.style.display = 'none';
    const swFallback = document.getElementById('sw-preview-fallback');
    if (swFallback) swFallback.style.display = 'none';
  }

  /** @param {string} message @param {string | null} [requestId] */
  function showLoadError(message, requestId) {
    if (typeof document !== 'undefined') {
      const errEl = document.getElementById('error-container');
      if (errEl) {
        errEl.textContent = String(message || 'Failed to load CAD model.');
        errEl.style.display = 'block';
      }
      updateHudStatus(activeFileName || 'CAD Model', 'Failed to load model', false);
    }
    rendererCore.emitLoadError(message, requestId);
    rendererCore.requestRender(2);
  }

  /** @param {string} dataUrl @param {string} fileName */
  function showSolidWorksPreviewFallback(dataUrl, fileName) {
    if (typeof document === 'undefined') return;
    const wrap = document.getElementById('sw-preview-fallback');
    const img = /** @type {HTMLImageElement | null} */ (document.getElementById('sw-preview-img'));
    const title = document.getElementById('sw-preview-title');
    if (img && dataUrl) img.src = dataUrl;
    if (title) title.textContent = fileName || 'SolidWorks Preview';
    if (wrap) wrap.style.display = 'flex';
    updateHudStatus(fileName, 'Embedded SolidWorks PreviewPNG (no cached tessellation)', false);
  }

  function updateHudDimensions() {
    if (typeof document === 'undefined') return;
    const dimWrap = document.getElementById('badge-dim');
    const dimText = document.getElementById('dim-text');
    const props = cadStore.get('modelPhysicalProps');
    if (!dimWrap || !dimText || !props || !props.bbox) return;
    const unit = cadStore.get('currentUnit') || 'mm';
    const { x, y, z } = props.bbox;
    dimText.textContent = `${formatLength(x, unit)} × ${formatLength(y, unit)} × ${formatLength(z, unit)}`;
    dimWrap.style.display = 'block';
  }

  // -------------------------------------------------------------------------
  // Worker Lifecycle Helpers
  // -------------------------------------------------------------------------
  function clearStepIdleTimer() {
    if (stepIdleTimer) {
      clearTimeout(stepIdleTimer);
      stepIdleTimer = null;
    }
  }

  function scheduleStepWorkerIdleShutdown() {
    clearStepIdleTimer();
    stepIdleTimer = setTimeout(() => {
      if (stepWorker) {
        stepWorker.terminate();
        stepWorker = null;
      }
      stepIdleTimer = null;
    }, STEP_WORKER_IDLE_TIMEOUT_MS);
  }

  function terminateAllWorkers() {
    clearStepIdleTimer();
    if (stepWorker) { stepWorker.terminate(); stepWorker = null; }
    if (stlWorker) { stlWorker.terminate(); stlWorker = null; }
    if (solidworksWorker) { solidworksWorker.terminate(); solidworksWorker = null; }
    if (meshWorker) { meshWorker.terminate(); meshWorker = null; }
  }

  // -------------------------------------------------------------------------
  // Core Render & Sub-Engine Graph
  // -------------------------------------------------------------------------
  /** @type {any} */
  let workbenchUi = null;
  /** @type {any} */
  let assemblyTree = null;
  /** @type {any} */
  let appearancePopover = null;
  /** @type {any} */
  let captureStudio = null;
  /** @type {any} */
  let cadInteractions = null;
  /** @type {any} */
  let autoUpdater = null;

  const rendererCore = createRendererCore({
    store: cadStore,
    onLoadUrl: ({ url, fileName, requestId, raw }) => {
      const rawStep = raw?.stepMetadata || raw?.payload?.stepMetadata || null;
      if (rawStep && typeof rawStep === 'object') {
        cadStore.set('stepHeaderMetadata', {
          ...rawStep,
          date: rawStep.date || rawStep.timestamp || '',
          sourceUnits: rawStep.sourceUnits || rawStep.sourceUnit || ''
        }, { silent: true });
      }
      loadModelFromUrl(url, fileName, requestId, raw);
    },
    onMultiBodyDrawerOpen: (meshCount) => {
      if (workbenchUi && typeof workbenchUi.applyDefaultDrawerForModel === 'function') {
        workbenchUi.applyDefaultDrawerForModel(meshCount);
        return workbenchUi.isDrawerOpen() ? workbenchUi.getDrawerWidthPx() : 0;
      }
      return 0;
    },
    onAppVersion: (version) => {
      if (autoUpdater && typeof autoUpdater.setCurrentVersion === 'function') {
        autoUpdater.setCurrentVersion(version);
      }
    },
    onFileSaved: ({ fileName, format }) => {
      const label = fileName || (format ? `Export (${format.toUpperCase()})` : 'File');
      showToast(`Saved: ${label}`, {
        level: 'success',
        actionLabel: 'Show in Explorer',
        timeoutMs: 4500,
        onAction: () => {
          rendererCore.notifyHost({ type: 'OPEN_SAVED_FOLDER', action: 'OPEN_SAVED_FOLDER' });
        }
      });
    }
  });

  // Connect ModelCache_v8 adapter so rendererCore saves intact { normal, vertexColors } and SW extras before GPU stripping
  rendererCore.setModelCacheAdapter({
    saveModel: (cacheKey, payload, buffer) => {
      const hasExtras = Boolean(pendingSwCacheExtras.swMetadata || pendingSwCacheExtras.featureTree);
      const mergedPayload = hasExtras
        ? {
            ...payload,
            swMetadata: pendingSwCacheExtras.swMetadata || payload?.swMetadata || null,
            featureTree: pendingSwCacheExtras.featureTree || payload?.featureTree || null
          }
        : payload;
      return ModelCache.saveCachedModel(cacheKey, mergedPayload, buffer);
    },
    loadModel: ModelCache.getCachedModel,
    generateCacheKey: ModelCache.computeCacheKey
  });

  // Tools engines
  const measureEngine = createMeasureEngine({
    store: cadStore,
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getRenderer: () => rendererCore.getRenderer(),
    getModelGroup: () => rendererCore.getModelGroup(),
    getMeasureGroup: () => (/** @type {any} */ (rendererCore)).getMeasureGroup?.() || cadStore.get('measureGroup'),
    getModelEdgeFeatures: () => (/** @type {any} */ (rendererCore)).getModelEdgeFeatures?.() || cadStore.get('modelEdgeFeatures') || [],
    getModelBodies: () => rendererCore.getModelBodies(),
    getActiveSectionPlanes: () => rendererCore.sectionEngine.getActiveSectionPlanes(),
    cameraFraming: rendererCore.cameraFraming,
    sectionEngine: rendererCore.sectionEngine,
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n = 2) => rendererCore.requestRender(n),
    showToast
  });

  const cadAnalysisEngine = createCadAnalysisEngine({
    store: cadStore,
    materialPipeline: rendererCore.materialPipeline,
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getModelGroup: () => rendererCore.getModelGroup(),
    getModelBodies: () => rendererCore.getModelBodies(),
    getActiveSectionPlanes: () => rendererCore.sectionEngine.getActiveSectionPlanes(),
    cameraFraming: rendererCore.cameraFraming,
    materialsEngine: rendererCore.materialsEngine,
    sectionEngine: rendererCore.sectionEngine,
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n = 2) => rendererCore.requestRender(n),
    showToast
  });

  async function captureBlueprintIsoRealView(opts = {}) {
    const cam = rendererCore.getCamera();
    const ctrls = rendererCore.getControls();
    if (!cam || typeof captureStudio?.executeEngineeringExport !== 'function') return '';
    const prevPos = cam.position.clone();
    const prevQuat = cam.quaternion.clone();
    const prevUp = cam.up.clone();
    const prevZoom = cam.zoom;
    const prevTarget = ctrls && ctrls.target ? ctrls.target.clone() : null;
    try {
      rendererCore.cameraFraming?.setStandardView?.('iso', { duration: 0 });
      const sheetTheme = String(opts?.sheetTheme || 'paper').toLowerCase();
      const backdrop = sheetTheme === 'paper' ? 'white' : (sheetTheme === 'blueprint' ? 'blueprint' : 'dark');
      return await captureStudio.executeEngineeringExport('memory', '', {
        mode: backdrop,
        useRealView: 'on',
        sheetTheme: 'match',
        layoutStyle: 'clean_studio',
        titleBlockMode: 'none',
        includeDims: false,
        includeShadow: true,
        includeQR: false,
        includeScaleBar: false,
        fourView: false,
        watermark: null,
        scale: 1,
        aspectRatio: '4:3',
        format: 'jpeg'
      });
    } catch (_) {
      return '';
    } finally {
      cam.position.copy(prevPos);
      cam.quaternion.copy(prevQuat);
      cam.up.copy(prevUp);
      cam.zoom = prevZoom;
      cam.updateProjectionMatrix?.();
      if (ctrls && prevTarget && ctrls.target) {
        ctrls.target.copy(prevTarget);
        ctrls.update?.();
      }
      rendererCore.requestRender(2);
    }
  }

  const brandingStore = createBrandingStore({ store: cadStore });
  const activeStateRegistry = createActiveStateRegistry();
  const materialPipeline = (/** @type {any} */ (rendererCore)).materialPipeline || null;
  cadStore.set('materialPipeline', materialPipeline, { silent: true });
  cadStore.set('materialsEngine', rendererCore.materialsEngine, { silent: true });
  const referenceGeometryEngine = createReferenceGeometryEngine({
    store: cadStore,
    getModelGroup: () => rendererCore.getModelGroup(),
    requestRender: (n) => rendererCore.requestRender(n)
  });
  cadStore.set('referenceGeometryEngine', referenceGeometryEngine, { silent: true });

  const blueprintSvgEngine = createBlueprintSvgEngine({
    store: cadStore,
    brandingStore,
    workerUrl: WORKER_PATHS.blueprint,
    getLoadedFileName: () => activeFileName || 'model',
    getModelBodies: () => rendererCore.getModelBodies(),
    getModelEdgeFeatures: () => (/** @type {any} */ (rendererCore)).getModelEdgeFeatures?.() || cadStore.get('modelEdgeFeatures') || [],
    getActiveSectionPlanes: () => rendererCore.sectionEngine.getActiveSectionPlanes(),
    getUpAxis: () => rendererCore.upAxisController?.getEffectiveAxisId?.() || cadStore.get('effectiveUpAxis') || 'Y',
    upAxisController: rendererCore.upAxisController,
    materialsEngine: rendererCore.materialsEngine,
    sectionEngine: rendererCore.sectionEngine,
    getCaptureStudio: () => captureStudio,
    captureIsoRealViewRender: (opts) => captureBlueprintIsoRealView(opts),
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    showToast
  });

  // Lazy dynamic import for 3D Model Export Engine (creates a dedicated esbuild lazy chunk)
  async function exportCadModel(modelGroup, format, fileName) {
    if (!lazyExportEngine) {
      const mod = await import('./tools/modelExportEngine.js');
      lazyExportEngine = mod.createModelExportEngine({
        workerUrl: WORKER_PATHS.export,
        getModelGroup: () => rendererCore.getModelGroup(),
        getModelBodies: () => rendererCore.getModelBodies(),
        getExplodePercent: () => Number(cadStore.get('currentExplodePercent')) || 0,
        materialPipeline,
        postHostMessage: (msg) => rendererCore.notifyHost(msg),
        showToast
      });
    }
    const targetName = fileName || activeFileName || 'model';
    return lazyExportEngine.exportCurrentModel(format, targetName, modelGroup || rendererCore.getModelGroup());
  }

  // UI engines
  appearancePopover = createAppearancePopover({
    store: cadStore,
    materialPipeline,
    rendererCore,
    getModelBodies: () => rendererCore.getModelBodies(),
    getAssemblyTree: () => assemblyTree,
    materialsEngine: rendererCore.materialsEngine,
    realView: rendererCore.realViewEngine,
    sectionEngine: rendererCore.sectionEngine,
    requestRender: (n) => rendererCore.requestRender(n),
    showToast
  });

  assemblyTree = createAssemblyTree({
    store: cadStore,
    materialPipeline,
    activeStateRegistry,
    referenceGeometryEngine,
    rendererCore,
    switchDrawerTab: (tab) => workbenchUi?.switchDrawerTab?.(tab),
    openDrawer: (tab) => workbenchUi?.openDrawer?.(tab),
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getModelBodies: () => rendererCore.getModelBodies(),
    materialsEngine: rendererCore.materialsEngine,
    sectionEngine: rendererCore.sectionEngine,
    cameraFraming: rendererCore.cameraFraming,
    explodedView: rendererCore.explodedView,
    appearancePopover,
    cadAnalysis: cadAnalysisEngine,
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n) => rendererCore.requestRender(n),
    showToast
  });

  captureStudio = createCaptureStudio({
    store: cadStore,
    brandingStore,
    materialPipeline,
    activeStateRegistry,
    cameraFraming: rendererCore.cameraFraming,
    materialsEngine: rendererCore.materialsEngine,
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getRenderer: () => rendererCore.getRenderer(),
    getModelGroup: () => rendererCore.getModelGroup(),
    getModelName: () => activeFileName || 'model',
    getBodies: () => rendererCore.getModelBodies(),
    getContactShadowMesh: () => rendererCore.getContactShadowMesh(),
    getGridHelper: () => rendererCore.getGridHelper(),
    getDisplayMode: () => rendererCore.displayModes?.getDisplayMode?.() || cadStore.get('displayMode') || 'shaded_edges',
    realView: rendererCore.realViewEngine,
    ssaoPipeline: rendererCore.ssaoPipeline,
    upAxisController: rendererCore.upAxisController,
    explodedView: rendererCore.explodedView,
    sectionEngine: rendererCore.sectionEngine,
    requestRender: (n) => rendererCore.requestRender(n),
    updateScreenSpaceAnnotations: () => measureEngine?.updatePinnedBadgePositions?.(),
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    showToast
  });

  cadInteractions = createCadInteractions({
    store: cadStore,
    materialPipeline,
    activeStateRegistry,
    materialsEngine: rendererCore.materialsEngine,
    getCamera: () => rendererCore.getCamera(),
    getRenderer: () => rendererCore.getRenderer(),
    getModelBodies: () => rendererCore.getModelBodies(),
    getModelName: () => activeFileName || 'model',
    assemblyTree,
    appearancePopover,
    cameraFraming: rendererCore.cameraFraming,
    upAxisController: rendererCore.upAxisController,
    realView: rendererCore.realViewEngine,
    displayModes: rendererCore.displayModes,
    sectionEngine: rendererCore.sectionEngine,
    explodedView: rendererCore.explodedView,
    alignNormalToFace: (worldNormal, hitPoint, opts) =>
      rendererCore.cameraFraming.alignNormalToFace(worldNormal, hitPoint, opts),
    alignFaceAsFloor: (worldNormal, hitPoint, opts) =>
      rendererCore.upAxisController.alignFaceAsFloor(worldNormal, hitPoint, opts),
    fitView: () => rendererCore.cameraFraming.fitView(),
    resetCamera: () => rendererCore.cameraFraming.resetCamera(),
    toggleGrid: () => {
      const next = !Boolean(cadStore.get('gridVisible'));
      if (workbenchUi && typeof workbenchUi.setGridVisibleState === 'function') {
        return workbenchUi.setGridVisibleState(next);
      }
      return rendererCore.setGridVisible(next);
    },
    toggleRealView: () => {
      const next = rendererCore.realViewEngine.toggleRealViewMode();
      workbenchUi?.syncRealViewStateUi?.(Boolean(next));
      return next;
    },
    switchUpAxisCycle: () => {
      const cur = String(rendererCore.upAxisController.getEffectiveAxisId() || cadStore.get('effectiveUpAxis') || 'Y');
      const next = cur.endsWith('Z') ? 'Y' : 'Z';
      if (workbenchUi && typeof workbenchUi.setUpAxisModeState === 'function') {
        return workbenchUi.setUpAxisModeState(next);
      }
      return rendererCore.upAxisController.setMode(next);
    },
    openBlueprintPreview: () => blueprintSvgEngine.openBlueprintPreview(),
    quickCopyStudioRender: () => captureStudio.quickCopyStudioRender(),
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n) => rendererCore.requestRender(n),
    showToast
  });

  autoUpdater = createAutoUpdater({
    currentVersion: APP_CURRENT_VERSION,
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    showToast
  });

  const undoManager = createUndoManager({ maxDepth: 50 });

  workbenchUi = createWorkbenchUI({
    store: cadStore,
    undoManager,
    activeStateRegistry,
    brandingStore,
    materialPipeline,
    createTextSprite: measureEngine.createTextSprite,
    rendererCore,
    getRendererCore: () => rendererCore,
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getGridHelper: () => rendererCore.getGridHelper?.() || null,
    getModelGroup: () => rendererCore.getModelGroup(),
    getModelBodies: () => rendererCore.getModelBodies(),
    getModelName: () => activeFileName || 'model',
    getViewCubeEngine: () => rendererCore.viewCubeEngine,
    cameraFraming: rendererCore.cameraFraming,
    upAxisController: rendererCore.upAxisController,
    orbitController: rendererCore.orbitController,
    viewCubeEngine: rendererCore.viewCubeEngine,
    displayModes: rendererCore.displayModes,
    realView: rendererCore.realViewEngine,
    ssao: rendererCore.ssaoPipeline,
    sectionEngine: rendererCore.sectionEngine,
    explodedView: rendererCore.explodedView,
    materialsEngine: rendererCore.materialsEngine,
    measureEngine,
    cadAnalysis: cadAnalysisEngine,
    blueprintEngine: blueprintSvgEngine,
    exportCadModel,
    assemblyTree,
    appearancePopover,
    captureStudio,
    cadInteractions,
    autoUpdater,
    referenceGeometryEngine,
    setGridVisible: (v) => rendererCore.setGridVisible(v),
    setContactShadowVisible: (v) => rendererCore.setContactShadowVisible(v),
    setOriginAxesVisible: (v) => rendererCore.setOriginAxesVisible(v),
    setEdgeStyle: (s) => rendererCore.setEdgeStyle(s),
    setOrbitMode: (m) => rendererCore.orbitController?.setOrbitMode?.(m),
    setInputMode: (m) => rendererCore.orbitController?.setInputMode?.(m),
    setUpAxisMode: (m) => rendererCore.upAxisController.setMode(m),
    toggleUpAxisFlip: () => rendererCore.upAxisController.toggleFlip(),
    setMatcapPreset: (p) => rendererCore.displayModes.setMatcapPreset(p),
    setZebraOptions: (opts) =>
      rendererCore.displayModes.setZebraOptions({
        frequency: opts?.frequency,
        orientation: opts?.orientation || opts?.direction
      }),
    setRealViewEnvRotation: (deg) => rendererCore.realViewEngine.setEnvRotation(deg),
    setRealViewFloorBlur: (v) => rendererCore.realViewEngine.setFloorBlur(v),
    setRealViewFloorReflectivity: (v) => rendererCore.realViewEngine.setFloorReflectivity(v),
    openBlueprintPreview: () => blueprintSvgEngine.openBlueprintPreview(),
    focusBodyById: (id) => cadInteractions.zoomToBody(id),
    clearModel: () => rendererCore.clearModel(),
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n) => rendererCore.requestRender(n),
    showToast
  });

  // -------------------------------------------------------------------------
  // Post-Ingest UI & Telemetry Synchronization
  // -------------------------------------------------------------------------
  /** @param {any} data @param {{ cacheKey?: string, buffer?: ArrayBuffer | null, requestId?: string | null, isCached?: boolean }} opts */
  function finalizeLoadedModel(data, opts) {
    hideErrorOverlays();

    if ((!data.meshes || data.meshes.length === 0) && data.previewPngDataUrl) {
      showSolidWorksPreviewFallback(data.previewPngDataUrl, activeFileName);
      rendererCore.emitModelReady({
        meshCount: 0,
        triangles: 0,
        elapsedMs: data.elapsedMs || 0,
        requestId: opts.requestId
      });
      return;
    }

    const swMetadata = data?.swMetadata || null;
    const rawFeatureTree = data?.featureTree || swMetadata?.featureTree || null;
    const featureTree = Array.isArray(rawFeatureTree)
      ? { nodes: rawFeatureTree }
      : (rawFeatureTree && typeof rawFeatureTree === 'object' ? rawFeatureTree : null);
    pendingSwCacheExtras = { swMetadata, featureTree };

    workbenchUi.resetUiForNewModel();
    const summary = rendererCore.ingestTessellatedModel(data, {
      cacheKey: opts.cacheKey,
      buffer: opts.buffer || null,
      requestId: opts.requestId
    });
    measureEngine.indexModelVertices();
    referenceGeometryEngine.syncToModelBounds();

    const bodies = rendererCore.getModelBodies();
    if (data.assemblyTree) {
      cadStore.set('assemblyTree', data.assemblyTree, { silent: true });
    }
    const swProps = swMetadata?.customProperties;
    const swCustomDesc = Array.isArray(swProps)
      ? (swProps.find((p) => /^(description|title|partno|part number)$/i.test(String(p?.name || '')))?.value || '')
      : (swProps?.Description || swProps?.Title || swProps?.PartNo || swProps?.['Part Number'] || '');
    const swDesc = String(swMetadata?.description || swMetadata?.partNo || swCustomDesc || '').trim();
    const metaDesc = String(data?.meta?.description || data?.metadata?.description || data?.description || swDesc || '').trim();
    const metaHint = data?.upAxisHint || data?.meta?.upAxisHint || data?.metadata?.upAxisHint;
    if (cadStore.get('upAxisMode') === 'auto' && metaHint && !data?.upAxisHint) {
      const prevEffAxis = rendererCore.upAxisController.getEffectiveAxisId();
      rendererCore.upAxisController.applyAutoForModel(activeFormat, bodies, { upAxisHint: metaHint });
      if (rendererCore.upAxisController.getEffectiveAxisId() !== prevEffAxis) {
        rendererCore.cameraFraming.autoFitCamera();
      }
    }
    const hasBrepFaces = bodies.some((b) => Array.isArray(b?.data?.brepFaces) && b.data.brepFaces.length > 0);
    const detectedCatalog = buildDetectedFeaturesCatalog(bodies, {
      unitId: cadStore.get('currentUnit') || 'mm'
    });
    cadStore.set('detectedFeaturesCatalog', detectedCatalog, { silent: true });
    const stepHeaderMeta = data?.stepMetadata || cadStore.get('stepHeaderMetadata') || null;
    const formatProfile = buildFormatProfile({
      format: activeFormat,
      bodyCount: bodies.length,
      hasBrepFaces,
      analyticFaceCount: detectedCatalog.totalCount > 0 ? detectedCatalog.totalCount : (hasBrepFaces ? 1 : 0),
      detectedFeatureCount: detectedCatalog.totalCount,
      hasSwFeatures: Boolean(featureTree && Array.isArray(featureTree.nodes) && featureTree.nodes.length > 0),
      hasSwMetadata: Boolean(swMetadata),
      hasSwSavedMass: Boolean(swMetadata?.savedMassProperties),
      hasSwConfigs: Array.isArray(swMetadata?.configurations) && swMetadata.configurations.length > 0,
      missingSwPartsCount: Array.isArray(swMetadata?.missingParts) ? swMetadata.missingParts.length : 0,
      isWatertight: typeof data?.isWatertight === 'boolean' ? data.isWatertight : undefined,
      openEdgeCount: Number(data?.openEdgeCount || data?.meshHealth?.openEdges || 0),
      invertedNormalEdges: Number(data?.invertedNormalEdges || data?.meshHealth?.invertedEdges || 0),
      hasStepHeaderMeta: Boolean(stepHeaderMeta)
    });
    if (typeof document !== 'undefined' && document.body?.classList) {
      document.body.classList.remove('format-family-solidworks', 'format-family-brep', 'format-family-mesh_print', 'format-family-pbr_web', 'format-single-body');
      document.body.classList.add(`format-family-${formatProfile.family}`);
      if (!formatProfile.isAssembly) document.body.classList.add('format-single-body');
      const printDetails = /** @type {HTMLDetailsElement | null} */ (document.getElementById('details-3d-printing'));
      if (printDetails) printDetails.open = formatProfile.family === 'mesh_print';
    }
    if (typeof brandingStore.seedFromModelMetadata === 'function') {
      brandingStore.seedFromModelMetadata({ fileName: activeFileName, swMetadata, stepMetadata: stepHeaderMeta });
    }
    cadStore.patch(
      {
        modelName: activeFileName,
        activeCadFormat: activeFormat,
        formatProfile,
        stepHeaderMetadata: stepHeaderMeta,
        modelDescription: metaDesc,
        swMetadata,
        featureTree
      },
      { silent: true }
    );

    (/** @type {any} */ (assemblyTree)).buildModelTree(bodies, data.assemblyTree || null, {
      swMetadata,
      featureTree
    });
    appearancePopover.updatePropsBodySelect();
    (/** @type {any} */ (rendererCore.materialsEngine)).updatePhysicalPropertiesCard?.();
    renderMassBreakdownUi();
    (/** @type {any} */ (rendererCore.sectionEngine)).syncDomFromState?.();
    syncSectionProUi();
    syncWallThicknessUi();
    syncExplodePlayUi(false);
    workbenchUi.syncInfoBadgeMetadata?.({
      fileName: activeFileName,
      format: activeFormat,
      description: metaDesc
    });
    workbenchUi.syncViewControlsUi?.();
    workbenchUi.updateExplodeToolState();
    workbenchUi.updateBoundingBoxBadge();
    updateHudDimensions();

    const triCount = summary ? summary.triangles : 0;
    const meshCount = summary ? summary.meshCount : bodies.length;
    const cacheTag = opts.isCached ? ' • Cached' : '';
    const msTag = typeof data.elapsedMs === 'number' ? ` (${Math.round(data.elapsedMs)} ms)` : '';
    updateHudStatus(
      activeFileName,
      `${activeFormat} • ${meshCount} ${meshCount === 1 ? 'Body' : 'Bodies'} • ${Math.round(triCount).toLocaleString()} tris${msTag}${cacheTag}`,
      false
    );
  }

  // -------------------------------------------------------------------------
  // Multi-Format Fetch + Cache + Worker Dispatch Pipeline
  // -------------------------------------------------------------------------
  /**
   * @param {string} url
   * @param {string} fileName
   * @param {string | null} requestId
   * @param {any} rawMsg
   */
  async function loadModelFromUrl(url, fileName, requestId, rawMsg) {
    const loadId = ++activeLoadId;
    activeFileName = fileName || 'model.stp';
    activeFormat = detectCadFormat(activeFileName);
    const tokenId = extractStreamTokenId(url) || (rawMsg && (rawMsg.tokenId || rawMsg.payload?.tokenId)) || '';

    hideErrorOverlays();
    updateHudStatus(activeFileName, `Fetching ${activeFormat} stream...`, true);

    /** @type {ArrayBuffer} */
    let buffer;
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} loading ${activeFileName}`);
      }
      buffer = await response.arrayBuffer();
    } catch (err) {
      if (loadId !== activeLoadId) return;
      showLoadError(`Failed to fetch CAD stream: ${err && err.message ? err.message : err}`, requestId);
      return;
    }

    if (loadId !== activeLoadId) return;

    const cacheKey = computeCacheKey(activeFileName, buffer);
    try {
      const cached = await getCachedModel(cacheKey);
      if (loadId !== activeLoadId) return;
      if (
        cached &&
        cached.featureSchemaVersion === FEATURE_SCHEMA_VERSION &&
        Array.isArray(cached.meshes) &&
        cached.meshes.length > 0
      ) {
        cached.isCached = true;
        cached.fileName = activeFileName;
        cached.format = cached.format || activeFormat;
        finalizeLoadedModel(cached, { cacheKey, buffer: null, requestId, isCached: true });
        return;
      }
    } catch {
      // Cache read failure is non-fatal; proceed to worker parsing
    }

    const kind = resolveWorkerKind(activeFormat);
    updateHudStatus(activeFileName, `Parsing ${activeFormat} geometry...`, true);

    if (kind === 'stl') {
      dispatchStlWorker(buffer, activeFileName, loadId, cacheKey, requestId);
    } else if (kind === 'solidworks') {
      dispatchSolidWorksWorker(buffer, activeFileName, loadId, cacheKey, tokenId, requestId);
    } else if (kind === 'mesh') {
      dispatchMeshWorker(activeFormat, buffer, activeFileName, loadId, cacheKey, tokenId, requestId);
    } else {
      dispatchStepWorker(buffer, activeFileName, loadId, cacheKey, requestId);
    }
  }

  /** @param {ArrayBuffer} buffer @param {string} fileName @param {number} loadId @param {string} cacheKey @param {string | null} requestId */
  function dispatchStepWorker(buffer, fileName, loadId, cacheKey, requestId) {
    clearStepIdleTimer();
    if (!stepWorker) {
      stepWorker = new Worker(WORKER_PATHS.step);
    }
    stepWorker.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'READY') return;
      if (msg.loadId && msg.loadId !== activeLoadId) return;
      if (msg.type === 'PARSE_ERROR' || msg.type === 'ERROR') {
        scheduleStepWorkerIdleShutdown();
        showLoadError(msg.message || 'OpenCASCADE parsing failed', requestId);
        return;
      }
      if (msg.type === 'PARSE_SUCCESS' || Array.isArray(msg.meshes)) {
        scheduleStepWorkerIdleShutdown();
        msg.fileName = fileName;
        msg.format = msg.format || activeFormat;
        finalizeLoadedModel(msg, { cacheKey, buffer: null, requestId, isCached: false });
      }
    };
    stepWorker.onerror = (err) => {
      if (loadId !== activeLoadId) return;
      if (stepWorker) { stepWorker.terminate(); stepWorker = null; }
      showLoadError(`STEP worker error: ${err.message || 'Unexpected crash'}`, requestId);
    };
    stepWorker.postMessage(
      { type: 'PARSE', buffer, fileName, loadId, cacheKey, bufferSize: buffer.byteLength },
      [buffer]
    );
  }

  /** @param {ArrayBuffer} buffer @param {string} fileName @param {number} loadId @param {string} cacheKey @param {string | null} requestId */
  function dispatchStlWorker(buffer, fileName, loadId, cacheKey, requestId) {
    if (stlWorker) stlWorker.terminate();
    stlWorker = new Worker(WORKER_PATHS.stl);
    stlWorker.onmessage = (e) => {
      const msg = e.data;
      if (!msg || (msg.loadId && msg.loadId !== activeLoadId)) return;
      if (msg.type === 'STL_PARSE_ERROR') {
        showLoadError(msg.message || 'STL parsing failed', requestId);
        return;
      }
      if (msg.type === 'STL_PARSE_SUCCESS' && msg.result) {
        msg.result.fileName = fileName;
        msg.result.format = 'STL';
        finalizeLoadedModel(msg.result, { cacheKey, buffer: null, requestId, isCached: false });
      }
    };
    stlWorker.onerror = (err) => {
      if (loadId !== activeLoadId) return;
      showLoadError(`STL worker error: ${err.message || 'Unexpected crash'}`, requestId);
    };
    stlWorker.postMessage({ type: 'PARSE_STL', buffer, fileName, loadId }, [buffer]);
  }

  /** @param {ArrayBuffer} buffer @param {string} fileName @param {number} loadId @param {string} cacheKey @param {string} tokenId @param {string | null} requestId */
  function dispatchSolidWorksWorker(buffer, fileName, loadId, cacheKey, tokenId, requestId) {
    if (solidworksWorker) solidworksWorker.terminate();
    solidworksWorker = new Worker(WORKER_PATHS.solidworks);
    solidworksWorker.onmessage = (e) => {
      const msg = e.data;
      if (!msg || (msg.loadId && msg.loadId !== activeLoadId)) return;
      if (msg.type === 'SOLIDWORKS_PARSE_ERROR') {
        showLoadError(msg.message || 'SolidWorks parsing failed', requestId);
        return;
      }
      if (msg.type === 'SOLIDWORKS_PARSE_SUCCESS' && msg.result) {
        msg.result.fileName = fileName;
        msg.result.format = activeFormat;
        finalizeLoadedModel(msg.result, { cacheKey, buffer: null, requestId, isCached: false });
      }
    };
    solidworksWorker.onerror = (err) => {
      if (loadId !== activeLoadId) return;
      showLoadError(`SolidWorks worker error: ${err.message || 'Unexpected crash'}`, requestId);
    };
    solidworksWorker.postMessage(
      { type: 'PARSE_SOLIDWORKS', buffer, fileName, loadId, tokenId, streamTokenId: tokenId },
      [buffer]
    );
  }

  /** @param {string} format @param {ArrayBuffer} buffer @param {string} fileName @param {number} loadId @param {string} cacheKey @param {string} tokenId @param {string | null} requestId */
  function dispatchMeshWorker(format, buffer, fileName, loadId, cacheKey, tokenId, requestId) {
    if (meshWorker) meshWorker.terminate();
    meshWorker = new Worker(WORKER_PATHS.mesh);
    meshWorker.onmessage = (e) => {
      const msg = e.data;
      if (!msg || (msg.loadId && msg.loadId !== activeLoadId)) return;
      if (msg.type === 'MESH_PARSE_ERROR') {
        showLoadError(msg.message || `${format} parsing failed`, requestId);
        return;
      }
      if (msg.type === 'MESH_PARSE_SUCCESS' && msg.result) {
        msg.result.fileName = fileName;
        msg.result.format = format;
        finalizeLoadedModel(msg.result, { cacheKey, buffer: null, requestId, isCached: false });
      }
    };
    meshWorker.onerror = (err) => {
      if (loadId !== activeLoadId) return;
      showLoadError(`${format} worker error: ${err.message || 'Unexpected crash'}`, requestId);
    };
    meshWorker.postMessage(
      { type: 'PARSE_MESH', format, buffer, fileName, loadId, tokenId, streamTokenId: tokenId },
      [buffer]
    );
  }

  // -------------------------------------------------------------------------
  // Initialize DOM Viewport, Subsystems & Global Hooks
  // -------------------------------------------------------------------------
  const container = typeof document !== 'undefined' ? document.getElementById('canvas-container') : null;
  rendererCore.initViewport(container);
  rendererCore.getScene()?.add?.(referenceGeometryEngine.getGroup());
  cadAnalysisEngine.bindCanvasListeners?.(rendererCore.getRenderer()?.domElement || container);
  rendererCore.viewCubeEngine.init();
  measureEngine.initMeasureEngine();
  /** @param {string} text */
  function sendCopyTextWithFallback(text) {
    const sentIpc = rendererCore.notifyHost({ type: 'COPY_TEXT', action: 'COPY_TEXT', text });
    if (!sentIpc && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  }

  let isSectionFacePickPending = false;
  let lastHoverProbeAtMs = 0;
  const hoverRaycaster = new THREE.Raycaster();
  const hoverNdc = new THREE.Vector2();
  const hoverNormalMatrix = new THREE.Matrix3();
  const hoverWorldNormal = new THREE.Vector3();

  /** @param {HTMLElement | null} viewportEl @param {PointerEvent} e */
  function raycastVisibleModelSurface(viewportEl, e) {
    if (!viewportEl || !e) return null;
    const cam = rendererCore.getCamera();
    if (!cam) return null;
    const rect = viewportEl.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    hoverNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    hoverRaycaster.setFromCamera(hoverNdc, cam);
    const meshes = rendererCore
      .getModelBodies()
      .map((b) => b?.mesh)
      .filter((m) => m && m.visible);
    if (meshes.length === 0) return null;
    const hits = hoverRaycaster.intersectObjects(meshes, false);
    if (!hits || hits.length === 0) return null;
    const activePlanes = rendererCore.sectionEngine?.getActiveSectionPlanes?.() || [];
    const hit = hits.find((h) => {
      if (!h || !h.face) return false;
      for (let p = 0; p < activePlanes.length; p++) {
        const pl = activePlanes[p];
        if (pl && typeof pl.distanceToPoint === 'function' && pl.distanceToPoint(h.point) < -1e-4) {
          return false;
        }
      }
      return true;
    }) || null;
    if (!hit || !hit.face) return null;
    hoverNormalMatrix.getNormalMatrix(hit.object.matrixWorld);
    hoverWorldNormal.copy(hit.face.normal).applyMatrix3(hoverNormalMatrix).normalize();
    return {
      point: hit.point.clone(),
      worldNormal: hoverWorldNormal.clone(),
      mesh: /** @type {THREE.Mesh} */ (hit.object)
    };
  }

  function syncWallThicknessUi() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const analysis = /** @type {any} */ (cadAnalysisEngine);
    const isActive = Boolean(analysis.isWallThicknessActive?.());
    const minSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('wt-min-slider'));
    const targetSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('wt-target-slider'));
    const minValEl = document.getElementById('wt-min-val');
    const targetValEl = document.getElementById('wt-target-val');
    const badgeEl = document.getElementById('wt-legend-threshold-badge');
    const legendEl = document.getElementById('wall-thickness-legend');
    const btnToggle = document.getElementById('btn-toggle-wall-thickness');

    const minMm = minSlider ? Number(minSlider.value) || 1.5 : 1.5;
    const targetMm = targetSlider ? Math.max(minMm + 0.1, Number(targetSlider.value) || 3.0) : 3.0;
    if (minValEl) minValEl.textContent = `${minMm.toFixed(1)} mm`;
    if (targetValEl) targetValEl.textContent = `${targetMm.toFixed(1)} mm`;
    if (badgeEl) badgeEl.textContent = `${minMm.toFixed(1)} / ${targetMm.toFixed(1)} mm`;
    if (btnToggle) {
      btnToggle.classList?.toggle('active', isActive);
      btnToggle.setAttribute?.('aria-pressed', String(isActive));
    }
    if (legendEl) {
      legendEl.style.display = isActive ? 'flex' : 'none';
      legendEl.setAttribute?.('aria-hidden', String(!isActive));
    }
  }

  /** @param {boolean} playing */
  function syncExplodePlayUi(playing) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const btnPlay = document.getElementById('btn-explode-play');
    if (!btnPlay) return;
    btnPlay.classList?.toggle('active', Boolean(playing));
    btnPlay.setAttribute?.('aria-pressed', String(Boolean(playing)));
    btnPlay.textContent = playing ? 'Pause' : 'Play';
  }

  const QUICK_SECTION_RATIOS = [
    ['btn-sec-ratio-25', 0.25],
    ['btn-sec-ratio-50', 0.5],
    ['btn-sec-ratio-75', 0.75]
  ];
  const SECTION_CAP_STYLE_IDS = [
    ['btn-sec-cap-hatch', 'hatch'],
    ['btn-sec-cap-solid', 'solid'],
    ['btn-sec-cap-per-body', 'per_body']
  ];

  /** @param {any} [state] */
  function syncSectionProUi(state) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const st = state || (/** @type {any} */ (rendererCore.sectionEngine)).getState?.() || {};
    const ratio = typeof st.sectionRatio === 'number' ? st.sectionRatio : 0.5;
    for (const [id, val] of QUICK_SECTION_RATIOS) {
      const btn = document.getElementById(/** @type {string} */ (id));
      const isMatch = Math.abs(Number(val) - ratio) < 0.015;
      btn?.classList?.toggle('active', isMatch);
    }
    for (const [id, capVal] of SECTION_CAP_STYLE_IDS) {
      const btn = document.getElementById(id);
      const isMatch = Boolean(st.capStyle && capVal === st.capStyle);
      btn?.classList?.toggle('active', isMatch);
      btn?.setAttribute?.('aria-pressed', String(isMatch));
    }
    const alignBtn = document.getElementById('btn-sec-align-face');
    if (alignBtn) {
      alignBtn.classList?.toggle('active', isSectionFacePickPending);
      alignBtn.textContent = isSectionFacePickPending ? 'Pick Face...' : 'Align to Face';
    }
  }

  function renderMassBreakdownUi() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const matEng = /** @type {any} */ (rendererCore.materialsEngine);
    const listEl = document.getElementById('mass-breakdown-list');
    const unit = cadStore.get('currentUnit') || 'mm';
    if (listEl) {
      const rows = typeof matEng.getAssemblyMassBreakdown === 'function' ? matEng.getAssemblyMassBreakdown() : [];
      listEl.textContent = '';
      if (!Array.isArray(rows) || rows.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'analysis-readout-muted';
        emptyEl.textContent = 'No solid volume breakdown available.';
        listEl.appendChild(emptyEl);
      } else {
        for (const row of rows) {
          const itemEl = document.createElement('div');
          itemEl.className = 'mass-breakdown-row';

          const nameSpan = document.createElement('span');
          nameSpan.className = 'mass-breakdown-name';
          nameSpan.title = `${row.name} (${row.materialName})`;
          nameSpan.textContent = row.visible ? row.name : `${row.name} (Hidden)`;

          const massSpan = document.createElement('span');
          massSpan.className = 'mass-breakdown-val';
          massSpan.textContent = formatMass(row.massGrams, unit);

          const pctSpan = document.createElement('span');
          pctSpan.className = 'mass-breakdown-pct';
          pctSpan.textContent = `${row.percentOfTotal.toFixed(1)}%`;

          itemEl.appendChild(nameSpan);
          itemEl.appendChild(massSpan);
          itemEl.appendChild(pctSpan);
          listEl.appendChild(itemEl);
        }
      }
    }

    const priceInput = /** @type {HTMLInputElement | null} */ (document.getElementById('print-price-per-kg'));
    if (priceInput && document.activeElement !== priceInput && typeof matEng.getFilamentPricePerKg === 'function') {
      priceInput.value = Number(matEng.getFilamentPricePerKg()).toFixed(2);
    }
  }

  /** @param {HTMLElement | null} viewportEl */
  function wireWave4ProControls(viewportEl) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

    const btnCopyCom = document.getElementById('btn-copy-com');
    btnCopyCom?.addEventListener('click', () => {
      (/** @type {any} */ (cadAnalysisEngine)).copyComCoordinates?.();
    });

    const minSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('wt-min-slider'));
    const targetSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('wt-target-slider'));
    const btnWall = document.getElementById('btn-toggle-wall-thickness');

    btnWall?.addEventListener('click', () => {
      const minMm = minSlider ? Number(minSlider.value) || 1.5 : 1.5;
      const targetMm = targetSlider ? Math.max(minMm + 0.1, Number(targetSlider.value) || 3.0) : 3.0;
      (/** @type {any} */ (cadAnalysisEngine)).toggleWallThicknessHeatmap?.(undefined, { minMm, targetMm });
      syncWallThicknessUi();
    });

    const onThresholdInput = () => {
      if (!minSlider || !targetSlider) return;
      const minVal = Number(minSlider.value) || 1.5;
      let targetVal = Number(targetSlider.value) || 3.0;
      if (targetVal < minVal + 0.1) {
        targetVal = Math.min(Number(targetSlider.max) || 10, minVal + 0.2);
        targetSlider.value = targetVal.toFixed(1);
      }
      (/** @type {any} */ (cadAnalysisEngine)).setWallThicknessThresholds?.(minVal, targetVal);
      syncWallThicknessUi();
    };
    minSlider?.addEventListener('input', onThresholdInput);
    targetSlider?.addEventListener('input', onThresholdInput);

    if (viewportEl) {
      viewportEl.addEventListener('pointermove', (e) => {
        const analysis = /** @type {any} */ (cadAnalysisEngine);
        if (!analysis.isWallThicknessActive?.()) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastHoverProbeAtMs < 45) return;
        lastHoverProbeAtMs = now;
        const hit = raycastVisibleModelSurface(viewportEl, /** @type {PointerEvent} */ (e));
        if (hit) {
          analysis.probeWallThicknessAtPointer?.(hit.point, hit.worldNormal, hit.mesh);
        } else {
          const probeEl = document.getElementById('wall-thickness-probe-readout');
          if (probeEl) probeEl.textContent = 'Hover Thickness: -';
        }
      });

      viewportEl.addEventListener(
        'click',
        (e) => {
          if (!isSectionFacePickPending) return;
          const hit = raycastVisibleModelSurface(viewportEl, /** @type {MouseEvent & PointerEvent} */ (e));
          isSectionFacePickPending = false;
          syncSectionProUi();
          if (hit) {
            e.preventDefault();
            e.stopImmediatePropagation();
            (/** @type {any} */ (rendererCore.sectionEngine)).alignToFace?.(hit.worldNormal, hit.point);
            showToast('Section plane aligned to picked face');
          } else {
            showToast('No planar surface picked for section alignment');
          }
        },
        true
      );
    }

    const btnAlignFace = document.getElementById('btn-sec-align-face');
    btnAlignFace?.addEventListener('click', () => {
      const selectedFace = cadStore.get('selectedFaceInfo');
      if (selectedFace && selectedFace.worldNormal) {
        isSectionFacePickPending = false;
        (/** @type {any} */ (rendererCore.sectionEngine)).alignToFace?.(selectedFace.worldNormal, selectedFace.hitPoint || null);
        syncSectionProUi();
        showToast('Section plane aligned to selected face');
        return;
      }
      isSectionFacePickPending = !isSectionFacePickPending;
      syncSectionProUi();
      if (isSectionFacePickPending) {
        showToast('Click any surface on the model to align the section plane');
      }
    });

    for (const [id, ratioVal] of QUICK_SECTION_RATIOS) {
      document.getElementById(/** @type {string} */ (id))?.addEventListener('click', () => {
        const ratio = Number(ratioVal);
        const secEng = /** @type {any} */ (rendererCore.sectionEngine);
        if (!secEng.getState?.().isSectionActive && typeof secEng.toggleSectionView === 'function') {
          secEng.toggleSectionView(true);
        }
        secEng.setOffsetRatio?.(ratio);
      });
    }

    for (const [id, style] of SECTION_CAP_STYLE_IDS) {
      document.getElementById(id)?.addEventListener('click', () => {
        (/** @type {any} */ (rendererCore.sectionEngine)).setCapStyle?.(style);
      });
    }

    document.getElementById('btn-export-pins')?.addEventListener('click', () => {
      (/** @type {any} */ (measureEngine)).exportPinnedDimensions?.('markdown');
    });
    document.getElementById('btn-export-pins-csv')?.addEventListener('click', () => {
      (/** @type {any} */ (measureEngine)).exportPinnedDimensions?.('csv');
    });

    document.getElementById('btn-explode-play')?.addEventListener('click', () => {
      const playing = Boolean((/** @type {any} */ (rendererCore.explodedView)).togglePlayExplode?.());
      syncExplodePlayUi(playing);
    });

    const priceInput = /** @type {HTMLInputElement | null} */ (document.getElementById('print-price-per-kg'));
    if (priceInput) {
      const matEng = /** @type {any} */ (rendererCore.materialsEngine);
      if (typeof matEng.getFilamentPricePerKg === 'function') {
        priceInput.value = Number(matEng.getFilamentPricePerKg()).toFixed(2);
      }
      const onPriceChange = () => {
        const parsed = parseFloat(priceInput.value);
        if (Number.isFinite(parsed) && parsed >= 0) {
          matEng.setFilamentPricePerKg?.(parsed);
        }
      };
      priceInput.addEventListener('input', onPriceChange);
      priceInput.addEventListener('change', onPriceChange);
    }

    document.getElementById('btn-copy-mass-report')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const matEng = /** @type {any} */ (rendererCore.materialsEngine);
      const rows = typeof matEng.getAssemblyMassBreakdown === 'function' ? matEng.getAssemblyMassBreakdown() : [];
      if (!Array.isArray(rows) || rows.length === 0) {
        showToast('No mass breakdown rows to copy');
        return;
      }
      const unit = cadStore.get('currentUnit') || 'mm';
      const lines = [
        '| Body | Material | Mass | Share |',
        '| --- | --- | --- | --- |',
        ...rows.map((r) => `| ${String(r.name).replace(/\|/g, '\\|')} | ${String(r.materialName).replace(/\|/g, '\\|')} | ${formatMass(r.massGrams, unit)} | ${r.percentOfTotal.toFixed(1)}% |`)
      ];
      sendCopyTextWithFallback(lines.join('\n'));
      showToast(`Copied Mass Breakdown (${rows.length} bodies)`);
    });

    if (typeof window !== 'undefined') {
      window.addEventListener(
        'keydown',
        (e) => {
          if (!e) return;
          if (e.key === 'Escape') {
            if (isSectionFacePickPending) {
              isSectionFacePickPending = false;
              syncSectionProUi();
            }
            (/** @type {any} */ (assemblyTree)).closeTreeContextMenu?.();
            return;
          }
          if (e.ctrlKey || e.metaKey || e.altKey || cadStore.get('isInputFocused')) return;
          const target = /** @type {HTMLElement | null} */ (e.target);
          const tag = target?.tagName ? String(target.tagName).toUpperCase() : '';
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
          if (!cadStore.get('isSectionActive')) return;

          if (e.code === 'Comma' || e.key === ',') {
            e.preventDefault();
            e.stopImmediatePropagation();
            (/** @type {any} */ (rendererCore.sectionEngine)).nudgeOffsetMm?.(-0.5);
          } else if (e.code === 'Period' || e.key === '.') {
            e.preventDefault();
            e.stopImmediatePropagation();
            (/** @type {any} */ (rendererCore.sectionEngine)).nudgeOffsetMm?.(0.5);
          }
        },
        true
      );
    }

    syncWallThicknessUi();
    syncExplodePlayUi(Boolean((/** @type {any} */ (rendererCore.explodedView)).isPlaying?.()));
    syncSectionProUi();
    renderMassBreakdownUi();
  }

  appearancePopover.setupListeners();
  assemblyTree.bindBatchButtons();
  captureStudio.init();
  captureStudio.setupListeners();
  (/** @type {any} */ (rendererCore.sectionEngine)).bindDomAndGizmo?.(rendererCore.getRenderer()?.domElement || container);
  (/** @type {any} */ (rendererCore.materialsEngine)).initMassPanel?.({
    showToast,
    onMaterialApplied: () => {
      assemblyTree.updateAllTreeNodes();
      renderMassBreakdownUi();
    }
  });
  workbenchUi.init();
  setupCachePurgeButton();
  wireWave4ProControls(rendererCore.getRenderer()?.domElement || container);

  // Workspace Undo/Redo state snapshot tracker (Visibility, Ghost, Section, Explode)
  /** @returns {Array<{ id: any, visible: boolean, isHidden: boolean, isGhosted: boolean }>} */
  function captureVisibilitySnapshot() {
    return rendererCore.getModelBodies().map((b) => ({
      id: b.id,
      visible: b.mesh ? b.mesh.visible !== false : !b.isHidden,
      isHidden: Boolean(b.isHidden),
      isGhosted: Boolean(b.isGhosted)
    }));
  }

  /** @param {Array<{ id: any, visible: boolean, isHidden: boolean, isGhosted: boolean }>} snap @param {any} isolatedId */
  function applyVisibilitySnapshot(snap, isolatedId) {
    const bodies = rendererCore.getModelBodies();
    const byId = new Map(snap.map((s) => [s.id, s]));
    for (const b of bodies) {
      const target = byId.get(b.id);
      if (!target) continue;
      if (typeof assemblyTree.setBodyVisibility === 'function') {
        assemblyTree.setBodyVisibility(b.id, target.visible, { silent: true });
      } else {
        b.isHidden = target.isHidden;
        if (b.mesh) b.mesh.visible = target.visible;
      }
      if (typeof assemblyTree.setBodyGhostMode === 'function' && Boolean(b.isGhosted) !== target.isGhosted) {
        assemblyTree.setBodyGhostMode(b.id, target.isGhosted);
      }
    }
    cadStore.set('isolatedBodyId', isolatedId ?? null);
    assemblyTree.updateAllTreeNodes();
    renderMassBreakdownUi();
    workbenchUi.syncToolActiveStateUi?.();
    rendererCore.requestRender(2);
  }

  let lastVisSnap = captureVisibilitySnapshot();
  let lastIsolatedId = cadStore.get('isolatedBodyId') ?? null;
  let lastSectionUndoKey = 'off:x:false';

  cadStore.on('modelLoaded', () => {
    undoManager.clear();
    lastVisSnap = captureVisibilitySnapshot();
    lastIsolatedId = cadStore.get('isolatedBodyId') ?? null;
    lastSectionUndoKey = 'off:x:false';
  });

  function recordVisibilityDelta() {
    if (undoManager.isReplaying()) return;
    const nextSnap = captureVisibilitySnapshot();
    const nextIsolated = cadStore.get('isolatedBodyId') ?? null;
    const prevStr = JSON.stringify({ s: lastVisSnap, iso: lastIsolatedId });
    const nextStr = JSON.stringify({ s: nextSnap, iso: nextIsolated });
    if (prevStr === nextStr || nextSnap.length === 0) return;
    const prevSnap = lastVisSnap;
    const prevIso = lastIsolatedId;
    lastVisSnap = nextSnap;
    lastIsolatedId = nextIsolated;
    undoManager.push({
      label: nextIsolated !== prevIso ? 'Body Isolation' : 'Body Visibility',
      undo: () => {
        applyVisibilitySnapshot(prevSnap, prevIso);
        lastVisSnap = prevSnap;
        lastIsolatedId = prevIso;
      },
      redo: () => {
        applyVisibilitySnapshot(nextSnap, nextIsolated);
        lastVisSnap = nextSnap;
        lastIsolatedId = nextIsolated;
      }
    });
  }

  cadStore.on('unitChanged', () => {
    updateHudDimensions();
    measureEngine.refreshPinnedUnits();
    renderMassBreakdownUi();
    (/** @type {any} */ (assemblyTree)).renderHolesAndFacesTab?.();
    (/** @type {any} */ (assemblyTree)).renderPropertiesTab?.();
  });
  cadStore.on('upAxisChanged', () => referenceGeometryEngine.syncToModelBounds());
  cadStore.on('analysisModeChanged', () => syncWallThicknessUi());
  cadStore.on('sectionChanged', (st) => {
    syncSectionProUi(st);
    if (!undoManager.isReplaying()) {
      const secSt = st || (/** @type {any} */ (rendererCore.sectionEngine)).getState?.() || {};
      const active = Boolean(secSt.isSectionActive ?? cadStore.get('isSectionActive'));
      const axis = String(secSt.sectionAxis || 'x');
      const dual = Boolean(secSt.isDualSectionActive);
      const nextKey = `${active ? 'on' : 'off'}:${axis}:${dual}`;
      if (nextKey !== lastSectionUndoKey) {
        const prevKey = lastSectionUndoKey;
        const [pAct, pAxis, pDual] = prevKey.split(':');
        const applySec = (/** @type {boolean} */ a, /** @type {string} */ ax, /** @type {boolean} */ d) => {
          const se = /** @type {any} */ (rendererCore.sectionEngine);
          se.toggleSectionView?.(a);
          if (a) {
            se.setSectionAxis?.(ax);
            if (Boolean(se.getState?.()?.isDualSectionActive) !== d) {
              se.toggleDualSectionPlane?.(d);
            }
          }
          lastSectionUndoKey = `${a ? 'on' : 'off'}:${ax}:${d}`;
        };
        lastSectionUndoKey = nextKey;
        undoManager.push({
          label: active ? `Section (${axis.toUpperCase()})` : 'Disable Section',
          undo: () => applySec(pAct === 'on', pAxis, pDual === 'true'),
          redo: () => applySec(active, axis, dual)
        });
      }
    }
  });
  cadStore.on('explodeChanged', (payload) => syncExplodePlayUi(Boolean(payload?.playing)));
  cadStore.on('visibilityChanged', () => {
    assemblyTree.updateAllTreeNodes();
    renderMassBreakdownUi();
    recordVisibilityDelta();
  });
  cadStore.on('ghostChanged', () => {
    assemblyTree.updateAllTreeNodes();
    recordVisibilityDelta();
  });

  if (typeof window !== 'undefined') {
    const win = /** @type {any} */ (window);
    win.showToast = showToast;
    win.requestRender = (n) => rendererCore.requestRender(n);
    win.QuickLookCadStudio = {
      version: APP_CURRENT_VERSION,
      store: cadStore,
      brandingStore,
      activeStateRegistry,
      materialPipeline,
      undoManager,
      cache: ModelCache,
      rendererCore,
      measureEngine,
      cadAnalysisEngine,
      blueprintSvgEngine,
      exportCadModel,
      workbenchUi,
      assemblyTree,
      appearancePopover,
      captureStudio,
      cadInteractions,
      autoUpdater,
      referenceGeometryEngine,
      loadModelFromUrl,
      terminateAllWorkers,
      renderMassBreakdownUi,
      syncWallThicknessUi
    };

    window.addEventListener('beforeunload', () => {
      terminateAllWorkers();
      referenceGeometryEngine.dispose();
      workbenchUi.dispose();
      cadInteractions.dispose();
      rendererCore.dispose();
    });

    // Non-blocking background update check
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {});
    }, 3000);
  }

  return {
    rendererCore,
    measureEngine,
    cadAnalysisEngine,
    blueprintSvgEngine,
    exportCadModel,
    workbenchUi,
    assemblyTree,
    appearancePopover,
    captureStudio,
    cadInteractions,
    autoUpdater,
    referenceGeometryEngine,
    loadModelFromUrl,
    terminateAllWorkers,
    renderMassBreakdownUi,
    syncWallThicknessUi
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootstrapCadStudio(), { once: true });
  } else {
    bootstrapCadStudio();
  }
}
