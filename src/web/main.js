/**
 * QuickLook CAD Studio v4.0.0 - Unified ES Module Application Entry Point
 * Bundled by esbuild into `Assets/dist/app.bundle.js` with lazy chunks in `Assets/dist/chunks/`
 * and 6 standalone IIFE workers in `Assets/dist/workers/`.
 */

import { cadStore, APP_CURRENT_VERSION, formatLength } from './core/cadStore.js';
import {
  ModelCache,
  computeCacheKey,
  getCachedModel,
  setupCachePurgeButton
} from './core/modelCache.js';
import { createRendererCore, detectCadFormat } from './render/index.js';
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
 * Show a transient non-blocking HUD toast notification.
 * @param {string} msg
 */
export function showToast(msg) {
  if (typeof window !== 'undefined' && typeof (/** @type {any} */ (window)).onToastMessage === 'function') {
    (/** @type {any} */ (window)).onToastMessage(msg);
  }
  if (typeof document === 'undefined') return;
  const toastEl = document.getElementById('toast-notify');
  if (!toastEl) return;
  toastEl.textContent = String(msg || '');
  toastEl.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    toastTimer = null;
  }, 2600);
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
    }
  });

  // Connect ModelCache_v8 adapter so rendererCore saves intact { normal, vertexColors } before GPU stripping
  rendererCore.setModelCacheAdapter({
    saveModel: ModelCache.saveCachedModel,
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
    sectionEngine: rendererCore.sectionEngine,
    postHostMessage: (msg) => rendererCore.notifyHost(msg),
    requestRender: (n = 2) => rendererCore.requestRender(n),
    showToast
  });

  const cadAnalysisEngine = createCadAnalysisEngine({
    store: cadStore,
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getModelGroup: () => rendererCore.getModelGroup(),
    getModelBodies: () => rendererCore.getModelBodies(),
    getActiveSectionPlanes: () => rendererCore.sectionEngine.getActiveSectionPlanes(),
    materialsEngine: rendererCore.materialsEngine,
    sectionEngine: rendererCore.sectionEngine,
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
        titleBlockMode: 'none',
        includeDims: false,
        includeShadow: true,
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

  const blueprintSvgEngine = createBlueprintSvgEngine({
    store: cadStore,
    workerUrl: WORKER_PATHS.blueprint,
    getLoadedFileName: () => activeFileName || 'model',
    getModelBodies: () => rendererCore.getModelBodies(),
    getModelEdgeFeatures: () => (/** @type {any} */ (rendererCore)).getModelEdgeFeatures?.() || cadStore.get('modelEdgeFeatures') || [],
    getActiveSectionPlanes: () => rendererCore.sectionEngine.getActiveSectionPlanes(),
    getUpAxis: () => rendererCore.upAxisController?.getEffectiveAxisId?.() || cadStore.get('effectiveUpAxis') || 'Y',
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
    getScene: () => rendererCore.getScene(),
    getCamera: () => rendererCore.getCamera(),
    getControls: () => rendererCore.getControls(),
    getModelBodies: () => rendererCore.getModelBodies(),
    cameraFraming: rendererCore.cameraFraming,
    explodedView: rendererCore.explodedView,
    appearancePopover,
    cadAnalysis: cadAnalysisEngine,
    requestRender: (n) => rendererCore.requestRender(n),
    showToast
  });

  captureStudio = createCaptureStudio({
    store: cadStore,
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
    toggleRealView: () => rendererCore.realViewEngine.toggleRealViewMode(),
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

  workbenchUi = createWorkbenchUI({
    store: cadStore,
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
    setGridVisible: (v) => rendererCore.setGridVisible(v),
    setContactShadowVisible: (v) => rendererCore.setContactShadowVisible(v),
    setOriginAxesVisible: (v) => rendererCore.setOriginAxesVisible(v),
    setEdgeStyle: (s) => rendererCore.setEdgeStyle(s),
    setOrbitMode: (m) => rendererCore.orbitController?.setOrbitMode?.(m),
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

    workbenchUi.resetUiForNewModel();
    const summary = rendererCore.ingestTessellatedModel(data, {
      cacheKey: opts.cacheKey,
      buffer: opts.buffer || null,
      requestId: opts.requestId
    });
    measureEngine.indexModelVertices();

    const bodies = rendererCore.getModelBodies();
    if (data.assemblyTree) {
      cadStore.set('assemblyTree', data.assemblyTree, { silent: true });
    }
    const metaDesc = String(data?.meta?.description || data?.metadata?.description || data?.description || '').trim();
    const metaHint = data?.upAxisHint || data?.meta?.upAxisHint || data?.metadata?.upAxisHint;
    if (cadStore.get('upAxisMode') === 'auto' && metaHint && !data?.upAxisHint) {
      const prevEffAxis = rendererCore.upAxisController.getEffectiveAxisId();
      rendererCore.upAxisController.applyAutoForModel(activeFormat, bodies, { upAxisHint: metaHint });
      if (rendererCore.upAxisController.getEffectiveAxisId() !== prevEffAxis) {
        rendererCore.cameraFraming.autoFitCamera();
      }
    }
    cadStore.patch(
      {
        modelName: activeFileName,
        activeCadFormat: activeFormat,
        modelDescription: metaDesc
      },
      { silent: true }
    );

    assemblyTree.buildModelTree(bodies, data.assemblyTree || null);
    appearancePopover.updatePropsBodySelect();
    (/** @type {any} */ (rendererCore.materialsEngine)).updatePhysicalPropertiesCard?.();
    (/** @type {any} */ (rendererCore.sectionEngine)).syncDomFromState?.();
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
      if (cached && Array.isArray(cached.meshes) && cached.meshes.length > 0) {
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
  cadAnalysisEngine.bindCanvasListeners?.(rendererCore.getRenderer()?.domElement || container);
  rendererCore.viewCubeEngine.init();
  measureEngine.initMeasureEngine();
  appearancePopover.setupListeners();
  assemblyTree.bindBatchButtons();
  captureStudio.init();
  captureStudio.setupListeners();
  (/** @type {any} */ (rendererCore.sectionEngine)).bindDomAndGizmo?.(rendererCore.getRenderer()?.domElement || container);
  (/** @type {any} */ (rendererCore.materialsEngine)).initMassPanel?.({
    showToast,
    onMaterialApplied: () => assemblyTree.updateAllTreeNodes()
  });
  workbenchUi.init();
  setupCachePurgeButton();

  cadStore.on('unitChanged', () => {
    updateHudDimensions();
    measureEngine.refreshPinnedUnits();
  });

  if (typeof window !== 'undefined') {
    const win = /** @type {any} */ (window);
    win.showToast = showToast;
    win.requestRender = (n) => rendererCore.requestRender(n);
    win.QuickLookCadStudio = {
      version: APP_CURRENT_VERSION,
      store: cadStore,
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
      loadModelFromUrl,
      terminateAllWorkers
    };

    window.addEventListener('beforeunload', () => {
      terminateAllWorkers();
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
    loadModelFromUrl,
    terminateAllWorkers
  };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => bootstrapCadStudio(), { once: true });
  } else {
    bootstrapCadStudio();
  }
}
