/**
 * QuickLook CAD Studio - Split-Store IndexedDB Model Cache (v3.0 / _v8)
 * Replaces legacy AdminTwin single-store cache with:
 * - Split `meta` ({ key, byteSize, timestamp, format, fileName }) and `payloads` ({ key, meshes, assemblyTree }) stores
 * - `pruneCache()` and `getStats()` strictly read ONLY `meta` (never `payloads.getAll()`)
 * - Real payload byteSize summed from actual TypedArray.byteLength (deduplicated)
 * - Fast content fingerprint keys: `${fileName}_${fileByteLength}_${crc32HeadMidTail}_v8`
 * - Singleton IDBDatabase handle with automatic QuotaExceededError eviction + single retry
 * - Multi-format support (STEP, IGES, BREP, STL, SLDPRT, SLDASM, 3MF, OBJ, PLY, GLB, GLTF)
 */
(function (rootScope) {
  'use strict';

  var DB_NAME = 'QuickLook_ModelCache_v8';
  var DB_VERSION = 1;
  var META_STORE = 'meta';
  var PAYLOAD_STORE = 'payloads';
  var CACHE_KEY_VERSION = 'v8';
  var MAX_CACHE_ENTRIES = 60;
  var MAX_CACHE_BYTES = 300 * 1024 * 1024; // 300 MB cap
  var SAMPLE_CHUNK_BYTES = 4096;

  var SUPPORTED_FORMATS = Object.freeze([
    'STEP', 'IGES', 'BREP', 'STL', 'SLDPRT', 'SLDASM', '3MF', 'OBJ', 'PLY', 'GLB', 'GLTF'
  ]);

  // IEEE 802.3 CRC-32 lookup table
  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function updateCrc32(crc, bytes) {
    var c = crc;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return c;
  }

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
   */
  function computeHeadMidTailCrc32(buffer) {
    var bytes = toUint8View(buffer);
    var len = bytes.length;
    var crc = 0xFFFFFFFF;

    if (len <= SAMPLE_CHUNK_BYTES * 3) {
      crc = updateCrc32(crc, bytes);
    } else {
      var head = bytes.subarray(0, SAMPLE_CHUNK_BYTES);
      var midStart = Math.floor((len - SAMPLE_CHUNK_BYTES) / 2);
      var mid = bytes.subarray(midStart, midStart + SAMPLE_CHUNK_BYTES);
      var tail = bytes.subarray(len - SAMPLE_CHUNK_BYTES, len);
      crc = updateCrc32(crc, head);
      crc = updateCrc32(crc, mid);
      crc = updateCrc32(crc, tail);
    }

    var finalVal = (crc ^ 0xFFFFFFFF) >>> 0;
    return ('00000000' + finalVal.toString(16)).slice(-8);
  }

  /**
   * Build content-addressed cache key: `${fileName}_${fileByteLength}_${crc32HeadMidTail}_v8`.
   */
  function computeCacheKey(fileName, buffer) {
    var bytes = toUint8View(buffer);
    var cleanName = (typeof fileName === 'string' && fileName.trim()) ? fileName.trim() : 'model';
    var crcHex = computeHeadMidTailCrc32(bytes);
    return cleanName + '_' + bytes.byteLength + '_' + crcHex + '_' + CACHE_KEY_VERSION;
  }

  /**
   * Compute actual payload byte size by summing unique TypedArray.byteLength values
   * plus lightweight metadata overhead (never using compressed input file size).
   */
  function computePayloadByteSize(modelData) {
    if (!modelData || typeof modelData !== 'object') return 0;
    var seenBuffers = new Set();
    var totalBytes = 0;

    function addTypedArray(ta) {
      if (!ta || !ArrayBuffer.isView(ta)) return;
      if (ta.buffer && seenBuffers.has(ta.buffer)) {
        // Count subarray slice only if buffer wasn't already fully counted
        return;
      }
      if (ta.buffer) seenBuffers.add(ta.buffer);
      totalBytes += ta.byteLength;
    }

    var meshes = Array.isArray(modelData.meshes) ? modelData.meshes : [];
    for (var i = 0; i < meshes.length; i++) {
      var m = meshes[i];
      if (!m) continue;
      addTypedArray(m.position);
      addTypedArray(m.normal);
      addTypedArray(m.vertexColors);
      addTypedArray(m.index);
      addTypedArray(m.edgeIndices);

      if (Array.isArray(m.edgeFeatures)) {
        for (var j = 0; j < m.edgeFeatures.length; j++) {
          var ef = m.edgeFeatures[j];
          if (ef && ef.points) addTypedArray(ef.points);
          totalBytes += 96;
        }
      }

      if (Array.isArray(m.brepFaces)) {
        for (var f = 0; f < m.brepFaces.length; f++) {
          var bf = m.brepFaces[f];
          if (bf && bf.triangles) addTypedArray(bf.triangles);
          totalBytes += 128;
        }
      }

      totalBytes += 512; // per-mesh metadata overhead
    }

    if (modelData.assemblyTree) {
      try {
        totalBytes += JSON.stringify(modelData.assemblyTree).length * 2;
      } catch (err) {
        totalBytes += 1024;
      }
    }

    return totalBytes;
  }

  function isQuotaExceededError(err) {
    if (!err) return false;
    var name = err.name || '';
    var msg = err.message || '';
    return (
      name === 'QuotaExceededError' ||
      name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014 ||
      msg.indexOf('QuotaExceeded') >= 0
    );
  }

  function normalizeFormat(fmt) {
    var upper = String(fmt || 'STEP').trim().toUpperCase();
    return SUPPORTED_FORMATS.indexOf(upper) >= 0 ? upper : upper;
  }

  // Singleton IndexedDB connection state
  var _customIdbFactory = null;
  var _dbInstance = null;
  var _dbOpenPromise = null;

  function getIndexedDB() {
    if (_customIdbFactory) return _customIdbFactory;
    if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB;
    if (typeof self !== 'undefined' && self.indexedDB) return self.indexedDB;
    if (typeof globalThis !== 'undefined' && globalThis.indexedDB) return globalThis.indexedDB;
    return null;
  }

  function setIndexedDBProvider(factory) {
    closeConnection();
    _customIdbFactory = factory || null;
  }

  function closeConnection() {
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

  function openCacheDB() {
    if (_dbInstance) {
      return Promise.resolve(_dbInstance);
    }
    if (_dbOpenPromise) {
      return _dbOpenPromise;
    }

    var idb = getIndexedDB();
    if (!idb || typeof idb.open !== 'function') {
      return Promise.resolve(null);
    }

    _dbOpenPromise = new Promise(function (resolve) {
      try {
        var req = idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function (e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains(META_STORE)) {
            var metaStore = db.createObjectStore(META_STORE, { keyPath: 'key' });
            metaStore.createIndex('timestamp', 'timestamp', { unique: false });
          }
          if (!db.objectStoreNames.contains(PAYLOAD_STORE)) {
            db.createObjectStore(PAYLOAD_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function (e) {
          var db = e.target.result;
          _dbInstance = db;
          if (typeof db.onclose !== 'undefined') {
            db.onclose = function () {
              if (_dbInstance === db) {
                _dbInstance = null;
                _dbOpenPromise = null;
              }
            };
          }
          if (typeof db.onversionchange !== 'undefined') {
            db.onversionchange = function () {
              closeConnection();
            };
          }
          resolve(db);
        };
        req.onerror = function () {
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
   */
  function touchMetaTimestamp(db, key) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(META_STORE, 'readwrite');
        var store = tx.objectStore(META_STORE);
        var req = store.get(key);
        req.onsuccess = function () {
          if (req.result) {
            req.result.timestamp = Date.now();
            store.put(req.result);
          }
        };
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
        tx.onabort = function () { resolve(false); };
      } catch (err) {
        resolve(false);
      }
    });
  }

  /**
   * Retrieve cached model payload by key and refresh LRU timestamp in `meta`.
   */
  async function getCachedModel(key) {
    if (!key) return null;
    try {
      var db = await openCacheDB();
      if (!db) return null;

      return await new Promise(function (resolve) {
        try {
          var tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readonly');
          var payloadReq = tx.objectStore(PAYLOAD_STORE).get(key);
          var metaReq = tx.objectStore(META_STORE).get(key);
          var payloadResult = null;
          var metaResult = null;

          payloadReq.onsuccess = function () { payloadResult = payloadReq.result || null; };
          metaReq.onsuccess = function () { metaResult = metaReq.result || null; };

          tx.oncomplete = function () {
            if (payloadResult && Array.isArray(payloadResult.meshes)) {
              touchMetaTimestamp(db, key);
              resolve({
                key: key,
                meshes: payloadResult.meshes,
                assemblyTree: payloadResult.assemblyTree || null,
                meshCount: payloadResult.meshCount !== undefined ? payloadResult.meshCount : payloadResult.meshes.length,
                format: (metaResult && metaResult.format) || payloadResult.format || 'STEP',
                fileName: (metaResult && metaResult.fileName) || payloadResult.fileName || '',
                byteSize: (metaResult && metaResult.byteSize) || 0,
                timestamp: (metaResult && metaResult.timestamp) || Date.now()
              });
            } else {
              resolve(null);
            }
          };
          tx.onerror = function () { resolve(null); };
          tx.onabort = function () { resolve(null); };
        } catch (err) {
          resolve(null);
        }
      });
    } catch (err) {
      return null;
    }
  }

  /**
   * Evict oldest entries strictly by reading ONLY the `meta` store (NEVER `payloads.getAll()`),
   * then deleting evicted keys from both `meta` and `payloads`.
   */
  function pruneCache(db, options) {
    var reserveBytes = (options && typeof options.reserveBytes === 'number') ? Math.max(0, options.reserveBytes) : 0;
    var forceEvictFraction = (options && typeof options.forceEvictFraction === 'number') ? options.forceEvictFraction : 0;
    var targetMaxEntries = (options && typeof options.maxEntries === 'number') ? options.maxEntries : MAX_CACHE_ENTRIES;
    var targetMaxBytes = (options && typeof options.maxBytes === 'number') ? options.maxBytes : MAX_CACHE_BYTES;

    return new Promise(function (resolve) {
      if (!db) { resolve(0); return; }
      try {
        var tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
        var metaStore = tx.objectStore(META_STORE);
        var payloadStore = tx.objectStore(PAYLOAD_STORE);
        var req = (typeof metaStore.index === 'function')
          ? metaStore.index('timestamp').getAll()
          : metaStore.getAll();
        var evictedCount = 0;

        req.onsuccess = function () {
          var items = Array.isArray(req.result) ? req.result.slice() : [];
          items.sort(function (a, b) { return (a.timestamp || 0) - (b.timestamp || 0); });

          var totalBytes = 0;
          for (var i = 0; i < items.length; i++) {
            totalBytes += (items[i].byteSize || 0);
          }

          var minEvictions = forceEvictFraction > 0 && items.length > 0
            ? Math.max(1, Math.ceil(items.length * forceEvictFraction))
            : 0;

          while (
            items.length > 0 && (
              evictedCount < minEvictions ||
              items.length >= targetMaxEntries ||
              (totalBytes + reserveBytes) > targetMaxBytes
            )
          ) {
            var oldest = items.shift();
            if (!oldest) break;
            metaStore.delete(oldest.key);
            payloadStore.delete(oldest.key);
            totalBytes -= (oldest.byteSize || 0);
            evictedCount++;
          }
        };

        tx.oncomplete = function () { resolve(evictedCount); };
        tx.onerror = function () { resolve(evictedCount); };
        tx.onabort = function () { resolve(evictedCount); };
      } catch (err) {
        resolve(0);
      }
    });
  }

  function writeEntryAtomically(db, metaRecord, payloadRecord) {
    return new Promise(function (resolve, reject) {
      try {
        var tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
        tx.objectStore(META_STORE).put(metaRecord);
        tx.objectStore(PAYLOAD_STORE).put(payloadRecord);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error('IndexedDB write failed')); };
        tx.onabort = function () { reject(tx.error || new Error('IndexedDB write aborted')); };
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Persist model meshes + assemblyTree into split `meta` and `payloads` stores.
   * Computes real TypedArray byteSize and handles QuotaExceededError by evicting & retrying once.
   */
  async function saveCachedModel(key, modelData, metadataOrHint) {
    if (!key || !modelData || !Array.isArray(modelData.meshes)) return false;

    var db = await openCacheDB();
    if (!db) return false;

    var realByteSize = computePayloadByteSize(modelData);
    if (realByteSize > MAX_CACHE_BYTES) {
      return false;
    }

    var metaOpts = (metadataOrHint && typeof metadataOrHint === 'object') ? metadataOrHint : {};
    var format = normalizeFormat(metaOpts.format || modelData.format || 'STEP');
    var fileName = String(metaOpts.fileName || modelData.fileName || '');

    var metaRecord = {
      key: key,
      byteSize: realByteSize,
      timestamp: Date.now(),
      format: format,
      fileName: fileName
    };

    var payloadRecord = {
      key: key,
      meshes: modelData.meshes,
      assemblyTree: modelData.assemblyTree || null,
      meshCount: modelData.meshCount !== undefined ? modelData.meshCount : modelData.meshes.length,
      format: format,
      fileName: fileName
    };

    await pruneCache(db, { reserveBytes: realByteSize });

    try {
      await writeEntryAtomically(db, metaRecord, payloadRecord);
      return true;
    } catch (err) {
      if (isQuotaExceededError(err)) {
        // Evict half of cached entries (or at least 1) and retry once
        await pruneCache(db, { reserveBytes: realByteSize * 2, forceEvictFraction: 0.5 });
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
  async function getStats() {
    var empty = {
      count: 0,
      totalBytes: 0,
      maxBytes: MAX_CACHE_BYTES,
      maxEntries: MAX_CACHE_ENTRIES,
      entries: []
    };
    var db = await openCacheDB();
    if (!db) return empty;

    return await new Promise(function (resolve) {
      try {
        var tx = db.transaction(META_STORE, 'readonly');
        var req = tx.objectStore(META_STORE).getAll();
        req.onsuccess = function () {
          var items = Array.isArray(req.result) ? req.result : [];
          var totalBytes = 0;
          for (var i = 0; i < items.length; i++) {
            totalBytes += (items[i].byteSize || 0);
          }
          resolve({
            count: items.length,
            totalBytes: totalBytes,
            maxBytes: MAX_CACHE_BYTES,
            maxEntries: MAX_CACHE_ENTRIES,
            entries: items
          });
        };
        req.onerror = function () { resolve(empty); };
      } catch (err) {
        resolve(empty);
      }
    });
  }

  async function clearAllCache() {
    var db = await openCacheDB();
    if (!db) return false;
    return await new Promise(function (resolve) {
      try {
        var tx = db.transaction([META_STORE, PAYLOAD_STORE], 'readwrite');
        tx.objectStore(META_STORE).clear();
        tx.objectStore(PAYLOAD_STORE).clear();
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
        tx.onabort = function () { resolve(false); };
      } catch (err) {
        resolve(false);
      }
    });
  }

  function setupCachePurgeButton() {
    if (typeof document === 'undefined') return;
    var btn = document.getElementById('btn-clearcache');
    if (btn && !btn.dataset.boundCachePurge) {
      btn.dataset.boundCachePurge = '1';
      btn.addEventListener('click', async function () {
        var text = document.getElementById('clearcache-text');
        if (text) text.innerText = 'Purging...';
        var success = await clearAllCache();
        if (text) text.innerText = success ? 'Cleaned!' : 'Error';
        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(success ? 'CAD cache database cleared (0 models).' : 'Failed to clear cache.');
        }
        setTimeout(function () {
          if (text) text.innerText = 'Cache';
        }, 1800);
      });
    }
  }

  var ModelCache = {
    DB_NAME: DB_NAME,
    DB_VERSION: DB_VERSION,
    META_STORE: META_STORE,
    PAYLOAD_STORE: PAYLOAD_STORE,
    CACHE_KEY_VERSION: CACHE_KEY_VERSION,
    MAX_CACHE_ENTRIES: MAX_CACHE_ENTRIES,
    MAX_CACHE_BYTES: MAX_CACHE_BYTES,
    SUPPORTED_FORMATS: SUPPORTED_FORMATS,
    computeHeadMidTailCrc32: computeHeadMidTailCrc32,
    computeCacheKey: computeCacheKey,
    computePayloadByteSize: computePayloadByteSize,
    openCacheDB: openCacheDB,
    closeConnection: closeConnection,
    setIndexedDBProvider: setIndexedDBProvider,
    get: getCachedModel,
    set: saveCachedModel,
    getCachedModel: getCachedModel,
    saveCachedModel: saveCachedModel,
    pruneCache: pruneCache,
    clearAllCache: clearAllCache,
    clear: clearAllCache,
    getStats: getStats,
    getCacheStats: getStats,
    setupCachePurgeButton: setupCachePurgeButton,
    setupUI: setupCachePurgeButton
  };

  if (typeof window !== 'undefined') {
    window.ModelCache = ModelCache;
    window.getCachedModel = getCachedModel;
    window.saveCachedModel = saveCachedModel;
    window.clearAllCache = clearAllCache;
    window.setupCachePurgeButton = setupCachePurgeButton;
    // Backwards-compatible shim for callers not yet migrated from AdminTwin -> ModelCache
    window.AdminTwin = {
      openCacheDB: openCacheDB,
      getCachedModel: getCachedModel,
      saveCachedModel: saveCachedModel,
      pruneCache: pruneCache,
      clearAllCache: clearAllCache,
      getCacheStats: getStats,
      getStats: getStats,
      setupCachePurgeButton: setupCachePurgeButton,
      setupUI: setupCachePurgeButton
    };
  } else if (rootScope) {
    rootScope.ModelCache = ModelCache;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ModelCache;
  }
})(typeof self !== 'undefined' ? self : this);
