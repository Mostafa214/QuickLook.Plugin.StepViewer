/**
 * QuickLook CAD Studio v4 - Split-Store IndexedDB Model Cache (ModelCache_v8)
 *
 * Features:
 * - Split `meta` ({ key, byteSize, timestamp, format, fileName }) and `payloads` stores
 * - `pruneCache()` and `getStats()` strictly read ONLY `meta` (never `payloads.getAll()`)
 * - Preserves intact `normal`, `vertexColors`, and top-level metadata (`colorSpace`,
 *   `sourceUnit`, `isWatertight`, `isManifold`, `topologyStatus`, `previewPngDataUrl`,
 *   `volumeMm3`, `areaMm2`, `surfaceAreaMm2`, `totalTriangles`, `partCount`, `isMultiBody`, etc.)
 * - Computes exact unique backing `ArrayBuffer` byte sizes
 * - Excludes existing key when pruning on overwrite so overwriting a key never double-counts or self-evicts
 * - Keys `.SLDASM` entries using sibling `.SLDPRT` sizes/hashes when provided
 */

export const DB_NAME = 'QuickLook_ModelCache_v8';
export const DB_VERSION = 1;
export const META_STORE = 'meta';
export const PAYLOAD_STORE = 'payloads';
export const CACHE_KEY_VERSION = 'v8';
export const FEATURE_SCHEMA_VERSION = 2;
export const MAX_CACHE_ENTRIES = 60;
export const MAX_CACHE_BYTES = 300 * 1024 * 1024; // 300 MB cap
const SAMPLE_CHUNK_BYTES = 4096;

export const SUPPORTED_FORMATS = Object.freeze([
  'STEP', 'IGES', 'BREP', 'STL', 'SLDPRT', 'SLDASM', '3MF', 'OBJ', 'PLY', 'GLB', 'GLTF'
]);

const PRESERVED_TOP_LEVEL_KEYS = [
  'colorSpace',
  'sourceUnit',
  'isWatertight',
  'isManifold',
  'topologyStatus',
  'previewPngDataUrl',
  'volumeMm3',
  'areaMm2',
  'surfaceAreaMm2',
  'totalTriangles',
  'partCount',
  'isMultiBody',
  'elapsedMs',
  'bufferSize',
  'wasmSource',
  'siblingManifest',
  'swMetadata',
  'featureTree',
  'featureSchemaVersion'
];

// IEEE 802.3 CRC-32 lookup table
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/** @param {number} crc @param {Uint8Array} bytes */
function updateCrc32(crc, bytes) {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return c;
}

/** @param {string} str */
function crc32String(str) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    c = CRC_TABLE[(c ^ (code & 0xFF)) & 0xFF] ^ (c >>> 8);
    if (code > 0xFF) {
      c = CRC_TABLE[(c ^ ((code >>> 8) & 0xFF)) & 0xFF] ^ (c >>> 8);
    }
  }
  return ('00000000' + ((c ^ 0xFFFFFFFF) >>> 0).toString(16)).slice(-8);
}

/** @param {ArrayBuffer|ArrayBufferView|null|undefined} buffer */
function toUint8View(buffer) {
  if (!buffer) return new Uint8Array(0);
  if (buffer instanceof Uint8Array) return buffer;
  if (ArrayBuffer.isView(buffer)) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  if (buffer instanceof ArrayBuffer) {
    return new Uint8Array(buffer);
  }
  return new Uint8Array(0);
}

/**
 * Compute fast CRC-32 fingerprint over head (4KB), middle (4KB), and tail (4KB) of file buffer.
 * @param {ArrayBuffer|ArrayBufferView|null|undefined} buffer
 * @returns {string}
 */
export function computeHeadMidTailCrc32(buffer) {
  const bytes = toUint8View(buffer);
  const len = bytes.length;
  let crc = 0xFFFFFFFF;

  if (len <= SAMPLE_CHUNK_BYTES * 3) {
    crc = updateCrc32(crc, bytes);
  } else {
    const head = bytes.subarray(0, SAMPLE_CHUNK_BYTES);
    const midStart = Math.floor((len - SAMPLE_CHUNK_BYTES) / 2);
    const mid = bytes.subarray(midStart, midStart + SAMPLE_CHUNK_BYTES);
    const tail = bytes.subarray(len - SAMPLE_CHUNK_BYTES, len);
    crc = updateCrc32(crc, head);
    crc = updateCrc32(crc, mid);
    crc = updateCrc32(crc, tail);
  }

  const finalVal = (crc ^ 0xFFFFFFFF) >>> 0;
  return ('00000000' + finalVal.toString(16)).slice(-8);
}

