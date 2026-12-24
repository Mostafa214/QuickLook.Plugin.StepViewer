/**
 * QuickLook CAD Studio v4.5 - SolidWorks Intelligence Parser & Cache Suite (T11)
 * Run: node tests/test_v45_solidworks_intelligence.js
 */
'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fflate = require('fflate');

const ROOT = path.resolve(__dirname, '..');
const loadSwLoader = () => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'loaders', 'solidworksLoader.js')).href);
const loadSwProps = () => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'loaders', 'solidworksProperties.js')).href);
const loadSwTree = () => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'loaders', 'solidworksFeatureTree.js')).href);
const loadModelCache = () => import(pathToFileURL(path.join(ROOT, 'src', 'web', 'core', 'modelCache.js')).href);

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ---------------------------------------------------------------------------
// Synthetic Binary Container Builders (Modern 2015+ & Legacy OLE2 MS-CFB)
// ---------------------------------------------------------------------------

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function encodeUtf16LE(str, withBom = false) {
  const offset = withBom ? 2 : 0;
  const out = new Uint8Array(offset + str.length * 2);
  if (withBom) {
    out[0] = 0xFF;
    out[1] = 0xFE;
  }
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[offset + i * 2] = code & 0xFF;
    out[offset + i * 2 + 1] = (code >>> 8) & 0xFF;
  }
  return out;
}

function encodeUtf8(str) {
  return new TextEncoder().encode(str);
}

function writeU16LE(buf, off, val) {
  buf[off] = val & 0xFF;
  buf[off + 1] = (val >>> 8) & 0xFF;
}

function writeU32LE(buf, off, val) {
  buf[off] = val & 0xFF;
  buf[off + 1] = (val >>> 8) & 0xFF;
  buf[off + 2] = (val >>> 16) & 0xFF;
  buf[off + 3] = (val >>> 24) & 0xFF;
}

