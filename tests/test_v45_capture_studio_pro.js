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

test('T18: 4-View ISO-E vs ASME-A alignment, ortho floor/shadow suppression, locked ortho scale, overall dims & throw safety', async () => {
  const THREE = await import('three');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  store.set('currentLoadedModelName', 'Impeller_Housing.stp');
  store.set('modelPhysicalProps', { bbox: { x: 140, y: 80, z: 60 }, triangles: 14500 });
  const upAxisController = createUpAxisController({ store });
  upAxisController.setMode('Y');

  const scene = new THREE.Scene();
  const modelMesh = new THREE.Mesh(new THREE.BoxGeometry(140, 80, 60));
  modelMesh.name = 'cad_body_0';
  scene.add(modelMesh);

  const floorDisc = new THREE.Mesh(new THREE.PlaneGeometry(500, 500));
  floorDisc.name = 'realview_floor_disc';
  floorDisc.visible = true;
  scene.add(floorDisc);

  const floorReflector = new THREE.Mesh(new THREE.PlaneGeometry(500, 500));
  floorReflector.name = 'realview_floor_reflector';
  floorReflector.visible = true;
  scene.add(floorReflector);

  const groundShadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(500, 500));
  groundShadowPlane.name = 'realview_ground_shadow_plane';
  groundShadowPlane.visible = true;
  scene.add(groundShadowPlane);

  const contactShadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(300, 300));
  contactShadowMesh.name = 'ground_contact_shadow';
  contactShadowMesh.visible = true;
  scene.add(contactShadowMesh);

  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
  keyLight.castShadow = true;
  scene.add(keyLight);

  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  camera.position.set(150, 120, 150);
  const controls = { target: new THREE.Vector3(0, 0, 0), update: () => {} };

  const renderSnapshots = [];
  const renderer = createMockRenderer(1280, 720, 1);
  renderer.render = (_sc, activeCam) => {
    renderSnapshots.push({
      isOrtho: Boolean(activeCam && activeCam.isOrthographicCamera),
      top: activeCam ? activeCam.top : null,
      bottom: activeCam ? activeCam.bottom : null,
      discVis: floorDisc.visible,
      reflVis: floorReflector.visible,
      shadowPlaneVis: groundShadowPlane.visible,
      contactVis: contactShadowMesh.visible,
      castShadow: keyLight.castShadow,
      pos: activeCam ? activeCam.position.clone() : null
    });
  };

  const realView = createMockRealView({ initialActive: true, initialScene: 'industrial_dark' });
  const cap = createCaptureStudio({
    store,
    upAxisController,
    realView,
    getContactShadowMesh: () => contactShadowMesh
  });

  // 1. Default ISO-E 4-view
  const spyIso = createCanvasSpy(1920, 1080);
  await cap.executeEngineeringExport('memory', '', {
    mode: 'realview',
    titleBlockMode: 'full',
    fourView: true,
    scale: 1,
    scene,
    camera,
    renderer,
    controls,
    contactShadowMesh,
    createCanvas: () => spyIso.canvas
  });

  // 4 quadrant renders + 1 cleanup render = 5
  assert.equal(renderSnapshots.length, 5);
  // First 3 quadrants (FRONT, LEFT ISO-E, TOP) must be orthographic with floor/shadow suppressed
  for (let i = 0; i < 3; i++) {
    assert.equal(renderSnapshots[i].isOrtho, true, `Quadrant ${i} must use OrthographicCamera`);
    assert.equal(renderSnapshots[i].discVis, false);
    assert.equal(renderSnapshots[i].reflVis, false);
    assert.equal(renderSnapshots[i].shadowPlaneVis, false);
    assert.equal(renderSnapshots[i].contactVis, false);
    assert.equal(renderSnapshots[i].castShadow, false);
  }
  // Identical locked orthographic vertical span across all 3 ortho views
  near(renderSnapshots[0].top, renderSnapshots[1].top);
  near(renderSnapshots[1].top, renderSnapshots[2].top);

  // 4th quadrant (ISOMETRIC REALVIEW) preserves perspective + floor reflector + shadows
  assert.equal(renderSnapshots[3].isOrtho, false);
  assert.equal(renderSnapshots[3].reflVis, true);
  assert.equal(renderSnapshots[3].discVis, true);
  assert.equal(renderSnapshots[3].shadowPlaneVis, true);
  assert.equal(renderSnapshots[3].contactVis, true);
  assert.equal(renderSnapshots[3].castShadow, true);

  // Post-export restoration
  assert.equal(floorDisc.visible, true);
  assert.equal(floorReflector.visible, true);
  assert.equal(groundShadowPlane.visible, true);
  assert.equal(contactShadowMesh.visible, true);
  assert.equal(keyLight.castShadow, true);

  // Verify zero overlap (all 4 cell drawImages sit strictly above footerRect y = 1080 - 28 - 189 = 863)
  assert.equal(spyIso.ops.drawImages.length, 4);
  for (const imgCall of spyIso.ops.drawImages) {
    assert.ok(imgCall.y + imgCall.h <= 864, `4-View quadrant ${imgCall.y}+${imgCall.h} overlapped footer`);
  }

  const isoTexts = spyIso.ops.texts.map((t) => t.text);
  for (const lbl of ['FRONT', 'LEFT (ISO-E)', 'TOP', 'ISOMETRIC (REALVIEW)']) {
    assert.ok(isoTexts.includes(lbl), `Expected ISO-E tag ${lbl}`);
  }
  assert.ok(isoTexts.some((t) => t.includes('140.00 mm')), 'Expected auto overall width dimension');
  assert.ok(isoTexts.some((t) => t.includes('80.00 mm')), 'Expected auto overall height dimension');
  assert.ok(isoTexts.some((t) => t.includes('60.00 mm')), 'Expected auto overall depth dimension');
  assert.ok(isoTexts.some((t) => t.includes('ISO-E')));

  // 2. Switch to ASME-A Third-Angle
  const spyAsme = createCanvasSpy(1920, 1080);
  renderSnapshots.length = 0;
  await cap.executeEngineeringExport('memory', '', {
    mode: 'dark',
    titleBlockMode: 'full',
    fourView: true,
    projectionStandard: 'asme',
    scale: 1,
    scene,
    camera,
    renderer,
    controls,
    contactShadowMesh,
    createCanvas: () => spyAsme.canvas
  });
  const asmeTexts = spyAsme.ops.texts.map((t) => t.text);
  assert.ok(asmeTexts.includes('RIGHT (ASME-A)'));
  assert.ok(asmeTexts.some((t) => t.includes('ASME-A')));
  assert.equal(asmeTexts.includes('LEFT (ISO-E)'), false);
});

