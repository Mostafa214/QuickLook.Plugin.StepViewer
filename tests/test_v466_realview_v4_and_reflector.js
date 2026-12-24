/**
 * QuickLook CAD Studio v4.6.6 - RealView v4, Depth-Driven Dual-Kawase Fresnel Reflector,
 * Baked Contact AO, Geometric Studio PMREM, Smart Metallic/Dielectric PBR & Highlight-Safe GTAO Tests
 * Run: node tests/test_v466_realview_v4_and_reflector.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
        overrideMaterial: scene ? scene.overrideMaterial : null,
        clipCount: this.clippingPlanes.length
      });
    },
    dispose() {},
    _passes: renderedPasses
  };
}

test('reflector v2: depth optical height, Schlick Fresnel, 3-tier Dual-Kawase & hides edges/contact AO', async () => {
  const THREE = await import('three');
  const { Reflector, ReflectorShader } = await renderMod('reflector.js');

  const fsSrc = ReflectorShader.fragmentShader;
  assert.ok(fsSrc.includes('tDepth'), 'uses tDepth for optical height');
  assert.ok(fsSrc.includes('uFresnelF0'), 'uses uFresnelF0 for physical Fresnel');
  assert.ok(fsSrc.includes('tBlurWide'), 'samples wide tier blur target');
  assert.ok(fsSrc.includes('uDepthFalloff'), 'uses exponential uDepthFalloff');
  assert.ok(fsSrc.includes('pow(1.0 - NoV, 4.0)'), 'computes physical Schlick Fresnel');
  assert.ok(fsSrc.includes('0.78'), 'caps max reflection alpha at <= 0.78');

  const refl = new Reflector(new THREE.CircleGeometry(100, 16), {
    textureWidth: 1024,
    textureHeight: 640,
    fresnelF0: 0.24,
    depthFalloff: 1.55,
    floorGrainStrength: 0.01
  });

  assert.ok(refl.getRenderTarget().depthTexture, 'attaches DepthTexture to reflection renderTarget');
  assert.equal(refl.getRenderTarget().depthTexture.format, THREE.DepthFormat);
  assert.equal(refl.getBlurMip1Target().width, 512);
  assert.equal(refl.getBlurMip1Target().height, 320);
  assert.equal(refl.getBlurRenderTarget().width, 256);
  assert.equal(refl.getBlurRenderTarget().height, 160);
  assert.equal(refl.getWideBlurRenderTarget().width, 128);
  assert.equal(refl.getWideBlurRenderTarget().height, 80);

  const scene = new THREE.Scene();
  const edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  const overlayLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
  const edgeMeshFlagged = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshBasicMaterial());
  edgeMeshFlagged.userData.isEdgeOverlay = true;
  const bakedAo = new THREE.Mesh(new THREE.PlaneGeometry(50, 50), new THREE.MeshBasicMaterial());
  bakedAo.name = 'realview_baked_contact_ao';
  const solidMesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  scene.add(refl, edgeLines, overlayLine, edgeMeshFlagged, bakedAo, solidMesh);

  refl.rotation.x = -Math.PI / 2;
  refl.updateMatrixWorld(true);
  const cam = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000);
  cam.position.set(40, 40, 40);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();

  const mockRenderer = createMockRenderer(true, 4);
  const visSnaps = [];
  const origRender = mockRenderer.render.bind(mockRenderer);
  mockRenderer.render = (s, c) => {
    if (s === scene) {
      visSnaps.push({
        solid: solidMesh.visible,
        edgeLines: edgeLines.visible,
        overlayLine: overlayLine.visible,
        edgeMeshFlagged: edgeMeshFlagged.visible,
        bakedAo: bakedAo.visible
      });
    }
    origRender(s, c);
  };

  refl.onBeforeRender(/** @type {any} */ (mockRenderer), scene, cam);
  assert.equal(visSnaps.length, 1);
  assert.equal(visSnaps[0].solid, true);
  assert.equal(visSnaps[0].edgeLines, false);
  assert.equal(visSnaps[0].overlayLine, false);
  assert.equal(visSnaps[0].edgeMeshFlagged, false);
  assert.equal(visSnaps[0].bakedAo, false);

  assert.equal(edgeLines.visible, true);
  assert.equal(overlayLine.visible, true);
  assert.equal(edgeMeshFlagged.visible, true);
  assert.equal(bakedAo.visible, true);

  refl.dispose();
});

