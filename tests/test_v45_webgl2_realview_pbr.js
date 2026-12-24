/**
 * QuickLook CAD Studio v4.5 - WebGL2 RealView v3, Kawase Floor Blur, GTAO, Display & Materials Pro Tests
 * Run: node tests/test_v45_webgl2_realview_pbr.js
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
  assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `expected ${a} ~= ${b}`);

function createMockRenderer(isWebGL2 = true, maxSamples = 4) {
  const renderedPasses = [];
  let currentTarget = null;
  const clippingPlanes = [];
  let clearHex = 0x191c22;
  let clearAlpha = 1;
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
    getClearColor(out) { if (out && typeof out.setHex === 'function') out.setHex(clearHex); return out; },
    getClearAlpha() { return clearAlpha; },
    setClearColor(c, a = 1) {
      clearHex = typeof c === 'number' ? c : (c && typeof c.getHex === 'function' ? c.getHex() : clearHex);
      clearAlpha = a;
    },
    clear() {},
    render(scene, camera) {
      renderedPasses.push({
        scene,
        camera,
        target: currentTarget,
        targetWidth: currentTarget ? currentTarget.width : this._width,
        targetHeight: currentTarget ? currentTarget.height : this._height,
        overrideMaterial: scene ? scene.overrideMaterial : null,
        clipCount: this.clippingPlanes.length
      });
    },
    dispose() {},
    _passes: renderedPasses
  };
}

function createCubeBody(THREE, id, name, size = 20, pos = [0, 0, 0], matOpts = {}, extra = {}) {
  const geom = new THREE.BoxGeometry(size, size, size);
  const mat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.35, roughness: 0.34, ...matOpts });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.name = name;
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.updateMatrixWorld(true);
  const edgesMat = new THREE.LineBasicMaterial({ color: 0x0f172a });
  const edgeMesh = new THREE.LineSegments(new THREE.EdgesGeometry(geom), edgesMat);
  mesh.add(edgeMesh);
  return {
    id,
    name,
    mesh,
    material: mat,
    edgeMesh,
    edgesMat,
    visible: true,
    isGhosted: false,
    data: { volumeMm3: size * size * size },
    ...extra
  };
}

// =============================================================
// 1. RealView v3: 5 Studio Presets + 512x256 Float32 HDRI Domes
// =============================================================
test('realViewEngine: all 5 REALVIEW_SCENE_PRESETS resolve cleanly with valid isLight, backdropStops & 512x256 HDR domes', async () => {
  const {
    REALVIEW_SCENE_PRESETS,
    resolveRealViewPreset,
    buildProceduralHdrEquirectData,
    createRealViewEngine
  } = await renderMod('realViewEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const expected = {
    sw_studio_light: true,
    industrial_dark: false,
    showroom: false,
    warm_workshop: false,
    white_cyclorama: true
  };

  assert.deepEqual(Object.keys(REALVIEW_SCENE_PRESETS).sort(), Object.keys(expected).sort());

  const store = createCadStore();
  const rv = createRealViewEngine({
    store,
    getScene: () => null,
    getRenderer: () => null,
    getModelGroup: () => null,
    getLights: () => ({ ambientLight: null, keyLight: null, fillLight: null, rimLight: null })
  });

  const peaks = {};
  for (const [id, expectedIsLight] of Object.entries(expected)) {
    const preset = resolveRealViewPreset(id);
    assert.equal(preset.id, id);
    assert.equal(preset.isLight, expectedIsLight, `${id} isLight flag`);
    assert.ok(Array.isArray(preset.backdropStops) && preset.backdropStops.length === 4, `${id} has 4 backdropStops`);
    for (const stop of preset.backdropStops) {
      assert.match(stop, /^#[0-9a-f]{6}$/i, `${id} valid hex stop: ${stop}`);
    }

    const res = rv.setRealViewScene(id);
    assert.ok(res && res.presetId === id, `setRealViewScene('${id}') activates cleanly`);
    assert.equal(rv.getActiveScene(), id);

    const { floatData, byteData } = buildProceduralHdrEquirectData(512, 256, id);
    assert.equal(floatData.length, 512 * 256 * 4);
    assert.equal(byteData.length, 512 * 256 * 4);

    let maxLum = 0;
    let warmBiasSum = 0;
    for (let i = 0; i < floatData.length; i += 4) {
      const r = floatData[i];
      const g = floatData[i + 1];
      const b = floatData[i + 2];
      assert.ok(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b));
      maxLum = Math.max(maxLum, r, g, b);
      warmBiasSum += (r - b);
    }
    peaks[id] = maxLum;
    assert.ok(maxLum > 1.5, `${id} 512x256 HDR dome has >1.5 peak dynamic range (${maxLum.toFixed(2)})`);
    if (id === 'warm_workshop') {
      assert.ok(warmBiasSum > 0, 'warm_workshop HDR dome has positive warm amber energy bias');
    }
  }

  assert.notEqual(peaks.warm_workshop, peaks.white_cyclorama);
  rv.dispose();
});

// =============================================================
// 2. Reflector: Kawase blur, setBlurStrength, setResolution, zero clippingPlanes mutation, Z-up camera safety
// =============================================================
test('reflector: Kawase blur, setBlurStrength, setResolution (2048<->1024), zero clippingPlanes mutation & Z-up virtual up', async () => {
  const THREE = await import('three');
  const { Reflector, ReflectorShader } = await renderMod('reflector.js');
  const { computeFloorFrameForBox } = await renderMod('upAxisFrame.js');

  assert.ok(!ReflectorShader.fragmentShader.includes('projUv.y'), 'must never use screen-space projUv.y');
  assert.ok(ReflectorShader.fragmentShader.includes('vHeightAboveFloor'), 'progressive blur uses vHeightAboveFloor');
  assert.ok(ReflectorShader.fragmentShader.includes('tBlurred'), 'samples dual-pass blurred reflection texture');
  assert.ok(ReflectorShader.fragmentShader.includes('uBlurStrength'), 'exposes uBlurStrength uniform');

  const refl = new Reflector(new THREE.CircleGeometry(100, 32), {
    textureWidth: 1024,
    textureHeight: 1024
  });

  near(refl.getBlurStrength(), 0.35);
  assert.equal(refl.setBlurStrength(0.75), 0.75);
  near(refl.material.uniforms.uBlurStrength.value, 0.75);
  near(refl.getBlurMaterial().uniforms.uBlurStrength.value, 0.75);
  assert.equal(refl.setBlurStrength(2.5), 1.0);
  assert.equal(refl.setBlurStrength(-1), 0.0);
  refl.setBlurStrength(0.4);

  // Resolution resize & disposal tracking
  const origTarget = refl.getRenderTarget();
  const origBlurTarget = refl.getBlurRenderTarget();
  let disposedCount = 0;
  const origDisposeA = origTarget.dispose.bind(origTarget);
  const origDisposeB = origBlurTarget.dispose.bind(origBlurTarget);
  origTarget.dispose = () => { disposedCount++; origDisposeA(); };
  origBlurTarget.dispose = () => { disposedCount++; origDisposeB(); };

  assert.deepEqual(refl.getResolution(), { width: 1024, height: 1024 });
  assert.deepEqual(refl.setResolution(2048, 2048), { width: 2048, height: 2048 });
  assert.equal(disposedCount, 2, 'resizing reflector disposes prior renderTarget and blurRenderTarget cleanly');
  assert.equal(refl.getRenderTarget().width, 2048);
  assert.equal(refl.getBlurMip1Target().width, 1024);
  assert.equal(refl.getBlurRenderTarget().width, 512);
  assert.equal(refl.getWideBlurRenderTarget().width, 256);
  assert.deepEqual(refl.setResolution(1024, 1024), { width: 1024, height: 1024 });
  assert.equal(refl.getRenderTarget().width, 1024);
  assert.equal(refl.getBlurRenderTarget().width, 256);
  assert.equal(refl.getWideBlurRenderTarget().width, 128);

  // Render pass on Ortho & Perspective: zero renderer.clippingPlanes.length mutation + blur passes execute
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const orthoCam = new THREE.OrthographicCamera(-50, 50, 50, -50, -500, 500);
  orthoCam.position.set(40, 40, 40);
  orthoCam.lookAt(0, 0, 0);
  orthoCam.updateMatrixWorld(true);
  refl.rotation.x = -Math.PI / 2;
  refl.updateMatrixWorld(true);

  const clipRef = mockRenderer.clippingPlanes;
  refl.onBeforeRender(/** @type {any} */ (mockRenderer), scene, orthoCam);
  assert.equal(mockRenderer.clippingPlanes, clipRef);
  assert.equal(mockRenderer.clippingPlanes.length, 0);
  assert.equal(mockRenderer._passes.length, 8, '1 scene reflection + 7 Dual-Kawase pyramid passes');
  assert.ok(mockRenderer._passes.every((p) => p.clipCount === 0));

  const perspCam = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000);
  perspCam.position.set(40, 40, 40);
  perspCam.lookAt(0, 0, 0);
  perspCam.updateMatrixWorld(true);
  refl.onBeforeRender(/** @type {any} */ (mockRenderer), scene, perspCam);
  assert.equal(mockRenderer.clippingPlanes.length, 0);

  // Z-up & X-up floor orientations: virtual camera up remains finite and non-collinear with normal in top-down Z-up
  const box = new THREE.Box3(new THREE.Vector3(-10, -10, 5), new THREE.Vector3(10, 10, 25));
  for (const axisId of ['Z', 'X', '-Z']) {
    const frame = computeFloorFrameForBox(box, axisId, null);
    refl.position.copy(frame.position);
    refl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), frame.normal);
    refl.updateMatrixWorld(true);

    const topCam = new THREE.OrthographicCamera(-40, 40, 40, -40, -500, 500);
    topCam.position.copy(frame.position).addScaledVector(frame.normal, 80);
    // Pick perpendicular screen up so topCam.lookAt is well-defined, or simulate Z-up iso/top
    topCam.up.set(axisId === 'X' ? 0 : 0, axisId === 'X' ? 1 : 1, 0);
    if (Math.abs(topCam.up.dot(frame.normal)) > 0.99) topCam.up.set(0, 0, 1);
    topCam.lookAt(frame.position);
    topCam.updateMatrixWorld(true);

    refl.onBeforeRender(/** @type {any} */ (mockRenderer), scene, topCam);
    const virtOrtho = refl.getVirtualCameras().orthographic;
    const crossLen = new THREE.Vector3().crossVectors(virtOrtho.up, frame.normal).length();
    assert.ok(crossLen > 0.1, `${axisId} top-down virtual camera up stays non-collinear with floor normal`);
    for (let i = 0; i < 16; i++) {
      assert.ok(Number.isFinite(virtOrtho.matrixWorldInverse.elements[i]), `${axisId} virtual matrixWorldInverse finite`);
    }
  }

  refl.dispose();
});

