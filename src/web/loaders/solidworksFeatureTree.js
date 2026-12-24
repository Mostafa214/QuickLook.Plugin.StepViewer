/**
 * Clean-Room SolidWorks FeatureManager Tree, Assembly Mates & Configurations Parser
 *
 * Scans `Contents/Definition`, `Contents/History`, `Contents/Header2`, `Contents/Config-*`,
 * and `swXmlContents/COMPINSTANCETREE` (plus legacy OLE2 equivalents) for MFC CArchive UTF-16LE
 * CStrings, null-terminated UTF-16LE runs, and XML configuration/feature records.
 *
 * Maps recognized features and mates exclusively to valid `cadIcons.js` keys.
 * Pure ES module with strict bounds checks (never throws on malformed/random data).
 */
import { parseXml } from '../core/xmlParser.js';

/**
 * Valid icon keys from `src/web/ui/cadIcons.js` (`CAD_ICON_NAMES`).
 */
export const VALID_CAD_ICONS = new Set([
  'part', 'assembly', 'subassembly', 'solidBody', 'surfaceBody',
  'sketch', 'extrudeBoss', 'extrudeCut', 'revolve', 'sweep', 'loft',
  'fillet', 'chamfer', 'holeWizard', 'shell', 'pattern', 'mirror', 'rib', 'draft',
  'plane', 'origin', 'mateCoincident', 'mateConcentric', 'mateDistance',
  'config', 'suppressed', 'folder', 'holeFeature', 'cylinderFeature'
]);

/**
 * @typedef {Object} FeatureTreeNode
 * @property {string} id
 * @property {string} name
 * @property {string} kind
 * @property {string} icon
 * @property {boolean} [suppressed]
 * @property {boolean} [defaultCollapsed]
 * @property {FeatureTreeNode[]} [children]
 */

/**
 * @typedef {Object} SolidWorksFeatureStats
 * @property {number} totalFeatures
 * @property {number} sketchCount
 * @property {number} planeCount
 * @property {number} mateCount
 * @property {number} suppressedCount
 */

/**
 * @typedef {Object} AssemblyMateEntry
 * @property {string} name
 * @property {string} mateType
 * @property {string} icon
 * @property {boolean} [suppressed]
 */

/**
 * @typedef {Object} FeatureConfigEntry
 * @property {string} name
 * @property {boolean} isActive
 */

/**
 * @typedef {Object} SolidWorksFeatureTreeResult
 * @property {FeatureTreeNode[]} nodes
 * @property {AssemblyMateEntry[]} mates
 * @property {FeatureConfigEntry[]} configurations
 * @property {'sw_streams'|'none'} source
 * @property {SolidWorksFeatureStats} stats
 */

/** @param {any} raw @returns {Uint8Array|null} */
function toUint8View(raw) {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return raw;
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  return null;
}

/** @param {Uint8Array} bytes @param {number} off */
function readU16LE(bytes, off) {
  if (off < 0 || off + 2 > bytes.length) return 0;
  return (bytes[off] | (bytes[off + 1] << 8)) >>> 0;
}

/** @param {Uint8Array} bytes @param {number} off */
function readU32LE(bytes, off) {
  if (off < 0 || off + 4 > bytes.length) return 0;
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) >>> 0;
}

/** @param {string} name */
function stripNs(name) {
  if (!name) return '';
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

/** @param {any} node @param {string[]} candidates @returns {string|null} */
function getAttrCI(node, candidates) {
  if (!node || !node.attrs) return null;
  const entries = Object.entries(node.attrs);
  for (let c = 0; c < candidates.length; c++) {
    const target = candidates[c].toLowerCase();
    for (let i = 0; i < entries.length; i++) {
      const k = stripNs(entries[i][0]).toLowerCase();
      if (k === target) return String(entries[i][1]);
    }
  }
  return null;
}

/** @param {Uint8Array} bytes @returns {string} */
function decodeStreamText(bytes) {
  if (!bytes || bytes.length === 0) return '';
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      const ch = bytes[i] | (bytes[i + 1] << 8);
      if (ch !== 0) out += String.fromCharCode(ch);
    }
    return out;
  }
  const start = (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) ? 3 : 0;
  const sub = bytes.subarray(start);
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(sub).replace(/\u0000/g, '');
    } catch {
      // fallback
    }
  }
  let out = '';
  for (let i = 0; i < sub.length; i++) {
    if (sub[i] !== 0) out += String.fromCharCode(sub[i]);
  }
  return out;
}