test('T18: Hero PNG safe framing (strip/floating_card/light_paper), Turntable overlay wiring & UI controls', async () => {
  const THREE = await import('three');
  const fs = require('node:fs');
  const { createCadStore } = await coreMod('cadStore.js');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 5000);
  const renderer = createMockRenderer(1920, 1080, 1);

  const renderLog = [];
  const origRender = renderer.render;
  renderer.render = () => {
    renderLog.push({
      viewOffset: camera.view && camera.view.enabled ? { ...camera.view } : null,
      w: renderer.getState().width,
      h: renderer.getState().height
    });
    origRender();
  };

  const cap = createCaptureStudio({ store });

  // 1. Hero PNG architectural_strip renders 3D strictly at viewportRect height (zero overlap)
  const stripSpy = createCanvasSpy(1920, 1080);
  renderLog.length = 0;
  await cap.executeEngineeringExport('memory', '', {
    mode: 'dark',
    titleBlockMode: 'full',
    layoutStyle: 'architectural_strip',
    scale: 1,
    origWidth: 1920,
    origHeight: 1080,
    scene,
    camera,
    renderer,
    createCanvas: () => stripSpy.canvas
  });
  const exportSize = renderLog[0];
  assert.ok(exportSize && exportSize.h < 1080 && exportSize.h === 1080 - Math.round(1080 * 0.135));
  assert.equal(stripSpy.ops.drawImages[0].h, exportSize.h);
  assert.equal(renderLog[renderLog.length - 1].h, 1080, 'finally restore must reset renderer height to 1080');

  // 2. Hero PNG floating_card shifts camera.setViewOffset during render and restores cleanly
  const cardSpy = createCanvasSpy(1920, 1080);
  renderLog.length = 0;
  await cap.executeEngineeringExport('memory', '', {
    mode: 'dark',
    titleBlockMode: 'full',
    layoutStyle: 'floating_card',
    scale: 1,
    origWidth: 1920,
    origHeight: 1080,
    scene,
    camera,
    renderer,
    createCanvas: () => cardSpy.canvas
  });
  const viewOffsetDuringRender = renderLog[0] ? renderLog[0].viewOffset : null;
  assert.ok(viewOffsetDuringRender && viewOffsetDuringRender.offsetX > 0 && viewOffsetDuringRender.offsetY > 0);
  assert.equal(Boolean(camera.view && camera.view.enabled), false, 'setViewOffset must be cleared after capture');

  // 3. light_paper fills crisp #FFFFFF paper background
  const paperSpy = createCanvasSpy(1920, 1080);
  await cap.executeEngineeringExport('memory', '', {
    mode: 'dark',
    titleBlockMode: 'full',
    sheetTheme: 'light_paper',
    scale: 1,
    origWidth: 1920,
    origHeight: 1080,
    scene,
    camera,
    renderer,
    createCanvas: () => paperSpy.canvas
  });
  assert.ok(paperSpy.ops.rects.some((r) => r.fillStyle === '#FFFFFF' && r.w === 1920 && r.h === 1080));

  // 4. startTurntableRecording forwards overlay config when active and omits when off
  const recordedCalls = [];
  const capVid = createCaptureStudio({
    store,
    getScene: () => scene,
    getCamera: () => camera,
    getRenderer: () => renderer,
    createTurntableRecorder: () => ({
      recordTurntableVideo: async (opts) => {
        recordedCalls.push(opts);
        return { saved: true, byteLength: 100 };
      },
      cancel: () => {},
      isRecording: () => false
    })
  });

  await capVid.startTurntableRecording({ width: 1280, height: 720, videoOverlayMode: 'architectural_strip' });
  assert.ok(recordedCalls[0].overlay && recordedCalls[0].overlay.enabled === true);
  assert.ok(recordedCalls[0].overlay.footerHeightPx > 0);
  assert.equal(typeof recordedCalls[0].overlay.drawStaticFooter, 'function');
  assert.equal(typeof recordedCalls[0].overlay.drawFrameHud, 'function');

  await capVid.startTurntableRecording({ width: 1280, height: 720, videoOverlayMode: 'off' });
  assert.equal(recordedCalls[1].overlay, undefined);

  // 5. Verify all T18 HTML controls exist cleanly in Assets/viewer.html with valid attributes
  const html = fs.readFileSync(path.join(__dirname, '..', 'Assets', 'viewer.html'), 'utf8');
  for (const requiredId of [
    'capture-strip-guide',
    'snap-opt-overall-dims',
    'snap-proj-iso',
    'snap-proj-asme',
    'snap-layout-strip',
    'snap-layout-card',
    'snap-layout-clean',
    'snap-hud-compact',
    'snap-hud-standard',
    'snap-hud-presentation',
    'snap-stheme-match',
    'snap-stheme-dark',
    'snap-stheme-light',
    'snap-voverlay-strip',
    'snap-voverlay-card',
    'snap-voverlay-clean',
    'snap-voverlay-off',
    'btn-bp-proj-first',
    'btn-bp-proj-third'
  ]) {
    assert.ok(html.includes(`id="${requiredId}"`), `Assets/viewer.html missing #${requiredId}`);
  }
  assert.ok(html.includes('4-View Engineering Sheet (ISO-E / ASME-A)'));

  // 6. Real DOM click-through, localStorage persistence & #capture-strip-guide safe-zone preview
  const domNodes = new Map();
  const mkBtn = (id, clsName, dataMap = {}) => {
    const cls = new Set([clsName]);
    const attrs = new Map(Object.entries(dataMap));
    const handlers = {};
    const node = {
      id,
      style: {},
      checked: false,
      value: '',
      textContent: '',
      getAttribute: (k) => attrs.get(k) || null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      addEventListener: (ev, fn) => {
        handlers[ev] = handlers[ev] || [];
        handlers[ev].push(fn);
      },
      click: () => {
        for (const fn of handlers.click || []) fn({ target: node });
      },
      triggerChange: (val) => {
        node.checked = Boolean(val);
        for (const fn of handlers.change || []) fn({ target: node });
      },
      classList: {
        toggle: (c, f) => (f ? cls.add(c) : cls.delete(c)),
        contains: (c) => cls.has(c)
      }
    };
    domNodes.set(id, node);
    return node;
  };

  mkBtn('snap-proj-iso', 'snap-proj-btn', { 'data-proj': 'iso' });
  mkBtn('snap-proj-asme', 'snap-proj-btn', { 'data-proj': 'asme' });
  mkBtn('snap-layout-strip', 'snap-layout-btn', { 'data-layout': 'architectural_strip' });
  mkBtn('snap-layout-card', 'snap-layout-btn', { 'data-layout': 'floating_card' });
  mkBtn('snap-layout-clean', 'snap-layout-btn', { 'data-layout': 'clean_studio' });
  mkBtn('snap-hud-compact', 'snap-hud-btn', { 'data-hud': 'compact' });
  mkBtn('snap-hud-standard', 'snap-hud-btn', { 'data-hud': 'standard' });
  mkBtn('snap-hud-presentation', 'snap-hud-btn', { 'data-hud': 'presentation' });
  mkBtn('snap-stheme-match', 'snap-stheme-btn', { 'data-stheme': 'match' });
  mkBtn('snap-stheme-dark', 'snap-stheme-btn', { 'data-stheme': 'dark_studio' });
  mkBtn('snap-stheme-light', 'snap-stheme-btn', { 'data-stheme': 'light_paper' });
  mkBtn('snap-voverlay-strip', 'snap-voverlay-btn', { 'data-voverlay': 'architectural_strip' });
  mkBtn('snap-voverlay-card', 'snap-voverlay-btn', { 'data-voverlay': 'floating_card' });
  mkBtn('snap-voverlay-clean', 'snap-voverlay-btn', { 'data-voverlay': 'clean_studio' });
  mkBtn('snap-voverlay-off', 'snap-voverlay-btn', { 'data-voverlay': 'off' });
  const optOverall = mkBtn('snap-opt-overall-dims', 'snap-chk');
  const opt4v = mkBtn('snap-opt-4view', 'snap-chk');
  mkBtn('capture-safe-frame', 'capture-safe-frame');
  const stripGuide = mkBtn('capture-strip-guide', 'capture-strip-guide');

  const lsMem = new Map();
  const prevDoc2 = global.document;
  const prevLs2 = global.localStorage;
  global.document = {
    getElementById: (id) => domNodes.get(id) || null,
    querySelectorAll: (sel) => {
      const cls = sel.startsWith('.') ? sel.slice(1) : sel;
      return Array.from(domNodes.values()).filter((n) => n.classList.contains(cls));
    }
  };
  Object.defineProperty(global, 'localStorage', {
    value: {
      getItem: (k) => (lsMem.has(k) ? lsMem.get(k) : null),
      setItem: (k, v) => lsMem.set(k, String(v))
    },
    configurable: true,
    writable: true
  });

  try {
    const capDom = createCaptureStudio({ store: createCadStore() });
    capDom.setupListeners();

    assert.equal(stripGuide.style.display, 'block');
    assert.equal(stripGuide.style.height, '13.50%');

    domNodes.get('snap-proj-asme').click();
    domNodes.get('snap-hud-presentation').click();
    domNodes.get('snap-stheme-light').click();
    domNodes.get('snap-voverlay-card').click();
    optOverall.triggerChange(false);
    opt4v.triggerChange(true);

    const stDom = capDom.getState();
    assert.equal(stDom.snapProjectionStandard, 'asme');
    assert.equal(stDom.snapHudScale, 'presentation');
    assert.equal(stDom.snapSheetTheme, 'light_paper');
    assert.equal(stDom.snapVideoOverlayMode, 'floating_card');
    assert.equal(stDom.snapAutoOverallDims, false);
    assert.equal(stDom.snapExport4View, true);
    assert.equal(domNodes.get('snap-proj-asme').getAttribute('aria-pressed'), 'true');
    assert.equal(stripGuide.style.display, 'block');
    assert.equal(stripGuide.style.height, '20.65%');

    domNodes.get('snap-layout-card').click();
    assert.equal(stripGuide.style.display, 'none');
    assert.equal(lsMem.get('stepviewer_snap_proj_std'), 'asme');
    assert.equal(lsMem.get('stepviewer_snap_layout_style'), 'floating_card');
    assert.equal(lsMem.get('stepviewer_snap_hud_scale'), 'presentation');
    assert.equal(lsMem.get('stepviewer_snap_sheet_theme'), 'light_paper');
    assert.equal(lsMem.get('stepviewer_snap_auto_overall_dims'), 'false');
    assert.equal(lsMem.get('stepviewer_snap_video_overlay'), 'floating_card');
  } finally {
    global.document = prevDoc2;
    Object.defineProperty(global, 'localStorage', {
      value: prevLs2,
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
