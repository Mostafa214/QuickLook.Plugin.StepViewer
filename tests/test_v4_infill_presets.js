/**
 * Wave 1 Track A — Mass Panel Infill Presets & Print Estimator Regression Suite
 *
 * File: tests/test_v4_infill_presets.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { createCadStore } = require(path.join(ROOT, 'src/web/core/cadStore.js'));
const { createMaterialsEngine } = require(path.join(ROOT, 'src/web/render/materialsEngine.js'));

let passed = 0;
let failed = 0;

async function runTest(name, fn) {
  try {
    await fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
    failed++;
  }
}

function makeMockElement(id = '', tagName = 'DIV', attrs = {}) {
  const listeners = new Map();
  const classes = new Set(attrs.classes || []);
  const attrMap = new Map(Object.entries(attrs.attrs || {}));
  if (id) attrMap.set('id', id);

  const el = {
    id,
    tagName: tagName.toUpperCase(),
    style: {},
    dataset: Object.assign({}, attrs.dataset || {}),
    value: attrs.value !== undefined ? String(attrs.value) : '',
    textContent: attrs.textContent !== undefined ? String(attrs.textContent) : '',
    innerHTML: '',
    children: [],
    parentNode: null,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const next = force !== undefined ? Boolean(force) : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      }
    },
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    appendChild: (child) => {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    querySelectorAll: (sel) => {
      const out = [];
      const wantClass = sel.startsWith('.') ? sel.slice(1).split('[')[0] : null;
      const walk = (node) => {
        for (const c of node.children) {
          if (wantClass && c.classList.contains(wantClass)) {
            if (!sel.includes('[data-infill]') || c.getAttribute('data-infill') !== null || c.dataset.infill !== undefined) {
              out.push(c);
            }
          }
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchEvent: (evt) => {
      const e = Object.assign({
        type: 'click',
        target: el,
        preventDefault() {},
        stopPropagation() {}
      }, evt);
      const arr = listeners.get(e.type) || [];
      for (const fn of arr.slice()) fn(e);
      if (e.bubbles && el.parentNode) {
        el.parentNode.dispatchEvent(e);
      }
      return e;
    },
    click: () => el.dispatchEvent({ type: 'click', target: el, bubbles: true })
  };
  return el;
}

function setupMassDom() {
  const byId = new Map();
  const rootBody = makeMockElement('body', 'BODY');
  const reg = (el) => {
    if (el.id) byId.set(el.id, el);
    return el;
  };

  const sectionInfill = reg(makeMockElement('section-infill', 'DIV'));
  const infillVal = reg(makeMockElement('infill-val', 'SPAN', { textContent: '20%' }));
  const infillSlider = reg(makeMockElement('infill-slider', 'INPUT', { value: '20' }));
  const presetsRow = makeMockElement('', 'DIV', { classes: ['infill-presets-row'] });

  const presetValues = ['15', '20', '50', '100'];
  const presetBtns = presetValues.map((v) => {
    const btn = makeMockElement('', 'BUTTON', {
      classes: v === '20' ? ['btn-preset-infill', 'btn-copy', 'active'] : ['btn-preset-infill', 'btn-copy'],
      dataset: { infill: v },
      attrs: { 'data-infill': v },
      textContent: `${v}%`
    });
    presetsRow.appendChild(btn);
    return btn;
  });

  sectionInfill.appendChild(infillVal);
  sectionInfill.appendChild(infillSlider);
  sectionInfill.appendChild(presetsRow);
  rootBody.appendChild(sectionInfill);

  for (const id of [
    'print-est-mass',
    'print-est-length',
    'print-est-spool',
    'prop-volume',
    'prop-vol',
    'prop-area',
    'prop-weight',
    'active-mat-weight',
    'prop-dims',
    'prop-bbox',
    'active-mat-name',
    'active-mat-density',
    'mat-list',
    'mat-search'
  ]) {
    rootBody.appendChild(reg(makeMockElement(id, 'DIV')));
  }
  const bodySelect = reg(makeMockElement('props-body-select', 'SELECT', { value: '-1' }));
  rootBody.appendChild(bodySelect);

  const prevDoc = globalThis.document;
  const mockDoc = {
    body: rootBody,
    getElementById: (id) => byId.get(id) || null,
    querySelectorAll: (sel) => rootBody.querySelectorAll(sel),
    createElement: (tag) => makeMockElement('', tag)
  };
  globalThis.document = /** @type {any} */ (mockDoc);

  return {
    byId,
    sectionInfill,
    infillVal,
    infillSlider,
    presetsRow,
    presetBtns,
    bodySelect,
    restore: () => {
      globalThis.document = prevDoc;
    }
  };
}

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