/** @param {number} cp */
function isAllowedFeatureCodePoint(cp) {
  if (cp >= 0x20 && cp <= 0x7E) return true;
  if (cp >= 0x00A0 && cp <= 0x024F) return true;
  if (cp >= 0x0370 && cp <= 0x04FF) return true;
  if (cp >= 0x0600 && cp <= 0x06FF) return true;
  if (cp >= 0x2000 && cp <= 0x22FF) return true;
  return false;
}

/**
 * Scan binary MFC stream for UTF-16LE CStrings (`FF FE FF <len>` / `FF FE FF FF <u16 len>`)
 * and null-terminated printable UTF-16LE runs (`>= 3` chars).
 *
 * @param {Uint8Array} bytes
 * @returns {Array<{ text: string, offset: number }>}
 */
function scanUtf16Strings(bytes) {
  /** @type {Array<{ text: string, offset: number }>} */
  const found = [];
  if (!bytes || bytes.length < 6) return found;

  const len = bytes.length;
  /** @type {Array<[number, number]>} */
  const mfcRanges = [];

  // Pass 1: MFC CArchive CStrings (`FF FE FF <len>`)
  let i = 0;
  while (i + 4 <= len) {
    if (bytes[i] === 0xFF && bytes[i + 1] === 0xFE && bytes[i + 2] === 0xFF) {
      let charLen = bytes[i + 3];
      let strStart = i + 4;
      let validHdr = true;
      if (charLen === 0xFF) {
        if (i + 6 > len) {
          validHdr = false;
        } else {
          charLen = readU16LE(bytes, i + 4);
          strStart = i + 6;
          if (charLen === 0xFFFF) {
            if (i + 10 > len) {
              validHdr = false;
            } else {
              charLen = readU32LE(bytes, i + 6);
              strStart = i + 10;
            }
          }
        }
      }

      if (validHdr && charLen >= 2 && charLen <= 512 && strStart + charLen * 2 <= len) {
        let s = '';
        let ok = true;
        let asciiCount = 0;
        for (let k = 0; k < charLen; k++) {
          const cp = bytes[strStart + k * 2] | (bytes[strStart + k * 2 + 1] << 8);
          if (!isAllowedFeatureCodePoint(cp)) {
            ok = false;
            break;
          }
          if (cp >= 0x20 && cp <= 0x7E) asciiCount++;
          s += String.fromCharCode(cp);
        }
        if (ok && asciiCount / charLen >= 0.6) {
          const end = strStart + charLen * 2;
          mfcRanges.push([i, end]);
          found.push({ text: s, offset: i });
          i = end;
          continue;
        }
      }
    }
    i++;
  }

  /** @param {number} pos */
  function isInsideMfc(pos) {
    for (let r = 0; r < mfcRanges.length; r++) {
      if (pos >= mfcRanges[r][0] && pos < mfcRanges[r][1]) return true;
    }
    return false;
  }

  /** @param {number} lo @param {number} hi */
  function isNullTermUtf16Char(lo, hi) {
    if (hi !== 0x00) return false;
    return (lo >= 0x20 && lo <= 0x7E) || lo === 0xB0 || lo === 0xB1 || lo === 0xD8 || lo === 0xF8;
  }

  // Pass 2: Null-terminated UTF-16LE runs (>= 3 chars) outside MFC CString spans
  for (let phase = 0; phase < 2; phase++) {
    let p = phase;
    while (p + 8 <= len) {
      if (isInsideMfc(p)) {
        p += 2;
        continue;
      }
      if (!isNullTermUtf16Char(bytes[p], bytes[p + 1])) {
        p += 2;
        continue;
      }
      const runStart = p;
      let run = '';
      while (p + 1 < len && run.length < 128 && !isInsideMfc(p)) {
        const lo = bytes[p];
        const hi = bytes[p + 1];
        if (lo === 0x00 && hi === 0x00) {
          if (run.length >= 3) {
            found.push({ text: run, offset: runStart });
          }
          p += 2;
          break;
        }
        if (!isNullTermUtf16Char(lo, hi)) {
          break;
        }
        run += String.fromCharCode(lo);
        p += 2;
      }
      if (p === runStart) p += 2;
    }
  }

  found.sort((a, b) => a.offset - b.offset);
  return found;
}

/**
 * Reject internal MFC class identifiers, binary garbage, file paths, and non-feature tokens.
 * @param {string} raw
 * @returns {boolean}
 */
