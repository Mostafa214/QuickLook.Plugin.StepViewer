var APP_CURRENT_VERSION = "v3.0.2";
/**
 * QuickLook CAD Studio - Reactive CadStore & Shared Workbench State (v3.0)
 * Node-safe reactive state container, event bus, multi-unit helpers, and user preferences,
 * with backwards-compatible legacy global accessors for incremental Wave migration.
 */
(function (rootScope) {
  'use strict';

  var hasWindow = typeof window !== 'undefined' && window !== null;
  var hasThree = typeof THREE !== 'undefined' && THREE !== null;

  // Multi-Unit Support (Metric: mm, cm, m | Imperial: in, ft)
  var SUPPORTED_UNITS = ['mm', 'cm', 'm', 'in', 'ft'];
  var UNIT_META = {
    mm: {
      id: 'mm',
      label: 'mm',
      badge: 'MM',
      fullName: 'MILLIMETERS',
      system: 'metric',
      factor: 1,
      decimals: 2,
      areaDecimals: 2,
      volumeDecimals: 1,
      step: '0.5',
      color: '#F97316'
    },
    cm: {
      id: 'cm',
      label: 'cm',
      badge: 'CM',
      fullName: 'CENTIMETERS',
      system: 'metric',
      factor: 0.1,
      decimals: 2,
      areaDecimals: 2,
      volumeDecimals: 2,
      step: '0.1',
      color: '#22d3ee'
    },
    m: {
      id: 'm',
      label: 'm',
      badge: 'M',
      fullName: 'METERS',
      system: 'metric',
      factor: 0.001,
      decimals: 4,
      areaDecimals: 4,
      volumeDecimals: 6,
      step: '0.001',
      color: '#34d399'
    },
    in: {
      id: 'in',
      label: 'in',
      badge: 'IN',
      fullName: 'INCHES',
      system: 'imperial',
      factor: 1 / 25.4,
      decimals: 3,
      areaDecimals: 3,
      volumeDecimals: 3,
      step: '0.01',
      color: '#f59e0b'
    },
    ft: {
      id: 'ft',
      label: 'ft',
      badge: 'FT',
      fullName: 'FEET',
      system: 'imperial',
      factor: 1 / 304.8,
      decimals: 4,
      areaDecimals: 4,
      volumeDecimals: 4,
      step: '0.005',
      color: '#fb923c'
    }
  };

  var STANDARD_EVENTS = Object.freeze({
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
    analysisModeChanged: 'analysisModeChanged'
  });

  function createInitialState() {
    return {
      // Three.js viewport core
      scene: null,
      camera: null,
      renderer: null,
      controls: null,
      gridHelper: null,
      studioEnvTexture: null,
      modelGroup: hasThree ? new THREE.Group() : null,
      modelBodies: [],
      assemblyTree: null,
      selectedBodyId: null,
      previewBodyId: null,
      isolatedBodyId: null,
      isTreeActive: false,
      selectedBodyForProps: -1,
      selectedFaceGroup: null,
      previewFaceGroup: null,
      selectedFaceInfo: null,
      faceHighlightMesh: null,

      // Cross-Section View State
      isSectionActive: false,
      sectionAxis: 'x',
      sectionFlipped: false,
      isSectionCappingActive: true,
      isSectionPlaneHelperActive: true,
      sectionPlane: hasThree ? new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0) : null,
      sectionBox: hasThree ? new THREE.Box3() : null,
      sectionStencilGroup: hasThree ? new THREE.Group() : null,
      sectionCapMesh: null,
      sectionPlaneHelperMesh: null,
      sectionGizmoMesh: null,
      isDraggingSectionGizmo: false,
      isSectionGizmoHovered: false,
      sectionGizmoMatNormal: null,
      sectionGizmoMatHover: null,

      // Smart Measure State
      isMeasureActive: false,
      measurePoints: [],
      measureGroup: hasThree ? new THREE.Group() : null,
      snapIndicator: null,
      rubberbandLine: null,
      modelEdgeFeatures: [],
      modelCadVertices: [],
      hoverEdgeMesh: null,
      currentHoverTarget: null,
      selectedCadEntities: [],
      currentMeasuredValue: '',
      isPropsActive: false,
      currentUnit: 'mm',
      modelPhysicalProps: null,

      // Exploded Assembly State
      currentExplodePercent: 0,
      isExplodeTrailsActive: true,
      explodeTrailsGroup: hasThree ? new THREE.Group() : null,
      explodeAnimId: null,
      explodeAnchorBodyId: null,
      isExplodeInitialized: false,
      explodeFrameState: null,

      // Display, Theme & Analysis Mode State
      theme: 'dark',
      displayMode: 'shaded_edges',
      analysisMode: null
    };
  }

  var state = createInitialState();
  var listeners = new Map();

  var KEY_EVENT_MAP = {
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

  function on(event, handler) {
    if (typeof event !== 'string' || !event || typeof handler !== 'function') {
      return function () {};
    }
    var set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(handler);
    return function unsubscribe() {
      off(event, handler);
    };
  }

  function once(event, handler) {
    if (typeof handler !== 'function') return function () {};
    var wrapped = function (payload) {
      off(event, wrapped);
      handler(payload);
    };
    return on(event, wrapped);
  }

  function off(event, handler) {
    if (typeof event !== 'string' || !event) return;
    if (!handler) {
      listeners.delete(event);
      return;
    }
    var set = listeners.get(event);
    if (set) {
      set.delete(handler);
      if (set.size === 0) listeners.delete(event);
    }
  }

  function emit(event, payload) {
    if (typeof event !== 'string' || !event) return 0;
    var set = listeners.get(event);
    if (!set || set.size === 0) return 0;
    var snapshot = Array.from(set);
    var invoked = 0;
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](payload);
        invoked++;
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[CadStore] Listener error on event "' + event + '":', err);
        }
      }
    }
    return invoked;
  }

  function get(key) {
    if (key === undefined) return Object.assign({}, state);
    return state[key];
  }

  function set(key, value, options) {
    if (typeof key !== 'string' || !key) return value;
    var prev = state[key];
    state[key] = value;

    var silent = Boolean(options && options.silent);
    var force = Boolean(options && options.force);
    if (!silent && (prev !== value || force)) {
      emit('change', { key: key, value: value, prev: prev });
      var mappedEvent = KEY_EVENT_MAP[key];
      if (mappedEvent) {
        emit(mappedEvent, { key: key, value: value, prev: prev });
      }
    }
    return value;
  }

  function patch(obj, options) {
    if (!obj || typeof obj !== 'object') return get();
    var silent = Boolean(options && options.silent);
    var keys = Object.keys(obj);
    var changes = [];
    var eventsToEmit = new Map();

    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var prev = state[k];
      var next = obj[k];
      state[k] = next;
      if (prev !== next || (options && options.force)) {
        changes.push({ key: k, value: next, prev: prev });
        var mappedEvent = KEY_EVENT_MAP[k];
        if (mappedEvent) {
          if (!eventsToEmit.has(mappedEvent)) {
            eventsToEmit.set(mappedEvent, {});
          }
          eventsToEmit.get(mappedEvent)[k] = next;
        }
      }
    }

    if (!silent && changes.length > 0) {
      for (var c = 0; c < changes.length; c++) {
        emit('change', changes[c]);
      }
      eventsToEmit.forEach(function (payload, evt) {
        emit(evt, payload);
      });
    }
    return get();
  }

  function reset(options) {
    var next = createInitialState();
    var keys = Object.keys(next);
    for (var i = 0; i < keys.length; i++) {
      state[keys[i]] = next[keys[i]];
    }
    if (options && options.clearListeners) {
      listeners.clear();
    }
    return get();
  }

  // Unit conversion & formatting helpers
  function _resolveUnitId(unit) {
    var raw = unit;
    if (!raw) {
      raw = state.currentUnit;
    }
    var normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : 'mm';
    return UNIT_META[normalized] ? normalized : 'mm';
  }

  function getUnitMeta(unit) {
    return UNIT_META[_resolveUnitId(unit)];
  }

  function convertFromMm(mm, unit) {
    var meta = getUnitMeta(unit);
    var n = Number(mm);
    if (!isFinite(n)) return 0;
    return n * meta.factor;
  }

  function convertToMm(val, unit) {
    var meta = getUnitMeta(unit);
    var n = Number(val);
    if (!isFinite(n)) return 0;
    return n / meta.factor;
  }

  function formatLength(mm, unit) {
    var meta = getUnitMeta(unit);
    var n = Number(mm);
    var val = isFinite(n) ? (n * meta.factor) : 0;
    return val.toFixed(meta.decimals) + ' ' + meta.label;
  }

  function formatArea(mm2, unit) {
    var meta = getUnitMeta(unit);
    var n = Number(mm2);
    var val = (isFinite(n) && n > 0) ? (n * meta.factor * meta.factor) : 0;
    if (meta.id === 'mm' && val >= 100) {
      return val.toFixed(1) + ' mm² (' + (val / 100).toFixed(2) + ' cm²)';
    }
    return val.toFixed(meta.areaDecimals) + ' ' + meta.label + '²';
  }

  function formatVolume(mm3, unit) {
    var meta = getUnitMeta(unit);
    var n = Number(mm3);
    var val = (isFinite(n) && n > 0) ? (n * Math.pow(meta.factor, 3)) : 0;
    return val.toFixed(meta.volumeDecimals) + ' ' + meta.label + '³';
  }

  function formatDimension(valueMm, unit, kindOrOpts) {
    var kind = 'length';
    var customDecimals = null;
    if (typeof kindOrOpts === 'string') {
      kind = kindOrOpts;
    } else if (kindOrOpts && typeof kindOrOpts === 'object') {
      if (kindOrOpts.kind) kind = kindOrOpts.kind;
      if (typeof kindOrOpts.decimals === 'number' && isFinite(kindOrOpts.decimals)) {
        customDecimals = Math.max(0, Math.min(8, Math.floor(kindOrOpts.decimals)));
      }
    }
    if (kind === 'area') return formatArea(valueMm, unit);
    if (kind === 'volume') return formatVolume(valueMm, unit);
    if (customDecimals !== null) {
      var meta = getUnitMeta(unit);
      var n = Number(valueMm);
      var val = isFinite(n) ? (n * meta.factor) : 0;
      return val.toFixed(customDecimals) + ' ' + meta.label;
    }
    return formatLength(valueMm, unit);
  }

  function setCurrentUnit(unit) {
    var next = _resolveUnitId(unit);
    set('currentUnit', next);
    return next;
  }

  function cycleCurrentUnit() {
    var cur = _resolveUnitId();
    var idx = SUPPORTED_UNITS.indexOf(cur);
    var next = SUPPORTED_UNITS[(idx + 1) % SUPPORTED_UNITS.length];
    return setCurrentUnit(next);
  }

  // User Preferences Persistence (v1)
  var CAD_PREFS_STORAGE_KEY = 'quicklook_cad_prefs_v1';
  var DEFAULT_CAD_PREFS = {
    defaultUnit: 'mm',
    showHlrEdges: true,
    defaultCameraMode: 'ortho',
    theme: 'dark'
  };

  function getSafeStorage() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage;
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[CadStore] localStorage unavailable:', err.message || err);
      }
    }
    return null;
  }

  function sanitizeCadPreferences(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var fallbackTheme = DEFAULT_CAD_PREFS.theme;
    var storage = getSafeStorage();
    if (storage) {
      try {
        var legacyTheme = storage.getItem('quicklook_stp_theme');
        if (legacyTheme === 'light' || legacyTheme === 'dark') {
          fallbackTheme = legacyTheme;
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[CadStore] Failed reading legacy theme preference:', err.message || err);
        }
      }
    }

    return {
      defaultUnit: SUPPORTED_UNITS.indexOf(src.defaultUnit) >= 0 ? src.defaultUnit : DEFAULT_CAD_PREFS.defaultUnit,
      showHlrEdges: (typeof src.showHlrEdges === 'boolean') ? src.showHlrEdges : DEFAULT_CAD_PREFS.showHlrEdges,
      defaultCameraMode: (src.defaultCameraMode === 'persp' || src.defaultCameraMode === 'ortho') ? src.defaultCameraMode : DEFAULT_CAD_PREFS.defaultCameraMode,
      theme: (src.theme === 'light' || src.theme === 'dark') ? src.theme : fallbackTheme
    };
  }

  function loadCadPreferences() {
    var storage = getSafeStorage();
    if (!storage) return sanitizeCadPreferences(null);
    try {
      var raw = storage.getItem(CAD_PREFS_STORAGE_KEY);
      if (!raw) return sanitizeCadPreferences(null);
      var parsed = JSON.parse(raw);
      return sanitizeCadPreferences(parsed);
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[CadStore] Failed parsing stored CAD preferences:', err.message || err);
      }
      return sanitizeCadPreferences(null);
    }
  }

  function saveCadPreferences(partial) {
    var current = loadCadPreferences();
    var next = sanitizeCadPreferences(Object.assign({}, current, (partial && typeof partial === 'object') ? partial : {}));
    var storage = getSafeStorage();
    if (storage) {
      try {
        storage.setItem(CAD_PREFS_STORAGE_KEY, JSON.stringify(next));
        if (next.theme === 'light' || next.theme === 'dark') {
          storage.setItem('quicklook_stp_theme', next.theme);
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[CadStore] Failed saving CAD preferences:', err.message || err);
        }
      }
    }
    return next;
  }

  function getCadPreferences() {
    return loadCadPreferences();
  }

  var CadStore = {
    version: APP_CURRENT_VERSION,
    EVENTS: STANDARD_EVENTS,
    SUPPORTED_UNITS: SUPPORTED_UNITS,
    UNIT_META: UNIT_META,
    get: get,
    set: set,
    patch: patch,
    reset: reset,
    on: on,
    once: once,
    off: off,
    emit: emit,
    getUnitMeta: getUnitMeta,
    convertFromMm: convertFromMm,
    convertToMm: convertToMm,
    formatDimension: formatDimension,
    formatLength: formatLength,
    formatArea: formatArea,
    formatVolume: formatVolume,
    setCurrentUnit: setCurrentUnit,
    cycleCurrentUnit: cycleCurrentUnit,
    sanitizeCadPreferences: sanitizeCadPreferences,
    loadCadPreferences: loadCadPreferences,
    saveCadPreferences: saveCadPreferences,
    getCadPreferences: getCadPreferences
  };

  var CadStateApi = {
    SUPPORTED_UNITS: SUPPORTED_UNITS,
    UNIT_META: UNIT_META,
    getUnitMeta: getUnitMeta,
    convertFromMm: convertFromMm,
    convertToMm: convertToMm,
    formatDimension: formatDimension,
    formatLength: formatLength,
    formatArea: formatArea,
    formatVolume: formatVolume,
    setCurrentUnit: setCurrentUnit,
    cycleCurrentUnit: cycleCurrentUnit
  };

  var CadPrefsApi = {
    STORAGE_KEY: CAD_PREFS_STORAGE_KEY,
    defaults: Object.assign({}, DEFAULT_CAD_PREFS),
    load: loadCadPreferences,
    save: saveCadPreferences,
    get: getCadPreferences
  };

  // Backwards-compatible reactive property proxies on window (for legacy global reads/writes)
  if (hasWindow) {
    var legacyKeys = Object.keys(state);
    for (var idx = 0; idx < legacyKeys.length; idx++) {
      (function (propKey) {
        var desc = Object.getOwnPropertyDescriptor(window, propKey);
        if (!desc || desc.configurable) {
          Object.defineProperty(window, propKey, {
            configurable: true,
            enumerable: true,
            get: function () {
              return get(propKey);
            },
            set: function (val) {
              set(propKey, val);
            }
          });
        }
      })(legacyKeys[idx]);
    }

    window.APP_CURRENT_VERSION = APP_CURRENT_VERSION;
    window.SUPPORTED_UNITS = SUPPORTED_UNITS;
    window.UNIT_META = UNIT_META;
    window.CAD_PREFS_STORAGE_KEY = CAD_PREFS_STORAGE_KEY;
    window.DEFAULT_CAD_PREFS = DEFAULT_CAD_PREFS;
    window.CadStore = CadStore;
    window.CadState = CadStateApi;
    window.CadPrefs = CadPrefsApi;
    window.getUnitMeta = getUnitMeta;
    window.convertFromMm = convertFromMm;
    window.convertToMm = convertToMm;
    window.formatDimension = formatDimension;
    window.formatLength = formatLength;
    window.formatArea = formatArea;
    window.formatVolume = formatVolume;
    window.setCurrentUnit = setCurrentUnit;
    window.cycleCurrentUnit = cycleCurrentUnit;
    window.sanitizeCadPreferences = sanitizeCadPreferences;
    window.loadCadPreferences = loadCadPreferences;
    window.saveCadPreferences = saveCadPreferences;
    window.getCadPreferences = getCadPreferences;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      APP_CURRENT_VERSION: APP_CURRENT_VERSION,
      CAD_PREFS_STORAGE_KEY: CAD_PREFS_STORAGE_KEY,
      DEFAULT_CAD_PREFS: DEFAULT_CAD_PREFS,
      SUPPORTED_UNITS: SUPPORTED_UNITS,
      UNIT_META: UNIT_META,
      EVENTS: STANDARD_EVENTS,
      CadStore: CadStore,
      CadState: CadStateApi,
      CadPrefs: CadPrefsApi,
      get: get,
      set: set,
      patch: patch,
      reset: reset,
      on: on,
      once: once,
      off: off,
      emit: emit,
      getUnitMeta: getUnitMeta,
      convertFromMm: convertFromMm,
      convertToMm: convertToMm,
      formatDimension: formatDimension,
      formatLength: formatLength,
      formatArea: formatArea,
      formatVolume: formatVolume,
      setCurrentUnit: setCurrentUnit,
      cycleCurrentUnit: cycleCurrentUnit,
      sanitizeCadPreferences: sanitizeCadPreferences,
      loadCadPreferences: loadCadPreferences,
      saveCadPreferences: saveCadPreferences,
      getCadPreferences: getCadPreferences
    };
  } else if (rootScope && rootScope !== (hasWindow ? window : null)) {
    rootScope.CadStore = CadStore;
  }
})(typeof self !== 'undefined' ? self : this);
