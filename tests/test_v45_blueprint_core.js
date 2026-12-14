/**
 * QuickLook CAD Studio v4.5 - Blueprint Core v4.5 Verification Suite (T08)
 * Run: node tests/test_v45_blueprint_core.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const THREE = require('three');

const loadCore = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', 'blueprintCore.js')).href);
const loadWorker = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'workers', 'blueprintWorker.js')).href);

let passed = 0;
let failed = 0;
const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function makeSerializedBox(sx, sy, sz, tx = 0, ty = 0, tz = 0) {
  const geom = new THREE.BoxGeometry(sx, sy, sz);
  if (tx || ty || tz) geom.translate(tx, ty, tz);
  return {
    positions: new Float32Array(geom.attributes.position.array),
    indices: new Uint32Array(geom.index.array),
    matrixWorld: Array.from(new THREE.Matrix4().elements)
  };
}

function extractViewVisibleCoords(svg, viewId) {
  const block = svg.split(`id="view-${viewId}"`)[1]?.split('</g>\n  <g id="')[0] || '';
  const visSection = block.split('class="bp-visible-edges"')[1]?.split('</g>')[0] || '';
  const xs = [];
  const ys = [];
  for (const m of visSection.matchAll(/x1="([0-9.-]+)" y1="([0-9.-]+)" x2="([0-9.-]+)" y2="([0-9.-]+)"/g)) {
    xs.push(parseFloat(m[1]), parseFloat(m[3]));
    ys.push(parseFloat(m[2]), parseFloat(m[4]));
  }
  return { xs, ys };
}

test('T08-1: Multi-paper A4/A3/A2 landscape & portrait viewBox, data-paper & pxPerMm', async () => {
  const bp = await loadCore();
  const box = makeSerializedBox(40, 30, 20);
  const cases = [
    ['A4', 'landscape', 1122, 794, 297, 210],
    ['A4', 'portrait', 794, 1122, 210, 297],
    ['A3', 'landscape', 1200, 848, 420, 297],
    ['A3', 'portrait', 848, 1200, 297, 420],
    ['A2', 'landscape', 1414, 1000, 594, 420],
    ['A2', 'portrait', 1000, 1414, 420, 594]
  ];
  for (const [paperSize, orientation, wPx, hPx, wMm, hMm] of cases) {
    const res = bp.generateBlueprintDocumentFromSerialized({
      bodies: [box],
      meta: { paperSize, orientation }
    });
    assert.ok(res && res.svg && res.doc, `Expected valid svg+doc for ${paperSize} ${orientation}`);
    assert.ok(res.svg.includes(`viewBox="0 0 ${wPx} ${hPx}"`), `Missing viewBox for ${paperSize} ${orientation}`);
    assert.ok(res.svg.includes(`data-paper="${paperSize}"`), `Missing data-paper for ${paperSize}`);
    assert.ok(res.svg.includes(`data-orientation="${orientation}"`), `Missing data-orientation for ${orientation}`);
    assert.equal(res.doc.paper.id, paperSize);
    assert.equal(res.doc.paper.orientation, orientation);
    assert.equal(res.doc.paper.widthMm, wMm);
    assert.equal(res.doc.paper.heightMm, hMm);
    assert.ok(Math.abs(res.doc.paper.pxPerMm - (wPx / wMm)) < 1e-6);
  }
});

test('T08-2: Z-up CAD model produces true XY Top plan & XZ Front elevation + frontDir override + enabledViews', async () => {
  const bp = await loadCore();
  // Z-extruded plate: X=80mm wide, Y=40mm deep, Z=12mm tall
  const box = makeSerializedBox(80, 40, 12);
  const res = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: {
      upAxis: 'Z',
      frontDir: 'auto',
      enabledViews: { front: true, top: true, right: true, left: true, iso: true }
    }
  });
  assert.ok(res && res.svg);
  for (const id of ['top', 'front', 'right', 'left', 'iso']) {
    assert.ok(res.svg.includes(`id="view-${id}"`), `View ${id} must be rendered when enabled`);
  }
  assert.ok(res.svg.includes('TOP VIEW (X-Y)'), 'Z-up Top view must show X-Y plan');
  assert.ok(res.svg.includes('FRONT VIEW (X-Z)'), 'Z-up Front view must show X-Z elevation');
  assert.ok(res.svg.includes('RIGHT VIEW (Y-Z)') || res.svg.includes('RIGHT SIDE VIEW (Y-Z)'));

  const topCoords = extractViewVisibleCoords(res.svg, 'top');
  const frontCoords = extractViewVisibleCoords(res.svg, 'front');
  const topW = Math.max(...topCoords.xs) - Math.min(...topCoords.xs);
  const topH = Math.max(...topCoords.ys) - Math.min(...topCoords.ys);
  const frontW = Math.max(...frontCoords.xs) - Math.min(...frontCoords.xs);
  const frontH = Math.max(...frontCoords.ys) - Math.min(...frontCoords.ys);
  // Top is 80 x 40 (aspect ~2:1), Front is 80 x 12 (aspect ~6.67:1)
  assert.ok(Math.abs(topW / topH - 2.0) < 0.05, `Z-up Top aspect expected ~2.0, got ${topW / topH}`);
  assert.ok(Math.abs(frontW / frontH - (80 / 12)) < 0.15, `Z-up Front aspect expected ~6.67, got ${frontW / frontH}`);

  // Front direction override (+X front on Z-up swaps Front width to 40mm!)
  const resOverride = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: { upAxis: 'Z', frontDir: '+X' }
  });
  assert.ok(resOverride.svg.includes('FRONT VIEW (Y-Z)'));
});

test('T08-3: Circular holes emit centermarks and deduplicated 4x Ø8.00 callouts with zero NaN', async () => {
  const bp = await loadCore();
  const plate = makeSerializedBox(100, 10, 60);
  // 4 through-holes along Y axis (each having top y=+5 and bottom y=-5 circular loops = 8 feature entries -> 4 holes)
  const holeCenters = [[-35, -20], [35, -20], [-35, 20], [35, 20]];
  const edgeFeatures = [];
  for (const [hx, hz] of holeCenters) {
    edgeFeatures.push({ type: 'circle', diameter: 8.0, center: [hx, 5, hz], normal: [0, 1, 0], isHole: true });
    edgeFeatures.push({ type: 'circle', diameter: 8.0, center: [hx, -5, hz], normal: [0, -1, 0], isHole: true });
  }
  // Plus a non-hole outer boss that must NOT emit a hole callout
  edgeFeatures.push({ type: 'circle', diameter: 20.0, center: [0, 5, 0], normal: [0, 1, 0], isHole: false });

  const res = bp.generateBlueprintDocumentFromSerialized({
    bodies: [plate],
    meta: { upAxis: 'Y', edgeFeatures, showHoleCallouts: true, showCenterlines: true }
  });
  assert.ok(res && res.svg && res.doc);
  assert.ok(!res.svg.includes('NaN'), 'SVG must not contain NaN');
  assert.ok(res.svg.includes('class="bp-hole-centermarks"'), 'Hole centermarks must be rendered');
  assert.ok(res.svg.includes('4× Ø8.00'), 'Must deduplicate top/bottom rims and group into 4× Ø8.00');
  assert.ok(!res.svg.includes('Ø20.00'), 'Non-hole boss (isHole: false) must not emit hole callout');
  assert.equal(res.doc.layers.circles.filter((c) => c.layer === 'visible').length, 4, 'Top view must emit 4 unique hole circles');
  assert.ok(res.doc.layers.centerline.length >= 8, 'Centerline layer must include hole crosshair segments');

  // Toggle off hole callouts
  const noCallouts = bp.generateBlueprintDocumentFromSerialized({
    bodies: [plate],
    meta: { upAxis: 'Y', edgeFeatures, showHoleCallouts: false }
  });
  assert.ok(!noCallouts.svg.includes('bp-hole-callouts'));
  assert.ok(!noCallouts.svg.includes('4× Ø8.00'));
});

test('T08-4: scaleOverride overrides auto scale and section plane adds SECTION A-A badge', async () => {
  const bp = await loadCore();
  const box = makeSerializedBox(40, 40, 40);
  const res = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: {
      scaleOverride: '1:2',
      sectionPlane: { normal: [1, 0, 0], constant: 0 }
    }
  });
  assert.ok(res && res.svg && res.doc);
  assert.ok(res.svg.includes('data-scale="1:2"'));
  assert.ok(res.svg.includes('data-scale-ratio="0.5"'));
  assert.equal(res.doc.scaleStr, '1:2');
  assert.equal(res.doc.scaleRatio, 0.5);
  assert.ok(res.svg.includes('SECTION A-A'), 'Active section plane must display SECTION A-A badge');
});

test('T08-5: Hybrid RealView Isometric Inset embeds <image> in #view-iso and doc.layers.images', async () => {
  const bp = await loadCore();
  const box = makeSerializedBox(30, 30, 30);
  const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const res = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: { isoMode: 'realview', isoRenderDataUrl: fakePng }
  });
  assert.ok(res && res.svg && res.doc);
  const isoBlock = res.svg.split('id="view-iso"')[1]?.split('id="iso-title-block"')[0] || '';
  assert.ok(isoBlock.includes('data-iso-mode="realview"'));
  assert.ok(isoBlock.includes('<image '), '#view-iso must contain <image> tag');
  assert.ok(isoBlock.includes('ISOMETRIC (3D REALVIEW)'));
  assert.ok(!isoBlock.includes('class="bp-visible-edges"'), 'RealView Iso mode must skip vector HLR inside iso view');
  assert.equal(res.doc.layers.images.length, 1);
  assert.equal(res.doc.layers.images[0].role, 'iso_realview');
  assert.equal(res.doc.layers.images[0].dataUrl, fakePng);
});

test('T08-6: includeQR embeds vector QR group + doc.layers.qrRects & companyLogoDataUrl embeds logo', async () => {
  const bp = await loadCore();
  const box = makeSerializedBox(50, 25, 10);
  const fakeLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const res = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: {
      includeQR: true,
      qrText: 'https://example.local/part/PN-450',
      companyLogoDataUrl: fakeLogo
    }
  });
  assert.ok(res && res.svg && res.doc);
  assert.ok(res.svg.includes('<g class="qr-code">'), 'Title block must embed QR vector SVG group');
  assert.ok(res.doc.layers.qrRects.length > 20, 'doc.layers.qrRects must be populated');
  assert.ok(res.svg.includes(fakeLogo), 'Company logo must be embedded in title block');
  assert.ok(res.doc.layers.images.some((im) => im.role === 'logo'));
});

test('T08-7: Sheet themes, lineWeightPreset, and XML-escaped ISO 7200 editable title block fields', async () => {
  const bp = await loadCore();
  const box = makeSerializedBox(20, 20, 20);
  for (const sheetTheme of ['paper', 'blueprint', 'dark']) {
    const res = bp.generateBlueprintDocumentFromSerialized({
      bodies: [box],
      meta: {
        sheetTheme,
        lineWeightPreset: sheetTheme === 'blueprint' ? 'bold' : 'hairline',
        titleBlock: {
          title: 'Housing <Rev&2>',
          drawingNo: 'DWG-450',
          revision: 'C1',
          drawnBy: 'A. Rezaei',
          checkedBy: 'M. Kiani',
          company: 'Apex "Aero" & Co',
          material: 'Al 7075-T6',
          finishRa: 'Ra 0.8 um',
          tolerance: 'ISO 2768-fH',
          notes: 'DEBURR ALL EDGES',
          status: 'RELEASED'
        }
      }
    });
    assert.ok(res && res.svg && res.doc);
    assert.equal(res.doc.theme.id, sheetTheme);
    assert.ok(res.svg.includes(`data-theme="${sheetTheme}"`));
    assert.ok(res.svg.includes('Housing &lt;Rev&amp;2&gt;'));
    assert.ok(res.svg.includes('Apex &quot;Aero&quot; &amp; Co'));
    assert.ok(!res.svg.includes('Housing <Rev&2>'));
    for (const expected of ['DWG-450', 'C1', 'A. Rezaei / M. Kiani', 'Al 7075-T6', 'Ra 0.8 um | ISO 2768-fH', 'DEBURR ALL EDGES', 'RELEASED']) {
      assert.ok(res.svg.includes(expected), `Missing ISO 7200 title block field: ${expected}`);
    }
  }
});

test('T08-8: blueprintWorker handleBlueprintMessage returns { ok: true, svg, doc } with BVH caching', async () => {
  const worker = await loadWorker();
  worker.clearBlueprintWorkerCache();
  const box = makeSerializedBox(25, 25, 25);
  const msg1 = worker.handleBlueprintMessage({
    type: 'GENERATE_BLUEPRINT',
    id: 1,
    payload: {
      modelKey: 'test-model-v45',
      bodies: [box],
      meta: { paperSize: 'A4', includeQR: true }
    }
  });
  assert.equal(msg1.ok, true);
  assert.equal(typeof msg1.svg, 'string');
  assert.ok(msg1.doc && msg1.doc.paper.id === 'A4');
  assert.ok(msg1.doc.layers.qrRects.length > 10);

  const msg2 = worker.handleBlueprintMessage({
    type: 'GENERATE_BLUEPRINT',
    id: 2,
    payload: {
      modelKey: 'test-model-v45',
      bodyMatrices: [box.matrixWorld],
      meta: { paperSize: 'A3', sheetTheme: 'dark' }
    }
  });
  assert.equal(msg2.ok, true);
  assert.equal(msg2.doc.theme.id, 'dark');
  const stats = worker.getBlueprintWorkerCacheStats();
  assert.equal(stats.bvhCacheHitCount, 1);
  worker.clearBlueprintWorkerCache();
});

test('T17: Default ISO first-angle projection, localStorage fallback, prominent logo with contrast backing & zero-truncation mass/bounds', async () => {
  const bp = await loadCore();
  const { createBlueprintSvgEngine } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', 'blueprintSvgEngine.js')).href);
  const { createCadStore } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', 'cadStore.js')).href);

  // 1. blueprintCore defaults strictly to 'first' (ISO) and switches cleanly to 'third' (ASME)
  const box = makeSerializedBox(12345.67, 23456.78, 34567.89);
  const fakeLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  const resDefault = bp.generateBlueprintDocumentFromSerialized({
    bodies: [box],
    meta: {
      sheetTheme: 'dark',
      companyLogoDataUrl: fakeLogo,
      massGrams: 420
    }
  });
  assert.ok(resDefault && resDefault.svg && resDefault.doc);
  assert.equal(resDefault.doc.projection, 'first');
  assert.ok(resDefault.svg.includes('data-projection="first"'));
  assert.ok(resDefault.svg.includes('PROJECTION: 1st ANGLE'));
  assert.ok(resDefault.svg.includes('id="projection-symbol-first"'));

  // Prominent logo height (>= 24) + white rounded contrast backing on dark/blueprint themes
  const logoLayer = resDefault.doc.layers.images.find((im) => im.role === 'logo');
  assert.ok(logoLayer && logoLayer.h >= 24, `Expected logo height >= 24, got ${logoLayer?.h}`);
  assert.ok(resDefault.svg.includes(`height="${logoLayer.h}"`));
  assert.ok(resDefault.svg.includes('class="bp-logo-backing"') && resDefault.svg.includes('fill="#ffffff"'), 'Dark theme must render white contrast backing behind logo');

  // Smart g / kg mass display + full untrimmed BOUNDS string without '..' truncation
  assert.ok(resDefault.svg.includes('420.00 g'), 'Sub-kg mass must format cleanly in grams');
  const expectedBounds = '12345.67 × 23456.78 × 34567.89 mm';
  assert.ok(resDefault.svg.includes(expectedBounds), 'Long bounds string must appear intact without truncation');
  assert.ok(!resDefault.svg.includes('..'), 'Title block must not truncate text with ..');
  const boundsTextObj = resDefault.doc.layers.texts.find((t) => t.layer === 'titleblock' && t.text === expectedBounds);
  assert.ok(boundsTextObj && boundsTextObj.size < 9.5 && boundsTextObj.size >= 6.0, `Long bounds font size should auto-fit cleanly, got ${boundsTextObj?.size}`);

  // Blueprint theme also gets logo contrast backing + kg display for >= 1000 g
  const resBlueprint = bp.generateBlueprintDocumentFromSerialized({
    bodies: [makeSerializedBox(40, 30, 20)],
    meta: {
      projection: 'third',
      sheetTheme: 'blueprint',
      companyLogoDataUrl: fakeLogo,
      massGrams: 2450
    }
  });
  assert.ok(resBlueprint && resBlueprint.svg && resBlueprint.doc);
  assert.equal(resBlueprint.doc.projection, 'third');
  assert.ok(resBlueprint.svg.includes('data-projection="third"'));
  assert.ok(resBlueprint.svg.includes('PROJECTION: 3rd ANGLE'));
  assert.ok(resBlueprint.svg.includes('id="projection-symbol-third"'));
  assert.ok(resBlueprint.svg.includes('class="bp-logo-backing"'));
  assert.ok(resBlueprint.svg.includes('2.450 kg'));

  // 2. blueprintSvgEngine defaults strictly to 'first' even with missing/corrupt localStorage projection, and formats smart g/kg mass
  const prevStorage = global.localStorage;
  try {
    const storageMap = new Map([['stepviewer_bp_projection', 'invalid_val']]);
    global.localStorage = /** @type {any} */ ({
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v))
    });
    const geom = new THREE.BoxGeometry(30, 20, 10);
    const mesh = new THREE.Mesh(geom);
    mesh.updateMatrixWorld(true);

    const engineDefault = createBlueprintSvgEngine({
      store: createCadStore(),
      modelBodies: [{ id: 1, name: 'TestBracket', mesh }],
      materialsEngine: { getTotalMassKg: () => 0.42, getSelectedMaterialName: () => 'Aluminum 6061-T6' }
    });
    assert.equal(engineDefault.getStudioState().projection, 'first');
    const docDefault = engineDefault.generateDocument();
    assert.ok(docDefault && docDefault.doc.projection === 'first');
    assert.ok(docDefault.svg.includes('420.00 g'));
    engineDefault.dispose();

    storageMap.set('stepviewer_bp_projection', 'third');
    const engineThird = createBlueprintSvgEngine({
      store: createCadStore(),
      modelBodies: [{ id: 1, name: 'TestBracket', mesh }]
    });
    assert.equal(engineThird.getStudioState().projection, 'third');
    engineThird.dispose();
    geom.dispose();
  } finally {
    if (prevStorage === undefined) delete global.localStorage;
    else global.localStorage = prevStorage;
  }
});

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      passed++;
      console.log(`  PASS  ${name}`);
    } catch (err) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${(err && err.stack || err).toString().split('\n').slice(0, 6).join('\n        ')}`);
    }
  }
  console.log(`\nT08 Blueprint Core v4.5: ${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
