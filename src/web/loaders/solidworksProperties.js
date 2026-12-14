/**
 * Clean-Room SolidWorks Custom Properties, Mass Properties, Configurations & OLE2 Summary Parser
 *
 * Extracts document/configuration custom properties, `ISolidWorksInformation` mass/version data,
 * and MS-OLEPS `\x05SummaryInformation` / `\x05DocumentSummaryInformation` fallbacks from
 * Modern (2015+) and Legacy (<=2014 OLE2) SolidWorks container blocks.
 *
 * Pure ES module with bounds-checked binary parsing (never throws on malformed input).
 */
import { parseXml } from '../core/xmlParser.js';

/**
 * @typedef {Object} SavedMassProperties
 * @property {number|null} massGrams
 * @property {number|null} volumeMm3
 * @property {number|null} areaMm2
 * @property {[number, number, number]|null} comMm
 */

/**
 * @typedef {Object} CustomPropertyEntry
 * @property {string} name
 * @property {string} value
 * @property {string} scope
 */

/**
 * @typedef {Object} ConfigurationInfo
 * @property {string} name
 * @property {boolean} isActive
 * @property {string} [description]
 */

/**
 * @typedef {Object} SolidWorksMetadata
 * @property {string|null} solidWorksVersion
 * @property {string|null} partNo
 * @property {string|null} description
 * @property {string|null} material
 * @property {string|null} revision
 * @property {string|null} author
 * @property {SavedMassProperties|null} savedMassProperties
 * @property {CustomPropertyEntry[]} customProperties
 * @property {ConfigurationInfo[]} configurations
 */

/**
 * @typedef {Object} ContainerBlock
 * @property {string} name
 * @property {() => Uint8Array} inflate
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
function readI16LE(bytes, off) {
  const v = readU16LE(bytes, off);
  return v >= 0x8000 ? v - 0x10000 : v;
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

/** @param {Uint8Array} bytes @param {number} off */
function readI32LE(bytes, off) {
  if (off < 0 || off + 4 > bytes.length) return 0;
  return (
    bytes[off] |
    (bytes[off + 1] << 8) |
    (bytes[off + 2] << 16) |
    (bytes[off + 3] << 24)
  ) | 0;
}

/** @param {Uint8Array} bytes @param {number} start @param {number} byteLen */
function decodeUtf16LE(bytes, start, byteLen) {
  const end = Math.min(bytes.length, start + Math.max(0, byteLen));
  let s = '';
  for (let i = start; i + 1 < end; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (code === 0) break;
    s += String.fromCharCode(code);
  }
  return s;
}

