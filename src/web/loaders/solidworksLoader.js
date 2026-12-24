/**
 * Clean-Room MIT SolidWorks (.SLDPRT / .SLDASM) Parser (v4.0 ES Module)
 *
 * Reuses `../core/meshTopology.js` and `../core/xmlParser.js` (zero duplicate welders or XML parsers).
 *
 * v4.0 capabilities & fixes:
 * 1. Modern SolidWorks 2015+ flat container & legacy <=2014 OLE2 / MS-CFB (`DisplayLists__ZLB`).
 * 2. Multi-body `.SLDPRT` splitting on `uoTempBodyTessData_c` into distinct bodies in `meshes[]`.
 * 3. Q7: Preserves `.SLDASM` `FaceTessellations` configuration geometry when present; fetches sibling
 *    `.SLDPRT` ONLY to inject face/body appearance tables unless `FaceTessellations` is missing.
 * 4. Resilient MFC `VisualStates` parser supporting Fillet/Chamfer/Pattern/Mirror/Sweep/Loft/Imported
 *    `SurfIdRep_c`, `moCompBody_c`/`moCompSurface_c`, graceful skip of unknown attributes, optical
 *    transparency & shininess extraction from `moVisualProperties_c`, and full `moContextChainComponent_c` paths.
 * 5. Sub-assembly recursion cap raised to 32; true inverse-transpose normal transform in `transformRawMesh`;
 *    helper `mergeAnalyticAndPaintedFaces` to preserve painted `brepFaces` colors alongside analytic surface types.
 */
import * as fflate from 'fflate';
import { analyzeMeshTopology } from '../core/meshTopology.js';
import { parseXml as coreParseXml, decodeXmlEntities } from '../core/xmlParser.js';
import { extractSolidWorksProperties } from './solidworksProperties.js';
import { extractSolidWorksFeatureTree } from './solidworksFeatureTree.js';

const SW_SIGNATURE = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
const OLE2_MAGIC = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const PNG_MAGIC = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
const STRING_MARKER = [0xFF, 0xFE, 0xFF];
const BLOCK_HEADER_SIZE = 26;
const MAX_BLOCK_NAME = 1024;
const METRE_TO_MM = 1000.0;
const MAX_ASSEMBLY_DEPTH = 32;
const DEFAULT_COLOR = [0.722, 0.753, 0.800];
const IDENTITY_MATRIX = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1
];

const MO_VISUAL_PROPS_MARKER = [
  0x6D, 0x6F, 0x56, 0x69, 0x73, 0x75, 0x61, 0x6C, 0x50, 0x72,
  0x6F, 0x70, 0x65, 0x72, 0x74, 0x69, 0x65, 0x73, 0x5F, 0x63
]; // 'moVisualProperties_c'

const BODY_TESS_MARKER = Array.from('uoTempBodyTessData_c', (ch) => ch.charCodeAt(0));
const TABLE_SIGNATURE = [4, 0, 0, 0, 8, 0, 0, 0, 2, 0, 0, 0];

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

/** @param {Uint8Array} bytes */
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

/** @param {any} buffer */
function toUint8Array(buffer) {
  if (!buffer) return new Uint8Array(0);
  if (buffer instanceof Uint8Array) return buffer;
  if (ArrayBuffer.isView(buffer)) {
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }
  if (buffer instanceof ArrayBuffer) {
    return new Uint8Array(buffer);
  }
  throw new Error('SolidWorksLoader: expected ArrayBuffer or Uint8Array');
}

/** @param {Uint8Array} bytes @param {number} offset @param {number[]} pattern */
function matchesBytesAt(bytes, offset, pattern) {
  if (offset < 0 || offset + pattern.length > bytes.length) return false;
  for (let i = 0; i < pattern.length; i++) {
    if (bytes[offset + i] !== pattern[i]) return false;
  }
  return true;
}

