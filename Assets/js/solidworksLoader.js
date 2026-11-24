/**
 * Clean-Room MIT SolidWorks (.SLDPRT / .SLDASM) Parser (v3.1)
 *
 * Supports:
 * 1. Modern SolidWorks 2015+ flat container (marker 14 00 06 00 08 00, CRC-32 validation,
 *    nibble-swapped member names, raw DEFLATE / zlib via fflate, cache-cell grid skipping).
 * 2. Legacy SolidWorks <=2014 OLE2 / MS-CFB compound file fallback (v3 & v4 bounds/sizeHigh) + __ZLB zlib inflate.
 * 3. Saved tessellation decoding from Contents/DisplayLists and FaceTessellations/*:
 *    6-descriptor strip tables with single-pass post-degenerate triangle range tracking.
 * 4. .SLDASM assembly reconstruction from swXmlContents/COMPINSTANCETREE (preserving hidden
 *    components and nested assemblyTree) + FaceTessellations/Directory + virtual/sibling parts.
 * 5. Stateful MFC CArchive VisualStates decoder (part base color, feature overrides, per-face
 *    SurfIdRep_c / faceId overrides, and assembly component overrides) bound via forward
 *    DisplayLists scanning, with ASCII/text fallback for non-MFC streams.
 * 6. PreviewPNG fallback when 0 triangles exist.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var fflateLib = (typeof fflate !== 'undefined') ? fflate : require('./vendor/fflate.min.js');
    module.exports = factory(fflateLib);
  } else {
    root.SolidWorksLoader = factory(root.fflate);
  }
}(typeof self !== 'undefined' ? self : this, function (fflate) {
  'use strict';

  var SW_SIGNATURE = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
  var OLE2_MAGIC = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
  var PNG_MAGIC = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  var STRING_MARKER = [0xFF, 0xFE, 0xFF];
  var BLOCK_HEADER_SIZE = 26;
  var MAX_BLOCK_NAME = 1024;
  var METRE_TO_MM = 1000.0;
  var DEFAULT_COLOR = [0.722, 0.753, 0.800];
  var IDENTITY_MATRIX = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ];

  // Precomputed IEEE 802.3 CRC-32 table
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

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function nextPowerOfTwo(v) {
    var p = 1;
    while (p < v && p < 0x40000000) p <<= 1;
    return p;
  }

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

  function matchesBytesAt(bytes, offset, pattern) {
    if (offset < 0 || offset + pattern.length > bytes.length) return false;
    for (var i = 0; i < pattern.length; i++) {
      if (bytes[offset + i] !== pattern[i]) return false;
    }
    return true;
  }

  function findBytes(bytes, pattern, fromIndex) {
    var start = fromIndex || 0;
    var pLen = pattern.length;
    var limit = bytes.length - pLen;
    var first = pattern[0];
    for (var i = start; i <= limit; i++) {
      if (bytes[i] !== first) continue;
      var ok = true;
      for (var j = 1; j < pLen; j++) {
        if (bytes[i + j] !== pattern[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function readU32LE(bytes, offset) {
    return (
      bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) >>> 0;
  }

  function readI32LE(bytes, offset) {
    return (
      bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)
    ) | 0;
  }

  function readU16LE(bytes, offset) {
    return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
  }

  function readF32LE(dv, offset) {
    return dv.getFloat32(offset, true);
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    if (fflate && typeof fflate.strFromU8 === 'function') {
      return fflate.strFromU8(bytes);
    }
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  function decodeUtf16LE(bytes, start, byteLen) {
    var end = Math.min(bytes.length, start + byteLen);
    var s = '';
    for (var i = start; i + 1 < end; i += 2) {
      s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
    }
    return s;
  }

  /**
   * Auto-detect UTF-16LE vs UTF-8 text streams (handles BOMs and null-interleaved UTF-16LE).
   */
  function decodeStreamText(bytes) {
    if (!bytes || bytes.length === 0) return '';
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return decodeUtf16LE(bytes, 2, bytes.length - 2);
    }
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return decodeUtf8(bytes.subarray(3));
    }
    var sampleLen = Math.min(bytes.length, 512);
    var evenNonZero = 0;
    var oddZero = 0;
    var pairs = Math.floor(sampleLen / 2);
    for (var i = 0; i < pairs; i++) {
      if (bytes[i * 2] >= 0x20 && bytes[i * 2] <= 0x7E) evenNonZero++;
      if (bytes[i * 2 + 1] === 0x00) oddZero++;
    }
    if (pairs >= 4 && oddZero / pairs > 0.45 && evenNonZero / pairs > 0.3) {
      return decodeUtf16LE(bytes, 0, bytes.length);
    }
    return decodeUtf8(bytes);
  }

  function uint8ToBase64(bytes) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    var out = '';
    var len = bytes.length;
    for (var i = 0; i < len; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < len ? bytes[i + 1] : 0;
      var b2 = i + 2 < len ? bytes[i + 2] : 0;
      var triple = (b0 << 16) | (b1 << 8) | b2;
      out += chars[(triple >> 18) & 63];
      out += chars[(triple >> 12) & 63];
      out += i + 1 < len ? chars[(triple >> 6) & 63] : '=';
      out += i + 2 < len ? chars[triple & 63] : '=';
    }
    return out;
  }

  function inflateBlockPayload(raw, expectedSize, expectedCrc) {
    if (!raw || raw.length === 0) return new Uint8Array(0);
    if (!fflate) {
      throw new Error('SolidWorksLoader: fflate library is required for decompression');
    }

    var out = null;
    try {
      out = fflate.inflateSync(raw);
    } catch (e1) {
      try {
        out = fflate.unzlibSync(raw);
      } catch (e2) {
        if (expectedSize === raw.length) {
          out = raw;
        } else {
          throw e1;
        }
      }
    }

    if (expectedCrc && expectedSize > 0 && out.length === expectedSize) {
      var actualCrc = crc32(out);
      if (actualCrc !== expectedCrc) {
        throw new Error('SolidWorksLoader: CRC-32 mismatch in container block');
      }
    }
    return out;
  }

  /**
   * Read named blocks from a modern SolidWorks 2015+ container.
   * Advances cursor past each valid block payload (`dataOffset + compressed`) to avoid false hits.
   */
  function readBlocks2015(bytes) {
    var blocks = [];
    var pos = 8;
    var n = bytes.length;

    while (pos < n) {
      var at = findBytes(bytes, SW_SIGNATURE, pos);
      if (at < 0) break;
      if (at + BLOCK_HEADER_SIZE > n) break;

      var typeId = readU32LE(bytes, at + 6);
      var checksum = readU32LE(bytes, at + 10);
      var compressed = readU32LE(bytes, at + 14);
      var expanded = readU32LE(bytes, at + 18);
      var nameLen = readU32LE(bytes, at + 22);

      // Skip cache-cell section-index grid entries (2L, L/2, L)
      if (checksum === expanded * 2 && compressed === (expanded >>> 1)) {
        pos = at + 1;
        continue;
      }
      if (!compressed || nameLen < 1 || nameLen > MAX_BLOCK_NAME) {
        pos = at + 1;
        continue;
      }
      var dataOffset = at + BLOCK_HEADER_SIZE + nameLen;
      if (dataOffset + compressed > n) {
        pos = at + 1;
        continue;
      }

      // Unswap nibbles in the block name
      var printable = true;
      var name = '';
      for (var i = 0; i < nameLen; i++) {
        var b = bytes[at + BLOCK_HEADER_SIZE + i];
        var ch = ((b & 0x0F) << 4) | ((b & 0xF0) >> 4);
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
        name: name,
        offset: at,
        dataOffset: dataOffset,
        compressed: compressed,
        expanded: expanded,
        typeId: typeId,
        crc: checksum,
        _cached: null,
        inflate: (function (start, len, exp, crc) {
          return function () {
            if (this._cached) return this._cached;
            var raw = bytes.subarray(start, start + len);
            this._cached = inflateBlockPayload(raw, exp, crc);
            return this._cached;
          };
        })(dataOffset, compressed, expanded, checksum)
      });

      // Jump past valid block payload instead of scanning inside compressed data
      pos = dataOffset + compressed;
    }

    return blocks;
  }

  /**
   * Pure-JS OLE2 (MS-CFB v3/v4) reader for pre-2015 SolidWorks files.
   * Validates sectorShift/miniSectorShift bounds and supports v4 64-bit stream sizes (sizeHigh).
   */
  function readBlocksOle2(bytes) {
    if (bytes.length < 512 || !matchesBytesAt(bytes, 0, OLE2_MAGIC)) {
      return [];
    }

    var majorVersion = readU16LE(bytes, 0x1A);
    var sectorShift = readU16LE(bytes, 0x1E);
    var miniSectorShift = readU16LE(bytes, 0x20);

    // MS-CFB bounds validation: v3 uses 9 (512B), v4 uses 12 (4096B); reject shifts outside [7..16]
    if (sectorShift < 7 || sectorShift > 16) {
      return [];
    }
    if (miniSectorShift < 4 || miniSectorShift > sectorShift) {
      return [];
    }

    var sectorSize = 1 << sectorShift;
    var miniSectorSize = 1 << miniSectorShift;
    if (bytes.length < sectorSize) {
      return [];
    }

    var totalFatSectors = readU32LE(bytes, 0x2C);
    var firstDirSector = readU32LE(bytes, 0x30);
    var miniStreamCutoff = readU32LE(bytes, 0x38);
    var firstMiniFatSector = readU32LE(bytes, 0x3C);
    var numMiniFatSectors = readU32LE(bytes, 0x40);
    var firstDifatSector = readU32LE(bytes, 0x44);
    var numDifatSectors = readU32LE(bytes, 0x48);

    var maxPossibleSectors = Math.ceil(bytes.length / sectorSize) + 1;
    if (totalFatSectors > maxPossibleSectors) {
      totalFatSectors = maxPossibleSectors;
    }

    var ENDOFCHAIN = 0xFFFFFFFE;
    var FREESECT = 0xFFFFFFFF;
    var MAXREGSECT = 0xFFFFFFFA;

    function sectorOffset(sect) {
      return (sect + 1) * sectorSize;
    }

    // Collect DIFAT entries (first 109 in header at 0x4C, then chained DIFAT sectors)
    var fatSectorIds = [];
    for (var i = 0; i < 109 && fatSectorIds.length < totalFatSectors; i++) {
      var sid = readU32LE(bytes, 0x4C + i * 4);
      if (sid <= MAXREGSECT) fatSectorIds.push(sid);
    }
    var difatSect = firstDifatSector;
    var difatCount = 0;
    var maxDifat = Math.min(numDifatSectors, maxPossibleSectors);
    while (difatSect <= MAXREGSECT && difatCount < maxDifat && fatSectorIds.length < totalFatSectors) {
      var off = sectorOffset(difatSect);
      if (off + sectorSize > bytes.length) break;
      var entriesPerDifat = (sectorSize / 4) - 1;
      for (var j = 0; j < entriesPerDifat && fatSectorIds.length < totalFatSectors; j++) {
        var fsid = readU32LE(bytes, off + j * 4);
        if (fsid <= MAXREGSECT) fatSectorIds.push(fsid);
      }
      difatSect = readU32LE(bytes, off + entriesPerDifat * 4);
      difatCount++;
    }

    // Build FAT table
    var fatEntriesPerSector = sectorSize / 4;
    var fat = new Uint32Array(fatSectorIds.length * fatEntriesPerSector);
    for (var fsIdx = 0; fsIdx < fatSectorIds.length; fsIdx++) {
      var fOff = sectorOffset(fatSectorIds[fsIdx]);
      if (fOff + sectorSize > bytes.length) break;
      for (var k = 0; k < fatEntriesPerSector; k++) {
        fat[fsIdx * fatEntriesPerSector + k] = readU32LE(bytes, fOff + k * 4);
      }
    }

    function readChain(startSector, maxBytes) {
      var chunks = [];
      var total = 0;
      var cur = startSector;
      var visited = 0;
      var maxSectors = Math.ceil(bytes.length / sectorSize) + 16;
      while (cur <= MAXREGSECT && visited < maxSectors) {
        var sOff = sectorOffset(cur);
        if (sOff < 0 || sOff >= bytes.length) break;
        var take = Math.min(sectorSize, bytes.length - sOff);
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
      var out = new Uint8Array(total);
      var pos = 0;
      for (var c = 0; c < chunks.length; c++) {
        out.set(chunks[c], pos);
        pos += chunks[c].length;
      }
      return out;
    }

    // Read Directory stream
    var dirBytes = readChain(firstDirSector);
    var numDirEntries = Math.floor(dirBytes.length / 128);
    var dirEntries = [];
    for (var d = 0; d < numDirEntries; d++) {
      var base = d * 128;
      var nameByteLen = readU16LE(dirBytes, base + 0x40);
      var objType = dirBytes[base + 0x42];
      var leftSibling = readU32LE(dirBytes, base + 0x44);
      var rightSibling = readU32LE(dirBytes, base + 0x48);
      var child = readU32LE(dirBytes, base + 0x4C);
      var startSect = readU32LE(dirBytes, base + 0x74);
      var sizeLow = readU32LE(dirBytes, base + 0x78);
      var sizeHigh = (majorVersion >= 4) ? readU32LE(dirBytes, base + 0x7C) : 0;
      var fullSize = sizeLow + (sizeHigh * 4294967296);
      // Reject corrupt directory sizes exceeding physical file capacity
      if (!Number.isSafeInteger(fullSize) || fullSize > bytes.length) {
        fullSize = Math.min(sizeLow, bytes.length);
      }

      var nameStr = '';
      if (nameByteLen >= 2 && nameByteLen <= 64) {
        nameStr = decodeUtf16LE(dirBytes, base, nameByteLen - 2);
      }
      dirEntries.push({
        id: d,
        name: nameStr,
        objType: objType, // 1=storage, 2=stream, 5=root
        left: leftSibling,
        right: rightSibling,
        child: child,
        startSector: startSect,
        size: fullSize
      });
    }

    if (dirEntries.length === 0) return [];

    // Read MiniFAT and MiniStream if present
    var rootEntry = dirEntries[0];
    var miniStream = (rootEntry.startSector <= MAXREGSECT && rootEntry.size > 0)
      ? readChain(rootEntry.startSector, rootEntry.size)
      : new Uint8Array(0);
    var miniFatBytes = (firstMiniFatSector <= MAXREGSECT && numMiniFatSectors > 0)
      ? readChain(firstMiniFatSector)
      : new Uint8Array(0);
    var miniFat = new Uint32Array(Math.floor(miniFatBytes.length / 4));
    for (var m = 0; m < miniFat.length; m++) {
      miniFat[m] = readU32LE(miniFatBytes, m * 4);
    }

    function readMiniChain(startSector, size) {
      var safeSize = Math.min(size, miniStream.length);
      var out = new Uint8Array(safeSize);
      var pos = 0;
      var cur = startSector;
      var visited = 0;
      var limit = miniFat.length + 16;
      while (cur <= MAXREGSECT && pos < safeSize && visited < limit) {
        var mOff = cur * miniSectorSize;
        if (mOff >= miniStream.length) break;
        var take = Math.min(miniSectorSize, safeSize - pos, miniStream.length - mOff);
        out.set(miniStream.subarray(mOff, mOff + take), pos);
        pos += take;
        cur = cur < miniFat.length ? miniFat[cur] : ENDOFCHAIN;
        visited++;
      }
      return pos === out.length ? out : out.slice(0, pos);
    }

    function decompressOleStream(raw) {
      if (!raw || raw.length === 0) return raw;
      if (raw.length > 6 && raw[0] === 0x5F && raw[1] === 0x5F && raw[2] === 0x5A && raw[3] === 0x4C && raw[4] === 0x42) {
        for (var zOff = 5; zOff < Math.min(raw.length - 2, 32); zOff++) {
          if (raw[zOff] === 0x78 && (raw[zOff + 1] === 0x9C || raw[zOff + 1] === 0xDA || raw[zOff + 1] === 0x01 || raw[zOff + 1] === 0x5E)) {
            try {
              return fflate.unzlibSync(raw.subarray(zOff));
            } catch (err) {
              // Continue scanning candidate zlib offset
            }
          }
        }
      }
      if (raw.length > 2 && raw[0] === 0x78 && (raw[1] === 0x9C || raw[1] === 0xDA || raw[1] === 0x01 || raw[1] === 0x5E)) {
        try {
          return fflate.unzlibSync(raw);
        } catch (err) {
          return raw;
        }
      }
      return raw;
    }

    var blocks = [];
    var seenNodes = new Set();

    function walkTree(nodeId, prefix) {
      if (nodeId >= dirEntries.length || nodeId === FREESECT || seenNodes.has(nodeId)) return;
      seenNodes.add(nodeId);
      var entry = dirEntries[nodeId];
      if (entry.left < dirEntries.length) walkTree(entry.left, prefix);

      var fullPath = prefix ? (prefix + '/' + entry.name) : entry.name;
      if (entry.objType === 2 && entry.size > 0) {
        blocks.push({
          name: fullPath,
          offset: 0,
          dataOffset: 0,
          compressed: entry.size,
          expanded: entry.size,
          typeId: 0,
          crc: 0,
          _cached: null,
          inflate: (function (e) {
            return function () {
              if (this._cached) return this._cached;
              var raw = (e.size < miniStreamCutoff && miniStream.length > 0)
                ? readMiniChain(e.startSector, e.size)
                : readChain(e.startSector, e.size);
              this._cached = decompressOleStream(raw);
              return this._cached;
            };
          })(entry)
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

  function readBlocks(bytes) {
    if (matchesBytesAt(bytes, 0, OLE2_MAGIC)) {
      return readBlocksOle2(bytes);
    }
    return readBlocks2015(bytes);
  }

  function findBlock(blocks, name) {
    for (var i = 0; i < blocks.length; i++) {
      if (blocks[i].name === name) return blocks[i];
    }
    var lower = name.toLowerCase();
    for (var j = 0; j < blocks.length; j++) {
      if (blocks[j].name.toLowerCase() === lower) return blocks[j];
    }
    return null;
  }

  /**
   * Read 6-descriptor strip tables from DisplayLists or FaceTessellations chunks.
   */
  var TABLE_SIGNATURE = [4, 0, 0, 0, 8, 0, 0, 0, 2, 0, 0, 0];

  function readTableAt(data, at) {
    if (at + 16 > data.length) return null;
    if (!matchesBytesAt(data, at, TABLE_SIGNATURE)) return null;

    var stripCount = readU32LE(data, at + 12);
    if (stripCount === 0 || stripCount > 100000) return null;

    var d1End = at + 16 + stripCount * 4;
    if (d1End + 16 > data.length) return null;

    var strips = new Uint32Array(stripCount);
    var totalVerts = 0;
    for (var i = 0; i < stripCount; i++) {
      var len = readU32LE(data, at + 16 + i * 4);
      if (len > 1000000) return null;
      strips[i] = len;
      totalVerts += len;
    }

    var d2Es = readU32LE(data, d1End);
    var d2Tag = readU32LE(data, d1End + 4);
    var d2St = readU32LE(data, d1End + 8);
    var d2Cnt = readU32LE(data, d1End + 12);
    if (d2Es !== 12 || d2Tag !== 100 || d2St !== 2 || d2Cnt !== totalVerts) return null;

    var posOff = d1End + 16;
    var d2End = posOff + totalVerts * 12;
    if (d2End + 16 > data.length) return null;

    var d3Es = readU32LE(data, d2End);
    var d3Tag = readU32LE(data, d2End + 4);
    var d3St = readU32LE(data, d2End + 8);
    var d3Cnt = readU32LE(data, d2End + 12);
    if (d3Es !== 12 || d3Tag !== 100 || d3St !== 2 || d3Cnt !== totalVerts) return null;

    var normOff = d2End + 16;
    var d3End = normOff + totalVerts * 12;
    if (d3End > data.length) return null;

    var tableEnd = d3End;
    if (tableEnd + 16 <= data.length && matchesBytesAt(data, tableEnd, TABLE_SIGNATURE)) {
      var metaCount = readU32LE(data, tableEnd + 12);
      var d4End = tableEnd + 16 + metaCount * 4;
      if (d4End <= data.length) {
        tableEnd = d4End;
        if (tableEnd + 16 <= data.length && matchesBytesAt(data, tableEnd, TABLE_SIGNATURE)) {
          var s5Count = readU32LE(data, tableEnd + 12);
          var d5End = tableEnd + 16 + s5Count * 4;
          if (d5End <= data.length) {
            tableEnd = d5End;
            if (tableEnd + 16 <= data.length &&
                readU32LE(data, tableEnd) === 1 &&
                readU32LE(data, tableEnd + 4) === 8 &&
                readU32LE(data, tableEnd + 8) === 2) {
              var b6Count = readU32LE(data, tableEnd + 12);
              var d6End = tableEnd + 16 + b6Count;
              if (d6End <= data.length) {
                tableEnd = d6End;
              }
            }
          }
        }
      }
    }

    return {
      start: at,
      end: tableEnd,
      strips: strips,
      totalVerts: totalVerts,
      posOff: posOff,
      normOff: normOff
    };
  }

  function readTables(data, maxTables, startOffset, endOffset) {
    var tables = [];
    var pos = startOffset || 0;
    var limit = (endOffset !== undefined) ? endOffset : data.length;
    var maxT = maxTables || 250000;

    while (pos + 16 <= limit && tables.length < maxT) {
      var at = findBytes(data, TABLE_SIGNATURE, pos);
      if (at < 0 || at >= limit) break;
      var table = readTableAt(data, at);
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
   * Unwind triangle strip tables into flat non-indexed Float32Array positions & normals
   * scaled from metres -> millimetres (x1000).
   * Tracks exact post-degenerate-filter per-table triangle ranges (`tableRanges`) in the same pass
   * and avoids redundant Float32Array copies when no triangles were filtered out.
   */
  function meshFromTables(data, tables) {
    var maxTris = 0;
    for (var t = 0; t < tables.length; t++) {
      var strips = tables[t].strips;
      for (var s = 0; s < strips.length; s++) {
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

    var dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    var posOut = new Float32Array(maxTris * 9);
    var normOut = new Float32Array(maxTris * 9);
    var writeIdx = 0;
    var tableRanges = [];

    for (var ti = 0; ti < tables.length; ti++) {
      var tbl = tables[ti];
      var pOff = tbl.posOff;
      var nOff = tbl.normOff;
      var vBase = 0;
      var triStart = writeIdx / 9;
      var tblArea = 0;

      for (var si = 0; si < tbl.strips.length; si++) {
        var len = tbl.strips[si];
        if (len < 3) {
          vBase += len;
          continue;
        }

        for (var k = 0; k + 2 < len; k++) {
          var i0 = vBase + ((k & 1) === 0 ? k : k + 1);
          var i1 = vBase + ((k & 1) === 0 ? k + 1 : k);
          var i2 = vBase + k + 2;

          var p0x = readF32LE(dv, pOff + i0 * 12) * METRE_TO_MM;
          var p0y = readF32LE(dv, pOff + i0 * 12 + 4) * METRE_TO_MM;
          var p0z = readF32LE(dv, pOff + i0 * 12 + 8) * METRE_TO_MM;

          var p1x = readF32LE(dv, pOff + i1 * 12) * METRE_TO_MM;
          var p1y = readF32LE(dv, pOff + i1 * 12 + 4) * METRE_TO_MM;
          var p1z = readF32LE(dv, pOff + i1 * 12 + 8) * METRE_TO_MM;

          var p2x = readF32LE(dv, pOff + i2 * 12) * METRE_TO_MM;
          var p2y = readF32LE(dv, pOff + i2 * 12 + 4) * METRE_TO_MM;
          var p2z = readF32LE(dv, pOff + i2 * 12 + 8) * METRE_TO_MM;

          if (!Number.isFinite(p0x) || !Number.isFinite(p0y) || !Number.isFinite(p0z) ||
              !Number.isFinite(p1x) || !Number.isFinite(p1y) || !Number.isFinite(p1z) ||
              !Number.isFinite(p2x) || !Number.isFinite(p2y) || !Number.isFinite(p2z)) {
            continue;
          }

          var ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
          var vx = p2x - p0x, vy = p2y - p0y, vz = p2z - p0z;
          var cx = uy * vz - uz * vy;
          var cy = uz * vx - ux * vz;
          var cz = ux * vy - uy * vx;
          var area2 = Math.hypot(cx, cy, cz);
          if (area2 < 1e-9) {
            continue;
          }

          var n0x = readF32LE(dv, nOff + i0 * 12);
          var n0y = readF32LE(dv, nOff + i0 * 12 + 4);
          var n0z = readF32LE(dv, nOff + i0 * 12 + 8);
          var n1x = readF32LE(dv, nOff + i1 * 12);
          var n1y = readF32LE(dv, nOff + i1 * 12 + 4);
          var n1z = readF32LE(dv, nOff + i1 * 12 + 8);
          var n2x = readF32LE(dv, nOff + i2 * 12);
          var n2y = readF32LE(dv, nOff + i2 * 12 + 4);
          var n2z = readF32LE(dv, nOff + i2 * 12 + 8);

          var fx = cx / area2, fy = cy / area2, fz = cz / area2;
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

      var triEndExclusive = writeIdx / 9;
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

    // Avoid redundant Float32Array copy when writeIdx === posOut.length; slice to exact size otherwise
    var finalPos = writeIdx === posOut.length ? posOut : posOut.slice(0, writeIdx);
    var finalNorm = writeIdx === normOut.length ? normOut : normOut.slice(0, writeIdx);

    return {
      position: finalPos,
      normal: finalNorm,
      triangles: writeIdx / 9,
      tableRanges: tableRanges
    };
  }

  var MO_VISUAL_PROPS_MARKER = [
    0x6D, 0x6F, 0x56, 0x69, 0x73, 0x75, 0x61, 0x6C, 0x50, 0x72,
    0x6F, 0x70, 0x65, 0x72, 0x74, 0x69, 0x65, 0x73, 0x5F, 0x63
  ]; // 'moVisualProperties_c' (20 ASCII bytes)

  /**
   * Stateful MFC CArchive parser for SolidWorks `ThirdPtyStore/VisualStates` streams.
   * Dynamically reads `docVersion` from offset 0, tracks 1-based `nextId` class/object
   * allocation tables, resolves back-references (shared attributes/colors), handles NULL
   * attribute pointers cleanly, and decodes part base color (`moCompHolder_c`), feature
   * overrides (`moCompFeature_c`), per-face overrides (`moCompFace_c` + recursive
   * `SurfIdRep_c`), and assembly component overrides (`moContextChainComponent_c`).
   *
   * Returns null if `bytes` is not a valid `visStateKeyData_c` MFC CArchive stream.
   */
  function parseVisualStates(bytes) {
    if (!bytes || bytes.length < 20) return null;
    var docVersion = readU32LE(bytes, 0);
    var headerZero = readU32LE(bytes, 4);
    if (docVersion === 0 || headerZero !== 0) return null;

    var docVerBytes = [
      docVersion & 0xFF,
      (docVersion >>> 8) & 0xFF,
      (docVersion >>> 16) & 0xFF,
      (docVersion >>> 24) & 0xFF
    ];

    var len = bytes.length;
    var pos = 8;
    var nextId = 1;
    var classById = new Map();
    var objById = new Map();
    var aborted = false;

    function readTag() {
      if (pos + 2 > len) {
        aborted = true;
        return { kind: 'eof' };
      }
      var tag = readU16LE(bytes, pos);
      pos += 2;
      if (tag === 0x0000) {
        return { kind: 'null' };
      }
      if (tag === 0xFFFF) {
        if (pos + 4 > len) {
          aborted = true;
          return { kind: 'eof' };
        }
        var schema = readU16LE(bytes, pos);
        pos += 2;
        var nameLen = readU16LE(bytes, pos);
        pos += 2;
        if (nameLen === 0 || nameLen > 256 || pos + nameLen > len) {
          aborted = true;
          return { kind: 'eof' };
        }
        var cls = '';
        for (var i = 0; i < nameLen; i++) {
          cls += String.fromCharCode(bytes[pos + i]);
        }
        pos += nameLen;
        var classId = nextId++;
        var objId = nextId++;
        classById.set(classId, cls);
        return { kind: 'new', className: cls, classId: classId, objId: objId, schema: schema };
      }
      if ((tag & 0x8000) !== 0) {
        var existingClassId = tag & 0x7FFF;
        var existingName = classById.get(existingClassId);
        if (!existingName) {
          aborted = true;
          return { kind: 'error' };
        }
        var newObjId = nextId++;
        return { kind: 'new', className: existingName, classId: existingClassId, objId: newObjId };
      }
      return { kind: 'ref', objId: tag, obj: objById.get(tag) || null };
    }

    function readMfcString() {
      if (pos + 4 > len) {
        aborted = true;
        return null;
      }
      if (bytes[pos] !== 0xFF || bytes[pos + 1] !== 0xFE || bytes[pos + 2] !== 0xFF) {
        aborted = true;
        return null;
      }
      pos += 3;
      var charLen = bytes[pos++];
      if (charLen === 0xFF) {
        if (pos + 2 > len) {
          aborted = true;
          return null;
        }
        charLen = readU16LE(bytes, pos);
        pos += 2;
        if (charLen === 0xFFFF) {
          if (pos + 4 > len) {
            aborted = true;
            return null;
          }
          charLen = readU32LE(bytes, pos);
          pos += 4;
        }
      }
      if (charLen > 16384 || pos + charLen * 2 > len) {
        aborted = true;
        return null;
      }
      var str = decodeUtf16LE(bytes, pos, charLen * 2);
      pos += charLen * 2;
      return str;
    }

    function scanToDocVersion() {
      var found = findBytes(bytes, docVerBytes, pos);
      if (found < 0) {
        aborted = true;
        return false;
      }
      pos = found;
      return true;
    }

    function scanToMfcStringMarker() {
      var found = findBytes(bytes, STRING_MARKER, pos);
      if (found < 0) {
        aborted = true;
        return false;
      }
      pos = found;
      return true;
    }

    function readCStringHandle() {
      var t = readTag();
      if (t.kind === 'null') return '';
      if (t.kind === 'ref') return (t.obj && typeof t.obj.value === 'string') ? t.obj.value : '';
      if (t.kind !== 'new') return null;
      var s = readMfcString();
      if (aborted) return null;
      objById.set(t.objId, { className: t.className, value: s });
      return s;
    }

    function readExtObject(postStringSkip) {
      var t = readTag();
      if (t.kind === 'null') return null;
      if (t.kind === 'ref') return t.obj;
      if (t.kind !== 'new') return null;
      readCStringHandle();
      if (aborted) return null;
      readCStringHandle();
      if (aborted) return null;
      if (pos + 7 > len) {
        aborted = true;
        return null;
      }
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
      if (pos + postStringSkip > len) {
        aborted = true;
        return null;
      }
      pos += postStringSkip;
      var obj = { className: t.className };
      objById.set(t.objId, obj);
      return obj;
    }

    function readSurfIdRep(depth) {
      if (depth > 16) {
        aborted = true;
        return null;
      }
      var t = readTag();
      if (t.kind === 'null') return null;
      if (t.kind === 'ref') return (t.obj && t.obj.surfKey) ? t.obj.surfKey : null;
      if (t.kind !== 'new') return null;

      var cls = t.className;
      if (pos + 2 > len) {
        aborted = true;
        return null;
      }
      pos += 2; // 2 zero bytes

      var fr = readTag();
      if (aborted) return null;
      if (fr.kind === 'new') {
        readExtObject(16);
        if (aborted) return null;
        objById.set(fr.objId, { className: fr.className });
      }

      if (pos + 8 > len) {
        aborted = true;
        return null;
      }
      var featId = readU32LE(bytes, pos);
      pos += 8; // u32 featId + u32 stamp

      var surfKey = null;
      if (cls === 'moFromSktEntSurfIdRep_c') {
        if (pos + 4 > len) { aborted = true; return null; }
        var entId = readI32LE(bytes, pos);
        pos += 4;
        surfKey = cls + ',' + featId + ',' + entId;
      } else if (cls === 'moEndFaceSurfIdRep_c' || cls === 'moFromSktEnt2IntSurfIdRep_c') {
        if (pos + 8 > len) { aborted = true; return null; }
        var a2 = readI32LE(bytes, pos);
        var b2 = readI32LE(bytes, pos + 4);
        pos += 8;
        surfKey = cls + ',' + featId + ',' + a2 + ',' + b2;
      } else if (cls === 'moShellSurfIdRep_c') {
        var inner = readSurfIdRep(depth + 1);
        if (aborted) return null;
        surfKey = cls + ',' + featId + ',<' + (inner || '') + '>';
      } else if (cls === 'moFromSktEnt3IntSurfIdRep_c') {
        if (pos + 12 > len) { aborted = true; return null; }
        var a3 = readI32LE(bytes, pos);
        var b3 = readI32LE(bytes, pos + 4);
        var c3 = readI32LE(bytes, pos + 8);
        pos += 12;
        surfKey = cls + ',' + featId + ',' + a3 + ',' + b3 + ',' + c3;
      } else if (cls === 'moFromSktEnt4IntSurfIdRep_c') {
        if (pos + 16 > len) { aborted = true; return null; }
        var a4 = readI32LE(bytes, pos);
        var b4 = readI32LE(bytes, pos + 4);
        var c4 = readI32LE(bytes, pos + 8);
        var d4 = readI32LE(bytes, pos + 12);
        pos += 16;
        surfKey = cls + ',' + featId + ',' + a4 + ',' + b4 + ',' + c4 + ',' + d4;
      } else {
        aborted = true;
        return null;
      }

      objById.set(t.objId, { className: cls, surfKey: surfKey, featId: featId });
      return surfKey;
    }

    function readVisualProperties() {
      var t = readTag();
      if (t.kind === 'null') return null;
      if (t.kind === 'ref') return (t.obj && t.obj.color) ? t.obj.color : null;
      if (t.kind !== 'new') return null;

      if (pos + 4 > len) {
        aborted = true;
        return null;
      }
      var rByte = bytes[pos];
      var gByte = bytes[pos + 1];
      var bByte = bytes[pos + 2];
      var aByte = bytes[pos + 3];
      var color = (aByte === 0) ? [rByte / 255, gByte / 255, bByte / 255] : null;

      // moVisualProperties_c ends at FF FF FF FF followed by 12 zero bytes
      var endPos = -1;
      for (var i = pos + 4; i + 16 <= len; i++) {
        if (bytes[i] === 0xFF && bytes[i + 1] === 0xFF && bytes[i + 2] === 0xFF && bytes[i + 3] === 0xFF) {
          var allZero = true;
          for (var z = 4; z < 16; z++) {
            if (bytes[i + z] !== 0) {
              allZero = false;
              break;
            }
          }
          if (allZero) {
            endPos = i + 16;
            break;
          }
        }
      }
      if (endPos < 0) {
        aborted = true;
        return null;
      }
      pos = endPos;
      objById.set(t.objId, { className: t.className, color: color });
      return color;
    }

    function readAttributes() {
      if (pos + 12 > len) {
        aborted = true;
        return null;
      }
      // u32(1), u32(1), u32 attrCount
      var attrCount = readU32LE(bytes, pos + 8);
      pos += 12;
      if (attrCount > 1024) {
        aborted = true;
        return null;
      }

      var resolvedColor = null;
      for (var i = 0; i < attrCount && !aborted; i++) {
        var t = readTag();
        if (t.kind === 'null') continue;
        if (t.kind === 'ref') {
          if (t.obj && t.obj.color && !resolvedColor) {
            resolvedColor = t.obj.color;
          }
          continue;
        }
        if (t.kind !== 'new') {
          aborted = true;
          break;
        }

        if (t.className === 'visStateVisualPropertiesAttribute_c') {
          if (pos + 4 > len) {
            aborted = true;
            break;
          }
          pos += 4; // u32(1)
          var vpColor = readVisualProperties();
          if (aborted) break;
          objById.set(t.objId, { className: t.className, color: vpColor });
          if (vpColor && !resolvedColor) {
            resolvedColor = vpColor;
          }
        } else if (t.className === 'visStateVisualStateAttribute_c') {
          if (pos + 20 > len) {
            aborted = true;
            break;
          }
          pos += 20; // 5 x u32
          objById.set(t.objId, { className: t.className });
        } else if (t.className === 'visStateDisplayStateAttribute_c') {
          if (pos + 4 > len) {
            aborted = true;
            break;
          }
          pos += 4;
          readMfcString();
          if (aborted || pos + 4 > len) {
            aborted = true;
            break;
          }
          pos += 4;
          objById.set(t.objId, { className: t.className });
        } else {
          aborted = true;
          break;
        }
      }
      return resolvedColor;
    }

    // Root object at @8 must be visStateKeyData_c
    var root = readTag();
    if (aborted || root.kind !== 'new' || root.className !== 'visStateKeyData_c') {
      return null;
    }
    objById.set(root.objId, { className: root.className });

    if (pos + 32 > len) return null;
    pos += 32;

    var displayStateName = readMfcString();
    if (aborted || displayStateName === null) return null;

    // 12 zero bytes precede section1Count (assembly context-chain overrides, 0 in .SLDPRT)
    // followed immediately by section2Count (part/doc entries: holder, features, faces).
    if (pos + 16 > len) return null;
    pos += 12;

    var result = {
      parsed: true,
      docVersion: docVersion,
      displayStateName: displayStateName,
      baseColor: null,
      componentColorsByName: new Map(),
      featureColorsById: new Map(),
      faceColorsById: new Map(),
      faceColorsBySurfKey: new Map()
    };

    function parseSection(entryCount) {
      if (entryCount > 100000) {
        aborted = true;
        return;
      }
      for (var e = 0; e < entryCount && !aborted; e++) {
        var t = readTag();
        if (aborted || t.kind === 'eof' || t.kind === 'error') break;
        if (t.kind === 'null' || t.kind === 'ref') continue;

        var cls = t.className;
        if (cls === 'moCompHolder_c') {
          var holderUnit = readTag();
          if (aborted) break;
          if (holderUnit.kind === 'new') {
            objById.set(holderUnit.objId, { className: holderUnit.className });
          }
          if (!scanToDocVersion() || pos + 4 > len) {
            aborted = true;
            break;
          }
          pos += 4;
          var baseCol = readAttributes();
          if (baseCol) {
            result.baseColor = baseCol;
          }
          objById.set(t.objId, { className: cls });
        } else if (cls === 'moCompFeature_c') {
          var featUnit = readTag();
          if (aborted) break;
          if (featUnit.kind === 'new') {
            objById.set(featUnit.objId, { className: featUnit.className });
          }
          if (!scanToDocVersion() || pos + 12 > len) {
            aborted = true;
            break;
          }
          var featId = readU32LE(bytes, pos + 4);
          pos += 12; // docVer + featId + stamp
          var featCol = readAttributes();
          if (featCol) {
            result.featureColorsById.set(featId, featCol);
          }
          objById.set(t.objId, { className: cls });
        } else if (cls === 'moCompFace_c') {
          var faceUnit = readTag();
          if (aborted) break;
          if (faceUnit.kind === 'new') {
            objById.set(faceUnit.objId, { className: faceUnit.className });
          }
          if (!scanToDocVersion() || pos + 5 > len) {
            aborted = true;
            break;
          }
          pos += 5; // docVer + 1 zero byte

          var faceRef = readTag();
          if (aborted) break;
          var faceId = 0;
          var surfKey = null;
          if (faceRef.kind === 'new') {
            if (pos + 38 > len) {
              aborted = true;
              break;
            }
            faceId = readU32LE(bytes, pos + 16);
            pos += 38;
            surfKey = readSurfIdRep(0);
            if (aborted) break;
            var nbrCount = 0;
            while (pos + 2 <= len && nbrCount < 256) {
              if (readU16LE(bytes, pos) === 0x0000) {
                pos += 2;
                break;
              }
              var prevPos = pos;
              readSurfIdRep(0);
              if (aborted || pos <= prevPos) {
                aborted = true;
                break;
              }
              nbrCount++;
            }
            if (aborted) break;
            objById.set(faceRef.objId, { className: faceRef.className, faceId: faceId, surfKey: surfKey });
          } else if (faceRef.kind === 'ref' && faceRef.obj) {
            faceId = faceRef.obj.faceId || 0;
            surfKey = faceRef.obj.surfKey || null;
          }

          if (!scanToDocVersion() || pos + 14 > len) {
            aborted = true;
            break;
          }
          pos += 14; // docVer + 10 zero bytes
          var faceCol = readAttributes();
          if (faceCol) {
            if (faceId) {
              result.faceColorsById.set(faceId, faceCol);
            }
            if (surfKey) {
              result.faceColorsBySurfKey.set(surfKey, faceCol);
            }
          }
          objById.set(t.objId, { className: cls });
        } else if (cls === 'moContextChainComponent_c') {
          if (pos + 2 > len) {
            aborted = true;
            break;
          }
          pos += 2;
          var refChain = readTag();
          if (aborted) break;
          var compName = '';
          if (refChain.kind === 'new') {
            if (pos + 2 > len) {
              aborted = true;
              break;
            }
            pos += 2;
            var flist = readTag();
            if (aborted) break;
            if (flist.kind === 'new') {
              if (pos + 4 > len) {
                aborted = true;
                break;
              }
              var efCount = readU32LE(bytes, pos);
              pos += 4;
              if (efCount > 1024) {
                aborted = true;
                break;
              }
              for (var k = 0; k < efCount && !aborted; k++) {
                var ef = readTag();
                if (aborted) break;
                if (ef.kind === 'ref' && ef.obj && ef.obj.compName) {
                  compName = ef.obj.compName;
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
                pos += 9; // FF FF FF FF + u32 + 1 byte
                var nm = readCStringHandle();
                if (aborted) break;
                if (nm) compName = nm;
                if (pos + 10 > len) { aborted = true; break; }
                pos += 10; // 00 00 + FF FF FF FF + 00 00 00 00
                readMfcString();
                if (aborted || pos + 8 > len) { aborted = true; break; }
                pos += 8; // FF FF FF FF + u32
                objById.set(ef.objId, { className: ef.className, compName: compName });
              }
              if (aborted) break;
              objById.set(flist.objId, { className: flist.className, compName: compName });
            } else if (flist.kind === 'ref' && flist.obj && flist.obj.compName) {
              compName = flist.obj.compName;
            }
            readExtObject(20); // FF FF FF FF + 16 zero bytes before attributes
            if (aborted) break;
            objById.set(refChain.objId, { className: refChain.className, compName: compName });
          } else if (refChain.kind === 'ref' && refChain.obj && refChain.obj.compName) {
            compName = refChain.obj.compName;
          }
          var compCol = readAttributes();
          if (compCol && compName) {
            result.componentColorsByName.set(compName, compCol);
            result.componentColorsByName.set(compName.toLowerCase(), compCol);
          }
          objById.set(t.objId, { className: cls });
        } else {
          aborted = true;
          break;
        }
      }
    }

    var section1Count = readU32LE(bytes, pos);
    pos += 4;
    parseSection(section1Count);

    if (!aborted && pos + 4 <= len) {
      var section2Count = readU32LE(bytes, pos);
      pos += 4;
      parseSection(section2Count);
    }

    return result;
  }

  /**
   * Locate and parse structured `ThirdPtyStore/VisualStates` (preferred) or DisplayStates blocks.
   */
  function extractVisualStates(blocks) {
    if (!blocks || !blocks.length) return null;

    var candidates = [];
    for (var i = 0; i < blocks.length; i++) {
      var nm = (blocks[i].name || '').toLowerCase();
      if (nm.indexOf('visualstates') !== -1) {
        candidates.unshift(blocks[i]);
      } else if (nm.indexOf('displaystates') !== -1) {
        candidates.push(blocks[i]);
      }
    }

    for (var c = 0; c < candidates.length; c++) {
      var bytes;
      try {
        bytes = candidates[c].inflate();
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[SolidWorksLoader] Failed inflating visual state block "' + candidates[c].name + '":', err && err.message ? err.message : err);
        }
        continue;
      }
      var parsed = parseVisualStates(bytes);
      if (parsed) return parsed;
    }

    return null;
  }

  /**
   * Fallback appearance scan for non-MFC / legacy synthetic streams:
   * ASCII 'moVisualProperties_c' + COLORREF [R, G, B, 0x00] or text-based rgb/diffuse/color.
   */
  function extractLegacyFallbackColor(blocks) {
    if (!blocks || !blocks.length) return null;
    var textFallback = null;

    for (var i = 0; i < blocks.length; i++) {
      var nm = (blocks[i].name || '').toLowerCase();
      if (nm.indexOf('visualstates') === -1 && nm.indexOf('displaystates') === -1 && nm.indexOf('material') === -1) {
        continue;
      }
      var bytes;
      try {
        bytes = blocks[i].inflate();
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[SolidWorksLoader] Failed inflating appearance block "' + blocks[i].name + '":', err && err.message ? err.message : err);
        }
        continue;
      }
      if (!bytes || bytes.length < 8) continue;

      for (var pos = 0; pos + 24 <= bytes.length; pos++) {
        if (bytes[pos] === 0x6D && matchesBytesAt(bytes, pos, MO_VISUAL_PROPS_MARKER)) {
          var rByte = bytes[pos + 20];
          var gByte = bytes[pos + 21];
          var bByte = bytes[pos + 22];
          var aByte = bytes[pos + 23];
          if (aByte === 0 && (rByte + gByte + bByte) > 0) {
            return [rByte / 255, gByte / 255, bByte / 255];
          }
        }
      }

      if (!textFallback) {
        var text = decodeStreamText(bytes);
        var m = text.match(/(?:rgb|diffuse|color)\s*[:=]\s*["']?\s*([01](?:\.\d+)?)\s*,\s*([01](?:\.\d+)?)\s*,\s*([01](?:\.\d+)?)/i);
        if (m) {
          var r = parseFloat(m[1]), g = parseFloat(m[2]), b = parseFloat(m[3]);
          if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) {
            textFallback = [r, g, b];
          }
        } else {
          var m255 = text.match(/(?:rgb|diffuse|color)\s*[:=]\s*["']?\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
          if (m255) {
            var r2 = Math.min(255, parseInt(m255[1], 10)) / 255;
            var g2 = Math.min(255, parseInt(m255[2], 10)) / 255;
            var b2 = Math.min(255, parseInt(m255[3], 10)) / 255;
            textFallback = [r2, g2, b2];
          }
        }
      }
    }

    return textFallback;
  }

  /**
   * Extract body base appearance RGB [0..1, 0..1, 0..1] from SolidWorks VisualStates / DisplayStates blocks.
   * Uses structured MFC CArchive decoding first and returns `parsed.baseColor` directly without
   * overwriting default steel with per-face painted colors. Falls back to ASCII/text scanning only
   * when no structured MFC CArchive stream is present.
   */
  function extractAppearanceColor(blocks) {
    var parsed = extractVisualStates(blocks);
    if (parsed) {
      return parsed.baseColor;
    }
    return extractLegacyFallbackColor(blocks);
  }

  /**
   * Compute surface area, signed volume, bounding box, and watertight/manifold topology.
   * Uses a zero-allocation flat TypedArray spatial vertex welder and (u, v) edge hash table
   * so large meshes (>100k triangles) are evaluated accurately with no arbitrary cutoffs.
   */
  function buildMeshObject(name, position, normal, color, brepFaces, extraMeta) {
    var triCount = Math.floor(position.length / 9);
    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    var totalArea = 0;
    var totalVol = 0;

    var maxVerts = triCount * 3;
    var invTol = 1000; // 1 micron precision for SolidWorks saved tessellation
    var vertTableSize = triCount > 0 ? nextPowerOfTwo(Math.max(1024, maxVerts * 2)) : 0;
    var vertMask = vertTableSize - 1;
    var vertHead = triCount > 0 ? new Int32Array(vertTableSize) : null;
    if (vertHead) vertHead.fill(-1);
    var vertNext = triCount > 0 ? new Int32Array(maxVerts) : null;
    var qxArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var qyArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var qzArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var nextVertId = 0;

    var edgeTableSize = triCount > 0 ? nextPowerOfTwo(Math.max(1024, triCount * 4)) : 0;
    var edgeMask = edgeTableSize - 1;
    var edgeU = triCount > 0 ? new Int32Array(edgeTableSize) : null;
    if (edgeU) edgeU.fill(-1);
    var edgeV = triCount > 0 ? new Int32Array(edgeTableSize) : null;
    var edgeCounts = triCount > 0 ? new Uint32Array(edgeTableSize) : null;
    var uniqueEdges = 0;

    function getVertId(x, y, z) {
      var qx = Math.round(x * invTol);
      var qy = Math.round(y * invTol);
      var qz = Math.round(z * invTol);
      var hx = (qx | 0) ^ (Math.floor(qx / 4294967296) | 0);
      var hy = (qy | 0) ^ (Math.floor(qy / 4294967296) | 0);
      var hz = (qz | 0) ^ (Math.floor(qz / 4294967296) | 0);
      var h = (Math.imul(hx, 73856093) ^ Math.imul(hy, 19349663) ^ Math.imul(hz, 83492791)) & vertMask;
      var cur = vertHead[h];
      while (cur !== -1) {
        if (qxArr[cur] === qx && qyArr[cur] === qy && qzArr[cur] === qz) {
          return cur;
        }
        cur = vertNext[cur];
      }
      var id = nextVertId++;
      qxArr[id] = qx;
      qyArr[id] = qy;
      qzArr[id] = qz;
      vertNext[id] = vertHead[h];
      vertHead[h] = id;
      return id;
    }

    function addEdge(a, b) {
      if (a === b) return;
      var u = a < b ? a : b;
      var v = a < b ? b : a;
      var slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & edgeMask;
      while (true) {
        var eu = edgeU[slot];
        if (eu === -1) {
          edgeU[slot] = u;
          edgeV[slot] = v;
          edgeCounts[slot] = 1;
          uniqueEdges++;
          return;
        }
        if (eu === u && edgeV[slot] === v) {
          edgeCounts[slot]++;
          return;
        }
        slot = (slot + 1) & edgeMask;
      }
    }

    for (var i = 0; i < triCount; i++) {
      var b = i * 9;
      var ax = position[b],     ay = position[b + 1], az = position[b + 2];
      var bx = position[b + 3], by = position[b + 4], bz = position[b + 5];
      var cx = position[b + 6], cy = position[b + 7], cz = position[b + 8];

      if (ax < minX) minX = ax; if (ay < minY) minY = ay; if (az < minZ) minZ = az;
      if (ax > maxX) maxX = ax; if (ay > maxY) maxY = ay; if (az > maxZ) maxZ = az;
      if (bx < minX) minX = bx; if (by < minY) minY = by; if (bz < minZ) minZ = bz;
      if (bx > maxX) maxX = bx; if (by > maxY) maxY = by; if (bz > maxZ) maxZ = bz;
      if (cx < minX) minX = cx; if (cy < minY) minY = cy; if (cz < minZ) minZ = cz;
      if (cx > maxX) maxX = cx; if (cy > maxY) maxY = cy; if (cz > maxZ) maxZ = cz;

      var ux = bx - ax, uy = by - ay, uz = bz - az;
      var vx = cx - ax, vy = cy - ay, vz = cz - az;
      var nx = uy * vz - uz * vy;
      var ny = uz * vx - ux * vz;
      var nz = ux * vy - uy * vx;
      totalArea += 0.5 * Math.hypot(nx, ny, nz);
      totalVol += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6.0;

      var va = getVertId(ax, ay, az);
      var vb = getVertId(bx, by, bz);
      var vc = getVertId(cx, cy, cz);
      if (va !== vb && vb !== vc && vc !== va) {
        addEdge(va, vb);
        addEdge(vb, vc);
        addEdge(vc, va);
      }
    }

    if (triCount === 0) {
      minX = minY = minZ = 0;
      maxX = maxY = maxZ = 0;
    }

    var isWatertight = uniqueEdges > 0;
    var isManifold = uniqueEdges > 0;
    for (var s = 0; s < edgeTableSize; s++) {
      var cnt = edgeCounts[s];
      if (cnt === 0) continue;
      if (cnt !== 2) {
        isWatertight = false;
        if (cnt > 2) isManifold = false;
      }
    }

    var topologyStatus = isWatertight ? 'Watertight' : (isManifold ? 'Open Shell' : 'Non-Manifold');

    var obj = {
      name: name || 'Body_1',
      color: color || DEFAULT_COLOR.slice(),
      position: position,
      normal: normal,
      triangles: triCount,
      surfaceAreaMm2: totalArea,
      areaMm2: totalArea,
      volumeMm3: Math.abs(totalVol),
      isWatertight: isWatertight,
      isManifold: isManifold,
      topologyStatus: topologyStatus,
      bbox: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ]
      },
      edgeFeatures: [],
      brepFaces: brepFaces || []
    };

    if (extraMeta && typeof extraMeta === 'object') {
      if (extraMeta.isHidden) {
        obj.isHidden = true;
        obj.visible = false;
      }
      if (extraMeta.assemblyPath) {
        obj.assemblyPath = extraMeta.assemblyPath;
      }
    }

    return obj;
  }

  /**
   * Transform a raw mesh (position + normal Float32Arrays in mm) by a 4x4 row-vector matrix.
   * Translation (m[12..14]) is in metres and scaled by 1000.0.
   * If determinant < 0 (mirrored), flip triangle winding so normals stay outward.
   */
  function transformRawMesh(rawMesh, m, mirrored) {
    var srcPos = rawMesh.position;
    var srcNorm = rawMesh.normal;
    var triCount = rawMesh.triangles;
    var dstPos = new Float32Array(srcPos.length);
    var dstNorm = new Float32Array(srcNorm.length);

    var tx = m[12] * METRE_TO_MM;
    var ty = m[13] * METRE_TO_MM;
    var tz = m[14] * METRE_TO_MM;

    for (var t = 0; t < triCount; t++) {
      var base = t * 9;
      for (var v = 0; v < 3; v++) {
        var sIdx = base + v * 3;
        var dIdx = mirrored ? (base + (v === 0 ? 0 : (v === 1 ? 6 : 3))) : sIdx;

        var x = srcPos[sIdx], y = srcPos[sIdx + 1], z = srcPos[sIdx + 2];
        dstPos[dIdx]     = x * m[0] + y * m[4] + z * m[8]  + tx;
        dstPos[dIdx + 1] = x * m[1] + y * m[5] + z * m[9]  + ty;
        dstPos[dIdx + 2] = x * m[2] + y * m[6] + z * m[10] + tz;

        var nx = srcNorm[sIdx], ny = srcNorm[sIdx + 1], nz = srcNorm[sIdx + 2];
        var rnx = nx * m[0] + ny * m[4] + nz * m[8];
        var rny = nx * m[1] + ny * m[5] + nz * m[9];
        var rnz = nx * m[2] + ny * m[6] + nz * m[10];
        var nLen = Math.hypot(rnx, rny, rnz);
        if (nLen > 1e-8) {
          rnx /= nLen; rny /= nLen; rnz /= nLen;
        }
        dstNorm[dIdx]     = rnx;
        dstNorm[dIdx + 1] = rny;
        dstNorm[dIdx + 2] = rnz;
      }
    }

    var clonedFaces = [];
    if (rawMesh.brepFaces && rawMesh.brepFaces.length > 0) {
      for (var fi = 0; fi < rawMesh.brepFaces.length; fi++) {
        var f = rawMesh.brepFaces[fi];
        clonedFaces.push({
          id: f.id,
          tableIndex: f.tableIndex,
          first: f.first,
          last: f.last,
          triangleCount: f.triangleCount,
          areaMm2: f.areaMm2,
          color: f.color ? f.color.slice() : undefined,
          surfaceType: f.surfaceType
        });
      }
    }

    return {
      position: dstPos,
      normal: dstNorm,
      triangles: triCount,
      brepFaces: clonedFaces,
      color: rawMesh.color ? rawMesh.color.slice() : rawMesh.color
    };
  }

  /**
   * Robust pure-JS XML parser for swXmlContents/COMPINSTANCETREE.
   * Properly skips XML comments (`<!-- ... -->`), CDATA (`<![CDATA[ ... ]]>`),
   * processing instructions (`<? ... ?>`), and handles `>` inside quoted attribute values.
   */
  function decodeXmlEntities(str) {
    return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (match, entity) {
      if (entity === 'amp') return '&';
      if (entity === 'lt') return '<';
      if (entity === 'gt') return '>';
      if (entity === 'quot') return '"';
      if (entity === 'apos') return "'";
      if (entity.charAt(0) === '#') {
        var code = entity.charAt(1) === 'x'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
        if (isFinite(code) && code >= 0) {
          return String.fromCodePoint ? String.fromCodePoint(code) : String.fromCharCode(code);
        }
      }
      return match;
    });
  }

  function parseXml(xmlText) {
    if (!xmlText || typeof xmlText !== 'string') return null;

    var stack = [{ tag: '#root', attrs: {}, children: [] }];
    var len = xmlText.length;
    var i = 0;

    while (i < len) {
      var lt = xmlText.indexOf('<', i);
      if (lt < 0) break;
      i = lt;

      // Comment: <!-- ... -->
      if (xmlText.startsWith('<!--', i)) {
        var endComment = xmlText.indexOf('-->', i + 4);
        if (endComment < 0) break;
        i = endComment + 3;
        continue;
      }

      // CDATA: <![CDATA[ ... ]]>
      if (xmlText.startsWith('<![CDATA[', i)) {
        var endCdata = xmlText.indexOf(']]>', i + 9);
        if (endCdata < 0) break;
        i = endCdata + 3;
        continue;
      }

      // Processing instruction: <? ... ?>
      if (xmlText.startsWith('<?', i)) {
        var endPi = xmlText.indexOf('?>', i + 2);
        if (endPi < 0) break;
        i = endPi + 2;
        continue;
      }

      // DOCTYPE / declaration: <! ... >
      if (xmlText.startsWith('<!', i)) {
        var endDecl = xmlText.indexOf('>', i + 2);
        if (endDecl < 0) break;
        i = endDecl + 1;
        continue;
      }

      // Closing tag: </tagName>
      if (xmlText.charAt(i + 1) === '/') {
        var endClose = xmlText.indexOf('>', i + 2);
        if (endClose < 0) break;
        if (stack.length > 1) stack.pop();
        i = endClose + 1;
        continue;
      }

      // Opening or self-closing tag: scan name then quoted attributes safely
      var p = i + 1;
      while (p < len && xmlText.charCodeAt(p) <= 32) p++;
      var nameStart = p;
      while (p < len) {
        var ch = xmlText.charAt(p);
        if (ch === '>' || ch === '/' || xmlText.charCodeAt(p) <= 32) break;
        p++;
      }
      var rawTag = xmlText.slice(nameStart, p);
      if (!rawTag) {
        i++;
        continue;
      }
      var colonIdx = rawTag.indexOf(':');
      var tag = colonIdx >= 0 ? rawTag.slice(colonIdx + 1) : rawTag;

      var attrs = {};
      var isSelfClose = false;

      while (p < len) {
        while (p < len && xmlText.charCodeAt(p) <= 32) p++;
        if (p >= len) break;

        var c = xmlText.charAt(p);
        if (c === '>') {
          p++;
          break;
        }
        if (c === '/' && xmlText.charAt(p + 1) === '>') {
          isSelfClose = true;
          p += 2;
          break;
        }

        // Parse attribute name
        var aStart = p;
        while (p < len) {
          var ac = xmlText.charAt(p);
          if (ac === '=' || ac === '>' || ac === '/' || xmlText.charCodeAt(p) <= 32) break;
          p++;
        }
        var rawAttrName = xmlText.slice(aStart, p);
        while (p < len && xmlText.charCodeAt(p) <= 32) p++;
        if (xmlText.charAt(p) !== '=') {
          if (rawAttrName) {
            var aColBare = rawAttrName.indexOf(':');
            attrs[aColBare >= 0 ? rawAttrName.slice(aColBare + 1) : rawAttrName] = '';
          }
          continue;
        }
        p++; // skip '='
        while (p < len && xmlText.charCodeAt(p) <= 32) p++;

        var quote = xmlText.charAt(p);
        var val = '';
        if (quote === '"' || quote === "'") {
          p++;
          var vStart = p;
          var qEnd = xmlText.indexOf(quote, p);
          if (qEnd < 0) {
            val = xmlText.slice(vStart);
            p = len;
          } else {
            val = xmlText.slice(vStart, qEnd);
            p = qEnd + 1;
          }
        } else {
          var uStart = p;
          while (p < len && xmlText.charCodeAt(p) > 32 && xmlText.charAt(p) !== '>') p++;
          val = xmlText.slice(uStart, p);
        }

        if (rawAttrName) {
          var aColon = rawAttrName.indexOf(':');
          var aName = aColon >= 0 ? rawAttrName.slice(aColon + 1) : rawAttrName;
          attrs[aName] = decodeXmlEntities(val);
        }
      }

      i = p;
      var node = { tag: tag, attrs: attrs, children: [] };
      stack[stack.length - 1].children.push(node);
      if (!isSelfClose) {
        stack.push(node);
      }
    }

    return stack[0].children[0] || null;
  }

  function findChild(node, tag) {
    if (!node) return null;
    for (var i = 0; i < node.children.length; i++) {
      if (node.children[i].tag === tag) return node.children[i];
    }
    return null;
  }

  function findChildren(node, tag) {
    var out = [];
    if (!node) return out;
    for (var i = 0; i < node.children.length; i++) {
      if (node.children[i].tag === tag) out.push(node.children[i]);
    }
    return out;
  }

  function parseRigidTransform(text) {
    if (!text) return { matrix: IDENTITY_MATRIX.slice(), mirrored: false };
    var parts = text.trim().split(/\s+/);
    if (parts.length !== 16) return null;
    var m = new Array(16);
    for (var i = 0; i < 16; i++) {
      var v = parseFloat(parts[i]);
      if (!Number.isFinite(v)) return null;
      m[i] = v;
    }
    var det =
      m[0] * (m[5] * m[10] - m[6] * m[9]) -
      m[1] * (m[4] * m[10] - m[6] * m[8]) +
      m[2] * (m[4] * m[9] - m[5] * m[8]);
    return { matrix: m, mirrored: det < 0 };
  }

  function composeMatrices(child, parent) {
    var out = new Array(16);
    for (var i = 0; i < 4; i++) {
      for (var j = 0; j < 4; j++) {
        out[i * 4 + j] =
          child[i * 4] * parent[j] +
          child[i * 4 + 1] * parent[4 + j] +
          child[i * 4 + 2] * parent[8 + j] +
          child[i * 4 + 3] * parent[12 + j];
      }
    }
    return out;
  }

  /**
   * Parse FaceTessellations/Directory binary table.
   */
  function readDirectory(data) {
    if (!data || data.length < 16) return [];
    var version = readU32LE(data, 0);
    if (version !== 2) return [];
    var capacity = readU32LE(data, 4);
    var count = readU32LE(data, 8);
    if (!capacity || capacity > 100000 || !count || count > 20000) return [];

    function readMfcString(posObj) {
      if (!matchesBytesAt(data, posObj.at, STRING_MARKER)) return null;
      posObj.at += 3;
      if (posObj.at >= data.length) return null;
      var len = data[posObj.at++];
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
      var s = decodeUtf16LE(data, posObj.at, len * 2);
      posObj.at += len * 2;
      return s;
    }

    function toHex8(pos) {
      var s = '';
      for (var i = 0; i < 8; i++) {
        var b = data[pos + i];
        s += (b < 16 ? '0' : '') + b.toString(16);
      }
      return s;
    }

    var entries = [];
    var markerPos = findBytes(data, STRING_MARKER, 12);
    for (var i = 0; i < count && markerPos >= 0; i++) {
      var cur = { at: markerPos };
      var name = readMfcString(cur);
      if (name === null || cur.at + 28 > data.length) break;

      var stamp = readU32LE(data, cur.at);
      var config = readU32LE(data, cur.at + 4);
      var alias = toHex8(cur.at + 12);
      var id = toHex8(cur.at + 20);
      cur.at += 28;

      for (var k = 0; k < 4; k++) {
        if (matchesBytesAt(data, cur.at, STRING_MARKER)) break;
        if (cur.at + 8 > data.length) break;
        cur.at += 8;
      }

      var chunk = readMfcString(cur);
      if (chunk === null || cur.at + 4 > data.length) break;
      var index = readU32LE(data, cur.at);
      cur.at += 4;

      entries.push({
        name: name,
        stamp: stamp,
        config: config,
        alias: alias,
        id: id,
        chunk: chunk,
        index: index
      });

      markerPos = findBytes(data, STRING_MARKER, cur.at);
    }

    return entries;
  }

  function decodeComponentMeshes(blocks, entries) {
    var byChunk = new Map();
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (e.chunk) {
        if (!byChunk.has(e.chunk)) byChunk.set(e.chunk, []);
        byChunk.get(e.chunk).push(e);
      }
    }

    var meshes = new Map();
    byChunk.forEach(function (group, chunkName) {
      var block = findBlock(blocks, 'FaceTessellations/' + chunkName);
      if (!block) return;
      var data = block.inflate();

      var records = [];
      for (var g = 0; g < group.length; g++) {
        var entry = group[g];
        var marker = new Array(12);
        marker[0] = entry.index & 0xFF;
        marker[1] = (entry.index >>> 8) & 0xFF;
        marker[2] = (entry.index >>> 16) & 0xFF;
        marker[3] = (entry.index >>> 24) & 0xFF;
        for (var h = 0; h < 8; h++) {
          marker[4 + h] = parseInt(entry.id.substr(h * 2, 2), 16);
        }

        var start = findBytes(data, marker, 0);
        if (start < 0 || start + 16 > data.length) continue;
        if (findBytes(data, marker, start + 1) >= 0) continue;

        var tableCount = readU32LE(data, start + 12);
        if (!tableCount || tableCount > 250000) continue;
        records.push({ start: start, count: tableCount, entry: entry });
      }

      records.sort(function (a, b) { return a.start - b.start; });
      for (var r = 0; r < records.length; r++) {
        var rec = records[r];
        var end = (r + 1 < records.length) ? records[r + 1].start : data.length;
        var tables = readTables(data, rec.count, rec.start + 16, end);
        if (tables.length === rec.count) {
          meshes.set(rec.entry.id, meshFromTables(data, tables));
        }
      }
    });

    return meshes;
  }

  /**
   * Bind exact per-face appearances from structured MFC `VisualStates` onto `Contents/DisplayLists`
   * tessellation tables by scanning FORWARD in `[tbl.end .. nextTableStart)` for `SurfIdRep_c`
   * metadata (each `uoTempFaceTessData_c` serializes its strip table BEFORE its face metadata).
   *
   * SolidWorks appearance precedence:
   *   1. `faceColorsBySurfKey.get(surfKey)` (topological SurfIdRep_c, survives rebuilds)
   *   2. `faceColorsById.get(dlFaceId)`     (transient face ID at hitOff - 20)
   *   3. `featureColorsById.get(dlFeatId)`  (feature ID at hitOff - 16)
   *   4. `baseColor || DEFAULT_COLOR`       (part/body base color)
   */
  function extractPerFaceAppearances(blocks, dlData, tables, tableRanges) {
    if (!blocks || !dlData || !tables || tables.length === 0 || !tableRanges || tableRanges.length === 0) {
      return [];
    }

    var appearance = extractVisualStates(blocks);
    if (!appearance) {
      return [];
    }

    var hasOverrides =
      appearance.faceColorsBySurfKey.size > 0 ||
      appearance.faceColorsById.size > 0 ||
      appearance.featureColorsById.size > 0;
    if (!hasOverrides) {
      return [];
    }

    var fallbackBase = appearance.baseColor || DEFAULT_COLOR;
    var brepFaces = [];
    var matchedOverrides = 0;

    for (var ri = 0; ri < tableRanges.length; ri++) {
      var range = tableRanges[ri];
      var tbl = tables[range.tableIndex];
      if (!tbl || range.triangleCount <= 0) continue;

      var scanStart = tbl.end;
      var scanEnd = (range.tableIndex + 1 < tables.length) ? tables[range.tableIndex + 1].start : dlData.length;

      var lastSurfStr = '';
      var lastHitOff = -1;
      for (var p = scanStart; p + 4 <= scanEnd; p++) {
        if (dlData[p] === 0xFF && dlData[p + 1] === 0xFE && dlData[p + 2] === 0xFF) {
          var charLen = dlData[p + 3];
          var strStart = p + 4;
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
            var candidate = decodeUtf16LE(dlData, strStart, charLen * 2);
            if (candidate.indexOf('SurfIdRep_c') !== -1) {
              lastSurfStr = candidate;
              lastHitOff = p;
              p = strStart + charLen * 2 - 1;
            }
          }
        }
      }

      var surfKey = lastSurfStr ? lastSurfStr.trim().replace(/,\s*$/, '') : '';
      var dlFaceId = (lastHitOff >= 20) ? readU32LE(dlData, lastHitOff - 20) : 0;
      var dlFeatId = (lastHitOff >= 16) ? readU32LE(dlData, lastHitOff - 16) : 0;

      var assignedColor = null;
      if (surfKey && appearance.faceColorsBySurfKey.has(surfKey)) {
        assignedColor = appearance.faceColorsBySurfKey.get(surfKey);
        matchedOverrides++;
      } else if (dlFaceId > 0 && appearance.faceColorsById.has(dlFaceId)) {
        assignedColor = appearance.faceColorsById.get(dlFaceId);
        matchedOverrides++;
      } else if (dlFeatId > 0 && appearance.featureColorsById.has(dlFeatId)) {
        assignedColor = appearance.featureColorsById.get(dlFeatId);
        matchedOverrides++;
      } else {
        assignedColor = fallbackBase;
      }

      brepFaces.push({
        id: brepFaces.length + 1,
        tableIndex: range.tableIndex,
        first: range.first,
        last: range.last,
        triangleCount: range.triangleCount,
        areaMm2: range.areaMm2,
        color: assignedColor.slice(),
        surfaceType: 'freeform'
      });
    }

    return matchedOverrides > 0 ? brepFaces : [];
  }

  function extractRawMeshFromBlocks(blocks) {
    var dlBlock = findBlock(blocks, 'Contents/DisplayLists');
    if (!dlBlock) return null;
    var dlData = dlBlock.inflate();
    var tables = readTables(dlData);
    if (tables.length === 0) return null;
    var mesh = meshFromTables(dlData, tables);
    if (!mesh || mesh.triangles === 0) return mesh;

    var faceColors = extractPerFaceAppearances(blocks, dlData, tables, mesh.tableRanges);
    if (faceColors && faceColors.length > 0) {
      mesh.brepFaces = faceColors;
    }
    return mesh;
  }

  function extractPreviewPngDataUrl(blocks) {
    var pngBlock = findBlock(blocks, 'PreviewPNG');
    if (!pngBlock) return null;
    try {
      var data = pngBlock.inflate();
      if (data && data.length > 8 && matchesBytesAt(data, 0, PNG_MAGIC)) {
        return 'data:image/png;base64,' + uint8ToBase64(data);
      }
    } catch (err) {
      return null;
    }
    return null;
  }

  function baseFileName(filePath) {
    if (!filePath) return '';
    var norm = filePath.replace(/\\/g, '/');
    var idx = norm.lastIndexOf('/');
    return idx >= 0 ? norm.slice(idx + 1) : norm;
  }

  function detectFormat(fileName, blocks) {
    if (fileName) {
      var upper = fileName.toUpperCase();
      if (upper.endsWith('.SLDASM')) return 'SLDASM';
      if (upper.endsWith('.SLDPRT')) return 'SLDPRT';
    }
    if (findBlock(blocks, 'swXmlContents/COMPINSTANCETREE')) return 'SLDASM';
    return 'SLDPRT';
  }

  async function parseAssembly(blocks, fileName, siblingResolver) {
    var treeBlock = findBlock(blocks, 'swXmlContents/COMPINSTANCETREE');
    if (!treeBlock) return { meshes: [], assemblyTree: null };

    var xmlText = decodeStreamText(treeBlock.inflate());
    var rootXml = parseXml(xmlText);
    if (!rootXml) return { meshes: [], assemblyTree: null };

    var headerNode = findChild(rootXml, 'swHeader');
    var modelListNode = findChild(rootXml, 'swModelList');
    var configListNode = findChild(rootXml, 'swConfigurationList');
    if (!headerNode || !modelListNode || !configListNode) return { meshes: [], assemblyTree: null };

    var files = new Map();
    findChildren(headerNode, 'swFile').forEach(function (f) {
      if (f.attrs.id) files.set(f.attrs.id, f);
    });

    var models = new Map();
    findChildren(modelListNode, 'swModel').forEach(function (m) {
      if (m.attrs.id) models.set(m.attrs.id, m);
    });

    var configs = findChildren(configListNode, 'swConfiguration');
    if (configs.length === 0) return { meshes: [], assemblyTree: null };
    var chosen = configs[0];
    for (var c = 0; c < configs.length; c++) {
      if (configs[c].attrs.swMostRecentConfiguration === 'YES') {
        chosen = configs[c];
        break;
      }
    }

    var rootModel = models.get(chosen.attrs.swModelRef);
    if (!rootModel) return { meshes: [], assemblyTree: null };

    var dirBlock = findBlock(blocks, 'FaceTessellations/Directory');
    var entries = dirBlock ? readDirectory(dirBlock.inflate()) : [];
    var byName = new Map();
    var byId = new Map();
    for (var i = 0; i < entries.length; i++) {
      byName.set(entries[i].name, entries[i]);
      byId.set(entries[i].id, entries[i]);
    }
    var storedMeshes = dirBlock ? decodeComponentMeshes(blocks, entries) : new Map();

    var asmAppearance = extractVisualStates(blocks);
    var asmDocColor = asmAppearance ? asmAppearance.baseColor : extractLegacyFallbackColor(blocks);
    var embeddedDataCache = new Map();
    var siblingDataCache = new Map();
    var partColorCache = new Map();
    var virtualCompByKey = new Map();

    function normalizePartKey(name) {
      if (!name) return '';
      var base = baseFileName(name);
      base = base.replace(/\.(sldprt|sldasm)$/i, '');
      base = base.replace(/-(sldprt|sldasm)$/i, '');
      var caret = base.indexOf('^');
      if (caret > 0) base = base.slice(0, caret);
      return base.trim().toLowerCase();
    }

    for (var bi = 0; bi < blocks.length; bi++) {
      var bName = blocks[bi].name || '';
      if (bName.toLowerCase().indexOf('virtualcomp/') === 0) {
        var vKey = normalizePartKey(bName);
        if (vKey && !virtualCompByKey.has(vKey)) {
          virtualCompByKey.set(vKey, blocks[bi]);
        }
      }
    }

    function findEmbeddedComponentBlock(fName, stepName, partKey) {
      if (partKey && virtualCompByKey.has(partKey)) {
        return virtualCompByKey.get(partKey);
      }
      var asmBase = baseFileName(fileName || '').replace(/\.[^.]+$/, '');
      var stem = fName ? fName.replace(/\.[^.]+$/, '') : '';
      var virtualCandidates = [
        fName,
        stem ? ('VirtualComp/' + stem + '-sldprt') : '',
        'ImportedComp/' + fName,
        stem ? (stem + '^' + asmBase + '.SLDPRT') : '',
        stepName
      ];
      for (var vc = 0; vc < virtualCandidates.length; vc++) {
        if (!virtualCandidates[vc]) continue;
        var candBlock = findBlock(blocks, virtualCandidates[vc]);
        if (candBlock) return candBlock;
      }
      return null;
    }

    function loadEmbeddedComponent(candBlock) {
      if (embeddedDataCache.has(candBlock.name)) {
        return embeddedDataCache.get(candBlock.name);
      }
      var result = { mesh: null, color: null };
      try {
        var innerBytes = candBlock.inflate();
        var innerBlocks = readBlocks(innerBytes);
        result.color = extractAppearanceColor(innerBlocks);
        result.mesh = extractRawMeshFromBlocks(innerBlocks);
        if (result.mesh && result.color && !result.mesh.color) {
          result.mesh.color = result.color;
        }
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[SolidWorksLoader] Failed decoding embedded component "' + candBlock.name + '":', err && err.message ? err.message : err);
        }
      }
      embeddedDataCache.set(candBlock.name, result);
      return result;
    }

    async function loadSiblingComponent(fName) {
      var cacheKey = fName.toLowerCase();
      if (siblingDataCache.has(cacheKey)) {
        return siblingDataCache.get(cacheKey);
      }
      var result = { mesh: null, color: null };
      if (typeof siblingResolver === 'function') {
        try {
          var sibBuf = await siblingResolver(fName);
          if (sibBuf) {
            var sibBytes = toUint8Array(sibBuf);
            var sibBlocks = readBlocks(sibBytes);
            result.color = extractAppearanceColor(sibBlocks);
            result.mesh = extractRawMeshFromBlocks(sibBlocks);
            if (result.mesh && result.color && !result.mesh.color) {
              result.mesh.color = result.color;
            }
          }
        } catch (err) {
          if (typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[SolidWorksLoader] Failed resolving sibling "' + fName + '":', err && err.message ? err.message : err);
          }
        }
      }
      siblingDataCache.set(cacheKey, result);
      return result;
    }

    async function resolvePartColor(childModel, stepName) {
      var fileRec = files.get(childModel.attrs.swFileRef);
      var swPath = fileRec ? (fileRec.attrs.swPath || '') : '';
      var fName = baseFileName(swPath);
      var partKey = normalizePartKey(fName || stepName);
      if (partKey && partColorCache.has(partKey)) {
        return partColorCache.get(partKey);
      }

      var color = null;
      var candBlock = findEmbeddedComponentBlock(fName, stepName, partKey);
      if (candBlock) {
        color = loadEmbeddedComponent(candBlock).color;
      }

      if (!color && fName && typeof siblingResolver === 'function') {
        var sibData = await loadSiblingComponent(fName);
        color = sibData.color;
      }

      if (partKey) {
        partColorCache.set(partKey, color || null);
      }
      return color || null;
    }

    async function resolvePartMesh(childModel, stepName) {
      var fileRec = files.get(childModel.attrs.swFileRef);
      var swPath = fileRec ? (fileRec.attrs.swPath || '') : '';
      var fName = baseFileName(swPath);
      if (!fName) return null;

      var partKey = normalizePartKey(fName || stepName);

      var candBlock = findEmbeddedComponentBlock(fName, stepName, partKey);
      if (candBlock) {
        var emb = loadEmbeddedComponent(candBlock);
        if (partKey && emb.color && !partColorCache.has(partKey)) {
          partColorCache.set(partKey, emb.color);
        }
        if (emb.mesh && emb.mesh.triangles > 0) return emb.mesh;
      }

      if (typeof siblingResolver === 'function') {
        var sib = await loadSiblingComponent(fName);
        if (partKey && sib.color && !partColorCache.has(partKey)) {
          partColorCache.set(partKey, sib.color);
        }
        if (sib.mesh && sib.mesh.triangles > 0) return sib.mesh;
      }

      return null;
    }

    var placedMeshes = [];
    var rootTreeNode = {
      name: rootModel.attrs.swName || baseFileName(fileName) || 'Assembly',
      isHidden: false,
      meshes: [],
      children: []
    };

    async function walk(model, pathPrefix, matrix, depth, parentTreeNode, parentHidden) {
      if (depth > 8 || !model) return;
      var modelName = model.attrs.swName || '';
      var refs = findChildren(model, 'swReference');

      for (var r = 0; r < refs.length; r++) {
        var ref = refs[r];
        var a = ref.attrs;
        if (a.swSuppressed === 'YES') continue;

        var isHidden = Boolean(parentHidden || a.swHidden === 'YES');
        var child = models.get(a.swModelRef);
        if (!child) continue;

        var step = (a.swName || 'Comp') + '-' + (a.swReferenceNumber || '1') + '@' + modelName;
        var fullPath = pathPrefix ? (pathPrefix + '/' + step) : step;
        var meshName = a.swName ? (a.swName + '-' + (a.swReferenceNumber || '1')) : fullPath;

        var placement = parseRigidTransform(a.swTransform);
        if (!placement) continue;
        var world = composeMatrices(placement.matrix, matrix);
        var worldDet =
          world[0] * (world[5] * world[10] - world[6] * world[9]) -
          world[1] * (world[4] * world[10] - world[6] * world[8]) +
          world[2] * (world[4] * world[9] - world[5] * world[8]);
        var isMirrored = worldDet < 0;

        var childFile = files.get(child.attrs.swFileRef);
        if (childFile && childFile.attrs.swDocType === 'ASSEMBLY') {
          var subAsmNode = {
            name: meshName,
            isHidden: isHidden,
            meshes: [],
            children: []
          };
          parentTreeNode.children.push(subAsmNode);
          await walk(child, fullPath, world, depth + 1, subAsmNode, isHidden);
          continue;
        }

        var rawMesh = null;
        var entry = byName.get(fullPath);
        if (entry) {
          var target = entry;
          var seen = new Set();
          while (target && !target.chunk) {
            if (seen.has(target.id)) break;
            seen.add(target.id);
            target = byId.get(target.alias);
          }
          if (target) {
            rawMesh = storedMeshes.get(target.id) || null;
          }
        }

        var partResolved = await resolvePartMesh(child, a.swName || '');
        if (partResolved && partResolved.triangles > 0) {
          if (!rawMesh || rawMesh.triangles === 0 || (partResolved.brepFaces && partResolved.brepFaces.length > 0)) {
            rawMesh = partResolved;
          }
        }

        if (!rawMesh || rawMesh.triangles === 0) {
          if (isHidden) {
            // Preserve hidden tree node even when tessellation is absent
            parentTreeNode.children.push({
              name: meshName,
              isHidden: true,
              meshes: [],
              children: []
            });
          }
          continue;
        }

        var transformed = transformRawMesh(rawMesh, world, isMirrored);
        var asmCompColor = null;
        if (asmAppearance && asmAppearance.componentColorsByName && asmAppearance.componentColorsByName.size > 0) {
          asmCompColor = asmAppearance.componentColorsByName.get(meshName) ||
            asmAppearance.componentColorsByName.get(meshName.toLowerCase()) ||
            null;
        }
        var extractedColor = rawMesh.color || (await resolvePartColor(child, a.swName || ''));
        var partColor = asmCompColor || extractedColor || asmDocColor || DEFAULT_COLOR.slice();
        var meshBrepFaces = asmCompColor ? [] : transformed.brepFaces;
        var meshIdx = placedMeshes.length;
        var meshObj = buildMeshObject(meshName, transformed.position, transformed.normal, partColor, meshBrepFaces, {
          isHidden: isHidden,
          assemblyPath: fullPath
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
   * Main entry point: parses .SLDPRT or .SLDASM buffer into onTessellationComplete schema.
   *
   * @param {ArrayBuffer|Uint8Array} buffer
   * @param {string} [fileName]
   * @param {Function} [siblingResolver]
   * @returns {Promise<Object>}
   */
  async function parse(buffer, fileName, siblingResolver) {
    var tStart = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var bytes = toUint8Array(buffer);
    var blocks = readBlocks(bytes);
    var format = detectFormat(fileName, blocks);
    var docColor = extractAppearanceColor(blocks);

    var meshes = [];
    var assemblyTree = null;
    if (format === 'SLDASM') {
      var asmResult = await parseAssembly(blocks, fileName, siblingResolver);
      meshes = asmResult.meshes;
      assemblyTree = asmResult.assemblyTree;
    }

    if (meshes.length === 0) {
      var rawMesh = extractRawMeshFromBlocks(blocks);
      if (rawMesh && rawMesh.triangles > 0) {
        var partName = baseFileName(fileName) || 'SolidBody_1';
        var partMesh = buildMeshObject(partName, rawMesh.position, rawMesh.normal, rawMesh.color || docColor, rawMesh.brepFaces);
        partMesh.id = 0;
        meshes.push(partMesh);
      }
    }

    var totalTriangles = 0;
    var totalArea = 0;
    var totalVol = 0;
    var allWatertight = meshes.length > 0;
    var allManifold = true;

    for (var i = 0; i < meshes.length; i++) {
      totalTriangles += meshes[i].triangles;
      totalArea += meshes[i].surfaceAreaMm2;
      totalVol += meshes[i].volumeMm3;
      if (!meshes[i].isWatertight) allWatertight = false;
      if (!meshes[i].isManifold) allManifold = false;
    }

    var previewPngDataUrl = (totalTriangles === 0) ? extractPreviewPngDataUrl(blocks) : null;
    var tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    return {
      format: format,
      fileName: fileName || ('model.' + format.toLowerCase()),
      bufferSize: bytes.byteLength,
      elapsedMs: Math.round(tEnd - tStart),
      meshCount: meshes.length,
      isMultiBody: meshes.length > 1,
      meshes: meshes,
      assemblyTree: assemblyTree,
      totalTriangles: totalTriangles,
      surfaceAreaMm2: totalArea,
      areaMm2: totalArea,
      volumeMm3: totalVol,
      isWatertight: allWatertight,
      isManifold: allManifold,
      topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
      previewPngDataUrl: previewPngDataUrl
    };
  }

  return {
    parse: parse,
    readBlocks: readBlocks,
    readBlocks2015: readBlocks2015,
    readBlocksOle2: readBlocksOle2,
    readTables: readTables,
    meshFromTables: meshFromTables,
    readDirectory: readDirectory,
    parseXml: parseXml,
    decodeStreamText: decodeStreamText,
    parseVisualStates: parseVisualStates,
    extractAppearanceColor: extractAppearanceColor,
    extractPerFaceAppearances: extractPerFaceAppearances,
    crc32: crc32
  };
}));