/** @param {Uint8Array} bytes */
function decodeUtf8(bytes) {
  if (!bytes || bytes.length === 0) return '';
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // fallback below
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** @param {Uint8Array} bytes */
function decodeLatin1(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

/**
 * BOM-aware UTF-16LE / UTF-8 decoder for SolidWorks XML and text streams.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decodeStreamText(bytes) {
  if (!bytes || bytes.length === 0) return '';
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    const end = bytes.length;
    let out = '';
    for (let i = 2; i + 1 < end; i += 2) {
      const ch = bytes[i] | (bytes[i + 1] << 8);
      if (ch !== 0) out += String.fromCharCode(ch);
    }
    return out;
  }
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return decodeUtf8(bytes.subarray(3)).replace(/\u0000/g, '');
  }
  const sampleLen = Math.min(bytes.length, 512);
  const pairs = Math.floor(sampleLen / 2);
  let evenPrintable = 0;
  let oddZero = 0;
  for (let i = 0; i < pairs; i++) {
    if (bytes[i * 2] >= 0x20 && bytes[i * 2] <= 0x7E) evenPrintable++;
    if (bytes[i * 2 + 1] === 0x00) oddZero++;
  }
  if (pairs >= 4 && oddZero / pairs > 0.45 && evenPrintable / pairs > 0.3) {
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const ch = bytes[i] | (bytes[i + 1] << 8);
      if (ch !== 0) out += String.fromCharCode(ch);
    }
    return out;
  }
  return decodeUtf8(bytes).replace(/\u0000/g, '');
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

/** @param {string} rawText @returns {any|null} */
function safeParseXmlRoot(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  let text = rawText.trim();
  if (!text) return null;
  const xmlIdx = text.search(/<\?xml|<[A-Za-z_][A-Za-z0-9_:-]*[\s>]/);
  if (xmlIdx < 0) return null;
  if (xmlIdx > 0) text = text.slice(xmlIdx);
  const doc = parseXml(text);
  if (!doc || !Array.isArray(doc.children) || doc.children.length === 0) return null;
  return doc;
}

/** @param {any} node @returns {string} */
function getNodeDirectOrFirstChildText(node) {
  if (!node) return '';
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      const ch = node.children[i];
      if (!ch) continue;
      const t = (ch.text || '').trim();
      if (t) return t;
      const nested = getNodeDirectOrFirstChildText(ch);
      if (nested) return nested;
    }
  }
  return (node.text || '').trim();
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

/**
 * Determine custom properties scope from block path or return null if not a custom property stream.
 * @param {string} normPath
 * @returns {string|null}
 */
function detectCustomPropertyScope(normPath) {
  const base = baseFileName(normPath);
  const lowerPath = normPath.toLowerCase();
  const lowerBase = base.toLowerCase();

  if (lowerPath === 'docprops/custom.xml' || lowerBase === 'custom.xml') {
    return 'document';
  }
  const cfgXml = base.match(/^config-(.+)-properties\.xml$/i);
  if (cfgXml && cfgXml[1]) {
    return cfgXml[1];
  }
  if (lowerPath === 'swxmlcontents/customproperties' || lowerBase === 'customproperties') {
    return 'document';
  }
  const swCfg = base.match(/^config-(.+)-customproperties$/i) || base.match(/^customproperties[-_](.+)$/i);
  if (swCfg && swCfg[1]) {
    return swCfg[1];
  }
  return null;
}

/**
 * Parse custom properties from OOXML `custom.xml` / `Config-*-Properties.xml` or SolidWorks XML.
 * @param {string} text
 * @param {string} defaultScope
 * @returns {CustomPropertyEntry[]}
 */
function parseCustomPropertiesXml(text, defaultScope) {
  const doc = safeParseXmlRoot(text);
  if (!doc) return [];

  /** @type {CustomPropertyEntry[]} */
  const out = [];

  /** @param {any} node @param {string} currentScope */
  function visit(node, currentScope) {
    if (!node) return;
    const tag = stripNs(node.name).toLowerCase();

    if (tag === 'configuration' || tag === 'swconfiguration' || tag === 'config') {
      const cfgName = getAttrCI(node, ['name', 'swname', 'configuration', 'config']);
      const nextScope = cfgName ? cfgName.trim() : currentScope;
      if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) visit(node.children[i], nextScope);
      }
      return;
    }

    if (tag === 'property' || tag === 'swproperty' || tag === 'customproperty') {
      let propName = getAttrCI(node, ['name', 'propname', 'key']);
      if (!propName && Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
          const ch = node.children[i];
          if (ch && stripNs(ch.name).toLowerCase() === 'name') {
            propName = (ch.text || '').trim();
            break;
          }
        }
      }
      if (!propName || !propName.trim()) return;

      const attrScope = getAttrCI(node, ['configuration', 'scope', 'config']);
      const scope = (attrScope && attrScope.trim()) ? attrScope.trim() : currentScope;

      const valAttr = getAttrCI(node, ['value', 'val']);
      const evalAttr = getAttrCI(node, ['evaluatedvalue', 'resolvedvalue']);
      let val = (evalAttr !== null && evalAttr.trim() && (!valAttr || !valAttr.trim() || /^\$PRP:/i.test(valAttr.trim())))
        ? evalAttr
        : (valAttr !== null ? valAttr : evalAttr);
      if (val === null && Array.isArray(node.children)) {
        // Check explicit <Value>/<EvaluatedValue> or OOXML <vt:*> element
        for (let i = 0; i < node.children.length; i++) {
          const ch = node.children[i];
          if (!ch) continue;
          const chTag = stripNs(ch.name).toLowerCase();
          if (chTag === 'name') continue;
          if (chTag === 'value' || chTag === 'evaluatedvalue' || chTag === 'resolvedvalue' ||
              chTag === 'lpwstr' || chTag === 'lpstr' || chTag === 'bstr' ||
              chTag === 'i4' || chTag === 'i2' || chTag === 'ui4' || chTag === 'ui2' ||
              chTag === 'r8' || chTag === 'r4' || chTag === 'bool' ||
              chTag === 'filetime' || chTag === 'date') {
            val = (ch.text || '').trim();
            break;
          }
        }
        if (val === null) {
          val = getNodeDirectOrFirstChildText(node);
        }
      }
      if (val === null) {
        val = (node.text || '').trim();
      }

      out.push({
        name: propName.trim(),
        value: String(val).trim(),
        scope
      });
      return;
    }

    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i++) {
        visit(node.children[i], currentScope);
      }
    }
  }

  visit(doc, defaultScope);
  return out;
}

/** @param {string} raw @returns {{ value: number, unit: string }|null} */
function parseNumberAndUnit(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const m = trimmed.match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)(?:\s*([A-Za-z°µ^0-9/²³_-]+))?/);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val)) return null;
  return {
    value: val,
    unit: m[2] ? m[2].trim().toLowerCase() : ''
  };
}