/** @param {Uint8Array} bytes @param {number[]} pattern @param {number} [fromIndex] */
function findBytes(bytes, pattern, fromIndex = 0) {
  const pLen = pattern.length;
  const limit = bytes.length - pLen;
  const first = pattern[0];
  for (let i = fromIndex; i <= limit; i++) {
    if (bytes[i] !== first) continue;
    let ok = true;
    for (let j = 1; j < pLen; j++) {
      if (bytes[i + j] !== pattern[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

/** @param {Uint8Array} bytes @param {number} offset */
function readU32LE(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

/** @param {Uint8Array} bytes @param {number} offset */
function readI32LE(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) | 0;
}

/** @param {Uint8Array} bytes @param {number} offset */
function readU16LE(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

/** @param {DataView} dv @param {number} offset */
function readF32LE(dv, offset) {
  return dv.getFloat32(offset, true);
}

/** @param {Uint8Array} bytes */
function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  if (fflate && typeof fflate.strFromU8 === 'function') {
    return fflate.strFromU8(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** @param {Uint8Array} bytes @param {number} start @param {number} byteLen */
function decodeUtf16LE(bytes, start, byteLen) {
  const end = Math.min(bytes.length, start + byteLen);
  let s = '';
  for (let i = start; i + 1 < end; i += 2) {
    s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
  }
  return s;
}

/**
 * Auto-detect UTF-16LE vs UTF-8 text streams.
 * @param {Uint8Array} bytes
 */
export function decodeStreamText(bytes) {
  if (!bytes || bytes.length === 0) return '';
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return decodeUtf16LE(bytes, 2, bytes.length - 2);
  }
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return decodeUtf8(bytes.subarray(3));
  }
  const sampleLen = Math.min(bytes.length, 512);
  let evenNonZero = 0;
  let oddZero = 0;
  const pairs = Math.floor(sampleLen / 2);
  for (let i = 0; i < pairs; i++) {
    if (bytes[i * 2] >= 0x20 && bytes[i * 2] <= 0x7E) evenNonZero++;
    if (bytes[i * 2 + 1] === 0x00) oddZero++;
  }
  if (pairs >= 4 && oddZero / pairs > 0.45 && evenNonZero / pairs > 0.3) {
    return decodeUtf16LE(bytes, 0, bytes.length);
  }
  return decodeUtf8(bytes);
}

/** @param {Uint8Array} bytes */
function uint8ToBase64(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += chars[(triple >> 18) & 63];
    out += chars[(triple >> 12) & 63];
    out += i + 1 < len ? chars[(triple >> 6) & 63] : '=';
    out += i + 2 < len ? chars[triple & 63] : '=';
  }
  return out;
}

/** @param {Uint8Array} raw @param {number} expectedSize @param {number} expectedCrc */
function inflateBlockPayload(raw, expectedSize, expectedCrc) {
  if (!raw || raw.length === 0) return new Uint8Array(0);

  let out = null;
  try {
    out = fflate.inflateSync(raw);
  } catch (e1) {
    try {
      out = fflate.unzlibSync(raw);
    } catch {
      if (expectedSize === raw.length) {
        out = raw;
      } else {
        throw e1;
      }
    }
  }

  if (expectedCrc && expectedSize > 0 && out.length === expectedSize) {
    const actualCrc = crc32(out);
    if (actualCrc !== expectedCrc) {
      throw new Error('SolidWorksLoader: CRC-32 mismatch in container block');
    }
  }
  return out;
}

/**
 * Read named blocks from a modern SolidWorks 2015+ container.
 * @param {Uint8Array} bytes
 */
export function readBlocks2015(bytes) {
  const blocks = [];
  let pos = 8;
  const n = bytes.length;

  while (pos < n) {
    const at = findBytes(bytes, SW_SIGNATURE, pos);
    if (at < 0 || at + BLOCK_HEADER_SIZE > n) break;

    const typeId = readU32LE(bytes, at + 6);
    const checksum = readU32LE(bytes, at + 10);
    const compressed = readU32LE(bytes, at + 14);
    const expanded = readU32LE(bytes, at + 18);
    const nameLen = readU32LE(bytes, at + 22);

    if (checksum === expanded * 2 && compressed === (expanded >>> 1)) {
      pos = at + 1;
      continue;
    }
    if (!compressed || nameLen < 1 || nameLen > MAX_BLOCK_NAME) {
      pos = at + 1;
      continue;
    }
    const dataOffset = at + BLOCK_HEADER_SIZE + nameLen;
    if (dataOffset + compressed > n) {
      pos = at + 1;
      continue;
    }

    let printable = true;
    let name = '';
    for (let i = 0; i < nameLen; i++) {
      const b = bytes[at + BLOCK_HEADER_SIZE + i];
      const ch = ((b & 0x0F) << 4) | ((b & 0xF0) >> 4);
      if (ch < 0x20 || ch > 0x7E) {
        printable = false;
        break;
      }
      name += String.fromCharCode(ch);
    }
    if (!printable) {
      pos = at + 1;
      continue;
    }

    blocks.push({
      name,
      offset: at,
      dataOffset,
      compressed,
      expanded,
      typeId,
      crc: checksum,
      _cached: /** @type {Uint8Array|null} */ (null),
      inflate() {
        if (this._cached) return this._cached;
        const raw = bytes.subarray(dataOffset, dataOffset + compressed);
        this._cached = inflateBlockPayload(raw, expanded, checksum);
        return this._cached;
      }
    });

    pos = dataOffset + compressed;
  }

  return blocks;
}

/**
 * Pure-JS OLE2 (MS-CFB v3/v4) reader for pre-2015 SolidWorks files (including `DisplayLists__ZLB`).
 * @param {Uint8Array} bytes
 */
export function readBlocksOle2(bytes) {
  if (bytes.length < 512 || !matchesBytesAt(bytes, 0, OLE2_MAGIC)) {
    return [];
  }

  const majorVersion = readU16LE(bytes, 0x1A);
  const sectorShift = readU16LE(bytes, 0x1E);
  const miniSectorShift = readU16LE(bytes, 0x20);

  if (sectorShift < 7 || sectorShift > 16) return [];
  if (miniSectorShift < 4 || miniSectorShift > sectorShift) return [];

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (bytes.length < sectorSize) return [];

  let totalFatSectors = readU32LE(bytes, 0x2C);
  const firstDirSector = readU32LE(bytes, 0x30);
  const miniStreamCutoff = readU32LE(bytes, 0x38);
  const firstMiniFatSector = readU32LE(bytes, 0x3C);
  const numMiniFatSectors = readU32LE(bytes, 0x40);
  const firstDifatSector = readU32LE(bytes, 0x44);
  const numDifatSectors = readU32LE(bytes, 0x48);

  const maxPossibleSectors = Math.ceil(bytes.length / sectorSize) + 1;
  if (totalFatSectors > maxPossibleSectors) {
    totalFatSectors = maxPossibleSectors;
  }

  const ENDOFCHAIN = 0xFFFFFFFE;
  const FREESECT = 0xFFFFFFFF;
  const MAXREGSECT = 0xFFFFFFFA;

  /** @param {number} sect */
  const sectorOffset = (sect) => (sect + 1) * sectorSize;

  const fatSectorIds = [];
  for (let i = 0; i < 109 && fatSectorIds.length < totalFatSectors; i++) {
    const sid = readU32LE(bytes, 0x4C + i * 4);
    if (sid <= MAXREGSECT) fatSectorIds.push(sid);
  }
  let difatSect = firstDifatSector;
  let difatCount = 0;
  const maxDifat = Math.min(numDifatSectors, maxPossibleSectors);
  while (difatSect <= MAXREGSECT && difatCount < maxDifat && fatSectorIds.length < totalFatSectors) {
    const off = sectorOffset(difatSect);
    if (off + sectorSize > bytes.length) break;
    const entriesPerDifat = (sectorSize / 4) - 1;
    for (let j = 0; j < entriesPerDifat && fatSectorIds.length < totalFatSectors; j++) {
      const fsid = readU32LE(bytes, off + j * 4);
      if (fsid <= MAXREGSECT) fatSectorIds.push(fsid);
    }
    difatSect = readU32LE(bytes, off + entriesPerDifat * 4);
    difatCount++;
  }

  const fatEntriesPerSector = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * fatEntriesPerSector);
  for (let fsIdx = 0; fsIdx < fatSectorIds.length; fsIdx++) {
    const fOff = sectorOffset(fatSectorIds[fsIdx]);
    if (fOff + sectorSize > bytes.length) break;
    for (let k = 0; k < fatEntriesPerSector; k++) {
      fat[fsIdx * fatEntriesPerSector + k] = readU32LE(bytes, fOff + k * 4);
    }
  }

  /** @param {number} startSector @param {number} [maxBytes] */
  function readChain(startSector, maxBytes) {
    const chunks = [];
    let total = 0;
    let cur = startSector;
    let visited = 0;
    const maxSectors = Math.ceil(bytes.length / sectorSize) + 16;
    while (cur <= MAXREGSECT && visited < maxSectors) {
      const sOff = sectorOffset(cur);
      if (sOff < 0 || sOff >= bytes.length) break;
      let take = Math.min(sectorSize, bytes.length - sOff);
      if (maxBytes !== undefined && total + take > maxBytes) {
        take = maxBytes - total;
      }
      if (take > 0) {
        chunks.push(bytes.subarray(sOff, sOff + take));
        total += take;
      }
      if (maxBytes !== undefined && total >= maxBytes) break;
      cur = cur < fat.length ? fat[cur] : ENDOFCHAIN;
      visited++;
    }
    const out = new Uint8Array(total);
    let pos = 0;
    for (let c = 0; c < chunks.length; c++) {
      out.set(chunks[c], pos);
      pos += chunks[c].length;
    }
    return out;
  }

  const dirBytes = readChain(firstDirSector);
  const numDirEntries = Math.floor(dirBytes.length / 128);
  const dirEntries = [];
  for (let d = 0; d < numDirEntries; d++) {
    const base = d * 128;
    const nameByteLen = readU16LE(dirBytes, base + 0x40);
    const objType = dirBytes[base + 0x42];
    const left = readU32LE(dirBytes, base + 0x44);
    const right = readU32LE(dirBytes, base + 0x48);
    const child = readU32LE(dirBytes, base + 0x4C);
    const startSector = readU32LE(dirBytes, base + 0x74);
    const sizeLow = readU32LE(dirBytes, base + 0x78);
    const sizeHigh = (majorVersion >= 4) ? readU32LE(dirBytes, base + 0x7C) : 0;
    let fullSize = sizeLow + (sizeHigh * 4294967296);
    if (!Number.isSafeInteger(fullSize) || fullSize > bytes.length) {
      fullSize = Math.min(sizeLow, bytes.length);
    }

    let nameStr = '';
    if (nameByteLen >= 2 && nameByteLen <= 64) {
      nameStr = decodeUtf16LE(dirBytes, base, nameByteLen - 2);
    }
    dirEntries.push({ id: d, name: nameStr, objType, left, right, child, startSector, size: fullSize });
  }

  if (dirEntries.length === 0) return [];

  const rootEntry = dirEntries[0];
  const miniStream = (rootEntry.startSector <= MAXREGSECT && rootEntry.size > 0)
    ? readChain(rootEntry.startSector, rootEntry.size)
    : new Uint8Array(0);
  const miniFatBytes = (firstMiniFatSector <= MAXREGSECT && numMiniFatSectors > 0)
    ? readChain(firstMiniFatSector)
    : new Uint8Array(0);
  const miniFat = new Uint32Array(Math.floor(miniFatBytes.length / 4));
  for (let m = 0; m < miniFat.length; m++) {
    miniFat[m] = readU32LE(miniFatBytes, m * 4);
  }

  /** @param {number} startSector @param {number} size */
  function readMiniChain(startSector, size) {
    const safeSize = Math.min(size, miniStream.length);
    const out = new Uint8Array(safeSize);
    let pos = 0;
    let cur = startSector;
    let visited = 0;
    const limit = miniFat.length + 16;
    while (cur <= MAXREGSECT && pos < safeSize && visited < limit) {
      const mOff = cur * miniSectorSize;
      if (mOff >= miniStream.length) break;
      const take = Math.min(miniSectorSize, safeSize - pos, miniStream.length - mOff);
      out.set(miniStream.subarray(mOff, mOff + take), pos);
      pos += take;
      cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
      visited++;
    }
    return pos === out.length ? out : out.slice(0, pos);
  }

  /** @param {Uint8Array} raw @param {string} streamName */
  function decompressOleStream(raw, streamName) {
    if (!raw || raw.length === 0) return raw;
    const hasZlbPrefix = raw.length > 6 && raw[0] === 0x5F && raw[1] === 0x5F && raw[2] === 0x5A && raw[3] === 0x4C && raw[4] === 0x42;
    const isZlbName = /__zlb$/i.test(streamName || '');
    if (hasZlbPrefix || isZlbName) {
      const startScan = hasZlbPrefix ? 5 : 0;
      const maxScan = Math.min(raw.length - 2, 64);
      for (let zOff = startScan; zOff < maxScan; zOff++) {
        if (raw[zOff] === 0x78 && (raw[zOff + 1] === 0x9C || raw[zOff + 1] === 0xDA || raw[zOff + 1] === 0x01 || raw[zOff + 1] === 0x5E)) {
          try {
            return fflate.unzlibSync(raw.subarray(zOff));
          } catch {
            // keep scanning
          }
        }
      }
      // Fallback: raw deflate after optional 4-byte uncompressed length header
      if (isZlbName && raw.length > 4) {
        try { return fflate.inflateSync(raw.subarray(4)); } catch { /* ignore */ }
      }
    }
    if (raw.length > 2 && raw[0] === 0x78 && (raw[1] === 0x9C || raw[1] === 0xDA || raw[1] === 0x01 || raw[1] === 0x5E)) {
      try {
        return fflate.unzlibSync(raw);
      } catch {
        return raw;
      }
    }
    return raw;
  }

  /** @type {any[]} */
  const blocks = [];
  const seenNodes = new Set();

  /** @param {number} nodeId @param {string} prefix */
  function walkTree(nodeId, prefix) {
    if (nodeId >= dirEntries.length || nodeId === FREESECT || seenNodes.has(nodeId)) return;
    seenNodes.add(nodeId);
    const entry = dirEntries[nodeId];
    if (entry.left < dirEntries.length) walkTree(entry.left, prefix);

    const fullPath = prefix ? (prefix + '/' + entry.name) : entry.name;
    if (entry.objType === 2 && entry.size > 0) {
      blocks.push({
        name: fullPath,
        offset: 0,
        dataOffset: 0,
        compressed: entry.size,
        expanded: entry.size,
        typeId: 0,
        crc: 0,
        _cached: /** @type {Uint8Array|null} */ (null),
        inflate() {
          if (this._cached) return this._cached;
          const raw = (entry.size < miniStreamCutoff && miniStream.length > 0)
            ? readMiniChain(entry.startSector, entry.size)
            : readChain(entry.startSector, entry.size);
          this._cached = decompressOleStream(raw, fullPath);
          return this._cached;
        }
      });
    }
    if (entry.objType === 1 && entry.child < dirEntries.length) {
      walkTree(entry.child, fullPath);
    }

    if (entry.right < dirEntries.length) walkTree(entry.right, prefix);
  }

  if (rootEntry.child < dirEntries.length) {
    walkTree(rootEntry.child, '');
  }

  return blocks;
}

/** @param {Uint8Array} bytes */
export function readBlocks(bytes) {
  if (matchesBytesAt(bytes, 0, OLE2_MAGIC)) {
    return readBlocksOle2(bytes);
  }
  return readBlocks2015(bytes);
}

/** @param {any[]} blocks @param {string} name */
function findBlock(blocks, name) {
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].name === name) return blocks[i];
  }
  const lower = name.toLowerCase();
  for (let j = 0; j < blocks.length; j++) {
    if ((blocks[j].name || '').toLowerCase() === lower) return blocks[j];
  }
  return null;
}

/**
 * Find DisplayLists stream in both 2015+ (`Contents/DisplayLists`) and legacy <=2014 OLE2 (`DisplayLists__ZLB`).
 * @param {any[]} blocks
 */
function findDisplayListsBlock(blocks) {
  const candidates = [
    'Contents/DisplayLists',
    'Contents/DisplayLists__ZLB',
    'DisplayLists__ZLB',
    'DisplayLists'
  ];
  for (const name of candidates) {
    const blk = findBlock(blocks, name);
    if (blk) return blk;
  }
  for (let i = 0; i < blocks.length; i++) {
    const nm = (blocks[i].name || '').toLowerCase();
    if (nm.endsWith('/displaylists') || nm.endsWith('/displaylists__zlb') || nm === 'displaylists__zlb') {
      return blocks[i];
    }
  }
  return null;
}

/** @param {Uint8Array} data @param {number} at */
function readTableAt(data, at) {
  if (at + 16 > data.length) return null;
  if (!matchesBytesAt(data, at, TABLE_SIGNATURE)) return null;

  const stripCount = readU32LE(data, at + 12);
  if (stripCount === 0 || stripCount > 100000) return null;

  const d1End = at + 16 + stripCount * 4;
  if (d1End + 16 > data.length) return null;

  const strips = new Uint32Array(stripCount);
  let totalVerts = 0;
  for (let i = 0; i < stripCount; i++) {
    const len = readU32LE(data, at + 16 + i * 4);
    if (len > 1000000) return null;
    strips[i] = len;
    totalVerts += len;
  }

  const d2Es = readU32LE(data, d1End);
  const d2Tag = readU32LE(data, d1End + 4);
  const d2St = readU32LE(data, d1End + 8);
  const d2Cnt = readU32LE(data, d1End + 12);
  if (d2Es !== 12 || d2Tag !== 100 || d2St !== 2 || d2Cnt !== totalVerts) return null;

  const posOff = d1End + 16;
  const d2End = posOff + totalVerts * 12;
  if (d2End + 16 > data.length) return null;

  const d3Es = readU32LE(data, d2End);
  const d3Tag = readU32LE(data, d2End + 4);
  const d3St = readU32LE(data, d2End + 8);
  const d3Cnt = readU32LE(data, d2End + 12);
  if (d3Es !== 12 || d3Tag !== 100 || d3St !== 2 || d3Cnt !== totalVerts) return null;

  const normOff = d2End + 16;
  const d3End = normOff + totalVerts * 12;
  if (d3End > data.length) return null;

  let tableEnd = d3End;
  if (tableEnd + 16 <= data.length && matchesBytesAt(data, tableEnd, TABLE_SIGNATURE)) {
    const metaCount = readU32LE(data, tableEnd + 12);
    const d4End = tableEnd + 16 + metaCount * 4;
    if (d4End <= data.length) {
      tableEnd = d4End;
      if (tableEnd + 16 <= data.length && matchesBytesAt(data, tableEnd, TABLE_SIGNATURE)) {
        const s5Count = readU32LE(data, tableEnd + 12);
        const d5End = tableEnd + 16 + s5Count * 4;
        if (d5End <= data.length) {
          tableEnd = d5End;
          if (tableEnd + 16 <= data.length &&
              readU32LE(data, tableEnd) === 1 &&
              readU32LE(data, tableEnd + 4) === 8 &&
              readU32LE(data, tableEnd + 8) === 2) {
            const b6Count = readU32LE(data, tableEnd + 12);
            const d6End = tableEnd + 16 + b6Count;
            if (d6End <= data.length) tableEnd = d6End;
          }
        }
      }
    }
  }

  return { start: at, end: tableEnd, strips, totalVerts, posOff, normOff };
}

/** @param {Uint8Array} data @param {number} [maxTables] @param {number} [startOffset] @param {number} [endOffset] */
export function readTables(data, maxTables, startOffset, endOffset) {
  const tables = [];
  let pos = startOffset || 0;
  const limit = (endOffset !== undefined) ? endOffset : data.length;
  const maxT = maxTables || 250000;

  while (pos + 16 <= limit && tables.length < maxT) {
    const at = findBytes(data, TABLE_SIGNATURE, pos);
    if (at < 0 || at >= limit) break;
    const table = readTableAt(data, at);
    if (!table || table.end > limit) {
      pos = at + 1;
      continue;
    }
    tables.push(table);
    pos = table.end;
  }
  return tables;
}

/**
 * Unwind triangle strip tables into flat non-indexed Float32Array positions & normals (mm).
 * @param {Uint8Array} data @param {any[]} tables
 */
export function meshFromTables(data, tables) {
  let maxTris = 0;
  for (let t = 0; t < tables.length; t++) {
    const strips = tables[t].strips;
    for (let s = 0; s < strips.length; s++) {
      if (strips[s] >= 3) maxTris += strips[s] - 2;
    }
  }

  if (maxTris === 0) {
    return {
      position: new Float32Array(0),
      normal: new Float32Array(0),
      triangles: 0,
      tableRanges: []
    };
  }

  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const posOut = new Float32Array(maxTris * 9);
  const normOut = new Float32Array(maxTris * 9);
  let writeIdx = 0;
  const tableRanges = [];

  for (let ti = 0; ti < tables.length; ti++) {
    const tbl = tables[ti];
    const pOff = tbl.posOff;
    const nOff = tbl.normOff;
    let vBase = 0;
    const triStart = writeIdx / 9;
    let tblArea = 0;

    for (let si = 0; si < tbl.strips.length; si++) {
      const len = tbl.strips[si];
      if (len < 3) {
        vBase += len;
        continue;
      }

      for (let k = 0; k + 2 < len; k++) {
        const i0 = vBase + ((k & 1) === 0 ? k : k + 1);
        const i1 = vBase + ((k & 1) === 0 ? k + 1 : k);
        const i2 = vBase + k + 2;

        const p0x = readF32LE(dv, pOff + i0 * 12) * METRE_TO_MM;
        const p0y = readF32LE(dv, pOff + i0 * 12 + 4) * METRE_TO_MM;
        const p0z = readF32LE(dv, pOff + i0 * 12 + 8) * METRE_TO_MM;

        const p1x = readF32LE(dv, pOff + i1 * 12) * METRE_TO_MM;
        const p1y = readF32LE(dv, pOff + i1 * 12 + 4) * METRE_TO_MM;
        const p1z = readF32LE(dv, pOff + i1 * 12 + 8) * METRE_TO_MM;

        const p2x = readF32LE(dv, pOff + i2 * 12) * METRE_TO_MM;
        const p2y = readF32LE(dv, pOff + i2 * 12 + 4) * METRE_TO_MM;
        const p2z = readF32LE(dv, pOff + i2 * 12 + 8) * METRE_TO_MM;

        if (!Number.isFinite(p0x) || !Number.isFinite(p0y) || !Number.isFinite(p0z) ||
            !Number.isFinite(p1x) || !Number.isFinite(p1y) || !Number.isFinite(p1z) ||
            !Number.isFinite(p2x) || !Number.isFinite(p2y) || !Number.isFinite(p2z)) {
          continue;
        }

        const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
        const vx = p2x - p0x, vy = p2y - p0y, vz = p2z - p0z;
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const area2 = Math.hypot(cx, cy, cz);
        if (area2 < 1e-9) continue;

        let n0x = readF32LE(dv, nOff + i0 * 12);
        let n0y = readF32LE(dv, nOff + i0 * 12 + 4);
        let n0z = readF32LE(dv, nOff + i0 * 12 + 8);
        let n1x = readF32LE(dv, nOff + i1 * 12);
        let n1y = readF32LE(dv, nOff + i1 * 12 + 4);
        let n1z = readF32LE(dv, nOff + i1 * 12 + 8);
        let n2x = readF32LE(dv, nOff + i2 * 12);
        let n2y = readF32LE(dv, nOff + i2 * 12 + 4);
        let n2z = readF32LE(dv, nOff + i2 * 12 + 8);

        const fx = cx / area2, fy = cy / area2, fz = cz / area2;
        if (!Number.isFinite(n0x) || Math.hypot(n0x, n0y, n0z) < 1e-6) { n0x = fx; n0y = fy; n0z = fz; }
        if (!Number.isFinite(n1x) || Math.hypot(n1x, n1y, n1z) < 1e-6) { n1x = fx; n1y = fy; n1z = fz; }
        if (!Number.isFinite(n2x) || Math.hypot(n2x, n2y, n2z) < 1e-6) { n2x = fx; n2y = fy; n2z = fz; }

        posOut[writeIdx]     = p0x; posOut[writeIdx + 1] = p0y; posOut[writeIdx + 2] = p0z;
        posOut[writeIdx + 3] = p1x; posOut[writeIdx + 4] = p1y; posOut[writeIdx + 5] = p1z;
        posOut[writeIdx + 6] = p2x; posOut[writeIdx + 7] = p2y; posOut[writeIdx + 8] = p2z;

        normOut[writeIdx]     = n0x; normOut[writeIdx + 1] = n0y; normOut[writeIdx + 2] = n0z;
        normOut[writeIdx + 3] = n1x; normOut[writeIdx + 4] = n1y; normOut[writeIdx + 5] = n1z;
        normOut[writeIdx + 6] = n2x; normOut[writeIdx + 7] = n2y; normOut[writeIdx + 8] = n2z;

        tblArea += 0.5 * area2;
        writeIdx += 9;
      }
      vBase += len;
    }

    const triEndExclusive = writeIdx / 9;
    if (triEndExclusive > triStart) {
      tableRanges.push({
        tableIndex: ti,
        first: triStart,
        last: triEndExclusive - 1,
        triangleCount: triEndExclusive - triStart,
        areaMm2: tblArea
      });
    }
  }

  const finalPos = writeIdx === posOut.length ? posOut : posOut.slice(0, writeIdx);
  const finalNorm = writeIdx === normOut.length ? normOut : normOut.slice(0, writeIdx);

  return {
    position: finalPos,
    normal: finalNorm,
    triangles: writeIdx / 9,
    tableRanges
  };
}

/**
 * Advance past one MFC UTF-16LE `CString` (`FF FE FF <len> ...`) inside `[offset .. end)`.
 * Returns the byte offset immediately after the string, or -1 if not a valid MFC CString.
 * @param {Uint8Array} bytes @param {number} offset @param {number} end
 */
function skipMfcCStringAt(bytes, offset, end) {
  if (offset + 4 > end) return -1;
  if (bytes[offset] !== 0xFF || bytes[offset + 1] !== 0xFE || bytes[offset + 2] !== 0xFF) return -1;
  let charLen = bytes[offset + 3];
  let strStart = offset + 4;
  if (charLen === 0xFF) {
    if (offset + 6 > end) return -1;
    charLen = readU16LE(bytes, offset + 4);
    strStart = offset + 6;
    if (charLen === 0xFFFF) {
      if (offset + 10 > end) return -1;
      charLen = readU32LE(bytes, offset + 6);
      strStart = offset + 10;
    }
  }
  const nextOff = strStart + charLen * 2;
  return nextOff <= end ? nextOff : -1;
}

/**
 * Attempt to read 6 normalized optical floats `[ambient, diffuse, specular, shininess, transparency, emission]`.
 * Rejects denormalized integer headers/strings posing as sub-1e-6 floats.
 * @param {DataView} dv @param {number} off @param {4|8} elemSize @param {number} end
 */
function tryReadOpticalTuple(dv, off, elemSize, end) {
  const need = elemSize * 6;
  if (off < 0 || off + need > end) return null;
  const vals = [];
  let nonZero = false;
  for (let k = 0; k < 6; k++) {
    const v = elemSize === 8
      ? dv.getFloat64(off + k * 8, true)
      : dv.getFloat32(off + k * 4, true);
    if (!Number.isFinite(v) || v < -1e-6 || v > 1.0001) return null;
    if (v !== 0 && Math.abs(v) < 1e-6) return null;
    if (v >= 1e-6) nonZero = true;
    vals.push(Math.max(0, Math.min(1, v)));
  }
  if (!nonZero) return null;
  const shininess = vals[3];
  const transparency = vals[4];
  return {
    transparency,
    opacity: Math.max(0.05, Math.min(1, 1 - transparency)),
    shininess
  };
}

/**
 * Extract optical transparency & shininess from a `moVisualProperties_c` payload slice `[start .. end)`.
 * Handles SolidWorks MFC layout (`u32 flags + u32 secondaryColor + cstr1 + cstr2 + float64[6]`),
 * flat IEEE-754 float64/float32 optical tuples, and exact 6-byte compact records.
 * @param {Uint8Array} bytes @param {number} start @param {number} end
 */
function extractOpticalProperties(bytes, start, end) {
  const payloadLen = end - start;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // 1. Standard SolidWorks layout: +0..+3 flags, +4..+7 secondary COLORREF, +8.. 2+ MFC CStrings, then float64[6]
  if (payloadLen >= 16) {
    let cursor = skipMfcCStringAt(bytes, start + 8, end);
    if (cursor > start + 8) {
      for (let s = 1; s <= 4 && cursor > 0; s++) {
        if (s >= 2) {
          for (const elemSize of /** @type {const} */ ([8, 4])) {
            for (const off of [cursor, cursor + 4]) {
              const hit = tryReadOpticalTuple(dv, off, elemSize, end);
              if (hit) return hit;
            }
          }
        }
        const nextStr = skipMfcCStringAt(bytes, cursor, end);
        if (nextStr < 0) break;
        cursor = nextStr;
      }
      // Payload has MFC CString header + secondary COLORREF: never misread COLORREF bytes as compact optical data
      return { transparency: 0, opacity: 1, shininess: 0.5 };
    }
  }

  // 2. Direct float64[6] or float32[6] tuple without preceding CStrings (e.g. minimal fixtures)
  for (const elemSize of /** @type {const} */ ([8, 4])) {
    for (const off of [start, start + 4]) {
      const hit = tryReadOpticalTuple(dv, off, elemSize, end);
      if (hit) return hit;
    }
  }

  // 3. Exact 6-byte compact optical record: [ambient, diffuse, specular, shininess, transparency, emission]
  if (payloadLen === 6) {
    const bAmb = bytes[start];
    const bDif = bytes[start + 1];
    const bSpec = bytes[start + 2];
    const bShin = bytes[start + 3];
    const bTrans = bytes[start + 4];
    const allZero = (bAmb | bDif | bSpec | bShin | bTrans) === 0;
    const allFF = (bAmb === 0xFF && bDif === 0xFF && bSpec === 0xFF && bShin === 0xFF);
    if (!allZero && !allFF) {
      const transparency = bTrans / 255.0;
      return {
        transparency,
        opacity: Math.max(0.05, Math.min(1, 1 - transparency)),
        shininess: bShin / 255.0
      };
    }
  }

  return {
    transparency: 0,
    opacity: 1,
    shininess: 0.5
  };
}

/**
 * Resilient stateful MFC CArchive parser for SolidWorks `ThirdPtyStore/VisualStates` streams.
 *
 * Supports:
 * - Fillet, Chamfer, Pattern, Mirror, Sweep, Loft, Imported, Blend, Offset, Trim, Shell, SktEnt `SurfIdRep_c`
 * - `moCompHolder_c`, `moCompFeature_c`, `moCompFace_c`, `moCompBody_c`, `moCompSurface_c`, `moContextChainComponent_c`
 * - Full component chain paths in `moContextChainComponent_c`
 * - Optical transparency and shininess bytes from `moVisualProperties_c`
 * - Graceful skip of unknown attributes & unknown `SurfIdRep_c` subclasses without aborting the face-table
 *
 * @param {Uint8Array} bytes
 */
export function parseVisualStates(bytes) {
  if (!bytes || bytes.length < 20) return null;
  const docVersion = readU32LE(bytes, 0);
  const headerZero = readU32LE(bytes, 4);
  if (docVersion === 0 || headerZero !== 0) return null;

  const docVerBytes = [
    docVersion & 0xFF,
    (docVersion >>> 8) & 0xFF,
    (docVersion >>> 16) & 0xFF,
    (docVersion >>> 24) & 0xFF
  ];

  const len = bytes.length;
  let pos = 8;
  let nextId = 1;
  const classById = new Map();
  const objById = new Map();
  let aborted = false;

  function readTag() {
    if (pos + 2 > len) {
      aborted = true;
      return { kind: 'eof' };
    }
    const tag = readU16LE(bytes, pos);
    pos += 2;
    if (tag === 0x0000) return { kind: 'null' };
    if (tag === 0xFFFF) {
      if (pos + 4 > len) { aborted = true; return { kind: 'eof' }; }
      const schema = readU16LE(bytes, pos);
      pos += 2;
      const nameLen = readU16LE(bytes, pos);
      pos += 2;
      if (nameLen === 0 || nameLen > 256 || pos + nameLen > len) {
        aborted = true;
        return { kind: 'eof' };
      }
      let cls = '';
      for (let i = 0; i < nameLen; i++) cls += String.fromCharCode(bytes[pos + i]);
      pos += nameLen;
      const classId = nextId++;
      const objId = nextId++;
      classById.set(classId, cls);
      return { kind: 'new', className: cls, classId, objId, schema };
    }
    if ((tag & 0x8000) !== 0) {
      const existingClassId = tag & 0x7FFF;
      const existingName = classById.get(existingClassId);
      if (!existingName) {
        aborted = true;
        return { kind: 'error' };
      }
      const newObjId = nextId++;
      return { kind: 'new', className: existingName, classId: existingClassId, objId: newObjId };
    }
    return { kind: 'ref', objId: tag, obj: objById.get(tag) || null };
  }

  function readMfcString() {
    if (pos + 4 > len) { aborted = true; return null; }
    if (bytes[pos] !== 0xFF || bytes[pos + 1] !== 0xFE || bytes[pos + 2] !== 0xFF) {
      aborted = true;
      return null;
    }
    pos += 3;
    let charLen = bytes[pos++];
    if (charLen === 0xFF) {
      if (pos + 2 > len) { aborted = true; return null; }
      charLen = readU16LE(bytes, pos);
      pos += 2;
      if (charLen === 0xFFFF) {
        if (pos + 4 > len) { aborted = true; return null; }
        charLen = readU32LE(bytes, pos);
        pos += 4;
      }
    }
    if (charLen > 16384 || pos + charLen * 2 > len) {
      aborted = true;
      return null;
    }
    const str = decodeUtf16LE(bytes, pos, charLen * 2);
    pos += charLen * 2;
    return str;
  }

  function scanToDocVersion() {
    const found = findBytes(bytes, docVerBytes, pos);
    if (found < 0) {
      aborted = true;
      return false;
    }
    pos = found;
    return true;
  }

  function scanToMfcStringMarker() {
    const found = findBytes(bytes, STRING_MARKER, pos);
    if (found < 0) {
      aborted = true;
      return false;
    }
    pos = found;
    return true;
  }

  function readCStringHandle() {
    const t = readTag();
    if (t.kind === 'null') return '';
    if (t.kind === 'ref') return (t.obj && typeof t.obj.value === 'string') ? t.obj.value : '';
    if (t.kind !== 'new') return null;
    const s = readMfcString();
    if (aborted) return null;
    objById.set(t.objId, { className: t.className, value: s });
    return s;
  }

  /** @param {number} postStringSkip */
  function readExtObject(postStringSkip) {
    const t = readTag();
    if (t.kind === 'null') return null;
    if (t.kind === 'ref') return t.obj;
    if (t.kind !== 'new') return null;
    readCStringHandle();
    if (aborted) return null;
    readCStringHandle();
    if (aborted) return null;
    if (pos + 7 > len) { aborted = true; return null; }
    pos += 7;
    readMfcString();
    if (aborted) return null;
    readMfcString();
    if (aborted) return null;
    readMfcString();
    if (aborted) return null;
    if (!scanToMfcStringMarker()) return null;
    readMfcString();
    if (aborted) return null;
    if (pos + postStringSkip > len) { aborted = true; return null; }
    pos += postStringSkip;
    const obj = { className: t.className };
    objById.set(t.objId, obj);
    return obj;
  }

  // Known SurfIdRep_c int-count map (number of 32-bit ints after featId+stamp)
  /** @type {Record<string, number>} */
  const SURF_ID_REP_INT_COUNTS = {
    moFromSktEntSurfIdRep_c: 1,
    moImportedSurfIdRep_c: 1,
    moBodySurfIdRep_c: 1,
    moEndFaceSurfIdRep_c: 2,
    moFromSktEnt2IntSurfIdRep_c: 2,
    moFilletSurfIdRep_c: 2,
    moChamferSurfIdRep_c: 2,
    moSweepSurfIdRep_c: 2,
    moLoftSurfIdRep_c: 2,
    moBlendSurfIdRep_c: 2,
    moOffsetSurfIdRep_c: 2,
    moTrimSurfIdRep_c: 2,
    moFromSktEnt3IntSurfIdRep_c: 3,
    moFromSktEnt4IntSurfIdRep_c: 4
  };

  /** @param {number} depth */
  function readSurfIdRep(depth) {
    if (depth > 16) return { surfKey: null, uncertain: true };
    const t = readTag();
    if (t.kind === 'null') return { surfKey: null, uncertain: false };
    if (t.kind === 'ref') return { surfKey: (t.obj && t.obj.surfKey) ? t.obj.surfKey : null, uncertain: false };
    if (t.kind !== 'new') return { surfKey: null, uncertain: true };

    const cls = t.className;
    if (pos + 2 > len) { aborted = true; return { surfKey: null, uncertain: true }; }
    pos += 2;

    const fr = readTag();
    if (aborted) return { surfKey: null, uncertain: true };
    if (fr.kind === 'new') {
      readExtObject(16);
      if (aborted) return { surfKey: null, uncertain: true };
      objById.set(fr.objId, { className: fr.className });
    }

    if (pos + 8 > len) { aborted = true; return { surfKey: null, uncertain: true }; }
    const featId = readU32LE(bytes, pos);
    pos += 8;

    let surfKey = null;
    let uncertain = false;

    if (cls === 'moShellSurfIdRep_c' || cls === 'moPatternSurfIdRep_c' || cls === 'moMirrorSurfIdRep_c') {
      // Recursive wrapper SurfIdRep_c: check if next u16 is a valid MFC tag
      const peekTag = pos + 2 <= len ? readU16LE(bytes, pos) : 0;
      const looksLikeMfcTag = peekTag === 0x0000 || peekTag === 0xFFFF || ((peekTag & 0x8000) !== 0 && classById.has(peekTag & 0x7FFF)) || objById.has(peekTag);
      if (looksLikeMfcTag) {
        const inner = readSurfIdRep(depth + 1);
        surfKey = cls + ',' + featId + ',<' + (inner.surfKey || '') + '>';
        uncertain = inner.uncertain;
      } else if (pos + 4 <= len) {
        const v1 = readI32LE(bytes, pos);
        pos += 4;
        surfKey = cls + ',' + featId + ',' + v1;
      } else {
        uncertain = true;
      }
    } else if (Object.prototype.hasOwnProperty.call(SURF_ID_REP_INT_COUNTS, cls)) {
      const intCnt = SURF_ID_REP_INT_COUNTS[cls];
      if (pos + intCnt * 4 > len) {
        aborted = true;
        return { surfKey: null, uncertain: true };
      }
      const parts = [cls, String(featId)];
      for (let k = 0; k < intCnt; k++) {
        parts.push(String(readI32LE(bytes, pos + k * 4)));
      }
      pos += intCnt * 4;
      surfKey = parts.join(',');
    } else {
      // Unknown SurfIdRep_c subclass: preserve class+featId and let caller resync via scanToDocVersion()
      surfKey = cls + ',' + featId;
      uncertain = true;
    }

    objById.set(t.objId, { className: cls, surfKey, featId });
    return { surfKey, uncertain };
  }

  function readVisualProperties() {
    const t = readTag();
    if (t.kind === 'null') return null;
    if (t.kind === 'ref') return (t.obj && t.obj.visualProps) ? t.obj.visualProps : null;
    if (t.kind !== 'new') return null;

    if (pos + 4 > len) { aborted = true; return null; }
    const rByte = bytes[pos];
    const gByte = bytes[pos + 1];
    const bByte = bytes[pos + 2];
    const aByte = bytes[pos + 3];
    const color = (aByte === 0) ? [rByte / 255, gByte / 255, bByte / 255] : null;

    // moVisualProperties_c ends at FF FF FF FF followed by 12 zero bytes
    let termPos = -1;
    for (let i = pos + 4; i + 16 <= len; i++) {
      if (bytes[i] === 0xFF && bytes[i + 1] === 0xFF && bytes[i + 2] === 0xFF && bytes[i + 3] === 0xFF) {
        let allZero = true;
        for (let z = 4; z < 16; z++) {
          if (bytes[i + z] !== 0) { allZero = false; break; }
        }
        if (allZero) {
          termPos = i;
          break;
        }
      }
    }
    if (termPos < 0) {
      aborted = true;
      return null;
    }

    const optical = extractOpticalProperties(bytes, pos + 4, termPos);
    pos = termPos + 16;

    const visualProps = {
      color,
      opacity: optical.opacity,
      transparency: optical.transparency,
      shininess: optical.shininess
    };
    objById.set(t.objId, { className: t.className, color, visualProps });
    return visualProps;
  }

  /**
   * Scan forward to the next known section component class tag (`moComp*` or `moContextChainComponent_c`)
   * so an unknown attribute never aborts the rest of the face/body/component table.
   */
  function resyncToNextSectionEntry() {
    const knownEntries = [
      'moCompHolder_c', 'moCompFeature_c', 'moCompFace_c',
      'moCompBody_c', 'moCompSurface_c', 'moContextChainComponent_c'
    ];
    let bestPos = -1;
    // Check for new class header: FF FF <schema:2> <nameLen:2> <name>
    for (const clsName of knownEntries) {
      const marker = Array.from(clsName, (ch) => ch.charCodeAt(0));
      let searchFrom = pos;
      while (searchFrom < len) {
        const hit = findBytes(bytes, marker, searchFrom);
        if (hit < 0) break;
        if (hit >= 6 && bytes[hit - 6] === 0xFF && bytes[hit - 5] === 0xFF && readU16LE(bytes, hit - 2) === clsName.length) {
          const tagStart = hit - 6;
          if (bestPos === -1 || tagStart < bestPos) bestPos = tagStart;
          break;
        }
        searchFrom = hit + 1;
      }
    }
    if (bestPos >= pos) {
      pos = bestPos;
      return true;
    }
    return false;
  }

  function readAttributes() {
    if (pos + 12 > len) { aborted = true; return null; }
    const attrCount = readU32LE(bytes, pos + 8);
    pos += 12;
    if (attrCount > 1024) { aborted = true; return null; }

    /** @type {{ color: number[]|null, opacity: number, transparency: number, shininess: number } | null} */
    let resolvedProps = null;
    let unknownEncountered = false;

    for (let i = 0; i < attrCount && !aborted; i++) {
      const t = readTag();
      if (t.kind === 'null') continue;
      if (t.kind === 'ref') {
        if (t.obj && t.obj.visualProps && !resolvedProps) {
          resolvedProps = t.obj.visualProps;
        } else if (t.obj && t.obj.color && !resolvedProps) {
          resolvedProps = { color: t.obj.color, opacity: 1, transparency: 0, shininess: 0.5 };
        }
        continue;
      }
      if (t.kind !== 'new') {
        unknownEncountered = true;
        break;
      }

      if (t.className === 'visStateVisualPropertiesAttribute_c') {
        if (pos + 4 > len) { aborted = true; break; }
        pos += 4;
        const vp = readVisualProperties();
        if (aborted) break;
        objById.set(t.objId, { className: t.className, color: vp ? vp.color : null, visualProps: vp });
        if (vp && !resolvedProps) {
          resolvedProps = vp;
        }
      } else if (t.className === 'visStateVisualStateAttribute_c') {
        if (pos + 20 > len) { aborted = true; break; }
        pos += 20;
        objById.set(t.objId, { className: t.className });
      } else if (t.className === 'visStateDisplayStateAttribute_c') {
        if (pos + 4 > len) { aborted = true; break; }
        pos += 4;
        readMfcString();
        if (aborted || pos + 4 > len) { aborted = true; break; }
        pos += 4;
        objById.set(t.objId, { className: t.className });
      } else {
        // Graceful skip: unknown attribute — do NOT abort whole face-table; resync to next section entry
        objById.set(t.objId, { className: t.className });
        unknownEncountered = true;
        break;
      }
    }

    if (unknownEncountered) {
      resyncToNextSectionEntry();
    }

    return resolvedProps;
  }

  const root = readTag();
  if (aborted || root.kind !== 'new' || root.className !== 'visStateKeyData_c') {
    return null;
  }
  objById.set(root.objId, { className: root.className });

  if (pos + 32 > len) return null;
  pos += 32;

  const displayStateName = readMfcString();
  if (aborted || displayStateName === null) return null;

  if (pos + 16 > len) return null;
  pos += 12;

  const result = {
    parsed: true,
    docVersion,
    displayStateName,
    baseColor: /** @type {number[]|null} */ (null),
    baseVisualProps: /** @type {any} */ (null),
    componentColorsByName: new Map(),
    componentColorsByPath: new Map(),
    componentVisualPropsByName: new Map(),
    componentVisualPropsByPath: new Map(),
    featureColorsById: new Map(),
    bodyColorsById: new Map(),
    surfaceColorsById: new Map(),
    faceColorsById: new Map(),
    faceColorsBySurfKey: new Map(),
    faceVisualPropsById: new Map(),
    faceVisualPropsBySurfKey: new Map()
  };

  /** @param {number} entryCount */
  function parseSection(entryCount) {
    if (entryCount > 100000) { aborted = true; return; }
    for (let e = 0; e < entryCount && !aborted; e++) {
      const t = readTag();
      if (aborted || t.kind === 'eof' || t.kind === 'error') break;
      if (t.kind === 'null' || t.kind === 'ref') continue;

      const cls = t.className;
      if (cls === 'moCompHolder_c') {
        const holderUnit = readTag();
        if (aborted) break;
        if (holderUnit.kind === 'new') objById.set(holderUnit.objId, { className: holderUnit.className });
        if (!scanToDocVersion() || pos + 4 > len) { aborted = true; break; }
        pos += 4;
        const baseVp = readAttributes();
        if (baseVp) {
          if (baseVp.color) result.baseColor = baseVp.color;
          result.baseVisualProps = baseVp;
        }
        objById.set(t.objId, { className: cls });
      } else if (cls === 'moCompFeature_c') {
        const featUnit = readTag();
        if (aborted) break;
        if (featUnit.kind === 'new') objById.set(featUnit.objId, { className: featUnit.className });
        if (!scanToDocVersion() || pos + 12 > len) { aborted = true; break; }
        const featId = readU32LE(bytes, pos + 4);
        pos += 12;
        const featVp = readAttributes();
        if (featVp && featVp.color) {
          result.featureColorsById.set(featId, featVp.color);
        }
        objById.set(t.objId, { className: cls });
      } else if (cls === 'moCompBody_c' || cls === 'moCompSurface_c') {
        const unit = readTag();
        if (aborted) break;
        if (unit.kind === 'new') objById.set(unit.objId, { className: unit.className });
        if (!scanToDocVersion() || pos + 12 > len) { aborted = true; break; }
        const targetId = readU32LE(bytes, pos + 4);
        pos += 12;
        const vp = readAttributes();
        if (vp && vp.color) {
          if (cls === 'moCompBody_c') result.bodyColorsById.set(targetId, vp);
          else result.surfaceColorsById.set(targetId, vp);
        }
        objById.set(t.objId, { className: cls });
      } else if (cls === 'moCompFace_c') {
        const faceUnit = readTag();
        if (aborted) break;
        if (faceUnit.kind === 'new') objById.set(faceUnit.objId, { className: faceUnit.className });
        if (!scanToDocVersion() || pos + 5 > len) { aborted = true; break; }
        pos += 5;

        const faceRef = readTag();
        if (aborted) break;
        let faceId = 0;
        /** @type {string|null} */
        let surfKey = null;
        if (faceRef.kind === 'new') {
          if (pos + 38 > len) { aborted = true; break; }
          faceId = readU32LE(bytes, pos + 16);
          pos += 38;
          const rep = readSurfIdRep(0);
          surfKey = rep.surfKey;
          if (!aborted && !rep.uncertain) {
            let nbrCount = 0;
            while (pos + 2 <= len && nbrCount < 256) {
              if (readU16LE(bytes, pos) === 0x0000) {
                pos += 2;
                break;
              }
              const prevPos = pos;
              const nbrRep = readSurfIdRep(0);
              if (aborted || nbrRep.uncertain || pos <= prevPos) break;
              nbrCount++;
            }
          }
          objById.set(faceRef.objId, { className: faceRef.className, faceId, surfKey });
        } else if (faceRef.kind === 'ref' && faceRef.obj) {
          faceId = faceRef.obj.faceId || 0;
          surfKey = faceRef.obj.surfKey || null;
        }

        if (!scanToDocVersion() || pos + 14 > len) { aborted = true; break; }
        pos += 14;
        const faceVp = readAttributes();
        if (faceVp) {
          if (faceId) {
            if (faceVp.color) result.faceColorsById.set(faceId, faceVp.color);
            result.faceVisualPropsById.set(faceId, faceVp);
          }
          if (surfKey) {
            if (faceVp.color) result.faceColorsBySurfKey.set(surfKey, faceVp.color);
            result.faceVisualPropsBySurfKey.set(surfKey, faceVp);
          }
        }
        objById.set(t.objId, { className: cls });
      } else if (cls === 'moContextChainComponent_c') {
        if (pos + 2 > len) { aborted = true; break; }
        pos += 2;
        const refChain = readTag();
        if (aborted) break;
        /** @type {string[]} */
        let pathSegments = [];
        if (refChain.kind === 'new') {
          if (pos + 2 > len) { aborted = true; break; }
          pos += 2;
          const flist = readTag();
          if (aborted) break;
          if (flist.kind === 'new') {
            if (pos + 4 > len) { aborted = true; break; }
            const efCount = readU32LE(bytes, pos);
            pos += 4;
            if (efCount > 1024) { aborted = true; break; }
            for (let k = 0; k < efCount && !aborted; k++) {
              const ef = readTag();
              if (aborted) break;
              if (ef.kind === 'ref' && ef.obj && ef.obj.compName) {
                pathSegments.push(ef.obj.compName);
                continue;
              }
              if (ef.kind !== 'new') continue;
              readCStringHandle();
              if (aborted) break;
              readCStringHandle();
              if (aborted || pos + 7 > len) { aborted = true; break; }
              pos += 7;
              readMfcString();
              if (aborted) break;
              readMfcString();
              if (aborted) break;
              readMfcString();
              if (aborted || pos + 1 > len) { aborted = true; break; }
              pos += 1;
              readMfcString();
              if (aborted || pos + 9 > len) { aborted = true; break; }
              pos += 9;
              const nm = readCStringHandle();
              if (aborted) break;
              if (nm) pathSegments.push(nm);
              if (pos + 10 > len) { aborted = true; break; }
              pos += 10;
              readMfcString();
              if (aborted || pos + 8 > len) { aborted = true; break; }
              pos += 8;
              objById.set(ef.objId, { className: ef.className, compName: nm || '' });
            }
            if (aborted) break;
            objById.set(flist.objId, { className: flist.className, pathSegments: pathSegments.slice() });
          } else if (flist.kind === 'ref' && flist.obj && Array.isArray(flist.obj.pathSegments)) {
            pathSegments = flist.obj.pathSegments.slice();
          }
          readExtObject(20);
          if (aborted) break;
          objById.set(refChain.objId, { className: refChain.className, pathSegments: pathSegments.slice() });
        } else if (refChain.kind === 'ref' && refChain.obj && Array.isArray(refChain.obj.pathSegments)) {
          pathSegments = refChain.obj.pathSegments.slice();
        }
        const compVp = readAttributes();
        const leafName = pathSegments.length > 0 ? pathSegments[pathSegments.length - 1] : '';
        const fullChainPath = pathSegments.join('/');
        if (compVp && leafName) {
          if (compVp.color) {
            result.componentColorsByName.set(leafName, compVp.color);
            result.componentColorsByName.set(leafName.toLowerCase(), compVp.color);
          }
          result.componentVisualPropsByName.set(leafName, compVp);
          result.componentVisualPropsByName.set(leafName.toLowerCase(), compVp);
          if (fullChainPath) {
            if (compVp.color) {
              result.componentColorsByPath.set(fullChainPath, compVp.color);
              result.componentColorsByPath.set(fullChainPath.toLowerCase(), compVp.color);
            }
            result.componentVisualPropsByPath.set(fullChainPath, compVp);
            result.componentVisualPropsByPath.set(fullChainPath.toLowerCase(), compVp);
          }
        }
        objById.set(t.objId, { className: cls });
      } else {
        // Unknown section entry: attempt resync instead of losing subsequent entries
        if (!resyncToNextSectionEntry()) {
          aborted = true;
          break;
        }
      }
    }
  }

  const section1Count = readU32LE(bytes, pos);
  pos += 4;
  parseSection(section1Count);

  if (!aborted && pos + 4 <= len) {
    const section2Count = readU32LE(bytes, pos);
    pos += 4;
    parseSection(section2Count);
  }

  return result;
}

/** @param {any[]} blocks */
function extractVisualStates(blocks) {
  if (!blocks || !blocks.length) return null;
  const candidates = [];
  for (let i = 0; i < blocks.length; i++) {
    const nm = (blocks[i].name || '').toLowerCase();
    if (nm.indexOf('visualstates') !== -1) candidates.unshift(blocks[i]);
    else if (nm.indexOf('displaystates') !== -1) candidates.push(blocks[i]);
  }
  for (let c = 0; c < candidates.length; c++) {
    try {
      const bytes = candidates[c].inflate();
      const parsed = parseVisualStates(bytes);
      if (parsed) return parsed;
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[SolidWorksLoader] Failed inflating visual state block "' + candidates[c].name + '":', err && err.message ? err.message : err);
      }
    }
  }
  return null;
}