// =============================================================
// 3. RealView v3: envRotation, MeshPhysicalMaterial upgrade & lossless restore, Z-up floor, alpha shadow-catcher
// =============================================================
test('realViewEngine: setEnvRotation, MeshPhysicalMaterial upgrade & lossless restore, Z-up floor, alpha shadow catcher', async () => {
  const THREE = await import('three');
  const { createRealViewEngine } = await renderMod('realViewEngine.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const modelGroup = new THREE.Group();

  const metalBody = createCubeBody(THREE, 0, 'SteelBracket', 20, [0, 10, 0], { metalness: 0.35, roughness: 0.34 });
  const origMetalMat = metalBody.material;
  const polymerBody = createCubeBody(THREE, 1, 'AbsHousing', 16, [25, 8, 12], { metalness: 0.03, roughness: 0.48 }, {
    materialPreset: 'ABS Polymer'
  });
  polymerBody.mesh.userData.hasCustomMaterial = true;
  const origPolymerMat = polymerBody.material;
  const glassBody = createCubeBody(THREE, 2, 'AcrylicLens', 12, [-25, 6, 30], {
    metalness: 0.04,
    roughness: 0.08,
    opacity: 0.62,
    transparent: true
  }, { materialPreset: 'Acrylic / PMMA' });
  glassBody.mesh.userData.hasCustomMaterial = true;
  const origGlassMat = glassBody.material;

  const bodies = [metalBody, polymerBody, glassBody];
  for (const b of bodies) modelGroup.add(b.mesh);
  scene.add(modelGroup);
  store.set('modelBodies', bodies, { silent: true });

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
  const rimLight = new THREE.DirectionalLight(0xe2e8f0, 0.38);
  scene.add(keyLight);
  scene.add(keyLight.target);
  scene.add(rimLight);

  const upAxisCtrl = createUpAxisController(store);
  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getUpAxisController: () => upAxisCtrl,
    getLights: () => ({ ambientLight: null, keyLight, fillLight: null, rimLight })
  });

  // Activate RealView -> MeshPhysicalMaterial upgrade
  rv.toggleRealViewMode(true);
  assert.equal(rv.isActive(), true);

  assert.equal(metalBody.mesh.material.isMeshPhysicalMaterial, true, 'metal upgraded to MeshPhysicalMaterial');
  assert.equal(metalBody.material, metalBody.mesh.material, 'body.material synced');
  near(metalBody.mesh.material.clearcoat, 0.14);
  near(metalBody.mesh.material.clearcoatRoughness, 0.18);
  near(metalBody.mesh.material.envMapIntensity, 2.3);
  near(metalBody.mesh.material.anisotropy, 0.35);

  assert.equal(polymerBody.mesh.material.isMeshPhysicalMaterial, true, 'polymer upgraded to MeshPhysicalMaterial');
  near(polymerBody.mesh.material.sheen, 0.18);
  near(polymerBody.mesh.material.sheenRoughness, 0.55);

  assert.equal(glassBody.mesh.material.isMeshPhysicalMaterial, true, 'transparent part upgraded to MeshPhysicalMaterial');
  near(glassBody.mesh.material.ior, 1.49);
  near(glassBody.mesh.material.specularIntensity, 0.85);
  assert.ok(glassBody.mesh.material.reflectivity > 0.45);
  near(glassBody.mesh.material.clearcoat, 0.85);

  // Studio controls: envRotation sweeps scene.environmentRotation & keyLight/rimLight azimuth
  const keyPos0 = keyLight.position.clone();
  const rimPos0 = rimLight.position.clone();
  assert.equal(rv.setEnvRotation(90), 90);
  assert.equal(rv.getEnvRotation(), 90);
  near(scene.environmentRotation.y, Math.PI / 2, 1e-4);
  assert.ok(keyLight.position.distanceTo(keyPos0) > 1.0, 'keyLight rotates in lockstep with envRotation');
  assert.ok(rimLight.position.distanceTo(rimPos0) > 1.0, 'rimLight rotates in lockstep with envRotation');

  assert.equal(rv.setFloorReflectivity(0.65), 0.65);
  near(rv.getFloorObjects().realViewReflector.material.uniforms.uReflectivity.value, 0.65);
  assert.equal(rv.setFloorBlur(0.70), 0.70);
  near(rv.getFloorObjects().realViewReflector.getBlurStrength(), 0.70);
  assert.equal(rv.setShadowSoftness(0.85), 0.85);
  assert.ok(keyLight.shadow.radius > 4.0);
  assert.equal(rv.setExposureOverride(1.55), 1.55);
  near(mockRenderer.toneMappingExposure, 1.55);
  assert.equal(rv.setExposureOverride(null), null);

  // Z-up floor placement along minZ
  upAxisCtrl.setMode('Z');
  const boxZ = new THREE.Box3().setFromObject(modelGroup);
  const { realViewReflector, realViewFloorDisc, groundShadowPlane } = rv.getFloorObjects();
  near(realViewReflector.position.z, boxZ.min.z - 0.015, 1e-4);
  near(realViewFloorDisc.position.z, boxZ.min.z - 0.010, 1e-4);
  near(groundShadowPlane.position.z, boxZ.min.z - 0.005, 1e-4);
  const reflNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(realViewReflector.quaternion);
  near(reflNormal.z, 1.0, 1e-4);

  // Alpha Shadow-Catcher API
  assert.equal(rv.configureAlphaShadowCatcher(true), true);
  assert.equal(realViewReflector.visible, false, 'reflector hidden during alpha shadow catcher');
  assert.equal(realViewFloorDisc.visible, false, 'floor disc hidden during alpha shadow catcher');
  assert.equal(groundShadowPlane.visible, true, 'shadow catcher plane stays visible');
  assert.equal(scene.background, null, 'background cleared for transparent PNG cutout');

  assert.equal(rv.configureAlphaShadowCatcher(false), false);
  assert.equal(realViewReflector.visible, true, 'reflector visibility restored');
  assert.equal(realViewFloorDisc.visible, true, 'floor disc visibility restored');
  assert.ok(scene.background && scene.background.isTexture, 'RealView gradient backdrop restored');

  // Deactivate RealView -> lossless restore of original MeshStandardMaterial instances & attributes
  rv.toggleRealViewMode(false);
  assert.equal(rv.isActive(), false);
  assert.equal(metalBody.mesh.material, origMetalMat);
  assert.equal(metalBody.material, origMetalMat);
  near(origMetalMat.metalness, 0.35);
  near(origMetalMat.roughness, 0.34);
  near(origMetalMat.envMapIntensity, 1.0);
  assert.equal(polymerBody.mesh.material, origPolymerMat);
  near(origPolymerMat.metalness, 0.03);
  near(origPolymerMat.roughness, 0.48);
  assert.equal(glassBody.mesh.material, origGlassMat);
  near(origGlassMat.opacity, 0.62);

  rv.dispose();
});