/** @param {string|null} unit @param {'mass'|'volume'|'area'|'length'} kind @param {string} tagName */
function unitScaleToCanonical(unit, kind, tagName) {
  const u = (unit || '').toLowerCase().replace(/\s+/g, '');
  const t = (tagName || '').toLowerCase();

  if (kind === 'mass') {
    if (u === 'g' || u === 'gram' || u === 'grams') return 1;
    if (u === 'kg' || u === 'kilogram' || u === 'kilograms') return 1000;
    if (u === 'mg' || u === 'milligram' || u === 'milligrams') return 0.001;
    if (u === 'lb' || u === 'lbs' || u === 'lbm' || u === 'pound' || u === 'pounds') return 453.59237;
    if (u === 'oz' || u === 'ounce' || u === 'ounces') return 28.349523125;
    if (t.endsWith('grams') || t === 'massg') return 1;
    if (t.endsWith('kg')) return 1000;
    return 1000; // SI kg -> g
  }

  if (kind === 'volume') {
    if (u === 'mm^3' || u === 'mm3' || u === 'mm³' || u === 'mm') return 1;
    if (u === 'cm^3' || u === 'cm3' || u === 'cm³' || u === 'cc' || u === 'cm') return 1000;
    if (u === 'm^3' || u === 'm3' || u === 'm³' || u === 'm') return 1e9;
    if (u === 'in^3' || u === 'in3' || u === 'in³' || u === 'in' || u === 'inch' || u === 'inches') return 16387.064;
    if (t.includes('mm3')) return 1;
    if (t.includes('cm3')) return 1000;
    return 1e9; // SI m^3 -> mm^3
  }

  if (kind === 'area') {
    if (u === 'mm^2' || u === 'mm2' || u === 'mm²' || u === 'mm') return 1;
    if (u === 'cm^2' || u === 'cm2' || u === 'cm²' || u === 'cm') return 100;
    if (u === 'm^2' || u === 'm2' || u === 'm²' || u === 'm') return 1e6;
    if (u === 'in^2' || u === 'in2' || u === 'in²' || u === 'in' || u === 'inch' || u === 'inches') return 645.16;
    if (t.includes('mm2')) return 1;
    if (t.includes('cm2')) return 100;
    return 1e6; // SI m^2 -> mm^2
  }

  // length (CoM -> mm)
  if (u === 'mm' || u === 'millimeter' || u === 'millimeters' || u === 'millimetre' || u === 'millimetres') return 1;
  if (u === 'cm' || u === 'centimeter' || u === 'centimeters') return 10;
  if (u === 'm' || u === 'meter' || u === 'meters' || u === 'metre' || u === 'metres') return 1000;
  if (u === 'in' || u === 'inch' || u === 'inches') return 25.4;
  if (t.endsWith('mm')) return 1;
  if (t.endsWith('cm')) return 10;
  return 1000; // SI m -> mm
}

/** @param {any} node @param {string|null} inheritedUnit @param {'mass'|'volume'|'area'} kind */
function extractScalarProp(node, inheritedUnit, kind) {
  if (!node) return null;
  const tagName = stripNs(node.name);
  const rawAttr = getAttrCI(node, ['value', 'val']);
  const rawStr = rawAttr !== null ? rawAttr : (node.text || '').trim();
  const parsed = parseNumberAndUnit(rawStr);
  if (!parsed) return null;

  const explicitUnit = getAttrCI(node, ['unit', 'units', 'uom', `${kind}unit`]) || parsed.unit || inheritedUnit;
  const scale = unitScaleToCanonical(explicitUnit, kind, tagName);
  const out = parsed.value * scale;
  return Number.isFinite(out) ? out : null;
}

/** @param {any} node @param {string|null} inheritedLengthUnit @returns {[number, number, number]|null} */
function extractComProp(node, inheritedLengthUnit) {
  if (!node) return null;
  const tagName = stripNs(node.name);
  const nodeUnit = getAttrCI(node, ['unit', 'units', 'uom', 'lengthunit']) || inheritedLengthUnit;

  // 1. Attributes X, Y, Z
  const ax = getAttrCI(node, ['x']);
  const ay = getAttrCI(node, ['y']);
  const az = getAttrCI(node, ['z']);
  if (ax !== null && ay !== null && az !== null) {
    const px = parseNumberAndUnit(ax);
    const py = parseNumberAndUnit(ay);
    const pz = parseNumberAndUnit(az);
    if (px && py && pz) {
      const sx = unitScaleToCanonical(px.unit || nodeUnit, 'length', tagName);
      const sy = unitScaleToCanonical(py.unit || nodeUnit, 'length', tagName);
      const sz = unitScaleToCanonical(pz.unit || nodeUnit, 'length', tagName);
      return [px.value * sx, py.value * sy, pz.value * sz];
    }
  }

  // 2. Child <X>, <Y>, <Z> elements
  if (Array.isArray(node.children) && node.children.length > 0) {
    /** @type {Record<string, { value: number, scale: number }>} */
    const axes = {};
    for (let i = 0; i < node.children.length; i++) {
      const ch = node.children[i];
      if (!ch) continue;
      const chTag = stripNs(ch.name).toLowerCase();
      if (chTag === 'x' || chTag === 'y' || chTag === 'z') {
        const valStr = getAttrCI(ch, ['value', 'val']) || (ch.text || '').trim();
        const p = parseNumberAndUnit(valStr);
        if (p) {
          const chUnit = getAttrCI(ch, ['unit', 'units', 'uom']) || p.unit || nodeUnit;
          axes[chTag] = { value: p.value, scale: unitScaleToCanonical(chUnit, 'length', tagName) };
        }
      }
    }
    if (axes.x && axes.y && axes.z) {
      return [
        axes.x.value * axes.x.scale,
        axes.y.value * axes.y.scale,
        axes.z.value * axes.z.scale
      ];
    }
  }

  // 3. Space/comma/semicolon-separated numbers in text or value attribute
  const raw = getAttrCI(node, ['value', 'val']) || (node.text || '').trim();
  if (raw) {
    const nums = raw.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
    if (nums && nums.length >= 3) {
      const x = parseFloat(nums[0]);
      const y = parseFloat(nums[1]);
      const z = parseFloat(nums[2]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        const unitMatch = raw.match(/\b(mm|cm|m|in|inch|inches)\b/i);
        const effUnit = nodeUnit || (unitMatch ? unitMatch[1] : null);
        const s = unitScaleToCanonical(effUnit, 'length', tagName);
        return [x * s, y * s, z * s];
      }
    }
  }

  return null;
}

