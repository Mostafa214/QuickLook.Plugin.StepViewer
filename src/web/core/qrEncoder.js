/**
 * QuickLook CAD Studio v4.5 - Offline ISO/IEC 18004 QR Code Encoder (ES module)
 *
 * Powered by `uqr` (MIT, zero network calls) with integer-snapped canvas rendering
 * and merged-run vector SVG/PDF paths for crisp mobile camera scanning.
 */

import { encode } from 'uqr';
import { escapeXml } from './sanitize.js';

export const DEFAULT_QR_MAX_LENGTH = 512;
export const DEFAULT_QR_BORDER = 4;

/**
 * Clamp and normalize raw payload text for ISO/IEC 18004 QR encoding.
 * @param {unknown} text
 * @param {number} [maxLength]
 */
function normalizeQrPayload(text, maxLength = DEFAULT_QR_MAX_LENGTH) {
  const limit = Math.max(16, Math.min(2048, Number(maxLength) || DEFAULT_QR_MAX_LENGTH));
  const raw = text === null || text === undefined ? '' : String(text).trim();
  if (!raw) return 'CAD-SPEC';
  return raw.length > limit ? raw.slice(0, limit) : raw;
}

/**
 * Generate a square ISO/IEC 18004 QR boolean matrix (`true` = dark module).
 * Guarantees a 4-module light quiet zone by default (`border: 4`, `ecc: 'M'`).
 * @param {unknown} text
 * @param {{ ecc?: 'L'|'M'|'Q'|'H', border?: number, maxLength?: number }} [options]
 * @returns {{ size: number, version: number, border: number, payload: string, data: boolean[][] }}
 */
export function generateQrMatrix(text, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const payload = normalizeQrPayload(text, opts.maxLength);
  const border = opts.border !== undefined ? Math.max(0, Math.min(10, Math.round(Number(opts.border) || 0))) : DEFAULT_QR_BORDER;
  const ecc = opts.ecc === 'L' || opts.ecc === 'Q' || opts.ecc === 'H' ? opts.ecc : 'M';

  const encoded = encode(payload, { ecc, border });
  return {
    size: encoded.size,
    version: encoded.version,
    border,
    payload,
    data: encoded.data.map((row) => row.map((cell) => Boolean(cell)))
  };
}

/**
 * Build a clean scannable fallback passport payload when custom QR text is blank,
 * or return the user's custom URL/text verbatim (capped at 512 chars).
 * @param {{
 *   customText?: string,
 *   qrText?: string,
 *   text?: string,
 *   partName?: string,
 *   fileName?: string,
 *   format?: string,
 *   formatStandard?: string,
 *   envelope?: string,
 *   dimStr?: string,
 *   mass?: string,
 *   massLabel?: string,
 *   date?: string
 * }} [meta]
 */
export function buildPartPassportPayload(meta = {}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const explicit = [m.customText, m.qrText, m.text]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .find((v) => v.length > 0);
  if (explicit) {
    return normalizeQrPayload(explicit);
  }

  const partName = String(m.partName || m.fileName || 'CAD_Model').trim() || 'CAD_Model';
  const format = String(m.format || m.formatStandard || 'STEP').trim() || 'STEP';
  const envelope = String(m.envelope || m.dimStr || 'N/A').trim() || 'N/A';
  const mass = String(m.mass || m.massLabel || 'N/A').trim() || 'N/A';
  const date = String(m.date || new Date().toISOString().slice(0, 10)).trim();

  const summary = `CAD: ${partName} | ${format} | ${envelope} | ${mass} | ${date}`;
  return normalizeQrPayload(summary);
}

/**
 * Return merged horizontal dark-module rectangles inside `[x, x + boxSize] x [y, y + boxSize]`.
 * Ideal for direct emission in vector PDF (`T09`) and compact SVG groups.
 * @param {unknown} text
 * @param {number} x
 * @param {number} y
 * @param {number} boxSize
 * @param {{ ecc?: 'L'|'M'|'Q'|'H', border?: number, maxLength?: number }} [options]
 * @returns {Array<{ x: number, y: number, w: number, h: number }>}
 */
export function getQrRectangles(text, x, y, boxSize, options = {}) {
  const matrix = generateQrMatrix(text, options);
  const n = matrix.size;
  if (n <= 0 || !(boxSize > 0)) return [];

  const originX = Number(x) || 0;
  const originY = Number(y) || 0;
  const size = Number(boxSize);
  const mod = size / n;

  /** @type {Array<{ x: number, y: number, w: number, h: number }>} */
  const rects = [];

  for (let r = 0; r < n; r++) {
    const row = matrix.data[r];
    const ry = originY + r * mod;
    const rh = Math.min(originY + size - ry, mod);
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      const startCol = c;
      while (c < n && row[c]) c++;
      const rx = originX + startCol * mod;
      const maxW = originX + size - rx;
      const rw = Math.min(maxW, (c - startCol) * mod);
      if (rw > 0 && rh > 0) {
        rects.push({ x: rx, y: ry, w: rw, h: rh });
      }
    }
  }

  return rects;
}