// =============================================================
// 4. SSAO / GTAO Pipeline: View-Space Normal Buffer, 16-tap Multi-Radius GTAO, Bypass & Offscreen Resize/Restore
// =============================================================
test('ssaoPipeline: True View-Space Normal buffer + 16-tap GTAO shaders + bypass + offscreen target resize/restore', async () => {
  const THREE = await import('three');
  const {
    createSsaoPipeline,
    SSAO_OCCLUSION_FRAGMENT_SHADER,
    SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER
  } = await renderMod('ssaoPipeline.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('tNormal'), 'GTAO samples view-space normal buffer');
  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('uHasNormalTex'), 'GTAO supports normal-buffer toggle');
  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('i < 16'), 'GTAO runs 16 golden-angle taps');
  assert.ok(SSAO_OCCLUSION_FRAGMENT_SHADER.includes('2.39996323'), 'GTAO uses golden-angle rotation');
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('tNormal'), 'bilateral composite is normal-aware');
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('#include <tonemapping_fragment>'));
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('#include <colorspace_fragment>'));

  const store = createCadStore();
  const ssao = createSsaoPipeline({ store });
  const mockRenderer = createMockRenderer(true, 4);
  mockRenderer.setSize(1280, 800);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000);

  ssao.setEnabled(true);
  const ok = ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, camera, { displayMode: 'shaded_edges' });
  assert.equal(ok, true);

  const { msaaColorTarget, depthPrepassTarget, normalPrepassTarget, aoTarget } = ssao.getTargets();
  assert.ok(normalPrepassTarget, 'normalPrepassTarget allocated');
  assert.equal(normalPrepassTarget.samples, 0);
  assert.equal(msaaColorTarget.samples, 4);
  assert.equal(msaaColorTarget.depthTexture, null);
  assert.equal(msaaColorTarget.width, 1280);
  assert.equal(msaaColorTarget.height, 800);

  // Verify normal override material pass ran with DoubleSide MeshNormalMaterial
  const normalPass = mockRenderer._passes.find((p) => p.overrideMaterial && p.overrideMaterial.isMeshNormalMaterial);
  assert.ok(normalPass, 'MeshNormalMaterial override pass executed');
  assert.equal(normalPass.overrideMaterial.side, THREE.DoubleSide);

  // Bypass on wireframe & hlr
  assert.equal(ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, camera, { displayMode: 'wireframe' }), false);
  assert.equal(ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, camera, { displayMode: 'hlr' }), false);

  // Offscreen high-res render scales targets to 2048x1536 during render and restores 1280x800 cleanly afterward
  mockRenderer._passes.length = 0;
  const offscreenTarget = new THREE.WebGLRenderTarget(2048, 1536);
  const offOk = ssao.renderOffscreen(/** @type {any} */ (mockRenderer), scene, camera, offscreenTarget, {
    width: 2048,
    height: 1536,
    displayMode: 'shaded_edges'
  });
  assert.equal(offOk, true);
  assert.ok(mockRenderer._passes.some((p) => p.target === aoTarget && p.targetWidth === 2048 && p.targetHeight === 1536));
  assert.equal(msaaColorTarget.width, 1280, 'viewport width restored after renderOffscreen');
  assert.equal(msaaColorTarget.height, 800, 'viewport height restored after renderOffscreen');
  assert.equal(normalPrepassTarget.width, 1280);
  assert.equal(depthPrepassTarget.width, 1280);

  offscreenTarget.dispose();
  ssao.dispose();
});