/**
 * Parse `ISolidWorksInformation.xml` or `ISolidWorksInformation` stream.
 * @param {string} text
 */
function parseISolidWorksInformation(text) {
  /** @type {{ solidWorksVersion: string|null, material: string|null, savedMassProperties: SavedMassProperties|null, configurations: ConfigurationInfo[] }} */
  const res = {
    solidWorksVersion: null,
    material: null,
    savedMassProperties: null,
    configurations: []
  };
  if (!text || typeof text !== 'string') return res;

  const doc = safeParseXmlRoot(text);
  if (doc) {
    /** @type {SavedMassProperties|null} */
    let activeMassProps = null;
    /** @type {SavedMassProperties|null} */
    let fallbackMassProps = null;

    /** @param {any} mpNode @returns {SavedMassProperties|null} */
    function parseMassContainer(mpNode) {
      let massUnit = getAttrCI(mpNode, ['massunit', 'unit', 'units']);
      let lengthUnit = getAttrCI(mpNode, ['lengthunit', 'unit', 'units']);
      let volumeUnit = getAttrCI(mpNode, ['volumeunit', 'unit', 'units']) || lengthUnit;
      let areaUnit = getAttrCI(mpNode, ['areaunit', 'unit', 'units']) || lengthUnit;

      /** @type {number|null} */
      let massGrams = null;
      /** @type {number|null} */
      let volumeMm3 = null;
      /** @type {number|null} */
      let areaMm2 = null;
      /** @type {[number, number, number]|null} */
      let comMm = null;

      // Read sibling unit tags first if present
      if (Array.isArray(mpNode.children)) {
        for (let i = 0; i < mpNode.children.length; i++) {
          const ch = mpNode.children[i];
          if (!ch) continue;
          const t = stripNs(ch.name).toLowerCase();
          const txt = (ch.text || '').trim();
          if (!txt) continue;
          if (t === 'massunit') massUnit = txt;
          else if (t === 'lengthunit') lengthUnit = txt;
          else if (t === 'volumeunit') volumeUnit = txt;
          else if (t === 'areaunit') areaUnit = txt;
          else if (t === 'units') {
            massUnit = getAttrCI(ch, ['mass']) || massUnit;
            lengthUnit = getAttrCI(ch, ['length']) || lengthUnit;
            volumeUnit = getAttrCI(ch, ['volume']) || volumeUnit;
            areaUnit = getAttrCI(ch, ['area']) || areaUnit;
          }
        }
        for (let i = 0; i < mpNode.children.length; i++) {
          const ch = mpNode.children[i];
          if (!ch) continue;
          const t = stripNs(ch.name).toLowerCase();
          if (t === 'mass' || t === 'massgrams' || t === 'masskg') {
            massGrams = extractScalarProp(ch, massUnit, 'mass');
          } else if (t === 'volume' || t === 'volumemm3' || t === 'volumecm3') {
            volumeMm3 = extractScalarProp(ch, volumeUnit || lengthUnit, 'volume');
          } else if (t === 'surfacearea' || t === 'area' || t === 'areamm2' || t === 'surfaceareamm2') {
            areaMm2 = extractScalarProp(ch, areaUnit || lengthUnit, 'area');
          } else if (t === 'centerofmass' || t === 'centerofmassmm' || t === 'com' || t === 'centroid') {
            comMm = extractComProp(ch, lengthUnit);
          }
        }
      }

      if (massGrams === null && volumeMm3 === null && areaMm2 === null && comMm === null) {
        return null;
      }
      return { massGrams, volumeMm3, areaMm2, comMm };
    }

    /** @param {any} node @param {boolean} inInactiveConfig */
    function walk(node, inInactiveConfig) {
      if (!node) return;
      const tag = stripNs(node.name).toLowerCase();

      // Version tags / attributes
      if (!res.solidWorksVersion) {
        const attrVer = getAttrCI(node, ['appversion', 'solidworksversion', 'swversion']);
        if (attrVer && attrVer.trim()) {
          res.solidWorksVersion = attrVer.trim();
        } else if (tag === 'appversion' || tag === 'solidworksversion' || tag === 'swversion' || tag === 'applicationversion') {
          const txt = (node.text || '').trim();
          if (txt) res.solidWorksVersion = txt;
        } else if (tag === 'appname' || tag === 'application') {
          const txt = (node.text || '').trim();
          if (/solidworks/i.test(txt)) res.solidWorksVersion = txt;
        }
      }

      // Material tag
      if (!res.material && (tag === 'material' || tag === 'swmaterial')) {
        const matName = getAttrCI(node, ['name', 'value']) || (node.text || '').trim();
        if (matName && matName.trim() && !/^<\s*not specified\s*>$/i.test(matName.trim())) {
          res.material = matName.trim();
        }
      }

      // Configurations
      let childInactive = inInactiveConfig;
      if (tag === 'configuration' || tag === 'swconfiguration') {
        const cfgName = getAttrCI(node, ['name', 'swname']);
        const activeStr = getAttrCI(node, ['active', 'isactive', 'current', 'swmostrecentconfiguration']);
        const isActive = activeStr ? /^(true|1|yes)$/i.test(activeStr.trim()) : false;
        const desc = getAttrCI(node, ['description', 'comment']);
        if (cfgName && cfgName.trim()) {
          /** @type {ConfigurationInfo} */
          const cfgObj = { name: cfgName.trim(), isActive };
          if (desc && desc.trim()) cfgObj.description = desc.trim();
          res.configurations.push(cfgObj);
        }
        childInactive = !isActive && activeStr !== null;
      }

      // Mass properties
      if (tag === 'massproperties' || tag === 'massprops') {
        const parsedMp = parseMassContainer(node);
        if (parsedMp) {
          if (!inInactiveConfig && !activeMassProps) activeMassProps = parsedMp;
          if (!fallbackMassProps) fallbackMassProps = parsedMp;
        }
        return;
      }

      // Loose top-level mass tags outside <MassProperties>
      if (tag === 'mass' || tag === 'volume' || tag === 'surfacearea' || tag === 'centerofmass') {
        if (!fallbackMassProps) fallbackMassProps = { massGrams: null, volumeMm3: null, areaMm2: null, comMm: null };
        if (tag === 'mass' && fallbackMassProps.massGrams === null) {
          fallbackMassProps.massGrams = extractScalarProp(node, null, 'mass');
        } else if (tag === 'volume' && fallbackMassProps.volumeMm3 === null) {
          fallbackMassProps.volumeMm3 = extractScalarProp(node, null, 'volume');
        } else if (tag === 'surfacearea' && fallbackMassProps.areaMm2 === null) {
          fallbackMassProps.areaMm2 = extractScalarProp(node, null, 'area');
        } else if (tag === 'centerofmass' && fallbackMassProps.comMm === null) {
          fallbackMassProps.comMm = extractComProp(node, null);
        }
      }

      if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
          walk(node.children[i], childInactive);
        }
      }
    }

    walk(doc, false);
    if (activeMassProps) {
      res.savedMassProperties = activeMassProps;
    } else if (
      fallbackMassProps &&
      (fallbackMassProps.massGrams !== null ||
        fallbackMassProps.volumeMm3 !== null ||
        fallbackMassProps.areaMm2 !== null ||
        fallbackMassProps.comMm !== null)
    ) {
      res.savedMassProperties = fallbackMassProps;
    }
  }

  // Fallback text scan for SolidWorks version if XML lacked it
  if (!res.solidWorksVersion) {
    const verMatch = text.match(/SOLIDWORKS\s+\d{4}(?:\s+SP\d+(?:\.\d+)?)?/i);
    if (verMatch) {
      res.solidWorksVersion = verMatch[0].trim();
    }
  }

  return res;
}

