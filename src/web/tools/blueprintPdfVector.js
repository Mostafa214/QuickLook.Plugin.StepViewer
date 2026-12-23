/**
 * QuickLook CAD Studio v4.5 - True Vector PDF 1.4 Exporter
 * Pure zero-dependency ES2022 module converting a BlueprintDocIR into a
 * multi-layer vector PDF 1.4 byte stream with WinAnsi typography and optional
 * embedded JPEG XObjects.
 */

const MM_TO_PT = 72 / 25.4;
const BEZIER_KAPPA = 0.5522847498;

/** @type {Readonly<Record<string, [number, number]>>} */
const PAPER_DIMENSIONS_MM = Object.freeze({
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420]
});

/** @type {Readonly<Record<number, number>>} */
const WINANSI_CP1252_EXTRA = Object.freeze({
  0x20AC: 0x80, // €
  0x201A: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201E: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02C6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8A, // Š
  0x2039: 0x8B, // ‹
  0x0152: 0x8C, // Œ
  0x017D: 0x8E, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201C: 0x93, // “
  0x201D: 0x94, // ”
  0x2022: 0x95, // •
  0x02DC: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9A, // š
  0x203A: 0x9B, // ›
  0x0153: 0x9C, // œ
  0x017E: 0x9E, // ž
  0x0178: 0x9F  // Ÿ
});

/**
 * @typedef {Object} BlueprintPaperSpec
 * @property {'A4'|'A3'|'A2'|string} [id]
 * @property {'landscape'|'portrait'|string} [orientation]
 * @property {number} widthMm
 * @property {number} heightMm
 * @property {number} svgWidth
 * @property {number} svgHeight
 * @property {number} [pxPerMm]
 */

/**
 * @typedef {Object} BlueprintThemeSpec
 * @property {'paper'|'blueprint'|'dark'|string} [id]
 * @property {string} [bg]
 * @property {string} [fg]
 * @property {string} [hidden]
 * @property {string} [centerline]
 * @property {string} [border]
 * @property {string} [accent]
 */

/**
 * @typedef {Object} BlueprintLineSegment
 * @property {number} x1
 * @property {number} y1
 * @property {number} x2
 * @property {number} y2
 * @property {number} w
 * @property {string} [color]
 * @property {boolean} [arrowStart]
 * @property {boolean} [arrowEnd]
 */

/**
 * @typedef {Object} BlueprintArrowItem
 * @property {number} x1
 * @property {number} y1
 * @property {number} x2
 * @property {number} y2
 * @property {number} x3
 * @property {number} y3
 * @property {string} [color]
 * @property {string} [layer]
 */

/**
 * @typedef {Object} BlueprintCircle
 * @property {number} cx
 * @property {number} cy
 * @property {number} r
 * @property {number} [w]
 * @property {string} layer
 * @property {string} [color]
 */

/**
 * @typedef {Object} BlueprintTextItem
 * @property {number} x
 * @property {number} y
 * @property {string} text
 * @property {number} size
 * @property {boolean} [bold]
 * @property {'start'|'middle'|'end'} [align]
 * @property {string} [color]
 * @property {string} layer
 */

/**
 * @typedef {Object} BlueprintRectItem
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {string} [fill]
 * @property {string} [stroke]
 * @property {number} [strokeWidth]
 * @property {string} layer
 * @property {boolean} [isDimMask]
 */

/**
 * @typedef {Object} BlueprintQrRect
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 */

/**
 * @typedef {Object} BlueprintImageItem
 * @property {number} x
 * @property {number} y
 * @property {number} w
 * @property {number} h
 * @property {string} dataUrl
 * @property {'iso_realview'|'logo'|string} role
 */

/**
 * @typedef {Object} BlueprintLayersIR
 * @property {BlueprintLineSegment[]} [border]
 * @property {BlueprintLineSegment[]} [visible]
 * @property {BlueprintLineSegment[]} [hidden]
 * @property {BlueprintLineSegment[]} [centerline]
 * @property {BlueprintLineSegment[]} [dimensions]
 * @property {BlueprintArrowItem[]} [arrows]
 * @property {BlueprintCircle[]} [circles]
 * @property {BlueprintTextItem[]} [texts]
 * @property {BlueprintRectItem[]} [rects]
 * @property {BlueprintQrRect[]} [qrRects]
 * @property {BlueprintImageItem[]} [images]
 */

