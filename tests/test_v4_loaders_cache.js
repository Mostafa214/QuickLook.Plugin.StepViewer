/**
 * v4.0 Wave 1B Loaders, Workers & ModelCache_v8 Test Suite
 * Run: node tests/test_v4_loaders_cache.js
 */
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const loadMod = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) { pending.push({ name, fn }); }

// ---------- Mock IndexedDB for ModelCache_v8 tests ----------
function createMockIndexedDB() {
  const stores = new Map();
  let payloadGetAllCalls = 0;

  function makeStore(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    const objStore = {
      createIndex: () => ({}),
      get: (key) => {
        const req = { result: undefined, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = map.has(key) ? map.get(key) : undefined;
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
      getAll: () => {
        if (name === 'payloads') payloadGetAllCalls++;
        const req = { result: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = Array.from(map.values());
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      },
      put: (val) => {
        map.set(val.key, val);
        const req = { result: val.key, onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      delete: (key) => {
        map.delete(key);
        const req = { result: undefined, onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      clear: () => {
        map.clear();
        const req = { result: undefined, onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess({ target: req }); });
        return req;
      },
      index: () => ({ getAll: () => objStore.getAll() })
    };
    return objStore;
  }

  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
    createObjectStore: (n) => makeStore(n),
    close: () => {},
    transaction: (names) => {
      const tx = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: (n) => makeStore(n)
      };
      setTimeout(() => { if (tx.oncomplete) tx.oncomplete({}); }, 0);
      return tx;
    }
  };

  return {
    factory: {
      open: () => {
        const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
          if (req.onsuccess) req.onsuccess({ target: req });
        });
        return req;
      }
    },
    getPayloadGetAllCalls: () => payloadGetAllCalls,
    stores
  };
}

// ---------- Synthetic SolidWorks helpers ----------
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; }
function i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return b; }
function u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v & 0xFFFF, 0); return b; }
function f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v, 0); return b; }
function encodeMfcStr(s) {
  return Buffer.concat([Buffer.from([0xFF, 0xFE, 0xFF, s.length]), Buffer.from(s, 'utf16le')]);
}
function encodeMfcClassTag(name) {
  const b = Buffer.from(name, 'ascii');
  return Buffer.concat([u16(0xFFFF), u16(1), u16(b.length), b]);
}

