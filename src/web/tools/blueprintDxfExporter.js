/**
 * QuickLook CAD Studio v4.5 - Layered AutoCAD / SolidWorks R12 ASCII .DXF Exporter
 * Pure zero-dependency ES2022 module converting a BlueprintDocIR into an AC1009
 * CRLF ASCII .DXF drawing with LTYPEs, LAYERs, LINEs, CIRCLEs, and R12 TEXTs.
 */

/** @type {Readonly<Record<string, [number, number]>>} */
const PAPER_DIMENSIONS_MM = Object.freeze({
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420]
});

/** @type {ReadonlySet<string>} */
const DXF_LAYERS = new Set([
  'VISIBLE',
  'HIDDEN',
  'CENTERLINE',
  'DIMENSIONS',
  'BORDER',
  'TITLEBLOCK'
]);

/**
 * @typedef {Object} DxfExportOptions
 * @property {number} [decimals] Number of decimal places for coordinates (default 4)
 */

/**
 * Format a numeric value cleanly for DXF group codes without scientific notation or -0.
 * @param {number} n
 * @param {number} [decimals]
 * @returns {string}
 */
function fmtDxfNum(n, decimals = 4) {
  const v = Number.isFinite(n) ? n : 0;
  const fixed = v.toFixed(decimals);
  const trimmed = fixed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * Resolve paper dimensions and pixel-to-millimeter factor from BlueprintDocIR.paper.
 * @param {import('./blueprintPdfVector.js').BlueprintPaperSpec} paper
 * @returns {{ widthMm: number, heightMm: number, svgWidth: number, svgHeight: number, pxPerMm: number }}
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
  const pxPerMm = Number(paper?.pxPerMm) > 0 ? Number(paper.pxPerMm) : svgWidth / widthMm;
  const svgHeight = Number(paper?.svgHeight) > 0 ? Number(paper.svgHeight) : heightMm * pxPerMm;

  return { widthMm, heightMm, svgWidth, svgHeight, pxPerMm };
}

/**
 * Map an IR layer name onto one of the 6 canonical DXF LAYER definitions.
 * @param {string | undefined} layer
 * @param {string} [fallback]
 * @returns {string}
 */
function resolveDxfLayer(layer, fallback = 'BORDER') {
  const upper = String(layer || '').trim().toUpperCase();
  if (!upper) return fallback;
  if (upper === 'TITLEBLOCK' || upper === 'TITLE_BLOCK') return 'TITLEBLOCK';
  if (upper === 'DIMENSION' || upper === 'DIMENSIONS' || upper === 'DIM') return 'DIMENSIONS';
  if (DXF_LAYERS.has(upper)) return upper;
  return fallback;
}

/**
 * Convert Unicode engineering annotations to AutoCAD R12 ASCII control codes
 * and strip CR/LF and non-ASCII characters.
 * @param {string} raw
 * @returns {string}
 */
function encodeDxfR12Text(raw) {
  const mapped = String(raw ?? '')
    .replace(/[\u00D8\u2205]/g, '%%c')
    .replace(/\u00B1/g, '%%p')
    .replace(/\u00B0/g, '%%d')
    .replace(/\u00D7/g, 'x')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '');
  return mapped.trim();
}

/**
 * Push a DXF LINE entity if coordinates are finite.
 * @param {string[]} out
 * @param {string} layer
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {number} decimals
 */
function pushDxfLine(out, layer, x1, y1, x2, y2, decimals) {
  if (![x1, y1, x2, y2].every(Number.isFinite)) return;
  out.push(
    '0', 'LINE',
    '8', layer,
    '10', fmtDxfNum(x1, decimals),
    '20', fmtDxfNum(y1, decimals),
    '30', '0',
    '11', fmtDxfNum(x2, decimals),
    '21', fmtDxfNum(y2, decimals),
    '31', '0'
  );
}

/**
 * Convert a BlueprintDocIR into a CRLF ASCII AutoCAD R12 (`AC1009`) `.DXF` string.
 * @param {import('./blueprintPdfVector.js').BlueprintDocIR} doc
 * @param {DxfExportOptions} [options]
 * @returns {string}
 */
