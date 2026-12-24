/**
 * QuickLook CAD Studio v4.5 - Navigation, Free CAD Orbit, Zoom-to-Cursor, Up-Axis Frame & ViewCube/Triad Tests
 * Run: node tests/test_v45_navigation_and_up_axis.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const renderMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'render', name)).href);
const coreMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', name)).href);

let passed = 0;
let failed = 0;
const pending = [];
function test(name, fn) {
  pending.push({ name, fn });
}
const near = (a, b, eps = 1e-4) =>
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `expected ${a} ≈ ${b}`);

function createMockCanvasDom(width = 1000, height = 800, left = 0, top = 0) {
  const captureListeners = {};
  const bubbleListeners = {};
  let captureCalls = 0;
  let releaseCalls = 0;
  const el = {
    clientWidth: width,
    clientHeight: height,
    width,
    height,
    style: {},
    getBoundingClientRect() {
      return { left, top, width, height };
    },
    setPointerCapture() {
      captureCalls++;
    },
    releasePointerCapture() {
      releaseCalls++;
    },
    addEventListener(type, fn, opts) {
      const cap = Boolean(opts === true || (opts && opts.capture));
      const map = cap ? captureListeners : bubbleListeners;
      if (!map[type]) map[type] = [];
      map[type].push(fn);
    },
    removeEventListener(type, fn, opts) {
      const cap = Boolean(opts === true || (opts && opts.capture));
      const map = cap ? captureListeners : bubbleListeners;
      if (!map[type]) return;
      map[type] = map[type].filter((f) => f !== fn);
    },
    dispatch(type, eventObj = {}) {
      let stoppedImmediate = false;
      let stoppedProp = false;
      let prevented = false;
      const ev = {
        type,
        pointerId: 1,
        clientX: 0,
        clientY: 0,
        button: 0,
        ...eventObj,
        stopImmediatePropagation() { stoppedImmediate = true; },
        stopPropagation() { stoppedProp = true; },
        preventDefault() { prevented = true; }
      };
      for (const fn of (captureListeners[type] || []).slice()) {
        fn(ev);
        if (stoppedImmediate) break;
      }
      if (!stoppedImmediate && !stoppedProp) {
        for (const fn of (bubbleListeners[type] || []).slice()) {
          fn(ev);
          if (stoppedImmediate) break;
        }
      }
      return { stoppedImmediate, prevented };
    },
    getCaptureStats() {
      return { captureCalls, releaseCalls };
    }
  };
  return el;
}

function createMockRenderer(width = 1000, height = 800) {
  const domElement = createMockCanvasDom(width, height);
  return {
    domElement,
    capabilities: { isWebGL2: true, maxSamples: 4 },
    clippingPlanes: [],
    outputColorSpace: 'srgb',
    toneMapping: 0,
    toneMappingExposure: 1.0,
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
    xr: { enabled: false },
    state: { buffers: { depth: { setMask() {} } }, viewport() {} },
    renderLists: { dispose() {} },
    _pixelRatio: 1,
    _width: width,
    _height: height,
    getPixelRatio() { return this._pixelRatio; },
    setPixelRatio(r) { this._pixelRatio = r; },
    getSize(out) { out.set(this._width, this._height); return out; },
    setSize(w, h) { this._width = w; this._height = h; },
    getRenderTarget() { return null; },
    setRenderTarget() {},
    clear() {},
    render() {},
    dispose() {}
  };
}

// =============================================================
// 1. Right-click zero-pan guarantee + mouseButtons contract + capture phase precedence
// =============================================================
test('CadOrbitController: RIGHT is null and right-click drag never pans, rotates, or captures pointer', async () => {
  const THREE = await import('three');
  const { createCadOrbitController, applyCadMouseNavigation } = await renderMod('index.js');

  const cam = new THREE.PerspectiveCamera(45, 1000 / 800, 0.1, 5000);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);

  const dom = createMockCanvasDom(1000, 800);
  const ctrl = createCadOrbitController(cam, dom);
  const cleanupNav = applyCadMouseNavigation(ctrl, dom);

  assert.equal(ctrl.mouseButtons.LEFT, THREE.MOUSE.PAN);
  assert.equal(ctrl.mouseButtons.MIDDLE, THREE.MOUSE.ROTATE);
  assert.equal(ctrl.mouseButtons.RIGHT, null);

  const posBefore = cam.position.clone();
  const quatBefore = cam.quaternion.clone();
  const targetBefore = ctrl.target.clone();

  // Right-click drag (button === 2) must leave camera & target untouched and skip setPointerCapture
  dom.dispatch('pointerdown', { button: 2, pointerId: 7, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 2, pointerId: 7, clientX: 620, clientY: 310 });
  dom.dispatch('pointerup', { button: 2, pointerId: 7, clientX: 620, clientY: 310 });
  ctrl.update();

  assert.equal(dom.getCaptureStats().captureCalls, 0, 'right-click must NOT call setPointerCapture');
  near(cam.position.distanceTo(posBefore), 0, 1e-9);
  near(ctrl.target.distanceTo(targetBefore), 0, 1e-9);
  near(Math.abs(cam.quaternion.dot(quatBefore)), 1, 1e-9);

  // contextmenu must be suppressed
  const ctxRes = dom.dispatch('contextmenu', {});
  assert.equal(ctxRes.prevented, true);

  // Left-click drag pans both camera.position and target identically
  ctrl.enableDamping = false;
  dom.dispatch('pointerdown', { button: 0, pointerId: 8, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 0, pointerId: 8, clientX: 560, clientY: 430 });
  dom.dispatch('pointerup', { button: 0, pointerId: 8, clientX: 560, clientY: 430 });
  assert.ok(cam.position.distanceTo(posBefore) > 0.5, 'left-click drag must pan camera');
  assert.ok(ctrl.target.distanceTo(targetBefore) > 0.5, 'left-click drag must pan target');

  // Capture-phase listener stops bubble-phase pointerdown in CadOrbitController
  let captureIntercepted = false;
  dom.addEventListener('pointerdown', (e) => {
    captureIntercepted = true;
    e.stopImmediatePropagation();
  }, { capture: true });
  const posAfterPan = cam.position.clone();
  dom.dispatch('pointerdown', { button: 1, pointerId: 9, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 1, pointerId: 9, clientX: 600, clientY: 300 });
  dom.dispatch('pointerup', { button: 1, pointerId: 9, clientX: 600, clientY: 300 });
  assert.equal(captureIntercepted, true);
  near(cam.position.distanceTo(posAfterPan), 0, 1e-9);

  cleanupNav();
  ctrl.dispose();
});

// =============================================================
// 2. Free CAD Orbit: continuous 360-degree tumble over poles behind XY plane
// =============================================================
test('CadOrbitController free mode tumbles continuously past +-90 and 180 deg with zero polar clamp and zero NaN', async () => {
  const THREE = await import('three');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');

  const cam = new THREE.PerspectiveCamera(45, 1.25, 0.1, 5000);
  cam.position.set(0, 0, 100);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);

  const dom = createMockCanvasDom(1000, 800);
  const ctrl = createCadOrbitController(cam, dom);
  assert.equal(ctrl.getOrbitMode(), 'free');

  // Drag downward continuously via middle mouse button (100px * 8 steps = 800px full 360 deg loop) with damping
  dom.dispatch('pointerdown', { button: 1, pointerId: 1, clientX: 500, clientY: 100 });
  let sawBehindXy = false;
  for (let i = 1; i <= 8; i++) {
    dom.dispatch('pointermove', { button: 1, pointerId: 1, clientX: 500, clientY: 100 + i * 100 });
    for (let f = 0; f < 40; f++) ctrl.update();
    assert.ok(Number.isFinite(cam.position.x) && Number.isFinite(cam.position.y) && Number.isFinite(cam.position.z));
    assert.ok(Number.isFinite(cam.quaternion.x) && Number.isFinite(cam.up.y));
    if (i === 4) {
      assert.ok(cam.position.z < -20, `expected camera to tumble behind XY plane at 180 deg (z < -20), got z=${cam.position.z}`);
      sawBehindXy = true;
    }
  }
  dom.dispatch('pointerup', { button: 1, pointerId: 1, clientX: 500, clientY: 900 });
  for (let f = 0; f < 60; f++) ctrl.update();

  assert.equal(sawBehindXy, true);
  assert.ok(cam.position.z > 80 && cam.up.y > 0.8, `expected full 360 deg tumble to return near +Z, got z=${cam.position.z}, up.y=${cam.up.y}`);

  // Also test exact synchronous 180 deg tumble via nudgeOrbit over +Y pole
  cam.position.set(0, 0, 100);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  for (let i = 0; i < 6; i++) {
    ctrl.nudgeOrbit(0, -Math.PI / 6);
  }
  near(cam.position.z, -100, 1e-3);
  near(cam.up.y, -1, 1e-3);

  // Continue another 180 deg back to start (full 360 deg loop)
  for (let i = 0; i < 6; i++) {
    ctrl.nudgeOrbit(0, -Math.PI / 6);
  }
  near(cam.position.z, 100, 1e-3);
  near(cam.up.y, 1, 1e-3);

  ctrl.dispose();
});

// =============================================================
// 3. Turntable mode around Y-up and Z-up
// =============================================================
test('CadOrbitController turntable mode orbits around active upAxisVector for both Y-up and Z-up', async () => {
  const THREE = await import('three');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');

  const cam = new THREE.PerspectiveCamera(45, 1.25, 0.1, 5000);
  cam.position.set(0, -100, 0);
  cam.up.set(0, 0, 1);
  cam.lookAt(0, 0, 0);

  const ctrl = createCadOrbitController(cam, null, {
    orbitMode: 'turntable',
    upAxis: new THREE.Vector3(0, 0, 1)
  });
  assert.equal(ctrl.getOrbitMode(), 'turntable');

  // Yaw +90 deg then -180 deg in Z-up turntable: rotates in XY plane around +Z axis (z stays 0, up stays +Z)
  ctrl.nudgeOrbit(Math.PI / 2, 0);
  near(cam.position.x, 100, 1e-3);
  near(cam.position.y, 0, 1e-3);
  near(cam.position.z, 0, 1e-3);
  near(cam.up.z, 1, 1e-4);

  ctrl.nudgeOrbit(-Math.PI, 0);
  near(cam.position.x, -100, 1e-3);
  near(cam.position.y, 0, 1e-3);
  near(cam.position.z, 0, 1e-3);
  near(cam.up.z, 1, 1e-4);

  // Switch to Y-up turntable and clamp polar angle
  ctrl.setUpAxisVector(new THREE.Vector3(0, 1, 0));
  cam.position.set(0, 0, 100);
  ctrl.nudgeOrbit(0, -Math.PI * 2); // large upward pitch must clamp at minPolarAngle
  assert.ok(cam.position.y > 90, 'turntable clamps near +Y pole');
  near(cam.up.y, 1, 1e-4);

  ctrl.dispose();
});

// =============================================================
// 4. Zoom-to-Cursor (Orthographic + Perspective)
// =============================================================
test('CadOrbitController Zoom-to-Cursor keeps raycasted 3D point at identical NDC in Ortho & Persp', async () => {
  const THREE = await import('three');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');

  const dom = createMockCanvasDom(1000, 800);
  const cursorX = 760;
  const cursorY = 230;
  const targetPoint = new THREE.Vector3(24, 18, 10);

  // Test A: OrthographicCamera (including setViewOffset!)
  const ortho = new THREE.OrthographicCamera(-125, 125, 100, -100, -5000, 5000);
  ortho.position.set(0, 0, 200);
  ortho.lookAt(0, 0, 0);
  ortho.setViewOffset(1000, 800, 180, 0, 1000, 800);
  ortho.updateProjectionMatrix();
  ortho.updateMatrixWorld(true);

  const ctrlOrtho = createCadOrbitController(ortho, dom, {
    raycastProvider: () => targetPoint.clone()
  });

  const ndcOrthoBefore = targetPoint.clone().project(ortho);
  dom.dispatch('wheel', { deltaY: -120, clientX: cursorX, clientY: cursorY });
  assert.ok(ortho.zoom > 1.0, 'wheel up must increase orthographic zoom');
  const ndcOrthoAfterIn = targetPoint.clone().project(ortho);
  near(ndcOrthoAfterIn.x, ndcOrthoBefore.x, 1e-5);
  near(ndcOrthoAfterIn.y, ndcOrthoBefore.y, 1e-5);

  dom.dispatch('wheel', { deltaY: 240, clientX: cursorX, clientY: cursorY });
  const ndcOrthoAfterOut = targetPoint.clone().project(ortho);
  near(ndcOrthoAfterOut.x, ndcOrthoBefore.x, 1e-5);
  near(ndcOrthoAfterOut.y, ndcOrthoBefore.y, 1e-5);
  ctrlOrtho.dispose();

  // Test B: PerspectiveCamera
  const persp = new THREE.PerspectiveCamera(45, 1000 / 800, 0.1, 5000);
  persp.position.set(0, 0, 200);
  persp.lookAt(0, 0, 0);
  persp.updateProjectionMatrix();
  persp.updateMatrixWorld(true);

  const ctrlPersp = createCadOrbitController(persp, dom, {
    raycastProvider: () => targetPoint.clone()
  });

  const ndcPerspBefore = targetPoint.clone().project(persp);
  const distBefore = persp.position.distanceTo(ctrlPersp.target);
  dom.dispatch('wheel', { deltaY: -120, clientX: cursorX, clientY: cursorY });
  const distAfterIn = persp.position.distanceTo(ctrlPersp.target);
  assert.ok(distAfterIn < distBefore, 'wheel up must bring perspective camera closer');
  const ndcPerspAfterIn = targetPoint.clone().project(persp);
  near(ndcPerspAfterIn.x, ndcPerspBefore.x, 1e-5);
  near(ndcPerspAfterIn.y, ndcPerspBefore.y, 1e-5);

  // Test C: Fallback target plane when raycastProvider returns null
  ctrlPersp.setRaycastProvider(() => null);
  const fallbackRaycaster = new THREE.Raycaster();
  const ndcClick = new THREE.Vector2((cursorX / 1000) * 2 - 1, -(cursorY / 800) * 2 + 1);
  fallbackRaycaster.setFromCamera(ndcClick, persp);
  const viewDir = new THREE.Vector3();
  persp.getWorldDirection(viewDir);
  const planePt = new THREE.Vector3();
  fallbackRaycaster.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(viewDir, ctrlPersp.target), planePt);
  const ndcPlaneBefore = planePt.clone().project(persp);
  dom.dispatch('wheel', { deltaY: -120, clientX: cursorX, clientY: cursorY });
  const ndcPlaneAfter = planePt.clone().project(persp);
  near(ndcPlaneAfter.x, ndcPlaneBefore.x, 1e-5);
  near(ndcPlaneAfter.y, ndcPlaneBefore.y, 1e-5);

  ctrlPersp.dispose();
});

// =============================================================
// 5. Up-Axis detection, floor frames, and ZERO vertex mutation invariant
// =============================================================
test('upAxisFrame: presets are right-handed, detectOptimalUpAxis handles STL/GLB/STEP, and vertex positions stay immutable', async () => {
  const THREE = await import('three');
  const {
    UP_AXIS_PRESETS,
    detectOptimalUpAxis,
    computeFloorFrameForBox,
    createUpAxisController
  } = await renderMod('upAxisFrame.js');
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createCadStore } = await coreMod('cadStore.js');

  // Verify every preset is orthonormal right-handed: up x front === right
  for (const key of ['Y', 'Z', 'X', '-Y', '-Z', '-X']) {
    const p = UP_AXIS_PRESETS[key];
    const up = new THREE.Vector3(...p.up);
    const front = new THREE.Vector3(...p.front);
    const right = new THREE.Vector3(...p.right);
    const cross = new THREE.Vector3().crossVectors(up, front);
    near(cross.distanceTo(right), 0, 1e-6);
    near(up.dot(front), 0, 1e-6);
  }

  // Format rules
  assert.equal(detectOptimalUpAxis('STL', []), 'Z');
  assert.equal(detectOptimalUpAxis('3MF', []), 'Z');
  assert.equal(detectOptimalUpAxis('GLB', []), 'Y');
  assert.equal(detectOptimalUpAxis('GLTF', []), 'Y');
  assert.equal(detectOptimalUpAxis('STEP', [], { upAxisHint: 'Z' }), 'Z');

  // Geometric heuristic: Z-extruded XY base plate -> 'Z'
  const zPlateGeom = new THREE.BoxGeometry(100, 80, 5);
  const zPlateMesh = new THREE.Mesh(zPlateGeom, new THREE.MeshStandardMaterial());
  assert.equal(detectOptimalUpAxis('STEP', [{ mesh: zPlateMesh }]), 'Z');

  // Geometric heuristic: Y-standing plate on XZ -> 'Y'
  const yPlateGeom = new THREE.BoxGeometry(100, 5, 80);
  const yPlateMesh = new THREE.Mesh(yPlateGeom, new THREE.MeshStandardMaterial());
  assert.equal(detectOptimalUpAxis('STEP', [{ mesh: yPlateMesh }]), 'Y');

  // Floor alignment on Z-up and custom tilted face normal
  const box = new THREE.Box3(new THREE.Vector3(-50, -40, 2), new THREE.Vector3(50, 40, 12));
  const zFrame = computeFloorFrameForBox(box, 'Z');
  near(zFrame.position.z, 2, 1e-6);
  near(zFrame.normal.z, 1, 1e-6);
  const rotatedUpZ = new THREE.Vector3(0, 1, 0).applyQuaternion(zFrame.quaternion);
  near(rotatedUpZ.distanceTo(zFrame.normal), 0, 1e-6);

  const customN = new THREE.Vector3(0, 1, 1).normalize();
  const customPt = new THREE.Vector3(0, 0, 5);
  const customFrame = computeFloorFrameForBox(box, 'Y', { normal: customN, point: customPt });
  near(customFrame.normal.distanceTo(customN), 0, 1e-6);
  near(customFrame.position.dot(customN), customPt.dot(customN), 1e-5);

  // CRITICAL INVARIANT: Raw vertex positions NEVER mutate when switching Y -> Z -> X -> Flip
  const store = createCadStore();
  const mockRenderer = createMockRenderer();
  const core = createRendererCore({ store, renderer: mockRenderer, webview: null });
  core.initViewport(null, { renderer: mockRenderer });

  const rawPos = new Float32Array([
    -10, -5, 2,
     10, -5, 2,
      0, 15, 2,
    -10, -5, 8
  ]);
  const rawPosSnapshot = new Float32Array(rawPos);
  core.ingestTessellatedModel({
    format: 'STEP',
    fileName: 'plate.step',
    meshes: [{
      name: 'Plate',
      position: rawPos,
      index: new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3])
    }]
  });

  const bodyMesh = core.getModelBodies()[0].mesh;
  const checkRawUntouched = (label) => {
    const arr = bodyMesh.geometry.attributes.position.array;
    for (let i = 0; i < rawPosSnapshot.length; i++) {
      assert.equal(arr[i], rawPosSnapshot[i], `raw vertex ${i} mutated during ${label}`);
    }
    near(bodyMesh.position.length(), 0, 1e-9);
    near(bodyMesh.quaternion.x, 0, 1e-9);
  };

  core.upAxisController.setMode('Y');
  checkRawUntouched('setMode(Y)');
  core.upAxisController.setMode('Z');
  checkRawUntouched('setMode(Z)');
  core.upAxisController.setMode('X');
  checkRawUntouched('setMode(X)');
  core.upAxisController.toggleFlip();
  checkRawUntouched('toggleFlip()');
  core.upAxisController.alignFaceAsFloor(new THREE.Vector3(0, 1, 1), new THREE.Vector3(0, 0, 2));
  checkRawUntouched('alignFaceAsFloor');
  core.upAxisController.resetFloorAlignment();
  checkRawUntouched('resetFloorAlignment');

  // Verify standalone createUpAxisController emits upAxisChanged
  const uc = createUpAxisController(store);
  let emitted = 0;
  store.on('upAxisChanged', () => { emitted++; });
  uc.setMode('Z');
  assert.equal(emitted, 1);
  assert.equal(uc.getEffectiveAxisId(), 'Z');

  core.dispose();
});

// =============================================================
// 6. cameraFraming: Z-up views, alignNormalToFace, and 5 Camera Bookmarks
// =============================================================
test('cameraFraming: Z-up standard views, alignNormalToFace, and 5 camera bookmarks save/recall', async () => {
  const THREE = await import('three');
  const { createCameraFraming } = await renderMod('cameraFraming.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const upCtrl = createUpAxisController(store);
  upCtrl.setMode('Z');

  let activeCam = new THREE.PerspectiveCamera(45, 1.25, 0.1, 5000);
  let perspCam = activeCam;
  let orthoCam = null;
  const ctrl = createCadOrbitController(activeCam, null);
  const modelGroup = new THREE.Group();
  modelGroup.add(new THREE.Mesh(new THREE.BoxGeometry(40, 30, 10), new THREE.MeshBasicMaterial()));

  const framing = createCameraFraming({
    getCamera: () => activeCam,
    setCamera: (c) => { activeCam = c; ctrl.object = c; },
    getPerspCamera: () => perspCam,
    setPerspCamera: (c) => { perspCam = c; },
    getOrthoCamera: () => orthoCam,
    setOrthoCamera: (c) => { orthoCam = c; },
    getControls: () => ctrl,
    getModelGroup: () => modelGroup,
    getUpAxisController: () => upCtrl,
    store
  });

  // Z-up Top view -> camera on +Z with screen-up +Y
  framing.setStandardView('top', { duration: 0 });
  assert.ok(activeCam.position.z > 20, 'Z-up top view sits on +Z');
  near(activeCam.up.y, 1, 1e-4);

  // Z-up Front view -> camera on -Y with screen-up +Z
  framing.setStandardView('front', { duration: 0 });
  assert.ok(activeCam.position.y < -20, 'Z-up front view sits on -Y');
  near(activeCam.up.z, 1, 1e-4);

  // alignNormalToFace along tilted normal AND along vertical normal parallel to up-axis
  const tilted = new THREE.Vector3(1, 0, 1).normalize();
  const alignRes = framing.alignNormalToFace(tilted, new THREE.Vector3(5, 5, 0), { duration: 0, distance: 100 });
  const viewVec = activeCam.position.clone().sub(ctrl.target).normalize();
  near(viewVec.distanceTo(tilted), 0, 1e-4);
  near(viewVec.dot(activeCam.up), 0, 1e-4);
  assert.ok(alignRes && alignRes.distance === 100);

  const parallelRes = framing.alignNormalToFace(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), { duration: 0, distance: 80 });
  near(activeCam.position.z, 80, 1e-3);
  near(activeCam.up.dot(parallelRes.normal), 0, 1e-4);

  // 5 Camera Bookmarks (including ortho/persp state & zoom preservation)
  framing.setProjectionMode('ortho');
  activeCam.position.set(12, -34, 56);
  ctrl.target.set(1, 2, 3);
  activeCam.up.set(0, 0, 1);
  activeCam.zoom = 2.25;
  activeCam.updateProjectionMatrix();
  const bm1 = framing.saveCameraBookmark(1, 'Flange Detail');
  assert.equal(bm1.slot, 1);
  assert.equal(bm1.isOrtho, true);

  framing.setProjectionMode('persp');
  activeCam.position.set(100, 100, 100);
  ctrl.target.set(0, 0, 0);
  framing.saveCameraBookmark(5, 'Overview');
  assert.equal(framing.getCameraBookmarks().length, 2);
  assert.equal(store.get('cameraBookmarks').length, 2);

  const recalled = framing.recallCameraBookmark(1, { duration: 0 });
  assert.equal(recalled.label, 'Flange Detail');
  assert.equal(activeCam.isOrthographicCamera, true);
  near(activeCam.position.x, 12, 1e-3);
  near(activeCam.position.y, -34, 1e-3);
  near(activeCam.position.z, 56, 1e-3);
  near(ctrl.target.y, 2, 1e-3);
  near(activeCam.zoom, 2.25, 1e-4);

  assert.equal(framing.saveCameraBookmark(6), null, 'slot outside 1..5 must be rejected');
  framing.clearCameraBookmarks();
  assert.equal(framing.getCameraBookmarks().length, 0);

  ctrl.dispose();
});

// =============================================================
// 7. viewCubeEngine: upAxisChanged basis sync, rollCamera, clickable triad tips
// =============================================================
test('viewCubeEngine: syncs basis on upAxisChanged, rolls 90 deg, and snaps camera on triad tip clicks', async () => {
  const THREE = await import('three');
  const { createViewCubeEngine } = await renderMod('viewCubeEngine.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const upCtrl = createUpAxisController(store);
  const cam = new THREE.PerspectiveCamera(45, 1.25, 0.1, 5000);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);
  const ctrl = createCadOrbitController(cam, null);

  const triadCanvas = createMockCanvasDom(70, 70);
  const rollCcwBtn = createMockCanvasDom(20, 20);
  const rollCwBtn = createMockCanvasDom(20, 20);

  const vc = createViewCubeEngine({
    store,
    getCamera: () => cam,
    getControls: () => ctrl,
    getUpAxisController: () => upCtrl
  });
  vc.init({ theme: 'dark', triadCanvas, rollCcwBtn, rollCwBtn });

  // Switch to Z-up and verify ViewCube TOP snaps to +Z and FRONT snaps to -Y
  upCtrl.setMode('Z');
  vc.rotateToOrientation('TOP');
  assert.ok(cam.position.z > 50, 'Z-up ViewCube TOP places camera at +Z');
  near(cam.up.y, 1, 1e-4);

  vc.rotateToOrientation('FRONT');
  assert.ok(cam.position.y < -50, 'Z-up ViewCube FRONT places camera at -Y');
  near(cam.up.z, 1, 1e-4);

  // 90-degree Roll via rollCamera & button clicks
  const upBeforeRoll = cam.up.clone();
  const nextUp = vc.rollCamera(Math.PI / 2, { duration: 0 });
  near(nextUp.dot(upBeforeRoll), 0, 1e-5);
  near(cam.up.dot(upBeforeRoll), 0, 1e-5);
  rollCcwBtn.dispatch('click', {});
  near(cam.up.dot(upBeforeRoll), -1, 1e-4); // 90 + 90 = 180 deg

  // Interactive #triad-canvas tip click -> snaps camera along clicked axis
  cam.position.set(100, 80, 100);
  cam.up.set(0, 0, 1);
  cam.lookAt(0, 0, 0);
  vc.update();
  const tips = vc.getTriadHitboxes();
  assert.equal(tips.length, 6, 'triad must expose all 6 (+X/-X/+Y/-Y/+Z/-Z) tip hitboxes');
  const posXTip = tips.find((t) => t.id === '+X');
  assert.ok(posXTip);
  triadCanvas.dispatch('click', { clientX: posXTip.x, clientY: posXTip.y });
  assert.ok(cam.position.x > 50 && Math.abs(cam.position.y) < 1e-2 && Math.abs(cam.position.z) < 1e-2,
    'clicking +X triad tip must snap camera along +X axis');

  vc.dispose();
  ctrl.dispose();
});

// =============================================================
// 8. rendererCore: v4.5 store defaults, grid/shadow/origin axes, luminance-aware setEdgeStyle
// =============================================================
test('rendererCore: exposes upAxisController/orbitController, toggles grid/shadow/originAxes, and luminance-aware setEdgeStyle', async () => {
  const THREE = await import('three');
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createCadStore, STANDARD_EVENTS } = await coreMod('cadStore.js');

  const store = createCadStore();
  assert.equal(STANDARD_EVENTS.upAxisChanged, 'upAxisChanged');
  assert.equal(store.get('upAxisMode'), 'auto');
  assert.equal(store.get('effectiveUpAxis'), 'Y');
  assert.equal(store.get('upAxisFlipped'), false);
  assert.equal(store.get('orbitMode'), 'free');
  assert.equal(store.get('gridVisible'), true);
  assert.equal(store.get('contactShadowVisible'), true);
  assert.equal(store.get('originAxesVisible'), false);
  assert.equal(store.get('viewCubeVisible'), true);
  assert.equal(store.get('triadVisible'), true);
  assert.equal(store.get('edgeStyle'), 'auto');
  assert.deepEqual(store.get('cameraBookmarks'), []);

  const mockRenderer = createMockRenderer(1000, 800);
  const core = createRendererCore({ store, renderer: mockRenderer, webview: null });
  core.initViewport(null, { renderer: mockRenderer });
  assert.ok(core.upAxisController, 'upAxisController exposed on rendererCore');
  assert.ok(core.orbitController, 'orbitController exposed on rendererCore');
  assert.equal(core.orbitController.mouseButtons.RIGHT, null);

  // Ingest one dark carbon body (#111317) and one light silver body (#dce4ee)
  const positions = new Float32Array([0, 0, 0, 20, 0, 0, 0, 20, 0, 0, 0, 10]);
  const indices = new Uint32Array([0, 1, 2, 0, 1, 3, 1, 2, 3, 2, 0, 3]);
  core.ingestTessellatedModel({
    format: 'STEP',
    fileName: 'contrast_test.step',
    meshes: [
      { name: 'DarkPart', position: positions, index: indices, color: [17, 19, 23] },
      { name: 'LightPart', position: positions, index: indices, color: [220, 228, 238] }
    ]
  });

  const bodies = core.getModelBodies();
  assert.equal(bodies.length, 2);

  // Auto edge style picks 0xdbeafe on dark body and 0x0f172a on light body
  core.setEdgeStyle('auto');
  assert.equal(bodies[0].edgesMat.color.getHex(), 0xdbeafe, 'dark body gets crisp light edges in auto mode');
  assert.equal(bodies[1].edgesMat.color.getHex(), 0x0f172a, 'light body gets crisp slate edges in auto mode');

  // Explicit light/dark/subtle edge styles + survive displayMode switch
  core.setEdgeStyle('light');
  assert.equal(bodies[1].edgesMat.color.getHex(), 0xdbeafe);
  core.displayModes.setDisplayMode('shaded_edges');
  assert.equal(bodies[1].edgesMat.color.getHex(), 0xdbeafe, 'edgeStyle survives displayModes.setDisplayMode');

  // Grid & contact shadow toggles + survive displayMode switch
  core.setGridVisible(false);
  assert.equal(core.getGridHelper().visible, false);
  core.setContactShadowVisible(false);
  assert.equal(core.getContactShadowMesh().visible, false);
  core.displayModes.setDisplayMode('shaded_edges');
  assert.equal(core.getGridHelper().visible, false, 'gridVisible=false survives setDisplayMode');
  assert.equal(core.getContactShadowMesh().visible, false, 'contactShadowVisible=false survives setDisplayMode');

  core.setGridVisible(true);
  assert.equal(core.getGridHelper().visible, true);

  // Origin axes triad toggle
  assert.equal(core.getOriginAxesGroup().visible, false);
  core.setOriginAxesVisible(true);
  assert.equal(core.getOriginAxesGroup().visible, true);
  assert.equal(core.getOriginAxesGroup().children.length, 3, 'origin triad has X/Y/Z axes');

  core.dispose();
});

// =============================================================
// 9. v4.6.6 Two-Layer Precision Touchpad Navigation (Layer 1 & Layer 2)
// =============================================================
test('CadOrbitController v4.6.6: Layer 1 Alt/Shift+Left-Drag rotate & ctrlKey pinch, Layer 2 trackpad 2-finger orbit/pan', async () => {
  const THREE = await import('three');
  const { createCadOrbitController } = await renderMod('cadOrbitController.js');

  const cam = new THREE.PerspectiveCamera(45, 1000 / 800, 0.1, 5000);
  cam.position.set(0, 0, 100);
  cam.lookAt(0, 0, 0);
  const dom = createMockCanvasDom(1000, 800);
  const ctrl = createCadOrbitController(cam, dom);
  ctrl.enableDamping = false;

  assert.equal(ctrl.getInputMode(), 'mouse');

  // Alt+Left-Drag rotates in default 'mouse' mode
  const quat0 = cam.quaternion.clone();
  const target0 = ctrl.target.clone();
  dom.dispatch('pointerdown', { button: 0, pointerId: 1, altKey: true, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 0, pointerId: 1, altKey: true, clientX: 620, clientY: 360 });
  dom.dispatch('pointerup', { button: 0, pointerId: 1, altKey: true, clientX: 620, clientY: 360 });
  assert.ok(Math.abs(cam.quaternion.dot(quat0)) < 0.99, 'Alt+Left-Drag must rotate in mouse mode');
  near(ctrl.target.distanceTo(target0), 0, 1e-6);

  // Shift+Left-Drag rotates in default 'mouse' mode
  const quat1 = cam.quaternion.clone();
  dom.dispatch('pointerdown', { button: 0, pointerId: 2, shiftKey: true, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 0, pointerId: 2, shiftKey: true, clientX: 400, clientY: 450 });
  dom.dispatch('pointerup', { button: 0, pointerId: 2, shiftKey: true, clientX: 400, clientY: 450 });
  assert.ok(Math.abs(cam.quaternion.dot(quat1)) < 0.99, 'Shift+Left-Drag must rotate in mouse mode');
  near(ctrl.target.distanceTo(target0), 0, 1e-6);

  // Plain Left-Drag still pans and Right-Click still does nothing
  const posBeforePan = cam.position.clone();
  dom.dispatch('pointerdown', { button: 0, pointerId: 3, clientX: 500, clientY: 400 });
  dom.dispatch('pointermove', { button: 0, pointerId: 3, clientX: 560, clientY: 400 });
  dom.dispatch('pointerup', { button: 0, pointerId: 3, clientX: 560, clientY: 400 });
  assert.ok(ctrl.target.distanceTo(target0) > 0.5, 'plain Left-Drag still pans');
  assert.ok(cam.position.distanceTo(posBeforePan) > 0.5);

  const capturesBeforeRight = dom.getCaptureStats().captureCalls;
  dom.dispatch('pointerdown', { button: 2, pointerId: 4, altKey: true, clientX: 500, clientY: 400 });
  assert.equal(dom.getCaptureStats().captureCalls, capturesBeforeRight, 'Right-Click never captures pointer');

  // ctrlKey pinch wheel zooms in BOTH 'mouse' and 'trackpad' modes
  const distMouse0 = cam.position.distanceTo(ctrl.target);
  const pinchMouseRes = dom.dispatch('wheel', { ctrlKey: true, deltaY: -20, clientX: 500, clientY: 400 });
  assert.equal(pinchMouseRes.prevented, true);
  assert.ok(cam.position.distanceTo(ctrl.target) < distMouse0, 'ctrlKey pinch zooms in mouse mode');

  // Switch to trackpad mode and verify event dispatch
  let lastModeEvent = null;
  ctrl.addEventListener('inputModeChanged', (ev) => { lastModeEvent = ev.mode; });
  assert.equal(ctrl.setInputMode('trackpad'), 'trackpad');
  assert.equal(ctrl.getInputMode(), 'trackpad');
  assert.equal(lastModeEvent, 'trackpad');

  // ctrlKey pinch still zooms in trackpad mode
  const distTpPinch0 = cam.position.distanceTo(ctrl.target);
  const pinchTpRes = dom.dispatch('wheel', { ctrlKey: true, deltaY: -25, clientX: 500, clientY: 400 });
  assert.equal(pinchTpRes.prevented, true);
  assert.ok(cam.position.distanceTo(ctrl.target) < distTpPinch0, 'ctrlKey pinch zooms in trackpad mode');

  // 2-finger wheel slide orbits without zooming
  const distOrbit0 = cam.position.distanceTo(ctrl.target);
  const quatOrbit0 = cam.quaternion.clone();
  dom.dispatch('wheel', { deltaX: 80, deltaY: 40, ctrlKey: false, shiftKey: false, clientX: 500, clientY: 400 });
  near(cam.position.distanceTo(ctrl.target), distOrbit0, 1e-4);
  assert.ok(Math.abs(cam.quaternion.dot(quatOrbit0)) < 0.999, '2-finger trackpad wheel orbits camera');

  // Shift + 2-finger wheel pans without zooming
  const targetPan0 = ctrl.target.clone();
  const distPan0 = cam.position.distanceTo(ctrl.target);
  dom.dispatch('wheel', { deltaX: 60, deltaY: -30, ctrlKey: false, shiftKey: true, clientX: 500, clientY: 400 });
  near(cam.position.distanceTo(ctrl.target), distPan0, 1e-4);
  assert.ok(ctrl.target.distanceTo(targetPan0) > 0.5, 'Shift+2-finger trackpad wheel pans camera');

  // Switching back to mouse restores standard wheel zoom
  assert.equal(ctrl.setInputMode('mouse'), 'mouse');
  assert.equal(lastModeEvent, 'mouse');
  const distBack0 = cam.position.distanceTo(ctrl.target);
  dom.dispatch('wheel', { deltaY: -120, ctrlKey: false, clientX: 500, clientY: 400 });
  assert.ok(cam.position.distanceTo(ctrl.target) < distBack0, 'mouse mode restores wheel zoom');

  ctrl.dispose();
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
  console.log(`\nv4.5 Navigation & Up-Axis Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
