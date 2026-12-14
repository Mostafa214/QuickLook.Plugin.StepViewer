/**
 * QuickLook CAD Studio v4.5 - Capture Studio Pro Verification Suite (T07)
 * Run: node tests/test_v45_capture_studio_pro.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const coreMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', name)).href);
const renderMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', name)).href);
const uiMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'ui', name)).href);

let passed = 0;
let failed = 0;
const pending = [];

function test(name, fn) {
  pending.push({ name, fn });
}

const near = (a, b, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `expected ${a} ~= ${b}`);

function createCanvasSpy(width = 1920, height = 1080, options = {}) {
  const ops = {
    rects: [],
    strokeRects: [],
    texts: [],
    drawImages: [],
    toDataUrls: []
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
    rotate() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    clearRect() {},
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
  const canvas = {
    width,
    height,
    getContext: () => ctx,
    toDataURL: (mime, quality) => {
      ops.toDataUrls.push({ mime, quality });
      if (options.throwOnToDataURL) {
        throw new Error('Simulated OOM during toDataURL');
      }
      return `data:${mime || 'image/png'};base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=`;
    }
  };
  return { canvas, ctx, ops };
}

function createMockRenderer(w = 1280, h = 800, pixelRatio = 1.5) {
  let width = w;
  let height = h;
  let pr = pixelRatio;
  let clearAlpha = 1;
  const renderCalls = [];
  return {
    domElement: { width: w, height: h },
    renderCalls,
    getPixelRatio: () => pr,
    setPixelRatio: (v) => { pr = v; },
    getSize: (out) => {
      out.set(width, height);
      return out;
    },
    setSize: (nw, nh) => {
      width = nw;
      height = nh;
      renderCalls.push({ type: 'setSize', width: nw, height: nh });
    },
    getClearColor: (out) => out.setHex(0x111317),
    getClearAlpha: () => clearAlpha,
    setClearColor: (_c, a) => { clearAlpha = a; },
    render: () => { renderCalls.push({ type: 'render', width, height, pr }); },
    getState: () => ({ width, height, pr, clearAlpha })
  };
}

function createMockRealView({ initialActive = false, initialScene = 'industrial_dark' } = {}) {
  let active = initialActive;
  let sceneId = initialScene;
  let alphaCatcher = false;
  let reflectorRes = { width: 1024, height: 1024 };
  const backdropTex = { isTexture: true, id: 'rv-backdrop-tex' };
  const floorDisc = { visible: active };
  const reflector = {
    visible: active,
    getResolution: () => ({ ...reflectorRes }),
    setResolution: (w, h) => {
      reflectorRes = { width: w, height: h };
      return { ...reflectorRes };
    }
  };
  const calls = [];
  return {
    REALVIEW_SCENE_PRESETS: {
      sw_studio_light: { id: 'sw_studio_light', isLight: true },
      industrial_dark: { id: 'industrial_dark', isLight: false },
      showroom: { id: 'showroom', isLight: false },
      warm_workshop: { id: 'warm_workshop', isLight: false },
      white_cyclorama: { id: 'white_cyclorama', isLight: true }
    },
    isActive: () => active,
    getActiveScene: () => sceneId,
    isAlphaShadowCatcherEnabled: () => alphaCatcher,
    toggleRealViewMode: (next) => {
      active = Boolean(next);
      floorDisc.visible = active;
      reflector.visible = active;
      calls.push({ op: 'toggleRealViewMode', active });
      return active;
    },
    setRealViewScene: (id) => {
      sceneId = id;
      calls.push({ op: 'setRealViewScene', id });
    },
    configureAlphaShadowCatcher: (en) => {
      alphaCatcher = Boolean(en);
      calls.push({ op: 'configureAlphaShadowCatcher', enabled: alphaCatcher });
      return alphaCatcher;
    },
    getFloorObjects: () => ({
      realViewFloorDisc: floorDisc,
      realViewReflector: reflector,
      realViewBackdropTex: backdropTex
    }),
    getReflectorRes: () => ({ ...reflectorRes }),
    calls
  };
}

test('RealView backdrop preserves realViewBackdropTex, uses ssaoPipeline.renderOffscreen, bumps reflector to 2048px, and restores 100% on error', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  const origBg = new THREE.Color(0x111317);
  const scene = new THREE.Scene();
  scene.background = origBg;

  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 5000);
  camera.position.set(100, 80, 120);
  camera.lookAt(0, 0, 0);
  camera.setViewOffset(1280, 800, 180, 0, 1280, 800);

  const renderer = createMockRenderer(1280, 800, 1.5);
  const realView = createMockRealView({ initialActive: false, initialScene: 'industrial_dark' });

  const ssaoCalls = [];
  const ssaoResizes = [];
  let bgSeenDuringRender = null;
  let reflectorResDuringRender = null;
  let viewEnabledDuringRender = null;

  const ssaoPipeline = {
    isEnabled: () => true,
    renderOffscreen: (_r, sc, cam, _target, opts) => {
      ssaoCalls.push(opts);
      bgSeenDuringRender = sc.background;
      reflectorResDuringRender = realView.getReflectorRes();
      viewEnabledDuringRender = Boolean(cam.view && cam.view.enabled);
    },
    resize: (w, h) => {
      ssaoResizes.push({ w, h });
    }
  };

  const cap = createCaptureStudio({
    store,
    realView,
    ssaoPipeline,
    getDisplayMode: () => 'shaded_edges'
  });

  // 1. Happy path: RealView backdrop + 2x scale + preset override
  const spy = createCanvasSpy(2560, 1600);
  const dataUrl = await cap.executeEngineeringExport('memory', '', {
    mode: 'realview',
    useRealView: 'on',
    realViewPreset: 'sw_studio_light',
    titleBlockMode: 'none',
    scale: 2,
    scene,
    camera,
    renderer,
    createCanvas: () => spy.canvas
  });

  assert.ok(dataUrl.startsWith('data:image/png;base64,'));
  assert.equal(ssaoCalls.length, 1);
  assert.equal(ssaoCalls[0].width, 2560);
  assert.equal(ssaoCalls[0].height, 1600);
  assert.equal(bgSeenDuringRender, realView.getFloorObjects().realViewBackdropTex);
  assert.deepEqual(reflectorResDuringRender, { width: 2048, height: 2048 });
  assert.equal(viewEnabledDuringRender, false);

  // Check restoration after happy path
  assert.equal(realView.isActive(), false);
  assert.equal(realView.getActiveScene(), 'industrial_dark');
  assert.deepEqual(realView.getReflectorRes(), { width: 1024, height: 1024 });
  assert.equal(scene.background, origBg);
  assert.equal(camera.view.enabled, true);
  assert.equal(camera.view.offsetX, 180);
  assert.deepEqual(ssaoResizes[ssaoResizes.length - 1], { w: 1920, h: 1200 });

  // 2. Throw path: mid-render failure MUST still restore RealView, reflector 1024, SSAO, scene & camera
  await assert.rejects(
    () =>
      cap.executeEngineeringExport('memory', '', {
        mode: 'realview',
        useRealView: 'on',
        realViewPreset: 'showroom',
        scale: 4,
        scene,
        camera,
        renderer,
        createCanvas: (w, h) => createCanvasSpy(w, h, { throwOnToDataURL: true }).canvas
      }),
    /Simulated OOM/
  );

  assert.equal(realView.isActive(), false);
  assert.equal(realView.getActiveScene(), 'industrial_dark');
  assert.deepEqual(realView.getReflectorRes(), { width: 1024, height: 1024 });
  assert.equal(scene.background, origBg);
  assert.equal(camera.view.enabled, true);
  assert.equal(renderer.getState().width, 1280);
  assert.equal(renderer.getState().height, 800);
  assert.equal(renderer.getState().pr, 1.5);
});

test('Transparent + useRealView=on + includeShadow=true enables Alpha Shadow-Catcher and restores false in finally', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  const renderer = createMockRenderer(1280, 720, 1);
  const realView = createMockRealView({ initialActive: false });

  const alphaStatesDuringRender = [];
  const origRender = renderer.render;
  renderer.render = () => {
    alphaStatesDuringRender.push(realView.isAlphaShadowCatcherEnabled());
    origRender();
  };

  const cap = createCaptureStudio({ store, realView });
  const spy = createCanvasSpy(2560, 1440);
  await cap.executeEngineeringExport('memory', '', {
    mode: 'transparent',
    useRealView: 'on',
    includeShadow: true,
    titleBlockMode: 'none',
    scale: 2,
    scene,
    camera,
    renderer,
    createCanvas: () => spy.canvas
  });

  assert.deepEqual(alphaStatesDuringRender, [true, false]);
  assert.equal(realView.isAlphaShadowCatcherEnabled(), false);
  assert.equal(realView.isActive(), false);
});

test('4 Smart Presets apply exact expected state and update UI classes & aria-pressed', async () => {
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio, STUDIO_SMART_PRESETS } = await uiMod('captureStudioEngine.js');

  assert.equal(Object.keys(STUDIO_SMART_PRESETS).length, 4);

  const attrsById = new Map();
  const classesById = new Map();
  const mkNode = (id, dataAttrs = {}) => {
    const cls = new Set();
    const attrs = new Map(Object.entries(dataAttrs));
    attrsById.set(id, attrs);
    classesById.set(id, cls);
    return {
      id,
      style: {},
      checked: false,
      value: '',
      textContent: '',
      getAttribute: (k) => attrs.get(k) || null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      classList: {
        toggle: (c, force) => (force ? cls.add(c) : cls.delete(c)),
        contains: (c) => cls.has(c)
      }
    };
  };

  const presetNodes = [
    mkNode('snap-preset-studio', { 'data-preset': 'client_studio' }),
    mkNode('snap-preset-cutout', { 'data-preset': 'cutout_png' }),
    mkNode('snap-preset-review', { 'data-preset': 'review_shot' }),
    mkNode('snap-preset-spec', { 'data-preset': 'spec_sheet' })
  ];
  const prevDoc = global.document;
  global.document = {
    getElementById: (id) => presetNodes.find((n) => n.id === id) || null,
    querySelectorAll: (sel) => (sel === '.snap-preset-btn' ? presetNodes : [])
  };

  try {
    const cap = createCaptureStudio({ store: createCadStore() });

    assert.equal(cap.applyStudioPreset('client_studio'), true);
    let st = cap.getState();
    assert.equal(st.snapExportMode, 'realview');
    assert.equal(st.snapTitleBlockMode, 'none');
    assert.equal(st.snapUseRealView, 'on');
    assert.equal(st.snapExportScale, 2);
    assert.equal(classesById.get('snap-preset-studio').has('active'), true);
    assert.equal(attrsById.get('snap-preset-studio').get('aria-pressed'), 'true');

    assert.equal(cap.applyStudioPreset('cutout_png'), true);
    st = cap.getState();
    assert.equal(st.snapExportMode, 'transparent');
    assert.equal(st.snapTitleBlockMode, 'none');
    assert.equal(st.snapUseRealView, 'on');
    assert.equal(st.snapExportIncludeShadow, true);

    assert.equal(cap.applyStudioPreset('review_shot'), true);
    st = cap.getState();
    assert.equal(st.snapExportMode, 'realview');
    assert.equal(st.snapTitleBlockMode, 'review');
    assert.equal(st.snapExportIncludeScaleBar, true);
    assert.equal(st.snapExportIncludeDims, true);

    assert.equal(cap.applyStudioPreset('spec_sheet'), true);
    st = cap.getState();
    assert.equal(st.snapTitleBlockMode, 'full');
    assert.equal(st.snapExportIncludeQR, true);
    assert.equal(st.snapExportIncludeMat, true);
    assert.equal(attrsById.get('snap-preset-spec').get('aria-pressed'), 'true');
  } finally {
    global.document = prevDoc;
  }
});

test('#snap-opt-qr renders real ISO 18004 QR modules on exported canvas', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  store.set('currentLoadedModelName', 'Manifold_Block.stp');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  const renderer = createMockRenderer(1280, 720, 1);

  const cap = createCaptureStudio({ store });
  cap.setState({
    snapExportMode: 'dark',
    snapTitleBlockMode: 'full',
    snapExportIncludeQR: true,
    snapQrNoteText: 'https://plm.example.com/manifold/rev-b'
  });

  const spy = createCanvasSpy(1920, 1080);
  await cap.executeEngineeringExport('memory', '', {
    scene,
    camera,
    renderer,
    scale: 1,
    createCanvas: () => spy.canvas
  });

  const qrDarkRects = spy.ops.rects.filter((r) => r.fillStyle === '#0F172A');
  assert.ok(qrDarkRects.length > 20, 'QR dark modules must be drawn on export canvas');
  assert.ok(spy.ops.texts.some((t) => t.text === 'SCAN SPEC'));
});

test('4-View Contact Sheet respects Z-Up standard view vectors when upAxis is Z', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  const upAxisController = createUpAxisController({ store });
  upAxisController.setMode('Z');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  camera.position.set(100, -100, 100);
  const controls = { target: new THREE.Vector3(0, 0, 0), update: () => {} };

  const viewPoses = [];
  const renderer = createMockRenderer(1280, 720, 1);
  renderer.render = () => {
    viewPoses.push({
      pos: camera.position.clone(),
      up: camera.up.clone()
    });
  };

  const cap = createCaptureStudio({ store, upAxisController });
  const spy = createCanvasSpy(1920, 1080);
  await cap.executeEngineeringExport('memory', '', {
    mode: 'white',
    titleBlockMode: 'full',
    fourView: true,
    scale: 1,
    scene,
    camera,
    renderer,
    controls,
    createCanvas: () => spy.canvas
  });

  // 4 tile renders + 1 restoration render in finally = 5 renders
  assert.equal(viewPoses.length, 5);
  // Tile 2 (index 2) is TOP -> in Z-Up, camera sits on +Z axis with screen up = -front (+Y)
  const topPose = viewPoses[2];
  assert.ok(topPose.pos.z > 50 && Math.abs(topPose.pos.x) < 1e-4 && Math.abs(topPose.pos.y) < 1e-4);
  near(topPose.up.x, 0);
  near(topPose.up.y, 1);
  near(topPose.up.z, 0);
});

test('Branding persistence, swMetadata seeding, live preview, shot pack & turntable triggers work end-to-end', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const memStorage = new Map();
  const prevStorage = global.localStorage;
  Object.defineProperty(global, 'localStorage', {
    value: {
      getItem: (k) => (memStorage.has(k) ? memStorage.get(k) : null),
      setItem: (k, v) => memStorage.set(k, String(v))
    },
    configurable: true,
    writable: true
  });

  try {
    memStorage.set('stepviewer_snap_company', 'Nordic Turbines');
    memStorage.set('stepviewer_snap_engineer', 'S. Lindqvist');
    memStorage.set('stepviewer_snap_wm_on', 'true');
    memStorage.set('stepviewer_snap_wm_text', 'FOR CLIENT REVIEW');

    const store = createCadStore();
    store.set('currentLoadedModelName', 'Rotor_Hub.stp');
    store.set('swMetadata', { revision: 'REV D', description: 'Check blade root fillet' });

    const upAxisController = createUpAxisController({ store });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
    camera.position.set(100, 100, 100);
    const modelGroup = new THREE.Group();
    modelGroup.add(new THREE.Mesh(new THREE.BoxGeometry(40, 20, 30)));
    const renderer = createMockRenderer(1280, 720, 1);
    const ipc = [];

    const cap = createCaptureStudio({
      store,
      upAxisController,
      getScene: () => scene,
      getCamera: () => camera,
      getRenderer: () => renderer,
      getModelGroup: () => modelGroup,
      postHostMessage: (m) => {
        ipc.push(m);
        return true;
      }
    });
    cap.init();

    const st = cap.getState();
    assert.equal(st.snapCompanyName, 'Nordic Turbines');
    assert.equal(st.snapEngineerName, 'S. Lindqvist');
    assert.equal(st.snapRevision, 'REV D');
    assert.equal(st.snapWatermarkEnabled, true);
    assert.equal(st.snapWatermarkText, 'FOR CLIENT REVIEW');
    assert.equal(st.snapReviewCalloutText, 'Check blade root fillet');

    // Live quick preview
    const prevSpy = createCanvasSpy(1280, 720);
    const prevRes = await cap.generateLivePreview({ createCanvas: () => prevSpy.canvas });
    assert.ok(prevRes.dataUrl.startsWith('data:image/png;base64,'));
    assert.ok(prevRes.estimatedBytes > 0);
    assert.ok(cap.getState().lastPreviewMetaText.includes('Preview ~'));

    // Client Shot Pack trigger
    const packRes = await cap.runClientShotPack({
      includeSpecSheet: false,
      createCanvas: (w, h) => createCanvasSpy(w, h).canvas
    });
    assert.equal(packRes.saved, true);
    assert.ok(ipc.some((m) => m.type === 'SAVE_FILE' && m.format === 'zip'));

    // Turntable recording & cancel hook exist cleanly
    assert.equal(typeof cap.startTurntableRecording, 'function');
    assert.equal(cap.cancelTurntableRecording(), false);
  } finally {
    Object.defineProperty(global, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true
    });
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
      console.error(`  [FAIL] ${item.name}`);
      console.error(err && (err.stack || err.message || err));
    }
  }
  console.log(`\nT07 Capture Studio Pro Tests: ${passed}/${pending.length} passed`);
  if (failed > 0) process.exit(1);
})();
