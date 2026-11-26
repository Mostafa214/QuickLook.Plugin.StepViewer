'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const REAL_THREE = require('three');
const cadStoreMod = require(path.join(ROOT, 'src/web/core/cadStore.js'));
const { ModelCache } = require(path.join(ROOT, 'src/web/core/modelCache.js'));
const { createAssemblyTree } = require(path.join(ROOT, 'src/web/ui/assemblyTree.js'));

function wrapCadStore(store) {
  return Object.assign(store, {
    EVENTS: cadStoreMod.STANDARD_EVENTS,
    convertFromMm: cadStoreMod.convertFromMm,
    convertToMm: cadStoreMod.convertToMm,
    formatDimension: cadStoreMod.formatDimension,
    getUnitMeta: cadStoreMod.getUnitMeta
  });
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.stack || err.message}`);
  }
}

/**
 * In-memory mock IndexedDB supporting object stores, indexes, transactions,
 * call spying (e.g. payloads.getAll()), and simulated QuotaExceededError.
 */
function createMockIndexedDB(options = {}) {
  const databases = new Map();
  let openCount = 0;
  let quotaFailNext = Boolean(options.failFirstPutWithQuota);
  const spy = {
    payloadsGetAllCalls: 0,
    metaGetAllCalls: 0,
    putAttempts: 0
  };

  function makeReq(executor) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req;
  }

  function createStoreObj(storeName, backingMap, tx) {
    return {
      get: (key) => makeReq(() => {
        const val = backingMap.get(key);
        return val ? Object.assign({}, val) : undefined;
      }),
      put: (val) => makeReq(() => {
        spy.putAttempts++;
        if (storeName === 'payloads' && quotaFailNext) {
          quotaFailNext = false;
          const qErr = new Error('QuotaExceededError: storage full');
          qErr.name = 'QuotaExceededError';
          tx._fail(qErr);
          throw qErr;
        }
        backingMap.set(val.key, val);
        return val.key;
      }),
      delete: (key) => makeReq(() => {
        backingMap.delete(key);
        return undefined;
      }),
      clear: () => makeReq(() => {
        backingMap.clear();
        return undefined;
      }),
      getAll: () => makeReq(() => {
        if (storeName === 'payloads') spy.payloadsGetAllCalls++;
        if (storeName === 'meta') spy.metaGetAllCalls++;
        return Array.from(backingMap.values()).map(v => Object.assign({}, v));
      }),
      index: () => ({
        getAll: () => makeReq(() => {
          if (storeName === 'payloads') spy.payloadsGetAllCalls++;
          if (storeName === 'meta') spy.metaGetAllCalls++;
          return Array.from(backingMap.values()).map(v => Object.assign({}, v));
        })
      }),
      createIndex: () => ({})
    };
  }

  const factory = {
    open: (dbName) => {
      openCount++;
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        let stores = databases.get(dbName);
        const isNew = !stores;
        if (!stores) {
          stores = new Map();
          databases.set(dbName, stores);
        }

        const db = {
          closed: false,
          onclose: null,
          onversionchange: null,
          objectStoreNames: {
            contains: (name) => stores.has(name)
          },
          createObjectStore: (name) => {
            if (!stores.has(name)) stores.set(name, new Map());
            return { createIndex: () => ({}) };
          },
          close: () => {
            db.closed = true;
            if (typeof db.onclose === 'function') db.onclose();
          },
          transaction: (storeNames) => {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            let failedErr = null;
            const tx = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              _fail: (err) => {
                failedErr = err;
                tx.error = err;
              },
              objectStore: (name) => {
                if (!names.includes(name) || !stores.has(name)) {
                  throw new Error(`Store "${name}" not in transaction`);
                }
                return createStoreObj(name, stores.get(name), tx);
              }
            };
            // Resolve transaction after microtasks for inner requests
            setTimeout(() => {
              if (failedErr) {
                if (typeof tx.onerror === 'function') tx.onerror({ target: tx });
              } else if (typeof tx.oncomplete === 'function') {
                tx.oncomplete({ target: tx });
              }
            }, 0);
            return tx;
          }
        };

        req.result = db;
        if (isNew && typeof req.onupgradeneeded === 'function') {
          req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === 'function') {
          req.onsuccess({ target: req });
        }
      });
      return req;
    }
  };

  return {
    factory,
    spy,
    getOpenCount: () => openCount,
    getStoreSnapshot: (dbName, storeName) => {
      const db = databases.get(dbName);
      return db && db.get(storeName) ? new Map(db.get(storeName)) : new Map();
    }
  };
}

async function run() {
  console.log('\n=== Wave 2 Unit Tests: CadStore, ModelCache (_v8) & AssemblyTree ===\n');

  // -------------------------------------------------------------------------
  // CadStore Tests
  // -------------------------------------------------------------------------
  await test('CadStore: Node.js require() succeeds without window or THREE', () => {
    const store = wrapCadStore(cadStoreMod.createCadStore());
    assert.ok(store, 'CadStore must be exported');
    assert.strictEqual(typeof store.get, 'function');
    assert.strictEqual(typeof store.set, 'function');
    assert.strictEqual(typeof store.patch, 'function');
    assert.strictEqual(typeof store.on, 'function');
    assert.strictEqual(typeof store.off, 'function');
    assert.strictEqual(typeof store.emit, 'function');
    assert.strictEqual(store.get('modelGroup'), null, 'THREE-backed state defaults cleanly to null in headless Node');
    assert.strictEqual(store.get('currentUnit'), 'mm');
  });

  await test('CadStore: get/set/patch, standard events & off/unsubscribe work reactively', () => {
    const CadStore = wrapCadStore(cadStoreMod.createCadStore());
    CadStore.reset({ clearListeners: true });

    const requiredEvents = [
      'modelLoaded', 'visibilityChanged', 'ghostChanged', 'explodeChanged',
      'sectionChanged', 'selectionChanged', 'unitChanged', 'themeChanged',
      'displayModeChanged', 'renderRequested', 'analysisModeChanged'
    ];
    for (const evt of requiredEvents) {
      assert.strictEqual(CadStore.EVENTS[evt], evt, `Missing standard event ${evt}`);
    }

    const log = [];
    const unsubUnit = CadStore.on('unitChanged', (p) => log.push(['unit', p]));
    const onSection = (p) => log.push(['section', p]);
    CadStore.on('sectionChanged', onSection);

    CadStore.set('currentUnit', 'in');
    assert.strictEqual(CadStore.get('currentUnit'), 'in');
    assert.strictEqual(log.length, 1);
    assert.strictEqual(log[0][0], 'unit');
    assert.strictEqual(log[0][1].value, 'in');

    // patch updates multiple keys and emits sectionChanged once
    CadStore.patch({ isSectionActive: true, sectionAxis: 'y', sectionFlipped: true });
    assert.strictEqual(CadStore.get('isSectionActive'), true);
    assert.strictEqual(CadStore.get('sectionAxis'), 'y');
    assert.strictEqual(log.filter(x => x[0] === 'section').length, 1);

    unsubUnit();
    CadStore.off('sectionChanged', onSection);
    CadStore.set('currentUnit', 'mm');
    CadStore.set('isSectionActive', false);
    assert.strictEqual(log.length, 2, 'Unsubscribed handlers must not fire');

    // Direct emit for modelLoaded / renderRequested
    let rendered = 0;
    CadStore.once('renderRequested', () => { rendered++; });
    CadStore.emit('renderRequested', { reason: 'test' });
    CadStore.emit('renderRequested', { reason: 'test2' });
    assert.strictEqual(rendered, 1, 'once() listener must fire exactly once');
  });

  await test('CadStore: unit conversion & formatDimension helpers', () => {
    const CadStore = wrapCadStore(cadStoreMod.createCadStore());
    assert.ok(Math.abs(CadStore.convertFromMm(25.4, 'in') - 1.0) < 1e-9);
    assert.ok(Math.abs(CadStore.convertToMm(1.0, 'in') - 25.4) < 1e-9);
    assert.strictEqual(CadStore.formatDimension(25.4, 'in'), '1.000 in');
    assert.strictEqual(CadStore.formatDimension(100, 'cm', 'area'), '1.00 cm²');
    assert.strictEqual(CadStore.formatDimension(1000, 'cm', 'volume'), '1.00 cm³');
    assert.strictEqual(CadStore.formatDimension(12.3456, 'mm', { decimals: 1 }), '12.3 mm');
    assert.strictEqual(CadStore.getUnitMeta('FT').badge, 'FT');
  });

  // -------------------------------------------------------------------------
  // ModelCache (_v8) Tests
  // -------------------------------------------------------------------------
  await test('ModelCache: fast head/mid/tail CRC32 key detects edits at same byteLength', () => {
    const bufA = new Uint8Array(40000);
    bufA.fill(0x41);
    const bufB = new Uint8Array(bufA);
    bufB[20000] = 0x42; // edit in middle chunk

    const keyA = ModelCache.computeCacheKey('bracket.step', bufA);
    const keyB = ModelCache.computeCacheKey('bracket.step', bufB);

    assert.ok(keyA.startsWith('bracket.step_40000_'), `Unexpected key format: ${keyA}`);
    assert.ok(keyA.endsWith('_v8'), `Key must end with _v8: ${keyA}`);
    assert.notStrictEqual(keyA, keyB, 'Middle-byte change must yield distinct cache key');
  });

  await test('ModelCache: split meta/payloads stores, real TypedArray byteSize, singleton DB & meta-only prune/getStats', async () => {
    const _ignored = ModelCache;
    const mockIdb = createMockIndexedDB();
    ModelCache.setIndexedDBProvider(mockIdb.factory);

    const mesh1 = {
      id: 0,
      name: 'Housing',
      position: new Float32Array(300), // 1200 bytes
      normal: new Float32Array(300),   // 1200 bytes
      index: new Uint32Array(100),     // 400 bytes
      edgeIndices: new Uint32Array(40),// 160 bytes
      edgeFeatures: [{ type: 'line', points: new Float32Array(6) }], // 24 bytes
      brepFaces: [{ id: 1, triangles: new Uint32Array(10) }]         // 40 bytes
    };
    const expectedMinTypedArrayBytes = 1200 + 1200 + 400 + 160 + 24 + 40;
    const computedSize = ModelCache.computePayloadByteSize({
      meshes: [mesh1],
      assemblyTree: { name: 'Root', meshes: [0], children: [] }
    });
    assert.ok(computedSize >= expectedMinTypedArrayBytes, `Computed payload size ${computedSize} must include all TypedArrays (>= ${expectedMinTypedArrayBytes})`);

    // Save multiple formats (STEP, STL, 3MF)
    const okStep = await ModelCache.saveCachedModel('partA_100_deadbeef_v8', {
      format: 'STEP',
      fileName: 'partA.step',
      meshes: [mesh1],
      assemblyTree: { name: 'RootAsm', meshes: [0], children: [] }
    }, 100); // intentionally pass tiny compressed hint (100) to verify real byteSize is used
    assert.strictEqual(okStep, true);

    const okStl = await ModelCache.saveCachedModel('partB_200_cafebabe_v8', {
      format: 'STL',
      fileName: 'partB.stl',
      meshes: [mesh1]
    });
    assert.strictEqual(okStl, true);

    const ok3mf = await ModelCache.saveCachedModel('partC_300_12345678_v8', {
      format: '3MF',
      fileName: 'partC.3mf',
      meshes: [mesh1]
    });
    assert.strictEqual(ok3mf, true);

    // Retrieve cached STEP model including assemblyTree
    const hit = await ModelCache.getCachedModel('partA_100_deadbeef_v8');
    assert.ok(hit && hit.meshes.length === 1);
    assert.strictEqual(hit.format, 'STEP');
    assert.strictEqual(hit.assemblyTree.name, 'RootAsm');
    assert.ok(hit.byteSize >= expectedMinTypedArrayBytes, 'Stored byteSize must reflect real TypedArrays, not 100-byte hint');

    // Stats & explicit prune MUST ONLY read meta store, NEVER payloads.getAll()
    const stats = await ModelCache.getStats();
    assert.strictEqual(stats.count, 3);
    assert.ok(stats.totalBytes >= expectedMinTypedArrayBytes * 3);

    const db = await ModelCache.openCacheDB();
    await ModelCache.pruneCache(db, { maxEntries: 2 });

    assert.strictEqual(mockIdb.spy.payloadsGetAllCalls, 0, 'payloads.getAll() must NEVER be called by pruneCache or getStats!');
    assert.ok(mockIdb.spy.metaGetAllCalls >= 2, 'meta.getAll() should be used by pruneCache and getStats');
    assert.strictEqual(mockIdb.getOpenCount(), 1, 'Singleton IDBDatabase handle must be reused (only 1 open() call)');

    const afterPruneStats = await ModelCache.getStats();
    assert.strictEqual(afterPruneStats.count, 1, 'Prune with maxEntries=2 before next insert leaves 1 oldest evicted (len < 2)');
    assert.strictEqual(mockIdb.getStoreSnapshot(ModelCache.DB_NAME, 'payloads').size, 1, 'Evicted keys must be deleted from payloads store too');

    ModelCache.closeConnection();
  });

  await test('ModelCache: handles QuotaExceededError by evicting and retrying once', async () => {
    const _ignored = ModelCache;
    const mockIdb = createMockIndexedDB({ failFirstPutWithQuota: false });
    ModelCache.setIndexedDBProvider(mockIdb.factory);

    const mesh = { id: 0, name: 'Part', position: new Float32Array(30) };
    await ModelCache.saveCachedModel('old_1_aaaaaaaa_v8', { format: 'GLB', fileName: 'old.glb', meshes: [mesh] });

    // Now simulate QuotaExceededError on next save
    const mockQuota = createMockIndexedDB({ failFirstPutWithQuota: true });
    ModelCache.setIndexedDBProvider(mockQuota.factory);
    const saved = await ModelCache.saveCachedModel('new_1_bbbbbbbb_v8', { format: 'OBJ', fileName: 'new.obj', meshes: [mesh] });
    assert.strictEqual(saved, true, 'Save must recover via eviction + single retry on QuotaExceededError');
    const fetched = await ModelCache.getCachedModel('new_1_bbbbbbbb_v8');
    assert.ok(fetched && fetched.format === 'OBJ');
    ModelCache.closeConnection();
  });

  // -------------------------------------------------------------------------
  // AssemblyTree Tests
  // -------------------------------------------------------------------------
  await test('AssemblyTree: hierarchical rendering, search filter, Isolate+Eye sync, userData sync, single edgeGeom dispose & CadStore events', () => {
    // Minimal DOM node with selector support for tree tests
    function createEl(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        value: '',
        innerText: '',
        textContent: '',
        _innerHTML: '',
        style: {},
        dataset: {},
        children: [],
        parentElement: null,
        listeners: {},
        classList: {
          _set: new Set(),
          add: function (...c) { c.forEach(x => x && this._set.add(x)); },
          remove: function (...c) { c.forEach(x => x && this._set.delete(x)); },
          toggle: function (c, force) {
            if (force === undefined) {
              if (this._set.has(c)) { this._set.delete(c); return false; }
              this._set.add(c); return true;
            }
            if (force) this._set.add(c); else this._set.delete(c);
            return !!force;
          },
          contains: function (c) { return this._set.has(c); }
        },
        appendChild: function (child) {
          child.parentElement = el;
          el.children.push(child);
          return child;
        },
        insertBefore: function (child, ref) {
          child.parentElement = el;
          const idx = el.children.indexOf(ref);
          if (idx >= 0) el.children.splice(idx, 0, child);
          else el.children.push(child);
          return child;
        },
        addEventListener: function (evt, fn) {
          if (!el.listeners[evt]) el.listeners[evt] = [];
          el.listeners[evt].push(fn);
        },
        querySelectorAll: function (sel) {
          const out = [];
          const walk = (n) => {
            for (const c of n.children) {
              const cls = (c.className || '').split(/\s+/);
              if (sel.startsWith('.') && (cls.includes(sel.slice(1)) || c.classList.contains(sel.slice(1)))) {
                out.push(c);
              }
              walk(c);
            }
          };
          walk(el);
          return out;
        },
        querySelector: function (sel) {
          return el.querySelectorAll(sel)[0] || null;
        }
      };
      Object.defineProperty(el, 'innerHTML', {
        get: () => el._innerHTML,
        set: (v) => { el._innerHTML = String(v); if (v === '') el.children = []; }
      });
      return el;
    }

    const panel = createEl('div');
    panel.id = 'tree-panel';
    const treeContent = createEl('div');
    treeContent.id = 'tree-content';
    panel.appendChild(treeContent);
    const countBadge = createEl('span');
    countBadge.id = 'tree-body-count';

    const byId = { 'tree-panel': panel, 'tree-content': treeContent, 'tree-body-count': countBadge };
    const doc = {
      getElementById: (id) => {
        if (byId[id]) return byId[id];
        const find = (n) => {
          if (n.id === id) return n;
          for (const c of n.children) {
            const hit = find(c);
            if (hit) return hit;
          }
          return null;
        };
        return find(panel);
      },
      createElement: (tag) => createEl(tag),
      querySelectorAll: () => [],
      querySelector: () => null
    };

    const sandbox = {
      THREE: REAL_THREE,
      console,
      Math,
      Number,
      String,
      Array,
      Object,
      Map,
      Set,
      Uint32Array,
      Float32Array,
      isFinite,
      document: doc,
      window: {}
    };
    sandbox.window = sandbox;
    const store = wrapCadStore(cadStoreMod.createCadStore());
    global.document = doc;
    global.window = sandbox;
    sandbox.CadStore = store;
    sandbox.AssemblyTree = createAssemblyTree({
      store,
      getScene: () => store.get('scene'),
      getModelBodies: () => store.get('modelBodies') || []
    });

    const scene = new REAL_THREE.Scene();
    sandbox.CadStore.set('scene', scene);

    const makeBody = (id, name) => {
      const geom = new REAL_THREE.BoxGeometry(10, 10, 10);
      const mat = new REAL_THREE.MeshStandardMaterial({ color: 0x336699 });
      const mesh = new REAL_THREE.Mesh(geom, mat);
      scene.add(mesh);
      return {
        id,
        name,
        mesh,
        material: mat,
        isHidden: false,
        isGhosted: false,
        data: { volumeMm3: 1000, position: geom.attributes.position.array, brepFaces: [] }
      };
    };

    const b0 = makeBody(0, 'Motor_Housing');
    const b1 = makeBody(1, 'Drive_Shaft');
    const b2 = makeBody(2, 'M6_Bolt');
    sandbox.CadStore.set('modelBodies', [b0, b1, b2]);

    const assemblyTree = {
      name: 'Gearbox_Assembly',
      meshes: [],
      children: [
        { name: 'Powertrain', meshes: [0, 1], children: [] },
        { name: 'Fasteners', meshes: [2], children: [] }
      ]
    };

    sandbox.AssemblyTree.buildModelTree(null, assemblyTree);

    // Verify hierarchical sub-assemblies were rendered
    const subasms = treeContent.querySelectorAll('.tree-subassembly');
    assert.ok(subasms.length >= 2, `Expected nested sub-assembly containers, got ${subasms.length}`);

    // Verify search filter hides non-matching leaves
    sandbox.AssemblyTree.filterTreeNodes('bolt');
    const node0 = doc.getElementById('tree-node-0');
    const node2 = doc.getElementById('tree-node-2');
    assert.strictEqual(node0.style.display, 'none', 'Non-matching body should be hidden by search');
    assert.strictEqual(node2.style.display, '', 'Matching body should remain visible');
    sandbox.AssemblyTree.filterTreeNodes('');

    // Track CadStore events
    const events = [];
    sandbox.CadStore.on('visibilityChanged', (p) => events.push(['vis', p]));
    sandbox.CadStore.on('ghostChanged', (p) => events.push(['ghost', p]));
    sandbox.CadStore.on('selectionChanged', (p) => events.push(['sel', p]));

    // Ghost mode syncs b.mesh.userData.isGhosted
    sandbox.AssemblyTree.setBodyGhostMode(0, true);
    assert.strictEqual(b0.isGhosted, true);
    assert.strictEqual(b0.mesh.userData.isGhosted, true, 'mesh.userData.isGhosted must stay synced');
    assert.ok(events.some(e => e[0] === 'ghost' && e[1].bodyId === 0 && e[1].isGhosted === true));

    // Isolate body 0 -> b1/b2 invisible & userData.isHidden synced
    sandbox.AssemblyTree.isolateBody(0);
    assert.strictEqual(b0.mesh.visible, true);
    assert.strictEqual(b1.mesh.visible, false);
    assert.strictEqual(b1.mesh.userData.isHidden, true);

    // Fix Isolate + Eye desync: clicking Eye to show b1 during isolation must actually make b1 visible & exit isolation
    sandbox.AssemblyTree.setBodyVisibility(1, true);
    assert.strictEqual(sandbox.CadStore.get('isolatedBodyId'), null, 'Isolation must exit cleanly when unhiding another body');
    assert.strictEqual(b1.mesh.visible, true, 'Unhidden body must become visible in scene');
    assert.strictEqual(b1.mesh.userData.isHidden, false);
    assert.strictEqual(b0.mesh.visible, true, 'Previously isolated body stays visible');
    assert.strictEqual(b2.mesh.visible, false, 'Other non-isolated bodies stay hidden');

    // Bulk showAllBodies & hideOtherBodies
    sandbox.AssemblyTree.showAllBodies();
    assert.strictEqual(b0.mesh.visible, true);
    assert.strictEqual(b1.mesh.visible, true);
    assert.strictEqual(b2.mesh.visible, true);

    sandbox.AssemblyTree.hideOtherBodies(2);
    assert.strictEqual(b0.mesh.visible, false);
    assert.strictEqual(b1.mesh.visible, false);
    assert.strictEqual(b2.mesh.visible, true);

    // Double disposal fix for shared edgeGeom in disposeHighlightGroup
    const sharedEdgeGeom = new REAL_THREE.BufferGeometry();
    let disposeCount = 0;
    sharedEdgeGeom.dispose = () => { disposeCount++; };
    const grp = new REAL_THREE.Group();
    grp.add(new REAL_THREE.LineSegments(sharedEdgeGeom, new REAL_THREE.LineBasicMaterial()));
    grp.add(new REAL_THREE.LineSegments(sharedEdgeGeom, new REAL_THREE.LineBasicMaterial()));
    scene.add(grp);
    sandbox.AssemblyTree.disposeHighlightGroup(grp);
    assert.strictEqual(disposeCount, 1, `Shared edgeGeom must be disposed once, got ${disposeCount}`);

    assert.ok(events.some(e => e[0] === 'vis'), 'visibilityChanged event must be emitted');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
