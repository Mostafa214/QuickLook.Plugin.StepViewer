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
// 1. RealView Reflector Ortho Safety & Dispose
// ============================================================================
describe('Wave 4.1: Reflector.js Orthographic Safety & FBO Disposal', () => {
  test('Reflector guards orthographic cameras (no NaN / div-by-zero) and implements .dispose()', () => {
    const env = createCadEnvironment({ loadCadState: false });
    const reflectorCode = readAsset('Assets/js/vendor/Reflector.js');
    vm.runInContext(reflectorCode, env.context, { filename: 'Reflector.js' });

    const THREE = env.THREE;
    assertTrue(typeof THREE.Reflector === 'function', 'THREE.Reflector is defined');

    const geom = new THREE.PlaneGeometry(10, 10);
    const reflector = new THREE.Reflector(geom, { textureWidth: 128, textureHeight: 128 });
    assertTrue(typeof reflector.dispose === 'function', 'Reflector exposes .dispose()');

    let renderCalled = false;
    const mockRenderer = {
      xr: { enabled: false },
      shadowMap: { autoUpdate: false },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      render: () => { renderCalled = true; },
      state: { buffers: { depth: { setMask: () => {} } } }
    };

    const orthoCam = new THREE.OrthographicCamera(-100, 100, 100, -100, -1000, 1000);
    orthoCam.position.set(0, 50, 100);
    orthoCam.lookAt(0, 0, 0);
    orthoCam.updateMatrixWorld(true);
    orthoCam.updateProjectionMatrix();

    // Confirm orthographic projectionMatrix.elements[14] === 0
    assertEqual(orthoCam.projectionMatrix.elements[14], 0, 'Ortho camera has projectionMatrix.elements[14] === 0');

    // Must return safely without throwing or calling renderer.render or producing NaN
    reflector.onBeforeRender(mockRenderer, env.scene, orthoCam);
    assertFalse(renderCalled, 'Reflector bypasses planar render pass in orthographic mode');
    for (let i = 0; i < 16; i++) {
      assertFalse(Number.isNaN(orthoCam.projectionMatrix.elements[i]), `Ortho projectionMatrix[${i}] is finite`);
    }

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

    // 6. Verify sectionEngine source disposes both sectionGizmoMatNormal and sectionGizmoMatHover and has no dead linewidth: 2
    const sectionSrc = readAsset('Assets/js/sectionEngine.js');
    assertTrue(sectionSrc.includes('sectionGizmoMatNormal.dispose()'), 'disposeSectionGroup disposes sectionGizmoMatNormal');
    assertTrue(sectionSrc.includes('sectionGizmoMatHover.dispose()'), 'disposeSectionGroup disposes sectionGizmoMatHover');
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
      originalColor: new THREE.Color(0x94a3b8).convertSRGBToLinear(),
      data: { volumeMm3: 1000 }
    };
    env.context.modelBodies = [body];

    // 1. setBodyColor converts sRGB -> Linear
    env.window.setBodyColor(0, '#ff8040');
    const linearHex = mesh.material.color.getHexString();
    const expectedLinearHex = new THREE.Color('#ff8040').convertSRGBToLinear().getHexString();
    assertEqual(linearHex, expectedLinearHex, 'setBodyColor stores linear-space color on Three.js material');
    assertFalse(linearHex === 'ff8040', 'Linear hex differs from raw sRGB hex for mid-tones');

    // 2. openColorPickerPopover converts Linear back to sRGB for <input type="color">
    env.window.openColorPickerPopover(0);
    const input = env.document.getElementById('popover-color-input');
    const expectedRoundTrip = '#' + new THREE.Color('#ff8040').convertSRGBToLinear().convertLinearToSRGB().getHexString();
    assertEqual(input.value.toLowerCase(), expectedRoundTrip, 'openColorPickerPopover converts linear color back to sRGB for color input');

    // 3. autoColorizeAssembly clears vertexColors, sets hasCustomMaterial = true, and converts sRGB -> Linear
    mesh.material.vertexColors = true;
    mesh.userData.hasCustomMaterial = false;
    env.window.autoColorizeAssembly();
    assertEqual(mesh.material.vertexColors, false, 'autoColorizeAssembly clears material.vertexColors = false');
    assertEqual(mesh.userData.hasCustomMaterial, true, 'autoColorizeAssembly sets mesh.userData.hasCustomMaterial = true');
    const expectedFirstPaletteLinear = new THREE.Color('#3b82f6').convertSRGBToLinear().getHexString();
    assertEqual(mesh.material.color.getHexString(), expectedFirstPaletteLinear, 'autoColorizeAssembly converts palette color sRGB -> Linear');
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

    // Apply Brass (metallic)
    ME.selectMaterial('brass');
    assertTrue(mesh.material.metalness >= 0.85, 'Brass applies high metalness (>= 0.85)');
    assertTrue(mesh.material.roughness <= 0.30, 'Brass applies realistic low roughness');

    // Apply Acrylic/PMMA (transparent with clearcoat)
    ME.selectMaterial('acrylic');
    assertEqual(mesh.material.transparent, true, 'Acrylic/PMMA enables transparent = true');
    assertTrue(mesh.material.opacity < 0.85, 'Acrylic/PMMA sets translucent opacity (< 0.85)');
    assertTrue(mesh.material.clearcoat >= 0.9, 'Acrylic/PMMA sets high clearcoat');

    // Apply Machined Steel (restores opaque metallic)
    ME.selectMaterial('steel_1018');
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
    env.window.rebuildSectionStencilMeshes = () => { rebuildCalls++; };
    env.window.CadStore.on('explodeChanged', () => { explodeEvents++; });
    env.context.isSectionActive = true;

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
    const src = readAsset('Assets/js/viewCubeEngine.js');
    assertFalse(src.includes('new THREE.WebGLRenderer'), 'viewCubeEngine.js does NOT create a 2nd WebGLRenderer');
    assertFalse(src.includes('new THREE.AmbientLight'), 'Dead AmbientLight removed from viewCubeEngine.js');
    assertFalse(src.includes('new THREE.DirectionalLight'), 'Dead DirectionalLight removed from viewCubeEngine.js');
    assertFalse(/linewidth\s*:\s*1\.5/.test(src), 'Dead WebGL linewidth: 1.5 removed from viewCubeEngine.js');
    assertFalse(/\bq\s*:\s*\[/.test(src), 'Unused ORIENTATIONS.q quaternions removed from viewCubeEngine.js');
    assertTrue(src.includes("getContext('2d')"), 'viewCubeEngine.js renders via lightweight 2D canvas context');
  });
});

