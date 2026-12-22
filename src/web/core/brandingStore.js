/**
 * QuickLook CAD Studio v4.6.5 - Unified ISO 7200 Branding Store
 * Single source of truth for company/engineer/revision/logo/projection fields
 * shared between Capture Studio and 2D Blueprint Studio.
 */

export const BRANDING_STORAGE_KEYS = Object.freeze({
  UNIFIED: 'quicklook_cad_branding_v1',
  COMPANY: 'stepviewer_snap_company',
  ENGINEER: 'stepviewer_snap_engineer',
  REVISION: 'stepviewer_snap_revision',
  LOGO: 'stepviewer_snap_logo',
  NOTE: 'stepviewer_snap_note',
  SNAP_PROJ_STD: 'stepviewer_snap_proj_std',
  BP_PROJECTION: 'stepviewer_bp_projection'
});

export const DEFAULT_BRANDING = Object.freeze({
  company: '',
  engineer: '',
  checkedBy: '',
  revision: 'A',
  drawingNo: '',
  finish: '',
  tolerance: '',
  notes: '',
  qrNote: '',
  logoDataUrl: '',
  projectionStandard: 'iso',
  title: '',
  material: ''
});

const PERSISTENT_KEYS = /** @type {const} */ ([
  'company', 'engineer', 'checkedBy', 'revision',
  'finish', 'tolerance', 'notes', 'qrNote', 'logoDataUrl', 'projectionStandard'
]);

const MODEL_KEYS = /** @type {const} */ ([
  'title', 'drawingNo', 'material'
]);

const ALL_KEYS = /** @type {const} */ ([...PERSISTENT_KEYS, ...MODEL_KEYS]);

