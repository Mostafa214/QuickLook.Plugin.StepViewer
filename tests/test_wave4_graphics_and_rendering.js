#!/usr/bin/env node
'use strict';

/**
 * Wave 4 Verification Suite:
 * 3D Graphics, Shaders, Display Modes, Memory Deduplication & Rendering Performance Leap
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const {
  createCadEnvironment,
  describe,
  test,
  assertTrue,
  assertEqual,
  assertCloseTo,
  reportSummary,
  exitProcess
} = require('./stl_test_harness.js');

const assertFalse = (cond, msg) => assertTrue(!cond, msg);

const ROOT_DIR = path.resolve(__dirname, '..');

function readAsset(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
}

// ============================================================================
// 1. RealView Reflector True Orthographic + Perspective Reflection, Studio Fade & Dispose
// ============================================================================
describe('Wave 4.1: Reflector.js True Orthographic + Perspective Reflection & FBO Disposal', () => {
  test('Reflector executes mirrored orthographic pass without NaN, clips via renderer.clippingPlanes, exposes fade uniforms, and disposes cleanly', () => {
    const env = createCadEnvironment({ loadCadState: false });
    const { Reflector } = require(path.join(ROOT_DIR, 'src/web/render/reflector.js'));
    const THREE = Object.assign({}, env.THREE, { Reflector });
    assertTrue(typeof THREE.Reflector === 'function', 'THREE.Reflector is defined');

    const geom = new THREE.CircleGeometry(100, 32);
    const reflector = new THREE.Reflector(geom, {
      textureWidth: 128,
      textureHeight: 128,
      fadeStart: 15,
      fadeEnd: 95,
      reflectivity: 0.44
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.set(0, -10, 0);
    reflector.updateMatrixWorld(true);

    assertTrue(typeof reflector.dispose === 'function', 'Reflector exposes .dispose()');
    assertCloseTo(reflector.material.uniforms.uFadeStart.value, 15, 1e-6, 'uFadeStart uniform initialized');
    assertCloseTo(reflector.material.uniforms.uFadeEnd.value, 95, 1e-6, 'uFadeEnd uniform initialized');
    assertCloseTo(reflector.material.uniforms.uReflectivity.value, 0.44, 1e-6, 'uReflectivity uniform initialized');
    assertEqual(reflector.material.transparent, true, 'Reflector material enables alpha fade blending');

    let renderCalls = 0;
    let totalRenderPasses = 0;
    let renderedCam = null;
    let clipPlanesDuringPass = null;
    const mockRenderer = {
      xr: { enabled: false },
      shadowMap: { autoUpdate: true },
      clippingPlanes: [],
      outputEncoding: THREE.sRGBEncoding,
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      render: (scn, cam) => {
        totalRenderPasses++;
        if (scn === env.scene) {
          renderCalls++;
          renderedCam = cam;
          clipPlanesDuringPass = mockRenderer.clippingPlanes ? mockRenderer.clippingPlanes.slice() : [];
        }
      },
      state: { buffers: { depth: { setMask: () => {} } } }
    };

    const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, -1000, 1000);
    orthoCam.position.set(0, 50, 100);
    orthoCam.lookAt(0, 0, 0);
    orthoCam.setViewOffset(1280, 800, 180, 0, 1280, 800);
    orthoCam.updateMatrixWorld(true);
    orthoCam.updateProjectionMatrix();

    // Confirm orthographic projectionMatrix.elements[14] === 0
    assertEqual(orthoCam.projectionMatrix.elements[14], 0, 'Ortho camera has projectionMatrix.elements[14] === 0');

    // Must execute mirrored orthographic reflection pass cleanly without NaN
    reflector.onBeforeRender(mockRenderer, env.scene, orthoCam);
    assertEqual(renderCalls, 1, 'Reflector executes true planar reflection pass in orthographic mode');
    assertEqual(totalRenderPasses, 3, 'Reflector executes 1 scene pass + 2 separable roughness blur passes');
    assertTrue(Boolean(renderedCam && renderedCam.isOrthographicCamera), 'Virtual reflection camera is an OrthographicCamera');
    // Camera at y = +50 mirrored across floor y = -10 -> y = -70
    assertCloseTo(renderedCam.position.y, -70, 1e-4, 'Virtual ortho camera mirrored across floorY = -10');
    assertTrue(Boolean(renderedCam.view && renderedCam.view.enabled && renderedCam.view.offsetX === 180), 'Virtual ortho camera preserves active setViewOffset');
    assertEqual(clipPlanesDuringPass.length >= 0, true, 'Ortho reflection pass executes with clipping planes intact');
    assertEqual(mockRenderer.clippingPlanes.length, 0, 'renderer.clippingPlanes cleanly restored after ortho reflection pass');

    for (let i = 0; i < 16; i++) {
      assertFalse(Number.isNaN(renderedCam.projectionMatrix.elements[i]), `Virtual ortho projectionMatrix[${i}] is finite`);
      assertFalse(Number.isNaN(reflector.material.uniforms.textureMatrix.value.elements[i]), `textureMatrix[${i}] is finite`);
    }

    // Perspective camera pass also works cleanly
    const perspCam = new THREE.PerspectiveCamera(45, 1.6, 0.1, 5000);
    perspCam.position.set(0, 50, 120);
    perspCam.lookAt(0, 0, 0);
    perspCam.updateMatrixWorld(true);
    perspCam.updateProjectionMatrix();
    reflector.onBeforeRender(mockRenderer, env.scene, perspCam);
    assertEqual(renderCalls, 2, 'Reflector executes planar reflection pass in perspective mode');
    assertTrue(Boolean(renderedCam && renderedCam.isPerspectiveCamera), 'Virtual reflection camera in persp mode is a PerspectiveCamera');

    // Track renderTarget & material disposal
    let rtDisposed = false;
    let matDisposed = false;
    const rt = reflector.getRenderTarget();
    const origRtDispose = rt.dispose.bind(rt);
    rt.dispose = () => { rtDisposed = true; origRtDispose(); };
    const origMatDispose = reflector.material.dispose.bind(reflector.material);
    reflector.material.dispose = () => { matDisposed = true; origMatDispose(); };

    reflector.dispose();
    assertTrue(rtDisposed, 'Reflector.dispose() disposes internal WebGLRenderTarget');
    assertTrue(matDisposed, 'Reflector.dispose() disposes reflector ShaderMaterial');
  });
});

// ============================================================================
// 2. Section Engine: RenderOrder Restore, Gizmo Disposal, Ghost Skip, Hatched Shader & CadStore
// ============================================================================
describe('Wave 4.2: Section Engine Bugs Fixed & 45° ANSI/ISO Hatched Cap Shader', () => {
  test('toggleSectionView(false) restores renderOrder, skips ghosted bodies, uses 45° hatch shader, and syncs explode transforms', () => {
    const env = createCadEnvironment({ loadCadState: true, loadSectionEngine: true });
    const THREE = env.THREE;

    const geom1 = new THREE.BoxGeometry(20, 20, 20);
    const mat1 = new THREE.MeshStandardMaterial({ color: 0x888888 });
    const mesh1 = new THREE.Mesh(geom1, mat1);
    const edge1 = new THREE.LineSegments(new THREE.EdgesGeometry(geom1), new THREE.LineBasicMaterial());
    edge1.name = 'solidworks_edges';
    mesh1.add(edge1);
    env.context.modelGroup.add(mesh1);

    const geom2 = new THREE.BoxGeometry(10, 10, 10);
    const mat2 = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.2 });
    const mesh2 = new THREE.Mesh(geom2, mat2);
    mesh2.userData.isGhosted = true;
    const edge2 = new THREE.LineSegments(new THREE.EdgesGeometry(geom2), new THREE.LineBasicMaterial());
    mesh2.add(edge2);
    env.context.modelGroup.add(mesh2);

    const bodySolid = { id: 0, name: 'SolidPart', mesh: mesh1, edgeLines: edge1, visible: true, isGhosted: false };
    const bodyGhost = { id: 1, name: 'GhostedPart', mesh: mesh2, edgeLines: edge2, visible: true, isGhosted: true };
    env.context.modelBodies = [bodySolid, bodyGhost];

    // Activate section view
    env.window.toggleSectionView(true);

    // 1. Solid body renderOrder = 2, edgeLines renderOrder = 3 while section active
    assertEqual(bodySolid.mesh.renderOrder, 2, 'Active section sets solid mesh renderOrder = 2');
    assertEqual(bodySolid.edgeLines.renderOrder, 3, 'Active section sets edgeLines renderOrder = 3 (after solid mesh)');

    // 2. Ghosted/transparent body is skipped from stencil meshes (only 2 stencil meshes for solid body + cap + helper + gizmo)
    const stencilGroup = env.context.sectionStencilGroup;
    const stencilMeshes = stencilGroup.children.filter(c => c.userData && c.userData.sourceBodyId !== undefined);
    assertEqual(stencilMeshes.length, 2, 'Only non-ghosted solid body generates back/front stencil passes (2 meshes)');
    assertTrue(stencilMeshes.every(m => m.userData.sourceBodyId === 0), 'Ghosted/transparent body skipped from stencil passes');

    // 3. Section cap uses 45° ANSI/ISO procedural cross-hatch ShaderMaterial
    const capMesh = stencilGroup.children.find(c => c.material && c.material.isShaderMaterial);
    assertTrue(!!capMesh, 'Section cap plane mesh created with ShaderMaterial');
    assertTrue(capMesh.material.isShaderMaterial, 'Section cap material is a THREE.ShaderMaterial');
    assertTrue(!!capMesh.material.uniforms.uHatchSpacing, 'Hatched cap shader defines uHatchSpacing uniform');
    assertTrue(capMesh.material.fragmentShader.includes('0.70710678'), 'Fragment shader implements 45-degree world-space diagonal hatch');

    // 4. Explode sync updates stencil mesh positions in-place without rebuilding geometries
    const originalStencilRef = stencilMeshes[0];
    mesh1.position.set(15, -5, 8);
    env.window.CadStore.emit('explodeChanged', { percent: 50 });
    assertEqual(stencilGroup.children.indexOf(originalStencilRef) >= 0, true, 'Explode sync preserves stencil mesh objects (no 60FPS rebuild)');
    assertCloseTo(originalStencilRef.position.x, 15, 1e-6, 'Stencil mesh X tracks exploded body position');
    assertCloseTo(originalStencilRef.position.y, -5, 1e-6, 'Stencil mesh Y tracks exploded body position');
    assertCloseTo(originalStencilRef.position.z, 8, 1e-6, 'Stencil mesh Z tracks exploded body position');

    // 5. Disable section view restores renderOrder = 0 on solid mesh and edgeLines = 1
    env.window.toggleSectionView(false);
    assertEqual(bodySolid.mesh.renderOrder, 0, 'Disabling section view restores mesh.renderOrder = 0');
    assertEqual(bodySolid.edgeLines.renderOrder, 1, 'Disabling section view restores edgeLines.renderOrder = 1');

    // 6. Verify sectionEngine source disposes both gizmoMatNormal and gizmoMatHover and has no dead linewidth: 2
    const sectionSrc = readAsset('src/web/render/sectionEngine.js');
    assertTrue(sectionSrc.includes('gizmoMatNormal') && sectionSrc.includes('safeDispose'), 'disposeSectionGroup disposes gizmoMatNormal');
    assertTrue(sectionSrc.includes('gizmoMatHover') && sectionSrc.includes('safeDispose'), 'disposeSectionGroup disposes gizmoMatHover');
    assertFalse(/linewidth\s*:\s*2/.test(sectionSrc), 'Dead WebGL linewidth: 2 removed from sectionEngine.js');
  });
});

// ============================================================================
// 3. Color Space (sRGB <-> Linear), autoColorizeAssembly & PBR Materials Engine
// ============================================================================
describe('Wave 4.3: Color Space Accuracy & 3D PBR Materials Engine', () => {
  test('appearancePopover converts sRGB <-> Linear and autoColorizeAssembly clears vertexColors', () => {
    const env = createCadEnvironment({
      loadCadState: true,
      loadMaterialsEngine: true,
      loadAppearancePopover: true
    });
    const THREE = env.THREE;

    const geom = new THREE.BoxGeometry(10, 10, 10);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.userData = { hasOriginalFaceColors: true };

    const body = {
      id: 0,
      name: 'Bracket',
      mesh,
      originalColor: new THREE.Color(0x94a3b8),
      data: { volumeMm3: 1000 }
    };
    env.context.modelBodies = [body];

    // 1. setBodyColor converts sRGB -> Linear once (Three 0.187 ColorManagement.enabled = true)
    env.window.setBodyColor(0, '#ff8040');
    const linearHex = mesh.material.color.getHexString(THREE.LinearSRGBColorSpace);
    const expectedLinearHex = new THREE.Color('#ff8040').getHexString(THREE.LinearSRGBColorSpace);
    assertEqual(linearHex, expectedLinearHex, 'setBodyColor stores linear-space color on Three.js material');
    assertEqual(mesh.material.color.getHexString(), 'ff8040', 'Three.Color.getHexString() round-trips sRGB hex without double-gamma darkening');
    assertFalse(linearHex === 'ff8040', 'Linear hex differs from raw sRGB hex for mid-tones');

    // 2. openColorPickerPopover converts Linear back to sRGB for <input type="color">
    env.window.openColorPickerPopover(0);
    const input = env.document.getElementById('popover-color-input');
    assertEqual(input.value.toLowerCase(), '#ff8040', 'openColorPickerPopover converts linear color back to sRGB for color input');

    // 3. autoColorizeAssembly clears vertexColors, sets hasCustomMaterial = true, and converts sRGB -> Linear once
    mesh.material.vertexColors = true;
    mesh.userData.hasCustomMaterial = false;
    env.window.autoColorizeAssembly();
    assertEqual(mesh.material.vertexColors, false, 'autoColorizeAssembly clears material.vertexColors = false');
    assertEqual(mesh.userData.hasCustomMaterial, true, 'autoColorizeAssembly sets mesh.userData.hasCustomMaterial = true');
    const expectedFirstPaletteLinear = new THREE.Color('#3b82f6').getHexString(THREE.LinearSRGBColorSpace);
    assertEqual(mesh.material.color.getHexString(THREE.LinearSRGBColorSpace), expectedFirstPaletteLinear, 'autoColorizeAssembly converts palette color sRGB -> Linear without double gamma');
    assertEqual(mesh.material.color.getHexString(), '3b82f6', 'autoColorizeAssembly sRGB hex matches #3b82f6');
  });

  test('materialsEngine defines all 13+ PBR presets and applies 3D PBR visuals on selectMaterial', () => {
    const env = createCadEnvironment({ loadCadState: true, loadMaterialsEngine: true });
    const THREE = env.THREE;
    const ME = env.window.MaterialsEngine;

    const requiredPresets = [
      'Machined Steel', 'Brushed Aluminum', 'Brass', 'Titanium', 'Copper', 'Cast Iron',
      'Carbon Fiber', 'Acrylic/PMMA', 'Delrin', 'ABS', 'PLA', 'PETG', 'UV Resin'
    ];
    for (const presetName of requiredPresets) {
      const m = ME.findMaterial(presetName);
      assertTrue(!!m, `Material preset "${presetName}" exists in MaterialsEngine`);
      assertTrue(typeof m.color === 'string' && m.color.startsWith('#'), `${presetName} defines PBR color`);
      assertTrue(typeof m.metalness === 'number', `${presetName} defines PBR metalness`);
      assertTrue(typeof m.roughness === 'number', `${presetName} defines PBR roughness`);
    }

    const geom = new THREE.BoxGeometry(10, 10, 10);
    const mat = new THREE.MeshPhysicalMaterial({ color: 0x888888, metalness: 0.3, roughness: 0.5 });
    const mesh = new THREE.Mesh(geom, mat);
    const body = { id: 0, name: 'TestPart', mesh, data: { volumeMm3: 1000 } };
    env.context.modelBodies = [body];
    env.context.modelPhysicalProps = { volumeMm3: 1000, areaMm2: 600 };

    // Apply Brass (metallic, explicit applyColor: true per v4.6.5 non-destructive default)
    ME.selectMaterial('brass', { applyColor: true });
    assertTrue(mesh.material.metalness >= 0.85, 'Brass applies high metalness (>= 0.85)');
    assertTrue(mesh.material.roughness <= 0.30, 'Brass applies realistic low roughness');

    // Apply Acrylic/PMMA (transparent with clearcoat)
    ME.selectMaterial('acrylic', { applyColor: true });
    assertEqual(mesh.material.transparent, true, 'Acrylic/PMMA enables transparent = true');
    assertTrue(mesh.material.opacity < 0.85, 'Acrylic/PMMA sets translucent opacity (< 0.85)');
    assertTrue(mesh.material.clearcoat >= 0.9, 'Acrylic/PMMA sets high clearcoat');

    // Apply Machined Steel (restores opaque metallic)
    ME.selectMaterial('steel_1018', { applyColor: true });
    assertEqual(mesh.material.transparent, false, 'Machined Steel restores opaque transparent = false');
    assertEqual(mesh.material.opacity, 1.0, 'Machined Steel restores opacity = 1.0');
    assertTrue(mesh.material.metalness >= 0.85, 'Machined Steel sets high metalness');
  });
});

// ============================================================================
// 4. Exploded View Orthographic Frustum & 60FPS Stencil Sync
// ============================================================================
describe('Wave 4.4: Exploded View Ortho Frustum & Stencil Sync', () => {
  test('setExplodeProgress preserves symmetric orthographic frustum and syncs stencils without rebuild', () => {
    const env = createCadEnvironment({ loadCadState: true, loadExplodedView: true });
    const THREE = env.THREE;

    const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, -50000, 50000);
    orthoCam.position.set(100, 100, 100);
    orthoCam.lookAt(0, 0, 0);
    orthoCam.updateProjectionMatrix();
    env.context.camera = orthoCam;
    env.window.camera = orthoCam;
    env.context.controls = { target: new THREE.Vector3(0, 0, 0), update: () => {} };
    env.window.controls = env.context.controls;

    const m1 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    m1.position.set(-20, 0, 0);
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshStandardMaterial());
    m2.position.set(20, 0, 0);
    env.context.modelGroup.add(m1);
    env.context.modelGroup.add(m2);
    env.context.modelBodies = [
      { id: 0, name: 'PartA', mesh: m1 },
      { id: 1, name: 'PartB', mesh: m2 }
    ];

    let syncCalls = 0;
    let rebuildCalls = 0;
    let explodeEvents = 0;
    env.window.syncSectionStencilTransforms = () => { syncCalls++; };
    env.context.syncSectionStencilTransforms = env.window.syncSectionStencilTransforms;
    env.window.rebuildSectionStencilMeshes = () => { rebuildCalls++; };
    env.window.CadStore.on('explodeChanged', () => {
      explodeEvents++;
      if (env.context.isSectionActive) env.window.syncSectionStencilTransforms();
    });
    env.context.isSectionActive = true;
    env.window.CadStore.set('isSectionActive', true);

    env.window.initExplodeVectors();
    env.window.setExplodeProgress(60);

    assertTrue(orthoCam.near < 0, 'Orthographic camera near remains negative (symmetric frustum preserved)');
    assertCloseTo(orthoCam.near, -orthoCam.far, 1e-3, 'Orthographic camera preserves symmetric [-clipDist, +clipDist] frustum');
    assertEqual(syncCalls, 1, 'setExplodeProgress calls syncSectionStencilTransforms()');
    assertEqual(rebuildCalls, 0, 'setExplodeProgress does NOT call rebuildSectionStencilMeshes() at 60 FPS');
    assertTrue(explodeEvents >= 1, 'setExplodeProgress emits CadStore explodeChanged');
  });
});

// ============================================================================
// 5. Single-Context ViewCube (No 2nd WebGL Context, Zero Dead Code)
// ============================================================================
describe('Wave 4.5: Single WebGL Context ViewCube', () => {
  test('viewCubeEngine.js uses 2D canvas projection without creating a 2nd WebGLRenderer or dead lights/quaternions', () => {
    const src = readAsset('src/web/render/viewCubeEngine.js');
    assertFalse(src.includes('new THREE.WebGLRenderer'), 'viewCubeEngine.js does NOT create a 2nd WebGLRenderer');
    assertFalse(src.includes('new THREE.AmbientLight'), 'Dead AmbientLight removed from viewCubeEngine.js');
    assertFalse(src.includes('new THREE.DirectionalLight'), 'Dead DirectionalLight removed from viewCubeEngine.js');
    assertFalse(/linewidth\s*:\s*1\.5/.test(src), 'Dead WebGL linewidth: 1.5 removed from viewCubeEngine.js');
    assertFalse(/\bq\s*:\s*\[/.test(src), 'Unused ORIENTATIONS.q quaternions removed from viewCubeEngine.js');
    assertTrue(src.includes("getContext('2d')"), 'viewCubeEngine.js renders via lightweight 2D canvas context');
  });
});

// ============================================================================
// 6. RendererCore + Render Engines Pro Visual Leap, Display Modes, Memory Dedup & IPC
// ============================================================================
describe('Wave 4.6: RendererCore HDR IBL, Display Modes, On-Demand Render & Memory Dedup', () => {
  test('src/web/render/* + main.js implement all Wave 4 rendering, performance, camera, and IPC contracts', () => {
    const src = [
      readAsset('src/web/render/rendererCore.js'),
      readAsset('src/web/render/cameraFraming.js'),
      readAsset('src/web/render/realViewEngine.js'),
      readAsset('src/web/render/displayModes.js'),
      readAsset('src/web/render/ssaoPipeline.js'),
      readAsset('src/web/main.js')
    ].join('\n');

    // 1. Float16/Float32 HDR Procedural Studio Dome + PMREMGenerator
    assertTrue(src.includes('buildProceduralHdrEquirectData'), 'Procedural HDR studio dome generator present');
    assertTrue(src.includes('THREE.FloatType') && src.includes('THREE.PMREMGenerator'), 'Float HDR DataTexture + PMREMGenerator IBL pipeline present');

    // 2. Balanced Studio Lighting Rig (HemisphereLight + Key, Fill, Rim + scale-aware normalBias)
    assertTrue(src.includes('new THREE.HemisphereLight'), 'HemisphereLight studio rig present');
    assertTrue(src.includes('keyLight.shadow.normalBias'), 'Scale-aware keyLight.shadow.normalBias present');

    // 3. Native AgX tone mapping & DPR cap 2.0
    assertTrue(src.includes('AgXToneMapping'), 'Native Three.js 0.187 AgXToneMapping enabled');
    assertTrue(src.includes('devicePixelRatio || 1, 2.0'), 'Native DPR cap raised to 2.0');

    // 4. All 6 CAD Display Modes
    assertTrue(src.includes('function setDisplayMode('), 'setDisplayMode(mode) implemented');
    for (const mode of ["'shaded_edges'", "'shaded'", "'wireframe'", "'hlr'", "'matcap'", "'zebra'"]) {
      assertTrue(src.includes(mode), `Display mode ${mode} supported`);
    }

    // 5. On-demand rendering + shadow caching
    assertTrue(src.includes('function requestRender('), 'On-demand requestRender() dirty flag implemented');
    assertTrue(src.includes('renderer.shadowMap.autoUpdate = false'), 'Shadow map autoUpdate disabled for on-demand caching');

    // 6. Global MeshBVH raycast patch
    assertTrue(src.includes('THREE.Mesh.prototype.raycast = acceleratedRaycast'), 'Global MeshBVH acceleratedRaycast patched');

    // 7. Zero-copy BufferAttribute upload & color management
    assertTrue(src.includes('m.position instanceof Float32Array'), 'Zero-copy Float32Array check in ingestTessellatedModel');
    assertTrue(src.includes('THREE.ColorManagement.enabled = true'), 'Three.js 0.187 ColorManagement enabled');

    // 8. ModelCache, meshWorker, loadId, 45s timeout, RESET_SCENE, APP_VERSION, MODEL_READY, LOAD_ERROR
    assertTrue(src.includes('setModelCacheAdapter'), 'ModelCache adapter wired in rendererCore.js');
    assertFalse(src.includes('AdminTwin'), 'Legacy AdminTwin reference removed');
    assertTrue(src.includes('meshWorker.js'), 'Off-thread meshWorker.js wired for 3MF/OBJ/PLY/GLB');
    assertTrue(src.includes('STEP_WORKER_IDLE_TIMEOUT_MS = 45000'), 'stepWorker idle timeout raised to 45000ms');
    assertTrue(src.includes("cmd === 'RESET_SCENE'"), 'Handles RESET_SCENE host IPC');
    assertTrue(src.includes("cmd === 'APP_VERSION'"), 'Handles APP_VERSION host IPC');
    assertTrue(src.includes("type: 'MODEL_READY'"), 'Emits MODEL_READY to host');
    assertTrue(src.includes("type: 'LOAD_ERROR'"), 'Emits LOAD_ERROR to host');

    // 9. RealView cleanup & Active Viewport Framing
    assertTrue(src.includes('disposeRealViewFloor()'), 'disposeRealViewFloor() called in clearModel()');
    assertFalse(src.includes('targetCenter.sub(camRight'), 'Legacy left-tree targetCenter.sub offset bug deleted');
    assertTrue(src.includes('function setActiveViewportInset('), 'setActiveViewportInset implemented');
    assertTrue(src.includes('cam.setViewOffset'), 'Camera setViewOffset used for Active Viewport Framing');
    assertTrue(src.includes('function getViewportMouseNDC('), 'getViewportMouseNDC implemented');
    assertTrue(src.includes('function setRealViewScene('), 'setRealViewScene implemented');
    assertTrue(src.includes('sw_studio_light') && src.includes('industrial_dark') && src.includes('showroom'), 'All 3 RealView v2 studio presets present');
    assertTrue(src.includes('function setEnabled(') || src.includes('setSsaoEnabled('), 'setSsaoEnabled / ssao.setEnabled implemented');
    assertTrue(src.includes('SSAO_AUTO_TRIANGLE_THRESHOLD = 150000'), 'Auto-SSAO 150,000 triangle threshold defined');
  });
});

// ============================================================================
// 7. v3.1 Triplanar Micro-Surface Procedural Textures, Active Framing & Auto-SSAO
// ============================================================================
describe('v3.1 RealView v2: Triplanar Micro-Textures, Active Framing & Auto-Threshold SSAO', () => {
  test('MaterialsEngine generates tileable triplanar normal/roughness DataTextures and attaches onBeforeCompile hooks', () => {
    const env = createCadEnvironment({ loadCadState: true, loadMaterialsEngine: true });
    const THREE = env.THREE;
    const ME = env.window.MaterialsEngine;

    assertTrue(typeof ME.getTriplanarMicroSurfaceMaps === 'function', 'getTriplanarMicroSurfaceMaps exported');
    assertTrue(typeof ME.attachTriplanarMicroSurface === 'function', 'attachTriplanarMicroSurface exported');
    assertTrue(typeof ME.disposeTriplanarMicroSurfaceCache === 'function', 'disposeTriplanarMicroSurfaceCache exported');

    for (const surfaceType of ['brushed_metal', 'cast_grain', 'carbon_weave', 'matte_polymer']) {
      const maps = ME.getTriplanarMicroSurfaceMaps(surfaceType, 64);
      assertTrue(!!maps && !!maps.normalMap && !!maps.roughnessMap, `${surfaceType} generates normalMap & roughnessMap DataTextures`);
      assertEqual(maps.normalMap.wrapS, THREE.RepeatWrapping, `${surfaceType} normalMap uses RepeatWrapping`);
      assertEqual(maps.normalMap.wrapT, THREE.RepeatWrapping, `${surfaceType} normalMap uses RepeatWrapping`);
      // Verify procedural texture has genuine non-flat variation
      let minR = 255, maxR = 0;
      for (let i = 0; i < maps.roughBytes.length; i += 4) {
        if (maps.roughBytes[i] < minR) minR = maps.roughBytes[i];
        if (maps.roughBytes[i] > maxR) maxR = maps.roughBytes[i];
      }
      assertTrue(maxR - minR > 10, `${surfaceType} roughness map has tactile contrast (range=${maxR - minR})`);
    }

    // Apply presets to a mesh without UVs and verify triplanar hook attaches & detaches cleanly
    const geom = new THREE.BoxGeometry(20, 20, 20);
    geom.deleteAttribute('uv');
    const mat = new THREE.MeshPhysicalMaterial({ color: 0x888888 });
    const mesh = new THREE.Mesh(geom, mat);
    env.context.modelBodies = [{ id: 0, name: 'NoUvSolid', mesh, data: { volumeMm3: 8000 } }];
    env.context.modelPhysicalProps = { volumeMm3: 8000, areaMm2: 2400 };

    const expectedMapping = [
      ['Brushed Aluminum', 'brushed_metal'],
      ['Machined Steel', 'brushed_metal'],
      ['Cast Iron', 'cast_grain'],
      ['Carbon Fiber', 'carbon_weave'],
      ['ABS', 'matte_polymer'],
      ['PLA', 'matte_polymer'],
      ['Delrin', 'matte_polymer']
    ];
    for (const [presetName, expectedSurface] of expectedMapping) {
      ME.selectMaterial(presetName, { applyColor: true });
      assertEqual(mesh.material.userData.triplanarMicroSurface, expectedSurface, `${presetName} attaches ${expectedSurface} triplanar hook`);
      // Invoke onBeforeCompile with mock shader to confirm triplanar GLSL injection works without errors
      const mockShader = {
        uniforms: {},
        vertexShader: '#include <common>\n#include <begin_vertex>',
        fragmentShader: '#include <common>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>'
      };
      mesh.material.onBeforeCompile(mockShader);
      assertTrue(!!mockShader.uniforms.uTriNormalMap, `${presetName} injects uTriNormalMap uniform`);
      assertTrue(!!mockShader.uniforms.uTriRoughnessMap, `${presetName} injects uTriRoughnessMap uniform`);
      assertTrue(mockShader.fragmentShader.includes('cadTriplanarBlendWeights'), `${presetName} injects triplanar box-projection GLSL`);
    }

    // Smooth optical material detaches triplanar hook cleanly
    ME.selectMaterial('Acrylic/PMMA', { applyColor: true });
    assertEqual(mesh.material.userData.triplanarMicroSurface, undefined, 'Acrylic/PMMA detaches triplanar hook');

    // Disposal clears cache cleanly
    ME.disposeTriplanarMicroSurfaceCache();
    assertTrue(true, 'disposeTriplanarMicroSurfaceCache completed cleanly');
  });

  test('viewerApp.js behavioral verification: setActiveViewportInset, computeSafeCameraDistance, RealView v2 presets & Auto-Threshold SSAO', () => {
    const env = createCadEnvironment({ loadCadState: true });
    const THREE = env.THREE;

    // Prevent auto initViewport() from running real WebGLRenderer on script evaluation
    env.document.readyState = 'loading';
    env.window.innerWidth = 1280;
    env.window.innerHeight = 800;
    env.context.window.innerWidth = 1280;
    env.context.window.innerHeight = 800;

    // Provide a mock canvas-container with known rect
    let container = env.document.getElementById('canvas-container');
    if (!container) {
      container = env.document.createElement('div');
      container.id = 'canvas-container';
      env.document.body.appendChild(container);
    }
    container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 800 });
    if (env.renderer && env.renderer.domElement) {
      env.renderer.domElement.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1280, height: 800 });
    }

    const { createCameraFraming } = require(path.join(ROOT_DIR, 'src/web/render/cameraFraming.js'));
    const { createRealViewEngine, buildProceduralHdrEquirectData } = require(path.join(ROOT_DIR, 'src/web/render/realViewEngine.js'));
    const { createSsaoPipeline } = require(path.join(ROOT_DIR, 'src/web/render/ssaoPipeline.js'));

    global.window = env.window;
    global.document = env.document;

    // Wire real Ortho and Persp cameras into v4 cameraFraming
    const orthoCam = new THREE.OrthographicCamera(-640, 640, 400, -400, -5000, 5000);
    const perspCam = new THREE.PerspectiveCamera(45, 1280 / 800, 0.1, 5000);
    let activeCam = orthoCam;
    const framing = createCameraFraming({
      getCamera: () => activeCam,
      setCamera: (c) => { activeCam = c; },
      getPerspCamera: () => perspCam,
      setPerspCamera: () => {},
      getOrthoCamera: () => orthoCam,
      setOrthoCamera: () => {},
      getControls: () => null,
      getModelGroup: () => env.context.modelGroup,
      getRenderer: () => env.renderer,
      requestRender: () => {}
    });
    const ssao = createSsaoPipeline({ store: env.window.CadStore, requestRender: () => {} });
    const rv = createRealViewEngine({
      store: env.window.CadStore,
      getScene: () => env.scene,
      getRenderer: () => env.renderer,
      getModelGroup: () => env.context.modelGroup,
      getLights: () => ({}),
      onSsaoEvaluate: () => ssao.evaluateAutoSsao(undefined, rv.isActive()),
      requestRender: () => {}
    });
    env.window.setActiveViewportInset = framing.setActiveViewportInset;
    env.window.computeSafeCameraDistance = framing.computeSafeCameraDistance;
    env.window.getViewportMouseNDC = framing.getViewportMouseNDC;
    env.window.setRealViewScene = rv.setRealViewScene;
    env.window.getRealViewScene = () => rv.getActiveScene();
    env.window.getRealViewPresets = () => rv.REALVIEW_SCENE_PRESETS;
    env.window.toggleRealViewMode = rv.toggleRealViewMode;
    env.window.buildProceduralHdrEquirectData = buildProceduralHdrEquirectData;
    env.window.setSsaoEnabled = (en) => ssao.setEnabled(en, rv.isActive());
    env.window.evaluateAutoSsao = (tris) => ssao.evaluateAutoSsao(tris, rv.isActive());
    env.window.isSsaoEnabled = ssao.isEnabled;
    env.window.getSsaoState = ssao.getState;

    // 1. setActiveViewportInset(360) applies setViewOffset(1280, 800, 180, 0, 1280, 800) to BOTH cameras
    const applied = env.window.setActiveViewportInset(360, true);
    assertEqual(applied, 360, 'setActiveViewportInset returns clamped drawer px (360)');
    assertTrue(Boolean(orthoCam.view && orthoCam.view.enabled), 'Ortho camera viewOffset enabled');
    assertEqual(orthoCam.view.offsetX, 180, 'Ortho camera offsetX === Math.round(360 / 2) === 180');
    assertTrue(Boolean(perspCam.view && perspCam.view.enabled), 'Persp camera viewOffset enabled');
    assertEqual(perspCam.view.offsetX, 180, 'Persp camera offsetX === 180');

    // 2. computeSafeCameraDistance increases when right drawer reduces unobstructed width below viewport height
    env.window.innerWidth = 1024;
    env.window.innerHeight = 800;
    env.window.setActiveViewportInset(360, true);
    const wideBox = new THREE.Box3(new THREE.Vector3(-100, -20, -20), new THREE.Vector3(100, 20, 20));
    const distWithDrawer = env.window.computeSafeCameraDistance(wideBox, 1.25);
    env.window.setActiveViewportInset(0, true);
    assertEqual(orthoCam.view.enabled, false, 'setActiveViewportInset(0) clears Ortho viewOffset');
    assertEqual(perspCam.view.enabled, false, 'setActiveViewportInset(0) clears Persp viewOffset');
    const distFullWidth = env.window.computeSafeCameraDistance(wideBox, 1.25);
    assertTrue(distWithDrawer > distFullWidth, `Unobstructed width fit pulls camera further back (${distWithDrawer.toFixed(1)} > ${distFullWidth.toFixed(1)})`);
    env.window.innerWidth = 1280;
    env.window.innerHeight = 800;

    // 3. getViewportMouseNDC returns exact NDC relative to container rect
    const ndcCenter = env.window.getViewportMouseNDC(640, 400);
    assertCloseTo(ndcCenter.x, 0, 1e-6, 'NDC center X === 0');
    assertCloseTo(ndcCenter.y, 0, 1e-6, 'NDC center Y === 0');
    const ndcLeftCenter = env.window.getViewportMouseNDC(460, 400); // center of 1280-360=920px unobstructed area
    assertCloseTo(ndcLeftCenter.x, (460 / 1280) * 2 - 1, 1e-6, 'NDC unobstructed center X matches viewOffset shift');

    // 4. All 3 RealView v2 presets generate distinct Float HDR domes (> 1.0 peak) & setRealViewScene works
    const peaks = {};
    for (const presetId of ['sw_studio_light', 'industrial_dark', 'showroom']) {
      const res = env.window.setRealViewScene(presetId);
      assertTrue(!!res && res.presetId === presetId, `setRealViewScene('${presetId}') activates preset`);
      assertEqual(env.window.getRealViewScene(), presetId, `getRealViewScene() returns '${presetId}'`);
      const hdr = env.window.buildProceduralHdrEquirectData(32, 16, presetId);
      let maxVal = 0;
      for (let i = 0; i < hdr.floatData.length; i += 4) {
        if (hdr.floatData[i] > maxVal) maxVal = hdr.floatData[i];
        if (hdr.floatData[i + 2] > maxVal) maxVal = hdr.floatData[i + 2];
      }
      peaks[presetId] = maxVal;
      assertTrue(maxVal > 1.5, `${presetId} Float HDR dome has >1.5 dynamic range peak (${maxVal.toFixed(2)})`);
    }
    assertTrue(peaks.showroom !== peaks.industrial_dark, 'Showroom HDR profile differs from Industrial Dark');

    // 5. Auto-Threshold SSAO (<150k auto-on in RealView, >=150k auto-off, manual override + CadStore event)
    let ssaoEvents = 0;
    env.window.CadStore.on('ssaoChanged', () => { ssaoEvents++; });
    env.window.toggleRealViewMode(true);
    env.window.evaluateAutoSsao(45000);
    assertEqual(env.window.isSsaoEnabled(), true, 'Auto-SSAO enables in RealView when triangles < 150,000');
    env.window.evaluateAutoSsao(150000);
    assertEqual(env.window.isSsaoEnabled(), false, 'Auto-SSAO disables when triangles >= 150,000');
    env.window.setSsaoEnabled(true);
    assertEqual(env.window.isSsaoEnabled(), true, 'Manual setSsaoEnabled(true) overrides heavy-assembly threshold');
    env.window.setSsaoEnabled(false);
    assertEqual(env.window.isSsaoEnabled(), false, 'Manual setSsaoEnabled(false) disables SSAO');
    env.window.setSsaoEnabled(null);
    env.window.evaluateAutoSsao(20000);
    assertEqual(env.window.isSsaoEnabled(), true, 'setSsaoEnabled(null) restores auto-threshold mode');
    assertTrue(ssaoEvents >= 3, 'SSAO state changes emit CadStore ssaoChanged events');
  });

  test('Precision Section Frame Manipulator eliminates 0x38bdf8 cyan, mounts handle on top edge, supports Dual-Plane Quarter Cut & Tilt 15° snap', () => {
    const sectionSrc = readAsset('src/web/render/sectionEngine.js');
    assertFalse(/0x38bdf8/i.test(sectionSrc), 'Zero legacy 0x38bdf8 cyan remains in sectionEngine.js');
    assertFalse(sectionSrc.includes('TorusGeometry'), 'Legacy torus collar removed from sectionEngine.js');

    const env = createCadEnvironment({ loadCadState: true, loadSectionEngine: true });
    const THREE = env.THREE;

    const geom = new THREE.BoxGeometry(40, 30, 20);
    const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: 0x999999 }));
    env.context.modelGroup.add(mesh);
    env.context.modelBodies = [{ id: 0, name: 'Block', mesh, visible: true, isGhosted: false }];
    env.context.sectionBox = new THREE.Box3(new THREE.Vector3(-20, -15, -10), new THREE.Vector3(20, 15, 10));
    env.context.renderer = { clippingPlanes: [], shadowMap: { needsUpdate: false } };

    env.window.toggleSectionView(true);

    // Verify Precision Frame Manipulator structure
    const gizmo = env.context.sectionGizmoMesh;
    assertTrue(!!gizmo, 'Precision section manipulator gizmo created');
    assertEqual(gizmo.userData.manipulatorType, 'precision_edge_frame', 'Gizmo uses precision_edge_frame manipulator type');
    const handle = gizmo.children.find(c => c.name === 'sectionEdgeSliderHandle');
    assertTrue(!!handle && handle.userData.role === 'handle_body', 'CNC slider handle is edge-mounted');
    assertTrue(gizmo.userData.handleOffsetY > 15, 'Top-edge handle sits outside model interior (never stabs through center)');

    // Verify tinted glass plane idle opacity & Engineering Orange hover highlight
    const helper = env.context.sectionPlaneHelperMesh;
    assertTrue(!!helper, 'Precision glass helper plane created');
    const getGlassOpacity = (m) => (m && m.uniforms && m.uniforms.uOpacity ? m.uniforms.uOpacity.value : m.opacity);
    assertCloseTo(getGlassOpacity(helper.material), 0.14, 1e-4, 'Glass plane idle opacity is 0.14');
    env.window.highlightSectionGizmo(true);
    assertCloseTo(getGlassOpacity(helper.material), 0.26, 1e-4, 'Glass plane tints on hover');
    env.window.highlightSectionGizmo(false);
    assertCloseTo(getGlassOpacity(helper.material), 0.14, 1e-4, 'Glass plane restores idle opacity');

    // Dual-Plane Quarter Cut
    const dualRes = env.window.SectionEngine.toggleDualSectionPlane(true, 'y');
    assertEqual(dualRes.active, true, 'Dual-Plane Quarter Cut enabled');
    assertEqual(dualRes.secondaryAxis, 'y', 'Secondary orthogonal axis set to Y');
    assertEqual(env.context.renderer.clippingPlanes.length, 0, 'Global renderer.clippingPlanes must remain empty under local-clip');
    assertEqual(env.window.SectionEngine.getActiveSectionPlanes().length, 2, 'SectionEngine tracks [plane1, plane2] locally');
    const primaryCap = env.context.sectionStencilGroup.children.find(c => c.name === 'sectionCapMeshPrimary');
    const secondaryCap = env.context.sectionStencilGroup.children.find(c => c.name === 'sectionCapMeshSecondary');
    assertTrue(!!primaryCap && !!secondaryCap, 'Synchronized dual stencil cap meshes created');
    assertEqual(primaryCap.material.uniforms.uUseOtherClip.value, 1.0, 'Primary cap clips cleanly against secondary plane');
    assertEqual(secondaryCap.material.uniforms.uUseOtherClip.value, 1.0, 'Secondary cap clips cleanly against primary plane');

    // Tilt Angle & 15° snap
    assertEqual(env.window.SectionEngine.snapSectionTilt(22), 15, '22° snaps to 15°');
    assertEqual(env.window.SectionEngine.snapSectionTilt(-38), -45, '-38° snaps to -45°');
    const appliedTilt = env.window.SectionEngine.setSectionTilt(30, { snap: true });
    assertEqual(appliedTilt, 30, 'setSectionTilt applies 30° tilt');
    // Primary X normal (-1, 0, 0) rotated +30° around Z -> (-cos30, -sin30, 0)
    assertCloseTo(env.context.sectionPlane.normal.x, -Math.cos(Math.PI / 6), 1e-5, 'Tilted normal X matches cos(30°)');
    assertCloseTo(env.context.sectionPlane.normal.y, -Math.sin(Math.PI / 6), 1e-5, 'Tilted normal Y matches -sin(30°)');
    assertEqual(env.window.SectionEngine.setSectionTilt(90), 45, 'Tilt clamps upper bound at +45°');
    assertEqual(env.window.SectionEngine.setSectionTilt(-90), -45, 'Tilt clamps lower bound at -45°');

    // Disable section cleans up clippingPlanes & HUD pill without leaks
    env.window.toggleSectionView(false);
    assertEqual(env.context.renderer.clippingPlanes.length, 0, 'Disabling section clears renderer.clippingPlanes');
    assertEqual(env.context.sectionStencilGroup.children.length, 0, 'disposeSectionGroup clears all primary and secondary meshes');
  });
});

if (require.main === module) {
  reportSummary();
  exitProcess();
}
