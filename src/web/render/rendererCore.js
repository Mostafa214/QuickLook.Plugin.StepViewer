/**
 * QuickLook CAD Studio v4 - Renderer Core, Unified IPC Router & Cache Hook (Three.js 0.187.0)
 *
 * - Enables THREE.ColorManagement.enabled = true, AgXToneMapping, SRGBColorSpace.
 * - Patches global three-mesh-bvh acceleratedRaycast / computeBoundsTree / disposeBoundsTree.
 * - On-demand render scheduler + matchMedia DPR change listener.
 * - Single unified chrome.webview IPC message router (no duplicate listeners), echoing requestId
 *   on MODEL_READY and LOAD_ERROR, handling LOAD_URL / SET_THEME / HOST_LAYOUT / RESET_SCENE / etc.
 * - Injected modelCacheAdapter via setModelCacheAdapter({ saveModel, loadModel, generateCacheKey }):
 *   saves intact raw { normal, vertexColors } arrays + metadata BEFORE stripping/disposing them
 *   across ALL formats (STEP, STL, SolidWorks, Mesh).
 * - Sequences autoFitCamera() AFTER multi-body drawer auto-open so models never start tucked under the drawer.
 */

import * as THREE from 'three';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';

import { cadStore } from '../core/cadStore.js';
import { buildFormatProfile } from '../core/formatProfile.js';
import { createCadOrbitController } from './cadOrbitController.js';
import { createUpAxisController, computeFloorFrameForBox } from './upAxisFrame.js';
import { createCameraFraming } from './cameraFraming.js';
import { createSsaoPipeline } from './ssaoPipeline.js';
import { createRealViewEngine, generatePmremFromProceduralDome, updateKeyLightShadowFrustum } from './realViewEngine.js';
import { createDisplayModes, resolveThreeColor } from './displayModes.js';
import { createSectionEngine } from './sectionEngine.js';
import { createExplodedView } from './explodedView.js';
import { createViewCubeEngine } from './viewCubeEngine.js';
import { createMaterialsEngine } from './materialsEngine.js';
import { createMaterialPipeline } from './materialPipeline.js';
import { createReferenceGeometryEngine } from './referenceGeometryEngine.js';

/** @typedef {'auto' | 'dark' | 'light' | 'subtle'} EdgeStyle */

/**
 * Normalize edge style token.
 * @param {unknown} style
 * @returns {EdgeStyle}
 */
function normalizeEdgeStyle(style) {
  const s = typeof style === 'string' ? style.trim().toLowerCase() : 'auto';
  if (s === 'dark' || s === 'light' || s === 'subtle') return s;
  return 'auto';
}

/**
 * @typedef {Object} ModelCacheAdapter
 * @property {(cacheKey: string, modelData: any, meta?: any) => (Promise<any> | any)} [saveModel]
 * @property {(cacheKey: string) => (Promise<any> | any)} [loadModel]
 * @property {(fileName: string, buffer?: ArrayBuffer | Uint8Array | null) => string} [generateCacheKey]
 */

/**
 * Configure CAD-standard mouse navigation on orbit controls (Left: PAN, Middle: ROTATE, Right: null)
 * and suppress the browser context menu on the viewport canvas.
 * @param {any} controls
 * @param {EventTarget | null} [domElement]
 * @returns {() => void} cleanup function
 */
export function applyCadMouseNavigation(controls, domElement) {
  if (controls) {
    controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: null
    };
  }
  if (domElement && typeof domElement.addEventListener === 'function') {
    const onContextMenu = (e) => {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
    };
    domElement.addEventListener('contextmenu', onContextMenu);
    return () => {
      if (typeof domElement.removeEventListener === 'function') {
        domElement.removeEventListener('contextmenu', onContextMenu);
      }
    };
  }
  return () => {};
}

/**
 * Enable Three.js 0.187 color management and patch global three-mesh-bvh accelerated raycasting.
 */
export function configureThreeGlobals() {
  THREE.ColorManagement.enabled = true;
  THREE.Mesh.prototype.raycast = acceleratedRaycast;
  /** @type {any} */ (THREE.BufferGeometry.prototype).computeBoundsTree = computeBoundsTree;
  /** @type {any} */ (THREE.BufferGeometry.prototype).disposeBoundsTree = disposeBoundsTree;
}

configureThreeGlobals();

/**
 * Detect CAD format from file name extension.
 * @param {string} name
 */
export function detectCadFormat(name) {
  if (!name) return 'STEP';
  const ext = String(name).toLowerCase().split('.').pop();
  if (ext === 'stl') return 'STL';
  if (ext === '3mf') return '3MF';
  if (ext === 'obj') return 'OBJ';
  if (ext === 'ply') return 'PLY';
  if (ext === 'glb') return 'GLB';
  if (ext === 'gltf') return 'GLTF';
  if (ext === 'iges' || ext === 'igs') return 'IGES';
  if (ext === 'brep') return 'BREP';
  if (ext === 'sldprt') return 'SLDPRT';
  if (ext === 'sldasm') return 'SLDASM';
  return 'STEP';
}

/**
 * Watch for monitor DPR changes via matchMedia("(resolution: <dpr>dppx)") and re-subscribe on change.
 * @param {(dpr: number) => void} onChange
 * @returns {() => void} cleanup function
 */
export function watchDevicePixelRatio(onChange) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }

  /** @type {MediaQueryList | null} */
  let activeMql = null;
  let disposed = false;

  const handleChange = () => {
    if (disposed) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
    onChange(dpr);
    subscribe();
  };

  function subscribe() {
    if (activeMql) {
      if (typeof activeMql.removeEventListener === 'function') {
        activeMql.removeEventListener('change', handleChange);
      } else if (typeof activeMql.removeListener === 'function') {
        activeMql.removeListener(handleChange);
      }
      activeMql = null;
    }
    if (disposed) return;
    const currentDpr = window.devicePixelRatio || 1;
    activeMql = window.matchMedia(`(resolution: ${currentDpr}dppx)`);
    if (typeof activeMql.addEventListener === 'function') {
      activeMql.addEventListener('change', handleChange);
    } else if (typeof activeMql.addListener === 'function') {
      activeMql.addListener(handleChange);
    }
  }

  subscribe();

  return () => {
    disposed = true;
    if (activeMql) {
      if (typeof activeMql.removeEventListener === 'function') {
        activeMql.removeEventListener('change', handleChange);
      } else if (typeof activeMql.removeListener === 'function') {
        activeMql.removeListener(handleChange);
      }
      activeMql = null;
    }
  };
}

/**
 * Snapshot intact raw mesh arrays + metadata for cache persistence BEFORE stripping/disposing
 * duplicate normal/vertexColors references during GPU upload.
 *
 * @param {any} data
 * @param {string} activeFormat
 * @param {string} fileName
 */
export function buildIntactCachePayload(data, activeFormat, fileName) {
  const rawMeshes = Array.isArray(data?.meshes) ? data.meshes : [];
  const meshes = rawMeshes.map((m) => ({
    name: m.name || 'Body',
    position: m.position instanceof Float32Array ? m.position : (m.position ? new Float32Array(m.position) : new Float32Array(0)),
    normal: m.normal instanceof Float32Array ? m.normal : (m.normal ? new Float32Array(m.normal) : null),
    index: (m.index instanceof Uint32Array || m.index instanceof Uint16Array)
      ? m.index
      : (m.index ? new Uint32Array(m.index) : null),
    color: Array.isArray(m.color) ? m.color.slice() : null,
    colorSpace: m.colorSpace || 'srgb',
    opacity: typeof m.opacity === 'number' && Number.isFinite(m.opacity) ? m.opacity : 1.0,
    vertexColors: m.vertexColors instanceof Float32Array
      ? m.vertexColors
      : (m.vertexColors ? new Float32Array(m.vertexColors) : null),
    brepFaces: Array.isArray(m.brepFaces) ? m.brepFaces : [],
    edgeFeatures: Array.isArray(m.edgeFeatures) ? m.edgeFeatures : [],
    edgeIndices: (m.edgeIndices instanceof Uint32Array || m.edgeIndices instanceof Uint16Array)
      ? m.edgeIndices
      : (m.edgeIndices ? new Uint32Array(m.edgeIndices) : null),
    areaMm2: typeof m.areaMm2 === 'number' ? m.areaMm2 : null,
    volumeMm3: typeof m.volumeMm3 === 'number' ? m.volumeMm3 : null,
    isWatertight: m.isWatertight,
    isManifold: m.isManifold,
    isHidden: Boolean(m.isHidden)
  }));

  return {
    format: data.format || activeFormat,
    fileName: data.fileName || fileName,
    meshCount: data.meshCount || meshes.length,
    bufferSize: data.bufferSize || 0,
    assemblyTree: data.assemblyTree || null,
    meshes
  };
}

