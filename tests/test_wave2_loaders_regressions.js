'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const fflate = require('fflate');
const { StlLoader } = require(path.join(ROOT, 'src/web/loaders/stlLoader.js'));
const { SolidWorksLoader } = require(path.join(ROOT, 'src/web/loaders/solidworksLoader.js'));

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

function makeBinaryCubeStl({ extraPaddingBytes = 0, viscamAttr = 0, materialiseHeaderColor = null } = {}) {
  const w = 10, h = 10, d = 10;
  const tris = [
    [[0, 0, d], [w, 0, d], [w, h, d]], [[0, 0, d], [w, h, d], [0, h, d]],
    [[0, 0, 0], [w, h, 0], [w, 0, 0]], [[0, 0, 0], [0, h, 0], [w, h, 0]],
    [[0, h, 0], [0, h, d], [w, h, d]], [[0, h, 0], [w, h, d], [w, h, 0]],
    [[0, 0, 0], [w, 0, d], [0, 0, d]], [[0, 0, 0], [w, 0, 0], [w, 0, d]],
    [[w, 0, 0], [w, h, d], [w, 0, d]], [[w, 0, 0], [w, h, 0], [w, h, d]],
    [[0, 0, 0], [0, 0, d], [0, h, d]], [[0, 0, 0], [0, h, d], [0, h, 0]]
  ];
  const ab = new ArrayBuffer(84 + tris.length * 50 + extraPaddingBytes);
  const u8 = new Uint8Array(ab);
  if (materialiseHeaderColor) {
    const tag = Buffer.from('COLOR=');
    u8.set(tag, 0);
    u8[6] = materialiseHeaderColor[0];
    u8[7] = materialiseHeaderColor[1];
    u8[8] = materialiseHeaderColor[2];
    u8[9] = 255;
  }
  const view = new DataView(ab);
  view.setUint32(80, tris.length, true);
  let off = 84;
  for (const tri of tris) {
    view.setFloat32(off, 0, true);
    view.setFloat32(off + 4, 0, true);
    view.setFloat32(off + 8, 0, true);
    off += 12;
    for (const v of tri) {
      view.setFloat32(off, v[0], true);
      view.setFloat32(off + 4, v[1], true);
      view.setFloat32(off + 8, v[2], true);
      off += 12;
    }
    view.setUint16(off, viscamAttr, true);
    off += 2;
  }
  return ab;
}

