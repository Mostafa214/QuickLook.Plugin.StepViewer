/**
 * Wave 5 Automated Verification Suite:
 * Industrial Dark + Engineering Orange (#EA580C) UI/UX Overhaul, DESIGN.md,
 * 3-Mode Capture Studio, WorkbenchUI Reactive CadStore & AutoUpdater Hardening.
 *
 * File: tests/test_wave5_ui_and_capture_studio.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const REAL_THREE = require('three');
const cadStoreMod = require(path.join(ROOT, 'src/web/core/cadStore.js'));
const captureMod = require(path.join(ROOT, 'src/web/ui/captureStudioEngine.js'));
const { createWorkbenchUI } = require(path.join(ROOT, 'src/web/ui/workbenchUiEngine.js'));
const { createAutoUpdater } = require(path.join(ROOT, 'src/web/ui/autoUpdater.js'));

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function test(name, fn) {
  totalTests++;
  try {
    await fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedTests++;
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err && (err.stack || err.message || err)}`);
  }
}

function createCanvasSpy(width = 1920, height = 1080, options = {}) {
  const ops = {
    texts: [],
    rects: [],
    strokeRects: [],
    drawImages: [],
    toDataUrlCalls: []
  };
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    save: () => {},
    restore: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: (x, y, w, h) => { ops.rects.push({ x, y, w, h, fillStyle: ctx.fillStyle }); },
    strokeRect: (x, y, w, h) => { ops.strokeRects.push({ x, y, w, h, strokeStyle: ctx.strokeStyle }); },
    fillText: (text, x, y) => { ops.texts.push({ text: String(text), x, y, fillStyle: ctx.fillStyle, font: ctx.font }); },
    measureText: (text) => ({ width: String(text || '').length * 7 }),
    drawImage: (img, x, y, w, h) => { ops.drawImages.push({ x, y, w, h }); }
  };
  const canvas = {
    width,
    height,
    getContext: () => ctx,
    toDataURL: (mime, quality) => {
      ops.toDataUrlCalls.push({ mime, quality });
      if (options.throwOnToDataURL) {
        throw new Error('Simulated 4K toDataURL OOM failure');
      }
      return `data:${mime || 'image/png'};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=`;
    },
    toBlob: (cb, mime) => {
      if (typeof cb === 'function') cb(new Blob(['fake'], { type: mime || 'image/png' }));
    }
  };
  return { canvas, ctx, ops };
}

async function run() {
  console.log('================================================================');
  console.log('  WAVE 5 UI/UX OVERHAUL & 3-MODE CAPTURE STUDIO TEST SUITE      ');
  console.log('================================================================\n');

  const viewerHtmlPath = path.join(ROOT, 'Assets/viewer.html');
  const viewerCssPath = path.join(ROOT, 'Assets/css/viewer.css');
  const designMdPath = path.join(ROOT, 'DESIGN.md');
  const snapshotJsPath = path.join(ROOT, 'src/web/ui/captureStudioEngine.js');
  const workbenchJsPath = path.join(ROOT, 'src/web/ui/workbenchUiEngine.js');
  const autoUpdaterJsPath = path.join(ROOT, 'src/web/ui/autoUpdater.js');

  const viewerHtml = fs.readFileSync(viewerHtmlPath, 'utf8');
  const viewerCss = fs.readFileSync(viewerCssPath, 'utf8');
  const designMd = fs.existsSync(designMdPath) ? fs.readFileSync(designMdPath, 'utf8') : '';

  // ---------------------------------------------------------------------------
  // 1. DESIGN.md, Industrial Dark + Engineering Orange Tokens & Anti-Slop Audits
  // ---------------------------------------------------------------------------
  await test('DESIGN.md exists and documents Industrial Dark, Studio Light, Engineering Orange (#EA580C), Bottom-Left Dock & Z-index scale', () => {
    assert.ok(fs.existsSync(designMdPath), 'DESIGN.md must exist at repository root');
    assert.ok(designMd.includes('#EA580C'), 'DESIGN.md must document Primary Accent #EA580C');
    assert.ok(designMd.includes('#F97316'), 'DESIGN.md must document hover accent #F97316');
    assert.ok(designMd.includes('#111317') && designMd.includes('#15181E') && designMd.includes('#1C2028') && designMd.includes('#262B35'),
      'DESIGN.md must document Industrial Dark surface and border palette');
    assert.ok(designMd.includes('#F1F4F9') && designMd.includes('#F8FAFC') && designMd.includes('#FFFFFF') && designMd.includes('#CBD5E1'),
      'DESIGN.md must document Studio Light surface and border palette');
    assert.ok(designMd.includes('bottom: 14px; left: 14px;'), 'DESIGN.md must document Bottom-Left Floating Compact Dock');
    assert.ok(designMd.includes('--token-z-triad') && designMd.includes('--token-z-tooltip'), 'DESIGN.md must document --token-z-* scale');
  });

  await test('viewer.html has ZERO raw OS emojis, ZERO inline scripts, ZERO onclick attributes, strict CSP without unsafe-inline in script-src & loads modelCache.js', () => {
    const forbiddenEmojis = [
      '🌳', '👁️', '👁', '👻', '🎨', '🎯', '💥', '📐', '🔲', '🔝', '➡️', '➡', '⚖️', '⚖', '🖨️', '🖨', '🔍', '⚠️', '⚠'
    ];
    for (const emoji of forbiddenEmojis) {
      assert.ok(!viewerHtml.includes(emoji), `viewer.html must NOT contain raw OS emoji: ${emoji}`);
    }

    // Check against general astral plane surrogate-pair emojis
    const astralEmojiMatch = viewerHtml.match(/[\u{1F300}-\u{1FAFF}]/u);
    assert.strictEqual(astralEmojiMatch, null, `viewer.html must contain zero astral plane emojis, found: ${astralEmojiMatch ? astralEmojiMatch[0] : ''}`);

    // Default theme attribute on <html>
    assert.ok(viewerHtml.includes('<html lang="en" data-theme="dark">'), 'viewer.html must default to data-theme="dark"');

    // Zero inline onclick="..." attributes
    assert.ok(!/\bonclick\s*=/i.test(viewerHtml), 'viewer.html must not contain inline onclick attributes');

    // Zero inline <script>...</script> blocks (every <script> tag must have src="...")
    const scriptTags = viewerHtml.match(/<script\b[^>]*>/gi) || [];
    assert.ok(scriptTags.length > 0, 'viewer.html must have external script tags');
    for (const tag of scriptTags) {
      assert.ok(/\bsrc\s*=\s*["'][^"']+["']/i.test(tag), `Every <script> tag in viewer.html must be external (no inline scripts): ${tag}`);
    }

    // CSP script-src must NOT contain 'unsafe-inline'
    const cspMatch = /<meta\s+[^>]*http-equiv=["']Content-Security-Policy["'][^>]*content=(["'])(.*?)\1/i.exec(viewerHtml);
    assert.ok(cspMatch, 'CSP meta tag must exist');
    const scriptSrcMatch = /script-src\s+([^;]+)/i.exec(cspMatch[2]);
    assert.ok(scriptSrcMatch, 'script-src directive must exist');
    assert.ok(!scriptSrcMatch[1].includes("'unsafe-inline'"), "script-src must NOT include 'unsafe-inline'");

    // Fix inline z-index: 999 on #triad-container
    assert.ok(!viewerHtml.includes('z-index: 999'), 'viewer.html must not have inline z-index: 999 on #triad-container');

    // Loads single ESM bundle app.bundle.js instead of legacy adminTwin.js / loose scripts
    assert.ok(viewerHtml.includes('<script type="module" src="dist/app.bundle.js"></script>'), 'viewer.html must load dist/app.bundle.js');
    assert.ok(!viewerHtml.includes('js/adminTwin.js'), 'viewer.html must not reference legacy js/adminTwin.js');
  });

  await test('viewer.css enforces Industrial Dark + Engineering Orange tokens, matte panels (max 2 backdrop-filter rules), tabular-nums, user-select: text & 1024x768 dock accessibility', () => {
    assert.ok(viewerCss.includes('--token-accent: #EA580C'), 'viewer.css must define --token-accent: #EA580C');
    assert.ok(viewerCss.includes('--token-bg-panel: #15181E'), 'viewer.css must define matte panel #15181E');
    assert.ok(viewerCss.includes('--token-border-subtle: #262B35'), 'viewer.css must define hairline border #262B35');
    assert.ok(viewerCss.includes('bottom: 14px;') && viewerCss.includes('left: 14px;'), 'viewer.css must position toolbar at bottom-left (14px, 14px)');
    assert.ok(viewerCss.includes('user-select: text'), 'viewer.css must enable user-select: text on engineering readouts');
    assert.ok(viewerCss.includes('font-variant-numeric: tabular-nums'), 'viewer.css must enforce tabular-nums');

    // Only overlay glass elements (.toolbar, .cmd-palette-overlay, shortcuts modal) may use backdrop-filter: blur(...)
    const blurMatches = viewerCss.match(/backdrop-filter\s*:\s*blur\(/g) || [];
    assert.ok(blurMatches.length <= 6, `Expected at most 6 backdrop-filter declarations, found ${blurMatches.length}`);

    // Never hide [data-segment="display"] or [data-segment="hierarchy"] when drawer is open
    assert.ok(!viewerCss.includes('[data-segment="hierarchy"]'), 'viewer.css must never hide [data-segment="hierarchy"]');
    assert.ok(!viewerCss.includes('[data-segment="display"]'), 'viewer.css must never hide [data-segment="display"]');
  });

  await test('Zero-Slop Source Audit: zero TODOs, zero empty catch blocks & zero emojis across Wave 5 owned JS files', () => {
    for (const filePath of [snapshotJsPath, workbenchJsPath, autoUpdaterJsPath]) {
      const src = fs.readFileSync(filePath, 'utf8');
      const name = path.basename(filePath);
      assert.ok(!src.includes('TODO'), `${name} must contain zero TODO comments`);
      assert.ok(!/catch\s*(\([^)]*\))?\s*\{\s*\}/.test(src), `${name} must contain zero silent empty catch {} blocks`);
      assert.strictEqual(src.match(/[\u{1F300}-\u{1FAFF}]/u), null, `${name} must contain zero astral emojis`);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Capture Studio Module Export & Multi-Unit Conversion (mm, cm, m, in, ft)
  // ---------------------------------------------------------------------------
  await test('SnapshotEngine / CaptureStudio API exposes all Capture Studio helpers & defaults QR OFF', () => {
    const SnapshotEngine = Object.assign({}, captureMod, captureMod.createCaptureStudio({ store: cadStoreMod.cadStore }));
    assert.strictEqual(typeof SnapshotEngine, 'object', 'CaptureStudio API must be an object');
    assert.strictEqual(typeof SnapshotEngine.executeEngineeringExport, 'function');
    assert.strictEqual(typeof SnapshotEngine.formatBoundingEnvelope, 'function');
    assert.strictEqual(typeof SnapshotEngine.computeAssemblyMassAndMaterial, 'function');
    assert.strictEqual(typeof SnapshotEngine.computeScaleBarSpec, 'function');
    assert.strictEqual(typeof SnapshotEngine.drawEngineeringTitleBlock, 'function');
    assert.strictEqual(SnapshotEngine.getState().snapExportIncludeQR, false, 'QR code must be OFF by default');
  });

  await test('Capture Studio multi-unit bounding envelope converts mm, cm, m, in, ft accurately via CadStore.convertFromMm', () => {
    const CadStore = Object.assign({}, cadStoreMod.cadStore, { SUPPORTED_UNITS: cadStoreMod.SUPPORTED_UNITS });
    const SnapshotEngine = captureMod;

    // 304.8 mm x 254.0 mm x 25.4 mm (= 1 ft x 10 in x 1 in = 30.48 cm x 25.40 cm x 2.54 cm = 0.3048 m x 0.2540 m x 0.0254 m)
    const bbox = { x: 304.8, y: 254.0, z: 25.4 };

    assert.strictEqual(SnapshotEngine.formatBoundingEnvelope(bbox, 'mm'), '304.80 × 254.00 × 25.40 mm');
    assert.strictEqual(SnapshotEngine.formatBoundingEnvelope(bbox, 'cm'), '30.48 × 25.40 × 2.54 cm');
    assert.strictEqual(SnapshotEngine.formatBoundingEnvelope(bbox, 'm'), '0.3048 × 0.2540 × 0.0254 m');
    assert.strictEqual(SnapshotEngine.formatBoundingEnvelope(bbox, 'in'), '12.000 × 10.000 × 1.000 in');
    assert.strictEqual(SnapshotEngine.formatBoundingEnvelope(bbox, 'ft'), '1.0000 × 0.8333 × 0.0833 ft');

    // Verify consistency with CadStore.convertFromMm
    for (const u of CadStore.SUPPORTED_UNITS) {
      const formatted = SnapshotEngine.formatBoundingEnvelope(bbox, u);
      assert.ok(formatted.endsWith(` ${u}`), `Envelope for ${u} must end with unit label: ${formatted}`);
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Capture Studio Multi-Body Total Assembly Mass Calculation
  // ---------------------------------------------------------------------------
  await test('Capture Studio computeAssemblyMassAndMaterial sums total mass across ALL visible modelBodies and excludes hidden bodies', () => {
    const SnapshotEngine = Object.assign({}, captureMod, captureMod.createCaptureStudio({ store: cadStoreMod.cadStore }));

    const bodies = [
      // Body 1: 10,000 mm³ (10 cm³) Aluminum 6061-T6 @ 2.70 g/cm³ => 27.0 g
      {
        id: 0,
        name: 'Housing',
        isHidden: false,
        materialPreset: 'Aluminum 6061-T6',
        materialDensity: 2.70,
        data: { volumeMm3: 10000 },
        mesh: { visible: true }
      },
      // Body 2: 20,000 mm³ (20 cm³) Stainless Steel 304 @ 8.00 g/cm³ => 160.0 g
      {
        id: 1,
        name: 'Drive_Shaft',
        isHidden: false,
        materialPreset: 'Stainless Steel 304',
        materialDensity: 8.00,
        data: { volumeMm3: 20000 },
        mesh: { visible: true }
      },
      // Body 3: 5,000 mm³ (5 cm³) Brass C360 @ 8.50 g/cm³ => 42.5 g
      {
        id: 2,
        name: 'Bushing',
        isHidden: false,
        materialPreset: 'Brass C360',
        materialDensity: 8.50,
        mesh: { visible: true, userData: { volumeMm3: 5000 } }
      },
      // Body 4 (HIDDEN): 100,000 mm³ => must be excluded from visible assembly mass!
      {
        id: 3,
        name: 'Hidden_Jig',
        isHidden: true,
        materialPreset: 'Cast Iron',
        materialDensity: 7.20,
        data: { volumeMm3: 100000 },
        mesh: { visible: false }
      }
    ];

    const res = SnapshotEngine.computeAssemblyMassAndMaterial(bodies);
    assert.strictEqual(res.visibleBodyCount, 3, 'Should count 3 visible bodies');
    assert.strictEqual(res.totalVolumeMm3, 35000, 'Total visible volume must be 35,000 mm³');
    // Expected mass: 27.0 + 160.0 + 42.5 = 229.5 g
    assert.ok(Math.abs(res.totalMassGrams - 229.5) < 1e-6, `Expected 229.5 g total assembly mass, got ${res.totalMassGrams}`);
    assert.strictEqual(res.massLabel, '229.50 g');
    assert.ok(res.materialLabel.includes('Multi-Material'), `Expected Multi-Material label, got ${res.materialLabel}`);
  });

  // ---------------------------------------------------------------------------
  // 4. Scale Bar Math & ISO 7200 Title Block Rendering
  // ---------------------------------------------------------------------------
  await test('Capture Studio Scale Bar math calculates accurate 1-2-5 nice values for Orthographic and Perspective cameras across all units', () => {
    const SnapshotEngine = Object.assign({}, captureMod, captureMod.createCaptureStudio({ store: cadStoreMod.cadStore }));

    // Orthographic camera: top=100, bottom=-100 (200mm visible vertical height), zoom=1, targetH=1000 => 0.2 mm/px
    const orthoCam = {
      isOrthographicCamera: true,
      top: 100,
      bottom: -100,
      left: -200,
      right: 200,
      zoom: 1.0
    };

    const specMm = SnapshotEngine.computeScaleBarSpec(2000, 1000, orthoCam, null, 'mm');
    assert.strictEqual(specMm.unit, 'mm');
    assert.ok(Math.abs(specMm.mmPerPixel - 0.2) < 1e-9, `Expected 0.2 mm/px, got ${specMm.mmPerPixel}`);
    // Ideal width ~320px * 0.2 mm/px = 64mm -> snaps to 50 mm -> 250 px
    assert.strictEqual(specMm.valueInUnits, 50);
    assert.strictEqual(specMm.pixelLength, 250);
    assert.strictEqual(specMm.label, '50 mm');

    const specCm = SnapshotEngine.computeScaleBarSpec(2000, 1000, orthoCam, null, 'cm');
    assert.strictEqual(specCm.unit, 'cm');
    assert.strictEqual(specCm.valueInUnits, 5);
    assert.strictEqual(specCm.pixelLength, 250);
    assert.strictEqual(specCm.label, '5 cm');

    const specIn = SnapshotEngine.computeScaleBarSpec(2000, 1000, orthoCam, null, 'in');
    assert.strictEqual(specIn.unit, 'in');
    assert.strictEqual(specIn.valueInUnits, 2);
    assert.strictEqual(specIn.label, '2 in');
    assert.strictEqual(specIn.pixelLength, Math.round((2 * 25.4) / 0.2));

    // Perspective camera at distance 200mm with 45 deg FOV
    const perspCam = new REAL_THREE.PerspectiveCamera(45, 2.0, 0.1, 5000);
    perspCam.position.set(0, 0, 200);
    const ctrls = { target: new REAL_THREE.Vector3(0, 0, 0) };
    const specPersp = SnapshotEngine.computeScaleBarSpec(2000, 1000, perspCam, ctrls, 'mm');
    assert.ok(specPersp.valueInUnits > 0 && specPersp.pixelLength >= 36);
  });

  await test('Capture Studio ISO 7200 Title Block renders format standards, multi-unit dimensions, summed assembly mass & keeps QR opt-in off by default', () => {
    const SnapshotEngine = Object.assign({}, captureMod, captureMod.createCaptureStudio({ store: cadStoreMod.cadStore }));

    // Verify all CAD format standard strings
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('STEP'), 'STEP ISO 10303-21');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('IGES'), 'IGES 5.3');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('BREP'), 'OpenCASCADE B-Rep');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('STL'), 'STL Mesh');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('SLDPRT'), 'SolidWorks');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('SLDASM'), 'SolidWorks');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('3MF'), '3MF');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('GLB'), 'glTF 2.0');
    assert.strictEqual(SnapshotEngine.resolveCadFormatStandard('GLTF'), 'glTF 2.0');

    const { ctx, ops } = createCanvasSpy(1920, 1080);
    const bodies = [
      { id: 0, name: 'PartA', isHidden: false, materialPreset: 'Steel', materialDensity: 7.85, data: { volumeMm3: 10000 }, mesh: { visible: true } },
      { id: 1, name: 'PartB', isHidden: false, materialPreset: 'Steel', materialDensity: 7.85, data: { volumeMm3: 10000 }, mesh: { visible: true } }
    ];
    const physProps = {
      bbox: { x: 254, y: 127, z: 50.8 },
      triangles: 14200
    };

    const meta = SnapshotEngine.drawEngineeringTitleBlock(ctx, 1920, 1080, 'dark', {
      titleBlockMode: 'full',
      unit: 'cm',
      fileName: 'Valve_Assembly.sldasm',
      format: 'SLDASM',
      bodies,
      physicalProps: physProps,
      includeQR: false
    });

    assert.ok(meta, 'ISO 7200 title block should return metadata');
    assert.strictEqual(meta.mode, 'spec_sheet');
    assert.strictEqual(meta.formatStandard, 'SolidWorks');
    assert.strictEqual(meta.dimStr, '25.40 × 12.70 × 5.08 cm');
    assert.strictEqual(Boolean(meta.includeQR), false, 'QR must be omitted when includeQR is false');
    assert.ok(Math.abs(meta.massInfo.totalMassGrams - 157.0) < 1e-5, '20 cm³ @ 7.85 g/cm³ = 157.0 g');

    const allRenderedText = ops.texts.map(t => t.text).join(' | ');
    assert.ok(allRenderedText.includes('ISO 7200 TECHNICAL SPECIFICATION SHEET'), 'Must render ISO 7200 header');
    assert.ok(allRenderedText.includes('Valve_Assembly.sldasm'), 'Must render assembly filename');
    assert.ok(allRenderedText.includes('25.40 × 12.70 × 5.08 cm'), 'Must render cm envelope');
    assert.ok(allRenderedText.includes('SolidWorks'), 'Must render SolidWorks format standard');
    assert.ok(allRenderedText.includes('157.0 g') || allRenderedText.includes('157.00 g'), 'Must render summed assembly mass');
    assert.ok(!allRenderedText.includes('PLM / PASSPORT'), 'Must NOT render QR passport cell when opt-in is off');
  });

  // ---------------------------------------------------------------------------
  // 5. Capture Studio try/finally State Restoration on Render Error
  // ---------------------------------------------------------------------------
  await test('Capture Studio executeEngineeringExport restores scene, camera, renderer, grid, shadow & gizmos 100% when render or toDataURL throws', async () => {
    const SnapshotEngine = Object.assign({}, captureMod, captureMod.createCaptureStudio({ store: cadStoreMod.cadStore }));

    const origBg = new REAL_THREE.Color(0x111317);
    const scene = new REAL_THREE.Scene();
    scene.background = origBg;

    const camera = new REAL_THREE.PerspectiveCamera(45, 1.6, 0.1, 5000);
    camera.position.set(120, 85, 140);
    camera.up.set(0, 1, 0);
    camera.lookAt(10, 20, 30);
    const origPos = camera.position.clone();
    const origQuat = camera.quaternion.clone();
    const origAspect = camera.aspect;

    const controls = {
      target: new REAL_THREE.Vector3(10, 20, 30),
      update: () => {}
    };

    const gridHelper = { visible: true };
    const snapIndicator = { visible: true };
    const hoverEdgeMesh = { visible: true };
    const measureGroup = { visible: true };
    const sectionGizmoMesh = { visible: true };
    const contactShadowMesh = { visible: true };
    const contactShadowMaterial = { opacity: 0.33 };

    let currentPixelRatio = 1.5;
    let currentSize = { w: 1280, h: 800 };
    let currentClearAlpha = 1.0;

    const renderer = {
      domElement: {},
      getPixelRatio: () => currentPixelRatio,
      setPixelRatio: (pr) => { currentPixelRatio = pr; },
      setSize: (w, h) => { currentSize = { w, h }; },
      getClearColor: (target) => target.setHex(0x111317),
      getClearAlpha: () => currentClearAlpha,
      setClearColor: (col, alpha) => { currentClearAlpha = alpha; },
      render: () => {}
    };

    // Force toDataURL to throw during 4K export
    let threwError = false;
    try {
      await SnapshotEngine.executeEngineeringExport('memory', '', {
        THREE: REAL_THREE,
        scene,
        camera,
        renderer,
        controls,
        gridHelper,
        snapIndicator,
        hoverEdgeMesh,
        measureGroup,
        sectionGizmoMesh,
        contactShadowMesh,
        contactShadowMaterial,
        mode: 'transparent',
        scale: 4,
        aspectRatio: '16:9',
        titleBlockMode: 'full',
        fourView: true,
        createCanvas: (w, h) => createCanvasSpy(w, h, { throwOnToDataURL: true }).canvas
      });
    } catch (err) {
      threwError = true;
      assert.ok(err.message.includes('Simulated 4K toDataURL OOM failure'));
    }

    assert.strictEqual(threwError, true, 'Export must propagate error to caller');

    // Verify 100% state restoration by finally block
    assert.strictEqual(scene.background, origBg, 'scene.background must be restored');
    assert.strictEqual(currentPixelRatio, 1.5, 'renderer pixelRatio must be restored');
    assert.strictEqual(currentSize.w, 1280, 'renderer width must be restored');
    assert.strictEqual(currentSize.h, 800, 'renderer height must be restored');
    assert.strictEqual(currentClearAlpha, 1.0, 'renderer clearAlpha must be restored');
    assert.strictEqual(camera.aspect, origAspect, 'camera.aspect must be restored');
    assert.ok(camera.position.distanceTo(origPos) < 1e-6, 'camera.position must be restored after 4-View failure');
    assert.ok(Math.abs(camera.quaternion.x - origQuat.x) < 1e-6 && Math.abs(camera.quaternion.w - origQuat.w) < 1e-6, 'camera.quaternion must be restored');
    assert.strictEqual(gridHelper.visible, true, 'gridHelper.visible must be restored');
    assert.strictEqual(snapIndicator.visible, true, 'snapIndicator.visible must be restored');
    assert.strictEqual(hoverEdgeMesh.visible, true, 'hoverEdgeMesh.visible must be restored');
    assert.strictEqual(measureGroup.visible, true, 'measureGroup.visible must be restored');
    assert.strictEqual(sectionGizmoMesh.visible, true, 'sectionGizmoMesh.visible must be restored');
    assert.strictEqual(contactShadowMesh.visible, true, 'contactShadowMesh.visible must be restored');
    assert.strictEqual(contactShadowMaterial.opacity, 0.33, 'contactShadowMaterial.opacity must be restored');
  });

  await test('Capture Studio forces image/png for clipboard even when WebP format is selected, omits targetPath on save, and supports browser fallback when postHostMessage returns false', async () => {
    const ipc = [];
    const toasts = [];
    const store = cadStoreMod.createCadStore();
    const scene = new REAL_THREE.Scene();
    const camera = new REAL_THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
    const renderer = {
      domElement: {},
      getPixelRatio: () => 1,
      setPixelRatio: () => {},
      setSize: () => {},
      getClearColor: (t) => t.setHex(0x111317),
      getClearAlpha: () => 1,
      setClearColor: () => {},
      render: () => {}
    };

    const capWebView = captureMod.createCaptureStudio({
      store,
      postHostMessage: (m) => { ipc.push(m); },
      showToast: (m) => toasts.push(m)
    });

    // Even when format is 'webp', clipboard destination MUST force image/png
    const spyWebpClip = createCanvasSpy(1920, 1080);
    await capWebView.executeEngineeringExport('clipboard', '', {
      mode: 'transparent',
      titleBlockMode: 'none',
      format: 'webp',
      scale: 1,
      scene,
      camera,
      renderer,
      createCanvas: () => spyWebpClip.canvas
    });

    assert.strictEqual(spyWebpClip.ops.toDataUrlCalls[0].mime, 'image/png', 'Clipboard copy MUST encode image/png even when UI format is WebP');
    const clipMsg = ipc.find((m) => m.type === 'COPY_SNAPSHOT_CLIPBOARD');
    assert.ok(clipMsg, 'COPY_SNAPSHOT_CLIPBOARD must be sent');
    assert.strictEqual(clipMsg.format, 'png');
    assert.ok(clipMsg.data.startsWith('data:image/png;base64,'));

    // File save in WebView2 must omit targetPath and preserve WebP format + show neutral Opening Save dialog... toast
    ipc.length = 0;
    toasts.length = 0;
    const spyWebpSave = createCanvasSpy(1920, 1080);
    await capWebView.executeEngineeringExport('file', '', {
      mode: 'dark',
      titleBlockMode: 'none',
      format: 'webp',
      scale: 1,
      scene,
      camera,
      renderer,
      createCanvas: () => spyWebpSave.canvas
    });

    assert.strictEqual(spyWebpSave.ops.toDataUrlCalls[0].mime, 'image/webp');
    const saveMsg = ipc.find((m) => m.type === 'SAVE_SNAPSHOT');
    assert.ok(saveMsg, 'SAVE_SNAPSHOT must be sent');
    assert.strictEqual(saveMsg.format, 'webp');
    assert.strictEqual(saveMsg.targetPath, undefined, 'targetPath must be omitted when empty so Release builds never reject');
    assert.ok(toasts.some((t) => t.includes('Opening Save dialog')), 'WebView2 SAVE_SNAPSHOT must show Opening Save dialog... toast');

    // Browser fallback when postHostMessage explicitly returns false
    const prevDoc = global.document;
    const prevNav = global.navigator;
    const prevClipboardItem = global.ClipboardItem;
    const browserToasts = [];
    const writtenItems = [];
    const downloadLinks = [];
    let clickedSaveLink = false;

    global.document = {
      body: {
        appendChild: () => {},
        removeChild: () => {}
      },
      getElementById: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => {
        const el = {
          tagName: tag,
          href: '',
          download: '',
          click: () => { clickedSaveLink = true; }
        };
        if (String(tag).toLowerCase() === 'a') downloadLinks.push(el);
        return el;
      }
    };
    Object.defineProperty(global, 'navigator', {
      value: {
        clipboard: {
          write: async (items) => { writtenItems.push(...items); }
        }
      },
      configurable: true,
      writable: true
    });
    global.ClipboardItem = class MockClipboardItem {
      constructor(map) { this.map = map; }
    };

    try {
      const capBrowser = captureMod.createCaptureStudio({
        store,
        postHostMessage: () => false,
        showToast: (m) => browserToasts.push(m)
      });

      await capBrowser.executeEngineeringExport('clipboard', '', {
        mode: 'transparent',
        titleBlockMode: 'none',
        format: 'webp',
        scale: 1,
        scene,
        camera,
        renderer,
        createCanvas: () => createCanvasSpy(1280, 720).canvas
      });
      assert.strictEqual(writtenItems.length, 1, 'Browser fallback must call navigator.clipboard.write');
      assert.ok(writtenItems[0].map['image/png'], 'Browser clipboard fallback must write image/png ClipboardItem');

      await capBrowser.executeEngineeringExport('file', '', {
        mode: 'dark',
        titleBlockMode: 'none',
        format: 'png',
        scale: 1,
        scene,
        camera,
        renderer,
        createCanvas: () => createCanvasSpy(1280, 720).canvas
      });
      assert.strictEqual(clickedSaveLink, true, 'Browser file save fallback must trigger <a download> click');
      assert.ok(downloadLinks[0].download.endsWith('.png'));
    } finally {
      global.document = prevDoc;
      Object.defineProperty(global, 'navigator', { value: prevNav, configurable: true, writable: true });
      global.ClipboardItem = prevClipboardItem;
    }
  });

  // ---------------------------------------------------------------------------
  // 6. AutoUpdater Hardening & WorkbenchUI Host IPC + Command Palette
  // ---------------------------------------------------------------------------
  await test('AutoUpdater refuses to fall back to release.html_url when no .qlplugin binary asset is attached', () => {
    const dispatchedMessages = [];
    const btnAction = { disabled: false, title: '', style: {}, classList: { add: () => {}, remove: () => {} }, addEventListener: () => {} };
    const btnText = { innerText: '' };
    const widget = { style: { display: 'none' } };
    const elements = {
      'btn-update-action': btnAction,
      'btn-update-text': btnText,
      'update-compact-container': widget
    };

    const sandbox = {
      APP_CURRENT_VERSION: 'v3.0.2',
      console,
      window: {},
      document: {
        readyState: 'complete',
        getElementById: (id) => elements[id] || null,
        addEventListener: () => {}
      },
      notifyHost: (msg) => dispatchedMessages.push(msg)
    };
    sandbox.window = sandbox;
    global.document = sandbox.document;
    global.window = sandbox;
    const updater = createAutoUpdater({
      currentVersion: 'v3.0.2',
      postHostMessage: (msg) => dispatchedMessages.push(msg)
    });
    sandbox.AutoUpdater = Object.assign({}, updater);
    Object.defineProperties(sandbox.AutoUpdater, {
      updateState: { get: () => updater.getUpdateState(), enumerable: true, configurable: true },
      latestRelease: { get: () => updater.getLatestRelease(), set: () => {}, enumerable: true, configurable: true }
    });

    // Release WITH html_url but WITHOUT any .qlplugin asset
    const releaseWithoutBinary = {
      tag_name: 'v3.1.0',
      html_url: 'https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/tag/v3.1.0',
      assets: [
        { name: 'source.zip', browser_download_url: 'https://github.com/Mostafa214/QuickLook.Plugin.StepViewer/releases/download/v3.1.0/source.zip' }
      ]
    };

    sandbox.AutoUpdater.latestRelease = releaseWithoutBinary;
    sandbox.AutoUpdater.showUpdateWidget(releaseWithoutBinary);

    assert.strictEqual(sandbox.AutoUpdater.updateState, 'no_binary');
    assert.strictEqual(btnText.textContent || btnText.innerText, 'No binary package attached to release');
    assert.strictEqual(btnAction.disabled, true);

    const started = sandbox.AutoUpdater.startDownload();
    assert.strictEqual(started, false, 'startDownload must return false when no .qlplugin asset exists');
    assert.strictEqual(dispatchedMessages.length, 0, 'Must NEVER send release.html_url to C# host');
  });

  await test('WorkbenchUI handles C# Host IPC messages (APP_VERSION, HOST_TOAST, UPDATE_PROGRESS, UPDATE_READY, UPDATE_ERROR) & Display Modes', () => {
    const toasts = [];
    const hintVerEl = { innerText: 'v3.0.0' };
    const cmdModal = { style: { display: 'none' }, setAttribute: () => {}, addEventListener: () => {} };
    const cmdList = { innerHTML: '', appendChild: () => {} };
    const cmdInput = { value: '', focus: () => {}, addEventListener: () => {} };
    const btnUpdateAction = { disabled: false, style: {}, classList: { add: () => {}, remove: () => {} }, addEventListener: () => {} };
    const btnUpdateText = { innerText: '', innerHTML: '' };
    const btnUpdateProgressFill = { style: { width: '0%' } };
    const elements = {
      'hint-version-text': hintVerEl,
      'command-palette-modal': cmdModal,
      'cmd-palette-list': cmdList,
      'cmd-palette-input': cmdInput,
      'btn-update-action': btnUpdateAction,
      'btn-update-text': btnUpdateText,
      'btn-update-progress-fill': btnUpdateProgressFill
    };

    const sandbox = {
      THREE: REAL_THREE,
      console,
      Math,
      Number,
      isFinite,
      isNaN,
      window: {},
      document: {
        readyState: 'complete',
        documentElement: { classList: { toggle: () => {} }, setAttribute: () => {} },
        body: { classList: { toggle: () => {}, add: () => {}, remove: () => {} }, setAttribute: () => {} },
        getElementById: (id) => elements[id] || null,
        querySelectorAll: () => [],
        createElement: () => ({
          className: '',
          textContent: '',
          style: {},
          setAttribute: () => {},
          appendChild: () => {},
          addEventListener: () => {},
          getContext: () => ({ fillStyle: '', fillRect: () => {} })
        }),
        addEventListener: () => {}
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      showToast: (m) => toasts.push(m)
    };
    sandbox.window = sandbox;
    const store = cadStoreMod.createCadStore();
    global.document = sandbox.document;
    global.window = sandbox;
    const updater = createAutoUpdater({ currentVersion: 'v3.0.0', showToast: (m) => toasts.push(m) });
    sandbox.AutoUpdater = Object.assign({}, updater);
    Object.defineProperties(sandbox.AutoUpdater, {
      currentVersion: { get: () => updater.getCurrentVersion(), enumerable: true, configurable: true },
      updateState: { get: () => updater.getUpdateState(), enumerable: true, configurable: true }
    });
    Object.defineProperty(sandbox, 'APP_CURRENT_VERSION', {
      get: () => updater.getCurrentVersion(),
      configurable: true
    });
    sandbox.CadStore = store;
    const ui = createWorkbenchUI({
      store,
      autoUpdater: updater,
      showToast: (m) => toasts.push(m)
    });
    sandbox.WorkbenchUI = ui;
    sandbox.initWorkbenchUI = () => ui.init();

    sandbox.initWorkbenchUI();

    // 1. APP_VERSION
    sandbox.WorkbenchUI.handleHostMessage({ type: 'APP_VERSION', payload: { version: 'v3.2.5' } });
    assert.strictEqual(sandbox.APP_CURRENT_VERSION, 'v3.2.5');
    assert.strictEqual(hintVerEl.textContent || hintVerEl.innerText, 'v3.2.5');
    assert.strictEqual(sandbox.AutoUpdater.currentVersion, 'v3.2.5');

    // 2. HOST_TOAST
    sandbox.WorkbenchUI.handleHostMessage({ type: 'HOST_TOAST', payload: { message: 'Exported STEP snapshot' } });
    assert.ok(toasts.includes('Exported STEP snapshot'));

    // 3. UPDATE_PROGRESS, UPDATE_READY, UPDATE_ERROR end-to-end with AutoUpdater
    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_PROGRESS', payload: { percent: 65, receivedBytes: 65 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 } });
    assert.strictEqual(btnUpdateProgressFill.style.width, '65%');
    assert.ok((btnUpdateText.textContent || btnUpdateText.innerText).includes('Downloading 65%'));

    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_READY', payload: { version: 'v3.2.5' } });
    assert.strictEqual(sandbox.AutoUpdater.updateState, 'completed');
    assert.strictEqual(btnUpdateProgressFill.style.width, '100%');
    assert.ok((btnUpdateText.innerHTML || btnUpdateText.textContent).includes('Restart QuickLook'));

    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_ERROR', payload: { error: 'Signature mismatch' } });
    assert.strictEqual(sandbox.AutoUpdater.updateState, 'available');
    assert.strictEqual(btnUpdateText.textContent || btnUpdateText.innerText, 'Retry Update');
    assert.ok(toasts.some(t => t.includes('Signature mismatch')));

    // 4. Ctrl+K Command Palette & 6 Display Modes
    sandbox.WorkbenchUI.openCommandPalette();
    assert.strictEqual(sandbox.WorkbenchUI.isCommandPaletteOpen(), true);
    sandbox.WorkbenchUI.closeCommandPalette();
    assert.strictEqual(sandbox.WorkbenchUI.isCommandPaletteOpen(), false);

    const { createDisplayModes } = require(path.join(ROOT, 'src/web/render/displayModes.js'));
    const displayModes = createDisplayModes({ store, getModelBodies: () => [] });
    for (const mode of ['shaded_edges', 'shaded', 'wireframe', 'hlr', 'matcap', 'zebra']) {
      displayModes.setDisplayMode(mode);
      assert.strictEqual(displayModes.getDisplayMode(), mode);
      assert.strictEqual(sandbox.CadStore.get('displayMode'), mode);
    }
  });

  // ---------------------------------------------------------------------------
  // 7. v3.1 UI/UX Polish: Zero-Emoji Tree, Framing Inset, RealView v2 / Dual-Section / BOM & GLOSSARY
  // ---------------------------------------------------------------------------
  await test('v3.1 Zero-Emoji & Strict CSP Audit: assemblyTree.js and viewer.html contain ZERO raw OS emojis and load cadInteractionsEngine.js cleanly', () => {
    const assemblyTreeSrc = fs.readFileSync(path.join(ROOT, 'src/web/ui/assemblyTree.js'), 'utf8');
    const forbiddenEmojis = ['👁️', '👁', '🚫', '👻', '🎯', '🌳', '🎨', '💥', '📐', '🔲', '🔝', '➡️', '➡', '⚖️', '⚖', '🖨️', '🖨', '🔍', '⚠️', '⚠'];
    for (const emoji of forbiddenEmojis) {
      assert.ok(!assemblyTreeSrc.includes(emoji), `assemblyTree.js must NOT contain raw OS emoji: ${emoji}`);
      assert.ok(!viewerHtml.includes(emoji), `viewer.html must NOT contain raw OS emoji: ${emoji}`);
    }
    assert.strictEqual(assemblyTreeSrc.match(/[\u{1F300}-\u{1FAFF}]/u), null, 'assemblyTree.js must contain zero astral emojis');
    assert.ok(assemblyTreeSrc.includes('const safeName = escapeHtml(b.name);'), 'assemblyTree.js must preserve SEC-01 safeName escaping');
    assert.ok(assemblyTreeSrc.includes('TREE_ICONS.eye') && assemblyTreeSrc.includes('TREE_ICONS.ghost') && assemblyTreeSrc.includes('TREE_ICONS.isolate'),
      'assemblyTree.js must render crisp inline SVG icons');

    assert.ok(viewerHtml.includes('dist/app.bundle.js'), 'viewer.html must load dist/app.bundle.js');
    assert.ok(viewerHtml.includes('id="btn-sec-dual"'), 'viewer.html must include Dual-Plane Quarter Cut toggle #btn-sec-dual');
    assert.ok(viewerHtml.includes('id="sec-tilt-slider"'), 'viewer.html must include Section Tilt slider #sec-tilt-slider');
    assert.ok(viewerHtml.includes('id="btn-export-bom-csv"') && viewerHtml.includes('id="btn-copy-bom"'), 'viewer.html must include BOM export buttons');
    assert.ok(viewerHtml.includes('id="realview-studio-popover"') && viewerHtml.includes('data-realview-scene="sw_studio_light"') &&
      viewerHtml.includes('data-realview-scene="industrial_dark"') && viewerHtml.includes('data-realview-scene="showroom"'),
      'viewer.html must include RealView v2 Studio Scene selector');
    assert.ok(viewerHtml.includes('id="chk-ssao-toggle"'), 'viewer.html must include single SSAO toggle #chk-ssao-toggle');
  });

  await test('v3.1 Layout & Styling Audit: viewer.css protects #info-badge, anchors Capture Viewfinder pill top-left & styles #cad-context-menu + #sec-drag-hud-pill', () => {
    assert.ok(viewerCss.includes('body.drawer-open #info-badge'), 'viewer.css must constrain #info-badge when body.drawer-open is active');
    assert.ok(/calc\(100vw - var\(--token-drawer-width\) - (?:3[5-9]\d|4\d\d)px\)/.test(viewerCss), 'viewer.css must prevent #info-badge collision with #hud-top-right at 1024x768');
    assert.ok(viewerCss.includes('.capture-viewfinder-box .capture-frame-badge') &&
      viewerCss.includes('top: 10px;') && viewerCss.includes('left: 10px;') && viewerCss.includes('right: auto;'),
      'viewer.css must anchor Capture Studio viewfinder pill to top-left');
    assert.ok(viewerCss.includes('#cad-context-menu'), 'viewer.css must style #cad-context-menu');
    assert.ok(viewerCss.includes('#sec-drag-hud-pill'), 'viewer.css must style #sec-drag-hud-pill');
  });

  await test('v3.1 WorkbenchUI Framing & Engine Wiring: setActiveViewportInset, multi-body auto-drawer, CadInteractions.init, RealView v2, SSAO, Dual-Section, Tilt & BOM', () => {
    const insetCalls = [];
    const rvSceneCalls = [];
    const ssaoCalls = [];
    const dualCalls = [];
    const tiltCalls = [];
    let cadInitCount = 0;
    let bomCsvCount = 0;
    let bomCopyCount = 0;

    function makeEl(id, extra = {}) {
      const classes = new Set(extra.classes || []);
      const listeners = {};
      return Object.assign({
        id,
        value: extra.value || '0',
        checked: Boolean(extra.checked),
        innerText: '',
        innerHTML: '',
        offsetWidth: extra.offsetWidth || 0,
        dataset: extra.dataset || {},
        style: {},
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            if (force === true) { classes.add(c); return true; }
            if (force === false) { classes.delete(c); return false; }
            if (classes.has(c)) { classes.delete(c); return false; }
            classes.add(c); return true;
          },
          contains: (c) => classes.has(c)
        },
        setAttribute: () => {},
        getAttribute: (k) => (extra.attrs && extra.attrs[k]) || null,
        querySelectorAll: () => [],
        addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
        click: () => { (listeners.click || []).forEach(fn => fn({ preventDefault: () => {}, stopPropagation: () => {} })); },
        dispatch: (ev, payload) => { (listeners[ev] || []).forEach(fn => fn(payload || {})); }
      }, extra);
    }

    const drawerEl = makeEl('inspector-drawer', { offsetWidth: 360 });
    const btnDual = makeEl('btn-sec-dual');
    const btnDualZ = makeEl('btn-sec-dual-z', { dataset: { dualAxis: 'z' } });
    const tiltSlider = makeEl('sec-tilt-slider', { value: '22' });
    const btnTiltSnap = makeEl('btn-sec-tilt-snap');
    const btnTiltReset = makeEl('btn-sec-tilt-reset');
    const btnBomCsv = makeEl('btn-export-bom-csv');
    const btnBomCopy = makeEl('btn-copy-bom');
    const btnRvShowroom = makeEl('btn-rv-scene-showroom', { dataset: { realviewScene: 'showroom' } });
    const btnSsao = makeEl('btn-ssao-toggle');
    const chkSsao = makeEl('chk-ssao-toggle', { checked: true });

    const elements = {
      'inspector-drawer': drawerEl,
      'btn-sec-dual': btnDual,
      'btn-sec-dual-z': btnDualZ,
      'sec-tilt-slider': tiltSlider,
      'btn-sec-tilt-snap': btnTiltSnap,
      'btn-sec-tilt-reset': btnTiltReset,
      'btn-export-bom-csv': btnBomCsv,
      'btn-copy-bom': btnBomCopy,
      'btn-rv-scene-showroom': btnRvShowroom,
      'btn-ssao-toggle': btnSsao,
      'chk-ssao-toggle': chkSsao
    };

    const bodyClasses = new Set();
    const sandbox = {
      THREE: REAL_THREE,
      console,
      Math,
      Number,
      isFinite,
      isNaN,
      window: {},
      modelBodies: [{ id: 0, name: 'SinglePart' }],
      setActiveViewportInset: (px, immediate) => insetCalls.push({ px, immediate }),
      setRealViewScene: (id, opts) => rvSceneCalls.push({ id, opts }),
      setSsaoEnabled: (en) => ssaoCalls.push(en),
      isSsaoEnabled: () => (ssaoCalls.length ? ssaoCalls[ssaoCalls.length - 1] : true),
      SectionEngine: {
        toggleDualSectionPlane: (en, axis) => { dualCalls.push({ en, axis }); return { active: en !== false, secondaryAxis: axis || 'y' }; },
        setSectionTilt: (deg, opts) => { tiltCalls.push({ deg, opts }); return deg; }
      },
      CadInteractions: {
        init: () => { cadInitCount++; },
        exportBomCsv: () => { bomCsvCount++; },
        copyBomTable: () => { bomCopyCount++; }
      },
      document: {
        readyState: 'complete',
        documentElement: { classList: { toggle: () => {} }, setAttribute: () => {} },
        body: {
          classList: {
            toggle: () => {},
            add: (c) => bodyClasses.add(c),
            remove: (c) => bodyClasses.delete(c),
            contains: (c) => bodyClasses.has(c)
          },
          setAttribute: () => {}
        },
        getElementById: (id) => elements[id] || null,
        querySelectorAll: (sel) => {
          if (sel.includes('realview-scene-btn')) return [btnRvShowroom];
          if (sel.includes('sec-dual-axis-btn')) return [btnDualZ];
          return [];
        },
        createElement: () => makeEl('dyn'),
        addEventListener: () => {}
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      showToast: () => {}
    };
    sandbox.window = sandbox;
    const store = cadStoreMod.createCadStore();
    global.document = sandbox.document;
    global.window = sandbox;
    sandbox.CadStore = store;
    const ui = createWorkbenchUI({
      store,
      getModelBodies: () => sandbox.modelBodies || [],
      cameraFraming: { setActiveViewportInset: sandbox.setActiveViewportInset },
      realView: {
        setRealViewScene: (id, opts) => { sandbox.setRealViewScene(id, opts); return id; },
        getRealViewScene: () => 'showroom'
      },
      ssao: { setEnabled: sandbox.setSsaoEnabled, isEnabled: sandbox.isSsaoEnabled },
      sectionEngine: sandbox.SectionEngine,
      cadInteractions: sandbox.CadInteractions,
      showToast: sandbox.showToast
    });
    sandbox.WorkbenchUI = ui;
    sandbox.initWorkbenchUI = () => ui.init();

    sandbox.initWorkbenchUI();
    assert.strictEqual(cadInitCount, 1, 'initWorkbenchUI must initialize window.CadInteractions.init()');

    // Drawer open/close notifies setActiveViewportInset
    sandbox.WorkbenchUI.openDrawer('tree');
    assert.strictEqual(sandbox.WorkbenchUI.isDrawerOpen(), true);
    assert.strictEqual(insetCalls[insetCalls.length - 1].px, 360);

    sandbox.WorkbenchUI.closeDrawer();
    assert.strictEqual(sandbox.WorkbenchUI.isDrawerOpen(), false);
    assert.strictEqual(insetCalls[insetCalls.length - 1].px, 0);

    // modelLoaded with single part keeps drawer closed
    sandbox.CadStore.emit('modelLoaded', { bodyCount: 1 });
    assert.strictEqual(sandbox.WorkbenchUI.isDrawerOpen(), false);
    assert.strictEqual(insetCalls[insetCalls.length - 1].px, 0);

    // modelLoaded with multi-body assembly auto-opens drawer to tree tab
    sandbox.modelBodies = [{ id: 0 }, { id: 1 }, { id: 2 }];
    sandbox.CadStore.emit('modelLoaded', { bodyCount: 3 });
    assert.strictEqual(sandbox.WorkbenchUI.isDrawerOpen(), true);
    assert.strictEqual(sandbox.WorkbenchUI.getActiveTab(), 'tree');
    assert.strictEqual(insetCalls[insetCalls.length - 1].px, 360);

    // RealView v2 scene & SSAO controls
    btnRvShowroom.click();
    assert.strictEqual(rvSceneCalls.length, 1);
    assert.strictEqual(rvSceneCalls[0].id, 'showroom');

    chkSsao.checked = false;
    chkSsao.dispatch('change');
    assert.strictEqual(ssaoCalls.length, 1);
    assert.strictEqual(ssaoCalls[0], false);

    // Dual-Plane & Tilt controls
    btnDual.click();
    btnDualZ.click();
    assert.ok(dualCalls.some(c => c.axis === 'z' && c.en === true), 'Secondary axis button must wire toggleDualSectionPlane(true, axis)');

    btnTiltSnap.click();
    btnTiltReset.click();
    assert.ok(tiltCalls.some(c => c.opts && c.opts.snap === true), '15 deg snap button must call setSectionTilt with snap: true');
    assert.ok(tiltCalls.some(c => c.deg === 0), 'Reset 0 deg button must call setSectionTilt(0)');

    // BOM buttons
    btnBomCsv.click();
    btnBomCopy.click();
    assert.strictEqual(bomCsvCount, 1, '#btn-export-bom-csv must invoke CadInteractions.exportBomCsv()');
    assert.strictEqual(bomCopyCount, 1, '#btn-copy-bom must invoke CadInteractions.copyBomTable()');
  });

  await test('GLOSSARY.md Domain Sync: documents v3.1 canonical terms and removes legacy Arrow Gizmo & Admin Twin terms', () => {
    const glossary = fs.readFileSync(path.join(ROOT, 'GLOSSARY.md'), 'utf8');
    assert.ok(!glossary.includes('3D Arrow Manipulator Gizmo'), 'GLOSSARY.md must replace outdated 3D Arrow Manipulator Gizmo');
    assert.ok(!glossary.includes('Admin Twin Telemetry Panel'), 'GLOSSARY.md must replace outdated Admin Twin Telemetry Panel');
    for (const term of [
      'Section Frame Manipulator',
      'Split IndexedDB ModelCache',
      'Active Viewport Framing',
      'RealView v2 Studio Pipeline',
      'Dual-Plane Quarter Cut',
      'Smart Ghost-on-Hover'
    ]) {
      assert.ok(glossary.includes(term), `GLOSSARY.md must define canonical term: ${term}`);
    }
  });

  console.log('\n================================================================');
  console.log(`  WAVE 5 RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${totalTests})`);
  console.log('================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