/**
 * Normalize a sibling manifest (for `.SLDASM` -> `.SLDPRT` dependencies) into a deterministic fingerprint.
 * Accepts an array of `{ name, size?, byteLength?, hash?, crc32?, buffer? }`, a Map, or a plain Record.
 * @param {any} siblings
 * @returns {string}
 */
export function computeSiblingFingerprint(siblings) {
  if (!siblings) return '';
  /** @type {Array<{name:string, size:number, hash:string}>} */
  const entries = [];

  if (Array.isArray(siblings)) {
    for (let i = 0; i < siblings.length; i++) {
      const item = siblings[i];
      if (!item || typeof item !== 'object') continue;
      const name = String(item.name || item.fileName || '').trim().toLowerCase();
      if (!name) continue;
      let size = Number(item.size !== undefined ? item.size : item.byteLength);
      let hash = item.hash !== undefined ? String(item.hash) : (item.crc32 !== undefined ? String(item.crc32) : '');
      if (item.buffer) {
        const view = toUint8View(item.buffer);
        if (!isFinite(size)) size = view.byteLength;
        if (!hash) hash = computeHeadMidTailCrc32(view);
      }
      entries.push({ name, size: isFinite(size) ? size : 0, hash });
    }
  } else if (siblings instanceof Map) {
    siblings.forEach((val, key) => {
      const name = String(key || '').trim().toLowerCase();
      if (!name) return;
      if (val && typeof val === 'object' && !(val instanceof ArrayBuffer) && !ArrayBuffer.isView(val)) {
        const size = Number(val.size !== undefined ? val.size : val.byteLength);
        const hash = val.hash !== undefined ? String(val.hash) : (val.crc32 !== undefined ? String(val.crc32) : '');
        entries.push({ name, size: isFinite(size) ? size : 0, hash });
      } else if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) {
        const view = toUint8View(val);
        entries.push({ name, size: view.byteLength, hash: computeHeadMidTailCrc32(view) });
      } else {
        entries.push({ name, size: Number(val) || 0, hash: '' });
      }
    });
  } else if (typeof siblings === 'object') {
    for (const key of Object.keys(siblings)) {
      const val = siblings[key];
      const name = String(key || '').trim().toLowerCase();
      if (!name) continue;
      if (val && typeof val === 'object' && !(val instanceof ArrayBuffer) && !ArrayBuffer.isView(val)) {
        const size = Number(val.size !== undefined ? val.size : val.byteLength);
        const hash = val.hash !== undefined ? String(val.hash) : (val.crc32 !== undefined ? String(val.crc32) : '');
        entries.push({ name, size: isFinite(size) ? size : 0, hash });
      } else if (val instanceof ArrayBuffer || ArrayBuffer.isView(val)) {
        const view = toUint8View(val);
        entries.push({ name, size: view.byteLength, hash: computeHeadMidTailCrc32(view) });
      } else {
        entries.push({ name, size: Number(val) || 0, hash: '' });
      }
    }
  }

  if (entries.length === 0) return '';
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const canonical = entries.map((e) => `${e.name}:${e.size}:${e.hash}`).join('|');
  return crc32String(canonical);
}

/**
 * Build content-addressed cache key:
 * - Standard files: `${fileName}_${fileByteLength}_${crc32HeadMidTail}_v8`
 * - `.SLDASM` (or any file with sibling dependencies): `${fileName}_${fileByteLength}_${crc32HeadMidTail}_sib${sibHash}_v8`
 * @param {string} fileName
 * @param {ArrayBuffer|ArrayBufferView|null|undefined} buffer
 * @param {any} [siblings]
 * @returns {string}
 */