/** @param {any[]} blocks */
function extractLegacyFallbackColor(blocks) {
  if (!blocks || !blocks.length) return null;
  let textFallback = null;

  for (let i = 0; i < blocks.length; i++) {
    const nm = (blocks[i].name || '').toLowerCase();
    if (nm.indexOf('visualstates') === -1 && nm.indexOf('displaystates') === -1 && nm.indexOf('material') === -1) {
      continue;
    }
    let bytes;
    try {
      bytes = blocks[i].inflate();
    } catch {
      continue;
    }
    if (!bytes || bytes.length < 8) continue;

    for (let pos = 0; pos + 24 <= bytes.length; pos++) {
      if (bytes[pos] === 0x6D && matchesBytesAt(bytes, pos, MO_VISUAL_PROPS_MARKER)) {
        const rByte = bytes[pos + 20];
        const gByte = bytes[pos + 21];
        const bByte = bytes[pos + 22];
        const aByte = bytes[pos + 23];
        if (aByte === 0 && (rByte + gByte + bByte) > 0) {
          return [rByte / 255, gByte / 255, bByte / 255];
        }
      }
    }

    if (!textFallback) {
      const text = decodeStreamText(bytes);
      const m = text.match(/(?:rgb|diffuse|color)\s*[:=]\s*["']?\s*([01](?:\.\d+)?)\s*,\s*([01](?:\.\d+)?)\s*,\s*([01](?:\.\d+)?)/i);
      if (m) {
        const r = parseFloat(m[1]), g = parseFloat(m[2]), b = parseFloat(m[3]);
        if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) {
          textFallback = [r, g, b];
        }
      } else {
        const m255 = text.match(/(?:rgb|diffuse|color)\s*[:=]\s*["']?\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
        if (m255) {
          textFallback = [
            Math.min(255, parseInt(m255[1], 10)) / 255,
            Math.min(255, parseInt(m255[2], 10)) / 255,
            Math.min(255, parseInt(m255[3], 10)) / 255
          ];
        }
      }
    }
  }

  return textFallback;
}

/** @param {any[]} blocks */
export function extractAppearanceColor(blocks) {
  const parsed = extractVisualStates(blocks);
  if (parsed) return parsed.baseColor;
  return extractLegacyFallbackColor(blocks);
}

/**
 * Compute surface area, signed volume, bounding box, and watertight/manifold topology
 * via shared `../core/meshTopology.js` (zero duplicate welder).
 */
function buildMeshObject(name, position, normal, color, brepFaces, extraMeta) {
  const triCount = Math.floor(position.length / 9);
  const topo = triCount > 0
    ? analyzeMeshTopology(position, null, 1000)
    : {
        isWatertight: false,
        isManifold: false,
        areaMm2: 0,
        volumeMm3: 0,
        bbox: { min: [0, 0, 0], max: [0, 0, 0] }
      };

  const bboxMin = topo.bbox ? topo.bbox.min : [0, 0, 0];
  const bboxMax = topo.bbox ? topo.bbox.max : [0, 0, 0];
  const topologyStatus = topo.isWatertight ? 'Watertight' : (topo.isManifold ? 'Open Shell' : 'Non-Manifold');

  /** @type {Record<string, any>} */
  const obj = {
    name: name || 'Body_1',
    color: color || DEFAULT_COLOR.slice(),
    position,
    normal,
    triangles: triCount,
    surfaceAreaMm2: topo.areaMm2,
    areaMm2: topo.areaMm2,
    volumeMm3: topo.volumeMm3,
    isWatertight: topo.isWatertight,
    isManifold: topo.isManifold,
    topologyStatus,
    bbox: {
      min: bboxMin,
      max: bboxMax,
      size: [bboxMax[0] - bboxMin[0], bboxMax[1] - bboxMin[1], bboxMax[2] - bboxMin[2]]
    },
    edgeFeatures: [],
    brepFaces: brepFaces || []
  };

  if (extraMeta && typeof extraMeta === 'object') {
    if (extraMeta.isHidden) {
      obj.isHidden = true;
      obj.visible = false;
    }
    if (extraMeta.assemblyPath) obj.assemblyPath = extraMeta.assemblyPath;
    if (typeof extraMeta.opacity === 'number' && extraMeta.opacity < 0.999) {
      obj.opacity = extraMeta.opacity;
      obj.transparent = true;
    }
    if (typeof extraMeta.shininess === 'number') {
      obj.shininess = extraMeta.shininess;
    }
    if (extraMeta.hasOriginalColor !== undefined) {
      obj.hasOriginalColor = Boolean(extraMeta.hasOriginalColor);
    }
  }

  return obj;
}

/**
 * Transform a raw mesh (position + normal Float32Arrays in mm) by a 4x4 row-vector matrix.
 * Translation (`m[12..14]`) is in metres and scaled by 1000.0.
 * Uses true inverse-transpose (`cof(M) / det(M)`) for normal transformation so non-uniform
 * scales, shears, and reflections produce exact perpendicular normals.
 * @param {any} rawMesh @param {number[]} m @param {boolean} mirrored
 */
export function transformRawMesh(rawMesh, m, mirrored) {
  const srcPos = rawMesh.position;
  const srcNorm = rawMesh.normal;
  const triCount = rawMesh.triangles;
  const dstPos = new Float32Array(srcPos.length);
  const dstNorm = new Float32Array(srcNorm.length);

  const tx = m[12] * METRE_TO_MM;
  const ty = m[13] * METRE_TO_MM;
  const tz = m[14] * METRE_TO_MM;

  // Cofactor matrix of upper-left 3x3 of M (row-vector convention: n' = n * cof(M) / det(M))
  const c00 = m[5] * m[10] - m[6] * m[9];
  const c01 = m[6] * m[8]  - m[4] * m[10];
  const c02 = m[4] * m[9]  - m[5] * m[8];
  const c10 = m[2] * m[9]  - m[1] * m[10];
  const c11 = m[0] * m[10] - m[2] * m[8];
  const c12 = m[1] * m[8]  - m[0] * m[9];
  const c20 = m[1] * m[6]  - m[2] * m[5];
  const c21 = m[2] * m[4]  - m[0] * m[6];
  const c22 = m[0] * m[5]  - m[1] * m[4];

  const det = m[0] * c00 + m[1] * c01 + m[2] * c02;
  const invDet = Math.abs(det) > 1e-12 ? (1.0 / det) : 1.0;

  const n00 = c00 * invDet, n01 = c01 * invDet, n02 = c02 * invDet;
  const n10 = c10 * invDet, n11 = c11 * invDet, n12 = c12 * invDet;
  const n20 = c20 * invDet, n21 = c21 * invDet, n22 = c22 * invDet;

  for (let t = 0; t < triCount; t++) {
    const base = t * 9;
    for (let v = 0; v < 3; v++) {
      const sIdx = base + v * 3;
      const dIdx = mirrored ? (base + (v === 0 ? 0 : (v === 1 ? 6 : 3))) : sIdx;

      const x = srcPos[sIdx], y = srcPos[sIdx + 1], z = srcPos[sIdx + 2];
      dstPos[dIdx]     = x * m[0] + y * m[4] + z * m[8]  + tx;
      dstPos[dIdx + 1] = x * m[1] + y * m[5] + z * m[9]  + ty;
      dstPos[dIdx + 2] = x * m[2] + y * m[6] + z * m[10] + tz;

      const nx = srcNorm[sIdx], ny = srcNorm[sIdx + 1], nz = srcNorm[sIdx + 2];
      let rnx = nx * n00 + ny * n10 + nz * n20;
      let rny = nx * n01 + ny * n11 + nz * n21;
      let rnz = nx * n02 + ny * n12 + nz * n22;
      const nLen = Math.hypot(rnx, rny, rnz);
      if (nLen > 1e-8) {
        rnx /= nLen; rny /= nLen; rnz /= nLen;
      }
      dstNorm[dIdx]     = rnx;
      dstNorm[dIdx + 1] = rny;
      dstNorm[dIdx + 2] = rnz;
    }
  }

  const clonedFaces = [];
  if (rawMesh.brepFaces && rawMesh.brepFaces.length > 0) {
    for (let fi = 0; fi < rawMesh.brepFaces.length; fi++) {
      const f = rawMesh.brepFaces[fi];
      /** @type {Record<string, any>} */
      const copy = {
        id: f.id,
        tableIndex: f.tableIndex,
        first: f.first,
        last: f.last,
        triangleCount: f.triangleCount,
        areaMm2: f.areaMm2,
        color: f.color ? f.color.slice() : undefined,
        surfaceType: f.surfaceType
      };
      if (f.opacity !== undefined) copy.opacity = f.opacity;
      if (f.shininess !== undefined) copy.shininess = f.shininess;
      clonedFaces.push(copy);
    }
  }

  return {
    position: dstPos,
    normal: dstNorm,
    triangles: triCount,
    brepFaces: clonedFaces,
    color: rawMesh.color ? rawMesh.color.slice() : rawMesh.color,
    opacity: rawMesh.opacity,
    shininess: rawMesh.shininess
  };
}

/**
 * Parse SolidWorks XML (`COMPINSTANCETREE`) using shared `../core/xmlParser.js`
 * (zero duplicate XML parser). Strips namespace prefixes and exposes `.tag`.
 * @param {string} xmlText
 */
export function parseXml(xmlText) {
  if (!xmlText || typeof xmlText !== 'string') return null;
  const doc = coreParseXml(xmlText);
  if (!doc || !doc.children || doc.children.length === 0) return null;

  /** @param {any} node @returns {any} */
  function adapt(node) {
    const rawName = node.name || '';
    const colon = rawName.indexOf(':');
    const tag = colon >= 0 ? rawName.slice(colon + 1) : rawName;
    /** @type {Record<string, string>} */
    const attrs = {};
    if (node.attrs) {
      for (const k of Object.keys(node.attrs)) {
        const ac = k.indexOf(':');
        attrs[ac >= 0 ? k.slice(ac + 1) : k] = node.attrs[k];
      }
    }
    return {
      tag,
      name: tag,
      attrs,
      text: node.text || '',
      children: (node.children || []).map(adapt)
    };
  }

  return adapt(doc.children[0]);
}

/** @param {any} node @param {string} tag */
function findChild(node, tag) {
  if (!node || !node.children) return null;
  for (let i = 0; i < node.children.length; i++) {
    if (node.children[i].tag === tag) return node.children[i];
  }
  return null;
}

/** @param {any} node @param {string} tag */
function findChildren(node, tag) {
  const out = [];
  if (!node || !node.children) return out;
  for (let i = 0; i < node.children.length; i++) {
    if (node.children[i].tag === tag) out.push(node.children[i]);
  }
  return out;
}

/** @param {string|undefined} text */
function parseRigidTransform(text) {
  if (!text) return { matrix: IDENTITY_MATRIX.slice(), mirrored: false };
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 16) return null;
  const m = new Array(16);
  for (let i = 0; i < 16; i++) {
    const v = parseFloat(parts[i]);
    if (!Number.isFinite(v)) return null;
    m[i] = v;
  }
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8]);
  return { matrix: m, mirrored: det < 0 };
}