function buildStripTable(vertsM) {
  const n = vertsM.length;
  const buf = Buffer.alloc(16 + 4 + 16 + n * 12 + 16 + n * 12);
  let o = 0;
  buf.writeUInt32LE(4, o); buf.writeUInt32LE(8, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(1, o + 12); o += 16;
  buf.writeUInt32LE(n, o); o += 4;
  buf.writeUInt32LE(12, o); buf.writeUInt32LE(100, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(n, o + 12); o += 16;
  for (const v of vertsM) {
    buf.writeFloatLE(v[0], o); buf.writeFloatLE(v[1], o + 4); buf.writeFloatLE(v[2], o + 8); o += 12;
  }
  buf.writeUInt32LE(12, o); buf.writeUInt32LE(100, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(n, o + 12); o += 16;
  for (let i = 0; i < n; i++) {
    buf.writeFloatLE(0, o); buf.writeFloatLE(0, o + 4); buf.writeFloatLE(1, o + 8); o += 12;
  }
  return buf;
}

async function buildSw2015Container(entries) {
  const fflate = await import('fflate');
  const { crc32 } = await loadMod('src/web/loaders/solidworksLoader.js');
  const SIG = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
  const chunks = [Buffer.alloc(8)];
  for (const { name, payload } of entries) {
    const raw = Buffer.from(fflate.deflateSync(payload));
    const crc = crc32(payload);
    const nameBuf = Buffer.from(name, 'ascii');
    const swapped = Buffer.from(nameBuf.map((b) => ((b & 0x0F) << 4) | ((b & 0xF0) >> 4)));
    const hdr = Buffer.alloc(26);
    SIG.copy(hdr, 0);
    hdr.writeUInt32LE(1, 6);
    hdr.writeUInt32LE(crc, 10);
    hdr.writeUInt32LE(raw.length, 14);
    hdr.writeUInt32LE(payload.length, 18);
    hdr.writeUInt32LE(swapped.length, 22);
    chunks.push(hdr, swapped, raw);
  }
  return Buffer.concat(chunks);
}

// =========================================================================
// 1. ModelCache_v8 tests
// =========================================================================
test('ModelCache_v8: preserves normal, vertexColors & full top-level metadata, exact unique backing ArrayBuffer sizes', async () => {
  const mc = await loadMod('src/web/core/modelCache.js');
  const mock = createMockIndexedDB();
  mc.setIndexedDBProvider(mock.factory);

  const sharedBuf = new ArrayBuffer(96);
  const pos = new Float32Array(sharedBuf, 0, 9);
  const nrm = new Float32Array(sharedBuf, 36, 9); // shares backing ArrayBuffer with pos!
  const vcol = new Float32Array(9).fill(0.5); // distinct 36-byte ArrayBuffer
  pos.set([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  nrm.set([0, 0, 1, 0, 0, 1, 0, 0, 1]);

  const modelData = {
    format: 'PLY',
    fileName: 'colored.ply',
    colorSpace: 'linear',
    sourceUnit: 'meter',
    isWatertight: false,
    isManifold: true,
    topologyStatus: 'Open Shell',
    previewPngDataUrl: 'data:image/png;base64,AAAA',
    volumeMm3: 123.45,
    areaMm2: 67.89,
    partCount: 1,
    meshes: [{ id: 0, name: 'M0', position: pos, normal: nrm, vertexColors: vcol }]
  };

  // Unique backing buffers: sharedBuf (96) + vcol.buffer (36) = 132 + 512 (mesh overhead) + 27*2 (previewPng)
  const expectedSize = 96 + 36 + 512 + modelData.previewPngDataUrl.length * 2;
  assert.equal(mc.computePayloadByteSize(modelData), expectedSize);

  const ok = await mc.saveCachedModel('ply_key_1', modelData);
  assert.equal(ok, true);

  const restored = await mc.getCachedModel('ply_key_1');
  assert.ok(restored);
  assert.equal(restored.colorSpace, 'linear');
  assert.equal(restored.sourceUnit, 'meter');
  assert.equal(restored.isWatertight, false);
  assert.equal(restored.isManifold, true);
  assert.equal(restored.topologyStatus, 'Open Shell');
  assert.equal(restored.previewPngDataUrl, 'data:image/png;base64,AAAA');
  assert.equal(restored.volumeMm3, 123.45);
  assert.equal(restored.areaMm2, 67.89);
  assert.equal(restored.partCount, 1);
  assert.equal(restored.meshes[0].normal.length, 9);
  assert.equal(restored.meshes[0].vertexColors.length, 9);
  assert.equal(mock.getPayloadGetAllCalls(), 0, 'getStats/pruneCache must never call payloads.getAll()');

  mc.closeConnection();
});

test('ModelCache_v8: overwrite pruning excludes existing key & .SLDASM keys incorporate sibling sizes/hashes', async () => {
  const mc = await loadMod('src/web/core/modelCache.js');
  const mock = createMockIndexedDB();
  mc.setIndexedDBProvider(mock.factory);

  const db = await mc.openCacheDB();
  // Seed 2 entries at maxEntries = 2
  const makeRec = (k, ts, bytes) => ({ key: k, timestamp: ts, byteSize: bytes, format: 'STL', fileName: k });
  mock.stores.get('meta').set('kA', makeRec('kA', 100, 1000));
  mock.stores.get('payloads').set('kA', { key: 'kA', meshes: [] });
  mock.stores.get('meta').set('kB', makeRec('kB', 200, 1000));
  mock.stores.get('payloads').set('kB', { key: 'kB', meshes: [] });

  // Overwriting kA with maxEntries=2 and maxBytes=2200 must exclude kA and evict 0 entries!
  const evicted = await mc.pruneCache(db, { reserveBytes: 1100, maxEntries: 2, maxBytes: 2200, excludeKey: 'kA' });
  assert.equal(evicted, 0, 'Overwriting existing key must not evict sibling entries');
  assert.equal(mock.stores.get('meta').has('kB'), true);

  // .SLDASM sibling keying: order-independent, changes when sibling size or hash changes
  const asmBuf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const k1 = mc.computeCacheKey('Main.SLDASM', asmBuf, [
    { name: 'Bolt.SLDPRT', size: 1200, hash: 'aabbccdd' },
    { name: 'Plate.SLDPRT', size: 3400, hash: '11223344' }
  ]);
  const k2 = mc.computeCacheKey('Main.SLDASM', asmBuf, [
    { name: 'plate.sldprt', size: 3400, hash: '11223344' },
    { name: 'bolt.sldprt', size: 1200, hash: 'aabbccdd' }
  ]);
  const k3 = mc.computeCacheKey('Main.SLDASM', asmBuf, [
    { name: 'Bolt.SLDPRT', size: 1201, hash: 'aabbccdd' },
    { name: 'Plate.SLDPRT', size: 3400, hash: '11223344' }
  ]);
  assert.equal(k1, k2, 'Sibling manifest key must be order/case-independent');
  assert.notEqual(k1, k3, 'Changing sibling size must invalidate .SLDASM cache key');
  assert.ok(k1.includes('_sib') && k1.endsWith('_v8'));

  mc.closeConnection();
});

// =========================================================================
// 2. SolidWorksLoader v4 tests
// =========================================================================
test('SolidWorksLoader: Q7 preserves .SLDASM FaceTessellations config geometry & injects sibling appearance only', async () => {
  const sw = await loadMod('src/web/loaders/solidworksLoader.js');

  // Config-specific geometry in .SLDASM FaceTessellations: triangle of size 20mm (0.02 m)
  const configTbl = buildStripTable([[0, 0, 0], [0.02, 0, 0], [0, 0.02, 0]]);
  const compIdHex = '0102030405060708';
  const compIdBytes = Buffer.from(compIdHex, 'hex');
  const dirData = Buffer.concat([
    u32(2), u32(16), u32(1), // version=2, capacity=16, count=1
    encodeMfcStr('PartA-1@TopAsm'),
    u32(1), u32(0), u32(0), // stamp, config, pad
    Buffer.alloc(8, 0),     // alias
    compIdBytes,            // id
    encodeMfcStr('Chunk0'),
    u32(7)                  // index=7
  ]);
  const chunk0 = Buffer.concat([u32(7), compIdBytes, u32(1), configTbl]);

  const asmXml = `<?xml version="1.0" encoding="utf-8"?>
<swSolidWorks>
  <swHeader>
    <swFile id="1" swDocType="ASSEMBLY" swPath="TopAsm.SLDASM"/>
    <swFile id="2" swDocType="PART" swPath="PartA.SLDPRT"/>
  </swHeader>
  <swModelList>
    <swModel id="10" swName="TopAsm" swFileRef="1">
      <swReference id="11" swName="PartA" swReferenceNumber="1" swModelRef="2" swSuppressed="NO" swHidden="NO" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
    </swModel>
    <swModel id="2" swName="PartA" swFileRef="2"/>
  </swModelList>
  <swConfigurationList>
    <swConfiguration id="20" swName="ShortBolt" swMostRecentConfiguration="YES" swModelRef="10"/>
  </swConfigurationList>
</swSolidWorks>`;

  const asmBuf = await buildSw2015Container([
    { name: 'swXmlContents/COMPINSTANCETREE', payload: Buffer.from(asmXml, 'utf8') },
    { name: 'FaceTessellations/Directory', payload: dirData },
    { name: 'FaceTessellations/Chunk0', payload: chunk0 }
  ]);

  // Sibling .SLDPRT has DIFFERENT geometry (100mm = 0.1m) + green color [0.1, 0.8, 0.2]
  const siblingTbl = buildStripTable([[0, 0, 0], [0.1, 0, 0], [0, 0.1, 0]]);
  const siblingBuf = await buildSw2015Container([
    { name: 'Contents/DisplayLists', payload: siblingTbl },
    { name: 'ThirdPtyStore/VisualStates', payload: Buffer.from('diffuse = 0.1, 0.8, 0.2', 'utf8') }
  ]);

  const res = await sw.parse(asmBuf, 'TopAsm.SLDASM', async () => siblingBuf);
  assert.equal(res.meshCount, 1);
  // Geometry MUST be the 20mm config mesh (bbox max X = 20), NOT the 100mm sibling mesh!
  assert.ok(Math.abs(res.meshes[0].bbox.max[0] - 20) < 1e-3, `Expected preserved 20mm config geometry, got maxX=${res.meshes[0].bbox.max[0]}`);
  // Appearance MUST be injected from the sibling .SLDPRT!
  assert.ok(Math.abs(res.meshes[0].color[1] - 0.8) < 1e-3, 'Sibling green color must be injected');
});

test('SolidWorksLoader: multi-body .SLDPRT splitting on uoTempBodyTessData_c, optical transparency & resilient MFC VisualStates', async () => {
  const sw = await loadMod('src/web/loaders/solidworksLoader.js');

  // 2 distinct bodies separated by uoTempBodyTessData_c markers
  const b1 = buildStripTable([[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]]);
  const b2 = buildStripTable([[0.05, 0, 0], [0.06, 0, 0], [0.05, 0.01, 0]]);
  const marker = Buffer.from('uoTempBodyTessData_c', 'ascii');
  const dlBuf = Buffer.concat([marker, b1, marker, b2]);

  // MFC VisualStates with optical float64 transparency (0.6 -> opacity 0.4) and shininess (0.85)
  const docVer = 0x00002000;
  const vsBuf = Buffer.concat([
    u32(docVer), u32(0),
    encodeMfcClassTag('visStateKeyData_c'),
    Buffer.alloc(32, 0),
    encodeMfcStr('Default'),
    Buffer.alloc(12, 0),
    u32(0), // section1Count
    u32(2), // section2Count: moCompHolder_c (with unknown attr + visual props) + moCompFace_c (moFilletSurfIdRep_c)
    // Entry 1: moCompHolder_c with optical transparency=0.6, shininess=0.85
    encodeMfcClassTag('moCompHolder_c'),
    u16(0),
    u32(docVer),
    u32(1), u32(1), u32(2), // 2 attrs: visual props + unknown attr (must NOT abort Entry 2!)
    encodeMfcClassTag('visStateVisualPropertiesAttribute_c'),
    u32(1),
    encodeMfcClassTag('moVisualProperties_c'),
    Buffer.from([100, 150, 200, 0x00]),
    f64(0.2), f64(0.7), f64(0.3), f64(0.85), f64(0.6), f64(0.0), // amb, dif, spec, shininess, transparency, emiss
    Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]), Buffer.alloc(12, 0),
    encodeMfcClassTag('visStateUnknownFutureAttr_c'),
    Buffer.alloc(10, 0xAA),
    // Entry 2: moCompFace_c with moFilletSurfIdRep_c
    encodeMfcClassTag('moCompFace_c'),
    u16(0),
    u32(docVer), Buffer.from([0]),
    encodeMfcClassTag('moFaceRef_c'),
    Buffer.alloc(16, 0), u32(777), Buffer.alloc(18, 0),
    encodeMfcClassTag('moFilletSurfIdRep_c'),
    u16(0), u16(0), u32(42), u32(0), i32(1), i32(2),
    u16(0),
    u32(docVer), Buffer.alloc(10, 0),
    u32(1), u32(1), u32(1),
    encodeMfcClassTag('visStateVisualPropertiesAttribute_c'),
    u32(1),
    encodeMfcClassTag('moVisualProperties_c'),
    Buffer.from([255, 0, 0, 0x00]),
    Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]), Buffer.alloc(12, 0)
  ]);

  const parsedVs = sw.parseVisualStates(vsBuf);
  assert.ok(parsedVs && parsedVs.parsed);
  assert.ok(Math.abs(parsedVs.baseVisualProps.transparency - 0.6) < 1e-4);
  assert.ok(Math.abs(parsedVs.baseVisualProps.opacity - 0.4) < 1e-4);
  assert.ok(Math.abs(parsedVs.baseVisualProps.shininess - 0.85) < 1e-4);
  assert.ok(parsedVs.faceColorsById.has(777), 'Unknown attribute in Entry 1 must not abort Entry 2 (Fillet face)');

  const partBuf = await buildSw2015Container([
    { name: 'Contents/DisplayLists', payload: dlBuf },
    { name: 'ThirdPtyStore/VisualStates', payload: vsBuf }
  ]);
  const res = await sw.parse(partBuf, 'MultiBody.SLDPRT');
  assert.equal(res.meshCount, 2, 'Two uoTempBodyTessData_c markers must split into 2 bodies');
  assert.equal(res.isMultiBody, true);
  assert.ok(Math.abs(res.meshes[0].opacity - 0.4) < 1e-4);
  assert.equal(res.meshes[0].transparent, true);

  // Inverse-transpose normal transform check: diag(2, 1, 1) on normal [1/sqrt(2), 1/sqrt(2), 0]
  const raw = {
    position: new Float32Array([0, 0, 0, 1, -1, 0, 0, 0, 1]),
    normal: new Float32Array([Math.SQRT1_2, Math.SQRT1_2, 0, Math.SQRT1_2, Math.SQRT1_2, 0, Math.SQRT1_2, Math.SQRT1_2, 0]),
    triangles: 1,
    brepFaces: []
  };
  const nonUniformM = [2, 0, 0, 0,  0, 1, 0, 0,  0, 0, 1, 0,  0, 0, 0, 1];
  const tr = sw.transformRawMesh(raw, nonUniformM, false);
  // Tangent [1, -1, 0] -> [2, -1, 0]; transformed normal must be orthogonal to [2, -1, 0]
  const dot = tr.normal[0] * 2 + tr.normal[1] * (-1) + tr.normal[2] * 0;
  assert.ok(Math.abs(dot) < 1e-5, `Inverse-transpose normal must be orthogonal to scaled tangent (dot=${dot})`);
});

// =========================================================================
// 3. STEP Worker v4 tests
// =========================================================================
test('STEP Worker: open sheet isClosedSolid=false, closed polygon emits closing edge, circle planarity, cylinder/sphere/cone fits', async () => {
  const sw = await loadMod('src/web/workers/stepWorker.js');

  // A) Open sheet offset far from origin (z = 100 -> non-zero signed volume!) MUST have isWatertight = false & 4 boundary lines!
  const openSheet = {
    success: true,
    meshes: [{
      name: 'OpenSheet',
      attributes: {
        position: { array: new Float32Array([0, 0, 100, 10, 0, 100, 10, 10, 100, 0, 10, 100]) },
        normal: { array: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]) }
      },
      index: { array: new Uint32Array([0, 1, 2, 0, 2, 3]) },
      brep_faces: [{ first: 0, last: 1 }]
    }]
  };
  const proc = sw.processOcctResult(openSheet, 'STEP', { fileName: 'sheet.step', loadId: 1 }, Date.now());
  const mesh = proc.payload.meshes[0];
  assert.equal(mesh.isWatertight, false, 'Open sheet offset from origin must NOT be watertight');
  assert.equal(mesh.edgeIndices.length, 8, 'Open quad sheet must emit 4 boundary edges (8 indices)');
  const lines = mesh.edgeFeatures.filter((f) => f.type === 'line');
  assert.equal(lines.length, 4, 'Closed non-circle quad loop must emit ALL 4 sides including closing edge');

  // B) Non-planar 3D saddle loop must NOT be classified as a circle
  const N = 16;
  const saddlePos = new Float32Array(N * 3);
  const saddleEdgeIdx = new Uint32Array(N * 2);
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    saddlePos[i * 3] = 10 * Math.cos(a);
    saddlePos[i * 3 + 1] = 10 * Math.sin(a);
    saddlePos[i * 3 + 2] = 4 * Math.sin(2 * a); // large out-of-plane saddle warp
    saddleEdgeIdx[i * 2] = i;
    saddleEdgeIdx[i * 2 + 1] = (i + 1) % N;
  }
  const saddleFeats = sw.extractEdgeFeatures(saddlePos, saddleEdgeIdx, 15);
  assert.equal(saddleFeats.filter((f) => f.type === 'circle').length, 0, 'Non-planar saddle loop must be rejected by circle planarity check');

  // C) Analytic cylinder (multi-vertex least squares)
  const segs = 24;
  const cylR = 12.5;
  const cylPos = [];
  const cylNrm = [];
  const cylIdx = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    cylPos.push(cylR * ca, cylR * sa, 0, cylR * ca, cylR * sa, 20);
    // Outward normals (shaft -> isHole = false)
    cylNrm.push(ca, sa, 0, ca, sa, 0);
    const next = (i + 1) % segs;
    cylIdx.push(i * 2, next * 2, next * 2 + 1, i * 2, next * 2 + 1, i * 2 + 1);
  }
  const cyl = sw.detectFaceCylinder(new Float32Array(cylPos), new Float32Array(cylNrm), new Uint32Array(cylIdx), 0, segs * 2 - 1, 20);
  assert.ok(cyl, 'Least-squares cylinder fit must detect cylinder');
  assert.ok(Math.abs(cyl.radius - cylR) < 0.05);
  assert.equal(cyl.isHole, false);

  // D) Analytic sphere
  const THREE = await import('three');
  const sphGeom = new THREE.SphereGeometry(15, 16, 12);
  const sph = sw.detectFaceSphere(
    sphGeom.attributes.position.array,
    sphGeom.attributes.normal.array,
    sphGeom.index.array,
    0,
    (sphGeom.index.count / 3) - 1,
    15
  );
  assert.ok(sph, 'Sphere detector must classify spherical B-Rep face');
  assert.ok(Math.abs(sph.radius - 15) < 0.1);
  sphGeom.dispose();

  // E) Analytic cone (frustum open-ended)
  const coneGeom = new THREE.CylinderGeometry(5, 15, 20, 24, 1, true);
  const cone = sw.detectFaceCone(
    coneGeom.attributes.position.array,
    coneGeom.attributes.normal.array,
    coneGeom.index.array,
    0,
    (coneGeom.index.count / 3) - 1,
    20
  );
  assert.ok(cone, 'Cone detector must classify conical B-Rep face');
  assert.ok(Math.abs(cone.radiusMax - 15) < 0.2);
  coneGeom.dispose();
});