export function computeCacheKey(fileName, buffer, siblings) {
  const bytes = toUint8View(buffer);
  const cleanName = (typeof fileName === 'string' && fileName.trim()) ? fileName.trim() : 'model';
  const crcHex = computeHeadMidTailCrc32(bytes);
  const sibHash = computeSiblingFingerprint(siblings);
  if (sibHash) {
    return `${cleanName}_${bytes.byteLength}_${crcHex}_sib${sibHash}_${CACHE_KEY_VERSION}`;
  }
  return `${cleanName}_${bytes.byteLength}_${crcHex}_${CACHE_KEY_VERSION}`;
}

/**
 * Compute exact unique backing `ArrayBuffer` byte sizes across all TypedArrays in `modelData`
 * plus lightweight metadata overhead (never using compressed input file size).
 * @param {any} modelData
 * @returns {number}
 */
export function computePayloadByteSize(modelData) {
  if (!modelData || typeof modelData !== 'object') return 0;
  /** @type {Set<ArrayBufferLike>} */
  const seenBuffers = new Set();
  let totalBytes = 0;

  /** @param {any} ta */
  function addBufferLike(ta) {
    if (!ta) return;
    if (ta instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && ta instanceof SharedArrayBuffer)) {
      if (!seenBuffers.has(ta)) {
        seenBuffers.add(ta);
        totalBytes += ta.byteLength;
      }
      return;
    }
    if (ArrayBuffer.isView(ta) && ta.buffer) {
      if (!seenBuffers.has(ta.buffer)) {
        seenBuffers.add(ta.buffer);
        totalBytes += ta.buffer.byteLength;
      }
    }
  }

  const meshes = Array.isArray(modelData.meshes) ? modelData.meshes : [];
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (!m) continue;
    addBufferLike(m.position);
    addBufferLike(m.normal);
    addBufferLike(m.vertexColors);
    addBufferLike(m.index);
    addBufferLike(m.edgeIndices);
    addBufferLike(m.uv);

    if (Array.isArray(m.edgeFeatures)) {
      for (let j = 0; j < m.edgeFeatures.length; j++) {
        const ef = m.edgeFeatures[j];
        if (ef && ef.points) addBufferLike(ef.points);
        totalBytes += 96;
      }
    }

    if (Array.isArray(m.brepFaces)) {
      for (let f = 0; f < m.brepFaces.length; f++) {
        const bf = m.brepFaces[f];
        if (bf && bf.triangles) addBufferLike(bf.triangles);
        totalBytes += 128;
      }
    }

    totalBytes += 512; // per-mesh metadata overhead
  }

  if (modelData.assemblyTree) {
    try {
      totalBytes += JSON.stringify(modelData.assemblyTree).length * 2;
    } catch {
      totalBytes += 1024;
    }
  }

  if (modelData.swMetadata) {
    try {
      totalBytes += JSON.stringify(modelData.swMetadata).length * 2;
    } catch {
      totalBytes += 1024;
    }
  }

  if (modelData.featureTree) {
    try {
      totalBytes += JSON.stringify(modelData.featureTree).length * 2;
    } catch {
      totalBytes += 1024;
    }
  }

  if (typeof modelData.previewPngDataUrl === 'string') {
    totalBytes += modelData.previewPngDataUrl.length * 2;
  }

  return totalBytes;
}

/** @param {any} err */
function isQuotaExceededError(err) {
  if (!err) return false;
  const name = err.name || '';
  const msg = err.message || '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    msg.indexOf('QuotaExceeded') >= 0
  );
}

/** @param {any} fmt */
function normalizeFormat(fmt) {
  const upper = String(fmt || 'STEP').trim().toUpperCase();
  return SUPPORTED_FORMATS.indexOf(upper) >= 0 ? upper : upper;
}

// Singleton IndexedDB connection state
/** @type {any} */
let _customIdbFactory = null;
/** @type {IDBDatabase|null} */
let _dbInstance = null;
/** @type {Promise<IDBDatabase|null>|null} */
let _dbOpenPromise = null;

function getIndexedDB() {
  if (_customIdbFactory) return _customIdbFactory;
  if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB;
  if (typeof self !== 'undefined' && self.indexedDB) return self.indexedDB;
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB) return globalThis.indexedDB;
  return null;
}

/** @param {any} factory */
export function setIndexedDBProvider(factory) {
  closeConnection();
  _customIdbFactory = factory || null;
}