export function buildBlueprintDxf(doc, options = {}) {
  if (!doc || !doc.paper || !doc.layers) {
    throw new Error('Invalid BlueprintDocIR: expected paper and layers');
  }

  const decimals = Number.isInteger(options?.decimals) && Number(options.decimals) >= 0
    ? Math.min(8, Number(options.decimals))
    : 4;

  const { widthMm, heightMm, svgHeight, pxPerMm } = resolvePaperMetrics(doc.paper);
  const toXMm = (/** @type {number} */ x) => x / pxPerMm;
  const toYMm = (/** @type {number} */ y) => (svgHeight - y) / pxPerMm;

  const layers = doc.layers;
  /** @type {string[]} */
  const out = [];

  // 1. HEADER Section
  out.push(
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER',
    '1', 'AC1009',
    '9', '$INSUNITS',
    '70', '4',
    '9', '$MEASUREMENT',
    '70', '1',
    '9', '$EXTMIN',
    '10', '0',
    '20', '0',
    '30', '0',
    '9', '$EXTMAX',
    '10', fmtDxfNum(widthMm, decimals),
    '20', fmtDxfNum(heightMm, decimals),
    '30', '0',
    '0', 'ENDSEC'
  );

  // 2. TABLES Section (LTYPE + LAYER)
  out.push(
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE',
    '2', 'LTYPE',
    '70', '3',
    // CONTINUOUS
    '0', 'LTYPE',
    '2', 'CONTINUOUS',
    '70', '0',
    '3', 'Solid line',
    '72', '65',
    '73', '0',
    '40', '0.0',
    // DASHED (4.0, -3.0)
    '0', 'LTYPE',
    '2', 'DASHED',
    '70', '0',
    '3', 'Dashed __ __ __',
    '72', '65',
    '73', '2',
    '40', '7.0',
    '49', '4.0',
    '49', '-3.0',
    // CENTER (10.0, -2.5, 2.0, -2.5)
    '0', 'LTYPE',
    '2', 'CENTER',
    '70', '0',
    '3', 'Center ____ _ ____ _ ____',
    '72', '65',
    '73', '4',
    '40', '17.0',
    '49', '10.0',
    '49', '-2.5',
    '49', '2.0',
    '49', '-2.5',
    '0', 'ENDTAB'
  );

  /** @type {Array<{ name: string, color: string, ltype: string }>} */
  const layerDefs = [
    { name: 'VISIBLE', color: '7', ltype: 'CONTINUOUS' },
    { name: 'HIDDEN', color: '8', ltype: 'DASHED' },
    { name: 'CENTERLINE', color: '1', ltype: 'CENTER' },
    { name: 'DIMENSIONS', color: '3', ltype: 'CONTINUOUS' },
    { name: 'BORDER', color: '7', ltype: 'CONTINUOUS' },
    { name: 'TITLEBLOCK', color: '5', ltype: 'CONTINUOUS' }
  ];

  out.push(
    '0', 'TABLE',
    '2', 'LAYER',
    '70', String(layerDefs.length)
  );
  for (let i = 0; i < layerDefs.length; i++) {
    const def = layerDefs[i];
    out.push(
      '0', 'LAYER',
      '2', def.name,
      '70', '0',
      '62', def.color,
      '6', def.ltype
    );
  }
  out.push('0', 'ENDTAB', '0', 'ENDSEC');

  // 3. ENTITIES Section
  out.push('0', 'SECTION', '2', 'ENTITIES');

  /** @type {Array<{ key: 'border'|'visible'|'hidden'|'centerline'|'dimensions', dxfLayer: string }>} */
  const lineLayerMap = [
    { key: 'border', dxfLayer: 'BORDER' },
    { key: 'visible', dxfLayer: 'VISIBLE' },
    { key: 'hidden', dxfLayer: 'HIDDEN' },
    { key: 'centerline', dxfLayer: 'CENTERLINE' },
    { key: 'dimensions', dxfLayer: 'DIMENSIONS' }
  ];

  for (let l = 0; l < lineLayerMap.length; l++) {
    const { key, dxfLayer } = lineLayerMap[l];
    const segs = Array.isArray(layers[key]) ? layers[key] : [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (!s) continue;
      pushDxfLine(out, dxfLayer, toXMm(s.x1), toYMm(s.y1), toXMm(s.x2), toYMm(s.y2), decimals);
    }
  }

  // Rectangles decomposed into 4 edge LINE entities
  const rects = Array.isArray(layers.rects) ? layers.rects : [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!r || !(r.w > 0 && r.h > 0)) continue;
    const dxfLayer = r.layer === 'titleblock' ? 'TITLEBLOCK' : resolveDxfLayer(r.layer, 'BORDER');
    const xLeft = toXMm(r.x);
    const xRight = toXMm(r.x + r.w);
    const yTop = toYMm(r.y);
    const yBottom = toYMm(r.y + r.h);
    pushDxfLine(out, dxfLayer, xLeft, yTop, xRight, yTop, decimals);
    pushDxfLine(out, dxfLayer, xRight, yTop, xRight, yBottom, decimals);
    pushDxfLine(out, dxfLayer, xRight, yBottom, xLeft, yBottom, decimals);
    pushDxfLine(out, dxfLayer, xLeft, yBottom, xLeft, yTop, decimals);
  }

  // Circles
  const circles = Array.isArray(layers.circles) ? layers.circles : [];
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    if (!c || !(c.r > 0) || !Number.isFinite(c.cx) || !Number.isFinite(c.cy)) continue;
    const dxfLayer = resolveDxfLayer(c.layer, 'VISIBLE');
    out.push(
      '0', 'CIRCLE',
      '8', dxfLayer,
      '10', fmtDxfNum(toXMm(c.cx), decimals),
      '20', fmtDxfNum(toYMm(c.cy), decimals),
      '30', '0',
      '40', fmtDxfNum(c.r / pxPerMm, decimals)
    );
  }

  // Texts
  const texts = Array.isArray(layers.texts) ? layers.texts : [];
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (!t || t.text === undefined || t.text === null) continue;
    const safeText = encodeDxfR12Text(t.text);
    if (!safeText) continue;
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;

    const dxfLayer = resolveDxfLayer(t.layer, 'TITLEBLOCK');
    const tx = fmtDxfNum(toXMm(t.x), decimals);
    const ty = fmtDxfNum(toYMm(t.y), decimals);
    const heightMmVal = Math.max(0.5, (Number(t.size) > 0 ? Number(t.size) : 10) / pxPerMm);

    out.push(
      '0', 'TEXT',
      '8', dxfLayer,
      '10', tx,
      '20', ty,
      '30', '0',
      '40', fmtDxfNum(heightMmVal, decimals),
      '1', safeText
    );

    if (t.align === 'middle' || t.align === 'end') {
      out.push(
        '72', t.align === 'middle' ? '1' : '2',
        '11', tx,
        '21', ty,
        '31', '0'
      );
    }
  }

  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\r\n') + '\r\n';
}
