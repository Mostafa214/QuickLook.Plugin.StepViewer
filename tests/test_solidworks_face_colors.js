/**
 * SolidWorks MFC CArchive VisualStates & Forward DisplayLists Per-Face Appearance Tests
 *
 * Tests:
 * 1. Synthetic MFC CArchive unit tests:
 *    - Dynamic non-hardcoded docVersion (e.g. 18500)
 *    - Shared attribute/color object back-references (0 < tag < 0x8000)
 *    - NULL visual property attributes (0x0000) cleanly skipped/inherited
 *    - Recursive SurfIdRep_c decoding (moFromSktEntSurfIdRep_c, moEndFaceSurfIdRep_c,
 *      moShellSurfIdRep_c, moFromSktEnt3IntSurfIdRep_c)
 *    - Pure black RGB(0, 0, 0) preserved when COLORREF alpha === 0
 *    - Exact 4-level SolidWorks precedence (SurfIdRep_c > faceId > featureId > baseColor)
 *    - Assembly moContextChainComponent_c: dynamic 0x8009 class tag does NOT produce
 *      bogus RGB(12, 0, 13), NULL overrides inherit part colors, non-null overrides apply
 * 2. Real SolidWorks fixtures (gracefully skipped only if local fixture does not exist):
 *    - Components Container.SLDPRT: T3 navy, T4/T6 maroon, unpainted faces steel
 *    - BackStand.SLDPRT: 8/10 painted tables match exact maroon/navy via SurfIdRep_c post-rebuild
 *    - ChilickAssem.SLDASM: zero bogus RGB(12, 0, 13), proper per-face inheritance on
 *      Components Container-1 and BackStand-1
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fflate = require('fflate');
const { SolidWorksLoader } = require('../src/web/loaders/solidworksLoader.js');

const PHOTOBOOTH_DIR = 'F:/Projects/PhotoBooth/PhotoBooth - Structure';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err.stack || err.message}`);
    failed++;
  }
}

function assertRgbClose(actual, expectedRgb255, label) {
  assert.ok(Array.isArray(actual) && actual.length === 3, `${label}: expected RGB array, got ${JSON.stringify(actual)}`);
  const act255 = actual.map(v => Math.round(v * 255));
  assert.deepStrictEqual(act255, expectedRgb255, `${label}: expected RGB(${expectedRgb255.join(',')}), got RGB(${act255.join(',')})`);
}

// ---------------------------------------------------------------------------
// Synthetic Binary Builders (MFC CArchive + DisplayLists + SW 2015 Container)
// ---------------------------------------------------------------------------

class MfcArchiveWriter {
  constructor(docVersion) {
    this.docVersion = docVersion >>> 0;
    this.chunks = [];
    this.nextId = 1;
    this.classIds = new Map();
    this.writeU32(this.docVersion);
    this.writeU32(0);
  }

  writeBytes(arr) {
    this.chunks.push(Buffer.from(arr));
  }

  writeZero(count) {
    this.chunks.push(Buffer.alloc(count, 0));
  }

  writeU16(v) {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(v & 0xFFFF, 0);
    this.chunks.push(b);
  }

  writeU32(v) {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0, 0);
    this.chunks.push(b);
  }

  writeI32(v) {
    const b = Buffer.alloc(4);
    b.writeInt32LE(v | 0, 0);
    this.chunks.push(b);
  }

  writeMfcString(str) {
    const u16 = Buffer.from(str, 'utf16le');
    const charLen = str.length;
    if (charLen < 0xFF) {
      this.writeBytes([0xFF, 0xFE, 0xFF, charLen]);
    } else {
      this.writeBytes([0xFF, 0xFE, 0xFF, 0xFF]);
      this.writeU16(charLen);
    }
    if (u16.length > 0) this.chunks.push(u16);
  }

  writeNewObject(className) {
    if (!this.classIds.has(className)) {
      this.writeU16(0xFFFF);
      this.writeU16(1); // schema
      this.writeU16(className.length);
      this.chunks.push(Buffer.from(className, 'ascii'));
      const classId = this.nextId++;
      const objId = this.nextId++;
      this.classIds.set(className, classId);
      return objId;
    }
    const classId = this.classIds.get(className);
    this.writeU16(0x8000 | classId);
    return this.nextId++;
  }

  writeBackRef(objId) {
    this.writeU16(objId);
  }

  writeNull() {
    this.writeU16(0x0000);
  }

  writeCStringHandle(str) {
    const id = this.writeNewObject('moCStringHandle_c');
    this.writeMfcString(str);
    return id;
  }

  writeExtObject(postZeroCount) {
    const id = this.writeNewObject('moExtObject_c');
    this.writeCStringHandle('');
    this.writeCStringHandle('Part1');
    this.writeZero(7);
    this.writeMfcString('');
    this.writeMfcString('');
    this.writeMfcString('');
    this.writeZero(4);
    this.writeMfcString('');
    this.writeBytes([0xFF, 0xFF, 0xFF, 0xFF]);
    this.writeZero(postZeroCount - 4);
    return id;
  }

  writeSurfIdRep(spec) {
    const id = this.writeNewObject(spec.cls);
    this.writeZero(2);
    this.writeNewObject('moFR_c');
    this.writeExtObject(16);
    this.writeU32(spec.featId);
    this.writeU32(100); // stamp
    if (spec.cls === 'moFromSktEntSurfIdRep_c') {
      this.writeI32(spec.a);
    } else if (spec.cls === 'moEndFaceSurfIdRep_c') {
      this.writeI32(spec.a);
      this.writeI32(spec.b);
    } else if (spec.cls === 'moShellSurfIdRep_c') {
      this.writeSurfIdRep(spec.inner);
    } else if (spec.cls === 'moFromSktEnt3IntSurfIdRep_c') {
      this.writeI32(spec.a);
      this.writeI32(spec.b);
      this.writeI32(spec.c);
    }
    return id;
  }

  writeVisualPropertiesAttr(rgb255OrNull, opts) {
    const attrId = this.writeNewObject('visStateVisualPropertiesAttribute_c');
    this.writeU32(1);
    if (!rgb255OrNull) {
      this.writeNull();
    } else {
      this.writeNewObject('moVisualProperties_c');
      this.writeBytes([rgb255OrNull[0], rgb255OrNull[1], rgb255OrNull[2], 0x00]);
      if (opts && opts.mfcLayout) {
        this.writeZero(4);
        const sec = opts.secondaryRgb || [192, 192, 192];
        this.writeBytes([sec[0], sec[1], sec[2], 0x00]);
        this.writeMfcString(opts.cstr1 || '');
        this.writeMfcString(opts.cstr2 || '');
        const f = Buffer.alloc(48);
        const tuple = opts.optical || [1.0, 1.0, 0.5, 0.3125, 0.0, 0.0];
        for (let k = 0; k < 6; k++) f.writeDoubleLE(tuple[k], k * 8);
        this.chunks.push(f);
      } else {
        this.writeZero(8);
      }
      this.writeBytes([0xFF, 0xFF, 0xFF, 0xFF]);
      this.writeZero(12);
    }
    return attrId;
  }

  writeVisualStateAttr() {
    const attrId = this.writeNewObject('visStateVisualStateAttribute_c');
    for (let i = 0; i < 5; i++) this.writeU32(1);
    return attrId;
  }

  writeDisplayStateAttr(name) {
    const attrId = this.writeNewObject('visStateDisplayStateAttribute_c');
    this.writeU32(1);
    this.writeMfcString(name);
    this.writeU32(1);
    return attrId;
  }

  toBuffer() {
    return Buffer.concat(this.chunks);
  }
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

function buildMinimalTableChunk(zOffsetMeters) {
  const buf = Buffer.alloc(16 + 4 + 16 + 48 + 16 + 48);
  let o = 0;
  buf.writeUInt32LE(4, o); buf.writeUInt32LE(8, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(1, o + 12); o += 16;
  buf.writeUInt32LE(4, o); o += 4;
  buf.writeUInt32LE(12, o); buf.writeUInt32LE(100, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(4, o + 12); o += 16;
  const z = zOffsetMeters || 0;
  const pts = [0, 0, z, 0.01, 0, z, 0, 0.01, z, 0.01, 0.01, z];
  for (const v of pts) { buf.writeFloatLE(v, o); o += 4; }
  buf.writeUInt32LE(12, o); buf.writeUInt32LE(100, o + 4); buf.writeUInt32LE(2, o + 8); buf.writeUInt32LE(4, o + 12); o += 16;
  for (let i = 0; i < 4; i++) {
    buf.writeFloatLE(0, o); buf.writeFloatLE(0, o + 4); buf.writeFloatLE(1, o + 8); o += 12;
  }
  return buf;
}

function encodeMfcUtf16(str) {
  const u16 = Buffer.from(str, 'utf16le');
  return Buffer.concat([Buffer.from([0xFF, 0xFE, 0xFF, str.length]), u16]);
}

function buildTableMetadataTrailer(faceId, featId, surfKeyStr) {
  // Mimics real SolidWorks uoTempFaceTessData_c layout:
  // first hit with faceId=0, featId=0, then second (final) hit with real faceId at hitOff-20, featId at hitOff-16
  const mfcStr = encodeMfcUtf16(surfKeyStr + ', \n');
  const firstPad = Buffer.alloc(24, 0);
  const secondPrefix = Buffer.alloc(20, 0);
  secondPrefix.writeUInt32LE(faceId >>> 0, 0); // hitOff - 20
  secondPrefix.writeUInt32LE(featId >>> 0, 4); // hitOff - 16
  const tail = Buffer.alloc(16, 0);
  return Buffer.concat([firstPad, mfcStr, secondPrefix, mfcStr, tail]);
}

function buildSyntheticPartVisualStates(docVersion) {
  const w = new MfcArchiveWriter(docVersion);
  // Root visStateKeyData_c
  w.writeNewObject('visStateKeyData_c');
  w.writeZero(32);
  w.writeMfcString('<Default>_Display State 1');
  w.writeZero(12);
  w.writeU32(0); // section1Count = 0 (part)
  w.writeU32(8); // section2Count = 8 (1 holder + 2 features + 5 faces)

  // 1. moCompHolder_c -> baseColor steel RGB(202, 209, 238)
  w.writeNewObject('moCompHolder_c');
  w.writeNewObject('moUnitComponent_c');
  w.writeZero(24);
  w.writeU32(docVersion);
  w.writeU32(1); w.writeU32(1); w.writeU32(2);
  w.writeVisualPropertiesAttr([202, 209, 238]);
  const sharedVisStateAttrId = w.writeVisualStateAttr();

  // 2. moCompFeature_c (featId=51) with NULL visualPropertiesAttribute
  w.writeNewObject('moCompFeature_c');
  w.writeNewObject('moUnitComponent_c');
  w.writeZero(16);
  w.writeU32(docVersion);
  w.writeU32(51); w.writeU32(1);
  w.writeU32(1); w.writeU32(1); w.writeU32(2);
  const nullVpAttrId = w.writeVisualPropertiesAttr(null);
  w.writeBackRef(sharedVisStateAttrId);

  // 3. moCompFeature_c (featId=77) with green RGB(40, 160, 80)
  w.writeNewObject('moCompFeature_c');
  w.writeNewObject('moUnitComponent_c');
  w.writeZero(16);
  w.writeU32(docVersion);
  w.writeU32(77); w.writeU32(2);
  w.writeU32(1); w.writeU32(1); w.writeU32(2);
  w.writeVisualPropertiesAttr([40, 160, 80]);
  w.writeBackRef(sharedVisStateAttrId);

  // Helper to emit moCompFace_c
  function emitFace(faceId, surfSpec, attrEmitter) {
    w.writeNewObject('moCompFace_c');
    w.writeNewObject('moUnitComponent_c');
    w.writeZero(16);
    w.writeU32(docVersion);
    w.writeZero(1); // docVer + 1 zero byte
    w.writeNewObject('moFaceRef_c');
    w.writeZero(16);
    w.writeU32(faceId); // +16
    w.writeZero(18);    // total 38 bytes
    w.writeSurfIdRep(surfSpec);
    // 1 neighbor SurfIdRep_c followed by 0x0000 terminator
    w.writeSurfIdRep({ cls: 'moEndFaceSurfIdRep_c', featId: 51, a: 0, b: 0 });
    w.writeU16(0x0000);
    w.writeZero(8);
    w.writeU32(docVersion);
    w.writeZero(10); // docVer + 10 zero bytes
    w.writeU32(1); w.writeU32(1); w.writeU32(2);
    const attrId = attrEmitter();
    w.writeBackRef(sharedVisStateAttrId);
    return attrId;
  }

  // 4. Face 9001: moFromSktEntSurfIdRep_c,51,4 -> NEW navy RGB(15, 23, 42)
  const navyAttrId = emitFace(9001, { cls: 'moFromSktEntSurfIdRep_c', featId: 51, a: 4 }, () =>
    w.writeVisualPropertiesAttr([15, 23, 42])
  );

  // 5. Face 9002: moShellSurfIdRep_c,53,<moFromSktEntSurfIdRep_c,51,4> -> BACK-REF to navyAttrId!
  emitFace(9002, {
    cls: 'moShellSurfIdRep_c',
    featId: 53,
    inner: { cls: 'moFromSktEntSurfIdRep_c', featId: 51, a: 4 }
  }, () => {
    w.writeBackRef(navyAttrId);
    return navyAttrId;
  });

  // 6. Face 9003: moEndFaceSurfIdRep_c,51,1,0 -> maroon RGB(127, 29, 29)
  emitFace(9003, { cls: 'moEndFaceSurfIdRep_c', featId: 51, a: 1, b: 0 }, () =>
    w.writeVisualPropertiesAttr([127, 29, 29])
  );

  // 7. Face 9004: moFromSktEnt3IntSurfIdRep_c,73,9,-1,0 -> pure black RGB(0, 0, 0)
  emitFace(9004, { cls: 'moFromSktEnt3IntSurfIdRep_c', featId: 73, a: 9, b: -1, c: 0 }, () =>
    w.writeVisualPropertiesAttr([0, 0, 0])
  );

  // 8. Face 9005: moFromSktEntSurfIdRep_c,51,99 -> BACK-REF to nullVpAttrId (must NOT paint!)
  emitFace(9005, { cls: 'moFromSktEntSurfIdRep_c', featId: 51, a: 99 }, () => {
    w.writeBackRef(nullVpAttrId);
    return nullVpAttrId;
  });

  w.writeZero(8); // trailing 0 GUIDs
  return w.toBuffer();
}

function buildSyntheticAssemblyVisualStates(docVersion) {
  const w = new MfcArchiveWriter(docVersion);
  w.writeNewObject('visStateKeyData_c');
  w.writeZero(32);
  w.writeMfcString('Display State-1');
  w.writeZero(12);
  w.writeU32(2); // section1Count = 2 moContextChainComponent_c entries

  let cstrEmptyId = 0;
  let cstrAsmId = 0;
  let nullAttrId = 0;
  let visStateId = 0;
  let dispStateId = 0;

  function emitComp(compName, overrideRgbOrNull, isFirst) {
    w.writeNewObject('moContextChainComponent_c');
    w.writeZero(2);
    w.writeNewObject('moReferenceChain_c');
    w.writeU16(1);
    w.writeNewObject('moExtFeatureList_c');
    w.writeU32(1);
    // In exact SolidWorks order, moExtFeature_c becomes classId=9 (0x8009 LE on 2nd entry!)
    w.writeNewObject('moExtFeature_c');
    if (isFirst) {
      cstrEmptyId = w.writeCStringHandle('');    // objId=12 (0x000C)
      cstrAsmId = w.writeCStringHandle('Assem1'); // objId=13 (0x000D)
    } else {
      // Exact bytes right after 0x09 0x80 are 0c 00 0d 00 — previously falsely decoded as RGB(12, 0, 13)!
      w.writeBackRef(cstrEmptyId);
      w.writeBackRef(cstrAsmId);
    }
    w.writeZero(7);
    w.writeMfcString('');
    w.writeMfcString('');
    w.writeMfcString('');
    w.writeZero(1);
    w.writeMfcString('');
    w.writeBytes([0xFF, 0xFF, 0xFF, 0xFF]);
    w.writeZero(5);
    w.writeCStringHandle(compName);
    w.writeZero(2);
    w.writeBytes([0xFF, 0xFF, 0xFF, 0xFF]);
    w.writeZero(4);
    w.writeMfcString('');
    w.writeBytes([0xFF, 0xFF, 0xFF, 0xFF]);
    w.writeU32(203);
    w.writeExtObject(20);
    w.writeU32(1); w.writeU32(1); w.writeU32(3);
    if (isFirst) {
      nullAttrId = w.writeVisualPropertiesAttr(overrideRgbOrNull);
      visStateId = w.writeVisualStateAttr();
      dispStateId = w.writeDisplayStateAttr('<Default>_Display State 1');
    } else {
      if (overrideRgbOrNull) {
        w.writeVisualPropertiesAttr(overrideRgbOrNull);
      } else {
        w.writeBackRef(nullAttrId);
      }
      w.writeBackRef(visStateId);
      w.writeBackRef(dispStateId);
    }
  }

  emitComp('PartInherit-1', null, true);
  emitComp('PartOverride-1', [255, 128, 0], false);

  w.writeU32(0); // section2Count = 0
  w.writeZero(8);
  return w.toBuffer();
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

async function run() {
  console.log('\n=== SolidWorks MFC CArchive & Per-Face Appearance Tests ===\n');

  await test('Synthetic MFC CArchive: dynamic docVersion, shared back-refs, NULL attrs, recursive SurfIdRep_c, pure black', async () => {
    const customDocVer = 18500; // Non-SW2024 version (proves zero hardcoding of 17000/0x4268)
    const vsBuf = buildSyntheticPartVisualStates(customDocVer);
    const parsed = SolidWorksLoader.parseVisualStates(vsBuf);

    assert.ok(parsed && parsed.parsed === true, 'Expected valid parsed MFC VisualStates object');
    assert.strictEqual(parsed.docVersion, customDocVer);
    assert.strictEqual(parsed.displayStateName, '<Default>_Display State 1');
    assertRgbClose(parsed.baseColor, [202, 209, 238], 'baseColor');

    // Feature 51 had NULL visual properties; feature 77 had green
    assert.strictEqual(parsed.featureColorsById.has(51), false, 'NULL feature attribute must not record a color');
    assertRgbClose(parsed.featureColorsById.get(77), [40, 160, 80], 'feature 77');

    // Faces by SurfIdRep_c (including back-ref shared navy and recursive moShellSurfIdRep_c)
    assertRgbClose(parsed.faceColorsBySurfKey.get('moFromSktEntSurfIdRep_c,51,4'), [15, 23, 42], 'face 9001 surfKey');
    assertRgbClose(parsed.faceColorsBySurfKey.get('moShellSurfIdRep_c,53,<moFromSktEntSurfIdRep_c,51,4>'), [15, 23, 42], 'face 9002 back-ref surfKey');
    assertRgbClose(parsed.faceColorsBySurfKey.get('moEndFaceSurfIdRep_c,51,1,0'), [127, 29, 29], 'face 9003 surfKey');
    assertRgbClose(parsed.faceColorsBySurfKey.get('moFromSktEnt3IntSurfIdRep_c,73,9,-1,0'), [0, 0, 0], 'face 9004 pure black');

    // Face 9005 referenced NULL attribute -> must NOT appear in face maps
    assert.strictEqual(parsed.faceColorsBySurfKey.has('moFromSktEntSurfIdRep_c,51,99'), false, 'NULL face attr must not map');
    assert.strictEqual(parsed.faceColorsById.has(9005), false, 'NULL face attr must not map by faceId');

    // Face IDs also recorded
    assertRgbClose(parsed.faceColorsById.get(9001), [15, 23, 42], 'face 9001 by id');
    assertRgbClose(parsed.faceColorsById.get(9002), [15, 23, 42], 'face 9002 by id');
    assertRgbClose(parsed.faceColorsById.get(9003), [127, 29, 29], 'face 9003 by id');
    assertRgbClose(parsed.faceColorsById.get(9004), [0, 0, 0], 'face 9004 by id');
  });

  await test('Synthetic Forward DisplayLists binding: exact precedence (SurfIdRep_c > stale faceId > featureId > baseColor)', async () => {
    const customDocVer = 19200;
    const vsBuf = buildSyntheticPartVisualStates(customDocVer);

    // 5 tables with distinct z offsets and forward metadata trailers:
    // T0: surfKey matches navy, while dlFaceId=9003 (maroon) & dlFeatId=77 (green) -> SurfIdRep_c wins (navy)!
    // T1: unmatched surfKey, dlFaceId=9003 (maroon), dlFeatId=77 (green) -> faceId wins (maroon)!
    // T2: unmatched surfKey & dlFaceId, dlFeatId=77 (green) -> featureId wins (green)!
    // T3: recursive shell surfKey (shared back-ref navy) with stale dlFaceId=12345 -> SurfIdRep_c wins (navy)!
    // T4: unpainted face -> baseColor wins (steel RGB(202,209,238))!
    const dlBuf = Buffer.concat([
      Buffer.alloc(32, 0),
      buildMinimalTableChunk(0.00), buildTableMetadataTrailer(9003, 77, 'moFromSktEntSurfIdRep_c,51,4'),
      buildMinimalTableChunk(0.01), buildTableMetadataTrailer(9003, 77, 'moFromSktEntSurfIdRep_c,99,1'),
      buildMinimalTableChunk(0.02), buildTableMetadataTrailer(8888, 77, 'moFromSktEntSurfIdRep_c,77,5'),
      buildMinimalTableChunk(0.03), buildTableMetadataTrailer(12345, 53, 'moShellSurfIdRep_c,53,<moFromSktEntSurfIdRep_c,51,4>'),
      buildMinimalTableChunk(0.04), buildTableMetadataTrailer(5555, 51, 'moEndFaceSurfIdRep_c,51,0,0')
    ]);

    const partBuf = buildSynthetic2015Container([
      { name: 'Contents/DisplayLists', payload: dlBuf },
      { name: 'ThirdPtyStore/VisualStates', payload: vsBuf }
    ]);

    const res = await SolidWorksLoader.parse(partBuf, 'SyntheticPrecedence.SLDPRT');
    assert.strictEqual(res.meshCount, 1);
    const mesh = res.meshes[0];

    // Base color MUST remain default steel (not overwritten by painted face colors!)
    assertRgbClose(mesh.color, [202, 209, 238], 'part baseColor');
    assert.strictEqual(mesh.brepFaces.length, 5, 'Expected 5 brepFaces');

    assertRgbClose(mesh.brepFaces[0].color, [15, 23, 42], 'T0 SurfIdRep_c > stale faceId');
    assertRgbClose(mesh.brepFaces[1].color, [127, 29, 29], 'T1 faceId > featureId');
    assertRgbClose(mesh.brepFaces[2].color, [40, 160, 80], 'T2 featureId fallback');
    assertRgbClose(mesh.brepFaces[3].color, [15, 23, 42], 'T3 recursive moShellSurfIdRep_c back-ref');
    assertRgbClose(mesh.brepFaces[4].color, [202, 209, 238], 'T4 unpainted steel baseColor');
  });

  await test('Synthetic Assembly moContextChainComponent_c: 0x8009 non-collision, NULL inheritance, genuine override', async () => {
    const docVer = 17500;
    const asmVsBuf = buildSyntheticAssemblyVisualStates(docVer);

    // Confirm the exact sequence [0x09, 0x80, 0x0c, 0x00, 0x0d, 0x00] exists in asmVsBuf
    const bogusSeq = Buffer.from([0x09, 0x80, 0x0c, 0x00, 0x0d, 0x00]);
    assert.ok(asmVsBuf.indexOf(bogusSeq) >= 0, 'Test fixture must contain 09 80 0c 00 0d 00 pattern');

    const parsed = SolidWorksLoader.parseVisualStates(asmVsBuf);
    assert.ok(parsed && parsed.parsed === true);
    assert.strictEqual(parsed.baseColor, null, 'Assembly must not yield bogus baseColor');
    assert.strictEqual(parsed.componentColorsByName.has('PartInherit-1'), false, 'NULL comp attr must not override');
    assertRgbClose(parsed.componentColorsByName.get('PartOverride-1'), [255, 128, 0], 'PartOverride-1 assembly override');

    // End-to-end assembly parse with sibling parts
    const partVsBuf = buildSyntheticPartVisualStates(docVer);
    const partDlBuf = Buffer.concat([
      Buffer.alloc(32, 0),
      buildMinimalTableChunk(0.00), buildTableMetadataTrailer(9001, 51, 'moFromSktEntSurfIdRep_c,51,4'),
      buildMinimalTableChunk(0.01), buildTableMetadataTrailer(5555, 51, 'moEndFaceSurfIdRep_c,51,0,0')
    ]);
    const partBuf = buildSynthetic2015Container([
      { name: 'Contents/DisplayLists', payload: partDlBuf },
      { name: 'ThirdPtyStore/VisualStates', payload: partVsBuf }
    ]);

    const compTreeXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<swSolidWorks swVersion="17500">',
      '  <swHeader>',
      '    <swFile id="1" swDocType="ASSEMBLY" swPath="SynthAsm.SLDASM"/>',
      '    <swFile id="2" swDocType="PART" swPath="C:\\Parts\\PartInherit.SLDPRT"/>',
      '    <swFile id="3" swDocType="PART" swPath="C:\\Parts\\PartOverride.SLDPRT"/>',
      '  </swHeader>',
      '  <swModelList>',
      '    <swModel id="10" swName="SynthAsm" swFileRef="1">',
      '      <swReference id="11" swName="PartInherit" swReferenceNumber="1" swModelRef="2" swSuppressed="NO" swHidden="NO" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>',
      '      <swReference id="12" swName="PartOverride" swReferenceNumber="1" swModelRef="3" swSuppressed="NO" swHidden="NO" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0.1 0 0 1"/>',
      '    </swModel>',
      '    <swModel id="2" swName="PartInherit" swFileRef="2"/>',
      '    <swModel id="3" swName="PartOverride" swFileRef="3"/>',
      '  </swModelList>',
      '  <swConfigurationList>',
      '    <swConfiguration id="20" swName="Default" swMostRecentConfiguration="YES" swModelRef="10"/>',
      '  </swConfigurationList>',
      '</swSolidWorks>'
    ].join('\n');

    const asmBuf = buildSynthetic2015Container([
      { name: 'swXmlContents/COMPINSTANCETREE', payload: Buffer.from(compTreeXml, 'utf8') },
      { name: 'ThirdPtyStore/VisualStates', payload: asmVsBuf }
    ]);

    const asmBlocks = SolidWorksLoader.readBlocks(asmBuf);
    assert.strictEqual(SolidWorksLoader.extractAppearanceColor(asmBlocks), null, 'extractAppearanceColor must return null, not RGB(12,0,13)');

    const asmRes = await SolidWorksLoader.parse(asmBuf, 'SynthAsm.SLDASM', async () => partBuf);
    assert.strictEqual(asmRes.meshCount, 2);

    const inheritMesh = asmRes.meshes.find(m => m.name === 'PartInherit-1');
    const overrideMesh = asmRes.meshes.find(m => m.name === 'PartOverride-1');
    assert.ok(inheritMesh && overrideMesh);

    // PartInherit-1 inherits part steel baseColor + 2 per-face colors (T0 navy, T1 steel)
    assertRgbClose(inheritMesh.color, [202, 209, 238], 'PartInherit-1 baseColor');
    assert.strictEqual(inheritMesh.brepFaces.length, 2);
    assertRgbClose(inheritMesh.brepFaces[0].color, [15, 23, 42], 'PartInherit-1 T0 navy');
    assertRgbClose(inheritMesh.brepFaces[1].color, [202, 209, 238], 'PartInherit-1 T1 steel');

    // PartOverride-1 gets assembly-level orange override
    assertRgbClose(overrideMesh.color, [255, 128, 0], 'PartOverride-1 orange override');
  });

  await test('Real SW moVisualProperties_c optical layout: #C0C0C0 + Steel/empty CStrings stay opaque, genuine transparency preserved', async () => {
    const dv = 17500;
    const w = new MfcArchiveWriter(dv);
    w.writeNewObject('visStateKeyData_c');
    w.writeZero(32);
    w.writeMfcString('<Default>_Display State 1');
    w.writeZero(12);
    w.writeU32(0); // section1Count
    w.writeU32(3); // moCompHolder_c (opaque + "Steel") + moCompFace_c (opaque + empty CStrings) + moCompBody_c (genuine glass transparency=0.65)

    // Holder with #C0C0C0 specular + "Steel" + transparency=0.0 (previously misread as 0.247 opacity!)
    w.writeNewObject('moCompHolder_c');
    w.writeNewObject('moUnitComponent_c');
    w.writeZero(24);
    w.writeU32(dv);
    w.writeU32(1); w.writeU32(1); w.writeU32(1);
    w.writeVisualPropertiesAttr([127, 29, 29], { mfcLayout: true, secondaryRgb: [192, 192, 192], cstr1: '', cstr2: 'Steel', optical: [1.0, 1.0, 0.5, 0.3125, 0.0, 0.0] });

    // Face with #C0C0C0 specular + two empty CStrings + transparency=0.0 (previously misread as 0.5 opacity!)
    w.writeNewObject('moCompFace_c');
    w.writeNewObject('moUnitComponent_c');
    w.writeZero(16);
    w.writeU32(dv);
    w.writeZero(1);
    w.writeNewObject('moFaceRef_c');
    w.writeZero(16);
    w.writeU32(4242);
    w.writeZero(18);
    w.writeSurfIdRep({ cls: 'moFromSktEntSurfIdRep_c', featId: 51, a: 4 });
    w.writeU16(0x0000);
    w.writeZero(8);
    w.writeU32(dv);
    w.writeZero(10);
    w.writeU32(1); w.writeU32(1); w.writeU32(1);
    w.writeVisualPropertiesAttr([15, 23, 42], { mfcLayout: true, secondaryRgb: [192, 192, 192], cstr1: '', cstr2: '', optical: [1.0, 1.0, 0.5, 0.3125, 0.0, 0.0] });

    // Body with genuine glass transparency = 0.65 after "Glass" CString -> opacity = 0.35
    w.writeNewObject('moCompBody_c');
    w.writeNewObject('moUnitComponent_c');
    w.writeZero(16);
    w.writeU32(dv);
    w.writeU32(99); w.writeU32(1);
    w.writeU32(1); w.writeU32(1); w.writeU32(1);
    w.writeVisualPropertiesAttr([186, 230, 253], { mfcLayout: true, secondaryRgb: [255, 255, 255], cstr1: 'clear', cstr2: 'Glass', optical: [0.8, 0.8, 0.9, 0.75, 0.65, 0.0] });

    const vs = SolidWorksLoader.parseVisualStates(w.toBuffer());
    assert.ok(vs && vs.parsed);
    assertRgbClose(vs.baseVisualProps.color, [127, 29, 29], 'Holder color');
    assert.strictEqual(vs.baseVisualProps.opacity, 1, 'Steel #C0C0C0 holder must stay opaque (opacity=1)');
    assert.strictEqual(vs.baseVisualProps.transparency, 0);

    const faceVp = vs.faceVisualPropsById.get(4242);
    assert.ok(faceVp);
    assertRgbClose(faceVp.color, [15, 23, 42], 'Face color');
    assert.strictEqual(faceVp.opacity, 1, 'Empty-CString #C0C0C0 face must stay opaque (opacity=1)');
    assert.strictEqual(faceVp.transparency, 0);

    const glassVp = vs.bodyColorsById.get(99);
    assert.ok(glassVp);
    assert.ok(Math.abs(glassVp.transparency - 0.65) < 1e-6, 'Genuine transparency=0.65 after CStrings must be preserved');
    assert.ok(Math.abs(glassVp.opacity - 0.35) < 1e-6, 'Genuine opacity=0.35 after CStrings must be preserved');
  });

  // -------------------------------------------------------------------------
  // Real SolidWorks Fixture Tests (gracefully skipped only if file missing)
  // -------------------------------------------------------------------------

  const containerPath = path.join(PHOTOBOOTH_DIR, 'Components Container.SLDPRT');
  if (!fs.existsSync(containerPath)) {
    console.log(`  [SKIP] Real fixture Components Container.SLDPRT not found at ${containerPath}`);
  } else {
    await test('Real fixture: Components Container.SLDPRT (T3 navy, T4/T6 maroon, unpainted steel)', async () => {
      const res = await SolidWorksLoader.parse(fs.readFileSync(containerPath), 'Components Container.SLDPRT');
      assert.strictEqual(res.meshCount, 1);
      const mesh = res.meshes[0];
      assertRgbClose(mesh.color, [202, 209, 238], 'Components Container baseColor');
      assert.strictEqual(mesh.brepFaces.length, 22, 'Expected 22 faces');

      for (let i = 0; i < mesh.brepFaces.length; i++) {
        const face = mesh.brepFaces[i];
        if (i === 3) {
          assertRgbClose(face.color, [15, 23, 42], 'Components Container T3 (front cutout)');
        } else if (i === 4 || i === 6) {
          assertRgbClose(face.color, [127, 29, 29], `Components Container T${i} (side wall)`);
        } else {
          assertRgbClose(face.color, [202, 209, 238], `Components Container T${i} (unpainted)`);
        }
      }
    });
  }

  const backStandPath = path.join(PHOTOBOOTH_DIR, 'BackStand.SLDPRT');
  if (!fs.existsSync(backStandPath)) {
    console.log(`  [SKIP] Real fixture BackStand.SLDPRT not found at ${backStandPath}`);
  } else {
    await test('Real fixture: BackStand.SLDPRT (8/10 painted maroon/navy via SurfIdRep_c post-rebuild)', async () => {
      const res = await SolidWorksLoader.parse(fs.readFileSync(backStandPath), 'BackStand.SLDPRT');
      assert.strictEqual(res.meshCount, 1);
      const mesh = res.meshes[0];
      assertRgbClose(mesh.color, [202, 209, 238], 'BackStand baseColor');
      assert.strictEqual(mesh.brepFaces.length, 10, 'Expected 10 faces');

      const expected = [
        [15, 23, 42],    // T0: moFromSktEntSurfIdRep_c,37,7 -> navy
        [202, 209, 238], // T1: unpainted steel
        [202, 209, 238], // T2: unpainted steel
        [127, 29, 29],   // T3: moFromSktEntSurfIdRep_c,37,10 -> maroon
        [127, 29, 29],   // T4: moFromSktEntSurfIdRep_c,37,8 -> maroon
        [15, 23, 42],    // T5: moFromSktEntSurfIdRep_c,37,7 -> navy
        [127, 29, 29],   // T6: moFromSktEntSurfIdRep_c,37,9 -> maroon
        [15, 23, 42],    // T7: moShellSurfIdRep_c,40,<moFromSktEntSurfIdRep_c,37,10> -> navy
        [15, 23, 42],    // T8: moShellSurfIdRep_c,40,<moFromSktEntSurfIdRep_c,37,8> -> navy
        [15, 23, 42]     // T9: moShellSurfIdRep_c,40,<moFromSktEntSurfIdRep_c,37,9> -> navy
      ];

      let paintedCount = 0;
      for (let i = 0; i < expected.length; i++) {
        assertRgbClose(mesh.brepFaces[i].color, expected[i], `BackStand T${i}`);
        if (expected[i][0] !== 202) paintedCount++;
      }
      assert.strictEqual(paintedCount, 8);
    });
  }

  const asmPath = path.join(PHOTOBOOTH_DIR, 'ChilickAssem.SLDASM');
  if (!fs.existsSync(asmPath)) {
    console.log(`  [SKIP] Real fixture ChilickAssem.SLDASM not found at ${asmPath}`);
  } else {
    await test('Real fixture: ChilickAssem.SLDASM (zero bogus RGB(12,0,13) & proper per-face inheritance)', async () => {
      const asmBuf = fs.readFileSync(asmPath);
      const asmBlocks = SolidWorksLoader.readBlocks(asmBuf);
      assert.strictEqual(SolidWorksLoader.extractAppearanceColor(asmBlocks), null, 'ChilickAssem docColor must be null');

      const siblingResolver = async (sibName) => {
        const p = path.join(PHOTOBOOTH_DIR, sibName);
        return fs.existsSync(p) ? fs.readFileSync(p) : null;
      };
      const res = await SolidWorksLoader.parse(asmBuf, 'ChilickAssem.SLDASM', siblingResolver);
      assert.ok(res.meshCount >= 8, `Expected >= 8 meshes, got ${res.meshCount}`);

      // Zero bogus RGB(12, 0, 13) on any mesh or face
      for (const m of res.meshes) {
        const c255 = m.color.map(v => Math.round(v * 255));
        assert.notDeepStrictEqual(c255, [12, 0, 13], `${m.name}: bogus RGB(12,0,13) detected`);
        for (const f of (m.brepFaces || [])) {
          if (f.color) {
            const fc255 = f.color.map(v => Math.round(v * 255));
            assert.notDeepStrictEqual(fc255, [12, 0, 13], `${m.name} face ${f.id}: bogus RGB(12,0,13) detected`);
          }
        }
      }

      // Components Container-1 inherits exact base + per-face colors
      const cc = res.meshes.find(m => m.name === 'Components Container-1');
      assert.ok(cc, 'Expected Components Container-1 in ChilickAssem');
      assertRgbClose(cc.color, [202, 209, 238], 'Components Container-1 baseColor');
      assert.strictEqual(cc.brepFaces.length, 22);
      assertRgbClose(cc.brepFaces[3].color, [15, 23, 42], 'Components Container-1 T3 navy');
      assertRgbClose(cc.brepFaces[4].color, [127, 29, 29], 'Components Container-1 T4 maroon');
      assertRgbClose(cc.brepFaces[6].color, [127, 29, 29], 'Components Container-1 T6 maroon');
      assertRgbClose(cc.brepFaces[0].color, [202, 209, 238], 'Components Container-1 T0 steel');

      // BackStand-1 inherits exact base + 8/10 painted per-face colors
      const bs = res.meshes.find(m => m.name === 'BackStand-1');
      assert.ok(bs, 'Expected BackStand-1 in ChilickAssem');
      assertRgbClose(bs.color, [202, 209, 238], 'BackStand-1 baseColor');
      assert.strictEqual(bs.brepFaces.length, 10);
      assertRgbClose(bs.brepFaces[0].color, [15, 23, 42], 'BackStand-1 T0 navy');
      assertRgbClose(bs.brepFaces[1].color, [202, 209, 238], 'BackStand-1 T1 steel');
      assertRgbClose(bs.brepFaces[3].color, [127, 29, 29], 'BackStand-1 T3 maroon');
      assertRgbClose(bs.brepFaces[7].color, [15, 23, 42], 'BackStand-1 T7 shell navy');

      // Every PhotoBooth body and face in ChilickAssem must be solid opaque (no false 0.247 / 0.5 transparency)
      for (const m of res.meshes) {
        assert.strictEqual(m.opacity, undefined, `${m.name}: must stay opaque (opacity undefined)`);
        assert.strictEqual(m.transparent, undefined, `${m.name}: must stay non-transparent`);
        for (const f of (m.brepFaces || [])) {
          assert.strictEqual(f.opacity, undefined, `${m.name} face ${f.id}: must stay opaque`);
        }
      }
    });
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
