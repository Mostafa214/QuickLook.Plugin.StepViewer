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
const REAL_THREE = require(path.join(ROOT, 'Assets/three.min.js'));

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
  const snapshotJsPath = path.join(ROOT, 'Assets/js/snapshotEngine.js');
  const workbenchJsPath = path.join(ROOT, 'Assets/js/workbenchUiEngine.js');
  const autoUpdaterJsPath = path.join(ROOT, 'Assets/js/autoUpdater.js');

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

    // Loads modelCache.js instead of legacy adminTwin.js
    assert.ok(viewerHtml.includes('<script src="js/modelCache.js"></script>'), 'viewer.html must load js/modelCache.js');
    assert.ok(!viewerHtml.includes('js/adminTwin.js'), 'viewer.html must not reference legacy js/adminTwin.js');
  });

  await test('viewer.css enforces Industrial Dark + Engineering Orange tokens, matte panels (max 2 backdrop-filter rules), tabular-nums, user-select: text & 1024x768 dock accessibility', () => {
    assert.ok(viewerCss.includes('--token-accent: #EA580C'), 'viewer.css must define --token-accent: #EA580C');
    assert.ok(viewerCss.includes('--token-bg-panel: #15181E'), 'viewer.css must define matte panel #15181E');
    assert.ok(viewerCss.includes('--token-border-subtle: #262B35'), 'viewer.css must define hairline border #262B35');
    assert.ok(viewerCss.includes('bottom: 14px;') && viewerCss.includes('left: 14px;'), 'viewer.css must position toolbar at bottom-left (14px, 14px)');
    assert.ok(viewerCss.includes('user-select: text'), 'viewer.css must enable user-select: text on engineering readouts');
    assert.ok(viewerCss.includes('font-variant-numeric: tabular-nums'), 'viewer.css must enforce tabular-nums');

    // Only 2 elements (.toolbar and .cmd-palette-overlay) may use backdrop-filter: blur(8px)
    const blurMatches = viewerCss.match(/backdrop-filter\s*:\s*blur\(/g) || [];
    assert.ok(blurMatches.length <= 4, `Expected at most 4 backdrop-filter declarations (standard + webkit for dock & command palette), found ${blurMatches.length}`);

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
  await test('SnapshotEngine Node.js require() returns CaptureStudio API (embedded QR library never clobbers module.exports)', () => {
    delete require.cache[require.resolve(snapshotJsPath)];
    const SnapshotEngine = require(snapshotJsPath);
    assert.strictEqual(typeof SnapshotEngine, 'object', 'module.exports must be SnapshotEngine object, not qrcode function');
    assert.strictEqual(typeof SnapshotEngine.executeEngineeringExport, 'function');
    assert.strictEqual(typeof SnapshotEngine.formatBoundingEnvelope, 'function');
    assert.strictEqual(typeof SnapshotEngine.computeAssemblyMassAndMaterial, 'function');
    assert.strictEqual(typeof SnapshotEngine.computeScaleBarSpec, 'function');
    assert.strictEqual(typeof SnapshotEngine.drawEngineeringTitleBlock, 'function');
    assert.strictEqual(SnapshotEngine.getState().snapExportIncludeQR, false, 'QR code must be OFF by default');
  });

  await test('Capture Studio multi-unit bounding envelope converts mm, cm, m, in, ft accurately via CadStore.convertFromMm', () => {
    const { CadStore } = require(path.join(ROOT, 'Assets/js/cadState.js'));
    const SnapshotEngine = require(snapshotJsPath);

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
    const SnapshotEngine = require(snapshotJsPath);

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
    assert.strictEqual(res.massLabel, '229.5 g');
    assert.ok(res.materialLabel.includes('Multi-Material'), `Expected Multi-Material label, got ${res.materialLabel}`);
  });

  // ---------------------------------------------------------------------------
  // 4. Scale Bar Math & ISO 7200 Title Block Rendering
  // ---------------------------------------------------------------------------
  await test('Capture Studio Scale Bar math calculates accurate 1-2-5 nice values for Orthographic and Perspective cameras across all units', () => {
    const SnapshotEngine = require(snapshotJsPath);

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
    const SnapshotEngine = require(snapshotJsPath);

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
    assert.strictEqual(meta.includeQR, false, 'QR must be omitted when includeQR is false');
    assert.ok(Math.abs(meta.massInfo.totalMassGrams - 157.0) < 1e-5, '20 cm³ @ 7.85 g/cm³ = 157.0 g');

    const allRenderedText = ops.texts.map(t => t.text).join(' | ');
    assert.ok(allRenderedText.includes('ISO 7200 TECHNICAL SPECIFICATION SHEET'), 'Must render ISO 7200 header');
    assert.ok(allRenderedText.includes('Valve_Assembly.sldasm'), 'Must render assembly filename');
    assert.ok(allRenderedText.includes('25.40 × 12.70 × 5.08 cm'), 'Must render cm envelope');
    assert.ok(allRenderedText.includes('SolidWorks'), 'Must render SolidWorks format standard');
    assert.ok(allRenderedText.includes('157.0 g'), 'Must render summed assembly mass');
    assert.ok(!allRenderedText.includes('PLM / PASSPORT'), 'Must NOT render QR passport cell when opt-in is off');
  });

  // ---------------------------------------------------------------------------
  // 5. Capture Studio try/finally State Restoration on Render Error
  // ---------------------------------------------------------------------------
  await test('Capture Studio executeEngineeringExport restores scene, camera, renderer, grid, shadow & gizmos 100% when render or toDataURL throws', async () => {
    const SnapshotEngine = require(snapshotJsPath);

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
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(autoUpdaterJsPath, 'utf8'), sandbox);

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
    assert.strictEqual(btnText.innerText, 'No binary package attached to release');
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
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'Assets/js/cadState.js'), 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(autoUpdaterJsPath, 'utf8'), sandbox);
    vm.runInContext(fs.readFileSync(workbenchJsPath, 'utf8'), sandbox);

    sandbox.initWorkbenchUI();

    // 1. APP_VERSION
    sandbox.WorkbenchUI.handleHostMessage({ type: 'APP_VERSION', payload: { version: 'v3.2.5' } });
    assert.strictEqual(sandbox.APP_CURRENT_VERSION, 'v3.2.5');
    assert.strictEqual(hintVerEl.innerText, 'v3.2.5');
    assert.strictEqual(sandbox.AutoUpdater.currentVersion, 'v3.2.5');

    // 2. HOST_TOAST
    sandbox.WorkbenchUI.handleHostMessage({ type: 'HOST_TOAST', payload: { message: 'Exported STEP snapshot' } });
    assert.ok(toasts.includes('Exported STEP snapshot'));

    // 3. UPDATE_PROGRESS, UPDATE_READY, UPDATE_ERROR end-to-end with AutoUpdater
    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_PROGRESS', payload: { percent: 65, receivedBytes: 65 * 1024 * 1024, totalBytes: 100 * 1024 * 1024 } });
    assert.strictEqual(btnUpdateProgressFill.style.width, '65%');
    assert.ok(btnUpdateText.innerText.includes('Downloading 65%'));

    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_READY', payload: { version: 'v3.2.5' } });
    assert.strictEqual(sandbox.AutoUpdater.updateState, 'completed');
    assert.strictEqual(btnUpdateProgressFill.style.width, '100%');
    assert.ok(btnUpdateText.innerHTML.includes('Restart QuickLook'));

    sandbox.WorkbenchUI.handleHostMessage({ type: 'UPDATE_ERROR', payload: { error: 'Signature mismatch' } });
    assert.strictEqual(sandbox.AutoUpdater.updateState, 'available');
    assert.strictEqual(btnUpdateText.innerText, 'Retry Update');
    assert.ok(toasts.some(t => t.includes('Signature mismatch')));

    // 4. Ctrl+K Command Palette & 6 Display Modes
    sandbox.WorkbenchUI.openCommandPalette();
    assert.strictEqual(sandbox.WorkbenchUI.isCommandPaletteOpen(), true);
    sandbox.WorkbenchUI.closeCommandPalette();
    assert.strictEqual(sandbox.WorkbenchUI.isCommandPaletteOpen(), false);

    for (const mode of ['shaded_edges', 'shaded', 'wireframe', 'hlr', 'matcap', 'zebra']) {
      sandbox.WorkbenchUI.setDisplayMode(mode, { silent: true });
      assert.strictEqual(sandbox.WorkbenchUI.getActiveDisplayMode(), mode);
      assert.strictEqual(sandbox.CadStore.get('displayMode'), mode);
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