// ============================================================================
// 6. ViewerApp Pro Visual Leap, Display Modes, Memory Dedup & Wave 1/2/3 Integration
// ============================================================================
describe('Wave 4.6: ViewerApp HDR IBL, Display Modes, On-Demand Render & Memory Dedup', () => {
  test('viewerApp.js implements all Wave 4 rendering, performance, camera, and IPC contracts', () => {
    const src = readAsset('Assets/js/viewerApp.js');

    // 1. Float16/Float32 HDR Procedural Studio Dome + PMREMGenerator
    assertTrue(src.includes('buildProceduralHdrEquirectData'), 'Procedural HDR studio dome generator present');
    assertTrue(src.includes('THREE.FloatType') && src.includes('THREE.PMREMGenerator'), 'Float HDR DataTexture + PMREMGenerator IBL pipeline present');

    // 2. Balanced Studio Lighting Rig (HemisphereLight + Key, Fill, Rim + scale-aware normalBias)
    assertTrue(src.includes('new THREE.HemisphereLight'), 'HemisphereLight studio rig present');
    assertTrue(src.includes('keyLight.shadow.normalBias'), 'Scale-aware keyLight.shadow.normalBias present');

    // 3. AgX-inspired tone mapping & DPR cap 2.0
    assertTrue(src.includes('applyAgXToneMappingShader'), 'AgX-inspired tone mapping shader present');
    assertTrue(src.includes('Math.min(window.devicePixelRatio || 1, 2.0)'), 'Native DPR cap raised to 2.0');

    // 4. All 6 CAD Display Modes
    assertTrue(src.includes('function setDisplayMode(mode)'), 'setDisplayMode(mode) implemented');
    for (const mode of ["'shaded_edges'", "'shaded'", "'wireframe'", "'hlr'", "'matcap'", "'zebra'"]) {
      assertTrue(src.includes(mode), `Display mode ${mode} supported in viewerApp.js`);
    }

    // 5. On-demand rendering + shadow caching
    assertTrue(src.includes('function requestRender('), 'On-demand requestRender() dirty flag implemented');
    assertTrue(src.includes('renderer.shadowMap.autoUpdate = false'), 'Shadow map autoUpdate disabled for on-demand caching');

    // 6. Global MeshBVH raycast patch
    assertTrue(src.includes('THREE.Mesh.prototype.raycast = bvhLib.acceleratedRaycast'), 'Global MeshBVH acceleratedRaycast patched');

    // 7. Zero-copy BufferAttribute upload (no blind new Float32Array(m.position) duplication)
    assertTrue(src.includes('m.position instanceof Float32Array'), 'Zero-copy Float32Array check in onTessellationComplete');
    assertTrue(src.includes('m.colorSpace === \'linear\''), 'GLB/glTF linear colorSpace guard prevents double sRGB conversion');

    // 8. Wave 1/2/3 Integration (ModelCache, meshWorker, loadId, 45s timeout, RESET_SCENE, APP_VERSION, MODEL_READY, LOAD_ERROR)
    assertTrue(src.includes('window.ModelCache'), 'ModelCache wired in viewerApp.js');
    assertFalse(src.includes('AdminTwin'), 'Legacy AdminTwin reference removed');
    assertTrue(src.includes('meshWorker.js'), 'Off-thread meshWorker.js wired for 3MF/OBJ/PLY/GLB');
    assertTrue(src.includes('STEP_WORKER_IDLE_TIMEOUT_MS = 45000'), 'stepWorker idle timeout raised to 45000ms');
    assertTrue(src.includes("cmd === 'RESET_SCENE'"), 'Handles RESET_SCENE host IPC');
    assertTrue(src.includes("cmd === 'APP_VERSION'"), 'Handles APP_VERSION host IPC');
    assertTrue(src.includes("type: 'MODEL_READY'"), 'Emits MODEL_READY to host');
    assertTrue(src.includes("type: 'LOAD_ERROR'"), 'Emits LOAD_ERROR to host');

    // 9. RealView cleanup, theme preservation, camera.up fix, dblclick rect fix, wheel scoping
    assertTrue(src.includes('disposeRealViewFloor()'), 'disposeRealViewFloor() called in clearModel()');
    assertTrue(src.includes('realViewFloorDisc.material.map.dispose()'), 'realViewFloorDisc.material.map disposed');
    assertTrue(src.includes('if (typeof isRealViewActive !== \'undefined\' && isRealViewActive)'), 'updateThemeLighting respects isRealViewActive');
    assertFalse(src.includes("window.addEventListener('wheel', handlePrecisionWheel"), 'handlePrecisionWheel removed from window capture');
    assertTrue(src.includes("renderer.domElement.addEventListener('wheel', handlePrecisionWheel"), 'handlePrecisionWheel scoped to renderer.domElement');
    assertFalse(src.includes('mouse.x = (e.clientX / window.innerWidth) * 2 - 1;'), 'dblclick no longer uses window.innerWidth');
    assertFalse(src.includes('new THREE.Vector3(0, 0, -1)'), 'tweenCamera no longer mutates camera.up to (0, 0, -1)');
  });
});

if (require.main === module) {
  reportSummary();
  exitProcess();
}
