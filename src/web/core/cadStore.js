/**
 * QuickLook CAD Studio v4 - cadStore (ES module)
 * Reactive state container, event bus and multi-unit conversion/formatting helpers.
 * Canonical internal units: length mm, area mm^2, volume mm^3, mass g, density g/cm^3.
 */

export const APP_CURRENT_VERSION = 'v4.6.0';

/** @typedef {'mm'|'cm'|'m'|'in'|'ft'} UnitId */
/**
 * @typedef {Object} UnitMetaEntry
 * @property {UnitId} id
 * @property {string} label
 * @property {string} badge
 * @property {string} fullName
 * @property {'metric'|'imperial'} system
 * @property {number} factor   multiply mm by factor to get the unit
 * @property {number} decimals
 * @property {number} areaDecimals
 * @property {number} volumeDecimals
 * @property {string} step
 * @property {string} color
 */

/** @type {UnitId[]} */
export const SUPPORTED_UNITS = ['mm', 'cm', 'm', 'in', 'ft'];

/** @type {Record<string, UnitMetaEntry>} */
export const UNIT_META = {
  mm: { id: 'mm', label: 'mm', badge: 'MM', fullName: 'MILLIMETERS', system: 'metric', factor: 1, decimals: 2, areaDecimals: 2, volumeDecimals: 1, step: '0.5', color: '#F97316' },
  cm: { id: 'cm', label: 'cm', badge: 'CM', fullName: 'CENTIMETERS', system: 'metric', factor: 0.1, decimals: 2, areaDecimals: 2, volumeDecimals: 2, step: '0.1', color: '#22d3ee' },
  m: { id: 'm', label: 'm', badge: 'M', fullName: 'METERS', system: 'metric', factor: 0.001, decimals: 4, areaDecimals: 4, volumeDecimals: 6, step: '0.001', color: '#34d399' },
  in: { id: 'in', label: 'in', badge: 'IN', fullName: 'INCHES', system: 'imperial', factor: 1 / 25.4, decimals: 3, areaDecimals: 3, volumeDecimals: 3, step: '0.01', color: '#f59e0b' },
  ft: { id: 'ft', label: 'ft', badge: 'FT', fullName: 'FEET', system: 'imperial', factor: 1 / 304.8, decimals: 4, areaDecimals: 4, volumeDecimals: 4, step: '0.005', color: '#fb923c' }
};

export const STANDARD_EVENTS = Object.freeze({
  modelLoaded: 'modelLoaded',
  visibilityChanged: 'visibilityChanged',
  ghostChanged: 'ghostChanged',
  explodeChanged: 'explodeChanged',
  sectionChanged: 'sectionChanged',
  selectionChanged: 'selectionChanged',
  unitChanged: 'unitChanged',
  themeChanged: 'themeChanged',
  displayModeChanged: 'displayModeChanged',
  renderRequested: 'renderRequested',
  analysisModeChanged: 'analysisModeChanged',
  upAxisChanged: 'upAxisChanged'
});

const G_PER_OZ = 28.349523125;
const G_PER_LB = 453.59237;
/** 1 g/cm^3 expressed in lb/in^3 */
const LB_IN3_PER_G_CM3 = (1 / G_PER_LB) * Math.pow(2.54, 3);

/** @param {unknown} unit @param {UnitId} [fallback] @returns {UnitId} */
function resolveUnitIdWith(unit, fallback) {
  const raw = unit || fallback;
  const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : 'mm';
  return /** @type {UnitId} */ (Object.prototype.hasOwnProperty.call(UNIT_META, normalized) ? normalized : 'mm');
}

/** @param {unknown} unit @returns {UnitMetaEntry} */
export function getUnitMeta(unit) {
  return UNIT_META[resolveUnitIdWith(unit, 'mm')];
}

/** @param {number} mm @param {unknown} unit */
export function convertFromMm(mm, unit) {
  const n = Number(mm);
  if (!isFinite(n)) return 0;
  return n * getUnitMeta(unit).factor;
}

/** @param {number} val @param {unknown} unit */
export function convertToMm(val, unit) {
  const n = Number(val);
  if (!isFinite(n)) return 0;
  return n / getUnitMeta(unit).factor;
}

/** @param {number} mm @param {unknown} unit */
export function formatLength(mm, unit) {
  const meta = getUnitMeta(unit);
  return convertFromMm(mm, meta.id).toFixed(meta.decimals) + ' ' + meta.label;
}

/** @param {number} mm2 @param {unknown} unit */
export function formatArea(mm2, unit) {
  const meta = getUnitMeta(unit);
  const n = Number(mm2);
  const val = isFinite(n) && n > 0 ? n * meta.factor * meta.factor : 0;
  if (meta.id === 'mm' && val >= 100) {
    return val.toFixed(1) + ' mm² (' + (val / 100).toFixed(2) + ' cm²)';
  }
  return val.toFixed(meta.areaDecimals) + ' ' + meta.label + '²';
}