function isNoiseString(raw) {
  if (!raw || typeof raw !== 'string') return true;
  const s = raw.trim();
  if (s.length < 3 || s.length > 128) return true;
  if (/[\x00-\x1F\x7F\uFFFD]/.test(s)) return true;
  if (!/[A-Za-z]/.test(s)) return true;

  // Internal MFC / SolidWorks class identifiers
  if (/^mo.*_c$/i.test(s)) return true;
  if (/^uo.*_c$/i.test(s)) return true;
  if (/^[a-z]{1,4}[A-Za-z0-9]*_c$/i.test(s) && /^(?:mo|uo|cm|sm|gc|ro|am|pm|ui|sw)/i.test(s)) return true;
  if (/^visState/i.test(s)) return true;
  if (/^SurfIdRep/i.test(s)) return true;

  // File paths, DLLs, URIs, GUIDs, internal stream names
  if (/^[A-Za-z]:\\/.test(s) || /(?:^|[^A-Za-z0-9])(?:\\|\/)/.test(s)) return true;
  if (/\.(?:dll|exe|sldprt|sldasm|slddrw|xml|png|jpg|bmp|step|stp|igs|iges|bin|dat|tmp|cfg)$/i.test(s)) return true;
  if (/^https?:\/\//i.test(s)) return true;
  if (/^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i.test(s)) return true;
  if (/^(?:DisplayLists|FaceTessellations|COMPINSTANCETREE|VisualStates|ISolidWorksInformation|ThirdPtyStore|PreviewPNG)(?:__ZLB)?$/i.test(s)) {
    return true;
  }

  return false;
}

const TRAILING_ANNOTATION_RE = '(?:\\s*\\([^)]*\\))?$';

/**
 * Classify a SolidWorks FeatureManager item or mate name into a canonical kind & `cadIcons.js` key.
 * Returns null if the string is not a recognized CAD feature, reference geometry, or mate.
 *
 * @param {string} rawName
 * @returns {{ name: string, kind: string, icon: string, isMate: boolean, suppressed: boolean }|null}
 */
function classifyFeatureOrMate(rawName) {
  if (!rawName || typeof rawName !== 'string') return null;

  let suppressed = false;
  let clean = rawName.trim();
  const supMatch = clean.match(/\s*[\[(]\s*Suppressed\s*[\])]\s*$/i);
  if (supMatch) {
    suppressed = true;
    clean = clean.slice(0, clean.length - supMatch[0].length).trim();
  }

  if (isNoiseString(clean)) return null;

  // 1. Assembly Mates
  if (new RegExp('^Coincident\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateCoincident', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Concentric\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateConcentric', icon: 'mateConcentric', isMate: true, suppressed };
  }
  if (new RegExp('^LimitDistance\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateLimitDistance', icon: 'mateDistance', isMate: true, suppressed };
  }
  if (new RegExp('^LimitAngle\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateLimitAngle', icon: 'mateDistance', isMate: true, suppressed };
  }
  if (new RegExp('^Distance\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateDistance', icon: 'mateDistance', isMate: true, suppressed };
  }
  if (new RegExp('^Angle\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateAngle', icon: 'mateDistance', isMate: true, suppressed };
  }
  if (new RegExp('^Width\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateWidth', icon: 'mateDistance', isMate: true, suppressed };
  }
  if (new RegExp('^Parallel\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateParallel', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Perpendicular\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'matePerpendicular', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Tangent\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateTangent', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Lock\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateLock', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Symmetric\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateSymmetric', icon: 'mateCoincident', isMate: true, suppressed };
  }
  if (new RegExp('^Slot\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateSlot', icon: 'mateConcentric', isMate: true, suppressed };
  }
  if (new RegExp('^Gear\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateGear', icon: 'mateConcentric', isMate: true, suppressed };
  }
  if (new RegExp('^Cam\\d+' + TRAILING_ANNOTATION_RE, 'i').test(clean)) {
    return { name: clean, kind: 'mateCam', icon: 'mateConcentric', isMate: true, suppressed };
  }

  // 2. Reference Geometry & Material
  if (/^Origin$/i.test(clean)) {
    return { name: clean, kind: 'origin', icon: 'origin', isMate: false, suppressed };
  }
  if (/^(?:Front|Top|Right)\s+Plane$/i.test(clean) || /^(?:Ref)?Plane\d+$/i.test(clean)) {
    return { name: clean, kind: 'plane', icon: 'plane', isMate: false, suppressed };
  }
  if (/^Material(?:\s*<[^>]*>)?$/i.test(clean)) {
    return { name: clean, kind: 'material', icon: 'config', isMate: false, suppressed };
  }

  // 3. Modeling Features (Cut before Boss so Cut-Extrude never matches Extrude)
  if (/^(?:3D)?Sketch\d+$/i.test(clean)) {
    return { name: clean, kind: 'sketch', icon: 'sketch', isMate: false, suppressed };
  }
  if (/^(?:Cut-Extrude(?:-Thin)?|Extrude-Cut|Cut)\d+$/i.test(clean)) {
    return { name: clean, kind: 'extrudeCut', icon: 'extrudeCut', isMate: false, suppressed };
  }
  if (/^(?:Boss-Extrude(?:-Thin)?|Extrude(?:-Thin)?)\d+$/i.test(clean)) {
    return { name: clean, kind: 'extrudeBoss', icon: 'extrudeBoss', isMate: false, suppressed };
  }
  if (/^(?:(?:Boss|Cut)-)?Revolve(?:-Thin)?\d+$/i.test(clean)) {
    return { name: clean, kind: 'revolve', icon: 'revolve', isMate: false, suppressed };
  }
  if (/^(?:(?:Boss|Cut)-)?Sweep(?:-Thin)?\d+$/i.test(clean)) {
    return { name: clean, kind: 'sweep', icon: 'sweep', isMate: false, suppressed };
  }
  if (/^(?:(?:Boss|Cut)-)?(?:Loft|Boundary(?:-?(?:Boss|Cut))?)\d+$/i.test(clean)) {
    return { name: clean, kind: 'loft', icon: 'loft', isMate: false, suppressed };
  }
  if (/^(?:(?:Var|Face|FullRound)?Fillet)\d+$/i.test(clean)) {
    return { name: clean, kind: 'fillet', icon: 'fillet', isMate: false, suppressed };
  }
  if (/^Chamfer\d+$/i.test(clean)) {
    return { name: clean, kind: 'chamfer', icon: 'chamfer', isMate: false, suppressed };
  }
  if (
    /^(?:Simple\s+Hole|Hole\s+Wizard|Hole)\d+$/i.test(clean) ||
    /^(?:M\d+(?:\.\d+)?(?:\s*x\s*\d+(?:\.\d+)?)?\s+.*Hole)\d*$/i.test(clean) ||
    /^(?:CBORE|CSINK|TAP|DOWEL|PIPE\s*TAP|STRAIGHT\s*PIPE)(?:\s+.*)?\d*$/i.test(clean) ||
    /^[Ø\u00D8]?\d+(?:\.\d+)?\s*(?:mm|in)?\s*(?:Thru|Through|Blind|Tapped|Clearance|Diameter)?\s*Hole\d*$/i.test(clean) ||
    /^(?:Thru|Through|Blind|Tapped|Counterbore|Counterbored|Countersink|Countersunk|Clearance|Dowel)\s+Hole\d*$/i.test(clean)
  ) {
    return { name: clean, kind: 'holeWizard', icon: 'holeWizard', isMate: false, suppressed };
  }
  if (/^Shell\d+$/i.test(clean)) {
    return { name: clean, kind: 'shell', icon: 'shell', isMate: false, suppressed };
  }
  if (/^(?:(?:Local)?(?:LPattern|CirPattern)|CurvePattern|SketchPattern|TablePattern|FillPattern|MirrorPattern)\d+$/i.test(clean)) {
    return { name: clean, kind: 'pattern', icon: 'pattern', isMate: false, suppressed };
  }
  if (/^Mirror(?:Part)?\d+$/i.test(clean)) {
    return { name: clean, kind: 'mirror', icon: 'mirror', isMate: false, suppressed };
  }
  if (/^Rib\d+$/i.test(clean)) {
    return { name: clean, kind: 'rib', icon: 'rib', isMate: false, suppressed };
  }
  if (/^Draft\d+$/i.test(clean)) {
    return { name: clean, kind: 'draft', icon: 'draft', isMate: false, suppressed };
  }
  if (/^(?:Imported|Stock-)\d+$/i.test(clean)) {
    return { name: clean, kind: 'imported', icon: 'part', isMate: false, suppressed };
  }

  return null;
}

/**
 * Fallback classification when an XML feature/mate record carries an explicit `Type`/`Kind` attribute.
 * @param {string} name
 * @param {string|null} typeHint
 * @param {boolean} isMateNode
 */
function classifyFromXmlHint(name, typeHint, isMateNode) {
  const direct = classifyFeatureOrMate(name);
  if (direct) return direct;
  if (!typeHint && !isMateNode) return null;

  const t = (typeHint || '').trim().toLowerCase();
  if (isMateNode || t.includes('mate') || t === 'coincident' || t === 'concentric' || t === 'distance' || t === 'parallel' || t === 'slot' || t === 'gear' || t === 'cam') {
    if (t.includes('concentric')) return { name, kind: 'mateConcentric', icon: 'mateConcentric', isMate: true, suppressed: false };
    if (t.includes('slot')) return { name, kind: 'mateSlot', icon: 'mateConcentric', isMate: true, suppressed: false };
    if (t.includes('gear')) return { name, kind: 'mateGear', icon: 'mateConcentric', isMate: true, suppressed: false };
    if (t.includes('cam')) return { name, kind: 'mateCam', icon: 'mateConcentric', isMate: true, suppressed: false };
    if (t.includes('limitdistance')) return { name, kind: 'mateLimitDistance', icon: 'mateDistance', isMate: true, suppressed: false };
    if (t.includes('limitangle')) return { name, kind: 'mateLimitAngle', icon: 'mateDistance', isMate: true, suppressed: false };
    if (t.includes('angle')) return { name, kind: 'mateAngle', icon: 'mateDistance', isMate: true, suppressed: false };
    if (t.includes('width')) return { name, kind: 'mateWidth', icon: 'mateDistance', isMate: true, suppressed: false };
    if (t.includes('distance')) return { name, kind: 'mateDistance', icon: 'mateDistance', isMate: true, suppressed: false };
    if (t.includes('perpendicular')) return { name, kind: 'matePerpendicular', icon: 'mateCoincident', isMate: true, suppressed: false };
    if (t.includes('tangent')) return { name, kind: 'mateTangent', icon: 'mateCoincident', isMate: true, suppressed: false };
    if (t.includes('lock')) return { name, kind: 'mateLock', icon: 'mateCoincident', isMate: true, suppressed: false };
    if (t.includes('symmetric')) return { name, kind: 'mateSymmetric', icon: 'mateCoincident', isMate: true, suppressed: false };
    if (t.includes('parallel')) return { name, kind: 'mateParallel', icon: 'mateCoincident', isMate: true, suppressed: false };
    return { name, kind: 'mateCoincident', icon: 'mateCoincident', isMate: true, suppressed: false };
  }

  /** @type {Record<string, [string, string]>} */
  const map = {
    origin: ['origin', 'origin'],
    plane: ['plane', 'plane'],
    refplane: ['plane', 'plane'],
    material: ['material', 'config'],
    sketch: ['sketch', 'sketch'],
    extrudeboss: ['extrudeBoss', 'extrudeBoss'],
    extrude: ['extrudeBoss', 'extrudeBoss'],
    boss: ['extrudeBoss', 'extrudeBoss'],
    extrudecut: ['extrudeCut', 'extrudeCut'],
    cut: ['extrudeCut', 'extrudeCut'],
    revolve: ['revolve', 'revolve'],
    sweep: ['sweep', 'sweep'],
    loft: ['loft', 'loft'],
    fillet: ['fillet', 'fillet'],
    chamfer: ['chamfer', 'chamfer'],
    holewizard: ['holeWizard', 'holeWizard'],
    hole: ['holeWizard', 'holeWizard'],
    shell: ['shell', 'shell'],
    pattern: ['pattern', 'pattern'],
    mirror: ['mirror', 'mirror'],
    rib: ['rib', 'rib'],
    draft: ['draft', 'draft'],
    imported: ['imported', 'part']
  };

  const hit = map[t];
  if (!hit) return null;
  return { name, kind: hit[0], icon: hit[1], isMate: false, suppressed: false };
}

/** @param {string} pathStr */
function normalizePath(pathStr) {
  return String(pathStr || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

/** @param {string} normPath */
function baseFileName(normPath) {
  const idx = normPath.lastIndexOf('/');
  return idx >= 0 ? normPath.slice(idx + 1) : normPath;
}

const SKETCH_ABSORBING_KINDS = new Set([
  'extrudeBoss',
  'extrudeCut',
  'revolve',
  'sweep',
  'loft',
  'holeWizard',
  'rib'
]);

/**
 * @param {FeatureTreeNode} node
 */
function isDefaultReferenceNode(node) {
  if (!node) return false;
  if (node.kind === 'origin') return true;
  return node.kind === 'plane' && /^(?:Front|Top|Right)\s+Plane$/i.test(node.name);
}

/**
 * Organize extracted SolidWorks FeatureManager items into canonical design-tree hierarchy:
 * 1. Default reference geometry (Origin, Front/Top/Right Plane) at top while keeping
 *    user-created mid-history Plane1/Plane2 in chronological position.
 * 2. Absorbed sketch nesting under sketch-consuming features (both Sketch->Feature and
 *    trailing Feature->Sketch stream orders when the trailing sketch has no next parent),
 *    preserving standalone sketches at top level and guaranteeing zero dropped nodes.
 * 3. Mates folder at bottom when mateNodes is non-empty.
 *
 * @param {FeatureTreeNode[]} featureNodes
 * @param {FeatureTreeNode[]} [mateNodes=[]]
 * @param {{ defaultCollapseAbsorbed?: boolean }} [options={}]
 * @returns {{ nodes: FeatureTreeNode[], stats: SolidWorksFeatureStats }}
 */
export function organizeSolidWorksFeatureHierarchy(featureNodes, mateNodes = [], options = {}) {
  const safeFeatures = Array.isArray(featureNodes) ? featureNodes : [];
  const safeMates = Array.isArray(mateNodes) ? mateNodes : [];
  const collapseAbsorbed = options.defaultCollapseAbsorbed !== false;

  /** @type {FeatureTreeNode[]} */
  const clonedFeatures = safeFeatures.map((n) => (
    Array.isArray(n.children) ? { ...n, children: n.children.slice() } : { ...n }
  ));

  let sketchCount = 0;
  let planeCount = 0;
  let suppressedCount = 0;

  /** @type {FeatureTreeNode[]} */
  const defaultRefs = [];
  /** @type {FeatureTreeNode[]} */
  const bodySequence = [];

  for (let i = 0; i < clonedFeatures.length; i++) {
    const node = clonedFeatures[i];
    if (node.kind === 'sketch') sketchCount++;
    if (node.kind === 'plane') planeCount++;
    if (node.suppressed) suppressedCount++;

    if (isDefaultReferenceNode(node)) {
      defaultRefs.push(node);
    } else {
      bodySequence.push(node);
    }
  }

  /** @type {FeatureTreeNode[]} */
  const organizedBody = [];
  /** @type {FeatureTreeNode[]} */
  const pendingSketches = [];

  const flushPendingSketches = () => {
    while (pendingSketches.length > 0) {
      const s = pendingSketches.shift();
      if (s) organizedBody.push(s);
    }
  };

  for (let i = 0; i < bodySequence.length; i++) {
    const node = bodySequence[i];
    if (node.kind === 'sketch') {
      pendingSketches.push(node);
      if (pendingSketches.length > 2) {
        const oldest = pendingSketches.shift();
        if (oldest) organizedBody.push(oldest);
      }
      continue;
    }

    if (SKETCH_ABSORBING_KINDS.has(node.kind)) {
      if (pendingSketches.length > 0) {
        const absorbed = pendingSketches.splice(0, pendingSketches.length);
        node.children = Array.isArray(node.children) ? node.children.concat(absorbed) : absorbed;
        if (collapseAbsorbed) node.defaultCollapsed = true;
        organizedBody.push(node);
        continue;
      }

      // Alternate MFC stream order (Feature followed by unconsumed Sketch)
      if (i + 1 < bodySequence.length && bodySequence[i + 1].kind === 'sketch') {
        let j = i + 1;
        while (j < bodySequence.length && bodySequence[j].kind === 'sketch') j++;
        const nextIsParent = j < bodySequence.length && SKETCH_ABSORBING_KINDS.has(bodySequence[j].kind);
        if (!nextIsParent) {
          const trailingSketch = bodySequence[i + 1];
          node.children = Array.isArray(node.children)
            ? node.children.concat([trailingSketch])
            : [trailingSketch];
          if (collapseAbsorbed) node.defaultCollapsed = true;
          organizedBody.push(node);
          i += 1;
          continue;
        }
      }

      organizedBody.push(node);
      continue;
    }

    flushPendingSketches();
    organizedBody.push(node);
  }
  flushPendingSketches();

  const nodes = defaultRefs.concat(organizedBody);

  for (let m = 0; m < safeMates.length; m++) {
    if (safeMates[m] && safeMates[m].suppressed) suppressedCount++;
  }

  if (safeMates.length > 0) {
    nodes.push({
      id: 'mates-folder',
      name: 'Mates',
      kind: 'folder',
      icon: 'folder',
      children: safeMates.map((m) => ({ ...m }))
    });
  }

  return {
    nodes,
    stats: {
      totalFeatures: clonedFeatures.length,
      sketchCount,
      planeCount,
      mateCount: safeMates.length,
      suppressedCount
    }
  };
}

/**
 * Extract SolidWorks FeatureManager tree nodes, assembly mates, and configurations
 * from container blocks and optional parsed `COMPINSTANCETREE` XML.
 *
 * @param {Array<{ name: string, inflate: () => Uint8Array }>} blocks
 * @param {string} [format]
 * @param {any} [xmlDoc]
 * @returns {SolidWorksFeatureTreeResult}
 */
export function extractSolidWorksFeatureTree(blocks, format, xmlDoc) {
  /** @type {FeatureTreeNode[]} */
  const featureNodes = [];
  /** @type {AssemblyMateEntry[]} */
  const mates = [];
  /** @type {FeatureTreeNode[]} */
  const mateNodes = [];
  /** @type {FeatureConfigEntry[]} */
  const configurations = [];

  const seenFeatures = new Set();
  const seenMates = new Set();
  /** @type {Map<string, FeatureConfigEntry>} */
  const configMap = new Map();

  /** @param {string} name @param {boolean} isActive */
  function addConfig(name, isActive) {
    const clean = String(name || '').trim();
    if (!clean || clean.length > 128 || /[\x00-\x1F\x7F\uFFFD]/.test(clean)) return;
    if (/^mo.*_c$/i.test(clean) || /^uo.*_c$/i.test(clean) || /^visState/i.test(clean)) return;
    if (/^[A-Za-z]:\\/.test(clean) || /\.(?:dll|exe|sldprt|sldasm|xml|bin)$/i.test(clean)) return;
    const key = clean.toLowerCase();
    const existing = configMap.get(key);
    if (existing) {
      if (isActive) existing.isActive = true;
      return;
    }
    const entry = { name: clean, isActive: Boolean(isActive) };
    configMap.set(key, entry);
    configurations.push(entry);
  }

  /** @param {{ name: string, kind: string, icon: string, isMate: boolean, suppressed: boolean }} item */
  function addClassifiedItem(item) {
    if (!item || !item.name) return;
    const icon = VALID_CAD_ICONS.has(item.icon) ? item.icon : 'part';
    if (item.isMate) {
      if (seenMates.has(item.name)) return;
      seenMates.add(item.name);
      /** @type {AssemblyMateEntry} */
      const mateEntry = { name: item.name, mateType: item.kind, icon };
      if (item.suppressed) mateEntry.suppressed = true;
      mates.push(mateEntry);

      /** @type {FeatureTreeNode} */
      const mateNode = {
        id: `mate-${mateNodes.length}`,
        name: item.name,
        kind: item.kind,
        icon
      };
      if (item.suppressed) mateNode.suppressed = true;
      mateNodes.push(mateNode);
    } else {
      if (seenFeatures.has(item.name)) return;
      seenFeatures.add(item.name);
      /** @type {FeatureTreeNode} */
      const node = {
        id: `feat-${featureNodes.length}`,
        name: item.name,
        kind: item.kind,
        icon
      };
      if (item.suppressed) node.suppressed = true;
      featureNodes.push(node);
    }
  }

  /** @param {any} root */
  function walkXml(root) {
    if (!root) return;
    const tag = stripNs(root.tag || root.name || '').toLowerCase();

    if (tag === 'swconfiguration' || tag === 'configuration') {
      const cfgName = getAttrCI(root, ['swname', 'name', 'configurationname']);
      const activeStr = getAttrCI(root, ['swmostrecentconfiguration', 'active', 'isactive', 'current']);
      const isActive = activeStr ? /^(true|1|yes)$/i.test(activeStr.trim()) : false;
      if (cfgName) addConfig(cfgName, isActive);
    } else if (tag === 'swfeature' || tag === 'feature' || tag === 'swmate' || tag === 'mate') {
      const itemName = getAttrCI(root, ['swname', 'name']);
      if (itemName && !isNoiseString(itemName)) {
        const typeHint = getAttrCI(root, ['type', 'kind', 'swtype', 'matetype']);
        const supStr = getAttrCI(root, ['suppressed', 'issuppressed', 'swsuppressed', 'swsuppressionstate']);
        const suppressed = supStr ? /^(true|1|yes|suppressed)$/i.test(supStr.trim()) : false;
        const classified = classifyFromXmlHint(itemName.trim(), typeHint, tag === 'swmate' || tag === 'mate');
        if (classified) {
          if (suppressed) classified.suppressed = true;
          addClassifiedItem(classified);
        }
      }
    }

    if (Array.isArray(root.children)) {
      for (let i = 0; i < root.children.length; i++) {
        walkXml(root.children[i]);
      }
    }
  }

  // 1. Inspect provided xmlDoc or COMPINSTANCETREE block
  if (xmlDoc && typeof xmlDoc === 'object') {
    try {
      walkXml(xmlDoc);
    } catch {
      // ignore malformed xmlDoc
    }
  }

  if (!Array.isArray(blocks) || blocks.length === 0) {
    const { nodes, stats } = organizeSolidWorksFeatureHierarchy(featureNodes, mateNodes);
    const source = (nodes.length > 0 || mates.length > 0 || configurations.length > 0) ? 'sw_streams' : 'none';
    return { nodes, mates, configurations, source, stats };
  }

  // Bucket relevant blocks by stream priority: Definition -> History -> Header2 -> Config-*
  /** @type {Array<{ name: string, inflate: () => Uint8Array }>} */
  const definitionBlocks = [];
  /** @type {Array<{ name: string, inflate: () => Uint8Array }>} */
  const historyBlocks = [];
  /** @type {Array<{ name: string, inflate: () => Uint8Array }>} */
  const header2Blocks = [];
  /** @type {Array<{ block: { name: string, inflate: () => Uint8Array }, base: string }>} */
  const configBlocks = [];
  /** @type {Array<{ name: string, inflate: () => Uint8Array }>} */
  const treeXmlBlocks = [];

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (!blk || typeof blk.name !== 'string' || typeof blk.inflate !== 'function') continue;
    const norm = normalizePath(blk.name);
    const base = baseFileName(norm);
    const lowerBase = base.toLowerCase();
    const lowerPath = norm.toLowerCase();

    if (lowerPath === 'swxmlcontents/compinstancetree' || lowerBase === 'compinstancetree') {
      treeXmlBlocks.push(blk);
    } else if (lowerBase === 'definition' || lowerBase === 'definition__zlb') {
      definitionBlocks.push(blk);
    } else if (lowerBase === 'history' || lowerBase === 'history__zlb') {
      historyBlocks.push(blk);
    } else if (lowerBase === 'header2' || lowerBase === 'header2__zlb') {
      header2Blocks.push(blk);
    } else if (/^config-\d+(?:__zlb)?$/i.test(lowerBase)) {
      configBlocks.push({ block: blk, base: base.replace(/__zlb$/i, '') });
    }
  }

  // Parse COMPINSTANCETREE from blocks if xmlDoc wasn't already supplied
  if (!xmlDoc) {
    for (let i = 0; i < treeXmlBlocks.length; i++) {
      try {
        const raw = toUint8View(treeXmlBlocks[i].inflate());
        if (!raw || raw.length === 0) continue;
        const text = decodeStreamText(raw).trim();
        if (!text) continue;
        const xmlIdx = text.search(/<\?xml|<[A-Za-z_]/);
        if (xmlIdx >= 0) {
          const parsed = parseXml(xmlIdx > 0 ? text.slice(xmlIdx) : text);
          walkXml(parsed);
        }
      } catch {
        // ignore malformed COMPINSTANCETREE
      }
    }
  }

  // 2. Scan Definition, then History, then Header2 for features & mates
  const featureStreams = definitionBlocks.concat(historyBlocks, header2Blocks);
  for (let b = 0; b < featureStreams.length; b++) {
    let raw = null;
    try {
      raw = toUint8View(featureStreams[b].inflate());
    } catch {
      continue;
    }
    if (!raw || raw.length === 0) continue;

    // If Header2 contains XML configuration records, parse them too
    const isHeader2 = header2Blocks.includes(featureStreams[b]);
    if (isHeader2) {
      try {
        const txt = decodeStreamText(raw);
        if (txt.includes('<Configuration') || txt.includes('<swConfiguration')) {
          const xmlIdx = txt.search(/<\?xml|<[A-Za-z_]/);
          if (xmlIdx >= 0) walkXml(parseXml(txt.slice(xmlIdx)));
        }
      } catch {
        // ignore
      }
    }

    const strings = scanUtf16Strings(raw);
    for (let s = 0; s < strings.length; s++) {
      const str = strings[s].text;
      const classified = classifyFeatureOrMate(str);
      if (classified) {
        addClassifiedItem(classified);
      } else if (isHeader2 && configMap.size === 0 && /^Default$/i.test(str.trim())) {
        addConfig(str.trim(), true);
      }
    }
  }

  // 3. Scan Contents/Config-N blocks (also infer configs if COMPINSTANCETREE/Header2 didn't supply them)
  const hadPrimaryConfigs = configMap.size > 0;
  for (let c = 0; c < configBlocks.length; c++) {
    const { block, base } = configBlocks[c];
    let raw = null;
    try {
      raw = toUint8View(block.inflate());
    } catch {
      raw = null;
    }
    let foundCfgNameInStream = false;
    if (raw && raw.length > 0) {
      const strings = scanUtf16Strings(raw);
      for (let s = 0; s < strings.length; s++) {
        const str = strings[s].text.trim();
        const classified = classifyFeatureOrMate(str);
        if (classified) {
          addClassifiedItem(classified);
        } else if (
          !foundCfgNameInStream &&
          !hadPrimaryConfigs &&
          !isNoiseString(str) &&
          str.length >= 2 &&
          str.length <= 64 &&
          /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/.test(str)
        ) {
          addConfig(str, c === 0);
          foundCfgNameInStream = true;
        }
      }
    }
    if (!foundCfgNameInStream && !hadPrimaryConfigs) {
      addConfig(base, c === 0);
    }
  }

  const { nodes, stats } = organizeSolidWorksFeatureHierarchy(featureNodes, mateNodes);

  const hasData = nodes.length > 0 || mates.length > 0 || configurations.length > 0;
  return {
    nodes,
    mates,
    configurations,
    source: hasData ? 'sw_streams' : 'none',
    stats
  };
}
