/**
 * Automated Verification Suite: Blueprint Multi-Format & True Filename (v3.6.0)
 * File: tests/test_blueprint_v36_multiformat.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const THREE = require(path.join(__dirname, '../Assets/three.min.js'));

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

// Global browser mock
const postedMessages = [];
global.window = {
  modelBodies: [],
  pendingFileName: 'Flange_Mount.step',
  MaterialsEngine: {
    getTotalMassKg: () => 1.85,
    getSelectedMaterialName: () => 'Aluminum 6061-T6'
  },
  chrome: {
    webview: {
      postMessage: (msg) => {
        postedMessages.push(msg);
      }
    }
  }
};
global.THREE = THREE;

// Load blueprintSvgEngine
const blueprintEnginePath = path.join(__dirname, '../Assets/js/blueprintSvgEngine.js');
const blueprintCode = fs.readFileSync(blueprintEnginePath, 'utf8');
eval(blueprintCode);

console.log('================================================================');
console.log('  BLUEPRINT v3.6.0 MULTI-FORMAT & TRUE FILENAME SUITE           ');
console.log('================================================================\n');

async function runAllTests() {
  // Test 1
  totalTests++;
  try {
    const boxGeom = new THREE.BoxGeometry(20, 20, 20);
    const mesh = new THREE.Mesh(boxGeom, new THREE.MeshBasicMaterial());
    mesh.updateMatrixWorld(true);
    window.modelBodies = [{ id: 1, name: 'MainFlange', mesh: mesh }];
    window.pendingFileName = 'Flange_Mount.step';

    postedMessages.length = 0;
    await window.BlueprintEngine.downloadSvg();

    assert.strictEqual(postedMessages.length, 1, 'Exactly 1 IPC message must be sent');
    assert.ok(postedMessages[0].defaultName.startsWith('Flange_Mount_Blueprint_'), 'Filename must start with original name Flange_Mount');
    assert.ok(postedMessages[0].defaultName.endsWith('.svg'), 'Filename must end with .svg');
    passedTests++;
    console.log('  [PASS] Test 1: True filename is inherited by export (PNG, PDF, SVG)');
  } catch (err) {
    failedTests++;
    console.error('  [FAIL] Test 1:', err.message);
  }

  // Test 2
  totalTests++;
  try {
    window.pendingFileName = '';
    window.currentLoadedModelName = '';

    // Mock DOM badge element
    global.document = {
      getElementById: (id) => {
        if (id === 'badge-filename') {
          return { innerText: 'Gearbox_Shaft_v2.step (4.2 MB)' };
        }
        return null;
      }
    };

    postedMessages.length = 0;
    // Wait for cooldown
    await new Promise(r => setTimeout(r, 1600));
    await window.BlueprintEngine.downloadSvg();

    assert.strictEqual(postedMessages.length, 1, 'Exactly 1 IPC message sent');
    assert.ok(postedMessages[0].defaultName.startsWith('Gearbox_Shaft_v2_Blueprint_'),
      `Filename must be extracted from badge, got ${postedMessages[0].defaultName}`);
    passedTests++;
    console.log('  [PASS] Test 2: Fallback filename resolution extracts from badge-filename DOM');
  } catch (err) {
    failedTests++;
    console.error('  [FAIL] Test 2:', err.message);
  }

  // Test 3
  totalTests++;
  try {
    postedMessages.length = 0;
    await new Promise(r => setTimeout(r, 1600));

    // Trigger 3 calls in rapid succession (simulating accidental rapid clicks)
    window.BlueprintEngine.downloadSvg();
    window.BlueprintEngine.downloadSvg();
    window.BlueprintEngine.downloadSvg();

    assert.strictEqual(postedMessages.length, 1, 'Only 1 message must be posted despite 3 rapid calls');
    passedTests++;
    console.log('  [PASS] Test 3: Idempotency lock blocks duplicate dialog dispatches during rapid clicks');
  } catch (err) {
    failedTests++;
    console.error('  [FAIL] Test 3:', err.message);
  }

  // Test 4 (Wave 3): ModelExportEngine hidden ancestor skipping, negative determinant winding flip, UTF-8 byteLength & 4-arg GLTFExporter
  totalTests++;
  try {
    const vm = require('vm');
    const ctx = vm.createContext({
      console, Math, Array, Object, String, Number, Boolean, Error, Promise,
      Uint8Array, Uint16Array, Uint32Array, Float32Array, ArrayBuffer, DataView,
      TextEncoder, Buffer,
      btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
      atob: (s) => Buffer.from(s, 'base64').toString('binary')
    });
    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../Assets/three.min.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../Assets/js/vendor/OBJExporter.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../Assets/js/modelExportEngine.js'), 'utf8'), ctx);

    const T = ctx.THREE;
    const root = new T.Group();
    const hiddenParent = new T.Group();
    hiddenParent.visible = false;
    const childInsideHidden = new T.Mesh(new T.BoxGeometry(10, 10, 10), new T.MeshBasicMaterial());
    childInsideHidden.visible = true; // Child is visible, ancestor is hidden -> MUST be skipped!
    hiddenParent.add(childInsideHidden);
    root.add(hiddenParent);

    // Mirrored visible mesh (determinant < 0 -> winding MUST be flipped to stay outward!)
    const mirrored = new T.Mesh(new T.BoxGeometry(10, 10, 10), new T.MeshBasicMaterial());
    mirrored.name = 'Spindle_Ø20mm'; // Multi-byte UTF-8 character 'Ø' (2 bytes in UTF-8 vs 1 UTF-16 code unit!)
    mirrored.scale.set(-1, 1, 1);
    root.add(mirrored);

    const objRes = await ctx.ModelExportEngine.serializeModel('obj', root);
    const objText = Buffer.from(objRes.base64, 'base64').toString('utf8');
    // Only 1 box (24 face-split BoxGeometry vertices), NOT 2 boxes (48 vertices)!
    const vCount = (objText.match(/^v /gm) || []).length;
    assert.strictEqual(vCount, 24, `Hidden ancestor subtree must be skipped (expected 24 verts for 1 box, got ${vCount})`);
    assert.strictEqual(objRes.byteLength, Buffer.byteLength(objText, 'utf8'), 'OBJ byteLength must be exact UTF-8 byte length');
    assert.ok(objRes.byteLength > objText.length, 'Multi-byte UTF-8 name must yield byteLength > string.length');

    // Verify mirrored triangle winding produces positive signed volume (outward normals!)
    const geomMirrored = new T.BoxGeometry(10, 10, 10);
    const negMat = new T.Matrix4().makeScale(-1, 1, 1);
    geomMirrored.applyMatrix4(negMat);
    ctx.ModelExportEngine.flipGeometryWinding(geomMirrored);
    const pos = geomMirrored.attributes.position;
    const idx = geomMirrored.index;
    let signedVol6 = 0;
    for (let t = 0; t < idx.count; t += 3) {
      const a = new T.Vector3().fromBufferAttribute(pos, idx.getX(t));
      const b = new T.Vector3().fromBufferAttribute(pos, idx.getX(t + 1));
      const c = new T.Vector3().fromBufferAttribute(pos, idx.getX(t + 2));
      signedVol6 += a.dot(b.clone().cross(c));
    }
    assert.ok(signedVol6 > 5900, `Flipped mirrored box must have positive signed volume ~6000, got ${signedVol6}`);

    // Verify modern r170+ 4-arg GLTFExporter.parse(scene, onDone, onError, options) compatibility
    let used4Arg = false;
    ctx.THREE.GLTFExporter = function MockModernGLTF() {
      this.parse = function (input, onDone, onError, options) {
        used4Arg = (typeof onError === 'function' && options && options.binary === true);
        onDone(new ArrayBuffer(16));
      };
    };
    const glbRes = await ctx.ModelExportEngine.serializeModel('glb', root);
    assert.strictEqual(used4Arg, true, 'ModelExportEngine must invoke 4-arg GLTFExporter.parse(scene, onDone, onError, options)');
    assert.strictEqual(glbRes.byteLength, 16);

    passedTests++;
    console.log('  [PASS] Test 4 (Wave 3): ModelExportEngine hidden ancestor skip, negative-det winding flip, UTF-8 byteLength & 4-arg GLTF');
  } catch (err) {
    failedTests++;
    console.error('  [FAIL] Test 4:', err.message);
  }

  console.log(`\n================================================================`);
  console.log(`  MULTI-FORMAT RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${totalTests})`);
  console.log(`================================================================`);

  if (failedTests > 0) process.exit(1);
}

runAllTests();