// =============================================================
// 5. DisplayModes: xray_all, 4 Matcap Presets, Zebra frequency & orientation
// =============================================================
test('displayModes: xray_all Fresnel shader + 4 Matcap presets + Zebra frequency/orientation', async () => {
  const THREE = await import('three');
  const {
    VALID_DISPLAY_MODES,
    MATCAP_PRESETS,
    createDisplayModes,
    getXrayDisplayMaterial
  } = await renderMod('displayModes.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.equal(VALID_DISPLAY_MODES.includes('xray_all'), true);
  assert.deepEqual([...MATCAP_PRESETS], ['industrial_clay', 'red_wax', 'chrome_inspect', 'studio_ceramic']);

  const store = createCadStore();
  const body = createCubeBody(THREE, 0, 'PartA', 20);
  const clipPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

  const dm = createDisplayModes({
    store,
    getModelBodies: () => [body],
    getActiveSectionPlanes: () => [clipPlane]
  });

  // X-Ray All mode
  assert.equal(dm.setDisplayMode('xray_all'), 'xray_all');
  const xrayMat = getXrayDisplayMaterial(false);
  assert.equal(body.mesh.material, xrayMat);
  assert.equal(xrayMat.userData.isXrayDisplayShader, true);
  assert.equal(xrayMat.transparent, true);
  assert.equal(xrayMat.depthWrite, false);
  assert.equal(xrayMat.clipping, true);
  assert.equal(xrayMat.clippingPlanes.length, 1);

  // 4 Matcap presets update shader uniforms cleanly
  assert.equal(dm.setDisplayMode('matcap'), 'matcap');
  const seenBaseHex = new Set();
  for (const preset of MATCAP_PRESETS) {
    assert.equal(dm.setMatcapPreset(preset), preset);
    assert.equal(dm.getMatcapPreset(), preset);
    seenBaseHex.add(body.mesh.material.uniforms.uClayBase.value.getHexString());
  }
  assert.equal(seenBaseHex.size, 4, 'all 4 Matcap presets have distinct base colors');
  assert.equal(dm.setMatcapPreset('invalid_preset'), null);

  // Zebra frequency & orientation
  assert.equal(dm.setDisplayMode('zebra'), 'zebra');
  const zOpts = dm.setZebraOptions({ frequency: 36, orientation: 'vertical' });
  assert.deepEqual(zOpts, { frequency: 36, orientation: 'vertical' });
  assert.deepEqual(dm.getZebraOptions(), { frequency: 36, orientation: 'vertical' });
  assert.equal(body.mesh.material.uniforms.uStripeFreq.value, 36);
  assert.equal(body.mesh.material.uniforms.uOrientation.value, 1.0);

  dm.setZebraOptions({ orientation: 'horizontal' });
  assert.equal(body.mesh.material.uniforms.uOrientation.value, 0.0);

  // Roundtrip back to shaded_edges restores body.material
  assert.equal(dm.setDisplayMode('shaded_edges'), 'shaded_edges');
  assert.equal(body.mesh.material, body.material);

  dm.dispose();
});

// =============================================================
// 6. MaterialsEngine: 3D Print Cost Estimator & Sorted Assembly Mass Breakdown
// =============================================================
test('materialsEngine: setFilamentPricePerKg, getPrintMetrics().estimatedCost & sorted getAssemblyMassBreakdown()', async () => {
  const THREE = await import('three');
  const { createMaterialsEngine } = await renderMod('materialsEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const matEng = createMaterialsEngine({ store });

  assert.equal(matEng.setFilamentPricePerKg(32), 32);
  assert.equal(matEng.getFilamentPricePerKg(), 32);

  // 100,000 mm^3 (100 cm^3) at 1.24 g/cm^3, 100% infill = 124 g = 0.124 kg -> $3.968
  const printMetrics = matEng.getPrintMetrics(100000, 1.24, 100, 'mm');
  near(printMetrics.massGrams, 124.0, 1e-6);
  near(printMetrics.estimatedCost, 0.124 * 32, 1e-6);
  assert.equal(printMetrics.formatted.cost, '$3.97');

  // Assembly mass breakdown sorted descending & summing to 100%
  const bodies = [
    createCubeBody(THREE, 1, 'LightCap', 10, [0, 0, 0], {}, {
      materialPreset: 'ABS Polymer',
      materialDensity: 1.04,
      visible: false,
      data: { volumeMm3: 10000 } // 10 cm^3 * 1.04 = 10.4 g
    }),
    createCubeBody(THREE, 2, 'HeavyBlock', 20, [0, 0, 0], {}, {
      materialPreset: 'Carbon Steel 1018',
      materialDensity: 7.85,
      visible: true,
      data: { volumeMm3: 20000 } // 20 cm^3 * 7.85 = 157.0 g
    }),
    createCubeBody(THREE, 3, 'MidPlate', 15, [0, 0, 0], {}, {
      materialPreset: 'Aluminum 6061-T6',
      materialDensity: 2.70,
      visible: true,
      data: { volumeMm3: 15000 } // 15 cm^3 * 2.70 = 40.5 g
    })
  ];
  store.set('modelBodies', bodies, { silent: true });

  const breakdown = matEng.getAssemblyMassBreakdown();
  assert.equal(breakdown.length, 3);
  assert.equal(breakdown[0].name, 'HeavyBlock');
  assert.equal(breakdown[1].name, 'MidPlate');
  assert.equal(breakdown[2].name, 'LightCap');
  assert.equal(breakdown[2].visible, false);
  assert.equal(breakdown[0].visible, true);

  near(breakdown[0].massGrams, 157.0, 1e-6);
  near(breakdown[1].massGrams, 40.5, 1e-6);
  near(breakdown[2].massGrams, 10.4, 1e-6);

  const pctSum = breakdown.reduce((s, r) => s + r.percentOfTotal, 0);
  near(pctSum, 100.0, 1e-6);
});

// =============================================================
// 7. RealView Regressions: UV-less Anisotropy NaN Guard, SSAO Prepass Floor Isolation,
//    Reflector Transparent Model-Only Pass & refreshModelMaterials()
// =============================================================
test('realView regressions: UV-less CAD anisotropy guard, SSAO floor isolation, reflector override/bg guard & renderOrder', async () => {
  const THREE = await import('three');
  const { createRealViewEngine } = await renderMod('realViewEngine.js');
  const { Reflector, ReflectorShader } = await renderMod('reflector.js');
  const { createSsaoPipeline, SSAO_OCCLUSION_FRAGMENT_SHADER } = await renderMod('ssaoPipeline.js');
  const { createCadStore } = await coreMod('cadStore.js');

  // 1. UV-less CAD BufferGeometry must force anisotropy = 0 to prevent Three.js USE_ANISOTROPY NaN black shading
  const store = createCadStore();
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const modelGroup = new THREE.Group();

  const uvLessGeom = new THREE.BufferGeometry();
  uvLessGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 20, 0, 0, 0, 20, 0]), 3));
  uvLessGeom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  const uvLessMat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.4, roughness: 0.3 });
  const uvLessMesh = new THREE.Mesh(uvLessGeom, uvLessMat);
  uvLessMesh.name = 'STEP_UVLess_Body';
  modelGroup.add(uvLessMesh);
  const bodies = [{ id: 1, name: 'STEP_UVLess_Body', mesh: uvLessMesh, material: uvLessMat, visible: true }];
  scene.add(modelGroup);

  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getLights: () => ({ ambientLight: null, keyLight: null, fillLight: null, rimLight: null })
  });

  rv.toggleRealViewMode(true);
  assert.equal(uvLessMesh.material.isMeshPhysicalMaterial, true);
  assert.equal(uvLessMesh.material.anisotropy, 0, 'UV-less CAD mesh must keep anisotropy=0');

  // Floor renderOrder determinism & toneMapped=false on studio pool disc
  const { realViewFloorDisc, realViewReflector, groundShadowPlane } = rv.getFloorObjects();
  assert.ok(realViewFloorDisc && realViewReflector && groundShadowPlane);
  assert.equal(realViewFloorDisc.material.toneMapped, false, 'studio pool disc avoids AgX mismatch');
  assert.ok(realViewFloorDisc.renderOrder < realViewReflector.renderOrder);
  assert.ok(realViewReflector.renderOrder < groundShadowPlane.renderOrder);

  // 2. Loading a new UV-less body while RealView is active -> refreshModelMaterials upgrades it cleanly
  modelGroup.remove(uvLessMesh);
  const nextGeom = new THREE.BufferGeometry();
  nextGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 15, 0, 0, 0, 15, 0]), 3));
  nextGeom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  const nextMat = new THREE.MeshStandardMaterial({ color: 0xd0d4dc, metalness: 0.35, roughness: 0.32 });
  const nextMesh = new THREE.Mesh(nextGeom, nextMat);
  modelGroup.add(nextMesh);
  bodies.length = 0;
  bodies.push({ id: 2, name: 'Reloaded_STEP_Body', mesh: nextMesh, material: nextMat, visible: true });

  rv.refreshModelMaterials();
  assert.equal(nextMesh.material.isMeshPhysicalMaterial, true, 'reloaded CAD mesh upgraded while RealView active');
  assert.equal(nextMesh.material.anisotropy, 0, 'reloaded UV-less CAD mesh keeps anisotropy=0');

  // 3. Reflector skips scene.overrideMaterial, hides floor siblings, clears background, uses LinearSRGBColorSpace
  const refl = new Reflector(new THREE.CircleGeometry(100, 16), { textureWidth: 256, textureHeight: 256 });
  refl.rotation.x = -Math.PI / 2;
  refl.position.set(0, -0.015, 0);
  refl.updateMatrixWorld(true);
  const reflScene = new THREE.Scene();
  const savedBg = new THREE.Color(0x112233);
  reflScene.background = savedBg;
  const siblingDisc = new THREE.Mesh(new THREE.CircleGeometry(100, 8), new THREE.MeshBasicMaterial());
  siblingDisc.name = 'realview_floor_disc';
  const siblingShadow = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), new THREE.MeshBasicMaterial());
  siblingShadow.name = 'realview_ground_shadow_plane';
  reflScene.add(refl, siblingDisc, siblingShadow);

  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  cam.position.set(50, 50, 50);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  const reflPassSnapshots = [];
  const origRender = mockRenderer.render.bind(mockRenderer);
  mockRenderer.render = (s, c) => {
    reflPassSnapshots.push({
      bg: s.background,
      discVisible: siblingDisc.visible,
      shadowVisible: siblingShadow.visible
    });
    origRender(s, c);
  };

  // Override material guard -> zero passes
  reflScene.overrideMaterial = new THREE.MeshDepthMaterial();
  refl.onBeforeRender(/** @type {any} */ (mockRenderer), reflScene, cam);
  assert.equal(reflPassSnapshots.length, 0, 'Reflector skips rendering when scene.overrideMaterial is active');
  reflScene.overrideMaterial = null;

  // Normal pass -> clears background & hides siblings during reflection, then restores all
  refl.onBeforeRender(/** @type {any} */ (mockRenderer), reflScene, cam);
  assert.ok(reflPassSnapshots.length >= 1);
  assert.equal(reflPassSnapshots[0].bg, null, 'Reflector renders model-only pass with scene.background=null');
  assert.equal(reflPassSnapshots[0].discVisible, false, 'Reflector hides realview_floor_disc during pass');
  assert.equal(reflPassSnapshots[0].shadowVisible, false, 'Reflector hides realview_ground_shadow_plane during pass');
  assert.equal(reflScene.background, savedBg, 'Reflector restores scene.background');
  assert.equal(siblingDisc.visible, true, 'Reflector restores realview_floor_disc visibility');
  assert.equal(siblingShadow.visible, true, 'Reflector restores realview_ground_shadow_plane visibility');
  assert.equal(refl.getRenderTarget().texture.colorSpace, THREE.LinearSRGBColorSpace);
  assert.equal(refl.getBlurRenderTarget().texture.colorSpace, THREE.LinearSRGBColorSpace);
  assert.ok(ReflectorShader.fragmentShader.includes('reflCoverage <= 0.002'));

  // 4. SSAO hides RealView floor meshes & helpers during depth/normal prepasses and keeps dFdx/taps in uniform flow (zero X3595)
  const dFdxIdx = SSAO_OCCLUSION_FRAGMENT_SHADER.indexOf('dFdx(');
  const bgMaskIdx = SSAO_OCCLUSION_FRAGMENT_SHADER.indexOf('step(0.99995, centerRaw)');
  assert.ok(dFdxIdx > 0 && bgMaskIdx > dFdxIdx, 'dFdx runs in uniform flow before branchless background mask');
  assert.ok(!/\bcontinue\s*;/.test(SSAO_OCCLUSION_FRAGMENT_SHADER), 'GTAO loop must stay branchless (zero continue statements / X3595)');
  assert.ok(!/\breturn\s*;/.test(SSAO_OCCLUSION_FRAGMENT_SHADER), 'GTAO shader must avoid early return before texture2D taps (zero X3595)');

  const ssao = createSsaoPipeline({ store });
  ssao.setEnabled(true);
  const ssaoScene = new THREE.Scene();
  const solidPart = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const rvFloor = new THREE.Mesh(new THREE.CircleGeometry(50, 8), new THREE.MeshBasicMaterial());
  rvFloor.name = 'realview_floor_disc';
  const rvShadow = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.MeshBasicMaterial());
  rvShadow.name = 'realview_ground_shadow_plane';
  const grid = new THREE.GridHelper(100, 10);
  const edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  ssaoScene.add(solidPart, rvFloor, rvShadow, grid, edgeLines);

  const ssaoVisLog = [];
  mockRenderer.render = (s, c) => {
    if (s === ssaoScene && s.overrideMaterial) {
      ssaoVisLog.push({
        solid: solidPart.visible,
        rvFloor: rvFloor.visible,
        rvShadow: rvShadow.visible,
        grid: grid.visible,
        edges: edgeLines.visible
      });
    }
    origRender(s, c);
  };

  ssao.renderFrame(/** @type {any} */ (mockRenderer), ssaoScene, cam, { displayMode: 'shaded_edges' });
  assert.equal(ssaoVisLog.length, 2, 'depth + normal override passes executed');
  for (const snap of ssaoVisLog) {
    assert.equal(snap.solid, true, 'solid CAD mesh stays visible in depth/normal prepass');
    assert.equal(snap.rvFloor, false, 'realview_floor_disc hidden in depth/normal prepass');
    assert.equal(snap.rvShadow, false, 'realview_ground_shadow_plane hidden in depth/normal prepass');
    assert.equal(snap.grid, false, 'GridHelper hidden in depth/normal prepass');
    assert.equal(snap.edges, false, 'LineSegments hidden in depth/normal prepass');
  }
  assert.equal(rvFloor.visible, true, 'realview_floor_disc restored after SSAO frame');
  assert.equal(rvShadow.visible, true, 'realview_ground_shadow_plane restored after SSAO frame');
  assert.equal(grid.visible, true, 'GridHelper restored after SSAO frame');
  assert.equal(edgeLines.visible, true, 'LineSegments restored after SSAO frame');

  refl.dispose();
  ssao.dispose();
  rv.dispose();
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
  console.log(`\nWebGL2 RealView v3 & PBR Pro Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