/** @param {number[]} child @param {number[]} parent */
function composeMatrices(child, parent) {
  const out = new Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      out[i * 4 + j] =
        child[i * 4] * parent[j] +
        child[i * 4 + 1] * parent[4 + j] +
        child[i * 4 + 2] * parent[8 + j] +
        child[i * 4 + 3] * parent[12 + j];
    }
  }
  return out;
}

/** @param {Uint8Array} data */
export function readDirectory(data) {
  if (!data || data.length < 16) return [];
  const version = readU32LE(data, 0);
  if (version !== 2) return [];
  const capacity = readU32LE(data, 4);
  const count = readU32LE(data, 8);
  if (!capacity || capacity > 100000 || !count || count > 20000) return [];

  /** @param {{ at: number }} posObj */
  function readMfcStr(posObj) {
    if (!matchesBytesAt(data, posObj.at, STRING_MARKER)) return null;
    posObj.at += 3;
    if (posObj.at >= data.length) return null;
    let len = data[posObj.at++];
    if (len === 0xFF) {
      if (posObj.at + 2 > data.length) return null;
      len = readU16LE(data, posObj.at);
      posObj.at += 2;
      if (len === 0xFFFF) {
        if (posObj.at + 4 > data.length) return null;
        len = readU32LE(data, posObj.at);
        posObj.at += 4;
      }
    }
    if (len > 4096 || posObj.at + len * 2 > data.length) return null;
    const s = decodeUtf16LE(data, posObj.at, len * 2);
    posObj.at += len * 2;
    return s;
  }

  /** @param {number} pos */
  function toHex8(pos) {
    let s = '';
    for (let i = 0; i < 8; i++) {
      const b = data[pos + i];
      s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
  }

  const entries = [];
  let markerPos = findBytes(data, STRING_MARKER, 12);
  for (let i = 0; i < count && markerPos >= 0; i++) {
    const cur = { at: markerPos };
    const name = readMfcStr(cur);
    if (name === null || cur.at + 28 > data.length) break;

    const stamp = readU32LE(data, cur.at);
    const config = readU32LE(data, cur.at + 4);
    const alias = toHex8(cur.at + 12);
    const id = toHex8(cur.at + 20);
    cur.at += 28;

    for (let k = 0; k < 4; k++) {
      if (matchesBytesAt(data, cur.at, STRING_MARKER)) break;
      if (cur.at + 8 > data.length) break;
      cur.at += 8;
    }

    const chunk = readMfcStr(cur);
    if (chunk === null || cur.at + 4 > data.length) break;
    const index = readU32LE(data, cur.at);
    cur.at += 4;

    entries.push({ name, stamp, config, alias, id, chunk, index });
    markerPos = findBytes(data, STRING_MARKER, cur.at);
  }

  return entries;
}

/** @param {any[]} blocks @param {any[]} entries */
function decodeComponentMeshes(blocks, entries) {
  const byChunk = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.chunk) {
      if (!byChunk.has(e.chunk)) byChunk.set(e.chunk, []);
      byChunk.get(e.chunk).push(e);
    }
  }

  const meshes = new Map();
  byChunk.forEach((group, chunkName) => {
    const block = findBlock(blocks, 'FaceTessellations/' + chunkName);
    if (!block) return;
    const data = block.inflate();

    const records = [];
    for (let g = 0; g < group.length; g++) {
      const entry = group[g];
      const marker = new Array(12);
      marker[0] = entry.index & 0xFF;
      marker[1] = (entry.index >>> 8) & 0xFF;
      marker[2] = (entry.index >>> 16) & 0xFF;
      marker[3] = (entry.index >>> 24) & 0xFF;
      for (let h = 0; h < 8; h++) {
        marker[4 + h] = parseInt(entry.id.slice(h * 2, h * 2 + 2), 16);
      }

      const start = findBytes(data, marker, 0);
      if (start < 0 || start + 16 > data.length) continue;
      if (findBytes(data, marker, start + 1) >= 0) continue;

      const tableCount = readU32LE(data, start + 12);
      if (!tableCount || tableCount > 250000) continue;
      records.push({ start, count: tableCount, entry });
    }

    records.sort((a, b) => a.start - b.start);
    for (let r = 0; r < records.length; r++) {
      const rec = records[r];
      const end = (r + 1 < records.length) ? records[r + 1].start : data.length;
      const tables = readTables(data, rec.count, rec.start + 16, end);
      if (tables.length === rec.count) {
        meshes.set(rec.entry.id, meshFromTables(data, tables));
      }
    }
  });

  return meshes;
}