/**
 * Create the unified v4 Renderer Core orchestrating Three.js 0.187.0, SSAO, RealView,
 * CameraFraming, DisplayModes, SectionEngine, ExplodedView, ViewCube, MaterialsEngine,
 * ModelCacheAdapter, and WebView2 IPC.
 *
 * @param {{
 *   store?: typeof cadStore,
 *   renderer?: any,
 *   webview?: { postMessage: (msg: any) => void, addEventListener: (ev: string, fn: Function) => void, removeEventListener?: (ev: string, fn: Function) => void } | null,
 *   onLoadUrl?: (payload: { url: string, fileName: string, requestId: string | null, raw: any }) => void,
 *   onMultiBodyDrawerOpen?: (meshCount: number) => number | void,
 *   onAppVersion?: (version: string) => void,
 *   onFileSaved?: (payload: { fileName: string, format: string, requestId: string | null, raw: any }) => void
 * }} [options]
 */
export function createRendererCore(options = {}) {
  configureThreeGlobals();

  const store = options.store || cadStore;

  /** @type {THREE.Scene | null} */
  let scene = null;
  /** @type {THREE.WebGLRenderer | null} */
  let renderer = options.renderer || null;
  /** @type {THREE.PerspectiveCamera | THREE.OrthographicCamera | null} */
  let camera = null;
  /** @type {THREE.PerspectiveCamera | null} */
  let perspCamera = null;
  /** @type {THREE.OrthographicCamera | null} */
  let orthoCamera = null;
  /** @type {any} */
  let controls = null;

  /** @type {THREE.HemisphereLight | null} */
  let ambientLight = null;
  /** @type {THREE.DirectionalLight | null} */
  let keyLight = null;
  /** @type {THREE.DirectionalLight | null} */
  let fillLight = null;
  /** @type {THREE.DirectionalLight | null} */
  let rimLight = null;

  /** @type {THREE.GridHelper | null} */
  let gridHelper = null;
  /** @type {THREE.Mesh | null} */
  let contactShadowMesh = null;
  /** @type {THREE.ShadowMaterial | null} */
  let contactShadowMaterial = null;
  /** @type {THREE.Texture | null} */
  let studioEnvTexture = null;

  const modelGroup = new THREE.Group();
  const measureGroup = new THREE.Group();
  const explodeTrailsGroup = new THREE.Group();
  const sectionStencilGroup = new THREE.Group();
  sectionStencilGroup.name = 'sectionStencilGroup';
  sectionStencilGroup.userData = { isViewportHelper: true };
  const originAxesGroup = new THREE.Group();
  originAxesGroup.name = 'origin_axes_triad';
  originAxesGroup.userData = { isViewportHelper: true };
  originAxesGroup.renderOrder = 900;

  let gridVisible = store.get('gridVisible') !== undefined ? Boolean(store.get('gridVisible')) : true;
  let contactShadowVisible = store.get('contactShadowVisible') !== undefined ? Boolean(store.get('contactShadowVisible')) : true;
  let originAxesVisible = Boolean(store.get('originAxesVisible'));
  /** @type {EdgeStyle} */
  let currentEdgeStyle = normalizeEdgeStyle(store.get('edgeStyle'));
  originAxesGroup.visible = originAxesVisible;

  const upAxisController = createUpAxisController(store);
  const cursorRaycaster = new THREE.Raycaster();
  const _tmpColor = new THREE.Color();
  const _tmpSrgb = new THREE.Color();

  /** @type {any[]} */
  let modelBodies = [];
  /** @type {any[]} */
  let modelEdgeFeatures = [];
  let activeCadFormat = 'STEP';
  let activeFileName = '';
  /** @type {string | null} */
  let activeRequestId = null;

  // On-demand render scheduler state
  let renderDirtyFrames = 4;
  /** @type {number | null} */
  let animFrameId = null;
  const lastCameraPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  const lastCameraQuat = new THREE.Quaternion();
  const lastCameraUp = new THREE.Vector3(Infinity, Infinity, Infinity);
  let lastCameraZoom = -1;

  // Injected ModelCache adapter (optional until modelCache.js merges)
  /** @type {ModelCacheAdapter | null} */
  let modelCacheAdapter = null;

  // Single unified IPC router guard
  /** @type {Function | null} */
  let boundWebviewListener = null;
  /** @type {any} */
  let boundWebviewTarget = null;
  /** @type {(() => void) | null} */
  let stopDprWatcher = null;
  /** @type {Array<() => void>} */
  const unsubscribers = [];
  let storeListenersBound = false;

  /** @param {number} [frames=2] */
  function requestRender(frames = 2) {
    const count = typeof frames === 'number' && frames > 0 ? Math.ceil(frames) : 2;
    if (count > renderDirtyFrames) {
      renderDirtyFrames = count;
    }
  }

  function invalidateShadowMapAndRender(frames = 3) {
    if (renderer && renderer.shadowMap) {
      renderer.shadowMap.needsUpdate = true;
    }
    requestRender(frames);
  }

  function ensureStoreListeners() {
    if (storeListenersBound) return;
    storeListenersBound = true;
    unsubscribers.push(store.on('renderRequested', (p) => {
      if (p && p.updateShadows && renderer && renderer.shadowMap) {
        renderer.shadowMap.needsUpdate = true;
      }
      requestRender((p && p.frames) || 3);
    }));
    unsubscribers.push(store.on('visibilityChanged', () => invalidateShadowMapAndRender(3)));
    unsubscribers.push(store.on('ghostChanged', () => invalidateShadowMapAndRender(3)));
    unsubscribers.push(store.on('explodeChanged', () => {
      invalidateShadowMapAndRender(3);
      if (contactShadowMesh && !realViewEngine.isActive() && modelGroup.children.length > 0) {
        const baseSize = contactShadowMesh.userData && contactShadowMesh.userData.baseSize ? contactShadowMesh.userData.baseSize : 0;
        if (baseSize > 0) {
          const box = new THREE.Box3().setFromObject(modelGroup);
          if (!box.isEmpty()) {
            const frame = computeFloorFrameForBox(box, upAxisController.getPreset(), upAxisController.getCustomFloorPlane());
            const neededW = Math.max(frame.span * 2.0, baseSize);
            const scaleSpan = Math.max(1.0, neededW / baseSize);
            contactShadowMesh.position.copy(frame.position).addScaledVector(frame.normal, -0.01);
            contactShadowMesh.quaternion.copy(frame.quaternion);
            contactShadowMesh.scale.set(scaleSpan, 1, scaleSpan);
          }
        }
      }
    }));
    unsubscribers.push(store.on('upAxisChanged', () => {
      if (controls && typeof controls.setUpAxisVector === 'function') {
        controls.setUpAxisVector(upAxisController.getEffectiveUpVector());
      }
      syncFloorAndLightToUpAxis();
      viewCubeEngine.update();
      invalidateShadowMapAndRender(3);
    }));
    unsubscribers.push(store.on('displayModeChanged', (payload) => {
      const mode = (payload && (payload.value || payload.displayMode)) || displayModes.getDisplayMode();
      syncDisplayModeOverlays(mode);
    }));
    unsubscribers.push(store.on('change', (payload) => {
      if (!payload) return;
      const { key, value } = payload;
      if (key === 'orbitMode' && controls && typeof controls.setOrbitMode === 'function') {
        controls.setOrbitMode(value);
        requestRender(2);
      } else if (key === 'gridVisible' && Boolean(value) !== gridVisible) {
        setGridVisible(value);
      } else if (key === 'contactShadowVisible' && Boolean(value) !== contactShadowVisible) {
        setContactShadowVisible(value);
      } else if (key === 'originAxesVisible' && Boolean(value) !== originAxesVisible) {
        setOriginAxesVisible(value);
      } else if (key === 'edgeStyle' && normalizeEdgeStyle(value) !== currentEdgeStyle) {
        setEdgeStyle(value);
      }
    }));
  }

  /**
   * Inject ModelCache adapter so rendererCore never hard-imports modelCache.js before merge.
   * @param {ModelCacheAdapter | null} adapter
   */
  function setModelCacheAdapter(adapter) {
    if (!adapter) {
      modelCacheAdapter = null;
      return;
    }
    const anyAdapter = /** @type {any} */ (adapter);
    modelCacheAdapter = {
      saveModel: typeof adapter.saveModel === 'function'
        ? adapter.saveModel
        : (typeof anyAdapter.saveCachedModel === 'function' ? anyAdapter.saveCachedModel : undefined),
      loadModel: typeof adapter.loadModel === 'function'
        ? adapter.loadModel
        : (typeof anyAdapter.getCachedModel === 'function' ? anyAdapter.getCachedModel : undefined),
      generateCacheKey: typeof adapter.generateCacheKey === 'function'
        ? adapter.generateCacheKey
        : (typeof anyAdapter.computeCacheKey === 'function' ? anyAdapter.computeCacheKey : undefined)
    };
  }

  const SOURCE_UNIT_FACTORS = Object.freeze({ mm: 1, cm: 10, m: 1000, in: 25.4 });
  /** @type {'mm'|'cm'|'m'|'in'} */
  let currentSourceUnitScale = 'mm';
  /** @type {{ volumeMm3: number, areaMm2: number, bbox: { x: number, y: number, z: number }, triangles: number } | null} */
  let rawModelPhysicalProps = null;

  // Sub-engines
  const materialPipeline = createMaterialPipeline({
    store,
    getBodies: () => modelBodies,
    requestRender
  });
  const materialsEngine = createMaterialsEngine({ store, requestRender, materialPipeline });

  const referenceGeometryEngine = createReferenceGeometryEngine({
    store,
    getModelGroup: () => modelGroup,
    requestRender
  });

  const sectionEngine = createSectionEngine({
    store,
    getRenderer: () => renderer,
    getCamera: () => camera,
    getControls: () => controls,
    getModelGroup: () => modelGroup,
    getModelBodies: () => modelBodies,
    getSectionStencilGroup: () => sectionStencilGroup,
    getMaterialPipeline: () => materialPipeline,
    requestRender
  });

  const ssaoPipeline = createSsaoPipeline({
    store,
    getActiveSectionPlanes: () => sectionEngine.getActiveSectionPlanes(),
    requestRender
  });

  const realViewEngine = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    getModelBodies: () => modelBodies,
    getUpAxisController: () => upAxisController,
    getLights: () => ({ ambientLight, keyLight, fillLight, rimLight }),
    getGridHelper: () => gridHelper,
    getContactShadowMesh: () => contactShadowMesh,
    getStudioEnvTexture: () => studioEnvTexture,
    getDisplayMode: () => displayModes.getDisplayMode(),
    getMaterialPipeline: () => materialPipeline,
    onSsaoEvaluate: () => {
      const props = store.get('modelPhysicalProps');
      ssaoPipeline.evaluateAutoSsao(props ? props.triangles || 0 : 0, realViewEngine.isActive());
    },
    onRealViewToggled: () => {
      setEdgeStyle(currentEdgeStyle);
    },
    requestRender
  });

  const displayModes = createDisplayModes({
    store,
    getModelBodies: () => modelBodies,
    getActiveSectionPlanes: () => sectionEngine.getActiveSectionPlanes(),
    getGridHelper: () => gridHelper,
    getContactShadowMesh: () => contactShadowMesh,
    getRenderer: () => renderer,
    getMaterialPipeline: () => materialPipeline,
    isRealViewActive: () => realViewEngine.isActive(),
    onRealViewDisplayModeSync: (mode) => {
      if (!scene) return;
      const isLight = store.get('theme') === 'light';
      const isHlr = mode === 'hlr';
      const rvFloorNames = ['realview_floor_disc', 'realview_ground_shadow_plane', 'realview_floor_reflector', 'realview_baked_contact_ao'];
      for (const nm of rvFloorNames) {
        const obj = scene.getObjectByName(nm);
        if (obj) obj.visible = realViewEngine.isActive() && !isHlr;
      }
      if (isHlr) {
        scene.background = new THREE.Color(isLight ? 0xf8fafc : 0x111317);
      } else if (realViewEngine.isActive()) {
        if (typeof realViewEngine.updateThemeLighting === 'function') {
          realViewEngine.updateThemeLighting(isLight);
        }
      } else {
        scene.background = new THREE.Color(isLight ? 0xf1f4f9 : 0x111317);
      }
    },
    requestRender
  });

  /**
   * Re-apply v4.5 edge style and grid/shadow visibility after display mode changes
   * (including idempotent setDisplayMode calls).
   * @param {string} mode
   */
  function syncDisplayModeOverlays(mode) {
    if (mode !== 'hlr') {
      setEdgeStyle(currentEdgeStyle);
    }
    if (gridHelper) {
      gridHelper.visible = gridVisible && !realViewEngine.isActive() && mode !== 'hlr';
    }
    if (contactShadowMesh && !realViewEngine.isActive()) {
      contactShadowMesh.visible = contactShadowVisible && mode !== 'hlr';
    }
  }

  const origSetDisplayMode = displayModes.setDisplayMode;
  displayModes.setDisplayMode = (mode, override) => {
    const appliedMode = origSetDisplayMode(mode, override);
    syncDisplayModeOverlays(appliedMode);
    return appliedMode;
  };

  const cameraFraming = createCameraFraming({
    getCamera: () => camera,
    setCamera: (cam) => {
      camera = cam;
      store.set('camera', cam, { silent: true });
    },
    getPerspCamera: () => perspCamera,
    setPerspCamera: (cam) => { perspCamera = cam; },
    getOrthoCamera: () => orthoCamera,
    setOrthoCamera: (cam) => { orthoCamera = cam; },
    getControls: () => controls,
    getModelGroup: () => modelGroup,
    getRenderer: () => renderer,
    getUpAxisController: () => upAxisController,
    store,
    requestRender,
    onAutoFit: (box) => {
      sectionEngine.setSectionBox(box);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1);
      ssaoPipeline.setModelRadius(maxDim * 0.5);
      syncFloorAndLightToUpAxis(box);
    },
    onViewCubeUpdate: () => viewCubeEngine.update()
  });

  const explodedView = createExplodedView({
    store,
    getModelBodies: () => modelBodies,
    getCamera: () => camera,
    getControls: () => controls,
    getRenderer: () => renderer,
    getTrailsGroup: () => explodeTrailsGroup,
    computeSafeCameraDistance: (box, padding) => cameraFraming.computeSafeCameraDistance(box, padding),
    requestRender
  });

  const viewCubeEngine = createViewCubeEngine({
    store,
    getCamera: () => camera,
    getControls: () => controls,
    getModelGroup: () => modelGroup,
    getUpAxisController: () => upAxisController,
    computeSafeCameraDistance: (box, padding) => cameraFraming.computeSafeCameraDistance(box, padding),
    tweenCamera: (pos, target, up, dur) => cameraFraming.tweenCamera(pos, target, up, dur),
    toggleProjectionMode: () => cameraFraming.toggleProjectionMode()
  });

  /**
   * Compute sRGB perceptual luminance [0..1] for a body under THREE.ColorManagement.
   * @param {any} body
   */
  function computeBodyLuminance(body) {
    _tmpColor.setHex(0xb8c0cc);
    if (body) {
      if (body.customColor) {
        _tmpColor.copy(resolveThreeColor(body.customColor));
      } else if (body.material && !body.material.vertexColors && body.material.color) {
        _tmpColor.copy(body.material.color);
      } else if (body.mesh?.geometry?.attributes?.color) {
        const colAttr = body.mesh.geometry.attributes.color;
        const count = colAttr.count;
        if (count > 0) {
          const step = Math.max(1, Math.floor(count / 64));
          let r = 0;
          let g = 0;
          let b = 0;
          let samples = 0;
          for (let i = 0; i < count; i += step) {
            r += colAttr.getX(i);
            g += colAttr.getY(i);
            b += colAttr.getZ(i);
            samples++;
          }
          if (samples > 0) {
            _tmpColor.setRGB(r / samples, g / samples, b / samples);
          }
        }
      } else if (body.originalColor) {
        _tmpColor.copy(body.originalColor);
      }
    }
    _tmpColor.getRGB(_tmpSrgb, THREE.SRGBColorSpace);
    return 0.2126 * _tmpSrgb.r + 0.7152 * _tmpSrgb.g + 0.0722 * _tmpSrgb.b;
  }

  function rebuildOriginAxes(axisLength = 25) {
    while (originAxesGroup.children.length > 0) {
      const obj = /** @type {THREE.Line} */ (originAxesGroup.children[0]);
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
      originAxesGroup.remove(obj);
    }
    const len = Math.max(Number(axisLength) || 25, 1);
    const specs = [
      { axis: 'X', dir: [len, 0, 0], color: 0xef4444 },
      { axis: 'Y', dir: [0, len, 0], color: 0x22c55e },
      { axis: 'Z', dir: [0, 0, len], color: 0x3b82f6 }
    ];
    for (const s of specs) {
      const geom = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(s.dir[0], s.dir[1], s.dir[2])
      ]);
      const mat = new THREE.LineBasicMaterial({
        color: s.color,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false
      });
      const line = new THREE.Line(geom, mat);
      line.name = 'origin_axis_' + s.axis;
      line.renderOrder = 900;
      line.userData = { axis: s.axis, isViewportHelper: true };
      originAxesGroup.add(line);
    }
    originAxesGroup.visible = originAxesVisible;
  }

  /** @param {boolean} visible */
  function setGridVisible(visible) {
    gridVisible = Boolean(visible);
    store.set('gridVisible', gridVisible, { silent: true });
    if (gridHelper) {
      gridHelper.visible = gridVisible && !realViewEngine.isActive() && displayModes.getDisplayMode() !== 'hlr';
    }
    requestRender(2);
    return gridVisible;
  }

  /** @param {boolean} visible */
  function setContactShadowVisible(visible) {
    contactShadowVisible = Boolean(visible);
    store.set('contactShadowVisible', contactShadowVisible, { silent: true });
    if (contactShadowMesh) {
      contactShadowMesh.visible = contactShadowVisible && !realViewEngine.isActive() && displayModes.getDisplayMode() !== 'hlr';
    }
    requestRender(2);
    return contactShadowVisible;
  }

  /** @param {boolean} visible */
  function setOriginAxesVisible(visible) {
    originAxesVisible = Boolean(visible);
    store.set('originAxesVisible', originAxesVisible, { silent: true });
    if (originAxesGroup.children.length === 0) {
      let maxDim = 25;
      if (modelGroup.children.length > 0) {
        const box = new THREE.Box3().setFromObject(modelGroup);
        if (!box.isEmpty()) {
          const sz = box.getSize(new THREE.Vector3());
          maxDim = Math.max(sz.x, sz.y, sz.z, 1);
        }
      }
      rebuildOriginAxes(Math.max(maxDim * 0.45, 10));
    }
    originAxesGroup.visible = originAxesVisible;
    requestRender(2);
    return originAxesVisible;
  }

  /**
   * Set CAD edge appearance style ('auto' | 'dark' | 'light' | 'subtle').
   * In 'auto', inspects per-body sRGB luminance and picks light edges (0xdbeafe) on dark parts
   * and crisp slate (0x0f172a) on light/metallic parts.
   * @param {string} style
   */
  function setEdgeStyle(style) {
    const nextStyle = normalizeEdgeStyle(style);
    currentEdgeStyle = nextStyle;
    store.set('edgeStyle', nextStyle, { silent: true });

    const isHlr = displayModes.getDisplayMode() === 'hlr';
    for (const b of modelBodies) {
      if (!b || !b.edgesMat) continue;
      if (isHlr) continue;

      if (nextStyle === 'dark') {
        b.edgesMat.color.setHex(0x0f172a);
        b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.85;
      } else if (nextStyle === 'light') {
        b.edgesMat.color.setHex(0xdbeafe);
        b.edgesMat.opacity = b.isGhosted ? 0.45 : 0.90;
      } else if (nextStyle === 'subtle') {
        const lum = computeBodyLuminance(b);
        b.edgesMat.color.setHex(lum < 0.24 ? 0x94a3b8 : 0x334155);
        b.edgesMat.opacity = b.isGhosted ? 0.25 : 0.40;
      } else {
        const lum = computeBodyLuminance(b);
        b.edgesMat.color.setHex(lum < 0.24 ? 0xdbeafe : 0x0f172a);
        const rvSoft = Boolean(realViewEngine && realViewEngine.isActive());
        b.edgesMat.opacity = b.isGhosted ? (rvSoft ? 0.25 : 0.45) : (rvSoft ? 0.40 : 0.85);
      }
      b.edgesMat.needsUpdate = true;
    }
    requestRender(2);
    return currentEdgeStyle;
  }

  /**
   * Align GridHelper, contact shadow mesh, RealView floor, and directional keyLight
   * to the active Up-Axis Frame without mutating raw model vertex buffers.
   * @param {THREE.Box3} [boxOverride]
   */
  function syncFloorAndLightToUpAxis(boxOverride) {
    if (!modelGroup || modelGroup.children.length === 0) return;
    const box = boxOverride || new THREE.Box3().setFromObject(modelGroup);
    if (!box || box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const frame = computeFloorFrameForBox(box, upAxisController.getPreset(), upAxisController.getCustomFloorPlane());

    if (scene) {
      if (gridHelper) {
        scene.remove(gridHelper);
        if (gridHelper.geometry) gridHelper.geometry.dispose();
        if (gridHelper.material && !Array.isArray(gridHelper.material)) gridHelper.material.dispose();
      }
      const gridSize = Math.max(frame.span * 2.5, maxDim * 2.5, 20);
      const isLight = store.get('theme') === 'light';
      gridHelper = new THREE.GridHelper(
        gridSize,
        20,
        isLight ? 0x94a3b8 : 0x2d3340,
        isLight ? 0xcbd5e1 : 0x1f232c
      );
      gridHelper.position.copy(frame.position).addScaledVector(frame.normal, -0.02);
      gridHelper.quaternion.copy(frame.quaternion);
      gridHelper.userData = { ...(gridHelper.userData || {}), isViewportHelper: true };
      gridHelper.visible = gridVisible && !realViewEngine.isActive() && displayModes.getDisplayMode() !== 'hlr';
      scene.add(gridHelper);
    }

    if (!realViewEngine.isActive()) {
      updateGroundContactShadow(box, center, size, frame);
    }

    updateKeyLightShadowFrustum(keyLight, box);
    if (keyLight) {
      const shadowDistance = Math.max(maxDim * 2.5, 10.0);
      const localLightDir = new THREE.Vector3(1.2, 2.0, 1.5).normalize().applyQuaternion(frame.quaternion);
      keyLight.position.copy(center).addScaledVector(localLightDir, shadowDistance);
      keyLight.target.position.copy(center);
      keyLight.shadow.camera.updateProjectionMatrix();
    }

    rebuildOriginAxes(Math.max(maxDim * 0.45, 10));
    if (renderer && renderer.shadowMap) renderer.shadowMap.needsUpdate = true;
  }

  /**
   * @param {THREE.Box3} box
   * @param {THREE.Vector3} center
   * @param {THREE.Vector3} size
   * @param {{ position: THREE.Vector3, quaternion: THREE.Quaternion, normal: THREE.Vector3, span: number }} [frameOverride]
   */
  function updateGroundContactShadow(box, center, size, frameOverride) {
    if (!scene || !box || box.isEmpty()) return;
    if (!contactShadowMaterial) {
      contactShadowMaterial = new THREE.ShadowMaterial({
        opacity: store.get('theme') === 'light' ? 0.22 : 0.30,
        transparent: true,
        depthWrite: false
      });
    }
    if (contactShadowMesh) {
      scene.remove(contactShadowMesh);
      if (contactShadowMesh.geometry) contactShadowMesh.geometry.dispose();
    }
    const frame = frameOverride || computeFloorFrameForBox(box, upAxisController.getPreset(), upAxisController.getCustomFloorPlane());
    const shadowW = Math.max(frame.span * 2.0, 20);
    const geom = new THREE.PlaneGeometry(shadowW, shadowW);
    geom.rotateX(-Math.PI / 2);
    contactShadowMesh = new THREE.Mesh(geom, contactShadowMaterial);
    contactShadowMesh.position.copy(frame.position).addScaledVector(frame.normal, -0.01);
    contactShadowMesh.quaternion.copy(frame.quaternion);
    contactShadowMesh.receiveShadow = true;
    contactShadowMesh.name = 'ground_contact_shadow';
    contactShadowMesh.userData = { baseSize: shadowW, isViewportHelper: true };
    contactShadowMesh.visible = contactShadowVisible && !realViewEngine.isActive() && displayModes.getDisplayMode() !== 'hlr';
    scene.add(contactShadowMesh);
  }

  // =============================================================
  // Unified WebView2 IPC Router (Single Listener, RequestId Echo)
  // =============================================================
  function getWebviewTarget() {
    if (options.webview !== undefined) return options.webview;
    if (typeof window !== 'undefined' && /** @type {any} */ (window).chrome && /** @type {any} */ (window).chrome.webview) {
      return /** @type {any} */ (window).chrome.webview;
    }
    return null;
  }

  /** @param {Record<string, any>} msg */
  function notifyHost(msg) {
    const wv = getWebviewTarget();
    if (!wv || typeof wv.postMessage !== 'function') return false;
    wv.postMessage(msg);
    return true;
  }

  /**
   * Emit MODEL_READY echoing the active RequestId.
   * @param {{ meshCount: number, triangles: number, elapsedMs: number, requestId?: string | null }} info
   */
  function emitModelReady(info) {
    const reqId = info.requestId !== undefined ? info.requestId : activeRequestId;
    const payload = {
      type: 'MODEL_READY',
      action: 'LOADED',
      meshCount: info.meshCount,
      triangles: info.triangles,
      elapsedMs: info.elapsedMs
    };
    if (reqId) /** @type {any} */ (payload).requestId = reqId;
    return notifyHost(payload);
  }

  /**
   * Emit LOAD_ERROR echoing the active RequestId.
   * @param {string} message
   * @param {string | null} [requestId]
   */
  function emitLoadError(message, requestId) {
    const reqId = requestId !== undefined ? requestId : activeRequestId;
    const payload = {
      type: 'LOAD_ERROR',
      action: 'ERROR',
      message: String(message || 'Unknown error')
    };
    if (reqId) /** @type {any} */ (payload).requestId = reqId;
    return notifyHost(payload);
  }

  /**
   * Unified inbound IPC message router (handles LOAD_URL, SET_THEME, HOST_LAYOUT, RESET_SCENE, etc.).
   * @param {any} msg
   */
  function handleHostMessage(msg) {
    if (!msg || typeof msg !== 'object') return false;
    const cmd = String(msg.type || msg.action || '').toUpperCase();
    const payload = (msg.payload && typeof msg.payload === 'object') ? msg.payload : msg;
    const inboundReqId = msg.requestId || payload.requestId || payload.tokenId || null;

    if (cmd === 'LOAD_URL') {
      const targetUrl = payload.url || msg.url;
      const targetFileName = payload.fileName || msg.fileName || '';
      activeRequestId = inboundReqId ? String(inboundReqId) : null;
      if (!targetUrl) {
        emitLoadError('Invalid LOAD_URL payload: missing url', activeRequestId);
        return true;
      }
      if (options.onLoadUrl) {
        options.onLoadUrl({ url: targetUrl, fileName: targetFileName, requestId: activeRequestId, raw: msg });
      }
      return true;
    }

    if (cmd === 'SET_THEME') {
      const nextTheme = String(payload.theme || msg.theme || 'dark').toLowerCase() === 'light' ? 'light' : 'dark';
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.setAttribute('data-theme', nextTheme);
      }
      store.set('theme', nextTheme);
      requestRender(3);
      return true;
    }

    if (cmd === 'HOST_LAYOUT') {
      const w = Number(payload.width) || (typeof window !== 'undefined' ? window.innerWidth : 1280);
      const h = Number(payload.height) || (typeof window !== 'undefined' ? window.innerHeight : 800);
      const dpi = Number(payload.dpiScale) || (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1;
      if (renderer) {
        renderer.setPixelRatio(Math.min(Math.max(dpi, 1), 2.0));
        renderer.setSize(Math.max(1, w), Math.max(1, h));
        ssaoPipeline.resize(w * renderer.getPixelRatio(), h * renderer.getPixelRatio());
      }
      cameraFraming.handleResize(w, h);
      requestRender(3);
      return true;
    }

    if (cmd === 'RESET_SCENE' || cmd === 'CANCEL' || cmd === 'DISPOSE') {
      activeRequestId = null;
      clearModel();
      store.resetForNewModel();
      requestRender(2);
      return true;
    }

    if (cmd === 'APP_VERSION') {
      const ver = String(payload.version || msg.version || '');
      if (ver && options.onAppVersion) options.onAppVersion(ver);
      return true;
    }

    if (cmd === 'FILE_SAVED') {
      const fileName = String(payload.fileName || msg.fileName || '').trim();
      const format = String(payload.format || msg.format || '').trim();
      if (typeof options.onFileSaved === 'function') {
        options.onFileSaved({
          fileName,
          format,
          requestId: inboundReqId ? String(inboundReqId) : null,
          raw: msg
        });
      }
      return true;
    }

    if (cmd === 'RESET_VIEW') {
      cameraFraming.fitView();
      return true;
    }

    if (cmd === 'TOGGLE_WIREFRAME') {
      const next = displayModes.getDisplayMode() === 'wireframe' ? 'shaded_edges' : 'wireframe';
      displayModes.setDisplayMode(next);
      return true;
    }

    return false;
  }

  /**
   * Attach a SINGLE unified chrome.webview 'message' listener (idempotent — zero duplicates!).
   */
  function attachIpcRouter() {
    const wv = getWebviewTarget();
    if (!wv || typeof wv.addEventListener !== 'function') return false;
    if (boundWebviewListener && boundWebviewTarget === wv) {
      return true; // Already attached, never duplicate
    }
    detachIpcRouter();
    boundWebviewListener = (e) => handleHostMessage(e && e.data !== undefined ? e.data : e);
    boundWebviewTarget = wv;
    wv.addEventListener('message', boundWebviewListener);
    return true;
  }

  function detachIpcRouter() {
    if (boundWebviewListener && boundWebviewTarget && typeof boundWebviewTarget.removeEventListener === 'function') {
      boundWebviewTarget.removeEventListener('message', boundWebviewListener);
    }
    boundWebviewListener = null;
    boundWebviewTarget = null;
  }

  // =============================================================
  // Model Ingestion (Save Intact Raw Arrays to Cache BEFORE Stripping!)
  // =============================================================
  /**
   * Ingest tessellated geometry from ANY format (STEP, STL, SolidWorks, Mesh).
   * 1. Saves intact raw { normal, vertexColors } arrays + metadata to modelCacheAdapter BEFORE stripping.
   * 2. Builds Three.js BufferGeometry + Mesh objects with BVH bounds tree support.
   * 3. Opens multi-body drawer (if >1 body) BEFORE autoFitCamera() so models never start tucked under drawer.
   * 4. Emits MODEL_READY echoing activeRequestId.
   *
   * @param {any} data
   * @param {{ cacheKey?: string, buffer?: ArrayBuffer | Uint8Array | null, requestId?: string | null, stripRawAttributes?: boolean }} [ingestOpts]
   */
  function ingestTessellatedModel(data, ingestOpts = {}) {
    if (!data) return null;

    if (ingestOpts.requestId !== undefined) {
      activeRequestId = ingestOpts.requestId;
    }
    if (data.fileName) activeFileName = data.fileName;
    activeCadFormat = data.format || detectCadFormat(activeFileName);

    const stripRaw = ingestOpts.stripRawAttributes !== false;

    // STEP 1: Save INTACT raw { normal, vertexColors } arrays + metadata to cache BEFORE stripping!
    if (!data.isCached && modelCacheAdapter && typeof modelCacheAdapter.saveModel === 'function' && Array.isArray(data.meshes) && data.meshes.length > 0) {
      const key = ingestOpts.cacheKey
        || data.cacheKey
        || data._cacheKey
        || (typeof modelCacheAdapter.generateCacheKey === 'function'
            ? modelCacheAdapter.generateCacheKey(activeFileName || 'model', ingestOpts.buffer || null)
            : `${activeFileName || 'model'}_${data.bufferSize || 0}_v4`);
      const intactPayload = buildIntactCachePayload(data, activeCadFormat, activeFileName);
      try {
        modelCacheAdapter.saveModel(key, intactPayload, {
          format: intactPayload.format,
          fileName: intactPayload.fileName,
          bufferSize: intactPayload.bufferSize
        });
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[RendererCore] ModelCache save skipped:', err && err.message ? err.message : err);
        }
      }
    }

    clearModel();

    if (!Array.isArray(data.meshes) || data.meshes.length === 0) {
      emitModelReady({ meshCount: 0, triangles: 0, elapsedMs: data.elapsedMs || 0 });
      return { meshCount: 0, triangles: 0, bodies: [] };
    }

    let totalTriangles = 0;
    let totalAreaMm2 = 0;
    let totalVolMm3 = 0;
    const activeClips = sectionEngine.getActiveSectionPlanes();

    for (let i = 0; i < data.meshes.length; i++) {
      const m = data.meshes[i];
      let geometry = new THREE.BufferGeometry();

      const posTyped = m.position instanceof Float32Array ? m.position : new Float32Array(m.position || []);
      geometry.setAttribute('position', new THREE.BufferAttribute(posTyped, 3));
      const origPosAttr = geometry.attributes.position;

      if (m.normal) {
        const normTyped = m.normal instanceof Float32Array ? m.normal : new Float32Array(m.normal);
        geometry.setAttribute('normal', new THREE.BufferAttribute(normTyped, 3));
        if (stripRaw) m.normal = null;
      } else {
        geometry.computeVertexNormals();
      }

      let numTris = 0;
      if (m.index) {
        const idxTyped = (m.index instanceof Uint32Array || m.index instanceof Uint16Array)
          ? m.index
          : new Uint32Array(m.index);
        geometry.setIndex(new THREE.BufferAttribute(idxTyped, 1));
        numTris = idxTyped.length / 3;
      } else {
        numTris = posTyped.length / 9;
      }
      totalTriangles += numTris;

      const areaMm2 = typeof m.areaMm2 === 'number' && Number.isFinite(m.areaMm2) ? m.areaMm2 : 0;
      const volMm3 = typeof m.volumeMm3 === 'number' && Number.isFinite(m.volumeMm3) ? Math.abs(m.volumeMm3) : 0;
      totalAreaMm2 += areaMm2;
      totalVolMm3 += volMm3;

      const meshColor = m.color ? resolveThreeColor(m.color) : new THREE.Color(0xb8c0cc);
      let hasOriginalFaceColors = false;

      if (m.vertexColors && m.vertexColors.length >= geometry.attributes.position.count * 3) {
        const vcRaw = m.vertexColors instanceof Float32Array ? m.vertexColors : new Float32Array(m.vertexColors);
        const vcTyped = new Float32Array(vcRaw.length);
        if (m.colorSpace === 'linear') {
          vcTyped.set(vcRaw);
        } else {
          const tmpColor = new THREE.Color();
          for (let k = 0; k + 2 < vcRaw.length; k += 3) {
            tmpColor.setRGB(vcRaw[k], vcRaw[k + 1], vcRaw[k + 2], THREE.SRGBColorSpace);
            vcTyped[k] = tmpColor.r;
            vcTyped[k + 1] = tmpColor.g;
            vcTyped[k + 2] = tmpColor.b;
          }
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(vcTyped, 3));
        if (stripRaw) m.vertexColors = null;
        hasOriginalFaceColors = true;
      } else if (
        Array.isArray(m.brepFaces) &&
        m.brepFaces.some((bf) => bf && Array.isArray(bf.color) && bf.color.length >= 3)
      ) {
        if (geometry.index) {
          const nonIndexed = geometry.toNonIndexed();
          if (!nonIndexed.attributes.normal) {
            nonIndexed.computeVertexNormals();
          }
          geometry.dispose();
          geometry = nonIndexed;
        }
        const posCount = geometry.attributes.position.count;
        const vc = new Float32Array(posCount * 3);
        for (let v = 0; v < posCount; v++) {
          const off = v * 3;
          vc[off] = meshColor.r;
          vc[off + 1] = meshColor.g;
          vc[off + 2] = meshColor.b;
        }
        const maxTri = Math.floor(posCount / 3);
        for (let fi = 0; fi < m.brepFaces.length; fi++) {
          const bf = m.brepFaces[fi];
          if (!bf || !Array.isArray(bf.color) || bf.color.length < 3) continue;
          const fc = resolveThreeColor(bf.color);
          if (Array.isArray(bf.triangles)) {
            for (let ti = 0; ti < bf.triangles.length; ti++) {
              const t = bf.triangles[ti];
              if (typeof t !== 'number' || t < 0 || t >= maxTri) continue;
              const base = t * 9;
              vc[base] = fc.r; vc[base + 1] = fc.g; vc[base + 2] = fc.b;
              vc[base + 3] = fc.r; vc[base + 4] = fc.g; vc[base + 5] = fc.b;
              vc[base + 6] = fc.r; vc[base + 7] = fc.g; vc[base + 8] = fc.b;
            }
          } else if (typeof bf.first === 'number' && typeof bf.last === 'number') {
            const startT = Math.max(0, Math.floor(bf.first));
            const endT = Math.min(maxTri - 1, Math.floor(bf.last));
            for (let t = startT; t <= endT; t++) {
              const base = t * 9;
              vc[base] = fc.r; vc[base + 1] = fc.g; vc[base + 2] = fc.b;
              vc[base + 3] = fc.r; vc[base + 4] = fc.g; vc[base + 5] = fc.b;
              vc[base + 6] = fc.r; vc[base + 7] = fc.g; vc[base + 8] = fc.b;
            }
          }
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(vc, 3));
        hasOriginalFaceColors = true;
      }

      const hasOpticalTransparency = typeof m.opacity === 'number' && Number.isFinite(m.opacity) && m.opacity < 0.999;
      const materialOpacity = hasOpticalTransparency ? Math.max(0.05, m.opacity) : 1.0;

      const material = new THREE.MeshStandardMaterial({
        color: hasOriginalFaceColors ? new THREE.Color(0xffffff) : meshColor,
        vertexColors: hasOriginalFaceColors,
        metalness: realViewEngine.isActive() ? 0.65 : 0.35,
        roughness: realViewEngine.isActive() ? 0.18 : 0.34,
        envMapIntensity: realViewEngine.isActive() ? 2.5 : 1.0,
        side: THREE.DoubleSide,
        wireframe: displayModes.isWireframeActive(),
        transparent: hasOpticalTransparency,
        opacity: materialOpacity,
        depthWrite: hasOpticalTransparency ? materialOpacity > 0.85 : true,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        clippingPlanes: activeClips
      });

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = m.name || `Body_${i + 1}`;
      if (m.isHidden) mesh.visible = false;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = {
        bodyId: i,
        name: mesh.name,
        originalColor: meshColor.clone(),
        originalOpacity: materialOpacity,
        originalTransparent: hasOpticalTransparency,
        brepFaces: Array.isArray(m.brepFaces) ? m.brepFaces : [],
        hasOriginalFaceColors,
        isGhosted: false,
        isHidden: Boolean(m.isHidden),
        volumeMm3: volMm3,
        areaMm2
      };

      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.85,
        depthTest: true,
        depthWrite: false,
        clippingPlanes: activeClips
      });
      let edgeLines = null;
      if (m.edgeIndices && m.edgeIndices.length > 0) {
        const edgesGeom = new THREE.BufferGeometry();
        edgesGeom.setAttribute('position', origPosAttr);
        const edgeIdxTyped = (m.edgeIndices instanceof Uint32Array || m.edgeIndices instanceof Uint16Array)
          ? m.edgeIndices
          : new Uint32Array(m.edgeIndices);
        edgesGeom.setIndex(new THREE.BufferAttribute(edgeIdxTyped, 1));
        edgeLines = new THREE.LineSegments(edgesGeom, edgesMat);
      } else {
        edgeLines = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 28), edgesMat);
      }
      edgeLines.name = 'solidworks_edges';
      edgeLines.visible = displayModes.isEdgesActive() && !displayModes.isWireframeActive();
      mesh.add(edgeLines);
      mesh.userData.edgeLines = edgeLines;

      modelGroup.add(mesh);

      const bodyEntry = {
        id: i,
        name: mesh.name,
        mesh,
        edgeMesh: edgeLines,
        data: m,
        isGhosted: false,
        isHidden: Boolean(m.isHidden),
        material,
        edgesMat,
        originalColor: meshColor.clone(),
        customColor: null,
        materialPreset: null,
        materialDensity: null
      };
      modelBodies.push(bodyEntry);
      materialPipeline.registerBody(bodyEntry);

      if (Array.isArray(m.edgeFeatures)) {
        for (const ef of m.edgeFeatures) {
          if (ef) modelEdgeFeatures.push({ ...ef, mesh, bodyId: i, bodyIndex: i });
        }
      }
    }

    store.patch({ modelBodies, measureGroup, modelEdgeFeatures }, { silent: true });

    const box = new THREE.Box3().setFromObject(modelGroup);
    const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
    rawModelPhysicalProps = {
      volumeMm3: totalVolMm3,
      areaMm2: totalAreaMm2,
      bbox: { x: size.x, y: size.y, z: size.z },
      triangles: totalTriangles
    };
    currentSourceUnitScale = 'mm';
    store.set('sourceUnitScale', 'mm', { silent: true });
    store.set('modelPhysicalProps', { ...rawModelPhysicalProps, bbox: { ...rawModelPhysicalProps.bbox } }, { silent: true });

    let totalBrepFaces = 0;
    let analyticFaceCount = 0;
    let hasTextures = false;
    let openEdgeCount = 0;
    let invertedNormalEdges = 0;
    let allWatertight = true;
    for (const b of modelBodies) {
      const bm = b && b.data ? b.data : {};
      if (Array.isArray(bm.brepFaces)) {
        totalBrepFaces += bm.brepFaces.length;
        for (const bf of bm.brepFaces) {
          if (bf && (bf.surfaceType === 'cylinder' || bf.surfaceType === 'sphere' || bf.surfaceType === 'cone')) {
            analyticFaceCount++;
          }
        }
      }
      if (bm.isWatertight === false) allWatertight = false;
      if (typeof bm.openEdgeCount === 'number') openEdgeCount += bm.openEdgeCount;
      if (typeof bm.inconsistentOrientationEdgeCount === 'number') invertedNormalEdges += bm.inconsistentOrientationEdgeCount;
      if (b && b.material && (b.material.map || b.material.normalMap || b.material.roughnessMap)) hasTextures = true;
    }
    const swMeta = data.swMetadata || store.get('swMetadata') || null;
    const stepMeta = data.stepMetadata || store.get('stepHeaderMetadata') || null;
    const formatProfile = buildFormatProfile({
      format: activeCadFormat,
      bodyCount: modelBodies.length,
      hasBrepFaces: totalBrepFaces > 0,
      analyticFaceCount,
      hasSwFeatures: Array.isArray(data.featureTree) && data.featureTree.length > 0,
      hasSwMetadata: Boolean(swMeta),
      hasSwSavedMass: Boolean(swMeta && (swMeta.massGrams > 0 || swMeta.mass > 0)),
      hasSwConfigs: Array.isArray(data.configurations) && data.configurations.length > 0,
      missingSwPartsCount: Array.isArray(data.missingParts) ? data.missingParts.length : 0,
      isWatertight: allWatertight,
      openEdgeCount,
      invertedNormalEdges,
      hasTextures,
      hasStepHeaderMeta: Boolean(stepMeta)
    });
    store.set('formatProfile', formatProfile, { silent: true });

    ssaoPipeline.evaluateAutoSsao(totalTriangles, realViewEngine.isActive());
    if (realViewEngine.isActive() && typeof realViewEngine.refreshModelMaterials === 'function') {
      realViewEngine.refreshModelMaterials();
    }

    // Auto-detect optimal up-axis (strictly read-only; never mutates raw CAD vertex coordinates)
    upAxisController.applyAutoForModel(activeCadFormat, modelBodies, data);
    if (controls && typeof controls.setUpAxisVector === 'function') {
      controls.setUpAxisVector(upAxisController.getEffectiveUpVector());
    }
    setEdgeStyle(currentEdgeStyle);

    // Respect saved defaultCameraMode preference instead of forcibly snapping to ortho
    const preferredCam = store.get('defaultCameraMode') === 'persp' ? 'persp' : 'ortho';
    if (camera) {
      const isOrthoNow = Boolean(/** @type {any} */ (camera).isOrthographicCamera);
      if (preferredCam === 'ortho' && !isOrthoNow) {
        cameraFraming.setProjectionMode('ortho');
      } else if (preferredCam === 'persp' && isOrthoNow) {
        cameraFraming.setProjectionMode('persp');
      }
    }

    // STEP 2: Sequence multi-body drawer auto-open BEFORE autoFitCamera() so models never start tucked under the drawer!
    const meshCount = data.meshCount || data.meshes.length;
    let drawerInsetPx = 0;
    if (meshCount > 1 && typeof options.onMultiBodyDrawerOpen === 'function') {
      const returnedInset = options.onMultiBodyDrawerOpen(meshCount);
      if (typeof returnedInset === 'number' && returnedInset > 0) {
        drawerInsetPx = returnedInset;
      }
    }

    // STEP 3: Auto-fit camera with the active drawer inset already applied
    referenceGeometryEngine.syncToModelBounds();
    if (camera && controls) {
      cameraFraming.autoFitCamera(drawerInsetPx > 0 ? { insetPx: drawerInsetPx } : undefined);
    }

    store.emit('modelLoaded', {
      format: activeCadFormat,
      fileName: activeFileName,
      meshCount,
      triangles: totalTriangles
    });

    emitModelReady({
      meshCount,
      triangles: totalTriangles,
      elapsedMs: typeof data.elapsedMs === 'number' ? data.elapsedMs : 0
    });

    requestRender(4);
    return { meshCount, triangles: totalTriangles, bodies: modelBodies };
  }

  /**
   * Non-destructively scale unitless mesh models (STL/OBJ/PLY) without mutating raw files.
   * @param {'mm'|'cm'|'m'|'in'} unit
   */
  function setSourceUnitScale(unit) {
    const key = /** @type {'mm'|'cm'|'m'|'in'} */ (String(unit || 'mm').trim().toLowerCase());
    const factor = Object.prototype.hasOwnProperty.call(SOURCE_UNIT_FACTORS, key)
      ? SOURCE_UNIT_FACTORS[key]
      : 1;
    currentSourceUnitScale = Object.prototype.hasOwnProperty.call(SOURCE_UNIT_FACTORS, key) ? key : 'mm';
    modelGroup.scale.set(factor, factor, factor);
    modelGroup.updateMatrixWorld?.(true);

    if (rawModelPhysicalProps) {
      const scaledProps = {
        volumeMm3: rawModelPhysicalProps.volumeMm3 * factor * factor * factor,
        areaMm2: rawModelPhysicalProps.areaMm2 * factor * factor,
        bbox: {
          x: rawModelPhysicalProps.bbox.x * factor,
          y: rawModelPhysicalProps.bbox.y * factor,
          z: rawModelPhysicalProps.bbox.z * factor
        },
        triangles: rawModelPhysicalProps.triangles
      };
      store.set('modelPhysicalProps', scaledProps, { silent: true });
    }
    store.set('sourceUnitScale', currentSourceUnitScale, { silent: true });

    if (modelGroup.children.length > 0) {
      const box = new THREE.Box3().setFromObject(modelGroup);
      if (!box.isEmpty()) {
        sectionEngine.setSectionBox(box);
        const sz = box.getSize(new THREE.Vector3());
        ssaoPipeline.setModelRadius(Math.max(sz.x, sz.y, sz.z, 1) * 0.5);
        syncFloorAndLightToUpAxis(box);
      }
      if (camera && controls) {
        cameraFraming.autoFitCamera();
      }
    }

    store.emit('sourceUnitScaleChanged', { unit: currentSourceUnitScale, factor });
    requestRender(3);
    return { unit: currentSourceUnitScale, factor };
  }

  function clearModel() {
    explodedView.resetExplodedView();
    referenceGeometryEngine.clearAll();
    if (sectionEngine.getState().isSectionActive) {
      sectionEngine.toggleSectionView(false);
    }
    realViewEngine.disposeRealViewFloor();
    materialPipeline.unregisterAll();
    currentSourceUnitScale = 'mm';
    rawModelPhysicalProps = null;
    modelGroup.scale.set(1, 1, 1);
    store.set('sourceUnitScale', 'mm', { silent: true });

    if (contactShadowMesh && scene) {
      scene.remove(contactShadowMesh);
      if (contactShadowMesh.geometry) contactShadowMesh.geometry.dispose();
      contactShadowMesh = null;
    }
    if (gridHelper && scene) {
      scene.remove(gridHelper);
      if (gridHelper.geometry) gridHelper.geometry.dispose();
      if (gridHelper.material && !Array.isArray(gridHelper.material)) gridHelper.material.dispose();
      gridHelper = null;
    }

    for (const b of modelBodies) {
      if (b.material) b.material.dispose();
      if (b.edgesMat) b.edgesMat.dispose();
    }
    modelBodies = [];
    modelEdgeFeatures = [];
    store.patch({ modelBodies, modelEdgeFeatures }, { silent: true });

    while (modelGroup.children.length > 0) {
      const obj = modelGroup.children[0];
      obj.traverse((child) => {
        const c = /** @type {any} */ (child);
        if (c.geometry) c.geometry.dispose();
        if (c.material) {
          if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
          else c.material.dispose();
        }
      });
      modelGroup.remove(obj);
    }

    ssaoPipeline.evaluateAutoSsao(0, realViewEngine.isActive());
    if (renderer && renderer.renderLists) renderer.renderLists.dispose();
    store.emit('modelCleared', {});
    requestRender(2);
  }

  function hasCameraChanged() {
    if (!camera) return false;
    const posDiff = camera.position.distanceToSquared(lastCameraPos);
    const quatDot = Math.abs(camera.quaternion.dot(lastCameraQuat));
    const upDiff = camera.up.distanceToSquared(lastCameraUp);
    const curZoom = /** @type {any} */ (camera).zoom || 1;
    const zoomDiff = Math.abs(curZoom - lastCameraZoom);
    if (posDiff > 1e-8 || (1.0 - quatDot) > 1e-7 || upDiff > 1e-8 || zoomDiff > 1e-6) {
      lastCameraPos.copy(camera.position);
      lastCameraQuat.copy(camera.quaternion);
      lastCameraUp.copy(camera.up);
      lastCameraZoom = curZoom;
      return true;
    }
    return false;
  }

  function renderFrame() {
    if (!renderer || !scene || !camera) return;
    ssaoPipeline.renderFrame(renderer, scene, camera, {
      displayMode: displayModes.getDisplayMode()
    });
  }

  function animateLoop() {
    if (typeof requestAnimationFrame !== 'function') return;
    animFrameId = requestAnimationFrame(animateLoop);

    cameraFraming.stepInsetAnimation();
    const controlsChanged = controls ? Boolean(controls.update()) : false;
    const camMoved = hasCameraChanged();
    const activeAnim = Boolean(
      cameraFraming.isAutoRotateActive() ||
      cameraFraming.isTweenActive() ||
      cameraFraming.isInsetAnimating() ||
      explodedView.isAnimating() ||
      sectionEngine.isDragging()
    );

    if (!controlsChanged && !camMoved && !activeAnim && renderDirtyFrames <= 0) {
      return;
    }
    if (renderDirtyFrames > 0) renderDirtyFrames--;

    renderFrame();
    viewCubeEngine.update();
  }

  /**
   * Initialize the Three.js WebGL2 viewport, lighting rig, OrbitControls, DPR watcher, and IPC router.
   * @param {HTMLElement | null} [container]
   * @param {{ renderer?: any, controls?: any, scene?: THREE.Scene, camera?: any }} [initOpts]
   */
  function initViewport(container, initOpts = {}) {
    configureThreeGlobals();
    ensureStoreListeners();

    scene = initOpts.scene || new THREE.Scene();
    if (!initOpts.scene) scene.background = new THREE.Color(0x191c22);
    scene.add(modelGroup);
    scene.add(measureGroup);
    scene.add(explodeTrailsGroup);
    scene.add(sectionStencilGroup);
    scene.add(originAxesGroup);
    scene.add(referenceGeometryEngine.getGroup());
    rebuildOriginAxes(25);

    const w = (typeof window !== 'undefined' && window.innerWidth > 0) ? window.innerWidth : 1280;
    const h = (typeof window !== 'undefined' && window.innerHeight > 0) ? window.innerHeight : 800;

    perspCamera = initOpts.camera || new THREE.PerspectiveCamera(45, w / h, 0.1, 50000);
    if (!initOpts.camera) perspCamera.position.set(100, 100, 100);
    camera = perspCamera;

    renderer = initOpts.renderer || new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      stencil: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    });
    if (!initOpts.renderer) {
      renderer.setPixelRatio(Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2.0));
      renderer.setSize(w, h);
      renderer.toneMapping = THREE.AgXToneMapping;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMappingExposure = 1.08;
      renderer.localClippingEnabled = true;
    }
    if (renderer.shadowMap) {
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;
    }

    if (container && typeof container.appendChild === 'function' && renderer.domElement) {
      container.appendChild(renderer.domElement);
    }

    studioEnvTexture = generatePmremFromProceduralDome(renderer, false);
    if (studioEnvTexture) scene.environment = studioEnvTexture;

    controls = initOpts.controls || createCadOrbitController(camera, renderer.domElement, {
      upAxis: upAxisController.getEffectiveUpVector(),
      orbitMode: store.get('orbitMode') || 'free'
    });
    if (!initOpts.controls && controls) {
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.screenSpacePanning = true;
      if (typeof controls.setRaycastProvider === 'function') {
        controls.setRaycastProvider((clientX, clientY) => {
          if (!camera || !modelBodies || modelBodies.length === 0) return null;
          const ndc = cameraFraming.getViewportMouseNDC(clientX, clientY);
          cursorRaycaster.setFromCamera(ndc, camera);
          /** @type {THREE.Object3D[]} */
          const targets = [];
          for (const b of modelBodies) {
            if (b && b.mesh && b.mesh.visible) targets.push(b.mesh);
          }
          if (targets.length === 0) return null;
          const hits = cursorRaycaster.intersectObjects(targets, false);
          if (!hits || hits.length === 0) return null;
          const activeClips = sectionEngine.getActiveSectionPlanes ? sectionEngine.getActiveSectionPlanes() : [];
          if (activeClips && activeClips.length > 0) {
            for (const h of hits) {
              if (activeClips.every((pl) => pl.distanceToPoint(h.point) >= -1e-4)) {
                return h.point;
              }
            }
            return null;
          }
          return hits[0].point;
        });
      }
    }
    unsubscribers.push(applyCadMouseNavigation(controls, renderer.domElement));
    if (controls && typeof controls.addEventListener === 'function') {
      controls.addEventListener('change', () => requestRender(3));
    }

    ambientLight = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.35);
    scene.add(ambientLight);

    keyLight = new THREE.DirectionalLight(0xfffbeb, 1.05);
    keyLight.position.set(1.2, 2.0, 1.5).normalize();
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.bias = -0.00015;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);
    scene.add(keyLight.target);

    fillLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
    fillLight.position.set(-1.5, -0.6, -1.2).normalize();
    scene.add(fillLight);

    rimLight = new THREE.DirectionalLight(0xe2e8f0, 0.38);
    rimLight.position.set(-1.0, 1.5, -2.0).normalize();
    scene.add(rimLight);

    store.patch({ scene, camera, renderer, controls, modelGroup, measureGroup, modelEdgeFeatures }, { silent: true });

    // Watch monitor DPR changes via matchMedia
    stopDprWatcher = watchDevicePixelRatio((dpr) => {
      if (!renderer) return;
      renderer.setPixelRatio(dpr);
      const size = new THREE.Vector2();
      renderer.getSize(size);
      ssaoPipeline.resize(size.x * dpr, size.y * dpr);
      requestRender(2);
    });

    // Attach single unified WebView2 IPC router
    attachIpcRouter();
    notifyHost({ type: 'VIEWPORT_READY' });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const onWinResize = () => {
        if (!renderer) return;
        const rw = window.innerWidth || 1280;
        const rh = window.innerHeight || 800;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
        renderer.setPixelRatio(dpr);
        renderer.setSize(rw, rh);
        ssaoPipeline.resize(rw * dpr, rh * dpr);
        cameraFraming.handleResize(rw, rh);
      };
      window.addEventListener('resize', onWinResize);
      unsubscribers.push(() => window.removeEventListener('resize', onWinResize));
    }

    if (typeof requestAnimationFrame === 'function') {
      animateLoop();
    }

    return { scene, renderer, camera, controls };
  }

  function dispose() {
    if (animFrameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(animFrameId);
      animFrameId = null;
    }
    if (stopDprWatcher) {
      stopDprWatcher();
      stopDprWatcher = null;
    }
    detachIpcRouter();
    while (unsubscribers.length > 0) {
      const u = unsubscribers.pop();
      if (u) u();
    }
    storeListenersBound = false;
    clearModel();
    ssaoPipeline.dispose();
    realViewEngine.dispose();
    sectionEngine.dispose();
    viewCubeEngine.dispose();
    displayModes.dispose();
    referenceGeometryEngine.dispose();
    if (studioEnvTexture) {
      studioEnvTexture.dispose();
      studioEnvTexture = null;
    }
    while (originAxesGroup.children.length > 0) {
      const obj = /** @type {THREE.Line} */ (originAxesGroup.children[0]);
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material && !Array.isArray(obj.material)) obj.material.dispose();
      originAxesGroup.remove(obj);
    }
    if (controls) {
      controls.dispose();
      controls = null;
    }
    if (renderer) {
      if (renderer.renderLists) renderer.renderLists.dispose();
      renderer.dispose();
      renderer = null;
    }
    scene = null;
    camera = null;
  }

  ensureStoreListeners();

  return {
    initViewport,
    dispose,
    requestRender,
    getRenderDirtyFrames: () => renderDirtyFrames,
    renderFrame,
    clearModel,
    ingestTessellatedModel,
    setModelCacheAdapter,
    getModelCacheAdapter: () => modelCacheAdapter,
    attachIpcRouter,
    detachIpcRouter,
    handleHostMessage,
    notifyHost,
    emitModelReady,
    emitLoadError,
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (id) => { activeRequestId = id; },
    getScene: () => scene,
    getRenderer: () => renderer,
    getCamera: () => camera,
    getControls: () => controls,
    getModelGroup: () => modelGroup,
    getModelBodies: () => modelBodies,
    getMeasureGroup: () => measureGroup,
    getModelEdgeFeatures: () => modelEdgeFeatures,
    getGridHelper: () => gridHelper,
    getContactShadowMesh: () => contactShadowMesh,
    getOriginAxesGroup: () => originAxesGroup,
    // Up-Axis, Orbit & Viewport Helpers
    upAxisController,
    get orbitController() { return controls; },
    setGridVisible,
    setContactShadowVisible,
    setOriginAxesVisible,
    setEdgeStyle,
    setSourceUnitScale,
    getSourceUnitScale: () => currentSourceUnitScale,
    // Sub-engine APIs
    materialPipeline,
    cameraFraming,
    ssaoPipeline,
    realViewEngine,
    displayModes,
    sectionEngine,
    explodedView,
    viewCubeEngine,
    materialsEngine,
    referenceGeometryEngine
  };
}
