/**
 * QuickLook CAD Studio v4 - Wave 2A Render Core Test Suite
 * Run: node tests/test_v4_render_core.js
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
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `expected ${a} ≈ ${b}`);

function createMockRenderer(isWebGL2 = true, maxSamples = 4) {
  const renderedPasses = [];
  let currentTarget = null;
  const clippingPlanes = [];
  return {
    capabilities: { isWebGL2, maxSamples },
    clippingPlanes,
    outputColorSpace: 'srgb',
    toneMapping: 0,
    toneMappingExposure: 1.0,
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false },
    xr: { enabled: false },
    state: { buffers: { depth: { setMask() {} } }, viewport() {} },
    renderLists: { dispose() {} },
    _pixelRatio: 1,
    _width: 1280,
    _height: 800,
    getPixelRatio() { return this._pixelRatio; },
    setPixelRatio(r) { this._pixelRatio = r; },
    getSize(out) { out.set(this._width, this._height); return out; },
    setSize(w, h) { this._width = w; this._height = h; },
    getRenderTarget() { return currentTarget; },
    setRenderTarget(t) { currentTarget = t; },
    clear() {},
    render(scene, camera) {
      renderedPasses.push({ scene, camera, target: currentTarget, clipCount: this.clippingPlanes.length });
    },
    dispose() {},
    _passes: renderedPasses
  };
}

function createCubeMesh(THREE, size = 10, pos = [0, 0, 0]) {
  const geom = new THREE.BoxGeometry(size, size, size);
  const mat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.updateMatrixWorld(true);
  const edgesMat = new THREE.LineBasicMaterial({ color: 0x0f172a });
  const edgeMesh = new THREE.LineSegments(new THREE.EdgesGeometry(geom), edgesMat);
  mesh.add(edgeMesh);
  return { mesh, material: mat, edgeMesh, edgesMat };
}

// =============================================================
// 1. displayModes: hex color handling + all 6 modes + edges sync
// =============================================================
test('displayModes: hex string colors never turn black (uses new THREE.Color(hex))', async () => {
  const THREE = await import('three');
  const { resolveThreeColor, applyBodyColor, createDisplayModes } = await renderMod('displayModes.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const cOrange = resolveThreeColor('#f97316');
  assert.ok(cOrange.r > 0.5, `orange red channel should be non-zero, got ${cOrange.r}`);
  assert.ok(cOrange.g > 0.05, `orange green channel should be non-zero, got ${cOrange.g}`);

  const cBlue = resolveThreeColor('#38bdf8');
  assert.ok(cBlue.b > 0.5, `blue channel should be non-zero, got ${cBlue.b}`);

  const store = createCadStore();
  const cube = createCubeMesh(THREE, 20);
  const body = { id: 0, name: 'Part1', ...cube, isGhosted: false, customColor: null };

  applyBodyColor(body, '#f97316');
  assert.ok(body.material.color.r > 0.5, 'custom hex string color must not produce black mesh');

  const dm = createDisplayModes({
    store,
    getModelBodies: () => [body]
  });

  assert.equal(dm.setDisplayMode('wireframe'), 'wireframe');
  assert.equal(body.material.wireframe, true);
  assert.equal(body.edgeMesh.visible, false);

  assert.equal(dm.setDisplayMode('hlr'), 'hlr');
  assert.equal(body.mesh.material.userData.isHlrDisplayMaterial, true);
  assert.equal(body.edgeMesh.visible, true);

  assert.equal(dm.setDisplayMode('matcap'), 'matcap');
  assert.equal(body.mesh.material.userData.isMatcapDisplayShader, true);

  assert.equal(dm.setDisplayMode('zebra'), 'zebra');
  assert.equal(body.mesh.material.userData.isZebraDisplayShader, true);

  assert.equal(dm.setDisplayMode('shaded'), 'shaded');
  assert.equal(body.mesh.material, body.material);
  assert.equal(body.edgeMesh.visible, false);
  assert.ok(body.material.color.r > 0.5, 'custom hex color preserved after mode roundtrip');

  assert.equal(dm.setDisplayMode('shaded_edges'), 'shaded_edges');
  assert.equal(body.edgeMesh.visible, true);
  dm.dispose();
});

// =============================================================
// 2. materialsEngine: multi-unit cm/m/in/ft & density math + triplanar normalMatrix
// =============================================================
test('materialsEngine: cm/m stay metric and zero 27.6x mass under-reporting across units', async () => {
  const { computePhysicalProperties, formatWeightValue, formatDensityValue } = await renderMod('materialsEngine.js');

  // 100 cm^3 = 100,000 mm^3 of Aluminum 6061 (2.70 g/cm^3) -> exact mass = 270.0 g = 0.270 kg
  const volMm3 = 100000;
  const densityAl = 2.70;

  for (const metricUnit of ['mm', 'cm', 'm']) {
    const props = computePhysicalProperties({
      volumeMm3: volMm3,
      areaMm2: 10000,
      bboxMm: { x: 100, y: 100, z: 10 },
      densityGPerCm3: densityAl,
      infillPercent: 100,
      unit: metricUnit
    });
    near(props.massGrams, 270.0, 1e-6);
    assert.equal(props.system, 'metric', `${metricUnit} must remain metric, never fall back to imperial`);
    assert.equal(props.formatted.mass, '270.00 g', `${metricUnit} mass formatting`);
    assert.equal(props.formatted.density, '2.700 g/cm³', `${metricUnit} density formatting`);
    assert.equal(formatWeightValue(270, metricUnit), '270.00 g');
    assert.equal(formatDensityValue(2.70, metricUnit), '2.700 g/cm³');
  }

  // Imperial units (in, ft): canonical massGrams stays 270.0 g (~9.524 oz), NOT 27.6x smaller!
  for (const impUnit of ['in', 'ft']) {
    const props = computePhysicalProperties({
      volumeMm3: volMm3,
      areaMm2: 10000,
      bboxMm: { x: 25.4, y: 50.8, z: 76.2 },
      densityGPerCm3: densityAl,
      infillPercent: 100,
      unit: impUnit
    });
    near(props.massGrams, 270.0, 1e-6);
    assert.equal(props.system, 'imperial');
    assert.ok(props.formatted.mass.endsWith(' oz'), `270 g should format as oz in ${impUnit}: ${props.formatted.mass}`);
    const ozVal = parseFloat(props.formatted.mass);
    near(ozVal, 270 / 28.349523125, 1e-2);
    assert.ok(props.formatted.density.endsWith(' lb/in³'));
  }

  // Heavy part: 1000 cm^3 of Steel (7.85 g/cm^3) = 7850 g = 7.850 kg (~17.306 lb)
  const steelMetric = computePhysicalProperties({ volumeMm3: 1_000_000, densityGPerCm3: 7.85, unit: 'm' });
  assert.equal(steelMetric.formatted.mass, '7.850 kg');
  const steelImp = computePhysicalProperties({ volumeMm3: 1_000_000, densityGPerCm3: 7.85, unit: 'in' });
  assert.ok(steelImp.formatted.mass.endsWith(' lb'));
  near(parseFloat(steelImp.formatted.mass), 7850 / 453.59237, 1e-2);
});

test('materialsEngine: triplanar normal perturbation transforms via normalMatrix & scales by modelRadius', async () => {
  const THREE = await import('three');
  const { attachTriplanarMicroSurface, computeTriplanarScale, disposeTriplanarMicroSurfaceCache } = await renderMod('materialsEngine.js');

  const smallScale = computeTriplanarScale('brushed_metal', 10);
  const largeScale = computeTriplanarScale('brushed_metal', 500);
  assert.ok(smallScale > largeScale * 40, 'uTriScale must scale inversely with model bounding radius');

  const mat = new THREE.MeshStandardMaterial();
  const ok = attachTriplanarMicroSurface(mat, 'brushed_metal', { modelRadius: 200 });
  assert.equal(ok, true);
  near(mat.userData.triplanarParams.scale, computeTriplanarScale('brushed_metal', 200));

  const mockShader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>',
    fragmentShader: '#include <common>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>'
  };
  mat.onBeforeCompile(mockShader, /** @type {any} */ (null));
  assert.ok(mockShader.vertexShader.includes('vTriNormalMatrix = normalMatrix'), 'vertex shader must pass normalMatrix');
  assert.ok(mockShader.fragmentShader.includes('vTriNormalMatrix * objPerturb'), 'fragment shader must transform perturbation into view space');
  near(mockShader.uniforms.uTriScale.value, computeTriplanarScale('brushed_metal', 200));

  disposeTriplanarMicroSurfaceCache();
});