test('reflector v2: setResolution(2048, 1280) resizes and disposes all 6 targets without leaks', async () => {
  const THREE = await import('three');
  const { Reflector } = await renderMod('reflector.js');

  const refl = new Reflector(new THREE.CircleGeometry(100, 16), {
    textureWidth: 1024,
    textureHeight: 640
  });

  const rt0 = refl.getRenderTarget();
  const dt0 = rt0.depthTexture;
  const mip1 = refl.getBlurMip1Target();
  const mid = refl.getBlurRenderTarget();
  const wide = refl.getWideBlurRenderTarget();

  let disposed = 0;
  for (const obj of [rt0, dt0, mip1, mid, wide]) {
    const orig = obj.dispose.bind(obj);
    obj.dispose = () => { disposed++; orig(); };
  }

  assert.deepEqual(refl.setResolution(2048, 1280), { width: 2048, height: 1280 });
  assert.equal(disposed, 5, 'renderTarget, depthTexture, blurMip1, blurRenderTarget, and blurWideTarget disposed');
  assert.equal(refl.getRenderTarget().width, 2048);
  assert.equal(refl.getRenderTarget().height, 1280);
  assert.equal(refl.getBlurMip1Target().width, 1024);
  assert.equal(refl.getBlurMip1Target().height, 640);
  assert.equal(refl.getBlurRenderTarget().width, 512);
  assert.equal(refl.getBlurRenderTarget().height, 320);
  assert.equal(refl.getWideBlurRenderTarget().width, 256);
  assert.equal(refl.getWideBlurRenderTarget().height, 160);
  assert.ok(refl.getRenderTarget().depthTexture, 'new depthTexture attached after resize');

  refl.dispose();
});

test('realViewEngine v4: showroom glossy vs satin presets, geometric PMREM scene & baked contact AO', async () => {
  const THREE = await import('three');
  const { REALVIEW_SCENE_PRESETS, buildStudioPmremScene, createRealViewEngine } = await renderMod('realViewEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const showroom = REALVIEW_SCENE_PRESETS.showroom;
  assert.ok(showroom.floorBlur <= 0.18, `showroom floorBlur=${showroom.floorBlur}`);
  assert.ok(showroom.reflectivity >= 0.50, `showroom reflectivity=${showroom.reflectivity}`);
  assert.ok(showroom.fresnelF0 >= 0.20, `showroom fresnelF0=${showroom.fresnelF0}`);

  const satinIds = ['industrial_dark', 'sw_studio_light', 'warm_workshop', 'white_cyclorama'];
  for (const id of satinIds) {
    const p = REALVIEW_SCENE_PRESETS[id];
    assert.ok(p.floorBlur >= 0.48 && p.floorBlur <= 0.58, `${id} satin floorBlur=${p.floorBlur}`);
    assert.ok(showroom.floorBlur < p.floorBlur, `showroom blur < ${id}`);
    assert.ok(showroom.reflectivity > p.reflectivity, `showroom reflectivity > ${id}`);
    assert.ok(showroom.fresnelF0 > p.fresnelF0, `showroom fresnelF0 > ${id}`);
    assert.ok(typeof p.contactAoOpacity === 'number' && p.contactAoOpacity > 0.2);

    const studioScene = buildStudioPmremScene(id);
    assert.equal(studioScene.isScene, true);
    let softboxes = 0;
    let gobos = 0;
    studioScene.traverse((obj) => {
      if (obj.userData?.isSoftboxPanel) softboxes++;
      if (obj.userData?.isNegativeFillGobo) gobos++;
    });
    assert.ok(softboxes >= 5, `${id} studio lightbox has softbox panels (${softboxes})`);
    assert.ok(gobos >= 2, `${id} studio lightbox has negative-fill gobos (${gobos})`);
  }

  // Baked contact AO survives alpha shadow catcher and has correct renderOrder
  const store = createCadStore();
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const modelGroup = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial({ color: 0xb8c0cc }));
  mesh.position.y = 10;
  modelGroup.add(mesh);
  scene.add(modelGroup);

  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getModelBodies: () => [{ id: 1, name: 'Box', mesh, material: mesh.material, visible: true }],
    getLights: () => ({ ambientLight: null, keyLight: null, fillLight: null, rimLight: null })
  });

  rv.setRealViewScene('showroom', { enableRealView: true });
  const floor = rv.getFloorObjects();
  assert.ok(floor.bakedContactShadowPlane, 'bakedContactShadowPlane created');
  assert.equal(floor.bakedContactShadowPlane.name, 'realview_baked_contact_ao');
  assert.equal(floor.realViewReflector.getResolution().width, 1024);
  assert.equal(floor.realViewReflector.getResolution().height, 640);
  assert.equal(rv.configureAlphaShadowCatcher(true), true);
  assert.equal(floor.bakedContactShadowPlane.visible, true, 'baked contact AO stays visible in alpha shadow catcher');
  assert.equal(floor.groundShadowPlane.visible, true);

  rv.dispose();
});