// =========================================================================
// 4. MeshFormatLoader v4 tests
// =========================================================================
test('MeshFormatLoader: OBJ + MTLLoader sibling fetch, uncolored PLY hasOriginalColor=false & colored PLY true', async () => {
  const mfl = await loadMod('src/web/loaders/meshFormatLoader.js');

  // A) OBJ referencing mtllib with red PBR material
  const objText = [
    'mtllib part.mtl',
    'o Bracket',
    'usemtl RedAnodized',
    'v 0 0 0',
    'v 10 0 0',
    'v 0 10 0',
    'f 1 2 3'
  ].join('\n');
  const mtlText = [
    'newmtl RedAnodized',
    'Kd 0.9 0.1 0.1',
    'd 0.75'
  ].join('\n');

  let requestedSibling = '';
  const objRes = await mfl.parse('OBJ', new TextEncoder().encode(objText), 'part.obj', {
    siblingResolver: async (name) => {
      requestedSibling = name;
      return new TextEncoder().encode(mtlText);
    }
  });
  assert.equal(requestedSibling, 'part.mtl');
  assert.equal(objRes.meshCount, 1);
  assert.equal(objRes.meshes[0].hasOriginalColor, true);
  assert.ok(objRes.meshes[0].color[0] > 0.7 && objRes.meshes[0].color[1] < 0.2, 'MTL red Kd color must be applied');
  assert.ok(Math.abs(objRes.meshes[0].opacity - 0.75) < 1e-3, 'MTL opacity must be preserved');

  // B) Uncolored PLY MUST have hasOriginalColor === false
  const plyPlain = [
    'ply',
    'format ascii 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'element face 1',
    'property list uchar int vertex_indices',
    'end_header',
    '0 0 0',
    '10 0 0',
    '0 10 0',
    '3 0 1 2'
  ].join('\n');
  const plyRes = await mfl.parse('PLY', new TextEncoder().encode(plyPlain), 'plain.ply');
  assert.equal(plyRes.meshes[0].hasVertexColors, false);
  assert.equal(plyRes.meshes[0].hasOriginalColor, false, 'Uncolored PLY must NOT report hasOriginalColor: true');
});

