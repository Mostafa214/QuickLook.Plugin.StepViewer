/**
 * QuickLook CAD Studio v4.5 - Turntable Video Recorder (.webm) & Client Shot Pack Exporter (.zip) Tests
 * Run: node tests/test_v45_turntable_and_shotpack.js
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const toolsMod = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'tools', name)).href);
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

// Valid 1x1 transparent PNG bytes (67 bytes)
const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4,
  0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE,
  0x42, 0x60, 0x82
]);

function makePngBytesWithTag(tagByte) {
  const copy = VALID_PNG_BYTES.slice();
  copy[copy.length - 5] = tagByte & 0xff;
  return copy;
}

function createMockRenderer(width = 1024, height = 768, pixelRatio = 2) {
  let currentWidth = width;
  let currentHeight = height;
  let currentPixelRatio = pixelRatio;
  let renderCount = 0;

  return {
    domElement: { width, height, captureStream: null },
    getPixelRatio() { return currentPixelRatio; },
    setPixelRatio(r) { currentPixelRatio = r; },
    getSize(out) {
      out.set(currentWidth, currentHeight);
      return out;
    },
    setSize(w, h) {
      currentWidth = w;
      currentHeight = h;
    },
    render() {
      renderCount++;
    },
    _getState() {
      return { width: currentWidth, height: currentHeight, pixelRatio: currentPixelRatio, renderCount };
    }
  };
}

function installMockDocumentDownloadTracker() {
  const prevDoc = globalThis.document;
  const createdLinks = [];
  const clickedLinks = [];
  const body = {
    children: [],
    appendChild(el) { this.children.push(el); },
    removeChild(el) {
      const idx = this.children.indexOf(el);
      if (idx >= 0) this.children.splice(idx, 1);
    }
  };
  globalThis.document = /** @type {any} */ ({
    body,
    createElement(tag) {
      const el = {
        tagName: String(tag).toUpperCase(),
        href: '',
        download: '',
        click() {
          clickedLinks.push({ href: this.href, download: this.download });
        }
      };
      createdLinks.push(el);
      return el;
    }
  });
  return {
    createdLinks,
    clickedLinks,
    restore() {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
    }
  };
}

// =============================================================
// 1. Barrel exports, base64 codecs, README builder, WebM codec selection
// =============================================================
test('tools barrel & helpers: dataUrlToUint8Array, uint8ArrayToBase64, buildShotPackSpecsReadme, selectSupportedWebmMimeType', async () => {
  const barrel = await toolsMod('index.js');
  const shotMod = await toolsMod('shotPackExporter.js');
  const turnMod = await toolsMod('turntableRecorder.js');

  assert.equal(barrel.exportClientShotPack, shotMod.exportClientShotPack);
  assert.equal(barrel.dataUrlToUint8Array, shotMod.dataUrlToUint8Array);
  assert.equal(barrel.createTurntableRecorder, turnMod.createTurntableRecorder);
  assert.equal(barrel.selectSupportedWebmMimeType, turnMod.selectSupportedWebmMimeType);

  const b64 = shotMod.uint8ArrayToBase64(VALID_PNG_BYTES);
  const decoded = shotMod.dataUrlToUint8Array(`data:image/png;base64,${b64}`);
  assert.ok(decoded instanceof Uint8Array);
  assert.deepEqual(Array.from(decoded), Array.from(VALID_PNG_BYTES));
  assert.equal(decoded[0], 0x89);
  assert.equal(decoded[1], 0x50);
  assert.equal(decoded[2], 0x4E);
  assert.equal(decoded[3], 0x47);

  assert.throws(() => shotMod.dataUrlToUint8Array(''), /empty/i);
  assert.throws(() => shotMod.dataUrlToUint8Array('data:text/plain,hello'), /base64/i);

  const readme = shotMod.buildShotPackSpecsReadme({
    partName: 'Manifold_Block.stp',
    format: 'STEP',
    date: '2026-12-14',
    upAxis: 'Z',
    unit: 'in',
    bbox: { x: 25.4, y: 50.8, z: 76.2 },
    volumeMm3: 16387.064,
    densityGPerCm3: 2.7,
    materialName: 'Aluminum 6061-T6',
    bodyCount: 3,
    triangleCount: 12480
  });

  assert.ok(readme.includes('Manifold_Block.stp'));
  assert.ok(readme.includes('STEP'));
  assert.ok(readme.includes('2026-12-14'));
  assert.ok(readme.includes('Z'));
  assert.ok(readme.includes('1.000 x 2.000 x 3.000 in'));
  assert.ok(readme.includes('1.000 in^3'));
  assert.ok(readme.includes('1.561 oz'));
  assert.ok(readme.includes('Aluminum 6061-T6'));
  assert.ok(!readme.includes('\u2014'), 'README_Specs.txt must not contain em dashes');
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(readme), 'README_Specs.txt must not contain emojis');

  assert.equal(
    turnMod.selectSupportedWebmMimeType({ isTypeSupported: (m) => m === 'video/webm;codecs=vp9' || m === 'video/webm;codecs=vp8' }),
    'video/webm;codecs=vp9'
  );
  assert.equal(
    turnMod.selectSupportedWebmMimeType({ isTypeSupported: (m) => m === 'video/webm;codecs=vp8' }),
    'video/webm;codecs=vp8'
  );
  assert.equal(turnMod.selectSupportedWebmMimeType({ isTypeSupported: () => false }), 'video/webm');
  assert.equal(turnMod.selectSupportedWebmMimeType(null), 'video/webm');
});

