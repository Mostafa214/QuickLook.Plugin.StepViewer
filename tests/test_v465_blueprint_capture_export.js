/**
 * QuickLook CAD Studio v4.6.5 - Wave 3 T27 Verification Suite
 * Covers: Blueprint hole filtering & matrixWorld transform & shaded_4view mode,
 * Vector PDF dimBoxBg layer ordering + arrowheads, DXF 1:1 model-space & unit headers,
 * Capture Studio light_paper trap removal + isViewportHelper isolation + branding sync,
 * Turntable deterministic pacing + cancel(), Shot Pack ISO-E filename + AbortSignal,
 * and GLB export L0+L1 color recovery + browser download fallback.
 *
 * Run: node tests/test_v465_blueprint_capture_export.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const mod = (rel) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', rel)).href);

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
  pending.push({ name, fn });
}

function makeBoxMesh(THREE, w, h, d, colorHex = 0x2266aa) {
  const geom = new THREE.BoxGeometry(w, h, d);
  const mat = new THREE.MeshStandardMaterial({ color: colorHex, metalness: 0.4, roughness: 0.35 });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function makeMinimalCanvas() {
  const ops = [];
  const ctx = {
    save: () => {},
    restore: () => {},
    fillRect: (x, y, w, h) => ops.push({ op: 'fillRect', fill: ctx.fillStyle, x, y, w, h }),
    strokeRect: () => {},
    clearRect: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    roundRect: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillText: () => {},
    measureText: (t) => ({ width: String(t || '').length * 6 }),
    drawImage: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setLineDash: () => {},
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1
  };
  return {
    width: 0,
    height: 0,
    ops,
    getContext: () => ctx,
    toDataURL: (mime = 'image/png') => `data:${mime};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=`,
    captureStream: () => ({
      getVideoTracks: () => [{ requestFrame: () => {}, stop: () => {} }],
      getTracks: () => [{ stop: () => {} }]
    })
  };
}

// =============================================================
// 1. Blueprint Hole Filtering, Occlusion, matrixWorld & shaded_4view
// =============================================================
test('T27-1: Blueprint rejects partial arcs, outer shafts, hidden-body holes, occluded blind holes; transforms by matrixWorld; supports shaded_4view', async () => {
  const THREE = await import('three');
  const { createCadStore } = await mod('core/cadStore.js');
  const { createBlueprintSvgEngine } = await mod('tools/blueprintSvgEngine.js');
  const { createBrandingStore } = await mod('core/brandingStore.js');
  const { extractViewHoles, getOrBuildMeshBVH, buildViewsSpec } = await mod('core/blueprintCore.js');

  const store = createCadStore();
  const brandingStore = createBrandingStore({ store });
  brandingStore.set({ company: 'Acme Precision', engineer: 'A. Turing', revision: 'B' }, { persist: false });

  // Visible translated body (+100 on X) and a hidden body
  const visMesh = makeBoxMesh(THREE, 80, 20, 60);
  visMesh.position.set(100, 0, 0);
  visMesh.updateMatrixWorld(true);
  const hidMesh = makeBoxMesh(THREE, 20, 20, 20);
  hidMesh.visible = false;

  const bodies = [
    { id: 'b1', name: 'Housing', mesh: visMesh, isHidden: false },
    { id: 'b2', name: 'HiddenBolt', mesh: hidMesh, isHidden: true }
  ];

  const edgeFeatures = [
    // Valid local-space through-hole on visible body (transformed +100 on X)
    { type: 'circle', bodyId: 'b1', isLocalSpace: true, isHole: true, isClosed: true, isFullCircle: true, diameter: 10, center: [0, 10, 0], normal: [0, 1, 0] },
    // Rejected: partial arc
    { type: 'circle', bodyId: 'b1', isLocalSpace: true, isHole: true, isClosed: true, isFullCircle: false, diameter: 6, center: [10, 10, 0], normal: [0, 1, 0] },
    // Rejected: open arc
    { type: 'circle', bodyId: 'b1', isLocalSpace: true, isHole: true, isClosed: false, isFullCircle: true, diameter: 7, center: [-10, 10, 0], normal: [0, 1, 0] },
    // Rejected: outer shaft / boss
    { type: 'circle', bodyId: 'b1', isLocalSpace: true, isHole: false, isClosed: true, isFullCircle: true, diameter: 30, center: [20, 10, 0], normal: [0, 1, 0] },
    // Rejected: belongs to hidden body
    { type: 'circle', bodyId: 'b2', isLocalSpace: true, isHole: true, isClosed: true, isFullCircle: true, diameter: 12, center: [0, 10, 0], normal: [0, 1, 0] }
  ];

  let shadedCallArgs = null;
  const toasts = [];
  const engine = createBlueprintSvgEngine({
    store,
    brandingStore,
    getModelBodies: () => bodies,
    getModelEdgeFeatures: () => edgeFeatures,
    captureShadedFourViewSheet: async (args) => {
      shadedCallArgs = args;
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    },
    showToast: (m) => toasts.push(m)
  });

  // Verify BrandingStore synced into Blueprint titleBlock
  const docRes = engine.generateDocument({ upAxis: 'Y' });
  assert.ok(docRes && docRes.svg && docRes.doc);
  assert.ok(docRes.svg.includes('Acme Precision'), 'Blueprint must sync company from brandingStore');
  assert.ok(docRes.svg.includes('A. Turing'), 'Blueprint must sync engineer from brandingStore');
  assert.ok(docRes.svg.includes('Ø10.00'), 'Valid full hole must emit callout');
  assert.ok(!docRes.svg.includes('Ø6.00'), 'Partial arc must be rejected');
  assert.ok(!docRes.svg.includes('Ø7.00'), 'Open arc must be rejected');
  assert.ok(!docRes.svg.includes('Ø30.00'), 'Outer shaft (isHole: false) must be rejected');
  assert.ok(!docRes.svg.includes('Ø12.00'), 'Hidden body hole must be rejected');

  // Verify occlusion check drops back-face blind hole in Clean HLR mode
  const solidBox = makeBoxMesh(THREE, 40, 20, 40);
  const bvhCtx = [{
    mesh: solidBox,
    bvh: getOrBuildMeshBVH(solidBox.geometry),
    invMatrixWorld: new THREE.Matrix4().copy(solidBox.matrixWorld).invert()
  }];
  const views = buildViewsSpec('first', new THREE.Vector3(), new THREE.Vector3(40, 20, 40), { factor: 1, decimals: 2, label: 'mm' });
  const topView = views.find((v) => v.id === 'top');
  const holesTest = [
    { type: 'circle', isHole: true, isClosed: true, isFullCircle: true, diameter: 8, center: [0, 10.5, 0], normal: [0, 1, 0] },
    { type: 'circle', isHole: true, isClosed: true, isFullCircle: true, diameter: 9, center: [0, -10.5, 0], normal: [0, -1, 0] }
  ];
  const visibleOnly = extractViewHoles(holesTest, topView, 2, null, {
    bodyContexts: bvhCtx,
    eps: 0.05,
    maxDist: 200,
    excludeOccluded: true
  });
  assert.equal(visibleOnly.length, 1, 'Occluded back-face blind hole must be culled in Clean HLR mode');
  assert.equal(visibleOnly[0].diameter, 8, 'Front-facing hole must be kept');

  // Verify shaded_4view mode blocks PDF/SVG/DXF and exports PNG
  engine.setStudioOptions({ sheetStyle: 'shaded_4view' });
  const pdfBlocked = await engine.downloadBlueprint('pdf');
  const svgBlocked = await engine.downloadBlueprint('svg');
  const dxfBlocked = await engine.downloadBlueprint('dxf');
  assert.equal(pdfBlocked, false);
  assert.equal(svgBlocked, false);
  assert.equal(dxfBlocked, false);
  assert.ok(toasts.some((t) => t.includes('Switch to Vector Drawing (HLR)')));

  const pngOk = await engine.downloadBlueprint('png');
  assert.equal(pngOk, true);
  assert.ok(shadedCallArgs && shadedCallArgs.companyName === 'Acme Precision');
  assert.ok(shadedCallArgs.overlayHelpers && typeof shadedCallArgs.overlayHelpers.drawArchitecturalFooterBar === 'function');
  engine.dispose();
});

// =============================================================
// 2. Vector PDF dimBoxBg ordering (no strike-through) + arrowheads
// =============================================================
test('T27-2: Vector PDF draws dimBoxBg AFTER dimension lines and BEFORE text, and emits filled arrowheads', async () => {
  const { buildVectorPdfBytes } = await mod('tools/blueprintPdfVector.js');
  const doc = {
    paper: { id: 'A3', orientation: 'landscape', widthMm: 420, heightMm: 297, svgWidth: 1200, svgHeight: 848, pxPerMm: 1200 / 420 },
    theme: { id: 'paper', bg: '#ffffff', fg: '#0f172a', hidden: '#64748b', centerline: '#dc2626', border: '#0f172a', accent: '#ea580c' },
    scaleStr: '1:1',
    scaleRatio: 1,
    projection: 'first',
    layers: {
      border: [],
      visible: [],
      hidden: [],
      centerline: [],
      dimensions: [
        { x1: 100, y1: 300, x2: 400, y2: 300, w: 0.9, arrowStart: true, arrowEnd: true }
      ],
      rects: [
        { x: 218, y: 292, w: 64, h: 15, fill: '#ffffff', stroke: '#cbd5e1', strokeWidth: 0.6, layer: 'dimensions', isDimMask: true }
      ],
      circles: [],
      texts: [
        { x: 250, y: 303, text: '105.00 mm', size: 10, bold: true, align: 'middle', layer: 'dimensions' }
      ],
      qrRects: [],
      images: []
    }
  };

  const pdfBytes = buildVectorPdfBytes(doc);
  const text = Buffer.from(pdfBytes).toString('latin1');
  const dimLineIdx = text.indexOf('l S');
  const arrowFillIdx = text.indexOf('l f');
  const maskRectIdx = text.indexOf('re B');
  const dimTextIdx = text.indexOf('(105.00 mm) Tj');

  assert.ok(dimLineIdx > 0, 'Expected dimension stroke line');
  assert.ok(arrowFillIdx > dimLineIdx, 'Expected filled vector arrowhead path after dimension line');
  assert.ok(maskRectIdx > arrowFillIdx, 'dimBoxBg mask rect must emit AFTER dimension lines & arrowheads');
  assert.ok(dimTextIdx > maskRectIdx, 'Dimension text must emit AFTER dimBoxBg mask rect (zero strike-through)');
});

// =============================================================
// 3. DXF 1:1 true model-space coordinates & imperial/metric headers
// =============================================================
test('T27-3: DXF exports 1:1 model-space coords, sets $INSUNITS/$MEASUREMENT for inches, and omits dimBoxBg mask boxes', async () => {
  const { buildBlueprintDxf } = await mod('tools/blueprintDxfExporter.js');
  const pxPerMm = 1200 / 420;
  // Scale 1:2 (scaleRatio=0.5), active unit = inches
  const doc = {
    paper: { id: 'A3', orientation: 'landscape', widthMm: 420, heightMm: 297, svgWidth: 1200, svgHeight: 848, pxPerMm },
    theme: { id: 'paper', bg: '#ffffff', fg: '#0f172a', hidden: '#64748b', centerline: '#dc2626', border: '#0f172a', accent: '#ea580c' },
    scaleStr: '1:2',
    scaleRatio: 0.5,
    unit: 'in',
    unitMeta: { id: 'in', factor: 1 / 25.4, decimals: 3, label: 'in' },
    projection: 'third',
    layers: {
      border: [],
      visible: [
        // Span = 25.4 mm at 1:2 scale = 12.7 paper mm -> 25.4 model mm -> 1.0000 in
        { x1: 100, y1: 100, x2: 100 + 12.7 * pxPerMm, y2: 100, w: 1.4 }
      ],
      hidden: [],
      centerline: [],
      dimensions: [
        { x1: 100, y1: 200, x2: 100 + 12.7 * pxPerMm, y2: 200, w: 0.9, arrowStart: true, arrowEnd: true }
      ],
      rects: [
        { x: 10, y: 10, w: 100, h: 50, layer: 'border' },
        { x: 110, y: 192, w: 64, h: 15, fill: '#ffffff', layer: 'dimensions', isDimMask: true }
      ],
      circles: [],
      texts: [
        { x: 120, y: 200, text: '1.000 in', size: 10, layer: 'dimensions' }
      ],
      qrRects: [],
      images: []
    }
  };

  const dxf = buildBlueprintDxf(doc);
  assert.ok(dxf.includes('9\r\n$INSUNITS\r\n70\r\n1\r\n'), '$INSUNITS must be 1 for inches');
  assert.ok(dxf.includes('9\r\n$MEASUREMENT\r\n70\r\n0\r\n'), '$MEASUREMENT must be 0 for imperial');
  assert.ok(dxf.includes('\r\n0\r\nSOLID\r\n'), 'DXF must emit SOLID vector arrowheads');

  // Verify 1:1 model-space span equals 1.0 inch
  const lines = dxf.split('\r\n');
  const pairs = [];
  for (let i = 0; i < lines.length - 1; i += 2) pairs.push({ code: lines[i].trim(), value: lines[i + 1].trim() });
  const visIdx = pairs.findIndex((p, idx) => p.code === '0' && p.value === 'LINE' && pairs[idx + 1]?.value === 'VISIBLE');
  assert.ok(visIdx >= 0);
  const visEnd = pairs.findIndex((p, idx) => idx > visIdx && p.code === '0');
  const visSlice = pairs.slice(visIdx, visEnd > visIdx ? visEnd : pairs.length);
  const x1 = parseFloat(visSlice.find((p) => p.code === '10').value);
  const x2 = parseFloat(visSlice.find((p) => p.code === '11').value);
  assert.ok(Math.abs((x2 - x1) - 1.0) < 1e-3, `Expected 1:1 model-space span 1.0 in, got ${x2 - x1}`);

  // dimBoxBg mask rect must NOT emit 4 literal LINE entities on DIMENSIONS layer
  const dimLineCount = pairs.filter((p, idx) => p.code === '0' && p.value === 'LINE' && pairs[idx + 1]?.value === 'DIMENSIONS').length;
  assert.equal(dimLineCount, 1, 'Expected only the 1 dimension LINE, zero mask box LINEs');
});

// =============================================================
// 4. Capture Studio light_paper removal, isViewportHelper hiding & branding sync
// =============================================================
test('T27-4: Capture Studio kills light_paper trap, hides isViewportHelper descendants, and syncs brandingStore', async () => {
  const THREE = await import('three');
  const { createCadStore } = await mod('core/cadStore.js');
  const { createBrandingStore } = await mod('core/brandingStore.js');
  const { createCaptureStudio, STUDIO_SMART_PRESETS } = await mod('ui/captureStudioEngine.js');

  assert.equal(Object.keys(STUDIO_SMART_PRESETS).length, 3, 'Capture Studio must expose 3 streamlined presets');

  const store = createCadStore({ theme: 'light' });
  const brandingStore = createBrandingStore({ store });
  brandingStore.set({ company: 'Nordic CAD', engineer: 'M. Lind', revision: 'REV C' }, { persist: false });

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111317);
  const helper = new THREE.Group();
  helper.userData.isViewportHelper = true;
  helper.visible = true;
  const nestedHelper = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  nestedHelper.userData.isViewportHelper = true;
  nestedHelper.visible = true;
  helper.add(nestedHelper);
  scene.add(helper);

  const camera = new THREE.PerspectiveCamera(45, 1.5, 0.1, 1000);
  camera.position.set(10, 10, 10);
  const helperVisibleDuringRender = [];
  let overrideCalled = false;
  let overrideRestored = false;
  const renderer = {
    domElement: makeMinimalCanvas(),
    getPixelRatio: () => 1,
    setPixelRatio: () => {},
    getSize: (v) => v.set(800, 600),
    setSize: () => {},
    getClearColor: (c) => c.set(0x111317),
    getClearAlpha: () => 1,
    setClearColor: () => {},
    render: () => {
      helperVisibleDuringRender.push(helper.visible, nestedHelper.visible);
    }
  };

  const cap = createCaptureStudio({
    store,
    brandingStore,
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => renderer,
    materialPipeline: {
      resolveCaptureOverride: (opts) => {
        overrideCalled = Boolean(opts && opts.forceRealView === true);
        return () => { overrideRestored = true; };
      }
    },
    postHostMessage: () => true
  });

  // Apply Client Studio preset in Light theme: must stay 'match', never 'light_paper'
  cap.applyStudioPreset('client_studio');
  assert.equal(cap.getState().snapSheetTheme, 'match');
  assert.equal(cap.getState().snapCompanyName, 'Nordic CAD');

  const origDoc = global.document;
  global.document = {
    getElementById: () => null,
    querySelectorAll: () => [],
    createElement: () => makeMinimalCanvas()
  };
  try {
    await cap.quickCopyStudioRender();
  } finally {
    global.document = origDoc;
  }
  assert.deepEqual(helperVisibleDuringRender.slice(0, 2), [false, false], 'All isViewportHelper nodes must be hidden during capture');
  assert.equal(helper.visible, true, 'Helper visibility must restore after capture');
  assert.equal(nestedHelper.visible, true, 'Nested helper visibility must restore after capture');
  assert.equal(overrideCalled, true, 'materialPipeline.resolveCaptureOverride must fire when RealView is on');
  assert.equal(overrideRestored, true, 'materialPipeline capture override must restore after capture');
});

// =============================================================
// 5. Turntable deterministic pacing + cancel(), Shot Pack ISO-E & AbortSignal
// =============================================================
test('T27-5: Turntable enforces wall-clock pacing & cancel(); Shot Pack uses 04_Left_ISO_E.png and honors AbortSignal', async () => {
  const THREE = await import('three');
  const { unzipSync } = await import('fflate');
  const { createTurntableRecorder } = await mod('tools/turntableRecorder.js');
  const { exportClientShotPack } = await mod('tools/shotPackExporter.js');

  const delays = [];
  let fakeNow = 0;
  class FakeMediaRecorder {
    static isTypeSupported(mime) { return mime.includes('webm'); }
    constructor() { this.state = 'inactive'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Uint8Array([1, 2, 3, 4]) });
      this.onstop?.();
    }
  }

  const cam = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 1000);
  cam.position.set(10, 5, 10);
  const renderer = {
    domElement: makeMinimalCanvas(),
    getPixelRatio: () => 1,
    setPixelRatio: () => {},
    getSize: (v) => v.set(640, 360),
    setSize: () => {},
    render: () => {}
  };

  const rec = createTurntableRecorder({
    MediaRecorder: FakeMediaRecorder,
    now: () => fakeNow,
    setTimeout: (cb, ms) => {
      delays.push(ms);
      fakeNow += ms;
      cb();
      return 1;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (cb) => { cb(fakeNow); return 1; },
    cancelAnimationFrame: () => {},
    scene: new THREE.Scene(),
    camera: cam,
    renderer,
    postHostMessage: () => true
  });

  const videoRes = await rec.recordTurntableVideo({ durationSec: 0.2, fps: 10, resolution: '720p' });
  assert.equal(videoRes.cancelled, false);
  assert.equal(videoRes.width, 1280);
  assert.equal(videoRes.height, 720);
  assert.ok(delays.some((d) => d >= 90), `Expected deterministic ~100ms frame pacing delay, got ${JSON.stringify(delays)}`);

  // Cancel test
  let cancelTriggered = false;
  const cancelPromise = rec.recordTurntableVideo({
    durationSec: 1.0,
    fps: 10,
    onProgress: (pct) => {
      if (!cancelTriggered && pct >= 10) {
        cancelTriggered = true;
        rec.cancel();
      }
    }
  });
  const cancelledRes = await cancelPromise;
  assert.equal(cancelledRes.cancelled, true);
  assert.equal(rec.isRecording(), false);

  // Shot Pack ISO-E naming + AbortSignal cancellation
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  let sessionsAcquired = 0;
  let sessionsRestored = 0;
  const packRes = await exportClientShotPack({
    camera: cam,
    acquireSession: () => {
      sessionsAcquired++;
      return { restore: () => { sessionsRestored++; } };
    },
    renderSingleCapture: async () => validPng,
    postHostMessage: () => true
  }, { projectionStandard: 'iso', format: 'png' });
  assert.equal(sessionsAcquired, 1, 'Shot Pack must acquire capture session ONCE across all 5 views');
  assert.equal(sessionsRestored, 1, 'Shot Pack must restore shared capture session in finally');
  const unzipped = unzipSync(packRes.zipBytes);
  assert.ok(unzipped['04_Left_ISO_E.png'], 'ISO-E left view must be named 04_Left_ISO_E.png');
  assert.equal(unzipped['04_Right.png'], undefined, 'ISO-E must never emit 04_Right.png');

  const abortCtrl = new AbortController();
  abortCtrl.abort();
  const abortedRes = await exportClientShotPack({
    camera: cam,
    renderSingleCapture: async () => validPng
  }, { signal: abortCtrl.signal });
  assert.equal(abortedRes.cancelled, true);
});

// =============================================================
// 6. GLB Export L0+L1 material color recovery + browser download fallback
// =============================================================
test('T27-6: GLB export recovers L0+L1 colors under HLR/Zebra/Draft and falls back to download when postHostMessage returns false', async () => {
  const THREE = await import('three');
  const { createModelExportEngine, extractCleanMaterialDescriptor } = await mod('tools/modelExportEngine.js');

  const group = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(10, 10, 10),
    new THREE.ShaderMaterial() // Simulates active Zebra / Draft / HLR override
  );
  mesh.name = 'Bracket';
  mesh.userData.originalColor = new THREE.Color(0xd9480f);
  group.add(mesh);

  // 6a. Fallback THREE.Color instance recovery (no pipeline)
  const descFallback = extractCleanMaterialDescriptor(mesh);
  assert.equal(descFallback.color, 0xd9480f, 'Must recover THREE.Color originalColor instead of #94A3B8');

  // 6b. MaterialPipeline L0+L1 recovery takes priority
  const pipelineDesc = extractCleanMaterialDescriptor(mesh, null, {
    resolveExportMaterial: () => ({
      colorHex: '#12b886',
      opacity: 0.9,
      transparent: true,
      metalness: 0.8,
      roughness: 0.25,
      hasVertexColors: false,
      material: new THREE.MeshStandardMaterial({ color: 0x12b886 })
    })
  });
  assert.equal(pipelineDesc.color, 0x12b886);
  assert.equal(pipelineDesc.metalness, 0.8);

  // 6c. Browser download fallback runs when postHostMessage returns false + unexploded toast
  const toasts = [];
  let downloadClicked = false;
  const origDoc = global.document;
  const origUrl = global.URL;
  const origBlob = global.Blob;
  global.document = {
    body: { appendChild: () => {}, removeChild: () => {} },
    createElement: () => ({
      href: '',
      download: '',
      click: () => { downloadClicked = true; }
    })
  };
  global.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };
  global.Blob = class MockBlob {
    constructor(parts, opts) { this.parts = parts; this.opts = opts; this.type = opts?.type || ''; }
    async arrayBuffer() {
      const chunks = (this.parts || []).map((p) => {
        if (p instanceof ArrayBuffer) return new Uint8Array(p);
        if (ArrayBuffer.isView(p)) return new Uint8Array(p.buffer, p.byteOffset, p.byteLength);
        return new TextEncoder().encode(String(p));
      });
      const total = chunks.reduce((s, c) => s + c.byteLength, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { out.set(c, off); off += c.byteLength; }
      return out.buffer;
    }
  };

  try {
    const exporter = createModelExportEngine({
      modelGroup: group,
      getModelBodies: () => [{ mesh, homePosition: new THREE.Vector3(0, 0, 0), isHidden: false }],
      getExplodePercent: () => 40,
      materialPipeline: {
        resolveExportMaterial: () => ({
          colorHex: '#12b886', opacity: 1, transparent: false, metalness: 0.6, roughness: 0.3, hasVertexColors: false, material: null
        })
      },
      postHostMessage: () => false,
      showToast: (m) => toasts.push(m)
    });
    mesh.position.set(25, 0, 0);
    await exporter.exportCurrentModel('glb', 'Bracket');
    assert.equal(downloadClicked, true, 'Browser download fallback must trigger when postHostMessage returns false');
    assert.equal(mesh.position.x, 25, 'Exploded mesh position must be restored after unexploded export');
    assert.ok(toasts.some((t) => t.includes('unexploded CAD coordinates')));
    exporter.dispose();
  } finally {
    global.document = origDoc;
    global.URL = origUrl;
    global.Blob = origBlob;
  }
});

(async () => {
  for (const item of pending) {
    try {
      await item.fn();
      passed++;
      console.log(`  [PASS] ${item.name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${item.name}:`, err && err.stack ? err.stack : err);
    }
  }
  console.log(`\nv4.6.5 Blueprint/Capture/Export tests: ${passed}/${passed + failed} passed`);
  if (failed > 0) process.exit(1);
})();