/**
 * @typedef {Object} BlueprintDocIR
 * @property {BlueprintPaperSpec} paper
 * @property {BlueprintThemeSpec} [theme]
 * @property {string} [scaleStr]
 * @property {number} [scaleRatio]
 * @property {'first'|'third'|string} [projection]
 * @property {string} [unit]
 * @property {{ id?: string, factor?: number, label?: string, decimals?: number }} [unitMeta]
 * @property {BlueprintLayersIR} layers
 */

/**
 * @typedef {Object} VectorPdfOptions
 * @property {Record<string, string>} [jpegDataUrls]
 */

/**
 * Format a floating-point number cleanly for PDF operators (avoids scientific notation and -0).
 * @param {number} n
 * @param {number} [decimals]
 * @returns {string}
 */
function fmtPdfNum(n, decimals = 4) {
  const v = Number.isFinite(n) ? n : 0;
  const fixed = v.toFixed(decimals);
  const trimmed = fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * Parse a CSS hex or rgb()/rgba() string into normalized [r, g, b] in [0, 1],
 * or null if explicitly 'none'/'transparent'.
 * @param {string | undefined | null} cssColor
 * @param {string} [fallbackHex]
 * @returns {[number, number, number] | null}
 */
function parseCssColorToRgb(cssColor, fallbackHex = '#000000') {
  const raw = typeof cssColor === 'string' ? cssColor.trim() : '';
  if (!raw) {
    return fallbackHex ? parseCssColorToRgb(fallbackHex, '') : null;
  }
  const lower = raw.toLowerCase();
  if (lower === 'none' || lower === 'transparent') return null;
  if (lower === 'black') return [0, 0, 0];
  if (lower === 'white') return [1, 1, 1];

  if (lower.startsWith('#')) {
    const hex = lower.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      if (hex.length === 4 && hex[3] === '0') return null;
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    } else if (hex.length === 6 || hex.length === 8) {
      if (hex.length === 8 && parseInt(hex.slice(6, 8), 16) === 0) return null;
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r / 255, g / 255, b / 255];
      }
    }
  }

  const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)\s*[,\s]\s*([0-9.]+)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(raw);
  if (rgbMatch) {
    if (rgbMatch[4] !== undefined) {
      const alphaStr = rgbMatch[4];
      const alpha = alphaStr.endsWith('%') ? parseFloat(alphaStr) / 100 : parseFloat(alphaStr);
      if (Number.isFinite(alpha) && alpha <= 0) return null;
    }
    const clamp = (/** @type {number} */ v) => Math.max(0, Math.min(1, v / 255));
    return [
      clamp(parseFloat(rgbMatch[1])),
      clamp(parseFloat(rgbMatch[2])),
      clamp(parseFloat(rgbMatch[3]))
    ];
  }

  return fallbackHex ? parseCssColorToRgb(fallbackHex, '') : null;
}

/**
 * @param {[number, number, number]} rgb
 * @returns {string}
 */
function formatPdfRgb(rgb) {
  return `${fmtPdfNum(rgb[0], 4)} ${fmtPdfNum(rgb[1], 4)} ${fmtPdfNum(rgb[2], 4)}`;
}

/**
 * Decode a base64 JPEG data URL into raw JPEG bytes.
 * Returns null for non-JPEG or malformed inputs.
 * @param {string} dataUrl
 * @returns {Uint8Array | null}
 */
function decodeJpegDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const cleanB64 = match[1].replace(/\s+/g, '');
  if (!cleanB64) return null;

  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    const buf = NodeBuffer.from(cleanB64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  }
  if (typeof atob === 'function') {
    const bin = atob(cleanB64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return null;
}

/**
 * Walk JPEG markers locally to extract width, height, and component count from SOF0..SOF15.
 * @param {Uint8Array} bytes
 * @returns {{ width: number, height: number, components: number } | null}
 */
function parseJpegSofInfo(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) {
    return null;
  }
  let i = 2;
  while (i < bytes.length - 1) {
    if (bytes[i] !== 0xFF) {
      i++;
      continue;
    }
    while (i < bytes.length && bytes[i] === 0xFF) i++;
    if (i >= bytes.length) break;

    const marker = bytes[i++];
    if (marker === 0xDA || marker === 0xD9) break;
    if ((marker >= 0xD0 && marker <= 0xD8) || marker === 0x01 || marker === 0x00) continue;

    if (i + 1 >= bytes.length) break;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > bytes.length) break;

    const isSof = marker >= 0xC0 && marker <= 0xCF &&
      marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
    if (isSof && segLen >= 7) {
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      const components = segLen >= 8 ? bytes[i + 7] : 3;
      if (width > 0 && height > 0) {
        return { width, height, components };
      }
      return null;
    }
    i += segLen;
  }
  return null;
}

