/**
 * QuickLook CAD Studio v4 - Wave 2A Render Core Test Suite
 * Run: node tests/test_v4_render_core.js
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
// 3. sectionEngine: bitmasks 0x01/0x02, tilted slideDir drag, inactive dual toggle, Studio Light
// =============================================================
test('sectionEngine: primary 0x01 / secondary 0x02 stencil bitmasks & inactive toggleDualSectionPlane(true)', async () => {
  const THREE = await import('three');
  const { createSectionEngine, STENCIL_MASK_PRIMARY, STENCIL_MASK_SECONDARY } = await renderMod('sectionEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.equal(STENCIL_MASK_PRIMARY, 0x01);
  assert.equal(STENCIL_MASK_SECONDARY, 0x02);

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

  // Verify distinct hardware bitmasks on primary (0x01) & secondary (0x02) stencil passes and caps
  const stencilChildren = sec.getStencilGroup().children;
  const primaryPasses = stencilChildren.filter((c) => c.userData?.stencilPlaneIndex === 0);
  const secondaryPasses = stencilChildren.filter((c) => c.userData?.stencilPlaneIndex === 1);
  assert.ok(primaryPasses.length >= 2, 'primary stencil back/front passes present');
  assert.ok(secondaryPasses.length >= 2, 'secondary stencil back/front passes present');

  for (const p of primaryPasses) {
    assert.equal(p.material.stencilWriteMask, 0x01);
    assert.equal(p.material.stencilFuncMask, 0x01);
  }
  for (const s of secondaryPasses) {
    assert.equal(s.material.stencilWriteMask, 0x02);
    assert.equal(s.material.stencilFuncMask, 0x02);
  }

  const { primaryCapMesh, secondaryCapMesh } = sec.getCapMeshes();
  assert.equal(primaryCapMesh.material.stencilWriteMask, 0x01);
  assert.equal(primaryCapMesh.material.stencilFuncMask, 0x01);
  assert.equal(secondaryCapMesh.material.stencilWriteMask, 0x02);
  assert.equal(secondaryCapMesh.material.stencilFuncMask, 0x02);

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
  const core = createRendererCore({
    store,
    webview: mockWebview,
    onMultiBodyDrawerOpen: () => {
      drawerOpenOrder.push('drawer_open');
      return 360;
    }
  });

  // Calling attachIpcRouter twice registers ONLY ONE listener
  core.attachIpcRouter();
  core.attachIpcRouter();
  assert.equal(listeners.length, 1, 'must never register duplicate chrome.webview listeners');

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