// =============================================================
// 2. Client Shot Pack Exporter (.zip): 5 views + spec sheet + IPC/fallback + finally restore
// =============================================================
test('shotPackExporter: valid ZIP archive (PK\\x03\\x04), 5 angles + spec_sheet, SAVE_FILE IPC, <a download> fallback, and finally camera restoration on throw', async () => {
  const THREE = await import('three');
  const { unzipSync, strFromU8 } = await import('fflate');
  const {
    CLIENT_SHOT_PACK_VIEWS,
    SHOT_PACK_VIEW_FILENAMES,
    dataUrlToUint8Array,
    uint8ArrayToBase64,
    exportClientShotPack
  } = await toolsMod('shotPackExporter.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCadStore } = await coreMod('cadStore.js');

  assert.deepEqual(Array.from(CLIENT_SHOT_PACK_VIEWS), ['iso', 'front', 'top', 'right', 'back']);

  const store = createCadStore();
  store.set('currentLoadedModelName', 'Impeller_Hub.step', { silent: true });
  store.set('activeCadFormat', 'STEP', { silent: true });
  store.set('currentUnit', 'mm', { silent: true });
  store.set('modelPhysicalProps', { bbox: { x: 40, y: 20, z: 10 }, volumeMm3: 8000, triangles: 240 }, { silent: true });

  const upAxisCtrl = createUpAxisController(store);
  upAxisCtrl.setMode('Y');

  const modelGroup = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(40, 20, 10), new THREE.MeshStandardMaterial());
  mesh.position.set(10, 5, -2);
  modelGroup.add(mesh);
  modelGroup.updateMatrixWorld(true);

  const camera = new THREE.PerspectiveCamera(45, 1.25, 0.1, 10000);
  camera.position.set(120, 80, 90);
  camera.up.set(0, 1, 0);
  camera.zoom = 1.35;
  camera.lookAt(1, 2, 3);
  camera.setViewOffset(1280, 800, 180, 0, 1280, 800);
  camera.updateProjectionMatrix();

  const initPos = camera.position.clone();
  const initQuat = camera.quaternion.clone();
  const initUp = camera.up.clone();
  const initAspect = camera.aspect;
  const initTarget = new THREE.Vector3(1, 2, 3);

  const controls = {
    target: initTarget.clone(),
    autoRotate: true,
    updateCalls: 0,
    update() { this.updateCalls++; }
  };

  const capturedCalls = [];
  const hostMessages = [];
  const pngByView = {};

  const tracker = installMockDocumentDownloadTracker();
  try {
    // 2a. Default 5-angle pack via host IPC (postHostMessage returns true -> NO <a download>)
    const res5 = await exportClientShotPack({
      store,
      camera,
      controls,
      modelGroup,
      upAxisController: upAxisCtrl,
      postHostMessage: (payload) => {
        hostMessages.push(payload);
        return true;
      },
      renderSingleCapture: async ({ viewKey, titleBlockMode, destination }) => {
        assert.equal(destination, 'memory');
        assert.equal(titleBlockMode, 'none');
        capturedCalls.push({
          viewKey,
          pos: camera.position.clone(),
          up: camera.up.clone(),
          target: controls.target.clone()
        });
        const tag = capturedCalls.length;
        const bytes = makePngBytesWithTag(tag);
        pngByView[viewKey] = bytes;
        return 'data:image/png;base64,' + uint8ArrayToBase64(bytes);
      }
    }, { date: '2026-12-14' });

    assert.equal(res5.saved, true);
    assert.equal(res5.dispatchedVia, 'host');
    assert.equal(tracker.clickedLinks.length, 0, '<a download> must NOT fire when postHostMessage returns true');

    // Verify ZIP magic bytes PK\x03\x04
    assert.equal(res5.zipBytes[0], 0x50);
    assert.equal(res5.zipBytes[1], 0x4B);
    assert.equal(res5.zipBytes[2], 0x03);
    assert.equal(res5.zipBytes[3], 0x04);

    // Verify unzipSync contents
    const unzipped5 = unzipSync(res5.zipBytes);
    assert.deepEqual(
      Object.keys(unzipped5).sort(),
      ['01_Isometric.png', '02_Front.png', '03_Top.png', '04_Right.png', '05_Back.png', 'README_Specs.txt']
    );

    for (const viewKey of CLIENT_SHOT_PACK_VIEWS) {
      const fname = `${SHOT_PACK_VIEW_FILENAMES[viewKey]}.png`;
      assert.deepEqual(Array.from(unzipped5[fname]), Array.from(pngByView[viewKey]), `PNG bytes match for ${fname}`);
    }

    const readmeText = strFromU8(unzipped5['README_Specs.txt']);
    assert.ok(readmeText.includes('Impeller_Hub.step'));
    assert.ok(readmeText.includes('40.00 x 20.00 x 10.00 mm'));

    // Verify SAVE_FILE IPC payload
    assert.equal(hostMessages.length, 1);
    const msg = hostMessages[0];
    assert.equal(msg.type, 'SAVE_FILE');
    assert.equal(msg.action, 'SAVE_FILE');
    assert.equal(msg.format, 'zip');
    assert.equal(msg.encoding, 'base64');
    assert.equal(msg.mimeType, 'application/zip');
    assert.equal(msg.fileName, 'Impeller_Hub_ClientPack_2026-12-14.zip');
    assert.ok(msg.data.startsWith('data:application/zip;base64,'));
    assert.deepEqual(Array.from(dataUrlToUint8Array(msg.data)), Array.from(res5.zipBytes));

    // Verify Y-Up framing & top orthogonal up vector
    const topCapture = capturedCalls.find((c) => c.viewKey === 'top');
    assert.ok(topCapture);
    near(topCapture.up.x, 0);
    near(topCapture.up.y, 0);
    near(topCapture.up.z, -1);

    // Verify full camera restoration after successful export
    near(camera.position.distanceTo(initPos), 0);
    near(camera.quaternion.angleTo(initQuat), 0);
    near(camera.up.distanceTo(initUp), 0);
    near(camera.zoom, 1.35);
    near(camera.aspect, initAspect);
    assert.equal(camera.view.enabled, true);
    assert.equal(camera.view.offsetX, 180);
    near(controls.target.distanceTo(initTarget), 0);
    assert.equal(controls.autoRotate, true);

    // 2b. Z-Up mode + includeSpecSheet: true + browser <a download> fallback when postHostMessage returns false
    upAxisCtrl.setMode('Z');
    const capturedZUp = [];
    const res6 = await exportClientShotPack({
      store,
      camera,
      controls,
      modelGroup,
      upAxisController: upAxisCtrl,
      postHostMessage: () => false,
      renderSingleCapture: async ({ viewKey, titleBlockMode }) => {
        capturedZUp.push({ viewKey, titleBlockMode, pos: camera.position.clone(), up: camera.up.clone() });
        if (viewKey === 'spec_sheet') assert.equal(titleBlockMode, 'full');
        return 'data:image/png;base64,' + uint8ArrayToBase64(VALID_PNG_BYTES);
      }
    }, { includeSpecSheet: true, date: '2026-12-14' });

    assert.equal(res6.saved, true);
    assert.equal(res6.dispatchedVia, 'download');
    assert.equal(tracker.clickedLinks.length, 1);
    assert.equal(tracker.clickedLinks[0].download, 'Impeller_Hub_ClientPack_2026-12-14.zip');
    assert.ok(tracker.clickedLinks[0].href.startsWith('data:application/zip;base64,'));

    const unzipped6 = unzipSync(res6.zipBytes);
    assert.ok(unzipped6['06_ISO_SpecSheet.png'], 'spec_sheet entry included when includeSpecSheet: true');
    const zTop = capturedZUp.find((c) => c.viewKey === 'top');
    assert.ok(zTop && zTop.pos.z > 5, 'Z-Up top view looks from +Z');
    near(zTop.up.x, 0);
    near(zTop.up.y, 1);
    near(zTop.up.z, 0);

    // 2c. Guaranteed camera restoration in finally when renderSingleCapture throws on view 3 (top)
    const errHostMessages = [];
    await assert.rejects(
      () => exportClientShotPack({
        store,
        camera,
        controls,
        modelGroup,
        upAxisController: upAxisCtrl,
        postHostMessage: (p) => { errHostMessages.push(p); return true; },
        renderSingleCapture: async ({ viewKey }) => {
          if (viewKey === 'top') throw new Error('Simulated capture failure on view 3');
          return 'data:image/png;base64,' + uint8ArrayToBase64(VALID_PNG_BYTES);
        }
      }),
      /Simulated capture failure on view 3/
    );

    assert.equal(errHostMessages.length, 0, 'SAVE_FILE must NOT dispatch when capture throws');
    near(camera.position.distanceTo(initPos), 0);
    near(camera.quaternion.angleTo(initQuat), 0);
    near(camera.up.distanceTo(initUp), 0);
    near(camera.zoom, 1.35);
    near(camera.aspect, initAspect);
    assert.equal(camera.view.enabled, true);
    assert.equal(camera.view.offsetX, 180);
    near(controls.target.distanceTo(initTarget), 0);
    assert.equal(controls.autoRotate, true);

    // 2d. OrthographicCamera bounds & zoom restoration on throw
    const orthoCam = new THREE.OrthographicCamera(-60, 60, 45, -45, 0.1, 5000);
    orthoCam.position.set(100, 100, 100);
    orthoCam.zoom = 2.25;
    orthoCam.lookAt(initTarget);
    orthoCam.updateProjectionMatrix();
    const orthoInitQuat = orthoCam.quaternion.clone();

    await assert.rejects(
      () => exportClientShotPack({
        store,
        camera: orthoCam,
        controls,
        modelGroup,
        upAxisController: upAxisCtrl,
        renderSingleCapture: async ({ viewKey }) => {
          if (viewKey === 'top') throw new Error('Ortho capture abort');
          return 'data:image/png;base64,' + uint8ArrayToBase64(VALID_PNG_BYTES);
        }
      }),
      /Ortho capture abort/
    );

    near(orthoCam.left, -60);
    near(orthoCam.right, 60);
    near(orthoCam.top, 45);
    near(orthoCam.bottom, -45);
    near(orthoCam.zoom, 2.25);
    near(orthoCam.quaternion.angleTo(orthoInitQuat), 0);
  } finally {
    tracker.restore();
  }
});