// =============================================================
// 3. sectionEngine: bitmasks 0x0F/0xF0, tilted slideDir drag, inactive dual toggle, Studio Light
// =============================================================
test('sectionEngine: primary 0x0F / secondary 0xF0 stencil bitmasks & inactive toggleDualSectionPlane(true)', async () => {
  const THREE = await import('three');
  const { createSectionEngine, STENCIL_MASK_PRIMARY, STENCIL_MASK_SECONDARY } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.equal(STENCIL_MASK_PRIMARY, 0x0F);
  assert.equal(STENCIL_MASK_SECONDARY, 0xF0);

  const store = createCadStore();
  const cube = createCubeMesh(THREE, 100);
  const body = { id: 0, name: 'Block', ...cube, isGhosted: false };
  const modelGroup = new THREE.Group();
  modelGroup.add(cube.mesh);

  const sec = createSectionEngine({
    store,
    getModelGroup: () => modelGroup,
    getModelBodies: () => [body]
  });
  sec.setSectionBox(new THREE.Box3().setFromObject(modelGroup));

  // Initially inactive
  assert.equal(sec.getActiveSectionPlanes().length, 0);

  // Calling toggleDualSectionPlane(true) while section mode is inactive MUST activate section mode with 2 planes!
  const state = sec.toggleDualSectionPlane(true, 'y');
  assert.equal(state.isSectionActive, true);
  assert.equal(state.dual, true);
  assert.equal(sec.getActiveSectionPlanes().length, 2);

  // Verify distinct 4-bit hardware bitmasks on primary (0x0F) & secondary (0xF0) stencil passes and caps
  const stencilChildren = sec.getStencilGroup().children;
  const primaryPasses = stencilChildren.filter((c) => c.userData?.stencilPlaneIndex === 0);
  const secondaryPasses = stencilChildren.filter((c) => c.userData?.stencilPlaneIndex === 1);
  assert.ok(primaryPasses.length >= 2, 'primary stencil back/front passes present');
  assert.ok(secondaryPasses.length >= 2, 'secondary stencil back/front passes present');

  for (const p of primaryPasses) {
    assert.equal(p.material.stencilWriteMask, 0x0F);
    assert.equal(p.material.stencilFuncMask, 0x0F);
  }
  for (const s of secondaryPasses) {
    assert.equal(s.material.stencilWriteMask, 0xF0);
    assert.equal(s.material.stencilFuncMask, 0xF0);
  }

  const { primaryCapMesh, secondaryCapMesh } = sec.getCapMeshes();
  assert.equal(primaryCapMesh.material.stencilWriteMask, 0x0F);
  assert.equal(primaryCapMesh.material.stencilFuncMask, 0x0F);
  assert.equal(secondaryCapMesh.material.stencilWriteMask, 0xF0);
  assert.equal(secondaryCapMesh.material.stencilFuncMask, 0xF0);

  // Verify setSecondaryOffset & flipSecondaryPlane
  sec.setSecondaryOffset(0.25);
  assert.equal(sec.getState().secondarySectionRatio, 0.25);
  const flipped = sec.flipSecondaryPlane();
  assert.equal(flipped, true);
  assert.equal(sec.getPlanes().secondaryPlane.normal.y, 1);

  // Verify Studio Light contrast tuning via themeChanged
  store.set('theme', 'light');
  const lightGlassOpacity = sec.getHelperMeshes().primaryHelperMesh.material.uniforms.uOpacity.value;
  assert.ok(lightGlassOpacity > 0.06, `Studio Light glass opacity should be tuned higher for contrast, got ${lightGlassOpacity}`);

  sec.dispose();
});

test('sectionEngine: tilted gizmo ray drag projects along slideDir', async () => {
  const THREE = await import('three');
  const { createSectionEngine } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 1000);
  camera.position.set(0, 0, 200);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);

  const sec = createSectionEngine({ store, getCamera: () => camera });
  sec.setSectionBox(new THREE.Box3(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50)));
  sec.toggleSectionView(true);
  sec.setSectionAxis('x');
  sec.setSectionTilt(45);

  const slideDir = sec.getPlanes().primaryPlane.normal.clone().normalize();
  // Ray aimed strictly along +Y (zero X change!) should still move ratio when tilted 45 deg around Z
  const raycaster = new THREE.Raycaster();
  const targetPt = new THREE.Vector3(0, 35, 0);
  raycaster.ray.origin.set(0, 35, 200);
  raycaster.ray.direction.copy(targetPt).sub(raycaster.ray.origin).normalize();

  const beforeRatio = sec.getState().sectionRatio;
  const result = sec.dragSectionGizmoWithRay(raycaster);
  assert.ok(result, 'drag should intersect dragPlane');
  assert.ok(Math.abs(result.ratio - beforeRatio) > 0.05, 'pure Y ray move must shift tilted X section plane along slideDir');
  assert.ok(result.slideDir.distanceTo(slideDir) < 1e-5);
  sec.dispose();
});

// =============================================================
// 4. explodedView: initial homePosition preservation + axial modes + explodeChanged
// =============================================================
test('explodedView: preserves non-origin initial mesh.position & supports radial/axial modes', async () => {
  const THREE = await import('three');
  const { createExplodedView } = await renderMod('explodedView.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const b0 = { id: 0, name: 'Base', ...createCubeMesh(THREE, 40, [10, 20, 30]), data: { volumeMm3: 64000 } };
  const b1 = { id: 1, name: 'Cover', ...createCubeMesh(THREE, 10, [50, 25, 35]), data: { volumeMm3: 1000 } };
  const bodies = [b0, b1];

  const events = [];
  store.on('explodeChanged', (e) => events.push(e));

  const exp = createExplodedView({ store, getModelBodies: () => bodies });
  exp.initExplodeVectors();

  // Anchor (b0) stays at (10, 20, 30), NOT reset to (0, 0, 0)!
  near(b0.mesh.position.x, 10);
  near(b0.mesh.position.y, 20);
  near(b0.mesh.position.z, 30);

  exp.setExplodeMode('axial_y');
  exp.setExplodeProgress(100, false);

  // b1 moves ONLY along Y relative to its homePosition (50, 25, 35)
  near(b1.mesh.position.x, 50);
  assert.ok(Math.abs(b1.mesh.position.y - 25) > 5, 'axial_y must displace along Y');
  near(b1.mesh.position.z, 35);

  // Returning to 0% restores exact original homePosition (50, 25, 35)
  exp.setExplodeProgress(0, false);
  near(b1.mesh.position.x, 50);
  near(b1.mesh.position.y, 25);
  near(b1.mesh.position.z, 35);

  assert.ok(events.some((e) => e.percent === 100 && e.mode === 'axial_y'), 'explodeChanged emits { percent, mode }');
});

// =============================================================
// 5. cameraFraming: setViewOffset, unobstructed distance, standard views & projection
// =============================================================
test('cameraFraming: setActiveViewportInset uses setViewOffset & toolbar actions work', async () => {
  const THREE = await import('three');
  const { createCameraFraming, computeSafeCameraDistance } = await renderMod('cameraFraming.js');

  let activeCam = new THREE.PerspectiveCamera(45, 1280 / 800, 0.1, 50000);
  let perspCam = activeCam;
  let orthoCam = null;
  const controls = {
    object: activeCam,
    target: new THREE.Vector3(),
    enableDamping: true,
    autoRotate: false,
    autoRotateSpeed: 2,
    update() {}
  };
  const modelGroup = new THREE.Group();
  modelGroup.add(createCubeMesh(THREE, 50).mesh);

  const framing = createCameraFraming({
    getCamera: () => activeCam,
    setCamera: (c) => { activeCam = c; },
    getPerspCamera: () => perspCam,
    setPerspCamera: (c) => { perspCam = c; },
    getOrthoCamera: () => orthoCam,
    setOrthoCamera: (c) => { orthoCam = c; },
    getControls: () => controls,
    getModelGroup: () => modelGroup
  });

  framing.setActiveViewportInset(360, true, { width: 1280, height: 800 });
  assert.equal(activeCam.view.enabled, true);
  assert.equal(activeCam.view.offsetX, 180);

  const box = new THREE.Box3().setFromObject(modelGroup);
  const distNoDrawer = computeSafeCameraDistance(box, 1.25, { camera: activeCam, insetPx: 0, width: 1280, height: 800 });
  const distWithDrawer = computeSafeCameraDistance(box, 1.25, { camera: activeCam, insetPx: 360, width: 1280, height: 800 });
  assert.ok(distWithDrawer >= distNoDrawer, 'drawer inset should never shrink safe camera distance');

  assert.equal(framing.setProjectionMode('ortho'), 'ortho');
  assert.equal(activeCam.isOrthographicCamera, true);
  assert.equal(activeCam.view.enabled, true, 'viewOffset preserved across ortho switch');

  assert.equal(framing.setProjectionMode('persp'), 'persp');
  assert.equal(activeCam.isPerspectiveCamera, true);

  framing.setStandardView('top', { duration: 0 });
  assert.ok(activeCam.position.y > controls.target.y, 'top view places camera above target');

  framing.setAutoRotate(true);
  assert.equal(controls.autoRotate, true);

  framing.setActiveViewportInset(0, true, { width: 1280, height: 800 });
  assert.equal(activeCam.view.enabled, false);
});

// =============================================================
// 6. ssaoPipeline: MSAA HalfFloat FBO (no depthTexture), shaders, bypass & offscreen hook
// =============================================================
test('ssaoPipeline: WebGL2 4x MSAA HalfFloat FBO without depthTexture + AgX shader chunks + bypass', async () => {
  const THREE = await import('three');
  const {
    createSsaoPipeline,
    SSAO_OCCLUSION_FRAGMENT_SHADER,
    SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER,
    shouldBypassSsaoForDisplayMode
  } = await renderMod('ssaoPipeline.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('dFdx'), 'normal reconstruction uses dFdx');
  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('dFdy'), 'normal reconstruction uses dFdy');
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('#include <tonemapping_fragment>'), 'composite includes AgX tonemapping');
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('#include <colorspace_fragment>'), 'composite includes sRGB colorspace');
  assert.equal(shouldBypassSsaoForDisplayMode('wireframe'), true);
  assert.equal(shouldBypassSsaoForDisplayMode('hlr'), true);
  assert.equal(shouldBypassSsaoForDisplayMode('shaded_edges'), false);

  const store = createCadStore();
  const ssao = createSsaoPipeline({ store });
  const mockRenderer = createMockRenderer(true, 4);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000);

  ssao.setEnabled(true);
  const usedSsao = ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, camera, { displayMode: 'shaded_edges' });
  assert.equal(usedSsao, true);

  const { msaaColorTarget, depthPrepassTarget } = ssao.getTargets();
  assert.equal(msaaColorTarget.samples, 4, '4x MSAA on color FBO');
  assert.equal(msaaColorTarget.texture.type, THREE.HalfFloatType, 'HalfFloatType on color FBO');
  assert.equal(msaaColorTarget.stencilBuffer, true, 'stencilBuffer enabled');
  assert.equal(msaaColorTarget.depthTexture, null, 'MSAA FBO must NOT attach depthTexture (ANGLE D3D11 safety)');
  assert.ok(depthPrepassTarget.depthTexture instanceof THREE.DepthTexture, '1x non-MSAA depth prepass has DepthTexture');
  assert.equal(depthPrepassTarget.samples, 0);

  // Wireframe bypasses SSAO automatically
  const bypassed = ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, camera, { displayMode: 'wireframe' });
  assert.equal(bypassed, false);

  // Offscreen Capture Studio hook
  const captureTarget = new THREE.WebGLRenderTarget(640, 480);
  const offscreenOk = ssao.renderOffscreen(/** @type {any} */ (mockRenderer), scene, camera, captureTarget, {
    width: 640,
    height: 480,
    displayMode: 'shaded_edges'
  });
  assert.equal(offscreenOk, true);
  captureTarget.dispose();
  ssao.dispose();
});