/**
 * Pure-JS MS-OLEPS (OLE2 Property Set) reader for `\x05SummaryInformation`
 * and `\x05DocumentSummaryInformation` (including Section 1 User-Defined Properties).
 *
 * @param {Uint8Array} bytes
 */
export function parseOle2PropertySet(bytes) {
  /** @type {{ sections: Array<{ fmtidHead: number, props: Map<number, any>, dictionary: Map<number, string> }> }} */
  const out = { sections: [] };
  if (!bytes || bytes.length < 28) return out;

  // ByteOrder 0xFFFE
  if (readU16LE(bytes, 0) !== 0xFFFE) return out;

  const numSections = readU32LE(bytes, 24);
  if (numSections === 0 || numSections > 16) return out;
  if (28 + numSections * 20 > bytes.length) return out;

  for (let s = 0; s < numSections; s++) {
    const fmtOff = 28 + s * 20;
    const fmtidHead = readU32LE(bytes, fmtOff);
    const secOff = readU32LE(bytes, fmtOff + 16);
    if (secOff < 28 || secOff + 8 > bytes.length) continue;

    const secSize = readU32LE(bytes, secOff);
    const numProps = readU32LE(bytes, secOff + 4);
    if (numProps > 4096) continue;
    if (secOff + 8 + numProps * 8 > bytes.length) continue;

    const secEnd = secSize > 8 && secOff + secSize <= bytes.length
      ? secOff + secSize
      : bytes.length;

    /** @type {Array<{ pid: number, valOff: number }>} */
    const entries = [];
    for (let p = 0; p < numProps; p++) {
      const pid = readU32LE(bytes, secOff + 8 + p * 8);
      const rel = readU32LE(bytes, secOff + 8 + p * 8 + 4);
      const valOff = secOff + rel;
      if (rel >= 8 && valOff + 4 <= secEnd) {
        entries.push({ pid, valOff });
      }
    }

    // Detect codepage (PID 1) first so dictionary & VT_LPSTR decode accurately
    let codePage = 1252;
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].pid === 1 && entries[i].valOff + 6 <= secEnd) {
        const vt = readU16LE(bytes, entries[i].valOff);
        if (vt === 0x0002 || vt === 0x0012 || vt === 0x0003 || vt === 0x0013) {
          codePage = readU16LE(bytes, entries[i].valOff + 4);
        }
        break;
      }
    }

    /** @type {Map<number, string>} */
    const dictionary = new Map();
    /** @type {Map<number, any>} */
    const props = new Map();

    // Parse Dictionary (PID 0) if present
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].pid !== 0) continue;
      let dPos = entries[i].valOff;
      if (dPos + 4 > secEnd) break;
      const dictCount = readU32LE(bytes, dPos);
      dPos += 4;
      const safeCount = Math.min(dictCount, 2048);
      for (let d = 0; d < safeCount; d++) {
        if (dPos + 8 > secEnd) break;
        const dictPid = readU32LE(bytes, dPos);
        const nameLen = readU32LE(bytes, dPos + 4);
        dPos += 8;
        if (nameLen === 0 || nameLen > 1024) break;
        if (codePage === 1200) {
          const byteLen = nameLen * 2;
          if (dPos + byteLen > secEnd) break;
          const name = decodeUtf16LE(bytes, dPos, byteLen).replace(/\u0000+$/, '');
          if (name) dictionary.set(dictPid, name);
          const padded = (byteLen + 3) & ~3;
          dPos += padded;
        } else {
          if (dPos + nameLen > secEnd) break;
          const slice = bytes.subarray(dPos, dPos + nameLen);
          const name = (codePage === 65001 ? decodeUtf8(slice) : decodeLatin1(slice)).replace(/\u0000+$/, '');
          if (name) dictionary.set(dictPid, name);
          dPos += nameLen;
        }
      }
      break;
    }

    // Parse typed property values
    for (let i = 0; i < entries.length; i++) {
      const { pid, valOff } = entries[i];
      if (pid === 0 || valOff + 4 > secEnd) continue;
      const vt = readU16LE(bytes, valOff);
      const dataOff = valOff + 4;

      if (vt === 0x001E) {
        // VT_LPSTR: u32 byteLen + chars
        if (dataOff + 4 > secEnd) continue;
        const byteLen = readU32LE(bytes, dataOff);
        if (byteLen === 0 || byteLen > 65536) continue;
        const end = Math.min(secEnd, dataOff + 4 + byteLen);
        const slice = bytes.subarray(dataOff + 4, end);
        const str = (codePage === 65001 ? decodeUtf8(slice) : decodeLatin1(slice)).replace(/\u0000+$/, '').trim();
        props.set(pid, str);
      } else if (vt === 0x001F) {
        // VT_LPWSTR: u32 charCount + UTF-16LE chars
        if (dataOff + 4 > secEnd) continue;
        const charCount = readU32LE(bytes, dataOff);
        if (charCount === 0 || charCount > 32768) continue;
        const byteLen = Math.min(secEnd - (dataOff + 4), charCount * 2);
        if (byteLen <= 0) continue;
        const str = decodeUtf16LE(bytes, dataOff + 4, byteLen).replace(/\u0000+$/, '').trim();
        props.set(pid, str);
      } else if (vt === 0x0003 || vt === 0x0016) {
        // VT_I4 / VT_INT
        if (dataOff + 4 <= secEnd) props.set(pid, readI32LE(bytes, dataOff));
      } else if (vt === 0x0013 || vt === 0x0017) {
        // VT_UI4 / VT_UINT
        if (dataOff + 4 <= secEnd) props.set(pid, readU32LE(bytes, dataOff));
      } else if (vt === 0x0002) {
        // VT_I2
        if (dataOff + 2 <= secEnd) props.set(pid, readI16LE(bytes, dataOff));
      } else if (vt === 0x0012) {
        // VT_UI2
        if (dataOff + 2 <= secEnd) props.set(pid, readU16LE(bytes, dataOff));
      } else if (vt === 0x0005) {
        // VT_R8
        if (dataOff + 8 <= secEnd) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + dataOff, 8);
          const v = dv.getFloat64(0, true);
          if (Number.isFinite(v)) props.set(pid, v);
        }
      } else if (vt === 0x0004) {
        // VT_R4
        if (dataOff + 4 <= secEnd) {
          const dv = new DataView(bytes.buffer, bytes.byteOffset + dataOff, 4);
          const v = dv.getFloat32(0, true);
          if (Number.isFinite(v)) props.set(pid, v);
        }
      } else if (vt === 0x000B) {
        // VT_BOOL
        if (dataOff + 2 <= secEnd) props.set(pid, readU16LE(bytes, dataOff) !== 0);
      }
    }

    out.sections.push({ fmtidHead, props, dictionary });
  }

  return out;
}

