/**
 * QuickLook CAD Studio v4.5 - True Vector PDF 1.4 & AutoCAD R12 .DXF Exporter Tests
 * Run: node tests/test_v45_pdf_vector_and_dxf.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const toolsMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', name)).href);

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
  pending.push({ name, fn });
}

const near = (a, b, eps = 1e-3) =>
  assert.ok(Math.abs(a - b) <= eps, `expected ${a} ~= ${b} (eps=${eps})`);

/**
 * Build a minimal valid synthetic JPEG byte stream with SOF0 header for testing DCTDecode XObjects.
 */
function makeSyntheticJpegDataUrl(width = 320, height = 240) {
  const bytes = new Uint8Array([
    // SOI
    0xFF, 0xD8,
    // APP0 JFIF
    0xFF, 0xE0, 0x00, 0x10,
    0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    // SOF0 (8-bit, 3 components)
    0xFF, 0xC0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xFF, height & 0xFF,
    (width >> 8) & 0xFF, width & 0xFF,
    0x03,
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x01,
    0x03, 0x11, 0x01,
    // SOS + minimal entropy payload + EOI (includes high bytes >= 0x80)
    0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3F, 0x00,
    0xA5, 0x80, 0xFE, 0x00, 0x7F,
    0xFF, 0xD9
  ]);
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`;
}

function makeSampleBlueprintDoc(overrides = {}) {
  const paper = overrides.paper || {
    id: 'A3',
    orientation: 'landscape',
    widthMm: 420,
    heightMm: 297,
    svgWidth: 1200,
    svgHeight: 848,
    pxPerMm: 1200 / 420
  };
  return {
    paper,
    theme: overrides.theme || {
      id: 'paper',
      bg: '#ffffff',
      fg: '#0f172a',
      hidden: '#64748b',
      centerline: '#dc2626',
      border: '#0f172a',
      accent: '#ea580c'
    },
    scaleStr: '1:1',
    scaleRatio: 1,
    projection: 'first',
    layers: overrides.layers || {
      border: [
        { x1: 20, y1: 20, x2: 1180, y2: 20, w: 1.8 },
        { x1: 1180, y1: 20, x2: 1180, y2: 828, w: 1.8 }
      ],
      visible: [
        { x1: 100, y1: 100, x2: 400, y2: 100, w: 1.6 },
        { x1: 400, y1: 100, x2: 400, y2: 300, w: 1.6 }
      ],
      hidden: [
        { x1: 120, y1: 150, x2: 380, y2: 150, w: 0.9 }
      ],
      centerline: [
        { x1: 250, y1: 80, x2: 250, y2: 320, w: 0.7 }
      ],
      dimensions: [
        { x1: 100, y1: 350, x2: 400, y2: 350, w: 0.8 }
      ],
      circles: [
        { cx: 250, cy: 200, r: 40, w: 1.4, layer: 'visible' },
        { cx: 250, cy: 200, r: 52, w: 0.7, layer: 'centerline' }
      ],
      texts: [
        { x: 250, y: 342, text: 'Ø10.00 ±0.10', size: 12, bold: true, align: 'middle', layer: 'dimensions' },
        { x: 900, y: 780, text: '100 × 50 @ 45° — 10 µm (m²/m³) ø (test)\\path', size: 11, bold: false, align: 'end', layer: 'titleblock' },
        { x: 820, y: 760, text: 'Line1\nLine2\r\n日本語', size: 10, bold: false, align: 'start', layer: 'titleblock' }
      ],
      rects: [
        { x: 800, y: 700, w: 360, h: 110, fill: '#f8fafc', stroke: '#0f172a', strokeWidth: 1.5, layer: 'titleblock' },
        { x: 30, y: 30, w: 1140, h: 788, fill: 'none', stroke: '#0f172a', strokeWidth: 1.2, layer: 'border' }
      ],
      qrRects: [
        { x: 1100, y: 720, w: 12, h: 12 },
        { x: 1124, y: 720, w: 12, h: 12 }
      ],
      images: [
        {
          x: 750,
          y: 120,
          w: 320,
          h: 240,
          dataUrl: makeSyntheticJpegDataUrl(640, 480),
          role: 'iso_realview'
        },
        {
          x: 810,
          y: 710,
          w: 40,
          h: 40,
          dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          role: 'logo'
        }
      ]
    }
  };
}

/**
 * Parse every xref entry and assert exact byte-offset alignment in the PDF Uint8Array.
 */
function verifyPdfXrefByteOffsets(pdfBytes) {
  const latin1 = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(latin1.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4');
  assert.ok(latin1.endsWith('%%EOF\n'), 'PDF must end with %%EOF\\n');

  const startXrefMatch = /startxref\n(\d+)\n%%EOF\n$/.exec(latin1);
  assert.ok(startXrefMatch, 'PDF must contain startxref before %%EOF');
  const startXref = Number(startXrefMatch[1]);
  assert.equal(latin1.slice(startXref, startXref + 5), 'xref\n', 'startxref must point directly to xref header');

  const trailerIdx = latin1.indexOf('trailer\n', startXref);
  assert.ok(trailerIdx > startXref, 'trailer must follow xref');

  const xrefBody = latin1.slice(startXref, trailerIdx);
  const lines = xrefBody.slice(0, -1).split('\n');
  assert.equal(lines[0], 'xref');
  const countMatch = /^0 (\d+)$/.exec(lines[1]);
  assert.ok(countMatch, 'xref subsection header must match 0 N');
  const totalEntries = Number(countMatch[1]);
  assert.equal(lines.length, 2 + totalEntries);
  assert.equal(lines[2], '0000000000 65535 f ');

  for (let objId = 1; objId < totalEntries; objId++) {
    const entryLine = lines[2 + objId];
    const m = /^(\d{10}) 00000 n $/.exec(entryLine);
    assert.ok(m, `xref entry ${objId} must be 20-byte 10-digit offset line: ${JSON.stringify(entryLine)}`);
    const byteOffset = Number(m[1]);
    const expectedPrefix = `${objId} 0 obj\n`;
    const slice = Buffer.from(pdfBytes.subarray(byteOffset, byteOffset + expectedPrefix.length)).toString('ascii');
    assert.equal(slice, expectedPrefix, `byteOffset ${byteOffset} must point strictly to "${objId} 0 obj\\n"`);
  }

  return latin1;
}

/**
 * Parse DXF line pairs into an array of { code, value } tuples.
 */
function parseDxfPairs(dxfText) {
  const lines = dxfText.split('\r\n');
  assert.equal(lines[lines.length - 1], '', 'DXF must terminate with trailing CRLF');
  lines.pop();
  assert.equal(lines.length % 2, 0, 'DXF must consist of even code/value pairs');
  const pairs = [];
  for (let i = 0; i < lines.length; i += 2) {
    pairs.push({ code: lines[i].trim(), value: lines[i + 1] });
  }
  return pairs;
}

// =============================================================
// 1. Tools Barrel Re-Exports
// =============================================================
test('tools barrel exports buildVectorPdfBytes, buildVectorPdfDataUrl, buildBlueprintDxf', async () => {
  const barrel = await toolsMod('index.js');
  const pdfMod = await toolsMod('blueprintPdfVector.js');
  const dxfMod = await toolsMod('blueprintDxfExporter.js');

  assert.equal(barrel.buildVectorPdfBytes, pdfMod.buildVectorPdfBytes);
  assert.equal(barrel.buildVectorPdfDataUrl, pdfMod.buildVectorPdfDataUrl);
  assert.equal(barrel.buildBlueprintDxf, dxfMod.buildBlueprintDxf);
});

// =============================================================
// 2. Vector PDF 1.4 Geometry, Paper Sizes, XObjects, WinAnsi, xref
// =============================================================
test('buildVectorPdfBytes generates valid PDF 1.4 with vector layers, WinAnsi, JPEG XObject, and exact byte xref', async () => {
  const { buildVectorPdfBytes } = await toolsMod('blueprintPdfVector.js');
  const doc = makeSampleBlueprintDoc();
  const pdfBytes = buildVectorPdfBytes(doc);

  assert.ok(pdfBytes instanceof Uint8Array);
  const text = verifyPdfXrefByteOffsets(pdfBytes);

  // MediaBox for A3 landscape
  assert.ok(text.includes('/MediaBox [0 0 1190.55 841.89]'), 'A3 landscape MediaBox must be 1190.55 x 841.89');

  // Vector operators
  assert.ok(text.includes(' m '), 'must include move-to (m) operators');
  assert.ok(text.includes(' l S\n'), 'must include line-to + stroke (l S) operators');
  assert.ok(text.includes('[4 3] 0 d\n'), 'hidden layer must set [4 3] 0 d');
  assert.ok(text.includes('[10 2.5 2 2.5] 0 d\n'), 'centerline layer must set [10 2.5 2 2.5] 0 d');
  assert.ok(text.includes('[] 0 d\n'), 'solid layers must reset dash to [] 0 d');
  assert.ok(text.includes(' c\n'), 'circles must emit cubic Bezier c operators');
  assert.ok(text.includes(' re f\n'), 'background/qrRects must emit filled rectangles re f');

  // Fonts & WinAnsi encoding
  assert.ok(text.includes('/BaseFont /Helvetica /Encoding /WinAnsiEncoding'), 'must declare /Helvetica WinAnsi');
  assert.ok(text.includes('/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding'), 'must declare /Helvetica-Bold WinAnsi');
  assert.ok(text.includes('/F2 '), 'bold text must select /F2');
  assert.ok(text.includes('/F1 '), 'regular text must select /F1');
  assert.ok(text.includes('\\33010.00 \\2610.10'), 'Ø and ± must encode to WinAnsi octal \\330 and \\261');
  assert.ok(text.includes('100 \\327 50 @ 45\\260 - 10 \\265m \\(m\\262/m\\263\\) \\370 \\(test\\)\\\\path'),
    '×, °, —, µ, ², ³, ø, parens, and backslash must encode cleanly');
  assert.ok(text.includes('(Line1 Line2 ???)'), 'CR/LF must collapse to spaces and non-WinAnsi chars fallback to ?');

  // Embedded JPEG XObject (/Im0) drawn underneath vector frames; non-JPEG PNG ignored
  assert.ok(text.includes('/XObject << /Im0 7 0 R >>'), 'page resources must reference /Im0 XObject only for valid JPEG');
  assert.ok(!text.includes('/Im1'), 'non-JPEG PNG dataUrl must be safely ignored');
  assert.ok(text.includes('/Type /XObject /Subtype /Image /Width 640 /Height 480 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'),
    'JPEG SOF0 width/height (640x480) must be extracted locally');
  const imDoIdx = text.indexOf('/Im0 Do Q');
  const firstStrokeIdx = text.indexOf(' l S\n');
  assert.ok(imDoIdx > 0 && firstStrokeIdx > imDoIdx, 'JPEG XObject must draw underneath vector line frames');
});

test('buildVectorPdfBytes handles A4/A3/A2 landscape & portrait MediaBox and options.jpegDataUrls override', async () => {
  const { buildVectorPdfBytes } = await toolsMod('blueprintPdfVector.js');

  const cases = [
    { id: 'A4', orientation: 'landscape', w: 297, h: 210, box: '[0 0 841.89 595.28]' },
    { id: 'A4', orientation: 'portrait', w: 210, h: 297, box: '[0 0 595.28 841.89]' },
    { id: 'A3', orientation: 'landscape', w: 420, h: 297, box: '[0 0 1190.55 841.89]' },
    { id: 'A3', orientation: 'portrait', w: 297, h: 420, box: '[0 0 841.89 1190.55]' },
    { id: 'A2', orientation: 'landscape', w: 594, h: 420, box: '[0 0 1683.78 1190.55]' },
    { id: 'A2', orientation: 'portrait', w: 420, h: 594, box: '[0 0 1190.55 1683.78]' }
  ];

  for (const c of cases) {
    const doc = makeSampleBlueprintDoc({
      paper: {
        id: c.id,
        orientation: c.orientation,
        widthMm: c.w,
        heightMm: c.h,
        svgWidth: 1200,
        svgHeight: 1200 * (c.h / c.w),
        pxPerMm: 1200 / c.w
      }
    });
    const pdfBytes = buildVectorPdfBytes(doc, {
      jpegDataUrls: { logo: makeSyntheticJpegDataUrl(128, 64) }
    });
    const text = verifyPdfXrefByteOffsets(pdfBytes);
    assert.ok(text.includes(`/MediaBox ${c.box}`), `${c.id} ${c.orientation} expected ${c.box}`);
    assert.ok(text.includes('/Im0 7 0 R /Im1 8 0 R'), 'logo override must promote second image to /Im1');
    assert.ok(text.includes('/Width 128 /Height 64'), 'overridden logo JPEG must parse 128x64 from SOF0');
  }
});

test('buildVectorPdfDataUrl emits valid base64 data URL in both Node Buffer and browser btoa modes', async () => {
  const { buildVectorPdfBytes, buildVectorPdfDataUrl } = await toolsMod('blueprintPdfVector.js');
  const doc = makeSampleBlueprintDoc();
  const expectedBytes = buildVectorPdfBytes(doc);

  // Node Buffer path
  const nodeUrl = buildVectorPdfDataUrl(doc);
  assert.ok(nodeUrl.startsWith('data:application/pdf;base64,'));
  const decodedNode = Buffer.from(nodeUrl.replace('data:application/pdf;base64,', ''), 'base64');
  assert.deepEqual(Array.from(decodedNode), Array.from(expectedBytes));

  // Browser btoa fallback path (temporarily hide globalThis.Buffer)
  const prevBuffer = globalThis.Buffer;
  const prevBtoa = globalThis.btoa;
  try {
    globalThis.Buffer = undefined;
    if (typeof prevBtoa !== 'function') {
      globalThis.btoa = (bin) => prevBuffer.from(bin, 'binary').toString('base64');
    }
    const browserUrl = buildVectorPdfDataUrl(doc);
    assert.equal(browserUrl, nodeUrl);
  } finally {
    globalThis.Buffer = prevBuffer;
    globalThis.btoa = prevBtoa;
  }
});

// =============================================================
// 3. AutoCAD / SolidWorks R12 ASCII .DXF Exporter
// =============================================================
test('buildBlueprintDxf emits valid AC1009 CRLF ASCII DXF with HEADER, TABLES, LTYPEs, LAYERs, and exact mm geometry', async () => {
  const { buildBlueprintDxf } = await toolsMod('blueprintDxfExporter.js');
  const doc = makeSampleBlueprintDoc();
  const dxf = buildBlueprintDxf(doc);

  // Strict CRLF & ASCII checks
  assert.ok(!/(?<!\r)\n/.test(dxf), 'DXF must use CRLF exclusively (no bare LF)');
  assert.ok(/^[\x20-\x7E\r\n]+$/.test(dxf), 'DXF must be pure 7-bit ASCII');
  assert.ok(dxf.endsWith('0\r\nENDSEC\r\n0\r\nEOF\r\n'), 'DXF must end with 0/ENDSEC/0/EOF');

  const pairs = parseDxfPairs(dxf);

  // HEADER checks
  const hasHeaderPair = (code, value) => pairs.some((p, idx) =>
    p.code === '9' && p.value === code && pairs[idx + 1] && pairs[idx + 1].value === value
  );
  assert.ok(hasHeaderPair('$ACADVER', 'AC1009'), '$ACADVER must be AC1009');
  assert.ok(hasHeaderPair('$INSUNITS', '4'), '$INSUNITS must be 4 (mm)');
  assert.ok(hasHeaderPair('$MEASUREMENT', '1'), '$MEASUREMENT must be 1 (metric)');
  assert.ok(dxf.includes('9\r\n$EXTMAX\r\n10\r\n420\r\n20\r\n297\r\n30\r\n0\r\n'), '$EXTMAX must match 420x297');

  // TABLES checks: LTYPEs
  assert.ok(dxf.includes('0\r\nLTYPE\r\n2\r\nCONTINUOUS\r\n'), 'must define CONTINUOUS LTYPE');
  assert.ok(dxf.includes('0\r\nLTYPE\r\n2\r\nDASHED\r\n'), 'must define DASHED LTYPE');
  assert.ok(dxf.includes('49\r\n4.0\r\n49\r\n-3.0\r\n'), 'DASHED LTYPE must specify 4.0, -3.0');
  assert.ok(dxf.includes('0\r\nLTYPE\r\n2\r\nCENTER\r\n'), 'must define CENTER LTYPE');
  assert.ok(dxf.includes('49\r\n10.0\r\n49\r\n-2.5\r\n49\r\n2.0\r\n49\r\n-2.5\r\n'), 'CENTER LTYPE must specify 10.0, -2.5, 2.0, -2.5');

  // TABLES checks: all 6 LAYER definitions
  const expectedLayers = [
    ['VISIBLE', '7', 'CONTINUOUS'],
    ['HIDDEN', '8', 'DASHED'],
    ['CENTERLINE', '1', 'CENTER'],
    ['DIMENSIONS', '3', 'CONTINUOUS'],
    ['BORDER', '7', 'CONTINUOUS'],
    ['TITLEBLOCK', '5', 'CONTINUOUS']
  ];
  for (const [name, color, ltype] of expectedLayers) {
    assert.ok(
      dxf.includes(`0\r\nLAYER\r\n2\r\n${name}\r\n70\r\n0\r\n62\r\n${color}\r\n6\r\n${ltype}\r\n`),
      `missing LAYER definition for ${name} (color=${color}, ltype=${ltype})`
    );
  }

  // ENTITIES counts & coordinate transform check
  const lineCount = pairs.filter((p) => p.code === '0' && p.value === 'LINE').length;
  // 2 border + 2 visible + 1 hidden + 1 centerline + 1 dimensions + 2*4 rect edges = 15 LINEs
  assert.equal(lineCount, 15, 'expected 7 segment LINEs + 8 rect edge LINEs = 15 LINE entities');

  const circleCount = pairs.filter((p) => p.code === '0' && p.value === 'CIRCLE').length;
  assert.equal(circleCount, 2, 'expected 2 CIRCLE entities');

  const textCount = pairs.filter((p) => p.code === '0' && p.value === 'TEXT').length;
  assert.equal(textCount, 3, 'expected 3 TEXT entities');

  // Exact mm + Y-flip check on first visible segment (100, 100) -> (400, 100)
  // pxPerMm = 1200 / 420 = 2.857142857142857, svgHeight = 848
  const pxPerMm = 1200 / 420;
  const expectedX1 = 100 / pxPerMm; // 35.0
  const expectedY1 = (848 - 100) / pxPerMm; // 261.8
  const expectedX2 = 400 / pxPerMm; // 140.0
  const visibleIdx = pairs.findIndex((p, idx) =>
    p.code === '0' && p.value === 'LINE' && pairs[idx + 1]?.value === 'VISIBLE'
  );
  assert.ok(visibleIdx >= 0);
  near(Number(pairs[visibleIdx + 2].value), expectedX1);
  near(Number(pairs[visibleIdx + 3].value), expectedY1);
  near(Number(pairs[visibleIdx + 5].value), expectedX2);
  near(Number(pairs[visibleIdx + 6].value), expectedY1);

  // Rect mapped to TITLEBLOCK layer
  assert.ok(dxf.includes('0\r\nLINE\r\n8\r\nTITLEBLOCK\r\n'), 'titleblock rect edges must map to TITLEBLOCK layer');

  // CIRCLE precision check (cx=250, cy=200, r=40)
  const circleIdx = pairs.findIndex((p) => p.code === '0' && p.value === 'CIRCLE');
  assert.equal(pairs[circleIdx + 1].value, 'VISIBLE');
  near(Number(pairs[circleIdx + 2].value), 250 / pxPerMm);
  near(Number(pairs[circleIdx + 3].value), (848 - 200) / pxPerMm);
  near(Number(pairs[circleIdx + 5].value), 40 / pxPerMm);

  // TEXT R12 encoding & horizontal alignment group codes
  assert.ok(dxf.includes('1\r\n%%c10.00 %%p0.10\r\n72\r\n1\r\n11\r\n'), 'middle aligned Ø/± text must emit %%c/%%p and 72=1 + 11/21');
  assert.ok(dxf.includes('1\r\n100 x 50 @ 45%%d - 10 m (m/m)  (test)\\path\r\n72\r\n2\r\n11\r\n'),
    'end aligned text must encode ×/°/—, strip non-ASCII, and emit 72=2 + 11/21');
  assert.ok(dxf.includes('1\r\nLine1 Line2\r\n'), 'CR/LF must be flattened and CJK stripped cleanly');
});

test('PDF & DXF handle edge cases: U+2205 empty-set diameter, alignment offsets, rect modes, and validation', async () => {
  const { buildVectorPdfBytes } = await toolsMod('blueprintPdfVector.js');
  const { buildBlueprintDxf } = await toolsMod('blueprintDxfExporter.js');

  assert.throws(() => buildVectorPdfBytes(null), /Invalid BlueprintDocIR/);
  assert.throws(() => buildBlueprintDxf(null), /Invalid BlueprintDocIR/);

  const doc = makeSampleBlueprintDoc({
    layers: {
      border: [],
      visible: [{ x1: 600, y1: 424, x2: 1200, y2: 0, w: 1.0 }],
      hidden: [],
      centerline: [],
      dimensions: [],
      circles: [{ cx: 600, cy: 424, r: 100, w: 1.0, layer: 'visible' }],
      texts: [
        { x: 600, y: 424, text: '∅24.5', size: 14, bold: false, align: 'middle', layer: 'dimensions' },
        { x: 600, y: 460, text: 'END', size: 14, bold: false, align: 'end', layer: 'visible' }
      ],
      rects: [
        { x: 10, y: 10, w: 50, h: 20, fill: '#112233', stroke: '#445566', strokeWidth: 1, layer: 'titleblock' },
        { x: 70, y: 10, w: 50, h: 20, fill: '#abcdef', layer: 'visible' },
        { x: 130, y: 10, w: 50, h: 20, stroke: '#000000', strokeWidth: 1, layer: 'border' }
      ],
      qrRects: [],
      images: []
    }
  });

  const pdfBytes = buildVectorPdfBytes(doc);
  const pdfText = verifyPdfXrefByteOffsets(pdfBytes);

  // Rect paint ops: fill+stroke (B), fill only (f), stroke only (S)
  assert.ok(pdfText.includes(' re B\n'), 'filled+stroked rect must emit re B');
  assert.ok(pdfText.includes(' re f\n'), 'fill-only rect must emit re f');
  assert.ok(pdfText.includes(' re S\n'), 'stroke-only rect must emit re S');

  // U+2205 -> \330
  assert.ok(pdfText.includes('(\\33024.5)'), 'U+2205 must map to WinAnsi \\330');

  // Alignment shifts: anchor x=600 -> pdfX = 600 * (1190.55118 / 1200) = 595.2756
  // Both middle and end aligned texts must start strictly left of 595.2756
  const tdMatches = [...pdfText.matchAll(/\/F1 [0-9.]+ Tf ([0-9.]+) ([0-9.]+) Td \(([^)]+)\) Tj/g)];
  assert.equal(tdMatches.length, 2);
  assert.ok(Number(tdMatches[0][1]) < 595.2, 'middle-aligned text x must shift left');
  assert.ok(Number(tdMatches[1][1]) < 595.2, 'end-aligned text x must shift left');

  const dxf = buildBlueprintDxf(doc);
  assert.ok(dxf.includes('1\r\n%%c24.5\r\n'), 'U+2205 in DXF must map to %%c');
});

// =============================================================
// Runner
// =============================================================
(async () => {
  for (const { name, fn } of pending) {
    try {
      await fn();
      console.log(`  PASS  ${name}`);
      passed++;
    } catch (err) {
      console.error(`  FAIL  ${name}\n        ${err && err.stack ? err.stack : err}`);
      failed++;
    }
  }
  console.log(`\nVector PDF & DXF Exporter Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