// =============================================================
// 7. reflector & realViewEngine: zero clippingPlanes mutation, world-space fade, explode sync
// =============================================================
test('reflector & realViewEngine: zero ortho clippingPlanes mutation, world-space fade, explode floor sync', async () => {
  const THREE = await import('three');
  const { Reflector, ReflectorShader } = await renderMod('reflector.js');
  const { createRealViewEngine } = await renderMod('realViewEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.ok(!ReflectorShader.fragmentShader.includes('projUv.y'), 'vertical fade must NEVER use screen-space projUv.y');
  assert.ok(ReflectorShader.fragmentShader.includes('uFloorNormal'), 'vertical fade uses world-space height above floor');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const modelGroup = new THREE.Group();
  const cube = createCubeMesh(THREE, 20, [0, 10, 0]);
  modelGroup.add(cube.mesh);
  scene.add(modelGroup);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  scene.add(keyLight);
  scene.add(keyLight.target);

  const sceneEvents = [];
  store.on('realViewSceneChanged', (p) => sceneEvents.push(p));

  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getLights: () => ({ ambientLight: null, keyLight, fillLight: null, rimLight: null })
  });

  rv.toggleRealViewMode(true);
  const { realViewReflector } = rv.getFloorObjects();
  assert.ok(realViewReflector instanceof Reflector);

  // Ortho onBeforeRender must NOT mutate renderer.clippingPlanes length!
  const orthoCam = new THREE.OrthographicCamera(-50, 50, 50, -50, -500, 500);
  orthoCam.position.set(40, 40, 40);
  orthoCam.lookAt(0, 10, 0);
  orthoCam.updateMatrixWorld(true);
  realViewReflector.updateMatrixWorld(true);

  const clipRefBefore = mockRenderer.clippingPlanes;
  realViewReflector.onBeforeRender(/** @type {any} */ (mockRenderer), scene, orthoCam);
  assert.equal(mockRenderer.clippingPlanes, clipRefBefore);
  assert.equal(mockRenderer.clippingPlanes.length, 0);

  // Exploded View repositions floor & expands shadow frustum WITHOUT reallocating geometry
  const geomBefore = realViewReflector.geometry;
  const shadowRightBefore = keyLight.shadow.camera.right;
  cube.mesh.position.set(0, -40, 0);
  cube.mesh.scale.set(3, 3, 3);
  cube.mesh.updateMatrixWorld(true);
  store.emit('explodeChanged', { percent: 100, mode: 'radial' });

  assert.equal(realViewReflector.geometry, geomBefore, 'explode sync must not reallocate reflector geometry');
  assert.ok(keyLight.shadow.camera.right > shadowRightBefore, 'shadow frustum must expand on explode');

  // Theme switch preserves RealView gradient (scene.background remains a Texture, not a flat Color)
  store.set('theme', 'light');
  assert.equal(scene.background.isTexture, true, 'RealView gradient backdrop preserved on theme switch');

  // Standardized { presetId } event payload
  rv.setRealViewScene('showroom');
  assert.equal(sceneEvents[sceneEvents.length - 1].presetId, 'showroom');

  rv.dispose();
});