function concatBytes(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function buildModernSwContainer(entries) {
  const sig = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
  const chunks = [new Uint8Array([0x53, 0x57, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00])];
  for (const entry of entries) {
    const raw = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const compressed = fflate.deflateSync(raw);
    const nameLen = entry.name.length;
    const hdr = new Uint8Array(26 + nameLen);
    hdr.set(sig, 0);
    writeU32LE(hdr, 6, entry.typeId || 1);
    writeU32LE(hdr, 10, crc32(raw));
    writeU32LE(hdr, 14, compressed.length);
    writeU32LE(hdr, 18, raw.length);
    writeU32LE(hdr, 22, nameLen);
    for (let i = 0; i < nameLen; i++) {
      const ch = entry.name.charCodeAt(i);
      hdr[26 + i] = ((ch & 0x0F) << 4) | ((ch & 0xF0) >> 4);
    }
    chunks.push(hdr, compressed);
  }
  return concatBytes(chunks);
}

function buildMfcDefinitionStream(items) {
  const chunks = [new Uint8Array([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])];
  for (const item of items) {
    if (item.mode === 'raw') {
      chunks.push(item.bytes);
      continue;
    }
    const textBytes = encodeUtf16LE(item.text, false);
    if (item.mode === 'mfc_u8') {
      const prefix = new Uint8Array([0xFF, 0xFE, 0xFF, item.text.length]);
      const suffix = new Uint8Array([0x00, 0x00, 0x01, 0x00]);
      chunks.push(prefix, textBytes, suffix);
    } else if (item.mode === 'mfc_u16') {
      const prefix = new Uint8Array(6);
      prefix[0] = 0xFF; prefix[1] = 0xFE; prefix[2] = 0xFF; prefix[3] = 0xFF;
      writeU16LE(prefix, 4, item.text.length);
      chunks.push(prefix, textBytes, new Uint8Array([0x02, 0x00]));
    } else if (item.mode === 'utf16_null') {
      chunks.push(textBytes, new Uint8Array([0x00, 0x00, 0xAA, 0x55]));
    }
  }
  return concatBytes(chunks);
}

function buildOle2PropertySet(sections) {
  const numSections = sections.length;
  const headerSize = 28 + numSections * 20;
  const sectionBufs = [];
  const sectionOffsets = [];
  let curOffset = headerSize;

  for (const sec of sections) {
    const entries = [];
    if (sec.dictionary && sec.dictionary.size > 0) {
      const dictChunks = [];
      const countBuf = new Uint8Array(4);
      writeU32LE(countBuf, 0, sec.dictionary.size);
      dictChunks.push(countBuf);
      for (const [pid, name] of sec.dictionary.entries()) {
        const nameBytes = encodeUtf8(name + '\0');
        const entHdr = new Uint8Array(8);
        writeU32LE(entHdr, 0, pid);
        writeU32LE(entHdr, 4, nameBytes.length);
        dictChunks.push(entHdr, nameBytes);
      }
      entries.push({ pid: 0, raw: concatBytes(dictChunks) });
    }

    if (sec.codePage !== undefined) {
      const cpBuf = new Uint8Array(8);
      writeU16LE(cpBuf, 0, 0x0002); // VT_I2
      writeU16LE(cpBuf, 4, sec.codePage);
      entries.push({ pid: 1, raw: cpBuf });
    }

    for (const p of sec.props) {
      if (p.type === 'lpstr') {
        const strBytes = encodeUtf8(String(p.value) + '\0');
        const paddedLen = (strBytes.length + 3) & ~3;
        const valBuf = new Uint8Array(8 + paddedLen);
        writeU16LE(valBuf, 0, 0x001E);
        writeU32LE(valBuf, 4, strBytes.length);
        valBuf.set(strBytes, 8);
        entries.push({ pid: p.pid, raw: valBuf });
      } else if (p.type === 'lpwstr') {
        const strWithNull = String(p.value) + '\0';
        const wBytes = encodeUtf16LE(strWithNull, false);
        const paddedLen = (wBytes.length + 3) & ~3;
        const valBuf = new Uint8Array(8 + paddedLen);
        writeU16LE(valBuf, 0, 0x001F);
        writeU32LE(valBuf, 4, strWithNull.length);
        valBuf.set(wBytes, 8);
        entries.push({ pid: p.pid, raw: valBuf });
      } else if (p.type === 'i4') {
        const valBuf = new Uint8Array(8);
        writeU16LE(valBuf, 0, 0x0003);
        new DataView(valBuf.buffer).setInt32(4, Number(p.value), true);
        entries.push({ pid: p.pid, raw: valBuf });
      } else if (p.type === 'r8') {
        const valBuf = new Uint8Array(12);
        writeU16LE(valBuf, 0, 0x0005);
        new DataView(valBuf.buffer).setFloat64(4, Number(p.value), true);
        entries.push({ pid: p.pid, raw: valBuf });
      }
    }

    const propTableStart = 8;
    let relCursor = propTableStart + entries.length * 8;
    const relOffsets = [];
    for (const e of entries) {
      relOffsets.push(relCursor);
      relCursor += e.raw.length;
    }
    const secSize = relCursor;
    const secBuf = new Uint8Array(secSize);
    writeU32LE(secBuf, 0, secSize);
    writeU32LE(secBuf, 4, entries.length);
    for (let i = 0; i < entries.length; i++) {
      writeU32LE(secBuf, 8 + i * 8, entries[i].pid);
      writeU32LE(secBuf, 8 + i * 8 + 4, relOffsets[i]);
      secBuf.set(entries[i].raw, relOffsets[i]);
    }
    sectionOffsets.push(curOffset);
    sectionBufs.push(secBuf);
    curOffset += secSize;
  }

  const hdr = new Uint8Array(headerSize);
  writeU16LE(hdr, 0, 0xFFFE); // byteOrder
  writeU16LE(hdr, 2, 0);      // version
  writeU32LE(hdr, 24, numSections);
  for (let s = 0; s < numSections; s++) {
    const fmtid = sections[s].fmtid || [];
    for (let b = 0; b < Math.min(16, fmtid.length); b++) {
      hdr[28 + s * 20 + b] = fmtid[b];
    }
    writeU32LE(hdr, 28 + s * 20 + 16, sectionOffsets[s]);
  }
  return concatBytes([hdr, ...sectionBufs]);
}

function buildOle2Container(streams) {
  const sectorSize = 512;
  const totalDirEntries = 1 + streams.length;
  const dirSectors = Math.ceil(totalDirEntries / 4);
  const firstDataSector = 1 + dirSectors;

  // Allocate sectors for each stream
  const streamLayouts = [];
  let nextSector = firstDataSector;
  for (const st of streams) {
    const data = st.data instanceof Uint8Array ? st.data : new Uint8Array(st.data);
    const numSec = Math.max(1, Math.ceil(data.length / sectorSize));
    streamLayouts.push({ name: st.name, data, startSector: nextSector, numSec });
    nextSector += numSec;
  }

  const totalSectors = nextSector;
  const out = new Uint8Array((1 + totalSectors) * sectorSize);
  out.fill(0);

  // Header (sector -1)
  const magic = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
  out.set(magic, 0);
  writeU16LE(out, 0x18, 0x003E);
  writeU16LE(out, 0x1A, 0x0003); // v3
  writeU16LE(out, 0x1C, 0xFFFE);
  writeU16LE(out, 0x1E, 9);      // 512-byte sectors
  writeU16LE(out, 0x20, 6);      // 64-byte mini sectors
  writeU32LE(out, 0x2C, 1);      // 1 FAT sector
  writeU32LE(out, 0x30, 1);      // firstDirSector = 1
  writeU32LE(out, 0x38, 4096);
  writeU32LE(out, 0x3C, 0xFFFFFFFE);
  writeU32LE(out, 0x40, 0);
  writeU32LE(out, 0x44, 0xFFFFFFFE);
  writeU32LE(out, 0x48, 0);
  writeU32LE(out, 0x4C, 0);      // FAT sector 0
  for (let i = 1; i < 109; i++) {
    writeU32LE(out, 0x4C + i * 4, 0xFFFFFFFF);
  }

  // FAT (sector 0 -> file offset 512)
  const fatBase = sectorSize;
  for (let i = 0; i < 128; i++) writeU32LE(out, fatBase + i * 4, 0xFFFFFFFF);
  writeU32LE(out, fatBase + 0 * 4, 0xFFFFFFFD); // FATSECT
  for (let d = 0; d < dirSectors; d++) {
    const sId = 1 + d;
    writeU32LE(out, fatBase + sId * 4, (d + 1 < dirSectors) ? (sId + 1) : 0xFFFFFFFE);
  }
  for (const sl of streamLayouts) {
    for (let k = 0; k < sl.numSec; k++) {
      const sId = sl.startSector + k;
      writeU32LE(out, fatBase + sId * 4, (k + 1 < sl.numSec) ? (sId + 1) : 0xFFFFFFFE);
    }
  }

  // Directory entries (sector 1+)
  function writeDirEntry(entryIdx, name, objType, left, right, child, startSector, size) {
    const base = (1 + 1) * sectorSize + entryIdx * 128;
    const wName = encodeUtf16LE(name + '\0', false);
    out.set(wName.subarray(0, 64), base);
    writeU16LE(out, base + 0x40, Math.min(64, wName.length));
    out[base + 0x42] = objType;
    writeU32LE(out, base + 0x44, left);
    writeU32LE(out, base + 0x48, right);
    writeU32LE(out, base + 0x4C, child);
    writeU32LE(out, base + 0x74, startSector);
    writeU32LE(out, base + 0x78, size);
  }

  writeDirEntry(0, 'Root Entry', 5, 0xFFFFFFFF, 0xFFFFFFFF, streamLayouts.length > 0 ? 1 : 0xFFFFFFFF, 0xFFFFFFFE, 0);
  for (let i = 0; i < streamLayouts.length; i++) {
    const sl = streamLayouts[i];
    const right = (i + 1 < streamLayouts.length) ? (i + 2) : 0xFFFFFFFF;
    writeDirEntry(i + 1, sl.name, 2, 0xFFFFFFFF, right, 0xFFFFFFFF, sl.startSector, sl.data.length);
  }

  // Stream data sectors
  for (const sl of streamLayouts) {
    const dataOff = (1 + sl.startSector) * sectorSize;
    out.set(sl.data, dataOff);
  }

  return out;
}

// ---------------------------------------------------------------------------
// Mock IndexedDB (mirrors tests/test_cadstore_and_modelcache.js)
// ---------------------------------------------------------------------------

function createMockIndexedDB() {
  const databases = new Map();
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
  function createStoreObj(backingMap) {
    return {
      get: (key) => makeReq(() => {
        const v = backingMap.get(key);
        return v ? Object.assign({}, v) : undefined;
      }),
      put: (val) => makeReq(() => {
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
      getAll: () => makeReq(() => Array.from(backingMap.values()).map((v) => Object.assign({}, v))),
      index: () => ({
        getAll: () => makeReq(() => Array.from(backingMap.values()).map((v) => Object.assign({}, v)))
      }),
      createIndex: () => ({})
    };
  }
  return {
    open: (dbName) => {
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
          objectStoreNames: { contains: (n) => stores.has(n) },
          createObjectStore: (n) => {
            if (!stores.has(n)) stores.set(n, new Map());
            return { createIndex: () => ({}) };
          },
          close: () => { db.closed = true; },
          transaction: (storeNames) => {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore: (n) => {
                if (!names.includes(n) || !stores.has(n)) throw new Error('Missing store ' + n);
                return createStoreObj(stores.get(n));
              }
            };
            setTimeout(() => {
              if (typeof tx.oncomplete === 'function') tx.oncomplete({ target: tx });
            }, 0);
            return tx;
          }
        };
        req.result = db;
        if (isNew && typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('T11-1: Modern 2015+ .SLDPRT & .SLDASM properties, mass props, configs, feature tree, mates & noise filtering', async () => {
  const { SolidWorksLoader } = await loadSwLoader();
  const { VALID_CAD_ICONS } = await loadSwTree();

  const customXml = encodeUtf8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
            xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Description"><vt:lpwstr>Mounting Bracket</vt:lpwstr></property>
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="3" name="Material"><vt:lpwstr>AISI 304</vt:lpwstr></property>
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="4" name="Revision"><vt:lpwstr>C</vt:lpwstr></property>
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="5" name="Author"><vt:lpwstr>A. Engineer</vt:lpwstr></property>
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="6" name="Finish"><vt:lpwstr>Brushed</vt:lpwstr></property>
</Properties>`);

  const cfgCustomXml = encodeUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<Properties xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property pid="2" name="PartNo"><vt:lpwstr>BRK-M6x40</vt:lpwstr></property>
  <property pid="3" name="ThreadLength"><vt:lpwstr>40 mm</vt:lpwstr></property>
</Properties>`);

  const swInfoXml = encodeUtf16LE(`<?xml version="1.0" encoding="UTF-16"?>
<ISolidWorksInformation>
  <AppVersion>SOLIDWORKS 2024 SP2.0</AppVersion>
  <Material Name="AISI 304" />
  <Configurations>
    <Configuration Name="Default" Active="false" Description="Standard" />
    <Configuration Name="M6x40" Active="true" Description="M6 x 40 mm" />
  </Configurations>
  <MassProperties>
    <Mass unit="kg">0.245</Mass>
    <Volume unit="cm^3">31.2</Volume>
    <SurfaceArea unit="m^2">0.0125</SurfaceArea>
    <CenterOfMass unit="m" X="0.01" Y="0.02" Z="-0.005" />
  </MassProperties>
</ISolidWorksInformation>`, true);

  const compTreePartXml = encodeUtf8(`<?xml version="1.0" encoding="UTF-8"?>
<swInstanceTree>
  <swConfigurationList>
    <swConfiguration swName="Default" />
    <swConfiguration swName="M6x40" swMostRecentConfiguration="YES" />
  </swConfigurationList>
</swInstanceTree>`);

  const defPartStream = buildMfcDefinitionStream([
    { mode: 'mfc_u8', text: 'Origin' },
    { mode: 'mfc_u8', text: 'Front Plane' },
    { mode: 'mfc_u8', text: 'Top Plane' },
    { mode: 'mfc_u8', text: 'Right Plane' },
    { mode: 'mfc_u8', text: 'Material <AISI 304>' },
    { mode: 'raw', bytes: new Uint8Array([0xDE, 0xAD, 0xBE, 0xEF, 0xFF, 0xFE, 0xFF, 0xFA, 0x01, 0x02]) },
    { mode: 'mfc_u8', text: 'moExtFeature_c' },
    { mode: 'mfc_u8', text: 'uoTempBodyTessData_c' },
    { mode: 'mfc_u8', text: 'visState_Base' },
    { mode: 'mfc_u8', text: 'C:\\Work\\SubFolder\\Bracket.SLDPRT' },
    { mode: 'mfc_u8', text: 'swmodel.dll' },
    { mode: 'mfc_u8', text: 'Sketch1' },
    { mode: 'mfc_u8', text: 'Sketch1' }, // duplicate must be deduplicated
    { mode: 'mfc_u8', text: '3DSketch1' },
    { mode: 'mfc_u8', text: 'Boss-Extrude1' },
    { mode: 'mfc_u8', text: 'Cut-Extrude1' },
    { mode: 'mfc_u8', text: 'Revolve1' },
    { mode: 'mfc_u8', text: 'Sweep1' },
    { mode: 'mfc_u8', text: 'Loft1' },
    { mode: 'mfc_u8', text: 'Fillet1' },
    { mode: 'mfc_u8', text: 'Chamfer1 [Suppressed]' },
    { mode: 'mfc_u16', text: 'M6 Tapped Hole1' },
    { mode: 'mfc_u8', text: 'CBORE for M5 Socket Head Cap Screw1' },
    { mode: 'mfc_u8', text: 'Shell1' },
    { mode: 'mfc_u8', text: 'LPattern1' },
    { mode: 'mfc_u8', text: 'Mirror1' },
    { mode: 'mfc_u8', text: 'Rib1' },
    { mode: 'mfc_u8', text: 'Draft1' },
    { mode: 'mfc_u8', text: 'Imported1' }
  ]);

  const partBuf = buildModernSwContainer([
    { name: 'docProps/custom.xml', data: customXml },
    { name: 'docProps/Config-M6x40-Properties.xml', data: cfgCustomXml },
    { name: 'docProps/ISolidWorksInformation.xml', data: swInfoXml },
    { name: 'swXmlContents/COMPINSTANCETREE', data: compTreePartXml },
    { name: 'Contents/Definition', data: defPartStream }
  ]);

  const partRes = await SolidWorksLoader.parse(partBuf, 'bracket.SLDPRT');
  assert.equal(partRes.format, 'SLDPRT');
  assert.ok(partRes.swMetadata, 'swMetadata must be returned on parse()');
  assert.ok(partRes.featureTree, 'featureTree must be returned on parse()');

  const meta = partRes.swMetadata;
  assert.equal(meta.solidWorksVersion, 'SOLIDWORKS 2024 SP2.0');
  assert.equal(meta.partNo, 'BRK-M6x40');
  assert.equal(meta.description, 'Mounting Bracket');
  assert.equal(meta.material, 'AISI 304');
  assert.equal(meta.revision, 'C');
  assert.equal(meta.author, 'A. Engineer');

  assert.ok(meta.savedMassProperties);
  assert.ok(Math.abs(meta.savedMassProperties.massGrams - 245) < 1e-6);
  assert.ok(Math.abs(meta.savedMassProperties.volumeMm3 - 31200) < 1e-3);
  assert.ok(Math.abs(meta.savedMassProperties.areaMm2 - 12500) < 1e-3);
  assert.deepEqual(meta.savedMassProperties.comMm.map((v) => Math.round(v * 1000) / 1000), [10, 20, -5]);

  assert.ok(meta.customProperties.some((p) => p.name === 'Finish' && p.value === 'Brushed' && p.scope === 'document'));
  assert.ok(meta.customProperties.some((p) => p.name === 'ThreadLength' && p.value === '40 mm' && p.scope === 'M6x40'));

  assert.equal(meta.configurations.length, 2);
  assert.deepEqual(meta.configurations.find((c) => c.name === 'M6x40')?.isActive, true);
  assert.deepEqual(meta.configurations.find((c) => c.name === 'Default')?.isActive, false);

  const tree = partRes.featureTree;
  assert.equal(tree.source, 'sw_streams');
  assert.equal(tree.mates.length, 0);

  const byName = new Map();
  const collectNodes = (list) => {
    for (const n of list) {
      byName.set(n.name, n);
      if (Array.isArray(n.children)) collectNodes(n.children);
    }
  };
  collectNodes(tree.nodes);
  const expectedFeatures = [
    ['Origin', 'origin', 'origin'],
    ['Front Plane', 'plane', 'plane'],
    ['Top Plane', 'plane', 'plane'],
    ['Right Plane', 'plane', 'plane'],
    ['Material <AISI 304>', 'material', 'config'],
    ['Sketch1', 'sketch', 'sketch'],
    ['3DSketch1', 'sketch', 'sketch'],
    ['Boss-Extrude1', 'extrudeBoss', 'extrudeBoss'],
    ['Cut-Extrude1', 'extrudeCut', 'extrudeCut'],
    ['Revolve1', 'revolve', 'revolve'],
    ['Sweep1', 'sweep', 'sweep'],
    ['Loft1', 'loft', 'loft'],
    ['Fillet1', 'fillet', 'fillet'],
    ['Chamfer1', 'chamfer', 'chamfer'],
    ['M6 Tapped Hole1', 'holeWizard', 'holeWizard'],
    ['CBORE for M5 Socket Head Cap Screw1', 'holeWizard', 'holeWizard'],
    ['Shell1', 'shell', 'shell'],
    ['LPattern1', 'pattern', 'pattern'],
    ['Mirror1', 'mirror', 'mirror'],
    ['Rib1', 'rib', 'rib'],
    ['Draft1', 'draft', 'draft'],
    ['Imported1', 'imported', 'part']
  ];
  assert.equal(byName.size, expectedFeatures.length, 'No duplicates, dropped nodes, or noise nodes should appear');
  assert.equal(tree.stats.totalFeatures, expectedFeatures.length);
  assert.equal(tree.stats.sketchCount, 2);
  assert.equal(tree.stats.planeCount, 3);
  assert.equal(tree.stats.mateCount, 0);
  assert.equal(tree.stats.suppressedCount, 1);
  // Sketch1 and 3DSketch1 must be absorbed under Boss-Extrude1 with defaultCollapsed=true
  const boss1 = byName.get('Boss-Extrude1');
  assert.equal(boss1.defaultCollapsed, true);
  assert.deepEqual(boss1.children.map((c) => c.name), ['Sketch1', '3DSketch1']);
  for (const [fName, kind, icon] of expectedFeatures) {
    const node = byName.get(fName);
    assert.ok(node, `Missing expected feature ${fName}`);
    assert.equal(node.kind, kind);
    assert.equal(node.icon, icon);
    assert.ok(VALID_CAD_ICONS.has(node.icon), `Icon ${node.icon} must be valid cadIcons.js key`);
  }
  assert.equal(byName.get('Chamfer1').suppressed, true);
  assert.equal(byName.get('Fillet1').suppressed, undefined);

  // Assembly with Mates grouped into Mates folder
  const defAsmStream = buildMfcDefinitionStream([
    { mode: 'mfc_u8', text: 'Origin' },
    { mode: 'mfc_u8', text: 'Front Plane' },
    { mode: 'mfc_u8', text: 'Coincident1' },
    { mode: 'mfc_u8', text: 'Concentric1' },
    { mode: 'mfc_u8', text: 'Distance1' },
    { mode: 'mfc_u8', text: 'Parallel1' },
    { mode: 'mfc_u8', text: 'moAssemblyMate_c' }
  ]);
  const asmBuf = buildModernSwContainer([
    { name: 'swXmlContents/COMPINSTANCETREE', data: compTreePartXml },
    { name: 'Contents/Definition', data: defAsmStream }
  ]);
  const asmRes = await SolidWorksLoader.parse(asmBuf, 'assembly.SLDASM');
  assert.equal(asmRes.format, 'SLDASM');
  assert.equal(asmRes.featureTree.mates.length, 4);
  const matesFolder = asmRes.featureTree.nodes.find((n) => n.id === 'mates-folder');
  assert.ok(matesFolder);
  assert.equal(matesFolder.name, 'Mates');
  assert.equal(matesFolder.kind, 'folder');
  assert.equal(matesFolder.icon, 'folder');
  assert.equal(matesFolder.children.length, 4);
  assert.deepEqual(
    matesFolder.children.map((m) => [m.name, m.kind, m.icon]),
    [
      ['Coincident1', 'mateCoincident', 'mateCoincident'],
      ['Concentric1', 'mateConcentric', 'mateConcentric'],
      ['Distance1', 'mateDistance', 'mateDistance'],
      ['Parallel1', 'mateParallel', 'mateCoincident']
    ]
  );
});

test('T11-2: Legacy OLE2 MS-CFB container with \\x05SummaryInformation, DocumentSummaryInformation & ISolidWorksInformation', async () => {
  const { SolidWorksLoader } = await loadSwLoader();

  const summaryBytes = buildOle2PropertySet([
    {
      fmtid: [0xE0, 0x85, 0x9F, 0xF2, 0xF9, 0x4F, 0x68, 0x10, 0xAB, 0x91, 0x08, 0x00, 0x2B, 0x27, 0xB3, 0xD9],
      codePage: 1252,
      props: [
        { pid: 2, type: 'lpstr', value: 'Legacy Housing' },
        { pid: 4, type: 'lpwstr', value: 'M. Designer' },
        { pid: 6, type: 'lpstr', value: 'Legacy rev notes' },
        { pid: 8, type: 'lpstr', value: 'J. Reviewer' },
        { pid: 18, type: 'lpstr', value: 'SOLIDWORKS 2013' }
      ]
    }
  ]);

  const userDict = new Map([
    [2, 'PartNo'],
    [3, 'Revision'],
    [4, 'BatchSize'],
    [5, 'TargetMassKg']
  ]);
  const docSummaryBytes = buildOle2PropertySet([
    {
      fmtid: [0x02, 0xD5, 0xCD, 0xD5, 0x9C, 0x2E, 0x1B, 0x10, 0x93, 0x97, 0x08, 0x00, 0x2B, 0x2C, 0xF9, 0xAE],
      codePage: 1252,
      props: [
        { pid: 15, type: 'lpstr', value: 'Precision Works' }
      ]
    },
    {
      fmtid: [0x05, 0xD5, 0xCD, 0xD5, 0x9C, 0x2E, 0x1B, 0x10, 0x93, 0x97, 0x08, 0x00, 0x2B, 0x2C, 0xF9, 0xAE],
      codePage: 1252,
      dictionary: userDict,
      props: [
        { pid: 2, type: 'lpstr', value: 'LEG-400' },
        { pid: 3, type: 'lpwstr', value: 'B' },
        { pid: 4, type: 'i4', value: 250 },
        { pid: 5, type: 'r8', value: 1.25 }
      ]
    }
  ]);

  const swInfoFallback = encodeUtf16LE(`<ISolidWorksInformation>
  <MassProperties>
    <Mass>1.5</Mass>
    <Volume>0.0005</Volume>
    <SurfaceArea>0.02</SurfaceArea>
    <CenterOfMass>0.01 0.02 0.03</CenterOfMass>
  </MassProperties>
</ISolidWorksInformation>`, true);

  const defLegacy = buildMfcDefinitionStream([
    { mode: 'utf16_null', text: 'Front Plane' },
    { mode: 'utf16_null', text: 'Sketch1' },
    { mode: 'utf16_null', text: 'Boss-Extrude1' },
    { mode: 'utf16_null', text: 'Hole Wizard1' }
  ]);

  const cfg0Stream = buildMfcDefinitionStream([
    { mode: 'utf16_null', text: 'Default' }
  ]);

  const oleBuf = buildOle2Container([
    { name: '\x05SummaryInformation', data: summaryBytes },
    { name: '\x05DocumentSummaryInformation', data: docSummaryBytes },
    { name: 'ISolidWorksInformation', data: swInfoFallback },
    { name: 'Definition', data: defLegacy },
    { name: 'Config-0', data: cfg0Stream }
  ]);

  const res = await SolidWorksLoader.parse(oleBuf, 'legacy_housing.SLDPRT');
  assert.equal(res.format, 'SLDPRT');
  assert.equal(res.swMetadata.solidWorksVersion, 'SOLIDWORKS 2013');
  assert.equal(res.swMetadata.description, 'Legacy Housing');
  assert.equal(res.swMetadata.author, 'M. Designer');
  assert.equal(res.swMetadata.partNo, 'LEG-400');
  assert.equal(res.swMetadata.revision, 'B');

  assert.ok(res.swMetadata.customProperties.some((p) => p.name === 'Company' && p.value === 'Precision Works'));
  assert.ok(res.swMetadata.customProperties.some((p) => p.name === 'BatchSize' && p.value === '250'));
  assert.ok(res.swMetadata.customProperties.some((p) => p.name === 'TargetMassKg' && p.value === '1.25'));
  assert.ok(res.swMetadata.customProperties.some((p) => p.name === 'Comments' && p.value === 'Legacy rev notes'));

  assert.ok(res.swMetadata.savedMassProperties);
  assert.ok(Math.abs(res.swMetadata.savedMassProperties.massGrams - 1500) < 1e-6);
  assert.ok(Math.abs(res.swMetadata.savedMassProperties.volumeMm3 - 500000) < 1e-3);
  assert.ok(Math.abs(res.swMetadata.savedMassProperties.areaMm2 - 20000) < 1e-3);
  assert.deepEqual(res.swMetadata.savedMassProperties.comMm.map((v) => Math.round(v)), [10, 20, 30]);

  assert.deepEqual(
    res.featureTree.nodes.map((n) => [n.name, n.kind]),
    [
      ['Front Plane', 'plane'],
      ['Boss-Extrude1', 'extrudeBoss'],
      ['Hole Wizard1', 'holeWizard']
    ]
  );
  assert.equal(res.featureTree.nodes[1].defaultCollapsed, true);
  assert.deepEqual(res.featureTree.nodes[1].children.map((c) => c.name), ['Sketch1']);
  assert.deepEqual(res.swMetadata.configurations, [{ name: 'Default', isActive: true }]);
});

test('T11-3: Adversarial fuzz test on malformed, truncated & random buffers never throws', async () => {
  const { extractSolidWorksProperties, parseOle2PropertySet } = await loadSwProps();
  const { extractSolidWorksFeatureTree } = await loadSwTree();
  const { SolidWorksLoader } = await loadSwLoader();

  const emptyExpectedTree = {
    nodes: [],
    mates: [],
    configurations: [],
    source: 'none',
    stats: {
      totalFeatures: 0,
      sketchCount: 0,
      planeCount: 0,
      mateCount: 0,
      suppressedCount: 0
    }
  };

  // Null/invalid inputs
  for (const bad of [null, undefined, [], {}, 123]) {
    const p = extractSolidWorksProperties(bad);
    assert.equal(p.partNo, null);
    assert.deepEqual(p.customProperties, []);
    const t = extractSolidWorksFeatureTree(bad);
    assert.deepEqual(t, emptyExpectedTree);
  }

  // Corrupt blocks & throwing inflate
  const brokenBlocks = [
    null,
    { name: 'Contents/Definition', inflate: () => { throw new Error('boom'); } },
    { name: 'docProps/custom.xml', inflate: () => encodeUtf8('<Properties><property name="X"><vt:lpwstr>unclosed') },
    { name: 'docProps/ISolidWorksInformation.xml', inflate: () => new Uint8Array([0xFF, 0xFE, 0x00, 0x00, 0x3C]) },
    { name: '\x05SummaryInformation', inflate: () => new Uint8Array([0xFE, 0xFF, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0F, 0, 0, 0]) },
    { name: 'Contents/Definition', inflate: () => new Uint8Array([0xFF, 0xFE, 0xFF, 0xFF, 0xFF, 0xFF, 0x7F, 0x00, 0x00, 0x00]) }
  ];
  assert.doesNotThrow(() => extractSolidWorksProperties(brokenBlocks));
  assert.doesNotThrow(() => extractSolidWorksFeatureTree(brokenBlocks, 'SLDPRT', null));

  // Corrupt OLE2 property set offsets
  const corruptPropSet = new Uint8Array(64);
  writeU16LE(corruptPropSet, 0, 0xFFFE);
  writeU32LE(corruptPropSet, 24, 1);
  writeU32LE(corruptPropSet, 44, 48);
  writeU32LE(corruptPropSet, 48, 0xFFFFFFFF);
  writeU32LE(corruptPropSet, 52, 999999);
  const parsedCorruptOle = parseOle2PropertySet(corruptPropSet);
  assert.equal(parsedCorruptOle.sections.length, 0);

  // Deterministic PRNG random garbage buffers
  let seed = 0x12345678;
  const nextByte = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed >>> 24) & 0xFF;
  };
  for (let trial = 0; trial < 40; trial++) {
    const len = 16 + (trial * 97) % 2048;
    const randBytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) randBytes[i] = nextByte();

    const randBlocks = [
      { name: 'Contents/Definition', inflate: () => randBytes },
      { name: 'docProps/ISolidWorksInformation.xml', inflate: () => randBytes },
      { name: '\x05SummaryInformation', inflate: () => randBytes }
    ];
    const props = extractSolidWorksProperties(randBlocks);
    assert.ok(Array.isArray(props.customProperties));
    const tree = extractSolidWorksFeatureTree(randBlocks);
    assert.ok(Array.isArray(tree.nodes) && Array.isArray(tree.mates));
    const parsed = await SolidWorksLoader.parse(randBytes, 'fuzz.SLDPRT');
    assert.ok(parsed && parsed.swMetadata && parsed.featureTree);
  }
});

test('T11-4: ModelCache_v8 round-trip preserves swMetadata & featureTree intact and counts their byteSize', async () => {
  const ModelCache = await loadModelCache();
  const mockIdb = createMockIndexedDB();
  ModelCache.setIndexedDBProvider(mockIdb);

  try {
    const swMetadata = {
      solidWorksVersion: 'SOLIDWORKS 2024',
      partNo: 'PN-7788',
      description: 'Test Shaft',
      material: '1045 Steel',
      revision: 'A',
      author: 'QA',
      savedMassProperties: {
        massGrams: 420.5,
        volumeMm3: 53500,
        areaMm2: 18400,
        comMm: [0, 12.5, 0]
      },
      customProperties: [
        { name: 'PartNo', value: 'PN-7788', scope: 'document' },
        { name: 'Tolerance', value: 'ISO 2768-m', scope: 'Default' }
      ],
      configurations: [{ name: 'Default', isActive: true }]
    };
    const featureTree = {
      nodes: [
        { id: 'feat-0', name: 'Origin', kind: 'origin', icon: 'origin' },
        { id: 'feat-1', name: 'Revolve1', kind: 'revolve', icon: 'revolve' }
      ],
      mates: [],
      configurations: [{ name: 'Default', isActive: true }],
      source: 'sw_streams'
    };

    const baseModel = {
      format: 'SLDPRT',
      fileName: 'shaft.SLDPRT',
      meshes: [{
        name: 'shaft',
        position: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normal: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        triangles: 1
      }],
      assemblyTree: null
    };
    const baseSize = ModelCache.computePayloadByteSize(baseModel);
    const fullModel = Object.assign({}, baseModel, { swMetadata, featureTree });
    const fullSize = ModelCache.computePayloadByteSize(fullModel);
    assert.ok(fullSize > baseSize, 'computePayloadByteSize must account for swMetadata and featureTree');

    const key = ModelCache.computeCacheKey('shaft.SLDPRT', new Uint8Array([1, 2, 3, 4]));
    const saved = await ModelCache.saveCachedModel(key, fullModel, { format: 'SLDPRT', fileName: 'shaft.SLDPRT' });
    assert.equal(saved, true);

    const restored = await ModelCache.getCachedModel(key);
    assert.ok(restored, 'Cached model must be restored');
    assert.deepEqual(restored.swMetadata, swMetadata);
    assert.deepEqual(restored.featureTree, featureTree);
  } finally {
    ModelCache.closeConnection();
    ModelCache.setIndexedDBProvider(null);
  }
});

test('T32: FeatureManager reference ordering, absorbed sketches, extended mate subtypes & stats', async () => {
  const {
    organizeSolidWorksFeatureHierarchy,
    extractSolidWorksFeatureTree,
    VALID_CAD_ICONS
  } = await loadSwTree();

  const rawFeatures = [
    { id: 'f0', name: 'Sketch1', kind: 'sketch', icon: 'sketch' },
    { id: 'f1', name: 'Boss-Extrude1', kind: 'extrudeBoss', icon: 'extrudeBoss' },
    { id: 'f2', name: 'Plane1', kind: 'plane', icon: 'plane' },
    { id: 'f3', name: 'Boss-Extrude2', kind: 'extrudeBoss', icon: 'extrudeBoss' },
    { id: 'f4', name: 'Sketch2', kind: 'sketch', icon: 'sketch' },
    { id: 'f5', name: 'Boss-Extrude3', kind: 'extrudeBoss', icon: 'extrudeBoss' },
    { id: 'f6', name: 'Sketch9', kind: 'sketch', icon: 'sketch' },
    { id: 'f7', name: 'Fillet1', kind: 'fillet', icon: 'fillet' },
    { id: 'f8', name: 'Front Plane', kind: 'plane', icon: 'plane' },
    { id: 'f9', name: 'Top Plane', kind: 'plane', icon: 'plane' },
    { id: 'f10', name: 'Right Plane', kind: 'plane', icon: 'plane' },
    { id: 'f11', name: 'Origin', kind: 'origin', icon: 'origin' },
    { id: 'f12', name: 'Cut-Extrude1', kind: 'extrudeCut', icon: 'extrudeCut', suppressed: true },
    { id: 'f13', name: 'Sketch4', kind: 'sketch', icon: 'sketch' }
  ];

  const { nodes, stats } = organizeSolidWorksFeatureHierarchy(rawFeatures, []);
  // Canonical default refs at top, mid-history Plane1 preserved in place
  assert.deepEqual(nodes.slice(0, 4).map((n) => n.name), ['Front Plane', 'Top Plane', 'Right Plane', 'Origin']);
  assert.deepEqual(
    nodes.slice(4).map((n) => n.name),
    ['Boss-Extrude1', 'Plane1', 'Boss-Extrude2', 'Boss-Extrude3', 'Sketch9', 'Fillet1', 'Cut-Extrude1']
  );

  const byName = new Map(nodes.map((n) => [n.name, n]));
  assert.equal(byName.get('Boss-Extrude1').defaultCollapsed, true);
  assert.deepEqual(byName.get('Boss-Extrude1').children.map((c) => c.name), ['Sketch1']);
  // Boss-Extrude2->Sketch2->Boss-Extrude3: Sketch2 belongs to Boss-Extrude3 (NOT Boss-Extrude2)
  assert.equal(byName.get('Boss-Extrude2').children, undefined);
  assert.deepEqual(byName.get('Boss-Extrude3').children.map((c) => c.name), ['Sketch2']);
  // Standalone Sketch9 (after already-paired Boss-Extrude3 and before non-absorbing Fillet1) stays top-level
  assert.ok(nodes.some((n) => n.name === 'Sketch9'));
  // Trailing Cut-Extrude1 + Sketch4 (no prior sketch, no next parent) absorbs Sketch4
  assert.deepEqual(byName.get('Cut-Extrude1').children.map((c) => c.name), ['Sketch4']);

  // Zero dropped nodes invariant
  let totalCount = 0;
  const countAll = (arr) => {
    for (const item of arr) {
      totalCount++;
      if (Array.isArray(item.children)) countAll(item.children);
    }
  };
  countAll(nodes);
  assert.equal(totalCount, rawFeatures.length);
  assert.deepEqual(stats, {
    totalFeatures: rawFeatures.length,
    sketchCount: 4,
    planeCount: 4,
    mateCount: 0,
    suppressedCount: 1
  });

  // Extended mate subtypes
  const mateNames = [
    'Parallel1', 'Perpendicular1', 'Tangent1', 'Angle1', 'Lock1',
    'Width1', 'Symmetric1', 'Slot1', 'Gear1', 'Cam1',
    'LimitDistance1', 'LimitAngle1'
  ];
  const defMates = buildMfcDefinitionStream(mateNames.map((text) => ({ mode: 'mfc_u8', text })));
  const tree = extractSolidWorksFeatureTree([{ name: 'Contents/Definition', inflate: () => defMates }]);
  assert.equal(tree.mates.length, mateNames.length);
  assert.equal(tree.stats.mateCount, mateNames.length);
  const folder = tree.nodes.find((n) => n.id === 'mates-folder');
  assert.ok(folder && folder.children.length === mateNames.length);
  for (const m of tree.mates) {
    assert.ok(VALID_CAD_ICONS.has(m.icon), `mate ${m.name} uses valid icon ${m.icon}`);
    assert.ok(typeof m.mateType === 'string' && m.mateType.startsWith('mate'));
  }
});

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${(err && err.stack || err).toString().split('\n').slice(0, 8).join('\n        ')}`);
    }
  }
  console.log(`\nT11 SolidWorks Intelligence v4.5: ${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