/**
 * Encode arbitrary Unicode text into a 7-bit-ASCII PDF literal string body using WinAnsi octal escapes.
 * @param {string} text
 * @returns {string}
 */
function encodePdfWinAnsiText(text) {
  const src = String(text ?? '').replace(/[\r\n\t]+/g, ' ');
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const code = src.charCodeAt(i);

    if (ch === '\\' || ch === '(' || ch === ')') {
      out += '\\' + ch;
      continue;
    }
    if (code >= 0x20 && code <= 0x7E) {
      out += ch;
      continue;
    }
    if (ch === '\u00D8' || ch === '\u2205') {
      out += '\\330';
      continue;
    }
    if (ch === '\u00F8') {
      out += '\\370';
      continue;
    }
    if (ch === '\u00D7') {
      out += '\\327';
      continue;
    }
    if (ch === '\u00B1') {
      out += '\\261';
      continue;
    }
    if (ch === '\u00B0') {
      out += '\\260';
      continue;
    }
    if (ch === '\u00B5' || ch === '\u03BC') {
      out += '\\265';
      continue;
    }
    if (ch === '\u00B2') {
      out += '\\262';
      continue;
    }
    if (ch === '\u00B3') {
      out += '\\263';
      continue;
    }
    if (ch === '\u2013' || ch === '\u2014' || ch === '\u2212') {
      out += '-';
      continue;
    }
    const extraWinAnsi = WINANSI_CP1252_EXTRA[code];
    if (extraWinAnsi !== undefined) {
      out += '\\' + extraWinAnsi.toString(8).padStart(3, '0');
      continue;
    }
    if (code >= 0xA0 && code <= 0xFF) {
      out += '\\' + code.toString(8).padStart(3, '0');
      continue;
    }
    out += '?';
  }
  return out;
}

/**
 * Estimate Helvetica / Helvetica-Bold string width in PDF points for horizontal text alignment.
 * @param {string} text
 * @param {number} fontSizePt
 * @param {boolean} bold
 * @returns {number}
 */
function estimateHelveticaWidthPt(text, fontSizePt, bold) {
  const s = String(text ?? '');
  let units = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === ' ') units += 0.278;
    else if ('!.,:;|ilIjtfr\'"`'.includes(ch)) units += 0.28;
    else if ('MWm@%'.includes(ch) || ch === '\u00D8' || ch === '\u2205') units += 0.84;
    else if (ch >= 'A' && ch <= 'Z') units += 0.67;
    else if (ch >= '0' && ch <= '9') units += 0.556;
    else units += 0.54;
  }
  return units * fontSizePt * (bold ? 1.05 : 1.0);
}

/**
 * Resolve page dimensions in millimeters, using explicit paper.widthMm/heightMm when finite.
 * @param {BlueprintPaperSpec} paper
 * @returns {{ widthMm: number, heightMm: number, svgWidth: number, svgHeight: number }}
 */
function resolvePaperMetrics(paper) {
  const id = String(paper?.id || 'A3').toUpperCase();
  const orient = paper?.orientation === 'portrait' ? 'portrait' : 'landscape';
  const preset = PAPER_DIMENSIONS_MM[id] || PAPER_DIMENSIONS_MM.A3;
  const fallbackW = orient === 'portrait' ? preset[1] : preset[0];
  const fallbackH = orient === 'portrait' ? preset[0] : preset[1];

  const widthMm = Number(paper?.widthMm) > 0 ? Number(paper.widthMm) : fallbackW;
  const heightMm = Number(paper?.heightMm) > 0 ? Number(paper.heightMm) : fallbackH;
  const svgWidth = Number(paper?.svgWidth) > 0 ? Number(paper.svgWidth) : 1200;
  const svgHeight = Number(paper?.svgHeight) > 0
    ? Number(paper.svgHeight)
    : svgWidth * (heightMm / widthMm);

  return { widthMm, heightMm, svgWidth, svgHeight };
}