test('realViewEngine v4: neutral gray -> metallic, saturated orange -> dielectric, UV-less anisotropy=0', async () => {
  const THREE = await import('three');
  const { createRealViewEngine } = await renderMod('realViewEngine.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const store = createCadStore();
  const scene = new THREE.Scene();
  const mockRenderer = createMockRenderer(true, 4);
  const modelGroup = new THREE.Group();

  const grayGeom = new THREE.BufferGeometry();
  grayGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]), 3));
  grayGeom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  const grayMesh = new THREE.Mesh(grayGeom, new THREE.MeshStandardMaterial({ color: 0xb8c0cc, metalness: 0.35, roughness: 0.34 }));

  const orangeMesh = new THREE.Mesh(
    new THREE.BoxGeometry(10, 10, 10),
    new THREE.MeshStandardMaterial({ color: 0xeb590d, metalness: 0.35, roughness: 0.34 })
  );

  modelGroup.add(grayMesh, orangeMesh);
  scene.add(modelGroup);

  const bodies = [
    { id: 1, name: 'AluminumBracket', mesh: grayMesh, material: grayMesh.material, visible: true },
    { id: 2, name: 'OrangeCover', mesh: orangeMesh, material: orangeMesh.material, visible: true }
  ];

  const rv = createRealViewEngine({
    store,
    getScene: () => scene,
    getRenderer: () => /** @type {any} */ (mockRenderer),
    getModelGroup: () => modelGroup,
    getModelBodies: () => bodies,
    getLights: () => ({ ambientLight: null, keyLight: null, fillLight: null, rimLight: null })
  });

  rv.toggleRealViewMode(true);

  assert.equal(grayMesh.material.isMeshPhysicalMaterial, true);
  assert.ok(grayMesh.material.metalness >= 0.65, `neutral gray metalness=${grayMesh.material.metalness}`);
  near(grayMesh.material.roughness, 0.22);
  assert.equal(grayMesh.material.anisotropy, 0, 'UV-less neutral gray keeps anisotropy=0');

  assert.equal(orangeMesh.material.isMeshPhysicalMaterial, true);
  assert.ok(orangeMesh.material.metalness <= 0.15, `saturated orange metalness=${orangeMesh.material.metalness}`);
  assert.ok(orangeMesh.material.clearcoat >= 0.30, `saturated orange clearcoat=${orangeMesh.material.clearcoat}`);
  near(orangeMesh.material.envMapIntensity, 1.85);
  assert.equal(orangeMesh.material.anisotropy, 0);

  rv.dispose();
});

test('ssaoPipeline v4: highlight-preserving GTAO composite & hides transparent/baked AO meshes', async () => {
  const THREE = await import('three');
  const { createSsaoPipeline, SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER } = await renderMod('ssaoPipeline.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('highlightProtect'));
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('smoothstep(0.65, 2.2, lum)'));
  assert.ok(SSAO_BILATERAL_COMPOSITE_FRAGMENT_SHADER.includes('aoTint'));

  const store = createCadStore();
  const ssao = createSsaoPipeline({ store });
  ssao.setEnabled(true);
  const mockRenderer = createMockRenderer(true, 4);
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(45, 1.6, 0.1, 1000);

  const solid = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
  const glass = new THREE.Mesh(
    new THREE.BoxGeometry(8, 8, 8),
    new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.45 })
  );
  const bakedAo = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshBasicMaterial());
  bakedAo.name = 'realview_baked_contact_ao';
  scene.add(solid, glass, bakedAo);

  const snaps = [];
  const origRender = mockRenderer.render.bind(mockRenderer);
  mockRenderer.render = (s, c) => {
    if (s === scene && s.overrideMaterial) {
      snaps.push({ solid: solid.visible, glass: glass.visible, bakedAo: bakedAo.visible });
    }
    origRender(s, c);
  };

  ssao.renderFrame(/** @type {any} */ (mockRenderer), scene, cam, { displayMode: 'shaded_edges' });
  assert.equal(snaps.length, 2);
  for (const snap of snaps) {
    assert.equal(snap.solid, true);
    assert.equal(snap.glass, false, 'transparent glass mesh hidden during GTAO depth/normal prepasses');
    assert.equal(snap.bakedAo, false, 'realview_baked_contact_ao hidden during GTAO depth/normal prepasses');
  }
  assert.equal(glass.visible, true);
  assert.equal(bakedAo.visible, true);

  ssao.dispose();
});

test('rendererCore v4: PCFShadowMap (no deprecation) & RealView auto edge softening', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'render', 'rendererCore.js'), 'utf8');
  assert.ok(!src.includes('PCFSoftShadowMap'), 'must not use deprecated THREE.PCFSoftShadowMap');
  assert.ok(src.includes('THREE.PCFShadowMap'), 'uses THREE.PCFShadowMap');
  assert.ok(src.includes('onRealViewToggled'), 'wires onRealViewToggled callback to refresh edge style');
  assert.ok(src.includes('realview_baked_contact_ao'), 'syncs baked contact AO visibility on HLR toggle');
  assert.ok(src.includes('rvSoft ? 0.40 : 0.85'), 'softens auto edgesMat opacity to 0.40 when RealView active');
});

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
  console.log(`\nRealView v4 & Reflector Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
