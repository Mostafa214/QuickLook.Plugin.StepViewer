/**
 * test_v465_mass_and_3d_print.js
 * Unit tests for Task T23:
 *  - Canonical computeAssemblyMassSummary (mixed materials, visibleOnly, open-shell guard)
 *  - Non-destructive selectMaterial (default applyMaterialColorTo3D === false)
 *  - Shell-aware FDM Filament & SLA Resin compute3DPrintEstimate
 *  - Custom material create + deleteCustomMaterial round-trip & duplicate rejection
 *  - SolidWorks metadata auto-matching ('AISI 304' -> Stainless Steel 304)
 */

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const THREE = require('three');

const { createCadStore } = require(path.join(__dirname, '../src/web/core/cadStore.js'));
const { createMaterialPipeline } = require(path.join(__dirname, '../src/web/render/materialPipeline.js'));
const {
  createMaterialsEngine,
  compute3DPrintEstimate
} = require(path.join(__dirname, '../src/web/render/materialsEngine.js'));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

console.log('\n=== T23: Unified Mass, Non-Destructive Color & Real FDM/SLA Engine ===');

test('computeAssemblyMassSummary sums mixed per-body materials, honors visibleOnly & guards open shells', () => {
  const store = createCadStore();
  const b0 = { id: 0, name: 'Bracket', visible: true, materialPreset: 'Aluminum 6061-T6', materialDensity: 2.70, data: { volumeMm3: 10000, areaMm2: 3000, isWatertight: true } };
  const b1 = { id: 1, name: 'Bolt', visible: true, materialPreset: 'Carbon Steel 1018', materialDensity: 7.85, data: { volumeMm3: 2000, areaMm2: 800, isWatertight: true } };
  const b2 = { id: 2, name: 'HiddenCap', visible: false, materialPreset: 'ABS Polymer', materialDensity: 1.04, data: { volumeMm3: 5000, areaMm2: 1200, isWatertight: true } };
  store.set('modelBodies', [b0, b1, b2], { silent: true });

  const eng = createMaterialsEngine({ store });
  const summary = eng.computeAssemblyMassSummary({ visibleOnly: true });
  const expectedMass = 10 * 2.70 + 2 * 7.85;
  assert.ok(Math.abs(summary.totalMassGrams - expectedMass) < 1e-6);
  assert.equal(summary.isMixedMaterials, true);
  assert.equal(summary.isOpenShell, false);
  assert.equal(summary.bodies.length, 3, 'Hidden body remains listed in breakdown');
  const hiddenRow = summary.bodies.find((r) => r.name === 'HiddenCap');
  assert.equal(hiddenRow.visible, false);
  assert.equal(hiddenRow.massGrams, 0);
  assert.equal(hiddenRow.percentOfTotal, 0);

  // Open-shell guard
  const openBody = { id: 9, name: 'Surface', visible: true, data: { volumeMm3: 50000, areaMm2: 4000, isWatertight: false } };
  const openSummary = eng.computeAssemblyMassSummary({ bodies: [openBody], visibleOnly: true });
  assert.equal(openSummary.isOpenShell, true);
  assert.equal(openSummary.totalVolumeMm3, 0);
  assert.equal(openSummary.totalMassGrams, 0);
});

test('selectMaterial is non-destructive by default and emits materialsChanged without touching mesh.material', () => {
  const store = createCadStore();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, vertexColors: true });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), baseMat);
  const body = { id: 0, name: 'Part', mesh, material: baseMat, data: { volumeMm3: 1000, isWatertight: true } };
  store.set('modelBodies', [body], { silent: true });

  const pipeline = createMaterialPipeline({ store, getBodies: () => [body] });
  pipeline.registerBody(body);
  const eng = createMaterialsEngine({ store, materialPipeline: pipeline });

  let emitted = null;
  store.on('materialsChanged', (p) => { emitted = p; });
  assert.equal(eng.getApplyMaterialColorTo3D(), false);
  eng.selectMaterial('brass_c360');

  assert.ok(emitted && emitted.materialId === 'brass_c360');
  assert.equal(emitted.appliedColor, false);
  assert.equal(eng.getBodyDensity(body), 8.50);
  assert.equal(mesh.material, baseMat, 'mesh.material must remain untouched when applyMaterialColorTo3D is false');
  assert.equal(baseMat.color.getHex(), 0x3b82f6);
  assert.equal(baseMat.vertexColors, true);

  // Explicit opt-in updates via MaterialPipeline, and resetToCadNativeColors restores L0
  eng.selectMaterial('brass_c360', { applyColor: true });
  assert.notEqual(mesh.material, baseMat);
  assert.equal(mesh.material.color.getHexString(), 'e2b857');
  eng.resetToCadNativeColors();
  assert.equal(mesh.material, baseMat);
  assert.equal(baseMat.color.getHex(), 0x3b82f6);

  mesh.geometry.dispose();
  baseMat.dispose();
});