function buildSynthetic2015Container(entries) {
  const SIG = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
  const chunks = [Buffer.alloc(8)];
  for (const { name, payload } of entries) {
    const raw = Buffer.from(fflate.deflateSync(payload));
    const crc = SolidWorksLoader.crc32(payload);
    const nameBuf = Buffer.from(name, 'ascii');
    const swapped = Buffer.from(nameBuf.map(b => ((b & 0x0F) << 4) | ((b & 0xF0) >> 4)));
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

function buildStripTableWithDegenerate(vertsM) {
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

async function run() {
  console.log('\n=== Wave 2 Regression Suite: STEP, STL, SolidWorks & MeshFormat/Worker ===\n');

  // -------------------------------------------------------------------------
  // 1. stepWorker.js regressions
  // -------------------------------------------------------------------------
  await test('STEP Worker: echoes loadId on PARSE_SUCCESS & PARSE_ERROR, preserves bf.color, assemblyTree, edgeFeatures transferables & freeform classification', async () => {
    const posted = [];
    let occtCalledParams = null;

    // Build a synthetic mesh with:
    // - Face 0 (tris 0..1): flat planar quad with red AP214 color [1, 0, 0]
    // - Face 1 (tris 2..3): non-planar folded quad (bent 60 deg) with blue color [0, 0, 1] -> must classify as 'freeform', NOT 'plane'
    const mockResult = {
      success: true,
      root: {
        name: 'TopAssembly',
        meshes: [],
        children: [
          { name: 'SubAssy_A', meshes: [0], children: [] }
        ]
      },
      meshes: [
        {
          name: 'Bracket_01',
          color: [0.5, 0.5, 0.5],
          attributes: {
            position: {
              array: new Float32Array([
                // Planar face 0 (z = 0)
                0, 0, 0,   10, 0, 0,   10, 10, 0,   0, 10, 0,
                // Bent non-planar face 1 (two triangles with 60 deg dihedral)
                0, 0, 5,   10, 0, 5,   10, 10, 5,   0, 10, 15
              ])
            },
            normal: {
              array: new Float32Array([
                0, 0, 1,   0, 0, 1,   0, 0, 1,   0, 0, 1,
                0, 0, 1,   0, 0, 1,   0, -0.707, 0.707,   0, -0.707, 0.707
              ])
            }
          },
          index: {
            array: new Uint32Array([
              0, 1, 2,  0, 2, 3,
              4, 5, 6,  4, 6, 7
            ])
          },
          brep_faces: [
            { first: 0, last: 1, color: [1, 0, 0] },
            { first: 2, last: 3, color: [0, 0, 1] }
          ]
        }
      ]
    };

    const sandbox = {
      console, Math, Date, Number, String, Array, Object, Set, Map, Promise, Error, URL,
      Uint8Array, Uint32Array, Int32Array, Float32Array, Float64Array, ArrayBuffer,
      importScripts: () => {},
      occtimportjs: () => Promise.resolve({
        ReadStepFile: (u8, params) => {
          occtCalledParams = params;
          if (u8.byteLength === 4) return { success: false };
          return mockResult;
        }
      }),
      postMessage: (msg, transferables) => posted.push({ msg, transferables: transferables || [] })
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'Assets/dist/workers/stepWorker.js'), 'utf8'), sandbox, { filename: 'stepWorker.js' });

    // Success case
    const stepAb = new ArrayBuffer(128);
    await sandbox.self.onmessage({
      data: { type: 'PARSE', buffer: stepAb, fileName: 'assy.step', loadId: 77, cacheKey: 'k1', bufferSize: 128 }
    });

    assert.strictEqual(posted.length, 1);
    const { msg, transferables } = posted[0];
    assert.strictEqual(msg.type, 'PARSE_SUCCESS');
    assert.strictEqual(msg.loadId, 77, 'loadId must be echoed in PARSE_SUCCESS');
    assert.ok(msg.assemblyTree && msg.assemblyTree.name === 'TopAssembly', 'assemblyTree must be emitted');
    assert.strictEqual(msg.assemblyTree.children[0].name, 'SubAssy_A');
    assert.deepStrictEqual(Array.from(msg.assemblyTree.children[0].meshes), [0]);
    assert.strictEqual(msg.meshes.length, 1);
    assert.strictEqual(msg.meshes[0].brepFaces.length, 2);
    assert.deepStrictEqual(Array.from(msg.meshes[0].brepFaces[0].color), [1, 0, 0], 'Per-face AP214 color must be preserved');
    assert.deepStrictEqual(Array.from(msg.meshes[0].brepFaces[1].color), [0, 0, 1]);
    assert.strictEqual(msg.meshes[0].brepFaces[0].surfaceType, 'plane');
    assert.strictEqual(msg.meshes[0].brepFaces[1].surfaceType, 'freeform', 'Non-planar non-cylinder must NOT be misclassified as plane');
    assert.strictEqual(occtCalledParams, null, 'Small files keep optimal null fast-path');
    // Verify edgeFeatures[j].points.buffer included in transferables
    for (const ef of msg.meshes[0].edgeFeatures) {
      if (ef.points && ef.points.buffer) {
        assert.ok(transferables.includes(ef.points.buffer), 'edgeFeatures[j].points.buffer must be transferred');
      }
    }
    assert.strictEqual(new Set(transferables).size, transferables.length, 'Transferables must be deduplicated');

    // Error case echoes loadId
    await sandbox.self.onmessage({
      data: { type: 'PARSE', buffer: new ArrayBuffer(4), fileName: 'bad.step', loadId: 88 }
    });
    assert.strictEqual(posted.length, 2);
    assert.strictEqual(posted[1].msg.type, 'PARSE_ERROR');
    assert.strictEqual(posted[1].msg.loadId, 88, 'loadId must be echoed in PARSE_ERROR');

    // Adaptive tessellation params for large (>25MB) and huge (>75MB) files
    const { selectAdaptiveTessellationParams } = require(path.join(ROOT, 'src/web/workers/stepWorker.js'));
    const pLarge = selectAdaptiveTessellationParams(30 * 1024 * 1024, null);
    const pHuge = selectAdaptiveTessellationParams(90 * 1024 * 1024, null);
    assert.ok(pLarge && pLarge.linearDeflection > 0);
    assert.ok(pHuge && pHuge.linearDeflection > pLarge.linearDeflection);
  });

  await test('STEP Worker: WASM CacheStorage does single fetch (no double fetch), clones Response before instantiateStreaming fallback & closes IDB', async () => {
    let fetchCount = 0;
    let idbClosed = false;
    let streamCalled = false;
    let clonedUsed = false;

    const fakeWasmBuf = new Uint8Array([0, 97, 115, 109]).buffer;
    const makeResp = () => {
      let consumed = false;
      const r = {
        ok: true,
        status: 200,
        clone: () => {
          const c = makeResp();
          c._isClone = true;
          return c;
        },
        arrayBuffer: async () => {
          if (consumed) throw new Error('Body has already been consumed');
          consumed = true;
          if (r._isClone) clonedUsed = true;
          return fakeWasmBuf;
        }
      };
      return r;
    };

    const cacheMap = new Map();
    const sandbox = {
      console, Math, Date, Number, String, Array, Object, Set, Map, Promise, Error, URL,
      Uint8Array, Uint32Array, Int32Array, Float32Array, Float64Array, ArrayBuffer,
      location: { href: 'https://step-viewer.local/stepWorker.js' },
      caches: {
        open: async () => ({
          match: async (k) => cacheMap.get(k) || undefined,
          put: async (k, v) => { cacheMap.set(k, v); }
        })
      },
      indexedDB: {
        open: () => {
          const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
          queueMicrotask(() => {
            req.result = {
              objectStoreNames: { contains: () => true },
              close: () => { idbClosed = true; },
              transaction: () => ({
                objectStore: () => ({
                  get: () => {
                    const gReq = { result: undefined, onsuccess: null, onerror: null };
                    queueMicrotask(() => gReq.onsuccess && gReq.onsuccess());
                    return gReq;
                  }
                })
              })
            };
            req.onsuccess && req.onsuccess();
          });
          return req;
        }
      },
      fetch: async () => {
        fetchCount++;
        return makeResp();
      },
      WebAssembly: {
        instantiateStreaming: async (resp) => {
          streamCalled = true;
          // Consume original response then fail streaming (simulating wrong MIME type)
          await resp.arrayBuffer();
          throw new TypeError('Incorrect response MIME type');
        },
        instantiate: async (buf) => ({ instance: { exports: {} }, module: {} })
      },
      importScripts: () => {},
      occtimportjs: (opts) => new Promise((resolve) => {
        opts.instantiateWasm({}, (inst) => resolve({ ok: true, inst }));
      }),
      postMessage: () => {}
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'Assets/dist/workers/stepWorker.js'), 'utf8'), sandbox, { filename: 'stepWorker.js' });

    await sandbox.self.onmessage({ data: { type: 'INIT' } });
    assert.strictEqual(fetchCount, 1, `Expected exactly 1 WASM network fetch (no double-fetch), got ${fetchCount}`);
    assert.strictEqual(idbClosed, true, 'Opened IndexedDB handle must be closed');
    assert.strictEqual(streamCalled, true, 'instantiateStreaming should be attempted first');
    assert.strictEqual(clonedUsed, true, 'Fallback after instantiateStreaming failure must read cloned Response');
  });

  // -------------------------------------------------------------------------
  // 2. STL Loader regressions
  // -------------------------------------------------------------------------
  await test('STL Loader: allows <=512B trailing binary padding & rejects >512B', () => {
    const padded16 = makeBinaryCubeStl({ extraPaddingBytes: 16 });
    const padded512 = makeBinaryCubeStl({ extraPaddingBytes: 512 });
    const padded513 = makeBinaryCubeStl({ extraPaddingBytes: 513 });

    assert.strictEqual(StlLoader.detectType(padded16), 'binary');
    assert.strictEqual(StlLoader.detectType(padded512), 'binary');
    assert.strictEqual(StlLoader.detectType(padded513), 'invalid');

    const res = StlLoader.parse(padded512, 'padded.stl');
    assert.strictEqual(res.totalTriangles, 12);
    assert.ok(Math.abs(res.volumeMm3 - 1000) < 1e-2);
  });

  await test('STL Loader: decodes 15-bit VisCAM & Materialise per-facet binary colors when bit 15 is set', () => {
    // VisCAM RGB555: bit15=1, R=31, G=0, B=0 => 0x8000 | (31 << 10) = 0xFC00
    const viscamRed = 0x8000 | (31 << 10);
    const viscamAb = makeBinaryCubeStl({ viscamAttr: viscamRed });
    const resV = StlLoader.parse(viscamAb, 'red_viscam.stl');
    assert.strictEqual(resV.meshes[0].hasVertexColors, true);
    assert.ok(resV.meshes[0].vertexColors instanceof Float32Array);
    assert.strictEqual(resV.meshes[0].vertexColors.length, 12 * 9);
    assert.ok(Math.abs(resV.meshes[0].vertexColors[0] - 1.0) < 1e-4, 'VisCAM R must be 1.0');
    assert.ok(Math.abs(resV.meshes[0].vertexColors[1] - 0.0) < 1e-4, 'VisCAM G must be 0.0');
    assert.ok(Math.abs(resV.meshes[0].vertexColors[2] - 0.0) < 1e-4, 'VisCAM B must be 0.0');

    // Materialise Magics BGR555: header has COLOR=, bit15=1, B=31 (bits 10..14), R=0, G=0
    const matBlue = 0x8000 | (31 << 10);
    const matAb = makeBinaryCubeStl({ viscamAttr: matBlue, materialiseHeaderColor: [128, 128, 128] });
    const resM = StlLoader.parse(matAb, 'blue_mat.stl');
    assert.strictEqual(resM.meshes[0].hasVertexColors, true);
    assert.ok(Math.abs(resM.meshes[0].vertexColors[0] - 0.0) < 1e-4, 'Materialise R must be 0.0');
    assert.ok(Math.abs(resM.meshes[0].vertexColors[2] - 1.0) < 1e-4, 'Materialise B must be 1.0');
  });

  await test('STL Loader: linear multi-solid ASCII scanner produces multiple bodies & trims backing ArrayBuffer', () => {
    const ascii = [
      'solid PartAlpha',
      '  facet normal 0 0 1',
      '    outer loop',
      '      vertex 0 0 0',
      '      vertex 10 0 0',
      '      vertex 0 10 0',
      '    endloop',
      '  endfacet',
      'endsolid PartAlpha',
      'solid PartBeta',
      '  facet normal 0 0 1',
      '    outer loop',
      '      vertex 20 0 0',
      '      vertex 30 0 0',
      '      vertex 20 10 0',
      '    endloop',
      '  endfacet',
      'endsolid PartBeta'
    ].join('\n');
    const encoded = new TextEncoder().encode(ascii);
    const ab = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);

    const res = StlLoader.parse(ab, 'multi.stl');
    assert.strictEqual(res.meshCount, 2, 'Multi-solid ASCII STL must produce 2 meshes');
    assert.strictEqual(res.isMultiBody, true);
    assert.strictEqual(res.meshes[0].name, 'PartAlpha');
    assert.strictEqual(res.meshes[1].name, 'PartBeta');
    // Backing ArrayBuffer must be tightly trimmed (not oversized initial capacity)
    assert.strictEqual(res.meshes[0].position.buffer.byteLength, res.meshes[0].position.byteLength);
    assert.strictEqual(res.meshes[0].normal.buffer.byteLength, res.meshes[0].normal.byteLength);
  });

  // -------------------------------------------------------------------------
  // 3. SolidWorks Loader regressions
  // -------------------------------------------------------------------------
  await test('SolidWorks Loader: zero single-model heuristics, UTF-16 decodeStreamText, post-degenerate brepFaces indices & no redundant copy', async () => {
    const swSrc = fs.readFileSync(path.join(ROOT, 'src/web/loaders/solidworksLoader.js'), 'utf8');
    assert.ok(!swSrc.includes('maroonColor'), 'Must not contain hardcoded maroonColor heuristic');
    assert.ok(!swSrc.includes('charcoalColor'), 'Must not contain hardcoded charcoalColor heuristic');
    assert.ok(!swSrc.includes('maxZ >= 440'), 'Must not contain hardcoded maxZ >= 440 heuristic');
    assert.ok(!swSrc.includes('maxY >= 1950'), 'Must not contain hardcoded maxY >= 1950 heuristic');
    assert.ok(!swSrc.includes('maxX >= 220'), 'Must not contain hardcoded maxX >= 220 heuristic');
    assert.ok(!swSrc.includes('triCount > 100000'), 'Must not contain bogus >100000 watertight hardcode');

    // Test decodeStreamText with UTF-16LE text appearance
    const utf16Text = Buffer.from('diffuse = 0.2, 0.6, 0.8', 'utf16le');
    const decoded = SolidWorksLoader.decodeStreamText(new Uint8Array(utf16Text));
    assert.ok(decoded.includes('0.2, 0.6, 0.8'));
    const textColorPart = buildSynthetic2015Container([
      { name: 'Contents/DisplayLists', payload: buildStripTableWithDegenerate([[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]]) },
      { name: 'ThirdPtyStore/VisualStates', payload: utf16Text }
    ]);
    const parsedColorPart = await SolidWorksLoader.parse(textColorPart, 'utf16color.SLDPRT');
    assert.ok(Math.abs(parsedColorPart.meshes[0].color[0] - 0.2) < 1e-4);
    assert.ok(Math.abs(parsedColorPart.meshes[0].color[1] - 0.6) < 1e-4);
    assert.ok(Math.abs(parsedColorPart.meshes[0].color[2] - 0.8) < 1e-4);

    // Test post-degenerate-filter brepFaces first/last index accuracy:
    // Table 0 has 5 vertices -> 3 raw strip triangles, where middle vertex duplicates create 2 degenerate triangles -> only 1 valid triangle (index 0)
    // Table 1 has 3 valid vertices -> 1 valid triangle -> MUST have first: 1, last: 1 (NOT first: 3!)
    const encodeMfcStr = (s) => {
      const u16 = Buffer.from(s, 'utf16le');
      return Buffer.concat([Buffer.from([0xFF, 0xFE, 0xFF, s.length]), u16]);
    };
    const encodeMfcClassTag = (name) => {
      const b = Buffer.from(name, 'ascii');
      const hdr = Buffer.alloc(6);
      hdr.writeUInt16LE(0xFFFF, 0);
      hdr.writeUInt16LE(1, 2);
      hdr.writeUInt16LE(b.length, 4);
      return Buffer.concat([hdr, b]);
    };
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b; };
    const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0, 0); return b; };
    const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v & 0xFFFF, 0); return b; };

    const tbl0 = buildStripTableWithDegenerate([
      [0, 0, 0], [0.01, 0, 0], [0, 0.01, 0], [0, 0.01, 0], [0, 0.01, 0]
    ]);
    const tbl1 = buildStripTableWithDegenerate([
      [0, 0, 0.01], [0.01, 0, 0.01], [0, 0.01, 0.01]
    ]);
    const meta0 = Buffer.concat([u32(101), u32(10), Buffer.alloc(12, 0), encodeMfcStr('moFromSktEntSurfIdRep_c,10,1')]);
    const meta1 = Buffer.concat([u32(102), u32(10), Buffer.alloc(12, 0), encodeMfcStr('moFromSktEntSurfIdRep_c,10,2')]);
    const dlBuf = Buffer.concat([tbl0, meta0, tbl1, meta1]);

    // Build valid structured MFC CArchive VisualStates stream with 2 moCompFace_c entries
    const docVer = 0x00001234;
    const vsMulti = Buffer.concat([
      u32(docVer), u32(0),
      encodeMfcClassTag('visStateKeyData_c'), // classId=1, objId=2
      Buffer.alloc(32, 0),
      encodeMfcStr('Display State-1'),
      Buffer.alloc(12, 0),
      u32(0), // section1Count
      u32(2), // section2Count
      // Face 1 (faceId=101, entId=1, red)
      encodeMfcClassTag('moCompFace_c'), // classId=3, objId=4
      u16(0), // faceUnit = null
      u32(docVer), Buffer.from([0]),
      encodeMfcClassTag('moFaceRef_c'), // classId=5, objId=6
      Buffer.alloc(16, 0), u32(101), Buffer.alloc(18, 0),
      encodeMfcClassTag('moFromSktEntSurfIdRep_c'), // classId=7, objId=8
      u16(0), u16(0), u32(10), u32(0), i32(1),
      u16(0), // neighbor list terminator
      u32(docVer), Buffer.alloc(10, 0),
      u32(1), u32(1), u32(1), // attrCount = 1
      encodeMfcClassTag('visStateVisualPropertiesAttribute_c'), // classId=9, objId=10
      u32(1),
      encodeMfcClassTag('moVisualProperties_c'), // classId=11, objId=12
      Buffer.from([200, 50, 50, 0x00]),
      Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]), Buffer.alloc(12, 0),
      // Face 2 (faceId=102, entId=2, blue)
      u16(0x8000 | 3), // existing moCompFace_c
      u16(0),
      u32(docVer), Buffer.from([0]),
      u16(0x8000 | 5), // existing moFaceRef_c
      Buffer.alloc(16, 0), u32(102), Buffer.alloc(18, 0),
      u16(0x8000 | 7), // existing moFromSktEntSurfIdRep_c
      u16(0), u16(0), u32(10), u32(0), i32(2),
      u16(0),
      u32(docVer), Buffer.alloc(10, 0),
      u32(1), u32(1), u32(1),
      u16(0x8000 | 9), // existing visStateVisualPropertiesAttribute_c
      u32(1),
      u16(0x8000 | 11), // existing moVisualProperties_c
      Buffer.from([50, 120, 220, 0x00]),
      Buffer.from([0xFF, 0xFF, 0xFF, 0xFF]), Buffer.alloc(12, 0)
    ]);
    const multiFacePart = buildSynthetic2015Container([
      { name: 'Contents/DisplayLists', payload: dlBuf },
      { name: 'ThirdPtyStore/VisualStates', payload: vsMulti }
    ]);
    const parsedMulti = await SolidWorksLoader.parse(multiFacePart, 'degen.SLDPRT');
    assert.strictEqual(parsedMulti.totalTriangles, 2, 'Should have 2 non-degenerate triangles');
    assert.strictEqual(parsedMulti.meshes[0].brepFaces.length, 2);
    assert.strictEqual(parsedMulti.meshes[0].brepFaces[0].first, 0);
    assert.strictEqual(parsedMulti.meshes[0].brepFaces[0].last, 0);
    assert.strictEqual(parsedMulti.meshes[0].brepFaces[1].first, 1, 'Face 2 first index must track post-degenerate count (1, not 3)');
    assert.strictEqual(parsedMulti.meshes[0].brepFaces[1].last, 1);
  });

  await test('SolidWorks Loader: readBlocks2015 skips payload interior, OLE2 rejects invalid sectorShift, XML handles comments/CDATA/> in attrs & preserves swHidden', async () => {
    // Embed a fake SW_SIGNATURE + fake header inside a valid block's compressed payload
    const innerFake = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 1, 0, 0, 0, 0, 0, 0, 0, 4, 0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 0, 0x16, 0x26, 1, 2, 3, 4]);
    const container = buildSynthetic2015Container([
      { name: 'Contents/TestA', payload: innerFake },
      { name: 'Contents/TestB', payload: Buffer.from('hello') }
    ]);
    const blocks = SolidWorksLoader.readBlocks2015(container);
    assert.strictEqual(blocks.length, 2, 'readBlocks2015 must advance past payload and find exact 2 blocks');
    assert.strictEqual(blocks[0].name, 'Contents/TestA');
    assert.strictEqual(blocks[1].name, 'Contents/TestB');

    // OLE2 bounds check: bogus sectorShift = 31 must return [] without throwing/OOM
    const badOle = Buffer.alloc(512);
    Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(badOle, 0);
    badOle.writeUInt16LE(31, 0x1E);
    badOle.writeUInt16LE(6, 0x20);
    assert.deepStrictEqual(SolidWorksLoader.readBlocksOle2(badOle), []);

    // XML parser handles comments, CDATA, and '>' inside attribute values
    const trickyXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<swSolidWorks>',
      '  <!-- <swReference swName="FakeComment" /> -->',
      '  <![CDATA[ <swReference swName="FakeCdata" /> ]]>',
      '  <swModel id="1" swName="Plate > 10mm">',
      '    <swReference id="2" swName="HiddenBracket > 5" swHidden="YES" swSuppressed="NO" />',
      '  </swModel>',
      '</swSolidWorks>'
    ].join('\n');
    const parsedXml = SolidWorksLoader.parseXml(trickyXml);
    assert.ok(parsedXml && parsedXml.tag === 'swSolidWorks');
    assert.strictEqual(parsedXml.children.length, 1, 'Comments and CDATA must not produce nodes');
    assert.strictEqual(parsedXml.children[0].attrs.swName, 'Plate > 10mm', 'Attributes with > must parse intact');
    assert.strictEqual(parsedXml.children[0].children[0].attrs.swHidden, 'YES');

    // Preserve swHidden="YES" components in assembly parse
    const partBuf = buildSynthetic2015Container([
      { name: 'Contents/DisplayLists', payload: buildStripTableWithDegenerate([[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]]) }
    ]);
    const asmXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<swSolidWorks>',
      '  <swHeader>',
      '    <swFile id="1" swDocType="ASSEMBLY" swPath="Asm.SLDASM"/>',
      '    <swFile id="2" swDocType="PART" swPath="VisPart.SLDPRT"/>',
      '    <swFile id="3" swDocType="PART" swPath="HidPart.SLDPRT"/>',
      '  </swHeader>',
      '  <swModelList>',
      '    <swModel id="10" swName="Asm" swFileRef="1">',
      '      <swReference id="11" swName="VisPart" swReferenceNumber="1" swModelRef="2" swSuppressed="NO" swHidden="NO" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>',
      '      <swReference id="12" swName="HidPart" swReferenceNumber="1" swModelRef="3" swSuppressed="NO" swHidden="YES" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0.05 0 0 1"/>',
      '    </swModel>',
      '    <swModel id="2" swName="VisPart" swFileRef="2"/>',
      '    <swModel id="3" swName="HidPart" swFileRef="3"/>',
      '  </swModelList>',
      '  <swConfigurationList>',
      '    <swConfiguration id="20" swName="Default" swMostRecentConfiguration="YES" swModelRef="10"/>',
      '  </swConfigurationList>',
      '</swSolidWorks>'
    ].join('\n');
    const asmBuf = buildSynthetic2015Container([
      { name: 'swXmlContents/COMPINSTANCETREE', payload: Buffer.from(asmXml, 'utf8') }
    ]);
    const asmRes = await SolidWorksLoader.parse(asmBuf, 'Asm.SLDASM', async () => partBuf);
    assert.strictEqual(asmRes.meshCount, 2, 'Hidden component must be preserved instead of dropped');
    assert.strictEqual(asmRes.meshes[0].isHidden, undefined);
    assert.strictEqual(asmRes.meshes[1].isHidden, true, 'Hidden component must be flagged isHidden: true');
    assert.ok(asmRes.assemblyTree && asmRes.assemblyTree.meshes.length === 2);
  });

  // -------------------------------------------------------------------------
  // 4. MeshFormatLoader & meshWorker.js regressions
  // -------------------------------------------------------------------------
  await test('MeshFormatLoader & meshWorker.js: 3MF unit scaling (inch), mirrored winding flip, vertex colors, linear colorSpace, true watertightness & worker offload', async () => {
    const assetsDir = path.join(ROOT, 'Assets');
    const posted = [];
    const sandbox = {
      console, Math, Date, JSON, Array, Object, String, Number, Boolean, RegExp, Error, TypeError, RangeError,
      Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
      ArrayBuffer, DataView, Map, Set, Promise, Symbol,
      TextDecoder, TextEncoder, Blob, performance,
      atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
      btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
      importScripts: (...scripts) => {
        for (const rel of scripts) {
          const fp = path.join(assetsDir, rel);
          vm.runInContext(fs.readFileSync(fp, 'utf8'), sandbox, { filename: rel });
        }
      },
      postMessage: (msg, transferables) => posted.push({ msg, transferables: transferables || [] })
    };
    sandbox.self = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(assetsDir, 'dist', 'workers', 'meshWorker.js'), 'utf8'), sandbox, { filename: 'meshWorker.js' });

    // A) 3MF with unit="inch" (1x1x1 inch tetrahedron -> 25.4 mm -> volume = 25.4^3 / 6 = 2731.177 mm^3)
    const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="1" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
          <vertex x="0" y="0" z="1" />
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1" />
          <triangle v1="0" v2="1" v3="3" />
          <triangle v1="1" v2="2" v3="3" />
          <triangle v1="2" v2="0" v3="3" />
        </triangles>
      </mesh>
    </object>
  </resources>
  <build><item objectid="1" /></build>