/**
 * Bind per-face appearances from structured MFC `VisualStates` onto DisplayLists tables.
 */
export function extractPerFaceAppearances(blocks, dlData, tables, tableRanges, preParsedAppearance) {
  if (!blocks || !dlData || !tables || tables.length === 0 || !tableRanges || tableRanges.length === 0) {
    return [];
  }

  const appearance = preParsedAppearance || extractVisualStates(blocks);
  if (!appearance) return [];

  const hasOverrides =
    appearance.faceColorsBySurfKey.size > 0 ||
    appearance.faceColorsById.size > 0 ||
    appearance.featureColorsById.size > 0 ||
    appearance.faceVisualPropsBySurfKey.size > 0 ||
    appearance.faceVisualPropsById.size > 0;
  if (!hasOverrides) return [];

  const fallbackBase = appearance.baseColor || DEFAULT_COLOR;
  const brepFaces = [];
  let matchedOverrides = 0;

  for (let ri = 0; ri < tableRanges.length; ri++) {
    const range = tableRanges[ri];
    const tbl = tables[range.tableIndex];
    if (!tbl || range.triangleCount <= 0) continue;

    const scanStart = tbl.end;
    const scanEnd = (range.tableIndex + 1 < tables.length) ? tables[range.tableIndex + 1].start : dlData.length;

    let lastSurfStr = '';
    let lastHitOff = -1;
    for (let p = scanStart; p + 4 <= scanEnd; p++) {
      if (dlData[p] === 0xFF && dlData[p + 1] === 0xFE && dlData[p + 2] === 0xFF) {
        let charLen = dlData[p + 3];
        let strStart = p + 4;
        if (charLen === 0xFF) {
          if (p + 6 > scanEnd) continue;
          charLen = readU16LE(dlData, p + 4);
          strStart = p + 6;
          if (charLen === 0xFFFF) {
            if (p + 10 > scanEnd) continue;
            charLen = readU32LE(dlData, p + 6);
            strStart = p + 10;
          }
        }
        if (charLen > 0 && charLen <= 2048 && strStart + charLen * 2 <= scanEnd) {
          const candidate = decodeUtf16LE(dlData, strStart, charLen * 2);
          if (candidate.indexOf('SurfIdRep_c') !== -1) {
            lastSurfStr = candidate;
            lastHitOff = p;
            p = strStart + charLen * 2 - 1;
          }
        }
      }
    }

    const surfKey = lastSurfStr ? lastSurfStr.trim().replace(/,\s*$/, '') : '';
    const dlFaceId = (lastHitOff >= 20) ? readU32LE(dlData, lastHitOff - 20) : 0;
    const dlFeatId = (lastHitOff >= 16) ? readU32LE(dlData, lastHitOff - 16) : 0;

    let assignedColor = null;
    let assignedVp = null;
    if (surfKey && appearance.faceColorsBySurfKey.has(surfKey)) {
      assignedColor = appearance.faceColorsBySurfKey.get(surfKey);
      assignedVp = appearance.faceVisualPropsBySurfKey.get(surfKey) || null;
      matchedOverrides++;
    } else if (dlFaceId > 0 && appearance.faceColorsById.has(dlFaceId)) {
      assignedColor = appearance.faceColorsById.get(dlFaceId);
      assignedVp = appearance.faceVisualPropsById.get(dlFaceId) || null;
      matchedOverrides++;
    } else if (dlFeatId > 0 && appearance.featureColorsById.has(dlFeatId)) {
      assignedColor = appearance.featureColorsById.get(dlFeatId);
      matchedOverrides++;
    } else {
      assignedColor = fallbackBase;
    }

    /** @type {Record<string, any>} */
    const faceObj = {
      id: brepFaces.length + 1,
      tableIndex: range.tableIndex,
      first: range.first,
      last: range.last,
      triangleCount: range.triangleCount,
      areaMm2: range.areaMm2,
      color: assignedColor.slice(),
      surfaceType: 'freeform'
    };
    if (assignedVp && assignedVp.opacity < 0.999) faceObj.opacity = assignedVp.opacity;
    if (assignedVp && typeof assignedVp.shininess === 'number') faceObj.shininess = assignedVp.shininess;
    brepFaces.push(faceObj);
  }

  return matchedOverrides > 0 ? brepFaces : [];
}