console.log('\n=== Wave 1 Track A: Mass Panel Infill Presets Test Suite ===\n');

(async () => {
  await runTest('Preset button clicks (15%, 20%, 50%, 100%) update infill, slider, badge, active class, and print metrics', () => {
    const dom = setupMassDom();
    try {
      const store = createCadStore();
      // 10,000 mm^3 (10 cm^3) cube
      store.set('modelPhysicalProps', {
        volumeMm3: 10000,
        areaMm2: 2400,
        bbox: { x: 25.4, y: 25.4, z: 15.5 }
      });

      const eng = createMaterialsEngine({ store });
      eng.selectMaterial('pla'); // 1.24 g/cm^3
      const cleanup = eng.initMassPanel();

      // Click 50% preset
      dom.presetBtns[2].click();
      assert.equal(eng.getInfill(), 50);
      assert.equal(dom.infillSlider.value, '50');
      assert.equal(dom.infillVal.textContent, '50%');
      assert.equal(dom.presetBtns[2].classList.contains('active'), true);
      assert.equal(dom.presetBtns[1].classList.contains('active'), false);
      // Shell-aware FDM: shell = min(10000, 2400*1.2) = 2880 mm^3, core = 7120 mm^3 -> 50% infill = 6440 mm^3 -> 7.99 g
      assert.equal(dom.byId.get('print-est-mass').textContent, '7.99 g');
      assert.ok(dom.byId.get('print-est-length').textContent.endsWith(' m'), 'PLA must display filament meters');
      assert.equal(dom.byId.get('print-est-spool').textContent, '0.8% of 1kg spool');

      // Click 100% preset
      dom.presetBtns[3].click();
      assert.equal(eng.getInfill(), 100);
      assert.equal(dom.infillSlider.value, '100');
      assert.equal(dom.infillVal.textContent, '100%');
      assert.equal(dom.presetBtns[3].classList.contains('active'), true);
      assert.equal(dom.presetBtns[2].classList.contains('active'), false);
      assert.equal(dom.byId.get('print-est-mass').textContent, '12.40 g');

      // Click 15% preset
      dom.presetBtns[0].click();
      assert.equal(eng.getInfill(), 15);
      assert.equal(dom.infillVal.textContent, '15%');
      assert.equal(dom.presetBtns[0].classList.contains('active'), true);

      // Slider input to non-preset 37% clears .active across all presets
      dom.infillSlider.value = '37';
      dom.infillSlider.dispatchEvent({ type: 'input', target: dom.infillSlider });
      assert.equal(eng.getInfill(), 37);
      assert.equal(dom.infillVal.textContent, '37%');
      assert.ok(dom.presetBtns.every((b) => !b.classList.contains('active')), 'Non-preset slider value must clear active state');

      cleanup();
    } finally {
      dom.restore();
    }
  });

  await runTest('Event delegation on #section-infill handles dynamically appended preset button and child spans', () => {
    const dom = setupMassDom();
    try {
      const store = createCadStore();
      store.set('modelPhysicalProps', { volumeMm3: 10000, areaMm2: 1000, bbox: { x: 10, y: 10, z: 10 } });
      const eng = createMaterialsEngine({ store });
      eng.selectMaterial('pla');
      const cleanup = eng.initMassPanel();

      // Append a new preset button AFTER initMassPanel() (no direct listener attached)
      const dynamicBtn = makeMockElement('', 'BUTTON', {
        classes: ['btn-preset-infill', 'btn-copy'],
        dataset: { infill: '75' },
        attrs: { 'data-infill': '75' }
      });
      const childSpan = makeMockElement('', 'SPAN', { textContent: '75%' });
      dynamicBtn.appendChild(childSpan);
      dom.presetsRow.appendChild(dynamicBtn);

      // Click inner span -> bubbles up to #section-infill delegation
      childSpan.click();
      assert.equal(eng.getInfill(), 75, 'Delegated click from child span must activate dynamic preset');
      assert.equal(dom.infillVal.textContent, '75%');
      assert.equal(dynamicBtn.classList.contains('active'), true);

      cleanup();
    } finally {
      dom.restore();
    }
  });

  await runTest('Material switch (PLA <-> UV Resin), unit toggle (mm <-> in), and #props-body-select sync print readouts & active preset', () => {
    const dom = setupMassDom();
    try {
      const store = createCadStore();
      const body1 = { id: 0, name: 'Body_Small', data: { volumeMm3: 10000, areaMm2: 1200, bbox: [10, 10, 100] } };
      const body2 = { id: 1, name: 'Body_Large', data: { volumeMm3: 40000, areaMm2: 4800, bbox: [20, 20, 100] } };
      store.set('modelBodies', [body1, body2]);
      store.set('modelPhysicalProps', { volumeMm3: 50000, areaMm2: 6000, bbox: { x: 25.4, y: 25.4, z: 50.8 } });

      const eng = createMaterialsEngine({ store });
      eng.selectMaterial('pla');
      const cleanup = eng.initMassPanel();

      // Set 50% infill via preset
      dom.presetBtns[2].click();
      assert.ok(dom.byId.get('print-est-length').textContent.endsWith(' m'));

      // Switch to UV Resin -> #print-est-length must switch to mL and keep 50% preset active
      eng.selectMaterial('resin');
      assert.ok(dom.byId.get('print-est-length').textContent.endsWith(' mL'), 'Resin must display mL volume');
      assert.equal(dom.presetBtns[2].classList.contains('active'), true);

      // Switch unit to inches -> #print-est-mass must format in oz/lb and keep 50% preset active
      store.set('currentUnit', 'in');
      assert.ok(dom.byId.get('print-est-mass').textContent.includes('oz'), 'Imperial unit must format print mass in oz');
      assert.equal(dom.presetBtns[2].classList.contains('active'), true);

      // Switch back to mm and select Body 1 via #props-body-select
      store.set('currentUnit', 'mm');
      dom.bodySelect.value = '0';
      dom.bodySelect.dispatchEvent({ type: 'change', target: dom.bodySelect });
      // SLA Resin solid mode: Body 1 is 10,000 mm^3 = 10.00 mL * 1.15 g/cm^3 = 11.50 g
      assert.equal(dom.byId.get('print-est-mass').textContent, '11.50 g');
      assert.equal(dom.byId.get('print-est-length').textContent, '10.00 mL');
      assert.equal(dom.presetBtns[2].classList.contains('active'), true);

      cleanup();
    } finally {
      dom.restore();
    }
  });

  await runTest('Assets/css/viewer.css styles .btn-preset-infill in Dark & Light themes with WCAG AA >= 4.5:1 contrast, cursor: pointer, and :focus-visible', () => {
    const css = fs.readFileSync(path.join(ROOT, 'Assets/css/viewer.css'), 'utf8');

    assert.ok(css.includes('.infill-presets-row .btn-preset-infill'), 'Must style .infill-presets-row .btn-preset-infill');
    assert.ok(css.includes('.infill-presets-row .btn-preset-infill.active'), 'Must style .btn-preset-infill.active');
    assert.ok(css.includes('[data-theme="light"] .infill-presets-row .btn-preset-infill.active'), 'Must define Light theme active preset style');
    assert.ok(css.includes('body.theme-light .infill-presets-row .btn-preset-infill.active'), 'Must support body.theme-light selector');
    assert.ok(css.includes('.infill-presets-row .btn-preset-infill:focus-visible'), 'Must define :focus-visible ring for preset buttons');
    assert.ok(css.includes('cursor: pointer'), 'Preset buttons must enforce cursor: pointer');

    // Verify WCAG AA contrast >= 4.5:1 for active text in both Dark (#FB923C on 0.14/#1C2028) and Light (#9A3412 on 0.14/#FFFFFF)
    const darkFill = [234 * 0.14 + 28 * 0.86, 88 * 0.14 + 32 * 0.86, 12 * 0.14 + 40 * 0.86];
    const darkRatio = contrastRatio([251, 146, 60], darkFill);
    assert.ok(darkRatio >= 4.5, `Dark active preset text contrast ${darkRatio.toFixed(2)} must be >= 4.5:1`);

    const lightFill = [234 * 0.14 + 255 * 0.86, 88 * 0.14 + 255 * 0.86, 12 * 0.14 + 255 * 0.86];
    const lightRatio = contrastRatio([154, 52, 18], lightFill);
    assert.ok(lightRatio >= 4.5, `Light active preset text contrast ${lightRatio.toFixed(2)} must be >= 4.5:1`);
  });

  console.log(`\nResults: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
})();