/**
 * Draw an integer-pixel-aligned ISO 18004 QR code onto a 2D Canvas context
 * with zero anti-aliasing blur so cameras scan cleanly.
 * @param {CanvasRenderingContext2D} ctx
 * @param {unknown} text
 * @param {number} x
 * @param {number} y
 * @param {number} boxPx
 * @param {{
 *   fgColor?: string,
 *   bgColor?: string,
 *   borderColor?: string,
 *   borderWidth?: number,
 *   ecc?: 'L'|'M'|'Q'|'H',
 *   border?: number,
 *   maxLength?: number
 * }} [options]
 */
export function drawQrToCanvas(ctx, text, x, y, boxPx, options = {}) {
  if (!ctx) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const matrix = generateQrMatrix(text, opts);
  const n = matrix.size;
  const x0 = Math.round(Number(x) || 0);
  const y0 = Math.round(Number(y) || 0);
  const box = Math.max(n, Math.round(Number(boxPx) || n));

  const fgColor = opts.fgColor || '#0F172A';
  const bgColor = opts.bgColor || '#FFFFFF';

  ctx.save();
  ctx.fillStyle = bgColor;
  ctx.fillRect(x0, y0, box, box);

  ctx.fillStyle = fgColor;
  let darkModules = 0;
  for (let r = 0; r < n; r++) {
    const row = matrix.data[r];
    const py0 = y0 + Math.floor((r * box) / n);
    const py1 = y0 + Math.floor(((r + 1) * box) / n);
    const ph = Math.max(1, py1 - py0);

    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      const startCol = c;
      while (c < n && row[c]) c++;
      darkModules += c - startCol;

      const px0 = x0 + Math.floor((startCol * box) / n);
      const px1 = x0 + Math.floor((c * box) / n);
      const pw = Math.max(1, px1 - px0);
      ctx.fillRect(px0, py0, pw, ph);
    }
  }

  const bw = Number(opts.borderWidth) || 0;
  if (bw > 0 && opts.borderColor) {
    ctx.lineWidth = Math.max(1, Math.round(bw));
    ctx.strokeStyle = opts.borderColor;
    ctx.strokeRect(x0, y0, box, box);
  }
  ctx.restore();

  return {
    size: n,
    version: matrix.version,
    boxPx: box,
    darkModules,
    payload: matrix.payload
  };
}

/** @param {number} n */
function fmtSvgNum(n) {
  const rounded = Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/**
 * Render an ISO 18004 QR code as a single compact SVG `<g class="qr-code">` group
 * combining all dark modules into one vector `<path>`.
 * @param {unknown} text
 * @param {number} x
 * @param {number} y
 * @param {number} boxSize
 * @param {{
 *   fgColor?: string,
 *   bgColor?: string,
 *   borderColor?: string,
 *   borderWidth?: number,
 *   ecc?: 'L'|'M'|'Q'|'H',
 *   border?: number,
 *   maxLength?: number,
 *   className?: string
 * }} [options]
 */
export function renderQrToSvgGroup(text, x, y, boxSize, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const originX = Number(x) || 0;
  const originY = Number(y) || 0;
  const size = Math.max(1, Number(boxSize) || 1);
  const fgColor = escapeXml(opts.fgColor || '#0F172A');
  const bgColor = escapeXml(opts.bgColor || '#FFFFFF');
  const className = escapeXml(opts.className || 'qr-code');

  const rects = getQrRectangles(text, originX, originY, size, opts);
  const pathParts = rects.map(
    (r) => `M${fmtSvgNum(r.x)} ${fmtSvgNum(r.y)}h${fmtSvgNum(r.w)}v${fmtSvgNum(r.h)}h-${fmtSvgNum(r.w)}Z`
  );

  const bw = Number(opts.borderWidth) || 0;
  const borderAttr =
    bw > 0 && opts.borderColor
      ? ` stroke="${escapeXml(opts.borderColor)}" stroke-width="${fmtSvgNum(bw)}"`
      : '';

  return `<g class="${className}"><rect x="${fmtSvgNum(originX)}" y="${fmtSvgNum(originY)}" width="${fmtSvgNum(size)}" height="${fmtSvgNum(size)}" fill="${bgColor}"${borderAttr}/><path d="${pathParts.join('')}" fill="${fgColor}"/></g>`;
}
