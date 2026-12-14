/**
 * QuickLook CAD Studio v4.5 - Offline QR Encoder (uqr) & Capture Overlays Tests (T05)
 * Run: node tests/test_v45_qr_and_capture_overlays.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const coreMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', name)).href);
const uiMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'ui', name)).href);

let passed = 0;
let failed = 0;
const pending = [];

function test(name, fn) {
  pending.push({ name, fn });
}

function createCanvasCtxSpy() {
  const ops = {
    rects: [],
    strokeRects: [],
    texts: [],
    drawImages: [],
    clearRects: [],
    rotates: [],
    lines: 0
  };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    translate() {},
    rotate(rad) { ops.rotates.push(rad); },
    beginPath() {},
    moveTo() {},
    lineTo() { ops.lines++; },
    stroke() {},
    clearRect(x, y, w, h) { ops.clearRects.push({ x, y, w, h }); },
    fillRect(x, y, w, h) {
      ops.rects.push({ x, y, w, h, fillStyle: ctx.fillStyle });
    },
    strokeRect(x, y, w, h) {
      ops.strokeRects.push({ x, y, w, h, strokeStyle: ctx.strokeStyle });
    },
    fillText(text, x, y) {
      ops.texts.push({ text: String(text), x, y, fillStyle: ctx.fillStyle, font: ctx.font });
    },
    measureText(text) {
      return { width: String(text || '').length * 7 };
    },
    drawImage(img, x, y, w, h) {
      ops.drawImages.push({ img, x, y, w, h });
    },
    createRadialGradient() {
      return { addColorStop() {} };
    }
  };
  return { ctx, ops };
}

test('generateQrMatrix produces valid square matrix with 4-module quiet zone and corner finder patterns', async () => {
  const { generateQrMatrix } = await coreMod('qrEncoder.js');
  const qr = generateQrMatrix('https://example.com/part/42');

  assert.equal(typeof qr.size, 'number');
  assert.ok(qr.size >= 29, `Expected QR size >= 29 (with border=4), got ${qr.size}`);
  assert.equal(qr.data.length, qr.size);
  for (const row of qr.data) {
    assert.equal(row.length, qr.size);
  }

  // Verify 4-module quiet zone on all 4 edges
  for (let i = 0; i < qr.size; i++) {
    for (let b = 0; b < 4; b++) {
      assert.equal(qr.data[b][i], false, `Top border at (${b},${i}) must be light`);
      assert.equal(qr.data[qr.size - 1 - b][i], false, `Bottom border at (${qr.size - 1 - b},${i}) must be light`);
      assert.equal(qr.data[i][b], false, `Left border at (${i},${b}) must be light`);
      assert.equal(qr.data[i][qr.size - 1 - b], false, `Right border at (${i},${qr.size - 1 - b}) must be light`);
    }
  }

  // Verify 7x7 finder pattern outer rings at top-left, top-right, bottom-left (offset by border=4)
  const corners = [
    [4, 4],
    [4, qr.size - 4 - 7],
    [qr.size - 4 - 7, 4]
  ];
  for (const [r0, c0] of corners) {
    for (let dr = 0; dr < 7; dr++) {
      assert.equal(qr.data[r0][c0 + dr], true);
      assert.equal(qr.data[r0 + 6][c0 + dr], true);
      assert.equal(qr.data[r0 + dr][c0], true);
      assert.equal(qr.data[r0 + dr][c0 + 6], true);
    }
    // Center 3x3 dark square
    for (let dr = 2; dr <= 4; dr++) {
      for (let dc = 2; dc <= 4; dc++) {
        assert.equal(qr.data[r0 + dr][c0 + dc], true);
      }
    }
  }

  // Overly long payloads > 512 chars are safely capped
  const longPayload = 'X'.repeat(800);
  const capped = generateQrMatrix(longPayload);
  assert.equal(capped.payload.length, 512);
});

test('buildPartPassportPayload returns custom text verbatim or builds CAD summary fallback', async () => {
  const { buildPartPassportPayload } = await coreMod('qrEncoder.js');
  assert.equal(
    buildPartPassportPayload({ customText: 'https://cad.example.com/rev-b', partName: 'Bracket.stp' }),
    'https://cad.example.com/rev-b'
  );

  const fallback = buildPartPassportPayload({
    partName: 'Gearbox_Housing.step',
    format: 'STEP ISO 10303-21',
    envelope: '120.00 x 80.00 x 45.00 mm',
    mass: '1.250 kg',
    date: '2026-12-14'
  });
  assert.ok(fallback.includes('CAD: Gearbox_Housing.step'));
  assert.ok(fallback.includes('STEP ISO 10303-21'));
  assert.ok(fallback.includes('1.250 kg'));
  assert.ok(!fallback.includes('\u2014'), 'Must not contain em dash');
});

test('drawQrToCanvas draws strictly integer-aligned fillRect calls with non-zero dark modules', async () => {
  const { drawQrToCanvas } = await coreMod('qrEncoder.js');
  const { ctx, ops } = createCanvasCtxSpy();

  const res = drawQrToCanvas(ctx, 'https://example.com/part/42', 100.4, 200.6, 128);
  assert.ok(res && res.darkModules > 20);
  assert.ok(ops.rects.length > 20);

  for (const r of ops.rects) {
    assert.ok(Number.isInteger(r.x), `x must be integer, got ${r.x}`);
    assert.ok(Number.isInteger(r.y), `y must be integer, got ${r.y}`);
    assert.ok(Number.isInteger(r.w) && r.w >= 1, `w must be positive integer, got ${r.w}`);
    assert.ok(Number.isInteger(r.h) && r.h >= 1, `h must be positive integer, got ${r.h}`);
  }
});

test('renderQrToSvgGroup emits valid XML group+path and getQrRectangles bounds stay within boxSize', async () => {
  const { renderQrToSvgGroup, getQrRectangles } = await coreMod('qrEncoder.js');

  const x = 15;
  const y = 25;
  const boxSize = 40;
  const rects = getQrRectangles('CAD-PART-100', x, y, boxSize);
  assert.ok(rects.length > 20);
  for (const r of rects) {
    assert.ok(r.x >= x - 1e-6 && r.x + r.w <= x + boxSize + 1e-6);
    assert.ok(r.y >= y - 1e-6 && r.y + r.h <= y + boxSize + 1e-6);
    assert.ok(r.w > 0 && r.h > 0);
  }

  const svg = renderQrToSvgGroup('CAD-PART-100', x, y, boxSize, { fgColor: '#111111', bgColor: '#FFFFFF' });
  assert.ok(svg.startsWith('<g class="qr-code">'));
  assert.ok(svg.endsWith('</g>'));
  assert.ok(svg.includes('<rect x="15" y="25" width="40" height="40"'));
  assert.ok(svg.includes('<path d="M'));
});

test('core barrel re-exports qrEncoder helpers cleanly', async () => {
  const coreBarrel = await coreMod('index.js');
  assert.equal(typeof coreBarrel.generateQrMatrix, 'function');
  assert.equal(typeof coreBarrel.drawQrToCanvas, 'function');
  assert.equal(typeof coreBarrel.renderQrToSvgGroup, 'function');
  assert.equal(typeof coreBarrel.getQrRectangles, 'function');
});

test('resolveOverlayTheme selects Light ink for light backdrops and Dark ink for dark/transparent', async () => {
  const { resolveOverlayTheme } = await uiMod('captureOverlays.js');

  for (const lightMode of ['white', 'sw_studio_light', 'white_cyclorama']) {
    const t = resolveOverlayTheme(lightMode);
    assert.equal(t.isLight, true, `${lightMode} must resolve light theme`);
    assert.equal(t.textPrimary, '#0F172A');
    assert.equal(t.panelBg, '#F8FAFC');
  }

  for (const darkMode of ['dark', 'industrial_dark', 'showroom', 'warm_workshop', 'blueprint', 'transparent']) {
    const t = resolveOverlayTheme(darkMode, true);
    assert.equal(t.isLight, false, `${darkMode} must resolve dark theme`);
    assert.equal(t.textPrimary, '#F8FAFC');
    assert.equal(t.panelBg, '#15181E');
  }

  // Fallback to RealView preset lightness when mode is generic 'realview'
  assert.equal(resolveOverlayTheme('realview', true).isLight, true);
  assert.equal(resolveOverlayTheme('realview', false).isLight, false);
});

test('drawStudioBackdrop renders blueprint grid, custom hex, and skips painting on transparent', async () => {
  const { drawStudioBackdrop } = await uiMod('captureOverlays.js');

  const bp = createCanvasCtxSpy();
  const bpRes = drawStudioBackdrop(bp.ctx, 1280, 720, 'blueprint');
  assert.equal(bpRes.painted, true);
  assert.ok(bp.ops.lines > 10);

  const cust = createCanvasCtxSpy();
  const custRes = drawStudioBackdrop(cust.ctx, 1280, 720, 'custom', '#223344');
  assert.equal(custRes.painted, true);
  assert.ok(cust.ops.rects.some((r) => r.fillStyle === '#223344'));

  const tr = createCanvasCtxSpy();
  const trRes = drawStudioBackdrop(tr.ctx, 1280, 720, 'transparent');
  assert.equal(trRes.painted, false);
  assert.equal(tr.ops.clearRects.length, 1);
});

test('drawEngineeringTitleBlock renders QR modules, company/engineer/revision text, logo, and watermark', async () => {
  const { drawEngineeringTitleBlock, resolveOverlayTheme } = await uiMod('captureOverlays.js');
  const { ctx, ops } = createCanvasCtxSpy();
  const theme = resolveOverlayTheme('sw_studio_light');

  const mockLogo = { width: 200, height: 100 };
  const result = drawEngineeringTitleBlock(ctx, 1920, 1080, theme, {
    titleBlockMode: 'spec_sheet',
    partName: 'Turbine_Impeller.stp',
    format: 'STEP',
    unit: 'mm',
    physicalProps: {
      bbox: { x: 140, y: 140, z: 62 },
      volumeMm3: 120000,
      triangles: 48200
    },
    bodies: [{ volumeMm3: 120000, materialDensity: 2.7, materialPreset: 'Aluminum 6061-T6' }],
    companyName: 'Apex Precision Aerospace',
    drawnBy: 'M. Engineer',
    revision: 'REV C',
    date: '2026-12-14',
    includeQR: true,
    qrText: 'https://specs.apex.example/impeller/rev-c',
    logoImage: mockLogo,
    watermark: { enabled: true, text: 'FOR CLIENT REVIEW', style: 'diagonal', opacity: 0.08 }
  });

  assert.equal(result.hasQR, true);
  assert.equal(result.hasLogo, true);
  assert.equal(result.watermarkDrawn, true);
  assert.equal(result.qrPayload, 'https://specs.apex.example/impeller/rev-c');

  // Verify company, engineer, revision, scan label, and watermark strings were drawn
  const allTexts = ops.texts.map((t) => t.text);
  assert.ok(allTexts.some((t) => t.includes('APEX PRECISION AEROSPACE')));
  assert.ok(allTexts.some((t) => t.includes('Apex Precision Aerospace')));
  assert.ok(allTexts.some((t) => t.includes('M. Engineer')));
  assert.ok(allTexts.some((t) => t.includes('REV C')));
  assert.ok(allTexts.includes('SCAN SPEC'));
  assert.ok(allTexts.includes('FOR CLIENT REVIEW'));

  // Verify logo preserved 2:1 aspect ratio inside header box
  assert.equal(ops.drawImages.length, 1);
  const drawnLogo = ops.drawImages[0];
  assert.ok(Math.abs(drawnLogo.w / drawnLogo.h - 2.0) < 0.15, `Logo aspect mismatch: ${drawnLogo.w}x${drawnLogo.h}`);

  // Verify QR code dark modules + background were painted with integer coordinates
  const qrModuleRects = ops.rects.filter((r) => r.fillStyle === theme.qrFg);
  assert.ok(qrModuleRects.length > 20, 'Expected real QR dark modules to be drawn');
  for (const r of qrModuleRects) {
    assert.ok(Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.w) && Number.isInteger(r.h));
  }

  // Ensure zero em dashes anywhere in drawn text
  for (const txt of allTexts) {
    assert.ok(!txt.includes('\u2014'), `Unexpected em dash in UI text: ${txt}`);
  }
});

test('drawEngineeringTitleBlock supports compact QR passport badge in studio/review modes', async () => {
  const { drawEngineeringTitleBlock } = await uiMod('captureOverlays.js');
  const { ctx, ops } = createCanvasCtxSpy();

  const res = drawEngineeringTitleBlock(ctx, 1280, 720, 'industrial_dark', {
    titleBlockMode: 'studio',
    includeQR: true,
    partName: 'Valve_Body.sldprt',
    qrText: 'VALVE-42-REV2'
  });

  assert.ok(res && res.qrBadge);
  assert.equal(res.qrBadge.payload, 'VALVE-42-REV2');
  assert.ok(ops.texts.some((t) => t.text === 'PART PASSPORT'));
  assert.ok(ops.texts.some((t) => t.text === 'SCAN SPEC'));
});

(async () => {
  for (const item of pending) {
    try {
      await item.fn();
      passed++;
      console.log(`  [PASS] ${item.name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${item.name}`);
      console.error(err && (err.stack || err.message || err));
    }
  }
  console.log(`\nT05 QR & Capture Overlays Tests: ${passed}/${pending.length} passed`);
  if (failed > 0) process.exit(1);
})();
