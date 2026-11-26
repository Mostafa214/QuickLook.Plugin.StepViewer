/**
 * Automated Verification Suite: Blueprint HLR, Projection & Preview Studio (Phase 3B)
 * File: tests/test_blueprint_hlr_preview.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const THREE = require('three');
const MeshBVHLib = require('three-mesh-bvh');
const { cadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createBlueprintSvgEngine } = require(path.join(__dirname, '../src/web/tools/blueprintSvgEngine.js'));

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

global.THREE = THREE;
global.MeshBVHLib = MeshBVHLib;

// Mock DOM elements for Preview Studio tests
const mockElements = {
  'blueprint-preview-modal': {
    style: { display: 'none' },
    attrs: { 'aria-hidden': 'true' },
    classes: new Set(),
    setAttribute(k, v) { this.attrs[k] = v; },
    classList: {
      add(c) { mockElements['blueprint-preview-modal'].classes.add(c); },
      remove(c) { mockElements['blueprint-preview-modal'].classes.delete(c); },
      toggle(c, f) { f ? this.add(c) : this.remove(c); }
    }
  },
  'blueprint-preview-stage': {
    innerHTML: ''
  },
  'btn-bp-proj-first': { attrs: {}, classes: new Set(['active']), setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle(c, f) { f ? mockElements['btn-bp-proj-first'].classes.add(c) : mockElements['btn-bp-proj-first'].classes.delete(c); } } },
  'btn-bp-proj-third': { attrs: {}, classes: new Set(), setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle(c, f) { f ? mockElements['btn-bp-proj-third'].classes.add(c) : mockElements['btn-bp-proj-third'].classes.delete(c); } } },
  'btn-bp-hlr-dashed': { attrs: {}, classes: new Set(['active']), setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle(c, f) { f ? mockElements['btn-bp-hlr-dashed'].classes.add(c) : mockElements['btn-bp-hlr-dashed'].classes.delete(c); } } },
  'btn-bp-hlr-clean': { attrs: {}, classes: new Set(), setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle(c, f) { f ? mockElements['btn-bp-hlr-clean'].classes.add(c) : mockElements['btn-bp-hlr-clean'].classes.delete(c); } } }
};

global.document = {
  getElementById: (id) => mockElements[id] || null
};

global.window = {
  modelBodies: [],
  pendingFileName: 'Bracket_HLR_Test.step',
  currentUnit: 'mm',
  MaterialsEngine: {
    getTotalMassKg: () => 2.45,
    getSelectedMaterialName: () => 'Stainless Steel 316L'
  }
};

// Wire v4 ESM blueprintSvgEngine
const bpEngine = createBlueprintSvgEngine({
  store: cadStore,
  getModelBodies: () => global.window.modelBodies,
  getLoadedFileName: () => global.window.pendingFileName,
  materialsEngine: global.window.MaterialsEngine
});
global.window.BlueprintEngine = bpEngine;
global.window.BlueprintSvg = bpEngine;
Object.defineProperty(global.window, 'currentUnit', {
  get: () => cadStore.get('currentUnit'),
  set: (v) => cadStore.set('currentUnit', v),
  configurable: true
});

// Build a 2-body overlapping assembly so hidden lines are guaranteed to exist
function createTestAssembly() {
  const frontPlate = new THREE.Mesh(new THREE.BoxGeometry(40, 40, 10), new THREE.MeshBasicMaterial());
  frontPlate.updateMatrixWorld(true);

  // Smaller rear boss centered behind frontPlate along +Z
  const rearBossGeom = new THREE.BoxGeometry(16, 16, 20);
  rearBossGeom.translate(0, 0, -15);
  const rearBoss = new THREE.Mesh(rearBossGeom, new THREE.MeshBasicMaterial());
  rearBoss.updateMatrixWorld(true);

  return [
    { id: 1, name: 'FrontPlate', mesh: frontPlate },
    { id: 2, name: 'RearBoss', mesh: rearBoss }
  ];
}

console.log('================================================================');
console.log('  BLUEPRINT HLR, PROJECTION & PREVIEW STUDIO SUITE (PHASE 3B)   ');
console.log('================================================================\n');

function runTest(name, fn) {
  totalTests++;
  try {
    fn();
    passedTests++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failedTests++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

window.modelBodies = createTestAssembly();

runTest('Test 1: Zero-arg generateBlueprintSvg() returns valid SVG with <defs>, title block, visible & dashed hidden lines', () => {
  const svg = window.BlueprintEngine.generateSvg();
  assert.ok(typeof svg === 'string' && svg.length > 500, 'SVG output must be a non-empty string');
  assert.ok(svg.includes('<svg ') && svg.includes('</svg>'), 'Must contain root <svg> tags');
  assert.ok(svg.includes('<defs>') && svg.includes('</defs>'), 'Must contain <defs>');
  assert.ok(svg.includes('id="iso-title-block"'), 'Must contain ISO title block');
  assert.ok(svg.includes('PROJECTION: 1st ANGLE'), 'Default projection must be 1st ANGLE');
  assert.ok(svg.includes('class="bp-visible-edges"'), 'Must contain visible contour group');
  assert.ok(svg.includes('stroke="#0f172a" stroke-width="1.3"'), 'Visible contours must use #0f172a 1.3px stroke');
  assert.ok(svg.includes('class="bp-hidden-edges"'), 'Must contain hidden-line dashed group when occluded edges exist');
  assert.ok(svg.includes('stroke="#94a3b8" stroke-width="0.65" stroke-dasharray="4,3"'), 'Hidden lines must use #94a3b8 0.65px 4,3 dasharray');
});

runTest('Test 2: showHiddenLines: false omits hidden-line dashed group while keeping visible contours', () => {
  const svg = window.BlueprintEngine.generateSvg({ showHiddenLines: false });
  assert.ok(svg.includes('class="bp-visible-edges"'), 'Visible contours must still be rendered');
  assert.ok(!svg.includes('class="bp-hidden-edges"'), 'Hidden-line group must be omitted when showHiddenLines is false');
  assert.ok(!svg.includes('stroke-dasharray="4,3"'), 'Hidden-line dasharray must be omitted when showHiddenLines is false');
});

runTest('Test 3: projection: "third" updates title block text to 3rd ANGLE and renders ASME symbol', () => {
  const svg = window.BlueprintEngine.generateSvg({ projection: 'third' });
  assert.ok(svg.includes('PROJECTION: 3rd ANGLE'), 'Title block must display PROJECTION: 3rd ANGLE');
  assert.ok(svg.includes('id="projection-symbol-third"'), 'Must render ASME Third-Angle projection symbol');
  assert.ok(!svg.includes('PROJECTION: 1st ANGLE'), 'Must not contain 1st ANGLE label');
});

runTest('Test 4: unit: "in" formats dimension callouts and title block units in inches', () => {
  const svg = window.BlueprintEngine.generateSvg({ unit: 'in' });
  assert.ok(svg.includes('UNITS:'), 'Must include UNITS label');
  assert.ok(svg.includes('INCHES'), 'Title block units must be INCHES');
  assert.ok(svg.includes(' in</text>'), 'Dimension labels must use inch suffix');
});

runTest('Test 5: openBlueprintPreview / refreshBlueprintPreview / closeBlueprintPreview are exported and drive DOM stage', () => {
  assert.strictEqual(typeof window.BlueprintEngine.openBlueprintPreview, 'function');
  assert.strictEqual(typeof window.BlueprintEngine.refreshBlueprintPreview, 'function');
  assert.strictEqual(typeof window.BlueprintEngine.closeBlueprintPreview, 'function');
  assert.strictEqual(window.BlueprintSvg.openBlueprintPreview, window.BlueprintEngine.openBlueprintPreview);

  const opened = window.BlueprintEngine.openBlueprintPreview();
  assert.strictEqual(opened, true, 'openBlueprintPreview must return true when model is loaded');
  assert.strictEqual(mockElements['blueprint-preview-modal'].style.display, 'flex');
  assert.ok(mockElements['blueprint-preview-stage'].innerHTML.includes('<svg '), 'Preview stage must contain live SVG');

  window.BlueprintEngine.refreshBlueprintPreview({ projection: 'third', showHiddenLines: false });
  const stageHtml = mockElements['blueprint-preview-stage'].innerHTML;
  assert.ok(stageHtml.includes('PROJECTION: 3rd ANGLE'), 'Refresh must update projection in stage SVG');
  assert.ok(!stageHtml.includes('class="bp-hidden-edges"'), 'Refresh must omit hidden edges when showHiddenLines is false');
  assert.ok(mockElements['btn-bp-proj-third'].classes.has('active'), '3rd Angle button must become active');
  assert.ok(mockElements['btn-bp-hlr-clean'].classes.has('active'), 'Clean HLR button must become active');

  window.BlueprintEngine.closeBlueprintPreview();
  assert.strictEqual(mockElements['blueprint-preview-modal'].style.display, 'none');
});

function extractViewCoords(svg, viewId) {
  const m = svg.match(new RegExp(`id="view-${viewId}"[^>]*data-cx="([0-9.]+)"[^>]*data-cy="([0-9.]+)"`));
  return m ? { cx: parseFloat(m[1]), cy: parseFloat(m[2]) } : null;
}

runTest('Test 6 (Wave 3): ISO First-Angle vs ASME Third-Angle view layout ordering', () => {
  const svgFirst = window.BlueprintEngine.generateSvg({ projection: 'first' });
  const f1 = extractViewCoords(svgFirst, 'front');
  const t1 = extractViewCoords(svgFirst, 'top');
  const r1 = extractViewCoords(svgFirst, 'right');
  assert.ok(f1 && t1 && r1, 'First-angle SVG must include view data-cx/data-cy');
  assert.ok(t1.cy > f1.cy, `ISO First-Angle: Top (${t1.cy}) must be BELOW Front (${f1.cy})`);
  assert.ok(r1.cx < f1.cx, `ISO First-Angle: Right (${r1.cx}) must be to the LEFT of Front (${f1.cx})`);

  const svgThird = window.BlueprintEngine.generateSvg({ projection: 'third' });
  const f3 = extractViewCoords(svgThird, 'front');
  const t3 = extractViewCoords(svgThird, 'top');
  const r3 = extractViewCoords(svgThird, 'right');
  assert.ok(f3 && t3 && r3, 'Third-angle SVG must include view data-cx/data-cy');
  assert.ok(t3.cy < f3.cy, `ASME Third-Angle: Top (${t3.cy}) must be ABOVE Front (${f3.cy})`);
  assert.ok(r3.cx > f3.cx, `ASME Third-Angle: Right (${r3.cx}) must be to the RIGHT of Front (${f3.cx})`);
});

runTest('Test 7 (Wave 3): Segment-splitting HLR, full-height vertical centerline, physical A3 scale & orthonormal isometric', () => {
  // Long rear bar (60mm wide) partially hidden behind a narrower front plate (20mm wide)
  const narrowFront = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 6), new THREE.MeshBasicMaterial());
  narrowFront.position.set(0, 0, 10);
  narrowFront.updateMatrixWorld(true);
  const wideRear = new THREE.Mesh(new THREE.BoxGeometry(60, 10, 6), new THREE.MeshBasicMaterial());
  wideRear.position.set(0, 0, -10);
  wideRear.updateMatrixWorld(true);

  window.modelBodies = [
    { id: 1, name: 'NarrowFront', mesh: narrowFront },
    { id: 2, name: 'WideRear', mesh: wideRear }
  ];

  const svg = window.BlueprintEngine.generateSvg({ projection: 'third', showHiddenLines: true });
  const frontBlock = svg.split('id="view-front"')[1].split('id="view-right"')[0];
  assert.ok(frontBlock.includes('class="bp-hidden-edges"'), 'Partially occluded rear bar must produce split hidden segments');
  assert.ok(frontBlock.includes('class="bp-visible-edges"'), 'Exposed ends of rear bar must remain visible segments');

  // Verify full-height vertical centerline (not half-height!)
  const clBlock = frontBlock.split('class="bp-centerlines"')[1].split('</g>')[0];
  const clLines = [...clBlock.matchAll(/<line x1="([0-9.-]+)" y1="([0-9.-]+)" x2="([0-9.-]+)" y2="([0-9.-]+)"/g)];
  assert.strictEqual(clLines.length, 2, 'Centerline group must have 2 lines');
  const hMidY = parseFloat(clLines[0][2]);
  const vY1 = parseFloat(clLines[1][2]);
  const vY2 = parseFloat(clLines[1][4]);
  assert.ok(vY1 < hMidY && vY2 > hMidY, `Vertical centerline [${vY1}, ${vY2}] must span BOTH sides of horizontal centerline ${hMidY}`);
  assert.ok(Math.abs((vY1 + vY2) / 2 - hMidY) < 0.2, 'Vertical centerline must be symmetric about geomMidY');

  // Verify physical A3 scale & assembled body position preservation (not collapsed to 0,0,0!)
  // Rear bar at z=-10 (thickness 6 -> z in [-13, -7]) and Front plate at z=+10 (z in [7, 13]) -> total Z span MUST be 26.00 mm!
  assert.ok(svg.includes('26.00 mm'), 'Assembled body positions must NOT be zeroed (expected 26.00 mm Z span)');

  // Verify true orthonormal isometric projection on a 50mm cube (zero 1.225x vertical stretch)
  const cube = new THREE.Mesh(new THREE.BoxGeometry(50, 50, 50), new THREE.MeshBasicMaterial());
  cube.updateMatrixWorld(true);
  window.modelBodies = [{ id: 1, name: 'UnitCube', mesh: cube }];
  const cubeSvg = window.BlueprintEngine.generateSvg({ projection: 'third' });
  const scaleRatio = parseFloat(cubeSvg.match(/data-scale-ratio="([0-9.]+)"/)[1]);
  const pxPerMm = parseFloat(cubeSvg.match(/data-px-per-mm="([0-9.]+)"/)[1]);
  assert.ok(Math.abs(pxPerMm - (1200 / 420)) < 1e-3, 'PX_PER_MM must match A3 420mm landscape');

  const isoBlock = cubeSvg.split('id="view-iso"')[1].split('id="iso-title-block"')[0];
  const isoLines = [...isoBlock.split('class="bp-visible-edges"')[1].matchAll(/x1="([0-9.-]+)" y1="([0-9.-]+)" x2="([0-9.-]+)" y2="([0-9.-]+)"/g)];
  let minIsoY = Infinity, maxIsoY = -Infinity;
  isoLines.forEach(m => {
    minIsoY = Math.min(minIsoY, parseFloat(m[2]), parseFloat(m[4]));
    maxIsoY = Math.max(maxIsoY, parseFloat(m[2]), parseFloat(m[4]));
  });
  // True orthonormal isometric height of a 50mm cube = 50 * 4 / sqrt(6) * viewScale = 50 * 1.632993 * viewScale
  // (Old stretched formula gave 50 * 2.0 * viewScale — 1.225x too tall!)
  const expectedIsoHeight = (50 * 4 / Math.sqrt(6)) * (scaleRatio * pxPerMm);
  assert.ok(Math.abs((maxIsoY - minIsoY) - expectedIsoHeight) < 1.0,
    `True orthonormal iso height expected ${expectedIsoHeight.toFixed(1)}px, got ${(maxIsoY - minIsoY).toFixed(1)}px`);
});

runTest('Test 8 (Wave 3): Proper JPEG SOF marker walker skips APP1 fake 0xFFC0 & blueprintWorker generates SVG', () => {
  // Craft synthetic JPEG: SOI + APP1 containing fake 0xFF 0xC0 + real SOF0 (width=1920, height=1080) + EOI
  const fakeAppPayload = [0x45, 0x78, 0x69, 0x66, 0xFF, 0xC0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xC8];
  const appLen = fakeAppPayload.length + 2;
  const sof0 = [0xFF, 0xC0, 0x00, 0x0B, 0x08, (1080 >> 8) & 0xFF, 1080 & 0xFF, (1920 >> 8) & 0xFF, 1920 & 0xFF, 0x01, 0x01, 0x11, 0x00];
  const bytes = new Uint8Array([
    0xFF, 0xD8,
    0xFF, 0xE1, (appLen >> 8) & 0xFF, appLen & 0xFF, ...fakeAppPayload,
    ...sof0,
    0xFF, 0xD9
  ]);
  const dims = window.BlueprintEngine.parseJpegDimensions(bytes);
  assert.ok(dims, 'parseJpegDimensions must succeed');
  assert.strictEqual(dims.width, 1920, `Must skip fake APP1 0xFFC0 and read real width 1920, got ${dims.width}`);
  assert.strictEqual(dims.height, 1080, `Must read real height 1080, got ${dims.height}`);

  // Verify blueprintCore.js directly in Node
  const workerCore = require(path.join(__dirname, '../src/web/core/blueprintCore.js'));
  const boxGeom = new THREE.BoxGeometry(30, 20, 10);
  const wSvg = workerCore.generateBlueprintFromSerialized({
    bodies: [{
      positions: new Float32Array(boxGeom.attributes.position.array),
      indices: new Uint32Array(boxGeom.index.array),
      matrixWorld: Array.from(new THREE.Matrix4().elements)
    }],
    meta: { projection: 'third', showHiddenLines: true, partName: 'WorkerPart' }
  }, THREE, global.MeshBVHLib);
  assert.ok(typeof wSvg === 'string' && wSvg.includes('WorkerPart') && wSvg.includes('3rd ANGLE'), 'blueprintWorker.js must assemble valid SVG');
});

console.log(`\n================================================================`);
console.log(`  HLR & PREVIEW RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${totalTests})`);
console.log(`================================================================`);

if (failedTests > 0) process.exit(1);
