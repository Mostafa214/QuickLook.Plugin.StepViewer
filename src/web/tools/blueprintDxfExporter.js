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

/** @type {Readonly<Record<string, { insunits: number, measurement: number, factorFromMm: number }>>} */
const DXF_UNIT_SPECS = Object.freeze({
  mm: { insunits: 4, measurement: 1, factorFromMm: 1 },
  cm: { insunits: 5, measurement: 1, factorFromMm: 0.1 },
  m: { insunits: 6, measurement: 1, factorFromMm: 0.001 },
  in: { insunits: 1, measurement: 0, factorFromMm: 1 / 25.4 },
  ft: { insunits: 2, measurement: 0, factorFromMm: 1 / 304.8 }
});

/**
 * Resolve DXF unit header codes and mm conversion factor.
 * @param {import('./blueprintPdfVector.js').BlueprintDocIR} doc
 * @param {DxfExportOptions} [options]
 */
function resolveDxfUnitSpec(doc, options = {}) {
  const raw = String(options?.unit || doc?.unit || doc?.unitMeta?.id || 'mm').trim().toLowerCase();
  return DXF_UNIT_SPECS[raw] || DXF_UNIT_SPECS.mm;
}

/**
 * @typedef {Object} DxfExportOptions
 * @property {number} [decimals] Number of decimal places for coordinates (default 4)
 * @property {string} [unit] Active CAD display unit (mm, cm, m, in, ft)
 * @property {boolean} [modelSpace] Export 1:1 true model-space units (default true)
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
 * Push a filled DXF SOLID triangle entity (arrowhead) on the given layer.
 * @param {string[]} out
 * @param {string} layer
 * @param {number} x1
 * @param {number} y1
 * @param {number} x2
 * @param {number} y2
 * @param {number} x3
 * @param {number} y3
 * @param {number} decimals
 */
function pushDxfArrowSolid(out, layer, x1, y1, x2, y2, x3, y3, decimals) {
  if (![x1, y1, x2, y2, x3, y3].every(Number.isFinite)) return;
  out.push(
    '0', 'SOLID',
    '8', layer,
    '10', fmtDxfNum(x1, decimals),
    '20', fmtDxfNum(y1, decimals),
    '30', '0',
    '11', fmtDxfNum(x2, decimals),
    '21', fmtDxfNum(y2, decimals),
    '31', '0',
    '12', fmtDxfNum(x3, decimals),
    '22', fmtDxfNum(y3, decimals),
    '32', '0',
    '13', fmtDxfNum(x3, decimals),
    '23', fmtDxfNum(y3, decimals),
    '33', '0'
  );
}

/**
 * Convert a BlueprintDocIR into a CRLF ASCII AutoCAD R12 (`AC1009`) `.DXF` string
 * in 1:1 true model-space units matching the active CAD unit.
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
  const unitSpec = resolveDxfUnitSpec(doc, options);
  const scaleRatio = (options?.modelSpace !== false && Number(doc.scaleRatio) > 0)
    ? Number(doc.scaleRatio)
    : 1;
  const pxToUnit = unitSpec.factorFromMm / (pxPerMm * scaleRatio);
  const extMaxX = (widthMm * unitSpec.factorFromMm) / scaleRatio;
  const extMaxY = (heightMm * unitSpec.factorFromMm) / scaleRatio;

  const toX = (/** @type {number} */ x) => x * pxToUnit;
  const toY = (/** @type {number} */ y) => (svgHeight - y) * pxToUnit;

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
    '70', String(unitSpec.insunits),
    '9', '$MEASUREMENT',
    '70', String(unitSpec.measurement),
    '9', '$EXTMIN',
    '10', '0',
    '20', '0',
    '30', '0',
    '9', '$EXTMAX',
    '10', fmtDxfNum(extMaxX, decimals),
    '20', fmtDxfNum(extMaxY, decimals),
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
      const sx1 = toX(s.x1);
      const sy1 = toY(s.y1);
      const sx2 = toX(s.x2);
      const sy2 = toY(s.y2);
      pushDxfLine(out, dxfLayer, sx1, sy1, sx2, sy2, decimals);

      if (key === 'dimensions' && (s.arrowStart || s.arrowEnd)) {
        const dx = sx2 - sx1;
        const dy = sy2 - sy1;
        const len = Math.hypot(dx, dy);
        if (len > 1e-6) {
          const ux = dx / len;
          const uy = dy / len;
          const arrowLen = Math.min(len * 0.25, 7 * pxToUnit);
          const arrowHalfW = arrowLen * 0.34;
          const nx = -uy * arrowHalfW;
          const ny = ux * arrowHalfW;
          if (s.arrowStart) {
            pushDxfArrowSolid(
              out,
              dxfLayer,
              sx1,
              sy1,
              sx1 + ux * arrowLen + nx,
              sy1 + uy * arrowLen + ny,
              sx1 + ux * arrowLen - nx,
              sy1 + uy * arrowLen - ny,
              decimals
            );
          }
          if (s.arrowEnd) {
            pushDxfArrowSolid(
              out,
              dxfLayer,
              sx2,
              sy2,
              sx2 - ux * arrowLen + nx,
              sy2 - uy * arrowLen + ny,
              sx2 - ux * arrowLen - nx,
              sy2 - uy * arrowLen - ny,
              decimals
            );
          }
        }
      }
    }
  }

  // Explicit vector arrowheads
  const arrows = Array.isArray(layers.arrows) ? layers.arrows : [];
  for (let i = 0; i < arrows.length; i++) {
    const ar = arrows[i];
    if (!ar) continue;
    pushDxfArrowSolid(
      out,
      resolveDxfLayer(ar.layer, 'DIMENSIONS'),
      toX(ar.x1), toY(ar.y1),
      toX(ar.x2), toY(ar.y2),
      toX(ar.x3), toY(ar.y3),
      decimals
    );
  }

  // Structural rectangles decomposed into 4 edge LINE entities.
  // Skip dimension text background mask boxes (dimBoxBg) so CAD text has no literal box around it.
  const rects = Array.isArray(layers.rects) ? layers.rects : [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!r || !(r.w > 0 && r.h > 0)) continue;
    const layerLower = String(r.layer || '').toLowerCase();
    if (r.isDimMask === true || layerLower === 'dimensions' || layerLower === 'dimension') {
      continue;
    }
    const dxfLayer = r.layer === 'titleblock' ? 'TITLEBLOCK' : resolveDxfLayer(r.layer, 'BORDER');
    const xLeft = toX(r.x);
    const xRight = toX(r.x + r.w);
    const yTop = toY(r.y);
    const yBottom = toY(r.y + r.h);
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
      '10', fmtDxfNum(toX(c.cx), decimals),
      '20', fmtDxfNum(toY(c.cy), decimals),
      '30', '0',
      '40', fmtDxfNum(c.r * pxToUnit, decimals)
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
    const tx = fmtDxfNum(toX(t.x), decimals);
    const ty = fmtDxfNum(toY(t.y), decimals);
    const heightVal = Math.max(0.5 * unitSpec.factorFromMm, (Number(t.size) > 0 ? Number(t.size) : 10) * pxToUnit);

    out.push(
      '0', 'TEXT',
      '8', dxfLayer,
      '10', tx,
      '20', ty,
      '30', '0',
      '40', fmtDxfNum(heightVal, decimals),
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