/** @param {any} storage */
function resolveStorage(storage) {
  if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
    return storage;
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
      return localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * @param {any} value
 * @returns {'iso'|'asme'}
 */
function normalizeProjectionStandard(value) {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (s === 'asme' || s === 'third' || s === '3rd') ? 'asme' : 'iso';
}

/**
 * @param {any} value
 * @returns {string}
 */
function asCleanString(value) {
  return typeof value === 'string' ? value : (value == null ? '' : String(value));
}

/**
 * Derive a clean part title from a file name (strip directory & extension).
 * @param {string} fileName
 * @returns {string}
 */
function titleFromFileName(fileName) {
  if (typeof fileName !== 'string' || !fileName.trim()) return '';
  const base = fileName.replace(/^.*[\\/]/, '');
  return base.replace(/\.[^.]+$/, '').trim();
}

/**
 * @param {any} storage
 * @returns {Record<string, string>}
 */
function safeRead(storage) {
  /** @type {Record<string, string>} */
  const loaded = {};
  if (!storage) return loaded;

  try {
    const rawUnified = storage.getItem(BRANDING_STORAGE_KEYS.UNIFIED);
    if (rawUnified) {
      const parsed = JSON.parse(rawUnified);
      if (parsed && typeof parsed === 'object') {
        for (const k of PERSISTENT_KEYS) {
          if (typeof parsed[k] === 'string') {
            loaded[k] = k === 'projectionStandard' ? normalizeProjectionStandard(parsed[k]) : parsed[k];
          }
        }
      }
    }
  } catch {
    // Ignore malformed JSON and fall back to legacy keys.
  }

  /** @param {string} key @param {string} storageKey @param {boolean} [isProj] */
  const migrateLegacy = (key, storageKey, isProj) => {
    if (Object.prototype.hasOwnProperty.call(loaded, key)) return;
    try {
      const val = storage.getItem(storageKey);
      if (typeof val === 'string' && val.length > 0) {
        loaded[key] = isProj ? normalizeProjectionStandard(val) : val;
      }
    } catch {
      // Ignore storage read failures.
    }
  };

  migrateLegacy('company', BRANDING_STORAGE_KEYS.COMPANY);
  migrateLegacy('engineer', BRANDING_STORAGE_KEYS.ENGINEER);
  migrateLegacy('revision', BRANDING_STORAGE_KEYS.REVISION);
  migrateLegacy('logoDataUrl', BRANDING_STORAGE_KEYS.LOGO);
  migrateLegacy('notes', BRANDING_STORAGE_KEYS.NOTE);
  migrateLegacy('projectionStandard', BRANDING_STORAGE_KEYS.SNAP_PROJ_STD, true);
  migrateLegacy('projectionStandard', BRANDING_STORAGE_KEYS.BP_PROJECTION, true);

  return loaded;
}

/**
 * @param {any} storage
 * @param {Record<string, any>} state
 */
function safePersist(storage, state) {
  if (!storage) return;
  /** @type {Record<string, string>} */
  const payload = {};
  for (const k of PERSISTENT_KEYS) {
    payload[k] = asCleanString(state[k]);
  }
  try {
    storage.setItem(BRANDING_STORAGE_KEYS.UNIFIED, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors.
  }
  /** @param {string} storageKey @param {string} val */
  const writeLegacy = (storageKey, val) => {
    try {
      if (val) storage.setItem(storageKey, val);
      else if (typeof storage.removeItem === 'function') storage.removeItem(storageKey);
    } catch {
      // Ignore legacy write errors.
    }
  };
  writeLegacy(BRANDING_STORAGE_KEYS.COMPANY, payload.company);
  writeLegacy(BRANDING_STORAGE_KEYS.ENGINEER, payload.engineer);
  writeLegacy(BRANDING_STORAGE_KEYS.REVISION, payload.revision);
  writeLegacy(BRANDING_STORAGE_KEYS.LOGO, payload.logoDataUrl);
  writeLegacy(BRANDING_STORAGE_KEYS.NOTE, payload.notes);
  writeLegacy(BRANDING_STORAGE_KEYS.SNAP_PROJ_STD, payload.projectionStandard);
  writeLegacy(BRANDING_STORAGE_KEYS.BP_PROJECTION, payload.projectionStandard);
}

/**
 * Create a unified BrandingStore instance.
 * @param {{ store?: any, storage?: any }} [deps]
 */
export function createBrandingStore(deps) {
  const store = deps && deps.store ? deps.store : null;
  const storage = resolveStorage(deps && deps.storage);
  const migrated = safeRead(storage);

  /** @type {Record<string, string>} */
  const state = {
    ...DEFAULT_BRANDING,
    ...migrated
  };
  state.projectionStandard = normalizeProjectionStandard(state.projectionStandard);

  /** @type {Set<string>} */
  const userEditedKeys = new Set();
  for (const k of Object.keys(migrated)) {
    if (migrated[k]) userEditedKeys.add(k);
  }

  /** @type {Set<(snapshot: Record<string, string>, changedKeys: string[]) => void>} */
  const listeners = new Set();

  function get() {
    return Object.assign({}, state);
  }

  /** @param {string[]} changedKeys */
  function notify(changedKeys) {
    const snap = get();
    if (store && typeof store.emit === 'function') {
      store.emit('brandingChanged', { branding: snap, changedKeys });
    }
    for (const fn of Array.from(listeners)) {
      try {
        fn(snap, changedKeys);
      } catch (err) {
        if (typeof console !== 'undefined') console.error('[BrandingStore] Listener error:', err);
      }
    }
  }

  /**
   * Update branding fields.
   * @param {Record<string, any>} partial
   * @param {{ persist?: boolean, silent?: boolean, markEdited?: boolean }} [options]
   */
  function set(partial, options) {
    if (!partial || typeof partial !== 'object') return get();
    const opts = options || {};
    const shouldPersist = opts.persist !== false;
    const markEdited = opts.markEdited !== false;
    /** @type {string[]} */
    const changed = [];

    for (const key of ALL_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(partial, key)) continue;
      const rawVal = partial[key];
      const nextVal = key === 'projectionStandard'
        ? normalizeProjectionStandard(rawVal)
        : asCleanString(rawVal);
      if (state[key] !== nextVal) {
        state[key] = nextVal;
        changed.push(key);
      }
      if (markEdited) {
        userEditedKeys.add(key);
      }
    }

    if (shouldPersist && changed.some((k) => /** @type {readonly string[]} */ (PERSISTENT_KEYS).includes(k))) {
      safePersist(storage, state);
    }
    if (!opts.silent && changed.length > 0) {
      notify(changed);
    }
    return get();
  }

  /**
   * Seed per-model fields and empty persistent defaults from CAD metadata
   * without overwriting explicit user edits.
   * @param {{ fileName?: string, swMetadata?: any, stepMetadata?: any, activeMaterialName?: string }} [meta]
   */
  function seedFromModelMetadata(meta) {
    const src = meta && typeof meta === 'object' ? meta : {};
    const sw = src.swMetadata && typeof src.swMetadata === 'object' ? src.swMetadata : {};
    const stp = src.stepMetadata && typeof src.stepMetadata === 'object' ? src.stepMetadata : {};
    /** @type {Record<string, string>} */
    const patch = {};

    const inferredTitle = asCleanString(
      sw.title || sw.description || stp.name || stp.description || titleFromFileName(src.fileName || '') || sw.partNumber
    ).trim();
    if (inferredTitle && !userEditedKeys.has('title')) {
      patch.title = inferredTitle;
    }

    const inferredDrawingNo = asCleanString(sw.drawingNo || sw.partNumber || stp.partNumber || '').trim();
    if (inferredDrawingNo && !userEditedKeys.has('drawingNo')) {
      patch.drawingNo = inferredDrawingNo;
    }

    const inferredMaterial = asCleanString(src.activeMaterialName || sw.material || '').trim();
    if (inferredMaterial && !userEditedKeys.has('material')) {
      patch.material = inferredMaterial;
    }

    const seedIfEmpty = (/** @type {string} */ key, /** @type {any} */ candidate) => {
      const cleaned = asCleanString(candidate).trim();
      if (!cleaned) return;
      if (userEditedKeys.has(key)) return;
      if (!state[key] || (key === 'revision' && state[key] === DEFAULT_BRANDING.revision)) {
        patch[key] = cleaned;
      }
    };

    seedIfEmpty('company', sw.company || stp.organization);
    seedIfEmpty('engineer', sw.author || stp.author);
    seedIfEmpty('revision', sw.revision || stp.revision);

    return set(patch, { persist: false, markEdited: false });
  }

  function clearLogo() {
    userEditedKeys.delete('logoDataUrl');
    const changed = state.logoDataUrl !== '';
    state.logoDataUrl = '';
    safePersist(storage, state);
    if (changed) notify(['logoDataUrl']);
    return get();
  }

  function resetModelFields() {
    /** @type {string[]} */
    const changed = [];
    for (const k of MODEL_KEYS) {
      userEditedKeys.delete(k);
      if (state[k] !== DEFAULT_BRANDING[k]) {
        state[k] = DEFAULT_BRANDING[k];
        changed.push(k);
      }
    }
    if (changed.length > 0) notify(changed);
    return get();
  }

  /** @param {(snapshot: Record<string, string>, changedKeys: string[]) => void} fn */
  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }

  return {
    get,
    set,
    seedFromModelMetadata,
    clearLogo,
    resetModelFields,
    subscribe
  };
}

export const brandingStore = createBrandingStore();
export default brandingStore;