test('compute3DPrintEstimate computes shell-aware FDM Filament and solid/hollowed SLA Resin accurately', () => {
  // Thin 2mm plate: area = 2000 mm^2, vol = 2000 mm^3, wallMm = 1.2mm -> shell covers 100%!
  const thinPlate = compute3DPrintEstimate({
    volMm3: 2000,
    areaMm2: 2000,
    densityGcm3: 1.24,
    processMode: 'fdm',
    fdmWallMm: 1.2,
    infillPercent: 15,
    filamentDiameterMm: 1.75,
    pricePerKg: 25
  });
  assert.equal(thinPlate.effectiveVolMm3, 2000, 'Thin-walled plate should evaluate 100% solid');

  // Thick solid block 100x100x100 mm: vol=1e6 mm^3, area=6e4 mm^2, wallMm=1.2 -> shell=72000, core=928000
  const thickBlock = compute3DPrintEstimate({
    volMm3: 1_000_000,
    areaMm2: 60_000,
    densityGcm3: 1.24,
    processMode: 'fdm',
    fdmWallMm: 1.2,
    infillPercent: 20,
    filamentDiameterMm: 1.75,
    pricePerKg: 25
  });
  const expectedEff = 72_000 + 928_000 * 0.2;
  assert.ok(Math.abs(thickBlock.effectiveVolMm3 - expectedEff) < 1e-3);
  assert.ok(thickBlock.filamentMeters > 50);

  // SLA Resin: solid vs hollowed
  const slaSolid = compute3DPrintEstimate({
    volMm3: 100_000,
    areaMm2: 20_000,
    densityGcm3: 1.12,
    processMode: 'sla',
    resinMode: 'solid',
    pricePerLiter: 50
  });
  assert.equal(slaSolid.resinMl, 100);
  assert.equal(slaSolid.bottlePercent, 10);
  assert.equal(slaSolid.costUsd, 5);

  const slaHollow = compute3DPrintEstimate({
    volMm3: 100_000,
    areaMm2: 20_000,
    densityGcm3: 1.12,
    processMode: 'sla',
    resinMode: 'hollowed',
    resinWallMm: 2.0,
    pricePerLiter: 50
  });
  assert.equal(slaHollow.resinMl, 40);
  assert.equal(slaHollow.bottlePercent, 4);
  assert.equal(slaHollow.costUsd, 2);
});

test('Custom material create/delete/duplicate rejection & SolidWorks metadata fuzzy match', () => {
  const store = createCadStore();
  const eng = createMaterialsEngine({ store });

  const created = eng.addCustomMaterial('Inconel 718', 8.19);
  assert.ok(created && created.isCustom);
  assert.equal(eng.addCustomMaterial('inconel 718', 8.2), null, 'Duplicate names must be rejected');
  assert.equal(eng.deleteCustomMaterial(created.id), true);
  assert.equal(eng.findMaterial(created.id), null);

  assert.equal(eng.matchMaterialFromMetadata('AISI 304').id, 'ss_304');
  assert.equal(eng.matchMaterialFromMetadata('6061 Alloy').id, 'al_6061');
  assert.equal(eng.matchMaterialFromMetadata('PA12 SLS').id, 'nylon_pa12');
  assert.ok(eng.findMaterial('asa') && eng.findMaterial('uv_resin_sla') && eng.findMaterial('nylon_pa12'));
});

console.log(`\nPassed ${passed} tests.\n`);