/**
 * Find byte offsets of `uoTempBodyTessData_c` markers in `Contents/DisplayLists`
 * to split multi-body `.SLDPRT` files into distinct bodies.
 * @param {Uint8Array} dlData
 */
function findBodyTessOffsets(dlData) {
  const offsets = [];
  let pos = 0;
  while (pos < dlData.length) {
    const hit = findBytes(dlData, BODY_TESS_MARKER, pos);
    if (hit < 0) break;
    offsets.push(hit);
    pos = hit + BODY_TESS_MARKER.length;
  }
  return offsets;
}

/**
 * Extract one or more raw body meshes from `Contents/DisplayLists` (or `DisplayLists__ZLB`).
 * Splits multi-body `.SLDPRT` streams on `uoTempBodyTessData_c` markers.
 * @param {any[]} blocks
 */
export function extractRawMeshesFromBlocks(blocks) {
  const dlBlock = findDisplayListsBlock(blocks);
  if (!dlBlock) return [];
  const dlData = dlBlock.inflate();
  const allTables = readTables(dlData);
  if (allTables.length === 0) return [];

  const appearance = extractVisualStates(blocks);
  const bodyOffsets = findBodyTessOffsets(dlData);

  // Partition tables into body buckets when >= 2 uoTempBodyTessData_c markers exist
  /** @type {any[][]} */
  let bodyTableGroups = [allTables];
  if (bodyOffsets.length >= 2) {
    /** @type {any[][]} */
    const buckets = [];
    for (let b = 0; b < bodyOffsets.length; b++) {
      const startOff = bodyOffsets[b];
      const endOff = (b + 1 < bodyOffsets.length) ? bodyOffsets[b + 1] : dlData.length;
      const grp = allTables.filter((t) => t.start >= startOff && t.start < endOff);
      if (grp.length > 0) buckets.push(grp);
    }
    // Include any leading tables before first marker if present
    const leading = allTables.filter((t) => t.start < bodyOffsets[0]);
    if (leading.length > 0) buckets.unshift(leading);
    if (buckets.length >= 2) {
      bodyTableGroups = buckets;
    }
  }

  const bodyColorsArr = appearance && appearance.bodyColorsById
    ? Array.from(appearance.bodyColorsById.values())
    : [];

  const rawMeshes = [];
  for (let b = 0; b < bodyTableGroups.length; b++) {
    const grpTables = bodyTableGroups[b];
    const mesh = meshFromTables(dlData, grpTables);
    if (!mesh || mesh.triangles === 0) continue;

    const faceColors = extractPerFaceAppearances(blocks, dlData, grpTables, mesh.tableRanges, appearance);
    if (faceColors && faceColors.length > 0) {
      /** @type {any} */ (mesh).brepFaces = faceColors;
    }
    const bodyVp = bodyColorsArr[b] || (appearance ? appearance.baseVisualProps : null);
    if (bodyVp) {
      if (bodyVp.color) /** @type {any} */ (mesh).color = bodyVp.color.slice();
      if (bodyVp.opacity < 0.999) /** @type {any} */ (mesh).opacity = bodyVp.opacity;
      if (typeof bodyVp.shininess === 'number') /** @type {any} */ (mesh).shininess = bodyVp.shininess;
    }
    rawMeshes.push(mesh);
  }

  return rawMeshes;
}