/**
 * Map a custom property name to a standard SolidWorks metadata field key if applicable.
 * @param {string} propName
 * @returns {'partNo'|'description'|'material'|'revision'|'author'|null}
 */
function mapStandardField(propName) {
  const norm = String(propName || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (norm === 'partno' || norm === 'partnumber' || norm === 'number') return 'partNo';
  if (norm === 'description') return 'description';
  if (norm === 'material') return 'material';
  if (norm === 'revision' || norm === 'rev') return 'revision';
  if (norm === 'author' || norm === 'drawnby' || norm === 'createdby') return 'author';
  return null;
}

/**
 * Extract SolidWorks custom properties, mass properties, configurations, and OLE2 summary metadata
 * from container blocks (`readBlocks(bytes)`).
 *
 * @param {ContainerBlock[]} blocks
 * @returns {SolidWorksMetadata}
 */
export function extractSolidWorksProperties(blocks) {
  /** @type {SolidWorksMetadata} */
  const metadata = {
    solidWorksVersion: null,
    partNo: null,
    description: null,
    material: null,
    revision: null,
    author: null,
    savedMassProperties: null,
    customProperties: [],
    configurations: []
  };

  if (!Array.isArray(blocks) || blocks.length === 0) {
    return metadata;
  }

  /** @type {CustomPropertyEntry[]} */
  const xmlProps = [];
  /** @type {CustomPropertyEntry[]} */
  const oleProps = [];
  /** @type {{ title: string|null, author: string|null, comments: string|null, lastSavedBy: string|null, appName: string|null }} */
  const summaryFallback = {
    title: null,
    author: null,
    comments: null,
    lastSavedBy: null,
    appName: null
  };

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    if (!blk || typeof blk.name !== 'string' || typeof blk.inflate !== 'function') continue;

    const normPath = normalizePath(blk.name);
    const base = baseFileName(normPath);
    const lowerBase = base.toLowerCase();
    const lowerPath = normPath.toLowerCase();

    let rawBytes = null;
    try {
      rawBytes = toUint8View(blk.inflate());
    } catch {
      continue;
    }
    if (!rawBytes || rawBytes.length === 0) continue;

    // 1. Custom & configuration XML properties
    const propScope = detectCustomPropertyScope(normPath);
    if (propScope !== null) {
      try {
        const text = decodeStreamText(rawBytes);
        const parsed = parseCustomPropertiesXml(text, propScope);
        for (let p = 0; p < parsed.length; p++) xmlProps.push(parsed[p]);
      } catch {
        // ignore malformed custom properties stream
      }
      continue;
    }

    // 2. ISolidWorksInformation
    if (
      lowerPath === 'docprops/isolidworksinformation.xml' ||
      lowerBase === 'isolidworksinformation.xml' ||
      lowerBase === 'isolidworksinformation' ||
      lowerBase === 'isolidworksinformation__zlb'
    ) {
      try {
        const text = decodeStreamText(rawBytes);
        const info = parseISolidWorksInformation(text);
        if (info.solidWorksVersion && !metadata.solidWorksVersion) {
          metadata.solidWorksVersion = info.solidWorksVersion;
        }
        if (info.material && !metadata.material) {
          metadata.material = info.material;
        }
        if (info.savedMassProperties && !metadata.savedMassProperties) {
          metadata.savedMassProperties = info.savedMassProperties;
        }
        for (let c = 0; c < info.configurations.length; c++) {
          const cfg = info.configurations[c];
          if (!metadata.configurations.some((x) => x.name.toLowerCase() === cfg.name.toLowerCase())) {
            metadata.configurations.push(cfg);
          }
        }
      } catch {
        // ignore malformed ISolidWorksInformation
      }
      continue;
    }

    // 3. OLE2 \x05SummaryInformation
    if (lowerBase === '\x05summaryinformation' || lowerBase === 'summaryinformation') {
      try {
        const ole = parseOle2PropertySet(rawBytes);
        for (let s = 0; s < ole.sections.length; s++) {
          const props = ole.sections[s].props;
          if (typeof props.get(2) === 'string' && props.get(2)) summaryFallback.title = props.get(2);
          if (typeof props.get(4) === 'string' && props.get(4)) summaryFallback.author = props.get(4);
          if (typeof props.get(6) === 'string' && props.get(6)) summaryFallback.comments = props.get(6);
          if (typeof props.get(8) === 'string' && props.get(8)) summaryFallback.lastSavedBy = props.get(8);
          if (typeof props.get(18) === 'string' && props.get(18)) summaryFallback.appName = props.get(18);
        }
      } catch {
        // ignore malformed SummaryInformation
      }
      continue;
    }

    // 4. OLE2 \x05DocumentSummaryInformation
    if (lowerBase === '\x05documentsummaryinformation' || lowerBase === 'documentsummaryinformation') {
      try {
        const ole = parseOle2PropertySet(rawBytes);
        for (let s = 0; s < ole.sections.length; s++) {
          const sec = ole.sections[s];
          const isUserDefined = s >= 1 || sec.fmtidHead === 0xD5CDD505 || sec.dictionary.size > 0;
          if (!isUserDefined) {
            const company = sec.props.get(15);
            if (typeof company === 'string' && company) {
              oleProps.push({ name: 'Company', value: company, scope: 'document' });
            }
          } else {
            sec.dictionary.forEach((propName, pid) => {
              if (pid < 2 || !sec.props.has(pid)) return;
              const rawVal = sec.props.get(pid);
              if (rawVal === undefined || rawVal === null) return;
              oleProps.push({
                name: propName,
                value: String(rawVal),
                scope: 'document'
              });
            });
          }
        }
      } catch {
        // ignore malformed DocumentSummaryInformation
      }
    }
  }

  // Merge customProperties (XML takes precedence over OLE2 fallbacks)
  /** @type {Set<string>} */
  const seenPropKeys = new Set();
  const combinedProps = xmlProps.concat(oleProps);
  for (let i = 0; i < combinedProps.length; i++) {
    const p = combinedProps[i];
    const dedupeKey = `${p.scope.toLowerCase()}::${p.name.toLowerCase()}`;
    if (seenPropKeys.has(dedupeKey)) continue;
    seenPropKeys.add(dedupeKey);
    metadata.customProperties.push(p);
  }

  // Surface SummaryInformation Comments / LastSavedBy when present and not duplicated
  if (summaryFallback.comments && !seenPropKeys.has('document::comments')) {
    seenPropKeys.add('document::comments');
    metadata.customProperties.push({ name: 'Comments', value: summaryFallback.comments, scope: 'document' });
  }
  if (summaryFallback.lastSavedBy && !seenPropKeys.has('document::lastsavedby')) {
    seenPropKeys.add('document::lastsavedby');
    metadata.customProperties.push({ name: 'LastSavedBy', value: summaryFallback.lastSavedBy, scope: 'document' });
  }

  const activeConfigName = (() => {
    const active = metadata.configurations.find((c) => c.isActive);
    return active ? active.name.toLowerCase() : null;
  })();

  // Standard field mapping priority:
  // 1) 'document' scope, 2) active configuration scope, 3) any other scope
  /** @type {CustomPropertyEntry[][]} */
  const tiers = [
    metadata.customProperties.filter((p) => p.scope.toLowerCase() === 'document'),
    activeConfigName
      ? metadata.customProperties.filter((p) => p.scope.toLowerCase() === activeConfigName)
      : [],
    metadata.customProperties
  ];

  // Remember ISolidWorksInformation material so unresolved "$PRP:..." doesn't mask it
  const infoMaterial = metadata.material;
  metadata.material = null;

  for (let t = 0; t < tiers.length; t++) {
    const list = tiers[t];
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p.value || !p.value.trim()) continue;
      const field = mapStandardField(p.name);
      if (!field) continue;
      if (field === 'material' && /^\$PRP:/i.test(p.value.trim()) && infoMaterial) continue;
      if (metadata[field] === null) {
        metadata[field] = p.value.trim();
      }
    }
  }

  if (metadata.material === null && infoMaterial) {
    metadata.material = infoMaterial;
  }

  // Apply SummaryInformation fallbacks
  if (metadata.description === null && summaryFallback.title) {
    metadata.description = summaryFallback.title;
  }
  if (metadata.author === null && summaryFallback.author) {
    metadata.author = summaryFallback.author;
  }
  if (metadata.solidWorksVersion === null && summaryFallback.appName && /solidworks/i.test(summaryFallback.appName)) {
    metadata.solidWorksVersion = summaryFallback.appName;
  }

  return metadata;
}