/**
 * Resolve default stroke/fill color for a named blueprint layer.
 * @param {string} layer
 * @param {BlueprintThemeSpec} theme
 * @returns {string}
 */
function resolveLayerDefaultColor(layer, theme) {
  const key = String(layer || '').toLowerCase();
  if (key === 'border') return theme.border || theme.fg || '#000000';
  if (key === 'centerline') return theme.centerline || '#dc2626';
  if (key === 'hidden') return theme.hidden || '#64748b';
  if (key === 'dimensions') return theme.accent || theme.fg || '#000000';
  return theme.fg || '#000000';
}

/**
 * Resolve dash pattern string for a named blueprint layer.
 * @param {string} layer
 * @returns {string}
 */
function resolveLayerDash(layer) {
  const key = String(layer || '').toLowerCase();
  if (key === 'centerline') return '[10 2.5 2 2.5] 0 d';
  if (key === 'hidden') return '[4 3] 0 d';
  return '[] 0 d';
}

/**
 * Convert a BlueprintDocIR into a valid PDF 1.4 byte array (`Uint8Array`).
 * @param {BlueprintDocIR} doc
 * @param {VectorPdfOptions} [options]
 * @returns {Uint8Array}
 */
export function buildVectorPdfBytes(doc, options = {}) {
  if (!doc || !doc.paper || !doc.layers) {
    throw new Error('Invalid BlueprintDocIR: expected paper and layers');
  }

  const { widthMm, heightMm, svgWidth } = resolvePaperMetrics(doc.paper);
  const pageWidthPt = widthMm * MM_TO_PT;
  const pageHeightPt = heightMm * MM_TO_PT;
  const scalePt = pageWidthPt / svgWidth;

  const pdfX = (/** @type {number} */ x) => x * scalePt;
  const pdfY = (/** @type {number} */ y) => pageHeightPt - y * scalePt;

  const theme = doc.theme || {
    id: 'paper',
    bg: '#ffffff',
    fg: '#0f172a',
    hidden: '#64748b',
    centerline: '#dc2626',
    border: '#0f172a',
    accent: '#ea580c'
  };
  const layers = doc.layers;

  /** @type {Array<{ name: string, bytes: Uint8Array, width: number, height: number, colorSpace: string }>} */
  const xObjects = [];
  /** @type {string[]} */
  const streamOps = [];

  // 1. Sheet background fill
  const bgRgb = parseCssColorToRgb(theme.bg, '#ffffff') || [1, 1, 1];
  streamOps.push(`${formatPdfRgb(bgRgb)} rg`);
  streamOps.push(`0 0 ${fmtPdfNum(pageWidthPt, 2)} ${fmtPdfNum(pageHeightPt, 2)} re f`);

  // 2. Embedded JPEG XObjects drawn underneath vector frames
  const imageItems = Array.isArray(layers.images) ? layers.images : [];
  const jpegOverrides = options?.jpegDataUrls;
  for (let i = 0; i < imageItems.length; i++) {
    const img = imageItems[i];
    if (!img) continue;
    const overrideUrl = jpegOverrides && typeof jpegOverrides[img.role] === 'string'
      ? jpegOverrides[img.role]
      : '';
    const candidateUrl = overrideUrl || img.dataUrl;
    const jpegBytes = decodeJpegDataUrl(candidateUrl);
    if (!jpegBytes) continue;
    const sof = parseJpegSofInfo(jpegBytes);
    if (!sof) continue;
    if (!(img.w > 0 && img.h > 0)) continue;

    const imName = `Im${xObjects.length}`;
    const colorSpace = sof.components === 1
      ? '/DeviceGray'
      : (sof.components === 4 ? '/DeviceCMYK' : '/DeviceRGB');
    xObjects.push({ name: imName, bytes: jpegBytes, width: sof.width, height: sof.height, colorSpace });

    const xPt = pdfX(img.x);
    const wPt = img.w * scalePt;
    const hPt = img.h * scalePt;
    const yBottomPt = pageHeightPt - (img.y + img.h) * scalePt;
    streamOps.push(`q ${fmtPdfNum(wPt)} 0 0 ${fmtPdfNum(hPt)} ${fmtPdfNum(xPt)} ${fmtPdfNum(yBottomPt)} cm /${imName} Do Q`);
  }

  // Track graphics state across vector operations to avoid redundant state writes
  let activeDash = '';
  let activeStrokeColor = '';
  let activeFillColor = '';
  let activeLineWidth = '';

  const setDash = (/** @type {string} */ dash) => {
    if (activeDash !== dash) {
      streamOps.push(dash);
      activeDash = dash;
    }
  };
  const setStrokeRgb = (/** @type {[number, number, number]} */ rgb) => {
    const s = formatPdfRgb(rgb);
    if (activeStrokeColor !== s) {
      streamOps.push(`${s} RG`);
      activeStrokeColor = s;
    }
  };
  const setFillRgb = (/** @type {[number, number, number]} */ rgb) => {
    const s = formatPdfRgb(rgb);
    if (activeFillColor !== s) {
      streamOps.push(`${s} rg`);
      activeFillColor = s;
    }
  };
  const setLineWidthPt = (/** @type {number} */ lwPt) => {
    const clamped = lwPt > 0 ? lwPt : 0.25 * scalePt;
    const s = fmtPdfNum(clamped);
    if (activeLineWidth !== s) {
      streamOps.push(`${s} w`);
      activeLineWidth = s;
    }
  };

  streamOps.push('1 J 1 j');

  // 3. Base rectangles (border, titleblock, view frames). Dimension mask rects
  // are deferred until after dimension lines so strokes never slice through text.
  const rects = Array.isArray(layers.rects) ? layers.rects : [];
  /** @type {BlueprintRectItem[]} */
  const baseRects = [];
  /** @type {BlueprintRectItem[]} */
  const dimMaskRects = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!r || !(r.w > 0 && r.h > 0)) continue;
    const layerKey = String(r.layer || '').toLowerCase();
    if (r.isDimMask === true || layerKey === 'dimensions' || layerKey === 'dimension') {
      dimMaskRects.push(r);
    } else {
      baseRects.push(r);
    }
  }

  /** @param {BlueprintRectItem[]} list */
  const emitRects = (list) => {
    if (list.length === 0) return;
    setDash('[] 0 d');
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      const fillRgb = r.fill ? parseCssColorToRgb(r.fill, '') : null;
      const strokeRgb = r.stroke ? parseCssColorToRgb(r.stroke, '') : null;
      if (!fillRgb && !strokeRgb) continue;

      const rx = pdfX(r.x);
      const ry = pageHeightPt - (r.y + r.h) * scalePt;
      const rw = r.w * scalePt;
      const rh = r.h * scalePt;

      if (fillRgb) setFillRgb(fillRgb);
      if (strokeRgb) {
        setStrokeRgb(strokeRgb);
        setLineWidthPt((Number(r.strokeWidth) > 0 ? Number(r.strokeWidth) : 1) * scalePt);
      }

      const op = fillRgb && strokeRgb ? 'B' : (fillRgb ? 'f' : 'S');
      streamOps.push(`${fmtPdfNum(rx)} ${fmtPdfNum(ry)} ${fmtPdfNum(rw)} ${fmtPdfNum(rh)} re ${op}`);
    }
  };

  emitRects(baseRects);

  /**
   * Emit a filled triangular arrowhead anchored at tip (tipX, tipY) pointing along (dirX, dirY).
   * @param {number} tipX
   * @param {number} tipY
   * @param {number} dirX
   * @param {number} dirY
   * @param {number} lengthPx
   * @param {number} halfWidthPx
   * @param {[number, number, number]} rgb
   */
  const emitVectorArrowhead = (tipX, tipY, dirX, dirY, lengthPx, halfWidthPx, rgb) => {
    const len = Math.hypot(dirX, dirY);
    if (!(len > 1e-6)) return;
    const ux = dirX / len;
    const uy = dirY / len;
    const bx = tipX - ux * lengthPx;
    const by = tipY - uy * lengthPx;
    const nx = -uy * halfWidthPx;
    const ny = ux * halfWidthPx;
    setFillRgb(rgb);
    streamOps.push(
      `${fmtPdfNum(pdfX(tipX))} ${fmtPdfNum(pdfY(tipY))} m ` +
      `${fmtPdfNum(pdfX(bx + nx))} ${fmtPdfNum(pdfY(by + ny))} l ` +
      `${fmtPdfNum(pdfX(bx - nx))} ${fmtPdfNum(pdfY(by - ny))} l f`
    );
  };

  // 4. Line layers in canonical CAD stack order
  /** @type {Array<{ key: 'border'|'centerline'|'hidden'|'visible'|'dimensions', dash: string }>} */
  const lineLayerOrder = [
    { key: 'border', dash: '[] 0 d' },
    { key: 'centerline', dash: '[10 2.5 2 2.5] 0 d' },
    { key: 'hidden', dash: '[4 3] 0 d' },
    { key: 'visible', dash: '[] 0 d' },
    { key: 'dimensions', dash: '[] 0 d' }
  ];

  /** @type {Array<{ x1: number, y1: number, x2: number, y2: number, arrowStart?: boolean, arrowEnd?: boolean, rgb: [number, number, number], arrowLen: number, arrowHalfW: number }>} */
  const segArrows = [];

  for (let l = 0; l < lineLayerOrder.length; l++) {
    const { key, dash } = lineLayerOrder[l];
    const segs = Array.isArray(layers[key]) ? layers[key] : [];
    if (segs.length === 0) continue;

    const defaultColor = resolveLayerDefaultColor(key, theme);
    setDash(dash);

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      if (!seg) continue;
      const rgb = parseCssColorToRgb(seg.color || defaultColor, defaultColor);
      if (!rgb) continue;

      const lineW = Number(seg.w) > 0 ? Number(seg.w) : 1;
      setStrokeRgb(rgb);
      setLineWidthPt(lineW * scalePt);
      streamOps.push(
        `${fmtPdfNum(pdfX(seg.x1))} ${fmtPdfNum(pdfY(seg.y1))} m ${fmtPdfNum(pdfX(seg.x2))} ${fmtPdfNum(pdfY(seg.y2))} l S`
      );
      if (key === 'dimensions' && (seg.arrowStart || seg.arrowEnd)) {
        const segLen = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
        const arrowLen = Math.max(4, Math.min(7.5, segLen * 0.25));
        const arrowHalfW = arrowLen * 0.34;
        segArrows.push({
          x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2,
          arrowStart: Boolean(seg.arrowStart), arrowEnd: Boolean(seg.arrowEnd),
          rgb, arrowLen, arrowHalfW
        });
      }
    }
  }

  // 4b. Filled vector arrowheads on dimension and leader lines
  const explicitArrows = Array.isArray(layers.arrows) ? layers.arrows : [];
  if (explicitArrows.length > 0 || segArrows.length > 0) {
    setDash('[] 0 d');
    for (let i = 0; i < explicitArrows.length; i++) {
      const ar = explicitArrows[i];
      if (!ar) continue;
      const defaultColor = resolveLayerDefaultColor(ar.layer || 'dimensions', theme);
      const rgb = parseCssColorToRgb(ar.color || defaultColor, defaultColor);
      if (!rgb) continue;
      setFillRgb(rgb);
      streamOps.push(
        `${fmtPdfNum(pdfX(ar.x1))} ${fmtPdfNum(pdfY(ar.y1))} m ` +
        `${fmtPdfNum(pdfX(ar.x2))} ${fmtPdfNum(pdfY(ar.y2))} l ` +
        `${fmtPdfNum(pdfX(ar.x3))} ${fmtPdfNum(pdfY(ar.y3))} l f`
      );
    }
    for (let i = 0; i < segArrows.length; i++) {
      const sa = segArrows[i];
      const dx = sa.x2 - sa.x1;
      const dy = sa.y2 - sa.y1;
      if (sa.arrowStart) {
        emitVectorArrowhead(sa.x1, sa.y1, -dx, -dy, sa.arrowLen, sa.arrowHalfW, sa.rgb);
      }
      if (sa.arrowEnd) {
        emitVectorArrowhead(sa.x2, sa.y2, dx, dy, sa.arrowLen, sa.arrowHalfW, sa.rgb);
      }
    }
  }

  // 4c. Dimension background mask boxes drawn strictly after dimension lines
  // and before text so lines never strike through dimension numbers.
  emitRects(dimMaskRects);

  // 5. Circles (4-segment cubic Bezier approximation)
  const circles = Array.isArray(layers.circles) ? layers.circles : [];
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    if (!c || !(c.r > 0)) continue;
    const defaultColor = resolveLayerDefaultColor(c.layer, theme);
    const rgb = parseCssColorToRgb(c.color || defaultColor, defaultColor);
    if (!rgb) continue;

    setDash(resolveLayerDash(c.layer));
    setStrokeRgb(rgb);
    setLineWidthPt((Number(c.w) > 0 ? Number(c.w) : 1) * scalePt);

    const cxPt = pdfX(c.cx);
    const cyPt = pdfY(c.cy);
    const rPt = c.r * scalePt;
    const k = BEZIER_KAPPA * rPt;

    streamOps.push(`${fmtPdfNum(cxPt + rPt)} ${fmtPdfNum(cyPt)} m`);
    streamOps.push(`${fmtPdfNum(cxPt + rPt)} ${fmtPdfNum(cyPt + k)} ${fmtPdfNum(cxPt + k)} ${fmtPdfNum(cyPt + rPt)} ${fmtPdfNum(cxPt)} ${fmtPdfNum(cyPt + rPt)} c`);
    streamOps.push(`${fmtPdfNum(cxPt - k)} ${fmtPdfNum(cyPt + rPt)} ${fmtPdfNum(cxPt - rPt)} ${fmtPdfNum(cyPt + k)} ${fmtPdfNum(cxPt - rPt)} ${fmtPdfNum(cyPt)} c`);
    streamOps.push(`${fmtPdfNum(cxPt - rPt)} ${fmtPdfNum(cyPt - k)} ${fmtPdfNum(cxPt - k)} ${fmtPdfNum(cyPt - rPt)} ${fmtPdfNum(cxPt)} ${fmtPdfNum(cyPt - rPt)} c`);
    streamOps.push(`${fmtPdfNum(cxPt + k)} ${fmtPdfNum(cyPt - rPt)} ${fmtPdfNum(cxPt + rPt)} ${fmtPdfNum(cyPt - k)} ${fmtPdfNum(cxPt + rPt)} ${fmtPdfNum(cyPt)} c`);
    streamOps.push('S');
  }

  // 6. QR modules
  const qrRects = Array.isArray(layers.qrRects) ? layers.qrRects : [];
  if (qrRects.length > 0) {
    const qrRgb = parseCssColorToRgb(theme.fg || '#0f172a', '#0f172a') || [0.0588, 0.0902, 0.1647];
    setFillRgb(qrRgb);
    for (let i = 0; i < qrRects.length; i++) {
      const qr = qrRects[i];
      if (!qr || !(qr.w > 0 && qr.h > 0)) continue;
      const qx = pdfX(qr.x);
      const qy = pageHeightPt - (qr.y + qr.h) * scalePt;
      const qw = qr.w * scalePt;
      const qh = qr.h * scalePt;
      streamOps.push(`${fmtPdfNum(qx)} ${fmtPdfNum(qy)} ${fmtPdfNum(qw)} ${fmtPdfNum(qh)} re f`);
    }
  }

  // 7. Texts (reset dash first)
  const texts = Array.isArray(layers.texts) ? layers.texts : [];
  if (texts.length > 0) {
    setDash('[] 0 d');
    for (let i = 0; i < texts.length; i++) {
      const t = texts[i];
      if (!t || t.text === undefined || t.text === null) continue;
      const rawText = String(t.text);
      if (!rawText) continue;

      const defaultColor = resolveLayerDefaultColor(t.layer, theme);
      const rgb = parseCssColorToRgb(t.color || defaultColor, theme.fg || '#000000');
      if (!rgb) continue;

      setFillRgb(rgb);
      const fontSizePt = Math.max(1, (Number(t.size) > 0 ? Number(t.size) : 10) * scalePt);
      const isBold = Boolean(t.bold);
      const fontRef = isBold ? '/F2' : '/F1';

      let txPt = pdfX(t.x);
      if (t.align === 'middle' || t.align === 'end') {
        const widthPt = estimateHelveticaWidthPt(rawText, fontSizePt, isBold);
        txPt -= t.align === 'middle' ? widthPt * 0.5 : widthPt;
      }
      const tyPt = pdfY(t.y);
      const encoded = encodePdfWinAnsiText(rawText);

      streamOps.push(
        `BT ${fontRef} ${fmtPdfNum(fontSizePt)} Tf ${fmtPdfNum(txPt)} ${fmtPdfNum(tyPt)} Td (${encoded}) Tj ET`
      );
    }
  }

  // Assemble PDF 1.4 binary chunks with exact byte-offset tracking
  const enc = new TextEncoder();
  /** @type {Uint8Array[]} */
  const chunks = [];
  /** @type {number[]} */
  const offsets = [];
  let currentOffset = 0;

  const addString = (/** @type {string} */ str) => {
    const bytes = enc.encode(str);
    chunks.push(bytes);
    currentOffset += bytes.length;
  };
  const addBytes = (/** @type {Uint8Array} */ bytes) => {
    chunks.push(bytes);
    currentOffset += bytes.length;
  };

  addString('%PDF-1.4\n');
  addBytes(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));

  const contentBytes = enc.encode(streamOps.join('\n') + '\n');
  const xObjDictEntries = xObjects.map((x, idx) => `/${x.name} ${7 + idx} 0 R`).join(' ');
  const xObjDict = xObjects.length > 0 ? ` /XObject << ${xObjDictEntries} >>` : '';

  // Object 1: Catalog
  offsets.push(currentOffset);
  addString('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Object 2: Pages
  offsets.push(currentOffset);
  addString('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  // Object 3: Page
  offsets.push(currentOffset);
  addString(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidthPt.toFixed(2)} ${pageHeightPt.toFixed(2)}] ` +
    `/Resources << /Font << /F1 5 0 R /F2 6 0 R >>${xObjDict} >> /Contents 4 0 R >>\nendobj\n`
  );

  // Object 4: Page content stream
  offsets.push(currentOffset);
  addString(`4 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
  addBytes(contentBytes);
  addString('endstream\nendobj\n');

  // Object 5: /F1 Helvetica (WinAnsiEncoding)
  offsets.push(currentOffset);
  addString('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n');

  // Object 6: /F2 Helvetica-Bold (WinAnsiEncoding)
  offsets.push(currentOffset);
  addString('6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n');

  // Objects 7+: Embedded JPEG Image XObjects
  for (let i = 0; i < xObjects.length; i++) {
    const xObj = xObjects[i];
    const objId = 7 + i;
    offsets.push(currentOffset);
    addString(
      `${objId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${xObj.width} /Height ${xObj.height} ` +
      `/ColorSpace ${xObj.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${xObj.bytes.length} >>\nstream\n`
    );
    addBytes(xObj.bytes);
    addString('\nendstream\nendobj\n');
  }

  // Exact byte-offset xref table
  const startXref = currentOffset;
  addString(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (let i = 0; i < offsets.length; i++) {
    addString(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  addString(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`);

  const result = new Uint8Array(currentOffset);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    result.set(chunks[i], pos);
    pos += chunks[i].length;
  }
  return result;
}

/**
 * Convert a BlueprintDocIR into a `data:application/pdf;base64,...` URI.
 * Works safely in both Browser (`btoa`) and Node.js (`globalThis.Buffer`).
 * @param {BlueprintDocIR} doc
 * @param {VectorPdfOptions} [options]
 * @returns {string}
 */
export function buildVectorPdfDataUrl(doc, options = {}) {
  const bytes = buildVectorPdfBytes(doc, options);
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    const b64 = NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    return `data:application/pdf;base64,${b64}`;
  }
  if (typeof btoa === 'function') {
    const CHUNK_SIZE = 0x8000;
    /** @type {string[]} */
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
      const sub = bytes.subarray(i, i + CHUNK_SIZE);
      parts.push(String.fromCharCode(...sub));
    }
    return `data:application/pdf;base64,${btoa(parts.join(''))}`;
  }
  throw new Error('Base64 encoder is unavailable in this environment');
}