/** @param {any[]} blocks */
function extractRawMeshFromBlocks(blocks) {
  const list = extractRawMeshesFromBlocks(blocks);
  return list.length > 0 ? list[0] : null;
}

/** @param {any[]} blocks */
function extractPreviewPngDataUrl(blocks) {
  const pngBlock = findBlock(blocks, 'PreviewPNG');
  if (!pngBlock) return null;
  try {
    const data = pngBlock.inflate();
    if (data && data.length > 8 && matchesBytesAt(data, 0, PNG_MAGIC)) {
      return 'data:image/png;base64,' + uint8ToBase64(data);
    }
  } catch {
    return null;
  }
  return null;
}

/** @param {string|undefined} filePath */
function baseFileName(filePath) {
  if (!filePath) return '';
  const norm = filePath.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/** @param {string|undefined} fileName @param {any[]} blocks */
function detectFormat(fileName, blocks) {
  if (fileName) {
    const upper = fileName.toUpperCase();
    if (upper.endsWith('.SLDASM')) return 'SLDASM';
    if (upper.endsWith('.SLDPRT')) return 'SLDPRT';
  }
  if (findBlock(blocks, 'swXmlContents/COMPINSTANCETREE')) return 'SLDASM';
  return 'SLDPRT';
}

/**
 * Normalize an assembly path (`SubAsm-1@Top/Part-1@SubAsm` -> `subasm-1/part-1`)
 * for matching against `moContextChainComponent_c` paths.
 * @param {string} fullPath
 */
function normalizeChainPath(fullPath) {
  if (!fullPath) return '';
  return fullPath
    .split('/')
    .map((seg) => seg.replace(/@[^/]*$/, '').trim().toLowerCase())
    .filter(Boolean)
    .join('/');
}

/**
 * Inject appearance metadata (base color, optical opacity/shininess, and per-face colors
 * when table counts match) from a sibling/embedded `.SLDPRT` onto a preserved `.SLDASM`
 * `FaceTessellations` mesh WITHOUT overwriting its configuration geometry (Q7).
 * @param {any} targetMesh
 * @param {any} sourceAppearanceData
 */
function injectAppearanceOntoConfigMesh(targetMesh, sourceAppearanceData) {
  if (!targetMesh || !sourceAppearanceData) return;
  if (sourceAppearanceData.color && !targetMesh.color) {
    targetMesh.color = sourceAppearanceData.color.slice();
  }
  if (typeof sourceAppearanceData.opacity === 'number' && sourceAppearanceData.opacity < 0.999) {
    targetMesh.opacity = sourceAppearanceData.opacity;
  }
  if (typeof sourceAppearanceData.shininess === 'number') {
    targetMesh.shininess = sourceAppearanceData.shininess;
  }
  const srcFaces = sourceAppearanceData.mesh && Array.isArray(sourceAppearanceData.mesh.brepFaces)
    ? sourceAppearanceData.mesh.brepFaces
    : [];
  const dstRanges = Array.isArray(targetMesh.tableRanges) ? targetMesh.tableRanges : [];
  if (srcFaces.length > 0 && dstRanges.length === srcFaces.length) {
    targetMesh.brepFaces = dstRanges.map((r, idx) => {
      const sf = srcFaces[idx];
      /** @type {Record<string, any>} */
      const f = {
        id: idx + 1,
        tableIndex: r.tableIndex,
        first: r.first,
        last: r.last,
        triangleCount: r.triangleCount,
        areaMm2: r.areaMm2,
        color: sf && sf.color ? sf.color.slice() : (targetMesh.color ? targetMesh.color.slice() : DEFAULT_COLOR.slice()),
        surfaceType: 'freeform'
      };
      if (sf && sf.opacity !== undefined) f.opacity = sf.opacity;
      if (sf && sf.shininess !== undefined) f.shininess = sf.shininess;
      return f;
    });
  }
}

/**
 * Merge analytic surface classification (`plane`/`cylinder`/`cone`/`sphere`) from `MeshFeatureDetector`
 * into painted `brepFaces` so painted faces retain their colors AND gain analytic measurement metadata.
 * @param {any[]} paintedFaces
 * @param {any[]} analyticFaces
 */
export function mergeAnalyticAndPaintedFaces(paintedFaces, analyticFaces) {
  if (!Array.isArray(paintedFaces) || paintedFaces.length === 0) return analyticFaces || [];
  if (!Array.isArray(analyticFaces) || analyticFaces.length === 0) return paintedFaces;

  // Build triangle -> analyticFace index map
  let maxTri = 0;
  for (let i = 0; i < paintedFaces.length; i++) {
    if (paintedFaces[i] && typeof paintedFaces[i].last === 'number' && paintedFaces[i].last > maxTri) {
      maxTri = paintedFaces[i].last;
    }
  }
  for (let i = 0; i < analyticFaces.length; i++) {
    const af = analyticFaces[i];
    if (af && typeof af.last === 'number' && af.last > maxTri) maxTri = af.last;
  }

  const triToAnalytic = new Int32Array(maxTri + 1).fill(-1);
  for (let i = 0; i < analyticFaces.length; i++) {
    const af = analyticFaces[i];
    if (!af) continue;
    if (af.triangles && af.triangles.length > 0) {
      for (let k = 0; k < af.triangles.length; k++) {
        const t = af.triangles[k];
        if (t >= 0 && t < triToAnalytic.length) triToAnalytic[t] = i;
      }
    } else if (typeof af.first === 'number' && typeof af.last === 'number') {
      for (let t = af.first; t <= af.last && t < triToAnalytic.length; t++) {
        if (t >= 0) triToAnalytic[t] = i;
      }
    }
  }

  return paintedFaces.map((pf) => {
    if (!pf) return pf;
    const first = typeof pf.first === 'number' ? pf.first : 0;
    const last = typeof pf.last === 'number' ? pf.last : -1;
    if (last < first) return pf;

    /** @type {Map<number, number>} */
    const votes = new Map();
    const total = last - first + 1;
    for (let t = first; t <= last && t < triToAnalytic.length; t++) {
      const aIdx = triToAnalytic[t];
      if (aIdx >= 0) votes.set(aIdx, (votes.get(aIdx) || 0) + 1);
    }

    let bestIdx = -1;
    let bestCount = 0;
    votes.forEach((cnt, idx) => {
      if (cnt > bestCount) { bestCount = cnt; bestIdx = idx; }
    });

    if (bestIdx >= 0 && bestCount >= total * 0.5) {
      const af = analyticFaces[bestIdx];
      const merged = Object.assign({}, pf, {
        surfaceType: af.surfaceType || pf.surfaceType
      });
      if (af.normal) merged.normal = af.normal;
      if (af.centroid) merged.centroid = af.centroid;
      if (af.cylinder) merged.cylinder = af.cylinder;
      if (af.cone) merged.cone = af.cone;
      if (af.sphere) merged.sphere = af.sphere;
      if (af.chamfer) merged.chamfer = af.chamfer;
      return merged;
    }
    return pf;
  });
}

/** @param {any[]} blocks @param {string|undefined} fileName @param {Function|undefined} siblingResolver */
async function parseAssembly(blocks, fileName, siblingResolver) {
  const treeBlock = findBlock(blocks, 'swXmlContents/COMPINSTANCETREE');
  if (!treeBlock) return { meshes: [], assemblyTree: null };

  const xmlText = decodeStreamText(treeBlock.inflate());
  const rootXml = parseXml(xmlText);
  if (!rootXml) return { meshes: [], assemblyTree: null };

  const headerNode = findChild(rootXml, 'swHeader');
  const modelListNode = findChild(rootXml, 'swModelList');
  const configListNode = findChild(rootXml, 'swConfigurationList');
  if (!headerNode || !modelListNode || !configListNode) return { meshes: [], assemblyTree: null };

  const files = new Map();
  findChildren(headerNode, 'swFile').forEach((f) => {
    if (f.attrs.id) files.set(f.attrs.id, f);
  });

  const models = new Map();
  findChildren(modelListNode, 'swModel').forEach((m) => {
    if (m.attrs.id) models.set(m.attrs.id, m);
  });

  const configs = findChildren(configListNode, 'swConfiguration');
  if (configs.length === 0) return { meshes: [], assemblyTree: null };
  let chosen = configs[0];
  for (let c = 0; c < configs.length; c++) {
    if (configs[c].attrs.swMostRecentConfiguration === 'YES') {
      chosen = configs[c];
      break;
    }
  }

  const rootModel = models.get(chosen.attrs.swModelRef);
  if (!rootModel) return { meshes: [], assemblyTree: null };

  const dirBlock = findBlock(blocks, 'FaceTessellations/Directory');
  const entries = dirBlock ? readDirectory(dirBlock.inflate()) : [];
  const byName = new Map();
  const byId = new Map();
  for (let i = 0; i < entries.length; i++) {
    byName.set(entries[i].name, entries[i]);
    byId.set(entries[i].id, entries[i]);
  }
  const storedMeshes = dirBlock ? decodeComponentMeshes(blocks, entries) : new Map();

  const asmAppearance = extractVisualStates(blocks);
  const asmDocColor = asmAppearance ? asmAppearance.baseColor : extractLegacyFallbackColor(blocks);
  const embeddedDataCache = new Map();
  const siblingDataCache = new Map();
  const virtualCompByKey = new Map();

  /** @param {string} name */
  function normalizePartKey(name) {
    if (!name) return '';
    let base = baseFileName(name);
    base = base.replace(/\.(sldprt|sldasm)$/i, '');
    base = base.replace(/-(sldprt|sldasm)$/i, '');
    const caret = base.indexOf('^');
    if (caret > 0) base = base.slice(0, caret);
    return base.trim().toLowerCase();
  }

  for (let bi = 0; bi < blocks.length; bi++) {
    const bName = blocks[bi].name || '';
    if (bName.toLowerCase().indexOf('virtualcomp/') === 0) {
      const vKey = normalizePartKey(bName);
      if (vKey && !virtualCompByKey.has(vKey)) virtualCompByKey.set(vKey, blocks[bi]);
    }
  }

  /** @param {string} fName @param {string} stepName @param {string} partKey */
  function findEmbeddedComponentBlock(fName, stepName, partKey) {
    if (partKey && virtualCompByKey.has(partKey)) return virtualCompByKey.get(partKey);
    const asmBase = baseFileName(fileName || '').replace(/\.[^.]+$/, '');
    const stem = fName ? fName.replace(/\.[^.]+$/, '') : '';
    const virtualCandidates = [
      fName,
      stem ? ('VirtualComp/' + stem + '-sldprt') : '',
      'ImportedComp/' + fName,
      stem ? (stem + '^' + asmBase + '.SLDPRT') : '',
      stepName
    ];
    for (let vc = 0; vc < virtualCandidates.length; vc++) {
      if (!virtualCandidates[vc]) continue;
      const candBlock = findBlock(blocks, virtualCandidates[vc]);
      if (candBlock) return candBlock;
    }
    return null;
  }

  /** @param {any} candBlock */
  function loadEmbeddedComponent(candBlock) {
    if (embeddedDataCache.has(candBlock.name)) return embeddedDataCache.get(candBlock.name);
    /** @type {Record<string, any>} */
    const res = { mesh: null, color: null, opacity: 1, shininess: 0.5 };
    try {
      const innerBytes = candBlock.inflate();
      const innerBlocks = readBlocks(innerBytes);
      const vp = extractVisualStates(innerBlocks);
      res.color = (vp && vp.baseColor) || extractLegacyFallbackColor(innerBlocks);
      if (vp && vp.baseVisualProps) {
        res.opacity = vp.baseVisualProps.opacity;
        res.shininess = vp.baseVisualProps.shininess;
      }
      res.mesh = extractRawMeshFromBlocks(innerBlocks);
      if (res.mesh && res.color && !res.mesh.color) res.mesh.color = res.color;
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[SolidWorksLoader] Failed decoding embedded component "' + candBlock.name + '":', err && err.message ? err.message : err);
      }
    }
    embeddedDataCache.set(candBlock.name, res);
    return res;
  }

  /** @param {string} fName */
  async function loadSiblingComponent(fName) {
    const cacheKey = fName.toLowerCase();
    if (siblingDataCache.has(cacheKey)) return siblingDataCache.get(cacheKey);
    /** @type {Record<string, any>} */
    const res = { mesh: null, color: null, opacity: 1, shininess: 0.5 };
    if (typeof siblingResolver === 'function') {
      try {
        const sibBuf = await siblingResolver(fName);
        if (sibBuf) {
          const sibBytes = toUint8Array(sibBuf);
          const sibBlocks = readBlocks(sibBytes);
          const vp = extractVisualStates(sibBlocks);
          res.color = (vp && vp.baseColor) || extractLegacyFallbackColor(sibBlocks);
          if (vp && vp.baseVisualProps) {
            res.opacity = vp.baseVisualProps.opacity;
            res.shininess = vp.baseVisualProps.shininess;
          }
          res.mesh = extractRawMeshFromBlocks(sibBlocks);
          if (res.mesh && res.color && !res.mesh.color) res.mesh.color = res.color;
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[SolidWorksLoader] Failed resolving sibling "' + fName + '":', err && err.message ? err.message : err);
        }
      }
    }
    siblingDataCache.set(cacheKey, res);
    return res;
  }

  /** @param {any} childModel @param {string} stepName */
  async function resolvePartData(childModel, stepName) {
    const fileRec = files.get(childModel.attrs.swFileRef);
    const swPath = fileRec ? (fileRec.attrs.swPath || '') : '';
    const fName = baseFileName(swPath);
    const partKey = normalizePartKey(fName || stepName);

    const candBlock = findEmbeddedComponentBlock(fName, stepName, partKey);
    if (candBlock) return loadEmbeddedComponent(candBlock);
    if (fName && typeof siblingResolver === 'function') return await loadSiblingComponent(fName);
    return null;
  }

  /** @type {any[]} */
  const placedMeshes = [];
  const rootTreeNode = {
    name: rootModel.attrs.swName || baseFileName(fileName) || 'Assembly',
    isHidden: false,
    meshes: /** @type {number[]} */ ([]),
    children: /** @type {any[]} */ ([])
  };

  /** @param {any} model @param {string} pathPrefix @param {number[]} matrix @param {number} depth @param {any} parentTreeNode @param {boolean} parentHidden */
  async function walk(model, pathPrefix, matrix, depth, parentTreeNode, parentHidden) {
    if (depth > MAX_ASSEMBLY_DEPTH || !model) return;
    const modelName = model.attrs.swName || '';
    const refs = findChildren(model, 'swReference');

    for (let r = 0; r < refs.length; r++) {
      const ref = refs[r];
      const a = ref.attrs;
      if (a.swSuppressed === 'YES') continue;

      const isHidden = Boolean(parentHidden || a.swHidden === 'YES');
      const child = models.get(a.swModelRef);
      if (!child) continue;

      const step = (a.swName || 'Comp') + '-' + (a.swReferenceNumber || '1') + '@' + modelName;
      const fullPath = pathPrefix ? (pathPrefix + '/' + step) : step;
      const meshName = a.swName ? (a.swName + '-' + (a.swReferenceNumber || '1')) : fullPath;

      const placement = parseRigidTransform(a.swTransform);
      if (!placement) continue;
      const world = composeMatrices(placement.matrix, matrix);
      const worldDet =
        world[0] * (world[5] * world[10] - world[6] * world[9]) -
        world[1] * (world[4] * world[10] - world[6] * world[8]) +
        world[2] * (world[4] * world[9] - world[5] * world[8]);
      const isMirrored = worldDet < 0;

      const childFile = files.get(child.attrs.swFileRef);
      if (childFile && childFile.attrs.swDocType === 'ASSEMBLY') {
        const subAsmNode = { name: meshName, isHidden, meshes: [], children: [] };
        parentTreeNode.children.push(subAsmNode);
        await walk(child, fullPath, world, depth + 1, subAsmNode, isHidden);
        continue;
      }

      // 1. Authoritative configuration geometry from FaceTessellations/*
      let configMesh = null;
      const entry = byName.get(fullPath);
      if (entry) {
        let target = entry;
        const seen = new Set();
        while (target && !target.chunk) {
          if (seen.has(target.id)) break;
          seen.add(target.id);
          target = byId.get(target.alias);
        }
        if (target) {
          const stored = storedMeshes.get(target.id) || null;
          if (stored && stored.triangles > 0) {
            configMesh = {
              position: stored.position,
              normal: stored.normal,
              triangles: stored.triangles,
              tableRanges: stored.tableRanges,
              brepFaces: [],
              color: null,
              opacity: 1,
              shininess: 0.5
            };
          }
        }
      }

      // 2. Q7: Consult sibling/embedded .SLDPRT ONLY for appearance injection when FaceTessellations exists;
      //    only fall back to sibling geometry when FaceTessellations is absent.
      const partData = await resolvePartData(child, a.swName || '');
      let rawMesh = null;
      if (configMesh) {
        injectAppearanceOntoConfigMesh(configMesh, partData);
        rawMesh = configMesh;
      } else if (partData && partData.mesh && partData.mesh.triangles > 0) {
        rawMesh = partData.mesh;
      }

      if (!rawMesh || rawMesh.triangles === 0) {
        if (isHidden) {
          parentTreeNode.children.push({ name: meshName, isHidden: true, meshes: [], children: [] });
        }
        continue;
      }

      const transformed = transformRawMesh(rawMesh, world, isMirrored);

      // Resolve assembly-level component override: full context chain path first, then leaf component name
      let asmCompVp = null;
      let asmCompColor = null;
      if (asmAppearance) {
        const normPath = normalizeChainPath(fullPath);
        asmCompVp =
          (normPath && asmAppearance.componentVisualPropsByPath.get(normPath)) ||
          asmAppearance.componentVisualPropsByName.get(meshName) ||
          asmAppearance.componentVisualPropsByName.get(meshName.toLowerCase()) ||
          null;
        asmCompColor =
          (normPath && asmAppearance.componentColorsByPath.get(normPath)) ||
          asmAppearance.componentColorsByName.get(meshName) ||
          asmAppearance.componentColorsByName.get(meshName.toLowerCase()) ||
          null;
      }

      const extractedColor = rawMesh.color || (partData ? partData.color : null);
      const partColor = asmCompColor || extractedColor || asmDocColor || DEFAULT_COLOR.slice();
      const meshBrepFaces = asmCompColor ? [] : transformed.brepFaces;
      const opacity = (asmCompVp && asmCompVp.opacity < 0.999)
        ? asmCompVp.opacity
        : (typeof transformed.opacity === 'number' ? transformed.opacity : 1);
      const shininess = (asmCompVp && typeof asmCompVp.shininess === 'number')
        ? asmCompVp.shininess
        : (typeof transformed.shininess === 'number' ? transformed.shininess : 0.5);

      const meshIdx = placedMeshes.length;
      const meshObj = buildMeshObject(meshName, transformed.position, transformed.normal, partColor, meshBrepFaces, {
        isHidden,
        assemblyPath: fullPath,
        opacity,
        shininess,
        hasOriginalColor: Boolean(asmCompColor || extractedColor || asmDocColor)
      });
      meshObj.id = meshIdx;
      placedMeshes.push(meshObj);
      parentTreeNode.meshes.push(meshIdx);
    }
  }

  await walk(rootModel, '', IDENTITY_MATRIX, 0, rootTreeNode, false);
  return { meshes: placedMeshes, assemblyTree: rootTreeNode };
}