</model>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;
    const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>`;
    const zipped = fflate.zipSync({
      '[Content_Types].xml': fflate.strToU8(contentTypesXml),
      '_rels/.rels': fflate.strToU8(relsXml),
      '3D/3dmodel.model': fflate.strToU8(modelXml)
    });
    const ab3mf = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength);

    await sandbox.self.onmessage({
      data: { type: 'PARSE_MESH', format: '3MF', buffer: ab3mf, fileName: 'inch_tetra.3mf', loadId: 303 }
    });
    assert.strictEqual(posted.length, 1);
    const res3mf = posted[0].msg;
    assert.strictEqual(res3mf.type, 'MESH_PARSE_SUCCESS', `Unexpected error: ${res3mf.message}`);
    assert.strictEqual(res3mf.loadId, 303);
    assert.strictEqual(res3mf.result.sourceUnit, 'inch');
    assert.strictEqual(res3mf.result.colorSpace, 'srgb');
    const expectedInchVol = Math.pow(25.4, 3) / 6;
    assert.ok(Math.abs(res3mf.result.meshes[0].volumeMm3 - expectedInchVol) < 0.5, `Expected ~${expectedInchVol.toFixed(1)} mm3, got ${res3mf.result.meshes[0].volumeMm3}`);
    assert.strictEqual(res3mf.result.meshes[0].isWatertight, true, 'Closed tetrahedron must be watertight');
    assert.strictEqual(res3mf.result.meshes[0]._featuresDetected, true, 'Worker must run MeshFeatureDetector');
    assert.ok(posted[0].transferables.includes(res3mf.result.meshes[0].position.buffer));

    // B) PLY with vertex colors AND open shell (missing 1 face of tetrahedron -> volumeMm3 > 0 yet isWatertight MUST be false!)
    const plyOpenColored = [
      'ply',
      'format ascii 1.0',
      'element vertex 4',
      'property float x',
      'property float y',
      'property float z',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'element face 3',
      'property list uchar int vertex_indices',
      'end_header',
      '0 0 0 255 0 0',
      '10 0 0 0 255 0',
      '0 10 0 0 0 255',
      '0 0 10 255 255 0',
      '3 0 1 3',
      '3 1 2 3',
      '3 2 0 3'
    ].join('\n');
    const plyBytes = Buffer.from(plyOpenColored, 'ascii');
    const plyAb = plyBytes.buffer.slice(plyBytes.byteOffset, plyBytes.byteOffset + plyBytes.byteLength);

    await sandbox.self.onmessage({
      data: { type: 'PARSE_MESH', format: 'PLY', buffer: plyAb, fileName: 'open_color.ply', loadId: 404 }
    });
    const resPly = posted[1].msg;
    assert.strictEqual(resPly.type, 'MESH_PARSE_SUCCESS', `PLY error: ${resPly.message}`);
    assert.strictEqual(resPly.loadId, 404);
    assert.strictEqual(resPly.result.meshes[0].hasVertexColors, true, 'PLY vertex colors must be preserved');
    assert.ok(resPly.result.meshes[0].vertexColors instanceof Float32Array);
    assert.ok(posted[1].transferables.includes(resPly.result.meshes[0].vertexColors.buffer), 'vertexColors buffer must be transferred');
    assert.strictEqual(resPly.result.meshes[0].isWatertight, false, 'Open 3-face tetrahedron must NOT be marked watertight even if signed volume > 0');

    // C) Negative-determinant mirrored transform flips winding properly
    const THREE = require('three');
    const { MeshFormatLoader } = require(path.join(ROOT, 'src/web/loaders/meshFormatLoader.js'));
    const mirrorMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial({ color: 0x00ff00 }));
    mirrorMesh.scale.set(-1, 1, 1);
    mirrorMesh.updateMatrixWorld(true);
    const normMeshes = MeshFormatLoader.normalizeObjectToMeshes(mirrorMesh, 1, 'MirroredBox', { colorSpace: 'linear' });
    assert.strictEqual(normMeshes.length, 1);
    assert.strictEqual(normMeshes[0].colorSpace, 'linear');
    // Check signed volume (without abs) of triangle winding is POSITIVE after flip
    const pos = normMeshes[0].position;
    const idx = normMeshes[0].index;
    const triCount = idx ? idx.length / 3 : pos.length / 9;
    let signedVol = 0;
    for (let t = 0; t < triCount; t++) {
      const i0 = (idx ? idx[t * 3] : t * 3) * 3;
      const i1 = (idx ? idx[t * 3 + 1] : t * 3 + 1) * 3;
      const i2 = (idx ? idx[t * 3 + 2] : t * 3 + 2) * 3;
      signedVol += (
        pos[i0] * (pos[i1 + 1] * pos[i2 + 2] - pos[i2 + 1] * pos[i1 + 2]) +
        pos[i0 + 1] * (pos[i1 + 2] * pos[i2] - pos[i2 + 2] * pos[i1]) +
        pos[i0 + 2] * (pos[i1] * pos[i2 + 1] - pos[i2] * pos[i1 + 1])
      ) / 6.0;
    }
    assert.ok(signedVol > 999, `Mirrored box must have positive outward winding (signedVol=${signedVol.toFixed(1)})`);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