/** @param {number} mm3 @param {unknown} unit */
export function formatVolume(mm3, unit) {
  const meta = getUnitMeta(unit);
  const n = Number(mm3);
  const val = isFinite(n) && n > 0 ? n * Math.pow(meta.factor, 3) : 0;
  return val.toFixed(meta.volumeDecimals) + ' ' + meta.label + '³';
}

/**
 * Format a mass given in grams. Metric units -> g / kg, imperial units -> oz / lb.
 * @param {number} grams @param {unknown} unit
 */
export function formatMass(grams, unit) {
  const meta = getUnitMeta(unit);
  const n = Number(grams);
  const g = isFinite(n) && n > 0 ? n : 0;
  if (meta.system === 'imperial') {
    if (g >= G_PER_LB) return (g / G_PER_LB).toFixed(3) + ' lb';
    return (g / G_PER_OZ).toFixed(3) + ' oz';
  }
  if (g >= 1000) return (g / 1000).toFixed(3) + ' kg';
  return g.toFixed(2) + ' g';
}

/**
 * Format a density given in g/cm³. Metric -> g/cm³, imperial -> lb/in³.
 * @param {number} gPerCm3 @param {unknown} unit
 */
export function formatDensity(gPerCm3, unit) {
  const meta = getUnitMeta(unit);
  const n = Number(gPerCm3);
  const d = isFinite(n) && n > 0 ? n : 0;
  if (meta.system === 'imperial') return (d * LB_IN3_PER_G_CM3).toFixed(4) + ' lb/in³';
  return d.toFixed(3) + ' g/cm³';
}

/**
 * Format by kind: 'length' | 'area' | 'volume'.
 * @param {number} valueMm @param {unknown} unit @param {string|{kind?:string,decimals?:number}} [kindOrOpts]
 */
export function formatDimension(valueMm, unit, kindOrOpts) {
  let kind = 'length';
  let customDecimals = null;
  if (typeof kindOrOpts === 'string') kind = kindOrOpts;
  else if (kindOrOpts && typeof kindOrOpts === 'object') {
    if (kindOrOpts.kind) kind = kindOrOpts.kind;
    if (typeof kindOrOpts.decimals === 'number' && isFinite(kindOrOpts.decimals)) {
      customDecimals = Math.max(0, Math.min(8, Math.floor(kindOrOpts.decimals)));
    }
  }
  if (kind === 'area') return formatArea(valueMm, unit);
  if (kind === 'volume') return formatVolume(valueMm, unit);
  if (customDecimals !== null) {
    const meta = getUnitMeta(unit);
    return convertFromMm(valueMm, meta.id).toFixed(customDecimals) + ' ' + meta.label;
  }
  return formatLength(valueMm, unit);
}

/** @returns {Record<string, any>} */
function createInitialState() {
  return {
    scene: null, camera: null, renderer: null, controls: null, gridHelper: null, studioEnvTexture: null,
    modelGroup: null, modelBodies: [], assemblyTree: null,
    selectedBodyId: null, previewBodyId: null, isolatedBodyId: null, isTreeActive: false,
    selectedBodyForProps: -1, selectedFaceGroup: null, previewFaceGroup: null, selectedFaceInfo: null, faceHighlightMesh: null,
    isSectionActive: false, sectionAxis: 'x', sectionFlipped: false, isSectionCappingActive: true, isSectionPlaneHelperActive: true,
    sectionPlane: null, sectionBox: null, sectionStencilGroup: null, sectionCapMesh: null, sectionPlaneHelperMesh: null,
    sectionGizmoMesh: null, isDraggingSectionGizmo: false, isSectionGizmoHovered: false,
    isMeasureActive: false, measurePoints: [], measureGroup: null, snapIndicator: null, rubberbandLine: null,
    modelEdgeFeatures: [], modelCadVertices: [], hoverEdgeMesh: null, currentHoverTarget: null, selectedCadEntities: [],
    currentMeasuredValue: '', isPropsActive: false, currentUnit: 'mm', modelPhysicalProps: null,
    currentExplodePercent: 0, isExplodeTrailsActive: true, explodeTrailsGroup: null, explodeAnimId: null,
    explodeAnchorBodyId: null, isExplodeInitialized: false, explodeFrameState: null,
    theme: 'dark', displayMode: 'shaded_edges', analysisMode: null,
    upAxisMode: 'auto', effectiveUpAxis: 'Y', upAxisFlipped: false,
    orbitMode: 'free', gridVisible: true, contactShadowVisible: true, originAxesVisible: false,
    viewCubeVisible: true, triadVisible: true, edgeStyle: 'auto', cameraBookmarks: [],
    swMetadata: null, featureTree: null, formatProfile: null, sourceUnitScale: 'mm',
    stepHeaderMetadata: null, activeHoleId: null, isTurntableRecording: false
  };
}

/** Keys whose change also fires a named semantic event. */
const KEY_EVENT_MAP = {
  currentUnit: STANDARD_EVENTS.unitChanged,
  theme: STANDARD_EVENTS.themeChanged,
  displayMode: STANDARD_EVENTS.displayModeChanged,
  analysisMode: STANDARD_EVENTS.analysisModeChanged,
  currentExplodePercent: STANDARD_EVENTS.explodeChanged,
  isSectionActive: STANDARD_EVENTS.sectionChanged,
  sectionAxis: STANDARD_EVENTS.sectionChanged,
  sectionFlipped: STANDARD_EVENTS.sectionChanged,
  selectedBodyId: STANDARD_EVENTS.selectionChanged,
  selectedFaceInfo: STANDARD_EVENTS.selectionChanged
};