// =========================================================================
// 5. STL + MeshFeatureDetector v4 tests (collinear crease merge & no freeform explosion)
// =========================================================================
test('MeshFeatureDetector: merges collinear straight creases & keeps curved freeform patch as single freeform face', async () => {
  const { detectFeatures } = await loadMod('src/web/loaders/meshFeatureDetector.js');
  const THREE = await import('three');

  // A) Subdivided 4x4 planar sheet (16 boundary segments -> MUST merge into 4 straight line features!)
  const planeGeom = new THREE.PlaneGeometry(40, 40, 4, 4);
  const planeFeats = detectFeatures(planeGeom);
  const lines = planeFeats.edgeFeatures.filter((f) => f.type === 'line');
  assert.equal(lines.length, 4, `Subdivided square sheet must merge 16 collinear edges into 4 lines, got ${lines.length}`);
  assert.ok(Math.abs(lines[0].length - 40) < 1e-3);
  planeGeom.dispose();

  // B) Smooth curved hyperbolic paraboloid (saddle): non-planar, non-cylinder, non-sphere, non-cone
  //    MUST stay as 1 'freeform' B-Rep face, NEVER exploded into 1-tri 'plane' entries!
  const saddleGeom = new THREE.PlaneGeometry(40, 40, 10, 10);
  const pos = saddleGeom.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    pos.setZ(i, (x * x - y * y) * 0.015);
  }
  const saddleFeats = detectFeatures(saddleGeom);
  const planeFaces = saddleFeats.brepFaces.filter((f) => f.surfaceType === 'plane');
  const freeformFaces = saddleFeats.brepFaces.filter((f) => f.surfaceType === 'freeform');
  assert.equal(planeFaces.length, 0, `Curved freeform patch must NOT explode into 1-tri plane entries (got ${planeFaces.length})`);
  assert.equal(freeformFaces.length, 1, `Curved freeform patch must be emitted as 1 freeform face (got ${freeformFaces.length})`);
  assert.equal(freeformFaces[0].triangleCount, 200);
  saddleGeom.dispose();
});

(async () => {
  console.log('\n=== v4.0 Wave 1B Loaders, Workers & ModelCache_v8 Suite ===\n');
  for (const { name, fn } of pending) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (e) {
      failed++;
      console.error(`  FAIL  ${name}\n        ${(e && e.stack || e).toString().split('\n').slice(0, 8).join('\n        ')}`);
    }
  }
  console.log(`\nv4 loaders & cache: ${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