// =============================================================
// 3. Turntable Video Recorder (.webm): Y-Up & Z-Up 360 orbit, 0->85->0 explode wave, progress, cancel, finally restore
// =============================================================
test('turntableRecorder: Y-Up & Z-Up 360 rotation, 0->85->0 explode wave, progress 0->100, cancel(), SAVE_FILE webm & finally restore', async () => {
  const THREE = await import('three');
  const {
    createTurntableRecorder,
    blobToBase64DataUrl
  } = await toolsMod('turntableRecorder.js');
  const { dataUrlToUint8Array } = await toolsMod('shotPackExporter.js');
  const { createUpAxisController } = await renderMod('upAxisFrame.js');
  const { createCadStore } = await coreMod('cadStore.js');

  const EBML_SAMPLE = new Uint8Array([0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42, 0x86, 0x81, 0x01, 0x42, 0xF7, 0x81, 0x01]);

  // Verify blobToBase64DataUrl Node arrayBuffer() fallback
  const rawBlob = new Blob([EBML_SAMPLE], { type: 'video/webm' });
  const blobUrl = await blobToBase64DataUrl(rawBlob);
  assert.ok(blobUrl.startsWith('data:video/webm;base64,'));
  assert.deepEqual(Array.from(dataUrlToUint8Array(blobUrl)), Array.from(EBML_SAMPLE));

  class MockMediaRecorder {
    static isTypeSupported(mime) {
      return mime === 'video/webm;codecs=vp9' || mime === 'video/webm;codecs=vp8' || mime === 'video/webm';
    }
    constructor(stream, opts = {}) {
      this.stream = stream;
      this.mimeType = opts.mimeType || 'video/webm';
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      this.onerror = null;
      this.stopCalls = 0;
      this.startTimeslice = null;
    }
    start(timeslice) {
      this.startTimeslice = timeslice;
      this.state = 'recording';
    }
    stop() {
      if (this.state === 'inactive') return;
      this.stopCalls++;
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([EBML_SAMPLE], { type: 'video/webm' }) });
      this.onstop?.();
    }
  }

  const store = createCadStore();
  store.set('currentLoadedModelName', 'Gearbox_Assembly.sldasm', { silent: true });
  const upAxisCtrl = createUpAxisController(store);

  // 3a. Y-Up full 360 sweep with 0 -> 85 -> 0 explode wave
  upAxisCtrl.setMode('Y');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1024 / 768, 0.1, 5000);
  camera.position.set(100, 40, 0);
  camera.up.set(0, 1, 0);
  const target = new THREE.Vector3(10, 5, 0);
  camera.lookAt(target);
  camera.setViewOffset(1280, 800, 180, 0, 1280, 800);
  camera.updateProjectionMatrix();

  const initPos = camera.position.clone();
  const initQuat = camera.quaternion.clone();
  const initUp = camera.up.clone();
  const initAspect = camera.aspect;

  const controls = {
    target: target.clone(),
    autoRotate: true,
    update() {}
  };

  let requestFrameCalls = 0;
  let trackStopCalls = 0;
  const mockTrack = {
    requestFrame() { requestFrameCalls++; },
    stop() { trackStopCalls++; }
  };
  const renderer = createMockRenderer(1024, 768, 2);
  renderer.domElement.captureStream = () => ({
    getVideoTracks: () => [mockTrack],
    getTracks: () => [mockTrack]
  });

  let explodePct = 15;
  const explodeCalls = [];
  const explodedView = {
    getExplodePercent: () => explodePct,
    setExplodeProgress: (pct, emit) => {
      explodePct = pct;
      explodeCalls.push({ pct, emit });
    }
  };

  const framesY = [];
  const progressY = [];
  const hostPayloadsY = [];

  const recorderCtrl = createTurntableRecorder({
    store,
    MediaRecorder: MockMediaRecorder,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    scene,
    camera,
    renderer,
    controls,
    upAxisController: upAxisCtrl,
    explodedView,
    bodies: [{ id: 1 }, { id: 2 }],
    renderFrameForCapture: async () => {
      framesY.push({
        pos: camera.position.clone(),
        up: camera.up.clone(),
        aspect: camera.aspect,
        viewEnabled: camera.view ? camera.view.enabled : false
      });
    },
    postHostMessage: (p) => {
      hostPayloadsY.push(p);
      return true;
    }
  });

  assert.equal(recorderCtrl.isRecording(), false);
  const resY = await recorderCtrl.recordTurntableVideo({
    durationSec: 0.3,
    fps: 30,
    width: 1280,
    height: 720,
    includeExplode: true,
    easeExplode: true,
    date: '2026-12-14',
    onProgress: (p) => progressY.push(p)
  });

  assert.equal(recorderCtrl.isRecording(), false);
  assert.equal(resY.cancelled, false);
  assert.equal(resY.saved, true);
  assert.equal(resY.dispatchedVia, 'host');
  assert.equal(resY.mimeType, 'video/webm;codecs=vp9');
  assert.equal(resY.fileName, 'Gearbox_Assembly_360_Turntable_2026-12-14.webm');

  assert.equal(framesY.length, 9);
  assert.equal(requestFrameCalls, 9);
  assert.ok(trackStopCalls >= 1);
  assert.equal(progressY[0], 0);
  assert.equal(progressY[progressY.length - 1], 100);
  for (let i = 1; i < progressY.length; i++) {
    assert.ok(progressY[i] >= progressY[i - 1], 'progress must be monotonic');
  }

  // Verify Y-Up full 360 circular sweep around target (10, 5, 0) at constant Y = 40 and radius = 90
  for (const f of framesY) {
    near(f.pos.y, 40);
    const dx = f.pos.x - 10;
    const dz = f.pos.z - 0;
    near(Math.hypot(dx, dz), 90);
    near(f.aspect, 1280 / 720);
    assert.equal(f.viewEnabled, false, 'view offset cleared during turntable frames');
  }
  near(framesY[0].pos.x, 100);
  near(framesY[4].pos.x, -80); // t = 0.5 -> angle = pi -> target.x - 90
  near(framesY[8].pos.x, 100); // t = 1.0 -> angle = 2*pi -> full circle

  // Verify 0 -> 85 -> 0 explode wave with emit=false + finally restore to 15%
  assert.equal(explodeCalls.length, 10);
  near(explodeCalls[0].pct, 0);
  near(explodeCalls[4].pct, 85);
  near(explodeCalls[8].pct, 0, 1e-6);
  near(explodeCalls[9].pct, 15);
  for (const ec of explodeCalls) {
    assert.equal(ec.emit, false);
  }

  // Verify SAVE_FILE payload for WebM
  assert.equal(hostPayloadsY.length, 1);
  assert.equal(hostPayloadsY[0].type, 'SAVE_FILE');
  assert.equal(hostPayloadsY[0].action, 'SAVE_FILE');
  assert.equal(hostPayloadsY[0].format, 'webm');
  assert.equal(hostPayloadsY[0].encoding, 'base64');
  assert.equal(hostPayloadsY[0].mimeType, 'video/webm');
  assert.equal(hostPayloadsY[0].fileName, 'Gearbox_Assembly_360_Turntable_2026-12-14.webm');
  assert.ok(hostPayloadsY[0].data.startsWith('data:video/webm;base64,'));
  assert.deepEqual(Array.from(dataUrlToUint8Array(hostPayloadsY[0].data)), Array.from(EBML_SAMPLE));

  // Verify finally state restoration
  near(camera.position.distanceTo(initPos), 0);
  near(camera.quaternion.angleTo(initQuat), 0);
  near(camera.up.distanceTo(initUp), 0);
  near(camera.aspect, initAspect);
  assert.equal(camera.view.enabled, true);
  assert.equal(camera.view.offsetX, 180);
  near(controls.target.distanceTo(target), 0);
  assert.equal(controls.autoRotate, true);
  assert.equal(renderer._getState().width, 1024);
  assert.equal(renderer._getState().height, 768);
  assert.equal(renderer._getState().pixelRatio, 2);
  near(explodePct, 15);

  // 3b. Z-Up full 360 sweep without gimbal lock
  upAxisCtrl.setMode('Z');
  camera.position.set(80, 0, 35);
  camera.up.set(0, 0, 1);
  controls.target.set(0, 0, 5);
  camera.lookAt(controls.target);

  const framesZ = [];
  const recorderZ = createTurntableRecorder({
    store,
    MediaRecorder: MockMediaRecorder,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    scene,
    camera,
    renderer,
    controls,
    upAxisController: upAxisCtrl,
    renderFrameForCapture: async () => {
      framesZ.push({ pos: camera.position.clone(), up: camera.up.clone() });
    },
    postHostMessage: () => true
  });

  await recorderZ.recordTurntableVideo({ durationSec: 0.3, fps: 30, includeExplode: false });
  assert.equal(framesZ.length, 9);
  for (const f of framesZ) {
    near(f.pos.z, 35);
    near(Math.hypot(f.pos.x, f.pos.y), 80);
    near(f.up.x, 0);
    near(f.up.y, 0);
    near(f.up.z, 1);
  }
  near(framesZ[2].pos.x, 0);
  near(framesZ[2].pos.y, 80); // t = 0.25 -> +90 deg around +Z
  near(framesZ[4].pos.x, -80);
  near(framesZ[4].pos.y, 0);

  // 3c. cancel() mid-recording: no SAVE_FILE emitted, isRecording() === false, full finally restoration + concurrent guard
  upAxisCtrl.setMode('Y');
  camera.position.copy(initPos);
  camera.up.copy(initUp);
  camera.quaternion.copy(initQuat);
  controls.target.copy(target);
  explodePct = 15;

  const cancelPayloads = [];
  let cancelFrames = 0;
  let recorderCancelCtrl = null;
  let concurrentRejectCaught = false;

  recorderCancelCtrl = createTurntableRecorder({
    store,
    MediaRecorder: MockMediaRecorder,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 5),
    cancelAnimationFrame: (id) => clearTimeout(id),
    scene,
    camera,
    renderer,
    controls,
    upAxisController: upAxisCtrl,
    explodedView,
    bodies: [{ id: 1 }, { id: 2 }],
    renderFrameForCapture: async () => {
      cancelFrames++;
      assert.equal(recorderCancelCtrl.isRecording(), true);
      if (cancelFrames === 2) {
        try {
          await recorderCancelCtrl.recordTurntableVideo({ durationSec: 0.2, fps: 10 });
        } catch (err) {
          if (/already in progress/i.test(String(err.message))) {
            concurrentRejectCaught = true;
          }
        }
      }
      if (cancelFrames === 3) {
        recorderCancelCtrl.cancel();
      }
    },
    postHostMessage: (p) => {
      cancelPayloads.push(p);
      return true;
    }
  });

  const cancelRes = await recorderCancelCtrl.recordTurntableVideo({
    durationSec: 0.5,
    fps: 30,
    includeExplode: true
  });

  assert.equal(concurrentRejectCaught, true, 'concurrent recording call rejects cleanly');
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.saved, false);
  assert.equal(cancelPayloads.length, 0, 'SAVE_FILE must NOT be emitted when cancelled');
  assert.equal(recorderCancelCtrl.isRecording(), false);
  near(camera.position.distanceTo(initPos), 0);
  near(camera.quaternion.angleTo(initQuat), 0);
  near(camera.up.distanceTo(initUp), 0);
  assert.equal(camera.view.enabled, true);
  assert.equal(camera.view.offsetX, 180);
  near(explodePct, 15);
  assert.equal(renderer._getState().width, 1024);
  assert.equal(renderer._getState().height, 768);
  assert.equal(renderer._getState().pixelRatio, 2);

  // 3d. Direct renderer path (resize 1280x720 -> restore 1024x768) + browser <a download> fallback when postHostMessage returns false
  const trackerWebm = installMockDocumentDownloadTracker();
  try {
    const renderedSnapshots = [];
    const origRender = renderer.render.bind(renderer);
    renderer.render = () => {
      origRender();
      renderedSnapshots.push(renderer._getState());
    };
    const fallbackRec = createTurntableRecorder({
      store,
      MediaRecorder: MockMediaRecorder,
      requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: (id) => clearTimeout(id),
      scene,
      camera,
      renderer,
      controls,
      upAxisController: upAxisCtrl,
      postHostMessage: () => false
    });
    const fbRes = await fallbackRec.recordTurntableVideo({
      durationSec: 0.1,
      fps: 20,
      width: 1280,
      height: 720,
      date: '2026-12-14'
    });
    assert.equal(fbRes.saved, true);
    assert.equal(fbRes.dispatchedVia, 'download');
    assert.equal(renderedSnapshots.length, 3, '2 turntable frames + 1 final restored render');
    assert.equal(renderedSnapshots[0].width, 1280);
    assert.equal(renderedSnapshots[0].height, 720);
    assert.equal(renderedSnapshots[0].pixelRatio, 1);
    assert.equal(renderer._getState().width, 1024);
    assert.equal(renderer._getState().height, 768);
    assert.equal(renderer._getState().pixelRatio, 2);
    assert.equal(trackerWebm.clickedLinks.length, 1);
    assert.equal(trackerWebm.clickedLinks[0].download, 'Gearbox_Assembly_360_Turntable_2026-12-14.webm');
    assert.ok(trackerWebm.clickedLinks[0].href.startsWith('data:video/webm;base64,'));
  } finally {
    trackerWebm.restore();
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
  console.log(`\nTurntable Recorder & Shot Pack Tests: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