/** Per-model keys cleared by resetForNewModel(). */
const PER_MODEL_KEYS = [
  'modelBodies', 'assemblyTree', 'selectedBodyId', 'previewBodyId', 'isolatedBodyId', 'selectedBodyForProps',
  'selectedFaceGroup', 'previewFaceGroup', 'selectedFaceInfo', 'faceHighlightMesh', 'measurePoints',
  'modelEdgeFeatures', 'modelCadVertices', 'hoverEdgeMesh', 'currentHoverTarget', 'selectedCadEntities',
  'currentMeasuredValue', 'modelPhysicalProps', 'currentExplodePercent', 'explodeAnimId', 'explodeAnchorBodyId',
  'isExplodeInitialized', 'explodeFrameState', 'analysisMode', 'cameraBookmarks',
  'swMetadata', 'featureTree', 'formatProfile', 'sourceUnitScale',
  'stepHeaderMetadata', 'activeHoleId', 'isTurntableRecording'
];

/**
 * Create an isolated store instance.
 */
export function createCadStore() {
  /** @type {Record<string, any>} */
  const state = createInitialState();
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map();

  /** @param {string} event @param {Function} handler */
  function off(event, handler) {
    if (typeof event !== 'string' || !event) return;
    if (!handler) { listeners.delete(event); return; }
    const set = listeners.get(event);
    if (set) { set.delete(handler); if (set.size === 0) listeners.delete(event); }
  }

  /** @param {string} event @param {Function} handler */
  function on(event, handler) {
    if (typeof event !== 'string' || !event || typeof handler !== 'function') return () => {};
    let set = listeners.get(event);
    if (!set) { set = new Set(); listeners.set(event, set); }
    set.add(handler);
    return () => off(event, handler);
  }

  /** @param {string} event @param {Function} handler */
  function once(event, handler) {
    if (typeof handler !== 'function') return () => {};
    const wrapped = (/** @type {any} */ payload) => { off(event, wrapped); handler(payload); };
    return on(event, wrapped);
  }

  /** @param {string} event @param {any} [payload] */
  function emit(event, payload) {
    if (typeof event !== 'string' || !event) return 0;
    const set = listeners.get(event);
    if (!set || set.size === 0) return 0;
    let invoked = 0;
    for (const fn of Array.from(set)) {
      try { fn(payload); invoked++; } catch (err) {
        if (typeof console !== 'undefined') console.error('[CadStore] Listener error on event "' + event + '":', err);
      }
    }
    return invoked;
  }

  /** @param {string} [key] */
  function get(key) {
    if (key === undefined) return Object.assign({}, state);
    return state[key];
  }

  /** @param {string} key @param {any} value @param {{silent?:boolean,force?:boolean}} [options] */
  function set(key, value, options) {
    if (typeof key !== 'string' || !key) return value;
    const prev = state[key];
    state[key] = value;
    if (!(options && options.silent) && (prev !== value || (options && options.force))) {
      emit('change', { key, value, prev });
      const mapped = /** @type {Record<string,string>} */ (KEY_EVENT_MAP)[key];
      if (mapped) emit(mapped, { key, value, prev });
    }
    return value;
  }

  /** @param {Record<string, any>} obj @param {{silent?:boolean,force?:boolean}} [options] */
  function patch(obj, options) {
    if (!obj || typeof obj !== 'object') return get();
    const changes = [];
    /** @type {Map<string, Record<string, any>>} */
    const events = new Map();
    for (const k of Object.keys(obj)) {
      const prev = state[k];
      const next = obj[k];
      state[k] = next;
      if (prev !== next || (options && options.force)) {
        changes.push({ key: k, value: next, prev });
        const mapped = /** @type {Record<string,string>} */ (KEY_EVENT_MAP)[k];
        if (mapped) {
          if (!events.has(mapped)) events.set(mapped, {});
          /** @type {Record<string, any>} */ (events.get(mapped))[k] = next;
        }
      }
    }
    if (!(options && options.silent) && changes.length > 0) {
      for (const c of changes) emit('change', c);
      events.forEach((payload, evt) => emit(evt, payload));
    }
    return get();
  }

  /** Reset only per-model state, preserving viewport objects, unit, theme and display mode. */
  function resetForNewModel() {
    const fresh = createInitialState();
    for (const k of PER_MODEL_KEYS) state[k] = fresh[k];
    return get();
  }

  /** Full reset to initial state. */
  function reset(/** @type {{clearListeners?:boolean}} */ options) {
    const fresh = createInitialState();
    for (const k of Object.keys(fresh)) state[k] = fresh[k];
    if (options && options.clearListeners) listeners.clear();
    return get();
  }

  return { get, set, patch, on, off, once, emit, reset, resetForNewModel };
}

export const cadStore = createCadStore();
