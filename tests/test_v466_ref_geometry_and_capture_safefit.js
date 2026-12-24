/**
 * QuickLook CAD Studio v4.6.6 - Reference Geometry Engine & Capture Safe-Zone Auto-Fit Tests (T37)
 * Run: node tests/test_v466_ref_geometry_and_capture_safefit.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const renderMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', name)).href);
const uiMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'ui', name)).href);
const coreMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', name)).href);

let passed = 0;
let failed = 0;
const pending = [];

function test(name, fn) {
  pending.push({ name, fn });
}

const near = (a, b, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `expected ${a} ~= ${b}`);

function boxCorners(box) {
  const out = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        out.push([x, y, z]);
      }
    }
  }
  return out;
}

function createCanvasSpy(width = 1920, height = 1080) {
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
    closePath() {},
    arc() {},
    rect() {},
    roundRect() {},
    stroke() {},
    fill() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    measureText(t) { return { width: String(t || '').length * 7 }; },
    drawImage() {},
    createLinearGradient() { return { addColorStop() {} }; },
    createRadialGradient() { return { addColorStop() {} }; }
  };
  return {
    width,
    height,
    getContext() { return ctx; },
    toDataURL() { return 'data:image/png;base64,iVBORw0KGgo='; }
  };
}

test('referenceGeometryEngine: hoverPlane, pin, helper isolation & origin offset', async () => {
  const THREE = await import('three');
  const { createReferenceGeometryEngine } = await renderMod('referenceGeometryEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  let renderRequests = 0;
  let lastEmittedState = null;
  store.on('referenceGeometryChanged', (s) => { lastEmittedState = s; });

  const modelGroup = new THREE.Group();
  const boxMesh = new THREE.Mesh(
    new THREE.BoxGeometry(20, 20, 10),
    new THREE.MeshBasicMaterial()
  );
  boxMesh.position.set(20, 10, 5); // Box3: [10,0,0] .. [30,20,10], center (20, 10, 5)
  modelGroup.add(boxMesh);

  const engine = createReferenceGeometryEngine({
    store,
    getModelGroup: () => modelGroup,
    requestRender: () => { renderRequests++; }
  });

  const root = engine.getGroup();
  assert.equal(root.name, 'reference_geometry_group');
  assert.equal(root.userData.isViewportHelper, true);

  // Every single child object MUST be marked isViewportHelper === true for Reflector/Capture isolation
  let totalNodes = 0;
  root.traverse((obj) => {
    totalNodes++;
    assert.equal(obj.userData.isViewportHelper, true, `missing isViewportHelper on ${obj.name}`);
  });
  assert.ok(totalNodes >= 12, 'expected plane + origin helper hierarchy');

  // Hover Front Plane
  engine.hoverPlane('front');
  assert.equal(engine.getState().hoveredPlane, 'front');
  assert.equal(lastEmittedState.hoveredPlane, 'front');
  const frontGrp = root.getObjectByName('ref_plane_front');
  const topGrp = root.getObjectByName('ref_plane_top');
  assert.equal(frontGrp.visible, true);
  assert.equal(topGrp.visible, false);

  // Pin Top Plane and verify descriptor
  const pinRes = engine.togglePinPlane('top');
  assert.equal(pinRes.planeId, 'top');
  assert.equal(pinRes.pinned, true);
  assert.deepEqual(pinRes.activePinnedPlanes, ['top']);
  const active = engine.getActivePinnedPlane();
  assert.ok(active);
  assert.equal(active.id, 'top');
  assert.equal(active.label, 'Top Plane');
  near(active.normal.x, 0);
  near(active.normal.y, 1);
  near(active.normal.z, 0);
  near(active.point.x, 0);
  near(active.point.y, 0);
  near(active.point.z, 0);
  assert.equal(topGrp.visible, true);

  // Pin Origin and verify exact off-origin distance for center (20, 10, 5)
  const originRes = engine.togglePinOrigin(true);
  assert.equal(originRes.pinned, true);
  near(originRes.originOffsetMm.x, 20);
  near(originRes.originOffsetMm.y, 10);
  near(originRes.originOffsetMm.z, 5);
  near(originRes.originOffsetMm.dist, Math.sqrt(20 * 20 + 10 * 10 + 5 * 5));
  assert.equal(root.getObjectByName('ref_origin_group').visible, true);

  // Reflector hiding predicate matches root and all children
  const shouldHideInReflection = (obj) =>
    Boolean(obj?.userData?.isViewportHelper === true || obj?.userData?.isEdgeOverlay === true);
  assert.equal(shouldHideInReflection(root), true);
  root.traverse((obj) => assert.equal(shouldHideInReflection(obj), true));

  // clearAll resets pins, hover, and visibility
  engine.clearAll();
  assert.equal(engine.getActivePinnedPlane(), null);
  assert.deepEqual(engine.getState().pinnedPlanes, []);
  assert.equal(engine.getState().originPinned, false);
  assert.equal(frontGrp.visible, false);
  assert.equal(topGrp.visible, false);
  assert.equal(root.getObjectByName('ref_origin_group').visible, false);
  assert.ok(renderRequests >= 3);

  engine.dispose();
});

test('computeCaptureSafeZoneFrame: 80x60x50 block stays 100% above 15% ISO 7200 footer (Ortho & Persp)', async () => {
  const THREE = await import('three');
  const { computeCaptureSafeZoneFrame } = await uiMod('captureStudioEngine.js');

  const box = new THREE.Box3(new THREE.Vector3(-40, -30, -25), new THREE.Vector3(40, 30, 25));
  const corners = boxCorners(box).map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const viewDir = new THREE.Vector3(1, 0.85, 1).normalize();
  const camUp = new THREE.Vector3(0, 1, 0);
  const footerRatio = 0.15;
  const layoutSpec = { layoutStyle: 'architectural_strip', footerRatio };
  const aspect = 16 / 9;

  // OrthographicCamera check
  const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 5000);
  const oFrame = computeCaptureSafeZoneFrame(box, orthoCam, viewDir, camUp, layoutSpec, {
    paddingFraction: 0.10,
    aspectRatio: aspect
  });
  orthoCam.position.copy(oFrame.position);
  orthoCam.up.copy(oFrame.camUp);
  orthoCam.lookAt(oFrame.target);
  orthoCam.left = -oFrame.targetHalfH * aspect;
  orthoCam.right = oFrame.targetHalfH * aspect;
  orthoCam.top = oFrame.targetHalfH;
  orthoCam.bottom = -oFrame.targetHalfH;
  orthoCam.updateMatrixWorld(true);
  orthoCam.updateProjectionMatrix();

  let oMinY = Infinity, oMaxY = -Infinity;
  const minSafeNdcY = -1 + 2 * footerRatio; // -0.70
  for (const c of corners) {
    const p = c.clone().project(orthoCam);
    assert.ok(p.x >= -1.0 && p.x <= 1.0, `Ortho corner x=${p.x} out of bounds`);
    assert.ok(p.y >= minSafeNdcY - 1e-4, `Ortho corner y=${p.y} dipped below footer ${minSafeNdcY}`);
    assert.ok(p.y <= 1.0 + 1e-4, `Ortho corner y=${p.y} clipped top`);
    oMinY = Math.min(oMinY, p.y);
    oMaxY = Math.max(oMaxY, p.y);
  }
  const oFillOfUsable = (oMaxY - oMinY) / (2 * (1 - footerRatio));
  assert.ok(oFillOfUsable >= 0.60, `Ortho fill ${oFillOfUsable} too small`);

  // PerspectiveCamera check
  const perspCam = new THREE.PerspectiveCamera(45, aspect, 0.1, 5000);
  const pFrame = computeCaptureSafeZoneFrame(box, perspCam, viewDir, camUp, layoutSpec, {
    paddingFraction: 0.10,
    aspectRatio: aspect
  });
  perspCam.position.copy(pFrame.position);
  perspCam.up.copy(pFrame.camUp);
  perspCam.lookAt(pFrame.target);
  perspCam.aspect = aspect;
  perspCam.updateMatrixWorld(true);
  perspCam.updateProjectionMatrix();

  let pMinY = Infinity, pMaxY = -Infinity;
  for (const c of corners) {
    const p = c.clone().project(perspCam);
    assert.ok(p.x >= -1.0 && p.x <= 1.0, `Persp corner x=${p.x} out of bounds`);
    assert.ok(p.y >= minSafeNdcY - 1e-4, `Persp corner y=${p.y} dipped below footer ${minSafeNdcY}`);
    assert.ok(p.y <= 1.0 + 1e-4, `Persp corner y=${p.y} clipped top`);
    pMinY = Math.min(pMinY, p.y);
    pMaxY = Math.max(pMaxY, p.y);
  }
  const pFillOfUsable = (pMaxY - pMinY) / (2 * (1 - footerRatio));
  assert.ok(pFillOfUsable >= 0.55, `Persp fill ${pFillOfUsable} too small`);
});

test('computeCaptureSafeZoneFrame: clean_studio (footerRatio=0) centers symmetrically at NDC (0,0)', async () => {
  const THREE = await import('three');
  const { computeCaptureSafeZoneFrame } = await uiMod('captureStudioEngine.js');

  const box = new THREE.Box3(new THREE.Vector3(-40, -30, -25), new THREE.Vector3(40, 30, 25));
  const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 5000);
  const frame = computeCaptureSafeZoneFrame(
    box,
    orthoCam,
    new THREE.Vector3(1, 0.85, 1),
    new THREE.Vector3(0, 1, 0),
    { layoutStyle: 'clean_studio', footerRatio: 0 },
    { paddingFraction: 0.10, aspectRatio: 16 / 9 }
  );

  near(frame.worldShiftY, 0);
  near(frame.worldShiftX, 0);
  near(frame.target.x, 0);
  near(frame.target.y, 0);
  near(frame.target.z, 0);
});

test('executeEngineeringExport: architectural_strip undoes captureSafeZoneMeta during vp.h render and restores in finally', async () => {
  const THREE = await import('three');
  const { createCaptureStudio, computeSheetLayoutSpec } = await uiMod('captureStudioEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const modelGroup = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(80, 60, 50), new THREE.MeshBasicMaterial());
  modelGroup.add(mesh);
  scene.add(modelGroup);

  const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 5000);
  camera.position.set(100, 85, 100);
  camera.lookAt(0, 0, 0);
  const controls = { target: new THREE.Vector3(0, 0, 0), update() {} };
  const renderer = {
    domElement: createCanvasSpy(1280, 720),
    getPixelRatio() { return 1; },
    setPixelRatio() {},
    getSize(v) { return v.set(1280, 720); },
    setSize() {},
    getClearColor(c) { return c.set(0x000000); },
    getClearAlpha() { return 1; },
    setClearColor() {},
    shadowMap: { autoUpdate: false, needsUpdate: false },
    render() {}
  };

  store.patch({ scene, camera, controls, renderer, modelGroup, currentLoadedModelName: 'block.step' }, { silent: true });

  const studio = createCaptureStudio({
    store,
    getScene: () => scene,
    getCamera: () => camera,
    getControls: () => controls,
    getRenderer: () => renderer,
    getModelGroup: () => modelGroup,
    requestRender: () => {}
  });

  studio.setState({
    snapTitleBlockMode: 'full',
    snapSheetLayoutStyle: 'architectural_strip',
    snapExport4View: false,
    snapExportScale: 1,
    snapAspectRatio: '16:9'
  });

  assert.equal(studio.autoFrameModel(0.10), true);
  const metaAfterFrame = camera.userData.captureSafeZoneMeta;
  assert.ok(metaAfterFrame && metaAfterFrame.footerRatio > 0 && metaAfterFrame.worldShiftY > 0);
  const livePosAfterFrame = camera.position.clone();
  const liveTargetAfterFrame = controls.target.clone();
  const liveTopAfterFrame = camera.top;

  let capturedDuringRender = null;
  const origRender = renderer.render;
  renderer.render = (s, c) => {
    if (!capturedDuringRender) {
      capturedDuringRender = {
        pos: c.position.clone(),
        target: controls.target.clone(),
        top: c.top
      };
    }
    return origRender.call(renderer, s, c);
  };

  const layout = computeSheetLayoutSpec(1280, 720, {
    titleBlockMode: 'full',
    is4View: false,
    layoutStyle: 'architectural_strip'
  });
  const dataUrl = await studio.executeEngineeringExport('memory', '', {
    createCanvas: (w, h) => createCanvasSpy(w, h)
  });
  assert.ok(dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(capturedDuringRender, 'expected offscreen render pass');

  // During vp.h render, camera shifted BACK up (undoing worldShiftY) & top scaled by (1 - footerRatio)
  const expectedVpScale = layout.viewportRect.h / 720;
  near(capturedDuringRender.target.y, liveTargetAfterFrame.y + metaAfterFrame.worldShiftY * metaAfterFrame.camUp[1], 1e-2);
  near(capturedDuringRender.top, metaAfterFrame.targetHalfH * expectedVpScale, 1e-2);

  // After export completes, live camera position, target, top, and captureSafeZoneMeta are restored 1:1
  near(camera.position.x, livePosAfterFrame.x, 1e-3);
  near(camera.position.y, livePosAfterFrame.y, 1e-3);
  near(camera.position.z, livePosAfterFrame.z, 1e-3);
  near(controls.target.x, liveTargetAfterFrame.x, 1e-3);
  near(controls.target.y, liveTargetAfterFrame.y, 1e-3);
  near(controls.target.z, liveTargetAfterFrame.z, 1e-3);
  near(camera.top, liveTopAfterFrame, 1e-3);
  assert.ok(camera.userData.captureSafeZoneMeta, 'expected captureSafeZoneMeta preserved after export');
});

test('autoFrameModel: preserves live canvas 1:1 pixel aspect ratio (never stretches Ortho or Persp when drawer is open or aspect preset differs)', async () => {
  const THREE = await import('three');
  const { createCaptureStudio } = await uiMod('captureStudioEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const prevWindow = global.window;
  global.window = { innerWidth: 1280, innerHeight: 800 };
  try {
    const canvasAspect = 1280 / 800; // 1.60 physical canvas
    const store = createCadStore();
    const modelGroup = new THREE.Group();
    modelGroup.add(new THREE.Mesh(new THREE.BoxGeometry(80, 156, 16), new THREE.MeshBasicMaterial()));
    const controls = { target: new THREE.Vector3(), update() {} };
    const renderer = { domElement: { clientWidth: 1280, clientHeight: 800 } };

    // 1. OrthographicCamera with drawer open (isSnapshotActive = true) in 'free' and '1:1' modes
    const orthoCam = new THREE.OrthographicCamera(-100 * canvasAspect, 100 * canvasAspect, 100, -100, 0.1, 5000);
    orthoCam.position.set(150, 120, 150);
    const studioOrtho = createCaptureStudio({
      store,
      getCamera: () => orthoCam,
      getControls: () => controls,
      getModelGroup: () => modelGroup,
      getRenderer: () => renderer
    });
    studioOrtho.onCaptureStudioVisibilityChanged(true);

    for (const aspectPreset of ['free', '1:1', '4:3', '16:9']) {
      studioOrtho.setState({
        snapTitleBlockMode: 'full',
        snapSheetLayoutStyle: 'architectural_strip',
        snapAspectRatio: aspectPreset
      });
      assert.equal(studioOrtho.autoFrameModel(0.10), true);
      const actualOrthoAspect = (orthoCam.right - orthoCam.left) / (orthoCam.top - orthoCam.bottom);
      near(actualOrthoAspect, canvasAspect, 1e-6);
    }

    // 2. PerspectiveCamera with drawer open in 'free' and '1:1' modes
    const perspCam = new THREE.PerspectiveCamera(45, canvasAspect, 0.1, 5000);
    perspCam.position.set(150, 120, 150);
    const studioPersp = createCaptureStudio({
      store,
      getCamera: () => perspCam,
      getControls: () => controls,
      getModelGroup: () => modelGroup,
      getRenderer: () => renderer
    });
    studioPersp.onCaptureStudioVisibilityChanged(true);

    for (const aspectPreset of ['free', '1:1', '4:3']) {
      studioPersp.setState({
        snapTitleBlockMode: 'full',
        snapSheetLayoutStyle: 'architectural_strip',
        snapAspectRatio: aspectPreset
      });
      assert.equal(studioPersp.autoFrameModel(0.10), true);
      near(perspCam.aspect, canvasAspect, 1e-6);
    }
  } finally {
    global.window = prevWindow;
  }
});

async function run() {
  for (const t of pending) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
      passed++;
    } catch (err) {
      console.error(`FAIL: ${t.name}`);
      console.error(err);
      failed++;
    }
  }
  console.log(`\nT37 test summary: ${passed}/${pending.length} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

run();