// =============================================================
// 8. viewCubeEngine: dynamic Dark & Light theme switching
// =============================================================
test('viewCubeEngine: rebuilds face textures dynamically on themeChanged', async () => {
  const { createViewCubeEngine, VIEWCUBE_THEME_PALETTES } = await renderMod('viewCubeEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const vc = createViewCubeEngine({ store });
  vc.init({ theme: 'dark' });

  assert.equal(vc.getTheme(), 'dark');
  assert.equal(vc.getFaceTextures().normal[0].userData.fillColor, VIEWCUBE_THEME_PALETTES.dark.normal);

  store.set('theme', 'light');
  assert.equal(vc.getTheme(), 'light');
  assert.equal(vc.getFaceTextures().normal[0].userData.fillColor, VIEWCUBE_THEME_PALETTES.light.normal);
  assert.equal(vc.getFaceTextures().normal[0].userData.textColor, VIEWCUBE_THEME_PALETTES.light.text);

  vc.dispose();
});

// =============================================================
// 9. rendererCore: globals, BVH, unified IPC + requestId, cache BEFORE strip, drawer before autoFit
// =============================================================
test('rendererCore: ColorManagement, BVH raycast, unified IPC requestId echo & raw attribute preservation before cache', async () => {
  const THREE = await import('three');
  const { acceleratedRaycast } = await import('three-mesh-bvh');
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.equal(THREE.ColorManagement.enabled, true);
  assert.equal(THREE.Mesh.prototype.raycast, acceleratedRaycast);

  const store = createCadStore();
  const sentMessages = [];
  const listeners = [];
  const mockWebview = {
    postMessage(m) { sentMessages.push(m); },
    addEventListener(ev, fn) { if (ev === 'message') listeners.push(fn); },
    removeEventListener(ev, fn) {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    }
  };

  let drawerOpenOrder = [];
  const fileSavedEvents = [];
  const core = createRendererCore({
    store,
    webview: mockWebview,
    onMultiBodyDrawerOpen: () => {
      drawerOpenOrder.push('drawer_open');
      return 360;
    },
    onFileSaved: (info) => {
      fileSavedEvents.push(info);
    }
  });

  // Calling attachIpcRouter twice registers ONLY ONE listener
  core.attachIpcRouter();
  core.attachIpcRouter();
  assert.equal(listeners.length, 1, 'must never register duplicate chrome.webview listeners');

  // Test FILE_SAVED inbound IPC routing
  listeners[0]({ data: { type: 'FILE_SAVED', requestId: 'save-7', fileName: 'housing_A4.dxf', format: 'dxf' } });
  assert.equal(fileSavedEvents.length, 1);
  assert.equal(fileSavedEvents[0].fileName, 'housing_A4.dxf');
  assert.equal(fileSavedEvents[0].format, 'dxf');
  assert.equal(fileSavedEvents[0].requestId, 'save-7');

  // Test SET_THEME & LOAD_URL requestId correlation
  listeners[0]({ data: { type: 'SET_THEME', payload: { theme: 'light' } } });
  assert.equal(store.get('theme'), 'light');

  listeners[0]({ data: { type: 'LOAD_URL', requestId: 'req-42', payload: { url: 'https://cad.local/part.stl', fileName: 'part.stl' } } });
  assert.equal(core.getActiveRequestId(), 'req-42');

  // Inject modelCacheAdapter and verify intact { normal, vertexColors } are saved BEFORE stripping!
  const cachedWrites = [];
  core.setModelCacheAdapter({
    generateCacheKey: (name) => `key_${name}`,
    saveModel: (key, payload, meta) => {
      cachedWrites.push({ key, payload, meta });
    }
  });

  const rawNormal = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const rawVertexColors = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const meshInput = {
    name: 'PartA',
    position: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    normal: rawNormal,
    vertexColors: rawVertexColors,
    areaMm2: 50,
    volumeMm3: 100
  };

  core.ingestTessellatedModel({
    format: 'STL',
    fileName: 'part.stl',
    meshes: [meshInput],
    elapsedMs: 15
  });

  // Cache MUST have received intact Float32Array normals & vertexColors!
  assert.equal(cachedWrites.length, 1);
  assert.equal(cachedWrites[0].key, 'key_part.stl');
  assert.ok(cachedWrites[0].payload.meshes[0].normal instanceof Float32Array, 'cached normal must be intact');
  assert.equal(cachedWrites[0].payload.meshes[0].normal.length, 9);
  assert.ok(cachedWrites[0].payload.meshes[0].vertexColors instanceof Float32Array, 'cached vertexColors must be intact');
  assert.equal(cachedWrites[0].payload.meshes[0].vertexColors.length, 9);

  // Raw references on meshInput are stripped AFTER cache save
  assert.equal(meshInput.normal, null);
  assert.equal(meshInput.vertexColors, null);

  // MODEL_READY must echo requestId === 'req-42'
  const readyMsg = sentMessages.find((m) => m.type === 'MODEL_READY');
  assert.ok(readyMsg, 'MODEL_READY must be posted');
  assert.equal(readyMsg.requestId, 'req-42');

  // LOAD_ERROR must echo requestId === 'req-42'
  core.emitLoadError('Corrupt file');
  const errMsg = sentMessages.find((m) => m.type === 'LOAD_ERROR');
  assert.ok(errMsg);
  assert.equal(errMsg.requestId, 'req-42');

  // RESET_SCENE clears model & activeRequestId
  listeners[0]({ data: { type: 'RESET_SCENE' } });
  assert.equal(core.getActiveRequestId(), null);
  assert.equal(core.getModelBodies().length, 0);

  core.dispose();
});

// =============================================================
// 10. rendererCore: per-face brepFaces -> geometry.attributes.color + intact edgeIndices + mouseButtons
// =============================================================
test('rendererCore: per-face brepFaces paints 3 distinct colors without bleeding & preserves edgeIndices', async () => {
  const THREE = await import('three');
  const { createRendererCore, applyCadMouseNavigation } = await renderMod('rendererCore.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const core = createRendererCore({ store, webview: null });

  // Indexed mesh with 4 shared vertices forming 3 triangles (shared vertex 0 across all 3 faces)
  const positions = new Float32Array([
    0, 0, 0,   // v0
    10, 0, 0,  // v1
    0, 10, 0,  // v2
    0, 0, 10,  // v3
    10, 10, 0  // v4
  ]);
  const indices = new Uint32Array([
    0, 1, 2, // tri 0 -> Red
    0, 2, 3, // tri 1 -> Green
    0, 1, 4  // tri 2 -> Blue
  ]);
  const edgeIndices = new Uint32Array([0, 1, 1, 4, 0, 3]);

  const res = core.ingestTessellatedModel({
    format: 'STEP',
    fileName: 'colored_part.step',
    meshes: [{
      name: 'MultiColorPart',
      position: positions,
      index: indices,
      edgeIndices,
      opacity: 0.7,
      brepFaces: [
        { first: 0, last: 0, color: [1, 0, 0] },
        { triangles: [1], color: [0, 1, 0] },
        { first: 2, last: 2, color: [0, 0, 1] }
      ]
    }]
  });

  assert.equal(res.bodies.length, 1);
  const body = res.bodies[0];
  const geom = body.mesh.geometry;
  assert.equal(geom.index, null, 'indexed mesh with per-face colors must be converted to non-indexed');
  assert.ok(geom.attributes.color, 'geometry.attributes.color must be populated');
  assert.equal(geom.attributes.color.count, 9, '3 triangles * 3 vertices = 9 color entries');
  assert.equal(body.material.vertexColors, true);
  assert.equal(body.material.transparent, true);
  near(body.material.opacity, 0.7);
  assert.equal(body.material.depthWrite, false);

  const col = geom.attributes.color;
  // Tri 0 (vertices 0..2): pure red (r > 0.9, g < 0.05, b < 0.05)
  assert.ok(col.getX(0) > 0.9 && col.getY(0) < 0.05 && col.getZ(0) < 0.05, 'tri 0 must be red');
  // Tri 1 (vertices 3..5): pure green (no bleed from shared v0!)
  assert.ok(col.getX(3) < 0.05 && col.getY(3) > 0.9 && col.getZ(3) < 0.05, 'tri 1 must be green');
  // Tri 2 (vertices 6..8): pure blue (no bleed from shared v0!)
  assert.ok(col.getX(6) < 0.05 && col.getY(6) < 0.05 && col.getZ(6) > 0.9, 'tri 2 must be blue');

  // edgeIndices must still reference original pre-split positions (count === 5)
  assert.equal(body.edgeMesh.geometry.attributes.position.count, 5, 'edgeLines must keep original pre-split position attribute');
  assert.equal(body.edgeMesh.geometry.index.count, 6);

  // Verify CAD mouse navigation mapping (LEFT: PAN, MIDDLE: ROTATE, RIGHT: null) + contextmenu preventDefault
  const mockControls = { mouseButtons: null };
  let ctxHandler = null;
  let prevented = false;
  const mockDom = {
    addEventListener(ev, fn) { if (ev === 'contextmenu') ctxHandler = fn; },
    removeEventListener(ev, fn) { if (ev === 'contextmenu' && ctxHandler === fn) ctxHandler = null; }
  };
  const cleanupNav = applyCadMouseNavigation(mockControls, /** @type {any} */ (mockDom));
  assert.equal(mockControls.mouseButtons.LEFT, THREE.MOUSE.PAN);
  assert.equal(mockControls.mouseButtons.MIDDLE, THREE.MOUSE.ROTATE);
  assert.equal(mockControls.mouseButtons.RIGHT, null);
  assert.ok(typeof ctxHandler === 'function');
  ctxHandler({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  cleanupNav();
  assert.equal(ctxHandler, null);

  core.dispose();
});

test('rendererCore: initially hidden components (m.isHidden=true) start invisible in scene', async () => {
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const core = createRendererCore({ store, webview: null });
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const res = core.ingestTessellatedModel({
    format: 'SLDASM',
    fileName: 'hidden_test.sldasm',
    meshes: [
      { name: 'VisiblePart', position: positions },
      { name: 'HiddenPart', position: positions, isHidden: true }
    ]
  });
  assert.equal(res.bodies.length, 2);
  assert.equal(res.bodies[0].mesh.visible, true);
  assert.equal(res.bodies[1].isHidden, true);
  assert.equal(res.bodies[1].mesh.visible, false);
  core.dispose();
});

// =============================================================
// 11. explodedView: cycleExplodeStage (0 -> 25 -> 100 -> 0) & Engineering Orange trails
// =============================================================
test('explodedView: cycleExplodeStage cycles 0 -> 25 -> 100 -> 0 with labels and orange trails', async () => {
  const THREE = await import('three');
  const { createExplodedView } = await renderMod('explodedView.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const b0 = { id: 0, name: 'Base', ...createCubeMesh(THREE, 40, [0, 0, 0]), data: { volumeMm3: 64000 } };
  const b1 = { id: 1, name: 'Cap', ...createCubeMesh(THREE, 10, [30, 0, 0]), data: { volumeMm3: 1000 } };
  const exp = createExplodedView({ store, getModelBodies: () => [b0, b1] });
  exp.initExplodeVectors();

  assert.equal(b1.trailLine.material.color.getHex(), 0xf97316, 'trail color must be Engineering Orange 0xf97316');

  assert.equal(exp.getStageLabel(), 'Explode 25%');
  assert.equal(exp.cycleExplodeStage(0), 25);
  assert.equal(exp.getExplodePercent(), 25);

  assert.equal(exp.getStageLabel(), 'Explode 100%');
  assert.equal(exp.cycleExplodeStage(0), 100);
  assert.equal(exp.getExplodePercent(), 100);

  assert.equal(exp.getStageLabel(), 'Collapse 0%');
  assert.equal(exp.cycleExplodeStage(0), 0);
  assert.equal(exp.getExplodePercent(), 0);
  assert.equal(exp.getStageLabel(), 'Explode 25%');
});

// =============================================================
// 12. sectionEngine: cap/plane toggles, centerSectionPlane & DOM binding
// =============================================================
test('sectionEngine: cap/plane visibility toggles, centerSectionPlane & DOM bindings', async () => {
  const THREE = await import('three');
  const { createSectionEngine } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const createMockEl = (id, value = '') => {
    const classes = new Set();
    const listeners = {};
    return {
      id,
      value,
      textContent: '',
      step: '0.5',
      style: {},
      classList: {
        toggle(c, force) { if (force) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); }
      },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeEventListener(ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatch(ev, payload = {}) {
        (listeners[ev] || []).forEach((fn) => fn(payload));
      },
      blur() {}
    };
  };

  const elements = {
    'btn-sec-x': createMockEl('btn-sec-x'),
    'btn-sec-y': createMockEl('btn-sec-y'),
    'btn-sec-z': createMockEl('btn-sec-z'),
    'btn-sec-flip': createMockEl('btn-sec-flip'),
    'btn-sec-center': createMockEl('btn-sec-center'),
    'sec-slider': createMockEl('sec-slider', '50'),
    'sec-offset-input': createMockEl('sec-offset-input', '0.00'),
    'sec-offset-unit': createMockEl('sec-offset-unit'),
    'sec-offset-val': createMockEl('sec-offset-val'),
    'btn-sec-cap': createMockEl('btn-sec-cap'),
    'btn-sec-plane': createMockEl('btn-sec-plane')
  };

  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({
    activeElement: null,
    getElementById: (id) => elements[id] || null
  });

  try {
    const store = createCadStore();
    const sec = createSectionEngine({ store });
    sec.setSectionBox(new THREE.Box3(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50)));
    sec.toggleSectionView(true);

    const unbind = sec.bindDomAndGizmo(null);
    assert.equal(sec.isCapVisible(), true);
    assert.equal(sec.isPlaneHelperVisible(), true);
    assert.equal(elements['btn-sec-cap'].classList.contains('active'), true);
    assert.equal(elements['btn-sec-plane'].classList.contains('active'), true);

    elements['btn-sec-cap'].dispatch('click');
    assert.equal(sec.isCapVisible(), false);
    assert.equal(elements['btn-sec-cap'].classList.contains('active'), false);

    elements['btn-sec-plane'].dispatch('click');
    assert.equal(sec.isPlaneHelperVisible(), false);
    assert.equal(elements['btn-sec-plane'].classList.contains('active'), false);

    elements['btn-sec-y'].dispatch('click');
    assert.equal(sec.getState().sectionAxis, 'y');
    assert.equal(elements['btn-sec-y'].classList.contains('active'), true);

    elements['sec-slider'].value = '80';
    elements['sec-slider'].dispatch('input');
    near(sec.getState().sectionRatio, 0.8);

    elements['btn-sec-center'].dispatch('click');
    near(sec.getState().sectionRatio, 0.5);
    assert.equal(elements['sec-slider'].value, '50');
    assert.equal(elements['sec-offset-unit'].textContent, 'mm');

    unbind();
    sec.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

// =============================================================
// 13. materialsEngine: updatePhysicalPropertiesCard & initMassPanel
// =============================================================
test('materialsEngine: updatePhysicalPropertiesCard & initMassPanel wire DOM & custom materials', async () => {
  const { createMaterialsEngine } = await renderMod('materialsEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const createMockNode = (tag, id = '') => {
    const listeners = {};
    const children = [];
    return {
      tagName: tag,
      id,
      value: '',
      textContent: '',
      className: '',
      dataset: {},
      style: { display: 'none' },
      children,
      set innerHTML(v) { if (v === '') children.length = 0; },
      get innerHTML() { return ''; },
      appendChild(child) { children.push(child); return child; },
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
      removeEventListener(ev, fn) {
        if (!listeners[ev]) return;
        listeners[ev] = listeners[ev].filter((f) => f !== fn);
      },
      dispatch(ev, payload = {}) {
        (listeners[ev] || []).forEach((fn) => fn(payload));
      }
    };
  };

  const els = {
    'prop-volume': createMockNode('strong', 'prop-volume'),
    'prop-vol': createMockNode('strong', 'prop-vol'),
    'prop-area': createMockNode('strong', 'prop-area'),
    'prop-weight': createMockNode('strong', 'prop-weight'),
    'active-mat-weight': createMockNode('strong', 'active-mat-weight'),
    'prop-dims': createMockNode('strong', 'prop-dims'),
    'prop-bbox': createMockNode('strong', 'prop-bbox'),
    'active-mat-name': createMockNode('span', 'active-mat-name'),
    'active-mat-density': createMockNode('span', 'active-mat-density'),
    'infill-slider': createMockNode('input', 'infill-slider'),
    'infill-val': createMockNode('span', 'infill-val'),
    'print-est-mass': createMockNode('strong', 'print-est-mass'),
    'print-est-length': createMockNode('strong', 'print-est-length'),
    'print-est-spool': createMockNode('strong', 'print-est-spool'),
    'mat-search': createMockNode('input', 'mat-search'),
    'mat-list': createMockNode('div', 'mat-list'),
    'btn-toggle-custom': createMockNode('button', 'btn-toggle-custom'),
    'custom-mat-form': createMockNode('div', 'custom-mat-form'),
    'custom-mat-name': createMockNode('input', 'custom-mat-name'),
    'custom-mat-density': createMockNode('input', 'custom-mat-density'),
    'btn-cancel-custom': createMockNode('button', 'btn-cancel-custom'),
    'btn-save-custom': createMockNode('button', 'btn-save-custom')
  };

  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({
    getElementById: (id) => els[id] || null,
    createElement: (tag) => createMockNode(tag)
  });

  try {
    const store = createCadStore();
    store.set('modelPhysicalProps', {
      volumeMm3: 100000, // 100 cm^3
      areaMm2: 10000,
      bbox: { x: 100, y: 50, z: 20 },
      triangles: 120
    }, { silent: true });

    const toasts = [];
    const appliedMats = [];
    const matEng = createMaterialsEngine({ store });
    const cleanup = matEng.initMassPanel({
      showToast: (msg, lvl) => toasts.push({ msg, lvl }),
      onMaterialApplied: (m) => appliedMats.push(m)
    });

    // Aluminum 6061-T6 default (2.70 g/cm^3 * 100 cm^3 = 270.00 g)
    assert.equal(els['prop-weight'].textContent, '270.00 g');
    assert.equal(els['prop-volume'].textContent, '100000.0 mm³');
    assert.ok(els['prop-dims'].textContent.includes('100.00'));
    assert.ok(els['mat-list'].children.length > 10, '#mat-list should render standard materials');

    // Invalid custom material triggers showToast (never alert)
    els['custom-mat-name'].value = '';
    els['custom-mat-density'].value = '-5';
    els['btn-save-custom'].dispatch('click');
    assert.equal(toasts.length, 1);

    // Valid custom material saves, selects, and updates mass (5.0 g/cm^3 * 100 cm^3 = 500.00 g)
    els['custom-mat-name'].value = 'Inconel 718';
    els['custom-mat-density'].value = '5.0';
    els['btn-save-custom'].dispatch('click');
    assert.equal(els['prop-weight'].textContent, '500.00 g');
    assert.equal(appliedMats.length, 1);
    assert.equal(appliedMats[0].name, 'Inconel 718');

    // Infill slider updates #infill-val
    els['infill-slider'].value = '50';
    els['infill-slider'].dispatch('input');
    assert.equal(els['infill-val'].textContent, '50%');
    // Shell-aware FDM: shell + 50% core for 100cm^3 block at 5.0 g/cm^3 = 280.00 g
    assert.equal(els['print-est-mass'].textContent, '280.00 g');
    assert.ok(els['print-est-spool'].textContent.includes('% of 1kg spool'));

    cleanup();
  } finally {
    globalThis.document = prevDoc;
  }
});

// =============================================================
// 16. v4-p2-core: rendererCore pooled loadId, measure targets, renderRequested
// =============================================================
test('rendererCore: pooled multi-file loadId, measureGroup/modelEdgeFeatures & renderRequested', async () => {
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const core = createRendererCore({ store });

  // Simulate pooled session: 1st model -> RESET_SCENE -> 2nd model with loadId=2
  const res1 = core.ingestTessellatedModel({
    loadId: 1,
    fileName: 'first.step',
    meshes: [{
      name: 'Body1',
      position: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      edgeFeatures: [{ type: 'line', start: [0, 0, 0], end: [10, 0, 0] }]
    }]
  });
  assert.ok(res1 && res1.meshCount === 1);
  assert.equal(core.getModelEdgeFeatures().length, 1);
  assert.equal(core.getModelEdgeFeatures()[0].bodyId, 0);
  assert.ok(core.getModelEdgeFeatures()[0].mesh);
  assert.equal(store.get('measureGroup'), core.getMeasureGroup());
  assert.equal(store.get('modelEdgeFeatures').length, 1);

  assert.equal(core.handleHostMessage({ type: 'RESET_SCENE' }), true);
  assert.equal(core.getModelEdgeFeatures().length, 0);

  const res2 = core.ingestTessellatedModel({
    loadId: 2,
    fileName: 'second.stl',
    meshes: [{
      name: 'StlMesh',
      position: new Float32Array([0, 0, 0, 5, 0, 0, 0, 5, 0]),
      edgeFeatures: [{ type: 'circle', center: [1, 1, 0], radius: 2 }]
    }]
  });
  assert.ok(res2 && res2.meshCount === 1, '2nd file in pooled session must not be dropped by out-of-sync loadId');
  assert.equal(core.getModelEdgeFeatures().length, 1);
  assert.equal(core.getModelEdgeFeatures()[0].type, 'circle');
  core.dispose();
});

// =============================================================
// 17. v4-p2-core: explodedView floor-clamped explode (min.y >= asmBox.min.y)
// =============================================================
test('explodedView: floor-clamped explode keeps min.y >= asmBox.min.y across all modes', async () => {
  const THREE = await import('three');
  const { createExplodedView } = await renderMod('explodedView.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  // Top large anchor at y=[10..30], small bottom body at y=[0..4] (min.y = 0)
  const topAnchor = createCubeMesh(THREE, 20, [0, 20, 0]);
  const bottomPart = createCubeMesh(THREE, 4, [0, 2, 0]);
  const bodies = [
    { id: 0, name: 'Anchor', ...topAnchor, data: { volumeMm3: 8000 } },
    { id: 1, name: 'BottomPart', ...bottomPart, data: { volumeMm3: 64 } }
  ];

  const ex = createExplodedView({ store, getModelBodies: () => bodies });
  for (const mode of ['radial', 'axial_x', 'axial_y', 'axial_z']) {
    ex.setExplodeMode(mode);
    for (const pct of [0, 25, 50, 100]) {
      ex.setExplodeProgress(pct, false);
      for (const b of bodies) {
        const box = new THREE.Box3().setFromObject(b.mesh);
        assert.ok(box.min.y >= -1e-4, `mode=${mode} pct=${pct} body=${b.name} min.y=${box.min.y} < 0`);
      }
    }
    ex.setExplodeProgress(0, false);
  }
  ex.resetExplodedView();
});

// =============================================================
// 18. v4-p2-core: sectionEngine dark-mode gizmo contrast & dual-plane 3D drag
// =============================================================
test('sectionEngine: dark-mode orange gizmo, secondaryGizmoMesh & syncDomFromState dual slider', async () => {
  const THREE = await import('three');
  const { createSectionEngine } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const els = {
    'sec-dual-slider': { value: '50' },
    'sec-dual-offset-val': { textContent: '50%' }
  };
  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({ getElementById: (id) => els[id] || null });

  try {
    const store = createCadStore();
    store.set('theme', 'dark', { silent: true });
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    cam.position.set(150, 80, 150);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);

    const sec = createSectionEngine({ store, getCamera: () => cam });
    sec.setSectionBox(new THREE.Box3(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50)));
    sec.toggleDualSectionPlane(true, 'y');

    const priGizmo = sec.getGizmoMesh();
    const secGizmo = sec.getSecondaryGizmoMesh();
    assert.ok(priGizmo, 'primary gizmo must exist');
    assert.ok(secGizmo, 'secondary gizmo must exist in dual mode');
    const handle = priGizmo.getObjectByName('sectionEdgeSliderHandle');
    assert.ok(handle && handle.material?.uniforms?.uColor, 'primary handle must have uColor uniform');
    const c = handle.material.uniforms.uColor.value;
    assert.equal(c.getHex(), 0xf97316, 'dark mode gizmo body must be Engineering Orange (0xF97316)');

    // Drag secondary plane via dragSectionGizmoWithRay(..., 'secondary')
    const rc = new THREE.Raycaster();
    rc.set(new THREE.Vector3(0, 30, 100), new THREE.Vector3(0, 0, -1));
    const dragRes = sec.dragSectionGizmoWithRay(rc, 'secondary');
    assert.ok(dragRes && dragRes.plane === 'secondary');

    sec.setSecondaryOffset(0.75);
    sec.syncDomFromState();
    assert.equal(els['sec-dual-slider'].value, '75');
    assert.equal(els['sec-dual-offset-val'].textContent, '75%');
    sec.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

// =============================================================
// 19. v4-p2-core: materialsEngine infill preset buttons & resin mL output
// =============================================================
test('materialsEngine: preset infill buttons and resin mL print estimate', async () => {
  const { createMaterialsEngine } = await renderMod('materialsEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const makeEl = (tag, id, extra = {}) => {
    const listeners = {};
    const classes = new Set();
    return {
      tagName: tag.toUpperCase(),
      id,
      textContent: '',
      value: '',
      children: [],
      style: {},
      dataset: extra.dataset || {},
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
        contains: (c) => classes.has(c)
      },
      appendChild(ch) { this.children.push(ch); },
      addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
      removeEventListener() {},
      dispatch(t) { (listeners[t] || []).forEach((fn) => fn({ target: this })); }
    };
  };

  const btn15 = makeEl('button', '', { dataset: { infill: '15' } });
  const btn100 = makeEl('button', '', { dataset: { infill: '100' } });
  const els = {
    'infill-slider': makeEl('input', 'infill-slider'),
    'infill-val': makeEl('span', 'infill-val'),
    'print-est-mass': makeEl('strong', 'print-est-mass'),
    'print-est-length': makeEl('strong', 'print-est-length'),
    'print-est-spool': makeEl('strong', 'print-est-spool')
  };
  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({
    getElementById: (id) => els[id] || null,
    querySelectorAll: (sel) => (sel.includes('btn-preset-infill') ? [btn15, btn100] : []),
    createElement: (tag) => makeEl(tag, '')
  });

  try {
    const store = createCadStore();
    store.set('modelPhysicalProps', { volumeMm3: 10000, areaMm2: 1000, bbox: { x: 10, y: 10, z: 10 }, triangles: 12 }, { silent: true });
    const matEng = createMaterialsEngine({ store });
    const cleanup = matEng.initMassPanel();

    btn15.dispatch('click');
    assert.equal(els['infill-slider'].value, '15');
    assert.equal(els['infill-val'].textContent, '15%');
    assert.equal(btn15.classList.contains('active'), true);
    assert.ok(els['print-est-length'].textContent.endsWith(' m'));
    assert.ok(els['print-est-spool'].textContent.includes('% of 1kg spool'));

    matEng.selectMaterial('resin');
    matEng.updatePhysicalPropertiesCard();
    assert.ok(els['print-est-length'].textContent.endsWith(' mL'), `expected mL for resin, got ${els['print-est-length'].textContent}`);

    cleanup();
  } finally {
    globalThis.document = prevDoc;
  }
});

// =============================================================
// 20. v4-exp-fix: grounded lowest-part anchor & collision-free AABB separation
// =============================================================
test('explodedView: grounded lowest-part anchor & zero pairwise AABB overlap on 8-part assembly', async () => {
  const THREE = await import('three');
  const { createExplodedView } = await renderMod('explodedView.js');
  const { createCadStore } = await coreMod('cadStore.js');

  function makeBoxBody(id, name, min, max, volumeMm3) {
    const sx = max[0] - min[0];
    const sy = max[1] - min[1];
    const sz = max[2] - min[2];
    const cx = (min[0] + max[0]) * 0.5;
    const cy = (min[1] + max[1]) * 0.5;
    const cz = (min[2] + max[2]) * 0.5;
    const geom = new THREE.BoxGeometry(sx, sy, sz);
    const mat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(cx, cy, cz);
    mesh.updateMatrixWorld(true);
    return {
      id,
      name,
      mesh,
      material: mat,
      data: { volumeMm3 }
    };
  }

  const bodies = [
    makeBoxBody(0, 'Shasi-1', [-400, -60, -350], [400, 0, 350], 1.2e7),
    makeBoxBody(1, 'Base-1', [-350, 0, -300], [350, 20, 300], 4.2e6),
    makeBoxBody(2, 'Components Container-1', [-350, 20, -300], [-150, 2004, 300], 2.38e8),
    makeBoxBody(3, 'Right Wall-1', [150, 20, -300], [350, 2004, 300], 1.8e8),
    makeBoxBody(4, 'Printer-1', [-320, 900, -150], [-180, 1100, 150], 8.4e6),
    makeBoxBody(5, 'Side Door-1', [-360, 200, -250], [-350, 1800, 250], 8.0e6),
    makeBoxBody(6, 'Fixed Panel-1', [-360, 1800, -250], [-350, 2004, 250], 1.0e6),
    makeBoxBody(7, 'Roof-1', [-350, 2004, -300], [350, 2020, 300], 6.7e6)
  ];

  const store = createCadStore();
  const ex = createExplodedView({ store, getModelBodies: () => bodies });
  const floorMinY = -60;

  for (const mode of ['radial', 'axial_x', 'axial_y', 'axial_z']) {
    ex.setExplodeMode(mode);
    assert.equal(ex.getAnchorBodyId(), 0, `mode=${mode}: Shasi-1 (id=0) must be grounded anchor`);

    for (const pct of [0, 25, 100]) {
      ex.setExplodeProgress(pct, false);

      // Anchor stays fixed at homePosition
      near(bodies[0].mesh.position.x, bodies[0].homePosition.x);
      near(bodies[0].mesh.position.y, bodies[0].homePosition.y);
      near(bodies[0].mesh.position.z, bodies[0].homePosition.z);

      // All bodies stay above floorMinY
      const boxes = bodies.map((b) => new THREE.Box3().setFromObject(b.mesh));
      for (let i = 0; i < bodies.length; i++) {
        assert.ok(boxes[i].min.y >= floorMinY - 1e-3, `mode=${mode} pct=${pct} ${bodies[i].name} min.y=${boxes[i].min.y} < ${floorMinY}`);
      }

      // Zero pairwise AABB overlaps at 100% across all 4 modes (radial, axial_x, axial_y, axial_z)
      if (pct === 100) {
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const ox = Math.min(boxes[i].max.x, boxes[j].max.x) - Math.max(boxes[i].min.x, boxes[j].min.x);
            const oy = Math.min(boxes[i].max.y, boxes[j].max.y) - Math.max(boxes[i].min.y, boxes[j].min.y);
            const oz = Math.min(boxes[i].max.z, boxes[j].max.z) - Math.max(boxes[i].min.z, boxes[j].min.z);
            const overlaps = ox > -1e-3 && oy > -1e-3 && oz > -1e-3;
            assert.equal(overlaps, false, `mode=${mode} 100% overlap between ${bodies[i].name} and ${bodies[j].name}: ox=${ox.toFixed(2)} oy=${oy.toFixed(2)} oz=${oz.toFixed(2)}`);
          }
        }
      }
    }
    ex.setExplodeProgress(0, false);
  }
  ex.resetExplodedView();
});

// =============================================================
// 21. Track B1: rendererCore shadowMap invalidation, animateLoop dirty render,
//     appearancePopover no double-gamma, & assemblyTree immediate render sync
// =============================================================
test('B1: shadowMap invalidation, stationary animateLoop rAF, zero double-gamma & assemblyTree render sync', async () => {
  const THREE = await import('three');
  const { createRendererCore } = await renderMod('rendererCore.js');
  const { createAppearancePopover, linearToSrgbHexString } = await uiMod('appearancePopover.js');
  const { createAssemblyTree } = await uiMod('assemblyTree.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const mockRenderer = createMockRenderer(true, 4);
  mockRenderer.domElement = {
    style: {},
    addEventListener() {},
    removeEventListener() {}
  };
  const cam = new THREE.PerspectiveCamera(45, 1.6, 0.1, 10000);
  cam.position.set(100, 100, 100);
  cam.lookAt(0, 0, 0);
  const mockControls = {
    target: new THREE.Vector3(),
    mouseButtons: null,
    addEventListener() {},
    update() { return false; },
    dispose() {}
  };

  const rafQueue = [];
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };
  globalThis.cancelAnimationFrame = () => {};

  try {
    const core = createRendererCore({ store });
    core.initViewport(null, { renderer: mockRenderer, controls: mockControls, camera: cam });

    // Drain initial startup frames so renderDirtyFrames hits 0 and camera is stationary
    while (core.getRenderDirtyFrames() > 0 && rafQueue.length > 0) {
      const fn = rafQueue.shift();
      fn();
    }
    const basePasses = mockRenderer._passes.length;
    assert.equal(core.getRenderDirtyFrames(), 0);
    mockRenderer.shadowMap.needsUpdate = false;

    // 1. visibilityChanged invalidates shadowMap & schedules renderDirtyFrames > 0; next rAF renders even when camera is stationary!
    store.emit('visibilityChanged', { bodyId: 0, visible: false });
    assert.equal(mockRenderer.shadowMap.needsUpdate, true, 'visibilityChanged must set renderer.shadowMap.needsUpdate = true');
    assert.ok(core.getRenderDirtyFrames() > 0, 'visibilityChanged must set renderDirtyFrames > 0');
    const nextFrameFn = rafQueue.shift();
    assert.ok(nextFrameFn, 'rAF callback must remain queued');
    nextFrameFn();
    assert.ok(mockRenderer._passes.length > basePasses, 'stationary camera must still render on next rAF when renderDirtyFrames > 0');

    // 2. ghostChanged invalidates shadowMap & sets renderDirtyFrames > 0
    mockRenderer.shadowMap.needsUpdate = false;
    while (core.getRenderDirtyFrames() > 0 && rafQueue.length > 0) rafQueue.shift()();
    store.emit('ghostChanged', { bodyId: 0, isGhosted: true });
    assert.equal(mockRenderer.shadowMap.needsUpdate, true, 'ghostChanged must set renderer.shadowMap.needsUpdate = true');
    assert.ok(core.getRenderDirtyFrames() >= 3, 'ghostChanged must schedule >= 3 dirty frames');

    // 3. renderRequested with updateShadows: true invalidates shadowMap
    mockRenderer.shadowMap.needsUpdate = false;
    store.emit('renderRequested', { reason: 'test', frames: 3, updateShadows: true });
    assert.equal(mockRenderer.shadowMap.needsUpdate, true, 'renderRequested({ updateShadows: true }) must invalidate shadowMap');

    // 4. appearancePopover: zero double-gamma darkening on setBodyColor / autoColorizeAssembly / resetBodyColor
    const cube = createCubeMesh(THREE, 20);
    const body = {
      id: 0,
      name: 'OrangePart',
      ...cube,
      originalColor: new THREE.Color('#3b82f6'),
      data: { volumeMm3: 8000, brepFaces: [{ id: 1, first: 0, last: 1, areaMm2: 400 }] }
    };
    const renderCalls = [];
    const renderEvents = [];
    store.on('renderRequested', (p) => renderEvents.push(p));

    let sectionRebuilds = 0;
    store.set('isSectionActive', true, { silent: true });
    const ap = createAppearancePopover({
      store,
      getModelBodies: () => [body],
      sectionEngine: { rebuildSectionStencilMeshes: () => { sectionRebuilds++; } },
      requestRender: (n) => renderCalls.push(n)
    });

    ap.setBodyColor(0, '#f97316');
    const singleLinearExpected = new THREE.Color('#f97316');
    near(body.material.color.r, singleLinearExpected.r, 1e-5);
    near(body.material.color.g, singleLinearExpected.g, 1e-5);
    near(body.material.color.b, singleLinearExpected.b, 1e-5);
    assert.equal('#' + linearToSrgbHexString(body.material.color).toLowerCase(), '#f97316', 'linearToSrgbHexString must round-trip #f97316 cleanly without double-gamma darkening');
    assert.equal(renderCalls[renderCalls.length - 1], 3);

    ap.setBodyOpacity(0, 60);
    assert.equal(renderCalls[renderCalls.length - 1], 3);
    assert.ok(sectionRebuilds >= 2);

    ap.applyBodyMaterialPreset(0, 'ABS');
    assert.equal(body.materialPreset, 'ABS');
    assert.equal(body.material.transparent, false);
    assert.equal(renderCalls[renderCalls.length - 1], 3);

    ap.autoColorizeAssembly();
    assert.equal('#' + linearToSrgbHexString(body.material.color).toLowerCase(), '#3b82f6');
    assert.equal(renderCalls[renderCalls.length - 1], 3);

    ap.resetBodyColor(0);
    assert.equal('#' + linearToSrgbHexString(body.material.color).toLowerCase(), '#3b82f6');
    assert.equal(renderCalls[renderCalls.length - 1], 3);

    // 5. assemblyTree: every action calls BOTH deps.requestRender(3) AND renderRequested({ updateShadows: true }) without moving camera
    const camPosBefore = cam.position.clone();
    const treeReqCalls = [];
    const scene = new THREE.Scene();
    const tree = createAssemblyTree({
      store,
      getScene: () => scene,
      getCamera: () => cam,
      getControls: () => mockControls,
      getModelBodies: () => [body],
      requestRender: (n) => treeReqCalls.push(n)
    });

    const prevEvtCount = renderEvents.length;
    tree.setBodyVisibility(0, false);
    tree.showAllBodies();
    tree.hideOtherBodies(0);
    tree.setBodyGhostMode(0, true);
    tree.solidAllBodies();
    tree.previewBodyInScene(0);
    tree.clearBodyPreview();
    tree.previewFaceInScene(0, body.data.brepFaces[0]);
    tree.clearFacePreview();
    tree.selectAndFocusFace(0, body.data.brepFaces[0]);
    tree.resetBodyIsolation();

    assert.ok(cam.position.distanceTo(camPosBefore) < 1e-6, 'visibility/ghost/hover/face actions must NOT move camera');
    assert.ok(treeReqCalls.length >= 11 && treeReqCalls.every((n) => n === 3), 'all assemblyTree actions must call deps.requestRender(3)');
    const treeEvents = renderEvents.slice(prevEvtCount);
    assert.ok(treeEvents.length >= 11 && treeEvents.every((e) => e && e.updateShadows === true && e.frames === 3), 'all assemblyTree actions must emit renderRequested with updateShadows: true');

    core.dispose();
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancelRaf;
  }
});

// =============================================================
// 22. Track B2: sectionEngine capture-phase drag (Primary & Secondary),
//     zero jump grab-offset, controls.enabled toggle & Dark-Mode separate visuals
// =============================================================
test('B2: sectionEngine capture-phase whole-plane drag (Primary & Secondary), zero jump, & distinct Dark visuals', async () => {
  const THREE = await import('three');
  const { createSectionEngine } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const els = {
    'sec-slider': { value: '50' },
    'sec-offset-input': { value: '0.00', step: '0.5' },
    'sec-offset-unit': { textContent: 'mm' },
    'sec-offset-val': { textContent: '' },
    'sec-dual-slider': { value: '50' },
    'sec-dual-offset-val': { textContent: '50%' }
  };
  const prevDoc = globalThis.document;
  globalThis.document = /** @type {any} */ ({ activeElement: null, getElementById: (id) => els[id] || null });

  try {
    const store = createCadStore();
    store.set('theme', 'dark', { silent: true });

    // Camera looking diagonally at origin from (+200, +120, +200)
    const cam = new THREE.PerspectiveCamera(45, 1000 / 800, 0.1, 2000);
    cam.position.set(200, 120, 200);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();

    const controls = { enabled: true };
    let orbitPointerDownCalls = 0;

    // Mock canvas that supports capture-phase BEFORE bubble-phase (matching real DOM)
    const captureListeners = {};
    const bubbleListeners = {};
    const mockCanvas = {
      style: { cursor: '' },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
      setPointerCapture() {},
      releasePointerCapture() {},
      addEventListener(type, fn, opts) {
        const isCap = opts === true || Boolean(opts && opts.capture);
        const map = isCap ? captureListeners : bubbleListeners;
        (map[type] = map[type] || []).push(fn);
      },
      removeEventListener(type, fn, opts) {
        const isCap = opts === true || Boolean(opts && opts.capture);
        const map = isCap ? captureListeners : bubbleListeners;
        if (map[type]) map[type] = map[type].filter((f) => f !== fn);
      },
      dispatchPointer(type, clientX, clientY, extra = {}) {
        let stoppedImmediate = false;
        let stoppedProp = false;
        let prevented = false;
        const ev = {
          type,
          button: 0,
          pointerId: 1,
          clientX,
          clientY,
          ...extra,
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
      }
    };

    // Simulate OrbitControls binding pointerdown FIRST in bubble phase (main.js:617)
    mockCanvas.addEventListener('pointerdown', () => { orbitPointerDownCalls++; });

    const sec = createSectionEngine({
      store,
      getCamera: () => cam,
      getControls: () => controls
    });
    sec.setSectionBox(new THREE.Box3(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50)));
    sec.toggleDualSectionPlane(true, 'y');

    // Verify Dark Mode distinct non-clobbered Primary & Secondary visual bundles + 3-bar grip chevron
    const { primaryVisuals, secondaryVisuals } = sec.getVisualBundles();
    assert.ok(primaryVisuals && secondaryVisuals, 'separate primaryVisuals and secondaryVisuals bundles must exist');
    assert.notEqual(primaryVisuals.handleNormal, secondaryVisuals.handleNormal, 'secondary handle must NOT clobber primary handle material');
    assert.equal(primaryVisuals.handleNormal.uniforms.uColor.value.getHex(), 0xf97316, 'dark primary handle is Engineering Orange 0xF97316');
    assert.equal(secondaryVisuals.handleNormal.uniforms.uColor.value.getHex(), 0x0ea5e9, 'dark secondary handle is Sky Blue 0x0EA5E9');
    near(primaryVisuals.glassIdle.uniforms.uOpacity.value, 0.14);
    near(secondaryVisuals.glassIdle.uniforms.uOpacity.value, 0.14);

    const priBars = sec.getGizmoMesh().children.filter((c) => c.userData?.role === 'handle_chevron');
    const secBars = sec.getSecondaryGizmoMesh().children.filter((c) => c.userData?.role === 'handle_chevron');
    assert.equal(priBars.length, 3, 'primary handle must have 3-bar grip chevron');
    assert.equal(secBars.length, 3, 'secondary handle must have 3-bar grip chevron');
    assert.equal(priBars[0].material.depthTest, false, 'grip chevron must disable depthTest');
    assert.equal(priBars[0].renderOrder, 12);

    // Bind sectionEngine SECOND (main.js:625) — capture phase MUST beat OrbitControls!
    const unbind = sec.bindDomAndGizmo(mockCanvas);
    assert.ok(captureListeners.pointerdown?.length === 1, 'pointerdown must be attached with { capture: true }');

    // Helper: project a 3D world point to mockCanvas clientX/clientY
    const projectToClient = (worldPt) => {
      const p = worldPt.clone().project(cam);
      return {
        x: (p.x + 1) * 0.5 * 1000,
        y: (1 - p.y) * 0.5 * 800
      };
    };

    // --- Test A0: Clicking translucent glass plane passes through (handle-only capture in v4.6.5) ---
    const glassPassWorld = new THREE.Vector3(0, 32, -25);
    const glassPassClient = projectToClient(glassPassWorld);
    const passRes = mockCanvas.dispatchPointer('pointerdown', glassPassClient.x, glassPassClient.y);
    assert.equal(passRes.stoppedImmediate, false, 'Translucent glass plane must NOT hijack pointerdown');
    assert.equal(orbitPointerDownCalls, 1, 'Pass-through click reaches OrbitControls');
    orbitPointerDownCalls = 0;

    // --- Test A: Grab Primary gizmo handle -> ZERO jump & smooth drag ---
    const priHandle = sec.getStencilGroup().children.find((c) => c.name === 'sectionGizmo' || (c.children && c.children.some((k) => k.userData?.role === 'handle_body' && k.userData?.planeRole === 'primary')));
    const priHandleMesh = priHandle ? priHandle.children.find((k) => k.userData?.role === 'handle_body') : null;
    priHandleMesh.updateWorldMatrix(true, false);
    const priBox = new THREE.Box3().setFromObject(priHandleMesh);
    const priGrabWorld = priBox.getCenter(new THREE.Vector3());
    const priStartClient = projectToClient(priGrabWorld);
    const priRatioBefore = sec.getState().sectionRatio;

    const downRes = mockCanvas.dispatchPointer('pointerdown', priStartClient.x, priStartClient.y);
    assert.equal(downRes.stoppedImmediate, true, 'capture-phase primary handle hit must call stopImmediatePropagation()');
    assert.equal(downRes.prevented, true, 'capture-phase primary handle hit must call preventDefault()');
    assert.equal(orbitPointerDownCalls, 0, 'OrbitControls bubble-phase pointerdown must NOT fire when hitting section handle');
    assert.equal(controls.enabled, false, 'controls.enabled must become false on grab');
    assert.equal(mockCanvas.style.cursor, 'grabbing');

    // Zero-move pointermove at exact same pixel must keep exact ratio (zero jump!)
    mockCanvas.dispatchPointer('pointermove', priStartClient.x, priStartClient.y);
    near(sec.getState().sectionRatio, priRatioBefore, 1e-4);

    // Drag along +X -> ratio moves smoothly from 0.50 to ~0.70
    const priEndWorld = priGrabWorld.clone().add(new THREE.Vector3(20, 0, 0));
    const priEndClient = projectToClient(priEndWorld);
    mockCanvas.dispatchPointer('pointermove', priEndClient.x, priEndClient.y);
    near(sec.getState().sectionRatio, 0.70, 0.03);
    assert.ok(parseFloat(els['sec-slider'].value) > 65, 'DOM primary slider must update live during drag');

    mockCanvas.dispatchPointer('pointerup', priEndClient.x, priEndClient.y);
    assert.equal(controls.enabled, true, 'controls.enabled must restore to true on pointerup');

    // --- Test B: Grab Secondary gizmo handle -> ZERO jump & smooth drag ---
    const secHandle = sec.getStencilGroup().children.find((c) => c.children && c.children.some((k) => k.userData?.role === 'handle_body' && k.userData?.planeRole === 'secondary'));
    const secHandleMesh = secHandle ? secHandle.children.find((k) => k.userData?.role === 'handle_body') : null;
    secHandleMesh.updateWorldMatrix(true, false);
    const secBox = new THREE.Box3().setFromObject(secHandleMesh);
    const secGrabWorld = secBox.getCenter(new THREE.Vector3());
    const secStartClient = projectToClient(secGrabWorld);
    const secRatioBefore = sec.getState().secondarySectionRatio;

    const downRes2 = mockCanvas.dispatchPointer('pointerdown', secStartClient.x, secStartClient.y);
    assert.equal(downRes2.stoppedImmediate, true, 'capture-phase secondary handle hit must call stopImmediatePropagation()');
    assert.equal(orbitPointerDownCalls, 0, 'OrbitControls must NOT fire on secondary handle hit');
    assert.equal(controls.enabled, false);
    assert.equal(mockCanvas.style.cursor, 'grabbing');

    // Zero-move pointermove -> zero teleport jump!
    mockCanvas.dispatchPointer('pointermove', secStartClient.x, secStartClient.y);
    near(sec.getState().secondarySectionRatio, secRatioBefore, 1e-4);

    // Drag upward along +Y -> secondarySectionRatio moves from 0.50 to ~0.75
    const secEndClient = projectToClient(secGrabWorld.clone().add(new THREE.Vector3(0, 25, 0)));
    mockCanvas.dispatchPointer('pointermove', secEndClient.x, secEndClient.y);
    near(sec.getState().secondarySectionRatio, 0.75, 0.03);
    assert.ok(parseFloat(els['sec-dual-slider'].value) >= 72, '#sec-dual-slider must sync live on secondary drag');
    assert.ok(els['sec-dual-offset-val'].textContent.endsWith('%'));

    mockCanvas.dispatchPointer('pointerup', secEndClient.x, secEndClient.y);
    assert.equal(controls.enabled, true);

    // Hover secondary specifically highlights secondary without turning primary hover on
    sec.highlightSectionGizmo(true, 'secondary');
    assert.equal(sec.getHelperMeshes().secondaryHelperMesh.material, secondaryVisuals.glassHover);
    assert.equal(sec.getHelperMeshes().primaryHelperMesh.material, primaryVisuals.glassIdle);
    assert.equal(mockCanvas.style.cursor, 'grab');

    sec.highlightSectionGizmo(false);
    assert.equal(mockCanvas.style.cursor, '');

    unbind();
    sec.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

// =============================================================
// 23. Track B3: Exploded mode switch while > 0% & RealView motionless floorMinY
// =============================================================
test('B3: explodedView mode switching while exploded keeps floorMinY & RealView floor Y motionless', async () => {
  const THREE = await import('three');
  const { createExplodedView } = await renderMod('explodedView.js');
  const { createRealViewEngine } = await renderMod('realViewEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  function makeBoxBody(id, name, min, max, volumeMm3) {
    const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshStandardMaterial());
    mesh.position.set((min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5, (min[2] + max[2]) * 0.5);
    mesh.updateMatrixWorld(true);
    return { id, name, mesh, data: { volumeMm3 } };
  }

  const bodies = [
    makeBoxBody(0, 'Shasi-1', [-400, -60, -350], [400, 0, 350], 1.2e7),
    makeBoxBody(1, 'Base-1', [-350, 0, -300], [350, 20, 300], 4.2e6),
    makeBoxBody(2, 'Container-1', [-350, 20, -300], [-150, 2004, 300], 2.38e8),
    makeBoxBody(3, 'Roof-1', [-350, 2004, -300], [350, 2020, 300], 6.7e6)
  ];

  const store = createCadStore();
  const scene = new THREE.Scene();
  const modelGroup = new THREE.Group();
  for (const b of bodies) modelGroup.add(b.mesh);
  scene.add(modelGroup);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  scene.add(keyLight);
  scene.add(keyLight.target);

  const mockRenderer = createMockRenderer(true, 4);
  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getLights: () => ({ ambientLight: null, keyLight, fillLight: null, rimLight: null })
  });
  rv.toggleRealViewMode(true);
  const { realViewReflector, realViewFloorDisc, groundShadowPlane } = rv.getFloorObjects();
  const floorRefY = realViewReflector.position.y;
  const floorDiscY = realViewFloorDisc.position.y;
  const floorShadowY = groundShadowPlane.position.y;
  const shadowRightBefore = keyLight.shadow.camera.right;

  const ex = createExplodedView({ store, getModelBodies: () => bodies });
  ex.setExplodeProgress(100, false);

  // Switch modes live while currentPercent === 100
  for (const mode of ['axial_y', 'axial_x', 'axial_z', 'radial']) {
    ex.setExplodeMode(mode);
    assert.equal(ex.getExplodePercent(), 100);
    assert.equal(ex.getAnchorBodyId(), 0);
    const boxes = bodies.map((b) => new THREE.Box3().setFromObject(b.mesh));
    for (const bx of boxes) {
      assert.ok(bx.min.y >= -60 - 1e-3, `mode=${mode}: body min.y must stay >= floorMinY (-60)`);
    }
    near(realViewReflector.position.y, floorRefY, 1e-5);
    near(realViewFloorDisc.position.y, floorDiscY, 1e-5);
    near(groundShadowPlane.position.y, floorShadowY, 1e-5);
  }
  assert.ok(keyLight.shadow.camera.right > shadowRightBefore, 'shadow frustum must expand during explosion');

  ex.resetExplodedView();
  rv.dispose();
});

test('main.showToast: renders clickable Show in Explorer action button with 4500ms timeout', async () => {
  const { showToast } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'main.js')).href);
  const prevDoc = globalThis.document;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const scheduled = [];
  const makeNode = (tag) => {
    const classes = new Set();
    const listeners = {};
    return {
      tagName: tag,
      type: '',
      className: '',
      textContent: '',
      children: [],
      style: { cssText: '' },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        contains: (k) => classes.has(k)
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      addEventListener(ev, fn) {
        listeners[ev] = listeners[ev] || [];
        listeners[ev].push(fn);
      },
      click() {
        (listeners.click || []).forEach((fn) => fn({ stopPropagation() {} }));
      }
    };
  };
  const toastEl = makeNode('div');
  globalThis.document = {
    getElementById: (id) => (id === 'toast-notify' ? toastEl : null),
    createElement: (tag) => makeNode(tag)
  };
  globalThis.setTimeout = (fn, ms) => {
    const id = scheduled.length + 1;
    scheduled.push({ id, fn, ms, cleared: false });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    const rec = scheduled.find((r) => r.id === id);
    if (rec) rec.cleared = true;
  };

  try {
    let clicked = 0;
    showToast('Saved: pump.dxf', {
      actionLabel: 'Show in Explorer',
      onAction: () => { clicked++; }
    });
    assert.equal(toastEl.style.display, 'flex');
    assert.equal(toastEl.style.pointerEvents, 'auto');
    assert.equal(toastEl.classList.contains('show'), true);
    assert.equal(toastEl.classList.contains('has-action'), true);
    assert.equal(scheduled[0].ms, 4500);
    const btn = toastEl.children.find((c) => c.className === 'toast-action-btn');
    assert.ok(btn, 'inline action button must be appended');
    assert.equal(btn.textContent, 'Show in Explorer');
    btn.click();
    assert.equal(clicked, 1);
    assert.equal(toastEl.style.display, 'none');
    assert.equal(scheduled[0].cleared, true);
  } finally {
    globalThis.document = prevDoc;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
  }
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
  console.log(`\nWave 2A Render Core Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
