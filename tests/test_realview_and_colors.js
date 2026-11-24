'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const PLAYWRIGHT_PATH = 'C:/Users/Lenovo/AppData/Local/hermes/hermes-agent/node_modules/playwright';
const EDGE_PATH = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PART_SAMPLE = 'F:/Projects/PhotoBooth/PhotoBooth - Structure/Components Container.SLDPRT';
const ASM_SAMPLE = 'F:/Projects/PhotoBooth/PhotoBooth - Structure/AssemFinal/ChilickAssembely.SLDASM';

async function runTest() {
  if (!fs.existsSync(PLAYWRIGHT_PATH) || !fs.existsSync(EDGE_PATH)) {
    console.log('Playwright or Edge not available in this environment — skipping browser E2E.');
    return;
  }

  const { chromium } = require(PLAYWRIGHT_PATH);
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stp-quicklook-realview-'));

  console.log('Launching Edge browser with WebGL2...');
  const browser = await chromium.launch({
    headless: true,
    executablePath: EDGE_PATH,
    args: ['--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox']
  });

  const pageErrors = [];
  const consoleErrors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    page.on('console', msg => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
        console.log('PAGE [error]:', msg.text());
      }
    });
    page.on('pageerror', err => {
      pageErrors.push(err.message);
      console.log('PAGE ERROR:', err.message);
    });

    const viewerPath = path.resolve(__dirname, '..', 'Assets/viewer.html');
    await page.goto('file:///' + viewerPath.replace(/\\/g, '/'));
    await page.waitForTimeout(800);
    console.log('Viewer loaded cleanly.');

    // 1. Load model (real SLDPRT if available, otherwise synthetic multi-body geometry)
    if (fs.existsSync(PART_SAMPLE)) {
      console.log('Testing Components Container.SLDPRT...');
      const partBuf = fs.readFileSync(PART_SAMPLE);
      await page.evaluate(async (base64) => {
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const result = await window.SolidWorksLoader.parse(bytes.buffer, 'Components Container.SLDPRT');
        window.onTessellationComplete(result);
      }, partBuf.toString('base64'));
    } else {
      await page.evaluate(() => {
        const g = new window.THREE.BoxGeometry(60, 40, 30);
        window.onTessellationComplete({
          format: 'STEP',
          fileName: 'SyntheticBracket.step',
          elapsedMs: 10,
          meshes: [{
            name: 'SyntheticBracket',
            position: new Float32Array(g.attributes.position.array),
            normal: new Float32Array(g.attributes.normal.array),
            index: new Uint32Array(g.index.array),
            color: [0.6, 0.65, 0.72]
          }]
        });
        g.dispose();
      });
    }
    await page.waitForTimeout(800);

    // 2. Test Active Viewport Framing (setActiveViewportInset on Ortho & Persp)
    const framingCheck = await page.evaluate(() => {
      window.setActiveViewportInset(360, true);
      const orthoOffset = window.camera.view ? window.camera.view.offsetX : 0;
      const orthoEnabled = Boolean(window.camera.view && window.camera.view.enabled);
      window.switchCamera('persp', true);
      const perspOffset = window.camera.view ? window.camera.view.offsetX : 0;
      const perspEnabled = Boolean(window.camera.view && window.camera.view.enabled);
      window.switchCamera('ortho', true);
      const ndc = window.getViewportMouseNDC(640, 400);
      window.setActiveViewportInset(0, true);
      const cleared = !window.camera.view || !window.camera.view.enabled;
      return { orthoOffset, orthoEnabled, perspOffset, perspEnabled, ndcX: ndc.x, ndcY: ndc.y, cleared };
    });
    console.log('Active Viewport Framing check:', framingCheck);
    assert.strictEqual(framingCheck.orthoEnabled, true, 'Ortho setViewOffset enabled');
    assert.strictEqual(framingCheck.orthoOffset, 180, 'Ortho offsetX === 180 for 360px drawer');
    assert.strictEqual(framingCheck.perspEnabled, true, 'Persp setViewOffset preserved across switchCamera');
    assert.strictEqual(framingCheck.perspOffset, 180, 'Persp offsetX === 180');
    assert.strictEqual(framingCheck.cleared, true, 'setActiveViewportInset(0) clears viewOffset');

    // 3. Test RealView v2 + True Orthographic Reflector + 3 Studio Presets + Auto-SSAO + Triplanar
    await page.click('#btn-realview');
    await page.waitForTimeout(500);

    const rvCheck = await page.evaluate(() => {
      const btn = document.getElementById('btn-realview');
      const reflector = window.scene.getObjectByName('realview_floor_reflector');
      const fadeDisc = window.scene.getObjectByName('realview_floor_disc');
      const isOrtho = Boolean(window.camera && window.camera.isOrthographicCamera);

      const presetIds = [];
      for (const id of ['sw_studio_light', 'industrial_dark', 'showroom']) {
        const res = window.setRealViewScene(id);
        if (res && res.presetId === id) presetIds.push(id);
      }

      // Verify Auto-SSAO state & manual override
      const ssaoAutoState = window.getSsaoState();
      window.setSsaoEnabled(true);
      const ssaoManualOn = window.isSsaoEnabled();
      window.setSsaoEnabled(false);
      const ssaoManualOff = window.isSsaoEnabled();
      window.setSsaoEnabled(null);

      // Apply Triplanar Carbon Fiber & Brushed Aluminum
      window.MaterialsEngine.selectMaterial('Carbon Fiber');
      const body0 = window.modelBodies && window.modelBodies[0];
      const triSurface1 = body0 && body0.mesh && body0.mesh.material && body0.mesh.material.userData
        ? body0.mesh.material.userData.triplanarMicroSurface
        : null;
      window.MaterialsEngine.selectMaterial('Brushed Aluminum');
      const triSurface2 = body0 && body0.mesh && body0.mesh.material && body0.mesh.material.userData
        ? body0.mesh.material.userData.triplanarMicroSurface
        : null;

      return {
        active: btn.classList.contains('active'),
        aria: btn.getAttribute('aria-pressed'),
        isOrtho,
        hasReflector: Boolean(reflector),
        hasFadeUniforms: Boolean(reflector && reflector.material && reflector.material.uniforms && reflector.material.uniforms.uFadeEnd && reflector.material.uniforms.uReflectivity),
        hasFadeDisc: Boolean(fadeDisc),
        gridVisible: window.gridHelper ? window.gridHelper.visible : null,
        presetIds,
        ssaoAutoEnabled: ssaoAutoState.enabled,
        ssaoManualOn,
        ssaoManualOff,
        triSurface1,
        triSurface2
      };
    });
    console.log('RealView v2 State:', rvCheck);
    assert.strictEqual(rvCheck.active, true, 'RealView button active');
    assert.strictEqual(rvCheck.isOrtho, true, 'Default camera is Orthographic');
    assert.strictEqual(rvCheck.hasReflector, true, 'Planar floor reflector created in Ortho mode');
    assert.strictEqual(rvCheck.hasFadeUniforms, true, 'Reflector exposes uFadeEnd & uReflectivity uniforms');
    assert.deepStrictEqual(rvCheck.presetIds, ['sw_studio_light', 'industrial_dark', 'showroom'], 'All 3 RealView v2 presets applied cleanly');
    assert.strictEqual(rvCheck.ssaoManualOn, true, 'Manual SSAO ON works');
    assert.strictEqual(rvCheck.ssaoManualOff, false, 'Manual SSAO OFF works');
    assert.strictEqual(rvCheck.triSurface1, 'carbon_weave', 'Carbon Fiber applies triplanar carbon_weave');
    assert.strictEqual(rvCheck.triSurface2, 'brushed_metal', 'Brushed Aluminum applies triplanar brushed_metal');

    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(scratchDir, 'realview_v2_ortho.png') });

    // 4. Test Precision Section Frame Manipulator + Dual-Plane Quarter Cut + Tilt 15° snap
    const sectionCheck = await page.evaluate(() => {
      window.SectionEngine.toggleSectionView(true);
      const dual = window.SectionEngine.toggleDualSectionPlane(true, 'y');
      const tilt = window.SectionEngine.setSectionTilt(28, { snap: true });
      const clipCount = window.renderer && window.renderer.clippingPlanes ? window.renderer.clippingPlanes.length : 0;
      const gizmo = window.sectionGizmoMesh;
      const handleY = gizmo && gizmo.userData ? gizmo.userData.handleOffsetY : 0;
      window.SectionEngine.toggleSectionView(false);
      const clipCountAfter = window.renderer && window.renderer.clippingPlanes ? window.renderer.clippingPlanes.length : 0;
      return { dualActive: dual.active, tilt, clipCount, handleY, clipCountAfter };
    });
    console.log('Section v3.1 State:', sectionCheck);
    assert.strictEqual(sectionCheck.dualActive, true, 'Dual-Plane Quarter Cut activated');
    assert.strictEqual(sectionCheck.tilt, 30, '28° snapped cleanly to 30°');
    assert.strictEqual(sectionCheck.clipCount, 2, 'Two clipping planes active in Quarter Cut');
    assert.ok(sectionCheck.handleY > 0, 'CNC slider handle mounted on top outer edge');
    assert.strictEqual(sectionCheck.clipCountAfter, 0, 'Clipping planes cleared cleanly on section disable');

    // 5. Test 1-click unit popover
    await page.click('#btn-units');
    await page.waitForTimeout(200);
    await page.click('.unit-menu-item[data-unit="cm"]');
    await page.waitForTimeout(200);
    const activeUnit = await page.evaluate(() => {
      const el = document.getElementById('unit-indicator');
      return el ? el.innerText.trim().toLowerCase() : '';
    });
    assert.strictEqual(activeUnit, 'cm', 'Unit selector switched to cm');

    // 6. Test multi-body assembly if sample exists
    if (fs.existsSync(ASM_SAMPLE)) {
      console.log('Testing ChilickAssembely.SLDASM...');
      const asmBuf = fs.readFileSync(ASM_SAMPLE);
      const siblingMap = {};
      ['F:/Projects/PhotoBooth/PhotoBooth - Structure', 'F:/Projects/PhotoBooth/PhotoBooth - Structure/AssemFinal'].forEach(dir => {
        if (fs.existsSync(dir)) {
          fs.readdirSync(dir).forEach(file => {
            if (file.endsWith('.SLDPRT') || file.endsWith('.SLDASM')) {
              siblingMap[file.toLowerCase()] = fs.readFileSync(path.join(dir, file)).toString('base64');
            }
          });
        }
      });

      await page.evaluate(async ({ base64, sibs }) => {
        window._mockSiblings = sibs;
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const result = await window.SolidWorksLoader.parse(bytes.buffer, 'ChilickAssembely.SLDASM', async (name) => {
          const b64 = window._mockSiblings[name.toLowerCase()];
          if (!b64) return null;
          const bin = atob(b64);
          const buf = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
          return buf.buffer;
        });
        window.onTessellationComplete(result);
      }, { base64: asmBuf.toString('base64'), sibs: siblingMap });

      await page.waitForTimeout(1500);
      const asmCount = await page.evaluate(() => window.modelGroup ? window.modelGroup.children.length : 0);
      console.log('Assembly meshes loaded:', asmCount);
      assert.ok(asmCount > 1, 'Assembly loaded multiple bodies');

      await page.evaluate(() => window.setRealViewScene('sw_studio_light', { enableRealView: true }));
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(scratchDir, 'assembly_sw_studio_light.png') });

      await page.evaluate(() => window.setRealViewScene('showroom', { enableRealView: true }));
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(scratchDir, 'assembly_showroom.png') });
    }

    assert.strictEqual(pageErrors.length, 0, `Zero uncaught page errors (found ${pageErrors.length})`);
    assert.strictEqual(consoleErrors.length, 0, `Zero console/WebGL errors (found ${consoleErrors.length})`);

    console.log('ALL REALVIEW V2 & SECTION V3.1 PLAYWRIGHT TESTS PASSED CLEANLY!');
  } finally {
    await browser.close();
    try {
      fs.rmSync(scratchDir, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.warn('Temp screenshot cleanup warning:', cleanupErr.message);
    }
  }
}

runTest().catch(err => {
  console.error('Test failed:', err);
  process.exit(1);
});
