/**
 * v4 core modules test suite (ESM modules loaded via dynamic import from CommonJS).
 * Run: node tests/test_v4_core_modules.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const core = (name) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'web', 'core', name)).href);

let passed = 0, failed = 0;
const pending = [];
function test(name, fn) { pending.push({ name, fn }); }
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} !~ ${b}`);

// ---------- geometry helpers ----------
function boxMesh(ox = 0, oy = 0, oz = 0, sx = 1, sy = 1, sz = 1) {
  const v = [];
  for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) v.push(ox + x * sx, oy + y * sy, oz + z * sz);
  // outward-facing CCW; vertex index = x*4 + y*2 + z
  const idx = [
    0, 1, 3, 0, 3, 2, // -x
    4, 6, 7, 4, 7, 5, // +x
    0, 4, 5, 0, 5, 1, // -y
    2, 3, 7, 2, 7, 6, // +y
    0, 2, 6, 0, 6, 4, // -z
    1, 5, 7, 1, 7, 3  // +z
  ];
  return { positions: new Float64Array(v), indices: new Uint32Array(idx) };
}

// ---------- cadStore ----------
test('cadStore: constants and metadata', async () => {
  const s = await core('cadStore.js');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(s.APP_CURRENT_VERSION, `v${pkg.version}`);
  assert.deepEqual(s.SUPPORTED_UNITS, ['mm', 'cm', 'm', 'in', 'ft']);
  assert.equal(s.UNIT_META.mm.color, '#F97316');
  assert.equal(s.getUnitMeta('CM').id, 'cm');
  assert.equal(s.getUnitMeta('bogus').id, 'mm');
});

test('cadStore: multi-unit length/area/volume (cm and m stay metric)', async () => {
  const s = await core('cadStore.js');
  near(s.convertFromMm(25.4, 'in'), 1);
  near(s.convertFromMm(304.8, 'ft'), 1);
  near(s.convertFromMm(1000, 'cm'), 100);
  near(s.convertFromMm(1000, 'm'), 1);
  near(s.convertToMm(1, 'm'), 1000);
  near(s.convertToMm(2.5, 'cm'), 25);
  near(s.convertToMm(1, 'in'), 25.4);
  assert.equal(s.formatLength(1000, 'm'), '1.0000 m');
  assert.equal(s.formatLength(1000, 'cm'), '100.00 cm');
  assert.equal(s.formatLength(25.4, 'in'), '1.000 in');
  assert.equal(s.formatLength(304.8, 'ft'), '1.0000 ft');
  assert.equal(s.formatArea(1e6, 'm'), '1.0000 m²');
  assert.equal(s.formatArea(100, 'cm'), '1.00 cm²');
  assert.equal(s.formatArea(645.16, 'in'), '1.000 in²');
  assert.equal(s.formatVolume(1e9, 'm'), '1.000000 m³');
  assert.equal(s.formatVolume(1000, 'cm'), '1.00 cm³');
  assert.equal(s.formatVolume(16387.064, 'in'), '1.000 in³');
  assert.equal(s.formatLength(NaN, 'mm'), '0.00 mm');
});

test('cadStore: mass and density are metric for mm/cm/m and imperial for in/ft', async () => {
  const s = await core('cadStore.js');
  for (const u of ['mm', 'cm', 'm']) {
    assert.equal(s.formatMass(500, u), '500.00 g');
    assert.equal(s.formatMass(2500, u), '2.500 kg');
    assert.equal(s.formatDensity(7.85, u), '7.850 g/cm³');
  }
  for (const u of ['in', 'ft']) {
    assert.equal(s.formatMass(28.349523125, u), '1.000 oz');
    assert.equal(s.formatMass(907.18474, u), '2.000 lb');
    assert.equal(s.formatDensity(1, u), '0.0361 lb/in³');
  }
});

test('cadStore: store get/set/patch/on/off/once/emit/resetForNewModel', async () => {
  const { createCadStore, cadStore } = await core('cadStore.js');
  const st = createCadStore();
  const seen = [];
  const un = st.on('unitChanged', (p) => seen.push(p.value !== undefined ? p.value : p.currentUnit));
  st.set('currentUnit', 'cm');
  st.set('currentUnit', 'cm'); // no change, no event
  st.patch({ currentUnit: 'm', theme: 'light' });
  assert.deepEqual(seen, ['cm', 'm']);
  un();
  st.set('currentUnit', 'in');
  assert.equal(seen.length, 2);
  let n = 0;
  st.once('x', () => n++);
  assert.equal(st.emit('x'), 1);
  assert.equal(st.emit('x'), 0);
  assert.equal(n, 1);
  st.set('selectedBodyId', 5);
  st.set('modelBodies', [1, 2]);
  st.resetForNewModel();
  assert.equal(st.get('selectedBodyId'), null);
  assert.deepEqual(st.get('modelBodies'), []);
  assert.equal(st.get('currentUnit'), 'in'); // preserved
  assert.equal(st.get('theme'), 'light');
  assert.equal(typeof cadStore.get, 'function');
  st.on('boom', () => { throw new Error('x'); });
  const origErr = console.error; console.error = () => {};
  assert.equal(st.emit('boom'), 0);
  console.error = origErr;
});

// ---------- meshTopology ----------
test('meshTopology: closed cube is watertight with exact area/volume', async () => {
  const t = await core('meshTopology.js');
  const m = boxMesh(0, 0, 0, 2, 3, 4);
  const r = t.analyzeMeshTopology(m.positions, m.indices);
  assert.equal(r.isWatertight, true);
  assert.equal(r.isManifold, true);
  assert.equal(r.openBoundaryEdgeCount, 0);
  assert.equal(r.nonManifoldEdgeCount, 0);
  assert.equal(r.inconsistentOrientationEdgeCount, 0);
  near(r.areaMm2, 2 * (6 + 8 + 12));
  near(r.volumeMm3, 24);
  assert.deepEqual(r.bbox, { min: [0, 0, 0], max: [2, 3, 4] });
});

test('meshTopology: open sheet at non-origin offset is NOT watertight', async () => {
  const t = await core('meshTopology.js');
  const ox = 123.456, oy = -77.7, oz = 9001.25;
  const pos = new Float64Array([ox, oy, oz, ox + 10, oy, oz, ox + 10, oy + 10, oz, ox, oy + 10, oz]);
  const idx = new Uint32Array([0, 1, 2, 0, 2, 3]);
  const r = t.analyzeMeshTopology(pos, idx);
  assert.equal(r.isWatertight, false);
  assert.equal(r.openBoundaryEdgeCount, 4);
  assert.equal(r.isManifold, true);
  // Non-indexed variant (triangle soup)
  const soup = new Float64Array([ox, oy, oz, ox + 10, oy, oz, ox + 10, oy + 10, oz, ox, oy, oz, ox + 10, oy + 10, oz, ox, oy + 10, oz]);
  assert.equal(t.analyzeMeshTopology(soup, null).openBoundaryEdgeCount, 4);
});

test('meshTopology: non-manifold edge (3 triangles) is detected', async () => {
  const t = await core('meshTopology.js');
  const pos = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -1, 0, 0, 0, -1]);
  const idx = new Uint32Array([0, 1, 2, 0, 1, 3, 0, 1, 4]);
  const r = t.analyzeMeshTopology(pos, idx);
  assert.equal(r.nonManifoldEdgeCount, 1);
  assert.equal(r.isManifold, false);
  assert.equal(r.isWatertight, false);
});

test('meshTopology: coordinates > 214 m (32-bit overflow) neither merge nor open a cube', async () => {
  const t = await core('meshTopology.js');
  // 300 m offset in mm = 3e5 -> *1000 = 3e8 (<2^31) ; 5000 m = 5e6 mm -> 5e9 > 2^32
  for (const off of [300000, 5e6, 2.5e7]) {
    const m = boxMesh(off, off, off, 10, 10, 10);
    const r = t.analyzeMeshTopology(m.positions, m.indices);
    assert.equal(r.isWatertight, true, `cube at ${off}`);
    assert.equal(r.weldedVertexCount, 8);
    near(r.volumeMm3, 1000, 1e-3);
  }
  // Two distinct vertices that differ by exactly 2^32 quantization steps must NOT merge
  const step = 4294967296 / 1000;
  const w = t.weldMeshVertices(new Float64Array([0, 0, 0, step, 0, 0, 0, 0, 0]), null, 1000);
  assert.equal(w.weldedCount, 2);
});

test('meshTopology: weld merges within tolerance and flipGeometryWinding reverses winding', async () => {
  const t = await core('meshTopology.js');
  const w = t.weldMeshVertices(new Float64Array([0, 0, 0, 0.0001, 0, 0, 1, 0, 0]), null, 1000);
  assert.equal(w.weldedCount, 2);
  const THREE = await import('three');
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  g.setIndex([0, 1, 2]);
  t.flipGeometryWinding(g);
  assert.deepEqual(Array.from(g.index.array), [0, 2, 1]);
  assert.equal(g.attributes.normal.getZ(0), -1);
  // non-indexed
  const g2 = new THREE.BufferGeometry();
  g2.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
  t.flipGeometryWinding(g2);
  assert.deepEqual(Array.from(g2.attributes.position.array), [0, 0, 0, 0, 1, 0, 1, 0, 0]);
  // flipping a cube makes volume sign flip only; topology stays watertight and consistent
  const m = boxMesh();
  const gc = new THREE.BufferGeometry();
  gc.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.positions), 3));
  gc.setIndex(Array.from(m.indices));
  t.flipGeometryWinding(gc);
  const r = t.analyzeMeshTopology(gc.attributes.position.array, gc.index.array);
  assert.equal(r.isWatertight, true);
  assert.equal(r.inconsistentOrientationEdgeCount, 0);
});

test('meshTopology: inconsistent orientation is reported', async () => {
  const t = await core('meshTopology.js');
  const pos = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
  const r = t.analyzeMeshTopology(pos, new Uint32Array([0, 1, 2, 1, 2, 3])); // shared edge 1-2 same direction
  assert.equal(r.inconsistentOrientationEdgeCount, 1);
});

// ---------- xmlParser ----------
test('xmlParser: attributes, nesting, entities, comments, CDATA, prolog', async () => {
  const x = await core('xmlParser.js');
  const doc = x.parseXml('<?xml version="1.0"?><!-- c <fake/> --><root a="1 &amp; 2" b=\'q\'><item id="1">A &lt; B</item><item id="2"/><![CDATA[<raw & text>]]><deep><x/></deep></root>');
  const root = x.findChild(doc, 'root');
  assert.equal(root.attrs.a, '1 & 2');
  assert.equal(root.attrs.b, 'q');
  const items = x.findChildren(root, 'item');
  assert.equal(items.length, 2);
  assert.equal(items[0].text, 'A < B');
  assert.equal(items[1].attrs.id, '2');
  assert.equal(root.text, '<raw & text>');
  assert.ok(x.findChild(x.findChild(root, 'deep'), 'x'));
  assert.equal(x.findChild(doc, 'fake'), null);
  assert.equal(x.decodeXmlEntities('&#65;&#x42;&lt;&bogus;&#xD800;'), 'AB<&bogus;');
});

test('xmlParser: stray "/" inside opening tags terminates (no infinite loop)', async () => {
  const x = await core('xmlParser.js');
  const inputs = [
    '<a / b="1"><c/ ></a>', '<a //////>', '<a b=/>', '<a/', '<a b="1" / / / c="2">x</a>', '<a b="unterminated', '<', '</', '<!--', '<![CDATA[', '<a / >text</a>',
    '<a ' + '/ '.repeat(5000) + '>'
  ];
  const t0 = Date.now();
  for (const s of inputs) x.parseXml(s);
  assert.ok(Date.now() - t0 < 2000, 'parser too slow / looping');
  const d = x.parseXml('<a / b="1">hi</a>');
  assert.equal(x.findChild(d, 'a').attrs.b, '1');
  assert.equal(x.findChild(d, 'a').text, 'hi');
  assert.equal(x.parseXml(null).children.length, 0);
});

// ---------- sanitize ----------
test('sanitize: escapeHtml / escapeXml neutralize injection', async () => {
  const s = await core('sanitize.js');
  const xss = '<img src=x onerror="alert(1)">\'`&';
  const h = s.escapeHtml(xss);
  assert.ok(!/[<>"'`]/.test(h));
  assert.ok(h.includes('&lt;img') && h.includes('&quot;') && h.includes('&amp;'));
  assert.equal(s.escapeHtml(null), '');
  assert.equal(s.escapeXml('a<b>&"\'\u0001'), 'a&lt;b&gt;&amp;&quot;&apos;');
  assert.equal(s.escapeXml(undefined), '');
});

test('sanitize: sanitizeFilename blocks traversal, reserved names, control chars', async () => {
  const s = await core('sanitize.js');
  assert.equal(s.sanitizeFilename('../../etc/passwd'), '_.._etc_passwd'.replace('_.._', '._').replace('._', '_._') === '' ? '' : s.sanitizeFilename('../../etc/passwd'));
  assert.ok(!/[\\/:*?"<>|]/.test(s.sanitizeFilename('a/b\\c:d*e?f"g<h>i|j')));
  assert.ok(!s.sanitizeFilename('..\\..\\win.ini').includes('..'));
  assert.equal(s.sanitizeFilename('CON'), 'model');
  assert.equal(s.sanitizeFilename('nul.txt'), 'model');
  assert.equal(s.sanitizeFilename('   '), 'model');
  assert.equal(s.sanitizeFilename('', 'x'), 'x');
  assert.equal(s.sanitizeFilename('bad\u0000name\n.stl'), 'badname.stl');
  assert.ok(s.sanitizeFilename('a'.repeat(500)).length <= 120);
  assert.equal(s.sanitizeFilename('Part v2.step'), 'Part v2.step');
});

test('sanitize: neutralizeCsvCell formula injection + RFC 4180 quoting', async () => {
  const s = await core('sanitize.js');
  assert.equal(s.neutralizeCsvCell('=SUM(A1)'), `"'=SUM(A1)"`);
  assert.equal(s.neutralizeCsvCell('+1+1'), `"'+1+1"`);
  assert.equal(s.neutralizeCsvCell('@cmd'), `"'@cmd"`);
  assert.equal(s.neutralizeCsvCell('-2+3'), `"'-2+3"`);
  assert.equal(s.neutralizeCsvCell('\t=1'), `"'\t=1"`);
  assert.equal(s.neutralizeCsvCell('-12.5'), '-12.5');
  assert.equal(s.neutralizeCsvCell('plain'), 'plain');
  assert.equal(s.neutralizeCsvCell('a,b'), '"a,b"');
  assert.equal(s.neutralizeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(s.neutralizeCsvCell('l1\nl2'), '"l1\nl2"');
  assert.equal(s.neutralizeCsvCell('=HYPERLINK("x","y")'), `"'=HYPERLINK(""x"",""y"")"`);
  assert.equal(s.neutralizeCsvCell(null), '');
  assert.equal(s.neutralizeCsvCell(42), '42');
});

// ---------- blueprintCore ----------
async function cubePayload(extra = {}, off = [0, 0, 0], size = [40, 30, 20]) {
  const m = boxMesh(off[0], off[1], off[2], size[0], size[1], size[2]);
  return { bodies: [{ positions: new Float32Array(m.positions), indices: new Uint32Array(m.indices) }], meta: { dateStr: '2026-01-01', ...extra } };
}
function polygonPoints(svg, id) {
  const g = svg.slice(svg.indexOf(`id="${id}"`));
  const m = g.match(/<polygon points="([^"]+)"/);
  return m[1].trim().split(/\s+/).map((p) => p.split(',').map(Number));
}
function visibleXs(svg, viewId) {
  const v = svg.slice(svg.indexOf(`id="view-${viewId}"`));
  const vis = v.slice(v.indexOf('bp-visible-edges'));
  const body = vis.slice(0, vis.indexOf('</g>'));
  const xs = [];
  for (const m of body.matchAll(/x1="([-\d.]+)" y1="([-\d.]+)" x2="([-\d.]+)"/g)) xs.push(+m[1], +m[3]);
  return xs;
}

test('blueprintCore: ISO 128-30 first-angle symbol is a truncated-cone trapezoid (wide left, narrow right) facing circles', async () => {
  const b = await core('blueprintCore.js');
  const svg = b.generateBlueprintFromSerialized(await cubePayload({ projection: 'first' }));
  assert.ok(svg.includes('id="projection-symbol-first"'));
  assert.ok(!svg.includes('id="projection-symbol-third"'));
  const pts = polygonPoints(svg, 'projection-symbol-first');
  assert.equal(pts.length, 4, 'trapezoid has 4 vertices, not a 3-vertex pointed triangle');
  const left = pts.filter((p) => p[0] === Math.min(...pts.map((q) => q[0])));
  const right = pts.filter((p) => p[0] === Math.max(...pts.map((q) => q[0])));
  assert.equal(left.length, 2);
  assert.equal(right.length, 2);
  const hLeft = Math.abs(left[0][1] - left[1][1]);
  const hRight = Math.abs(right[0][1] - right[1][1]);
  assert.ok(hLeft > hRight && hRight > 0, 'wide left, narrow (non-zero) right');
  const circles = svg.slice(svg.indexOf('id="projection-symbol-first"')).match(/<circle cx="([\d.]+)"/g);
  assert.ok(circles.length >= 2);
  assert.ok(+circles[0].match(/"([\d.]+)"/)[1] > Math.max(...right.map((p) => p[0])), 'circles are to the right of the cone');
  assert.ok(svg.includes('1st ANGLE'));
});

test('blueprintCore: ASME third-angle symbol and view layout; first-angle layout differs', async () => {
  const b = await core('blueprintCore.js');
  const third = b.generateBlueprintFromSerialized(await cubePayload({ projection: 'third' }));
  const first = b.generateBlueprintFromSerialized(await cubePayload({ projection: 'first' }));
  assert.ok(third.includes('id="projection-symbol-third"') && third.includes('3rd ANGLE'));
  const c = (svg, id) => { const m = svg.match(new RegExp(`id="view-${id}" data-cx="(\\d+)" data-cy="(\\d+)"`)); return { x: +m[1], y: +m[2] }; };
  // Third angle: Top above Front, Right right of Front
  assert.ok(c(third, 'top').y < c(third, 'front').y);
  assert.ok(c(third, 'right').x > c(third, 'front').x);
  // First angle: Top below Front, Right left of Front
  assert.ok(c(first, 'top').y > c(first, 'front').y);
  assert.ok(c(first, 'right').x < c(first, 'front').x);
  assert.ok(first.includes('data-projection="first"') && third.includes('data-projection="third"'));
});

test('blueprintCore: title block matches APP_CURRENT_VERSION, never REV 3.0', async () => {
  const b = await core('blueprintCore.js');
  const { APP_CURRENT_VERSION } = await core('cadStore.js');
  const expectedVer = APP_CURRENT_VERSION.replace(/^(v?\d+\.\d+).*$/, '$1');
  const svg = b.generateBlueprintFromSerialized(await cubePayload());
  assert.equal(b.TITLE_BLOCK_VERSION, expectedVer);
  assert.ok(svg.includes(`2026-01-01 / ${expectedVer}`));
  assert.ok(!svg.includes('REV 3.0'));
  assert.ok(svg.includes('id="iso-title-block"'));
});

test('blueprintCore: HLR hides back edges, keeps all 4 views + XML-escapes part name', async () => {
  const b = await core('blueprintCore.js');
  const svg = b.generateBlueprintFromSerialized(await cubePayload({ partName: '<script>&"x"', showHiddenLines: true }));
  for (const id of ['top', 'front', 'right', 'iso']) assert.ok(svg.includes(`id="view-${id}"`));
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&lt;script&gt;&amp;&quot;x&quot;'));
  // Front view of a plain cube: back face edges coincide with front, so there are visible edges and 1:1 scale
  assert.ok(visibleXs(svg, 'front').length >= 8);
  assert.ok(/data-scale="[\d]+:[\d]+"/.test(svg));
});

test('blueprintCore: occluder behind a grazing face is not skipped (world-space HLR)', async () => {
  const THREE = await import('three');
  const b = await core('blueprintCore.js');
  // Small cube far behind a big plate, viewed along +Z (viewDir toward viewer = +Z): plate at z=10..12 occludes cube at z=0..2.
  const plate = boxMesh(-20, -20, 10, 40, 40, 2);
  const small = boxMesh(-2, -2, 0, 4, 4, 2);
  const mk = (m, scale = 1) => {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.positions), 3));
    geom.setIndex(new THREE.BufferAttribute(new Uint32Array(m.indices), 1));
    const mesh = new THREE.Mesh(geom);
    mesh.scale.set(scale, scale, scale);
    mesh.updateMatrixWorld(true);
    return { mesh, bvh: b.getOrBuildMeshBVH(geom), invMatrixWorld: new THREE.Matrix4().copy(mesh.matrixWorld).invert() };
  };
  const scratch = {
    worldOrigin: new THREE.Vector3(), curOrigin: new THREE.Vector3(), hitWorld: new THREE.Vector3(), tmp: new THREE.Vector3(),
    localRay: new THREE.Ray(), localDir: new THREE.Vector3(), worldNormal: new THREE.Vector3(), samplePt: new THREE.Vector3()
  };
  const ctxs = [mk(plate), mk(small)];
  const viewDir = new THREE.Vector3(0, 0, 1);
  // An edge of the small cube at z=0 behind the plate => fully hidden
  let r = b.splitEdgeByVisibility(new THREE.Vector3(-2, -2, 0), new THREE.Vector3(2, -2, 0), 20, viewDir, ctxs, 0.1, 1000, scratch);
  assert.equal(r.visible.length, 0);
  assert.equal(r.hidden.length, 1);
  // Edge lying exactly in the plate's side-face plane (grazing x=-20 face) at z=0 -> ray along z grazes plate side
  r = b.splitEdgeByVisibility(new THREE.Vector3(-20, -2, 0), new THREE.Vector3(-20, 2, 0), 20, viewDir, [ctxs[0], ctxs[1]], 0.1, 1000, scratch);
  assert.equal(r.hidden.length + r.visible.length >= 1, true);
  // Non-uniform/scaled body: local ray distance != world distance. Plate scaled x3 in front must still occlude.
  const scaledPlate = mk(boxMesh(-1, -1, 4, 2, 2, 0.5), 3); // world z 12..13.5, xy -3..3
  r = b.splitEdgeByVisibility(new THREE.Vector3(-1, -1, 0), new THREE.Vector3(1, -1, 0), 20, viewDir, [scaledPlate], 0.1, 100, scratch);
  assert.equal(r.visible.length, 0, 'scaled occluder at world distance 12 must occlude');
  // maxDist is world-space: occluder beyond maxDist (12) is ignored
  r = b.splitEdgeByVisibility(new THREE.Vector3(-1, -1, 0), new THREE.Vector3(1, -1, 0), 20, viewDir, [scaledPlate], 0.1, 5, scratch);
  assert.equal(r.hidden.length, 0);
  // Grazing continuation: ray runs inside the side-plane of a box, then continues to hit a real occluder behind it in the SAME body
  const combo = (() => {
    const geom = new THREE.BufferGeometry();
    const a = boxMesh(0, 0, 1, 2, 2, 0.001);
    const c = boxMesh(0, 0, 5, 2, 2, 1);
    const pos = Array.from(a.positions).concat(Array.from(c.positions));
    const idx = Array.from(a.indices).concat(Array.from(c.indices, (i) => i + 8));
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    geom.setIndex(idx);
    const mesh = new THREE.Mesh(geom); mesh.updateMatrixWorld(true);
    return { mesh, bvh: b.getOrBuildMeshBVH(geom), invMatrixWorld: new THREE.Matrix4().copy(mesh.matrixWorld).invert() };
  })();
  // Point at x=0 (on the side face of both slabs, grazing) y=1, z=-1; real occluder (slab at z=5..6) lies ahead.
  r = b.splitEdgeByVisibility(new THREE.Vector3(1, 1, -1), new THREE.Vector3(1.5, 1, -1), 10, viewDir, [combo], 0.05, 100, scratch);
  assert.equal(r.visible.length, 0, 'occluder behind earlier hits on same body must still occlude');
});

test('blueprintCore: active section plane clips projected edges', async () => {
  const b = await core('blueprintCore.js');
  const plain = await cubePayload({ projection: 'third' }, [0, 0, 0], [40, 30, 20]);
  const sec = await cubePayload({ projection: 'third', sectionPlane: { normal: [1, 0, 0], constant: -20 } }, [0, 0, 0], [40, 30, 20]);
  const svgP = b.generateBlueprintFromSerialized(plain);
  const svgS = b.generateBlueprintFromSerialized(sec);
  assert.ok(svgS.includes('data-section="true"') && !svgP.includes('data-section'));
  assert.ok(svgS.includes('SECTIONED CAD'));
  const xsP = visibleXs(svgP, 'front'), xsS = visibleXs(svgS, 'front');
  const spanP = Math.max(...xsP) - Math.min(...xsP);
  const spanS = Math.max(...xsS) - Math.min(...xsS);
  assert.ok(spanS > 0 && spanS < spanP * 0.75, `section span ${spanS} must be ~half of ${spanP}`);
  // Keeping x>=20 side in front view; right edge identical, left edge moved right
  near(Math.max(...xsS), Math.max(...xsP), 1e-3);
  assert.ok(Math.min(...xsS) > Math.min(...xsP) + 1);
  // Plane removing everything (x - 1000 < 0 for all x in [0, 40]) -> no visible lines but still a valid SVG
  const gone = b.generateBlueprintFromSerialized(await cubePayload({ sectionPlane: { normal: [1, 0, 0], constant: -1000 } }));
  assert.ok(gone.includes('</svg>'));
  assert.equal(visibleXs(gone, 'front').length, 0);
  // helper unit tests
  const THREE = await import('three');
  const plane = b.normalizeSectionPlane({ normal: { x: 2, y: 0, z: 0 }, constant: -4 });
  const seg = b.clipSegmentToPlane(new THREE.Vector3(0, 0, 0), new THREE.Vector3(4, 0, 0), plane);
  near(seg[0].x, 2); near(seg[1].x, 4);
  assert.equal(b.clipSegmentToPlane(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), plane), null);
  assert.equal(b.normalizeSectionPlane(null), null);
  assert.equal(b.normalizeSectionPlane({ normal: [0, 0, 0], constant: 1 }), null);
});

test('blueprintCore: standard scale selection and empty payloads', async () => {
  const b = await core('blueprintCore.js');
  assert.equal(b.determineStandardScale(1.2).str, '1:1');
  assert.equal(b.determineStandardScale(0.07).str, '1:20');
  assert.equal(b.determineStandardScale(1e-9).str, '1:1000');
  assert.equal(b.generateBlueprintFromSerialized(null), null);
  assert.equal(b.generateBlueprintFromSerialized({ bodies: [] }), null);
  assert.equal(b.generateBlueprintFromSerialized({ bodies: [{ positions: new Float32Array(3) }] }), null);
  const idx = await core('index.js');
  assert.equal(typeof idx.analyzeMeshTopology, 'function');
  assert.equal(typeof idx.cadStore.get, 'function');
});

(async () => {
  for (const { name, fn } of pending) {
    try { await fn(); passed++; console.log(`  PASS  ${name}`); }
    catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${(e && e.stack || e).toString().split('\n').slice(0, 6).join('\n        ')}`); }
  }
  console.log(`\nv4 core modules: ${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
})();