/**
 * Main entry point: parses `.SLDPRT` or `.SLDASM` buffer into QuickLook CAD tessellation schema.
 * @param {ArrayBuffer|ArrayBufferView} buffer
 * @param {string} [fileName]
 * @param {Function} [siblingResolver]
 */
export async function parse(buffer, fileName, siblingResolver) {
  const tStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  const bytes = toUint8Array(buffer);
  const blocks = readBlocks(bytes);
  const format = detectFormat(fileName, blocks);
  const docAppearance = extractVisualStates(blocks);
  const docColor = (docAppearance && docAppearance.baseColor) || extractLegacyFallbackColor(blocks);
  const docVp = docAppearance ? docAppearance.baseVisualProps : null;

  /** @type {any[]} */
  let meshes = [];
  let assemblyTree = null;
  if (format === 'SLDASM') {
    const asmResult = await parseAssembly(blocks, fileName, siblingResolver);
    meshes = asmResult.meshes;
    assemblyTree = asmResult.assemblyTree;
  }

  if (meshes.length === 0) {
    const rawMeshes = extractRawMeshesFromBlocks(blocks);
    const baseName = baseFileName(fileName) || 'SolidBody';
    for (let b = 0; b < rawMeshes.length; b++) {
      const rm = /** @type {any} */ (rawMeshes[b]);
      if (!rm || rm.triangles === 0) continue;
      const bodyName = rawMeshes.length === 1 ? baseName : `${baseName}_Body_${b + 1}`;
      const bodyColor = rm.color || docColor;
      const opacity = typeof rm.opacity === 'number' ? rm.opacity : (docVp ? docVp.opacity : 1);
      const shininess = typeof rm.shininess === 'number' ? rm.shininess : (docVp ? docVp.shininess : 0.5);
      const partMesh = buildMeshObject(bodyName, rm.position, rm.normal, bodyColor, rm.brepFaces, {
        opacity,
        shininess,
        hasOriginalColor: Boolean(bodyColor)
      });
      partMesh.id = meshes.length;
      meshes.push(partMesh);
    }
  }

  let totalTriangles = 0;
  let totalArea = 0;
  let totalVol = 0;
  let allWatertight = meshes.length > 0;
  let allManifold = true;

  for (let i = 0; i < meshes.length; i++) {
    totalTriangles += meshes[i].triangles;
    totalArea += meshes[i].surfaceAreaMm2;
    totalVol += meshes[i].volumeMm3;
    if (!meshes[i].isWatertight) allWatertight = false;
    if (!meshes[i].isManifold) allManifold = false;
  }

  const previewPngDataUrl = (totalTriangles === 0) ? extractPreviewPngDataUrl(blocks) : null;

  let treeXml = null;
  const treeBlock = findBlock(blocks, 'swXmlContents/COMPINSTANCETREE');
  if (treeBlock) {
    try {
      treeXml = parseXml(decodeStreamText(treeBlock.inflate()));
    } catch {
      treeXml = null;
    }
  }
  const swMetadata = extractSolidWorksProperties(blocks);
  const featureTree = extractSolidWorksFeatureTree(blocks, format, treeXml);
  if (swMetadata && featureTree && Array.isArray(featureTree.configurations) && featureTree.configurations.length > 0) {
    const existingNames = new Set(
      swMetadata.configurations.map((c) => String(c.name || '').toLowerCase())
    );
    for (let ci = 0; ci < featureTree.configurations.length; ci++) {
      const fc = featureTree.configurations[ci];
      if (!fc || !fc.name) continue;
      const key = fc.name.toLowerCase();
      if (!existingNames.has(key)) {
        existingNames.add(key);
        swMetadata.configurations.push({ name: fc.name, isActive: Boolean(fc.isActive) });
      } else if (fc.isActive) {
        const match = swMetadata.configurations.find((c) => String(c.name || '').toLowerCase() === key);
        if (match) match.isActive = true;
      }
    }
  }

  const tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

  return {
    format,
    fileName: fileName || ('model.' + format.toLowerCase()),
    bufferSize: bytes.byteLength,
    elapsedMs: Math.round(tEnd - tStart),
    meshCount: meshes.length,
    partCount: meshes.length,
    isMultiBody: meshes.length > 1,
    meshes,
    assemblyTree,
    totalTriangles,
    surfaceAreaMm2: totalArea,
    areaMm2: totalArea,
    volumeMm3: totalVol,
    isWatertight: allWatertight,
    isManifold: allManifold,
    topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
    previewPngDataUrl,
    swMetadata,
    featureTree
  };
}

export const SolidWorksLoader = {
  parse,
  readBlocks,
  readBlocks2015,
  readBlocksOle2,
  readTables,
  meshFromTables,
  readDirectory,
  parseXml,
  decodeStreamText,
  decodeXmlEntities,
  parseVisualStates,
  extractAppearanceColor,
  extractPerFaceAppearances,
  extractRawMeshesFromBlocks,
  transformRawMesh,
  mergeAnalyticAndPaintedFaces,
  extractSolidWorksProperties,
  extractSolidWorksFeatureTree,
  crc32
};

export default SolidWorksLoader;