export function closeConnection() {
  if (_dbInstance && typeof _dbInstance.close === 'function') {
    try {
      _dbInstance.close();
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[ModelCache] Error closing IndexedDB connection:', err && err.message ? err.message : err);
      }
    }
  }
  _dbInstance = null;
  _dbOpenPromise = null;
}

/** @returns {Promise<IDBDatabase|null>} */
export function openCacheDB() {
  if (_dbInstance) {
    return Promise.resolve(_dbInstance);
  }
  if (_dbOpenPromise) {
    return _dbOpenPromise;
  }

  const idb = getIndexedDB();
  if (!idb || typeof idb.open !== 'function') {
    return Promise.resolve(null);
  }

  _dbOpenPromise = new Promise((resolve) => {
    try {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (/** @type {any} */ e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(META_STORE)) {
          const metaStore = db.createObjectStore(META_STORE, { keyPath: 'key' });
          metaStore.createIndex('timestamp', 'timestamp', { unique: false });
        }
        if (!db.objectStoreNames.contains(PAYLOAD_STORE)) {
          db.createObjectStore(PAYLOAD_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = (/** @type {any} */ e) => {
        const db = e.target.result;
        _dbInstance = db;
        if (typeof db.onclose !== 'undefined') {
          db.onclose = () => {
            if (_dbInstance === db) {
              _dbInstance = null;
              _dbOpenPromise = null;
            }
          };
        }
        if (typeof db.onversionchange !== 'undefined') {
          db.onversionchange = () => {
            closeConnection();
          };
        }
        resolve(db);
      };
      req.onerror = () => {
        _dbOpenPromise = null;
        resolve(null);
      };
    } catch (err) {
      _dbOpenPromise = null;
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[ModelCache] Failed opening IndexedDB:', err && err.message ? err.message : err);
      }
      resolve(null);
    }
  });

  return _dbOpenPromise;
}

/**
 * Touch timestamp in `meta` store only (never reads or rewrites large `payloads`).
 * @param {IDBDatabase} db @param {string} key
 */
function touchMetaTimestamp(db, key) {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readwrite');
      const store = tx.objectStore(META_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        if (req.result) {
          req.result.timestamp = Date.now();
          store.put(req.result);
        }
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Retrieve cached model payload by key and refresh LRU timestamp in `meta`.
 * Preserves intact `normal`, `vertexColors`, and all top-level metadata fields.
 * @param {string} key
 */
export async function getCachedModel(key) {
  if (!key) return null;
  try {
    const db = await openCacheDB();
    if (!db) return null;

    return await new Promise((resolve) => {
      try {
        const tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readonly');
        const payloadReq = tx.objectStore(PAYLOAD_STORE).get(key);
        const metaReq = tx.objectStore(META_STORE).get(key);
        /** @type {any} */
        let payloadResult = null;
        /** @type {any} */
        let metaResult = null;

        payloadReq.onsuccess = () => { payloadResult = payloadReq.result || null; };
        metaReq.onsuccess = () => { metaResult = metaReq.result || null; };

        tx.oncomplete = () => {
          if (payloadResult && Array.isArray(payloadResult.meshes)) {
            touchMetaTimestamp(db, key);
            /** @type {Record<string, any>} */
            const restored = {
              key,
              meshes: payloadResult.meshes,
              assemblyTree: payloadResult.assemblyTree || null,
              meshCount: payloadResult.meshCount !== undefined ? payloadResult.meshCount : payloadResult.meshes.length,
              format: (metaResult && metaResult.format) || payloadResult.format || 'STEP',
              fileName: (metaResult && metaResult.fileName) || payloadResult.fileName || '',
              byteSize: (metaResult && metaResult.byteSize) || 0,
              timestamp: (metaResult && metaResult.timestamp) || Date.now()
            };
            for (const field of PRESERVED_TOP_LEVEL_KEYS) {
              if (payloadResult[field] !== undefined) {
                restored[field] = payloadResult[field];
              }
            }
            resolve(restored);
          } else {
            resolve(null);
          }
        };
        tx.onerror = () => resolve(null);
        tx.onabort = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

/**
 * Evict oldest entries strictly by reading ONLY the `meta` store (NEVER `payloads.getAll()`),
 * then deleting evicted keys from both `meta` and `payloads`.
 * Excludes `options.excludeKey` from byte-budget and entry-count calculations (safe overwrite).
 * @param {IDBDatabase|null} db
 * @param {{ reserveBytes?: number, forceEvictFraction?: number, maxEntries?: number, maxBytes?: number, excludeKey?: string }} [options]
 * @returns {Promise<number>}
 */
export function pruneCache(db, options) {
  const reserveBytes = (options && typeof options.reserveBytes === 'number') ? Math.max(0, options.reserveBytes) : 0;
  const forceEvictFraction = (options && typeof options.forceEvictFraction === 'number') ? options.forceEvictFraction : 0;
  const targetMaxEntries = (options && typeof options.maxEntries === 'number') ? options.maxEntries : MAX_CACHE_ENTRIES;
  const targetMaxBytes = (options && typeof options.maxBytes === 'number') ? options.maxBytes : MAX_CACHE_BYTES;
  const excludeKey = (options && typeof options.excludeKey === 'string') ? options.excludeKey : '';

  return new Promise((resolve) => {
    if (!db) { resolve(0); return; }
    try {
      const tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
      const metaStore = tx.objectStore(META_STORE);
      const payloadStore = tx.objectStore(PAYLOAD_STORE);
      const req = (typeof metaStore.index === 'function')
        ? metaStore.index('timestamp').getAll()
        : metaStore.getAll();
      let evictedCount = 0;

      req.onsuccess = () => {
        const allItems = Array.isArray(req.result) ? req.result.slice() : [];
        // Exclude the key being overwritten from both byte/entry accounting and eviction candidates
        const items = excludeKey ? allItems.filter((it) => it && it.key !== excludeKey) : allItems;
        items.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

        let totalBytes = 0;
        for (let i = 0; i < items.length; i++) {
          totalBytes += (items[i].byteSize || 0);
        }

        const minEvictions = forceEvictFraction > 0 && items.length > 0
          ? Math.max(1, Math.ceil(items.length * forceEvictFraction))
          : 0;

        while (
          items.length > 0 && (
            evictedCount < minEvictions ||
            items.length >= targetMaxEntries ||
            (totalBytes + reserveBytes) > targetMaxBytes
          )
        ) {
          const oldest = items.shift();
          if (!oldest) break;
          metaStore.delete(oldest.key);
          payloadStore.delete(oldest.key);
          totalBytes -= (oldest.byteSize || 0);
          evictedCount++;
        }
      };

      tx.oncomplete = () => resolve(evictedCount);
      tx.onerror = () => resolve(evictedCount);
      tx.onabort = () => resolve(evictedCount);
    } catch {
      resolve(0);
    }
  });
}

/** @param {IDBDatabase} db @param {any} metaRecord @param {any} payloadRecord */
function writeEntryAtomically(db, metaRecord, payloadRecord) {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
      tx.objectStore(META_STORE).put(metaRecord);
      tx.objectStore(PAYLOAD_STORE).put(payloadRecord);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB write aborted'));
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Persist model meshes + assemblyTree + intact metadata into split `meta` and `payloads` stores.
 * Computes exact unique backing ArrayBuffer byteSize, excludes existing key when pruning on overwrite,
 * and handles QuotaExceededError by evicting & retrying once.
 * @param {string} key
 * @param {any} modelData
 * @param {any} [metadataOrHint]
 */
export async function saveCachedModel(key, modelData, metadataOrHint) {
  if (!key || !modelData || !Array.isArray(modelData.meshes)) return false;

  const db = await openCacheDB();
  if (!db) return false;

  const realByteSize = computePayloadByteSize(modelData);
  if (realByteSize > MAX_CACHE_BYTES) {
    return false;
  }

  const metaOpts = (metadataOrHint && typeof metadataOrHint === 'object') ? metadataOrHint : {};
  const format = normalizeFormat(metaOpts.format || modelData.format || 'STEP');
  const fileName = String(metaOpts.fileName || modelData.fileName || '');

  const metaRecord = {
    key,
    byteSize: realByteSize,
    timestamp: Date.now(),
    format,
    fileName
  };

  /** @type {Record<string, any>} */
  const payloadRecord = {
    key,
    meshes: modelData.meshes,
    assemblyTree: modelData.assemblyTree || null,
    meshCount: modelData.meshCount !== undefined ? modelData.meshCount : modelData.meshes.length,
    format,
    fileName
  };

  for (const field of PRESERVED_TOP_LEVEL_KEYS) {
    if (modelData[field] !== undefined) {
      payloadRecord[field] = modelData[field];
    } else if (metaOpts[field] !== undefined) {
      payloadRecord[field] = metaOpts[field];
    }
  }
  if (payloadRecord.partCount === undefined) {
    payloadRecord.partCount = modelData.meshes.length;
  }
  if (payloadRecord.featureSchemaVersion === undefined) {
    payloadRecord.featureSchemaVersion = FEATURE_SCHEMA_VERSION;
  }

  await pruneCache(db, { reserveBytes: realByteSize, excludeKey: key });

  try {
    await writeEntryAtomically(db, metaRecord, payloadRecord);
    return true;
  } catch (err) {
    if (isQuotaExceededError(err)) {
      await pruneCache(db, { reserveBytes: realByteSize * 2, forceEvictFraction: 0.5, excludeKey: key });
      try {
        await writeEntryAtomically(db, metaRecord, payloadRecord);
        return true;
      } catch (retryErr) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[ModelCache] Cache write skipped after quota retry:', retryErr && retryErr.message ? retryErr.message : retryErr);
        }
        return false;
      }
    }
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[ModelCache] Cache write failed:', err && err.message ? err.message : err);
    }
    return false;
  }
}

/**
 * Read cache utilization statistics strictly from the `meta` store (never `payloads`).
 */
export async function getStats() {
  const empty = {
    count: 0,
    totalBytes: 0,
    maxBytes: MAX_CACHE_BYTES,
    maxEntries: MAX_CACHE_ENTRIES,
    entries: /** @type {any[]} */ ([])
  };
  const db = await openCacheDB();
  if (!db) return empty;

  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? req.result : [];
        let totalBytes = 0;
        for (let i = 0; i < items.length; i++) {
          totalBytes += (items[i].byteSize || 0);
        }
        resolve({
          count: items.length,
          totalBytes,
          maxBytes: MAX_CACHE_BYTES,
          maxEntries: MAX_CACHE_ENTRIES,
          entries: items
        });
      };
      req.onerror = () => resolve(empty);
    } catch {
      resolve(empty);
    }
  });
}

export async function clearAllCache() {
  const db = await openCacheDB();
  if (!db) return false;
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
      tx.objectStore(META_STORE).clear();
      tx.objectStore(PAYLOAD_STORE).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export function setupCachePurgeButton() {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('btn-clearcache');
  if (btn && !btn.dataset.boundCachePurge) {
    btn.dataset.boundCachePurge = '1';
    btn.addEventListener('click', async () => {
      const text = document.getElementById('clearcache-text');
      if (text) text.innerText = 'Purging...';
      const success = await clearAllCache();
      if (text) text.innerText = success ? 'Cleaned!' : 'Error';
      const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
      if (win && typeof win.showToast === 'function') {
        win.showToast(success ? 'CAD cache database cleared (0 models).' : 'Failed to clear cache.');
      }
      setTimeout(() => {
        if (text) text.innerText = 'Cache';
      }, 1800);
    });
  }
}

export const ModelCache = {
  DB_NAME,
  DB_VERSION,
  META_STORE,
  PAYLOAD_STORE,
  CACHE_KEY_VERSION,
  FEATURE_SCHEMA_VERSION,
  MAX_CACHE_ENTRIES,
  MAX_CACHE_BYTES,
  SUPPORTED_FORMATS,
  computeHeadMidTailCrc32,
  computeSiblingFingerprint,
  computeCacheKey,
  computePayloadByteSize,
  openCacheDB,
  closeConnection,
  setIndexedDBProvider,
  get: getCachedModel,
  set: saveCachedModel,
  getCachedModel,
  saveCachedModel,
  pruneCache,
  clearAllCache,
  clear: clearAllCache,
  getStats,
  getCacheStats: getStats,
  setupCachePurgeButton,
  setupUI: setupCachePurgeButton
};

export default ModelCache;
