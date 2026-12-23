/**
 * QuickLook CAD Studio v4 - CAD Body Appearance & Material Popover Controller (ES module)
 *
 * Wave 3 fixes:
 * - Anchors near cursor / 3D click point (clamped to viewport) when opened from Context Menu
 *   while the Right Inspector Drawer is closed.
 * - Clears triplanar micro-surface shader hooks on resetBodyColor().
 * - Notifies Section Engine (rebuildSectionStencilMeshes + ghostChanged event) on setBodyOpacity().
 * - Converts linear -> sRGB before reading hex strings.
 * - Zero legacy cyan accents, zero raw OS emojis.
 */

import * as THREE from 'three';
import { cadStore, formatMass, formatVolume } from '../core/cadStore.js';
import { escapeHtml } from '../core/sanitize.js';
import { resolveThreeColor } from '../render/displayModes.js';

export const AUTO_COLOR_PALETTE = Object.freeze([
  '#3b82f6', '#f97316', '#10b981', '#a855f7',
  '#f43f5e', '#06b6d4', '#eab308', '#6366f1',
  '#ec4899', '#14b8a6', '#84cc16', '#8b5cf6',
  '#f59e0b', '#64748b', '#d946ef', '#0ea5e9'
]);

export const REALVIEW_PBR_DEFAULTS = Object.freeze({
  metalness: 0.65,
  roughness: 0.18,
  envMapIntensity: 2.5
});

export const STUDIO_PBR_DEFAULTS = Object.freeze({
  metalness: 0.35,
  roughness: 0.34,
  envMapIntensity: 1.0
});

/** @type {Record<string, any>} */
export const MATERIAL_VISUAL_PRESETS = Object.freeze({
  'Machined Steel': { id: 'steel_1018', name: 'Machined Steel', density: 7.85, color: '#94a3b8', metalness: 0.86, roughness: 0.24, clearcoat: 0.1, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false },
  'Brushed Aluminum': { id: 'al_6061', name: 'Brushed Aluminum', density: 2.7, color: '#d8dee9', metalness: 0.88, roughness: 0.26, clearcoat: 0.12, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false },
  Brass: { id: 'brass_c360', name: 'Brass', density: 8.5, color: '#e2b857', metalness: 0.92, roughness: 0.22, clearcoat: 0.16, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false },
  Titanium: { id: 'ti_gr5', name: 'Titanium', density: 4.43, color: '#9aa3ad', metalness: 0.86, roughness: 0.28, clearcoat: 0.14, clearcoatRoughness: 0.24, opacity: 1.0, transparent: false },
  Copper: { id: 'cu_c11000', name: 'Copper', density: 8.96, color: '#d97757', metalness: 0.94, roughness: 0.2, clearcoat: 0.18, clearcoatRoughness: 0.16, opacity: 1.0, transparent: false },
  'Cast Iron': { id: 'cast_iron_gray', name: 'Cast Iron', density: 7.15, color: '#475569', metalness: 0.72, roughness: 0.62, clearcoat: 0.0, clearcoatRoughness: 0.8, opacity: 1.0, transparent: false },
  'Carbon Fiber': { id: 'cfrp', name: 'Carbon Fiber', density: 1.55, color: '#1e293b', metalness: 0.35, roughness: 0.28, clearcoat: 0.75, clearcoatRoughness: 0.14, opacity: 1.0, transparent: false },
  'Acrylic/PMMA': { id: 'pmma_acrylic', name: 'Acrylic/PMMA', density: 1.18, color: '#bae6fd', metalness: 0.04, roughness: 0.08, clearcoat: 0.9, clearcoatRoughness: 0.05, opacity: 0.62, transparent: true },
  Delrin: { id: 'pom_delrin', name: 'Delrin', density: 1.41, color: '#f8fafc', metalness: 0.03, roughness: 0.26, clearcoat: 0.3, clearcoatRoughness: 0.22, opacity: 1.0, transparent: false },
  ABS: { id: 'abs', name: 'ABS', density: 1.04, color: '#f97316', metalness: 0.03, roughness: 0.48, clearcoat: 0.08, clearcoatRoughness: 0.45, opacity: 1.0, transparent: false },
  PLA: { id: 'pla', name: 'PLA', density: 1.24, color: '#0284c7', metalness: 0.04, roughness: 0.42, clearcoat: 0.15, clearcoatRoughness: 0.35, opacity: 1.0, transparent: false },
  PETG: { id: 'petg', name: 'PETG', density: 1.27, color: '#0ea5e9', metalness: 0.05, roughness: 0.26, clearcoat: 0.4, clearcoatRoughness: 0.18, opacity: 1.0, transparent: false },
  'UV Resin': { id: 'resin', name: 'UV Resin', density: 1.15, color: '#10b981', metalness: 0.04, roughness: 0.16, clearcoat: 0.7, clearcoatRoughness: 0.1, opacity: 0.86, transparent: true }
});

/**
 * Convert a linear-space THREE.Color to sRGB hex string without '#'.
 * @param {any} colorObj
 * @returns {string}
 */
export function linearToSrgbHexString(colorObj) {
  if (!colorObj) return 'b8c0cc';
  const cloned = typeof colorObj.clone === 'function' ? colorObj.clone() : new THREE.Color(colorObj);
  if (typeof cloned.convertLinearToSRGB === 'function') cloned.convertLinearToSRGB();
  return typeof cloned.getHexString === 'function' ? cloned.getHexString(THREE.LinearSRGBColorSpace) : 'b8c0cc';
}

/**
 * Create the v4 Appearance Popover controller.
 * @param {Record<string, any>} [deps]
 */
export function createAppearancePopover(deps = {}) {
  const store = deps.store || cadStore;
  /** @type {any} */
  let activeColorPopoverBodyId = null;
  let listenersBound = false;
  /** @type {Map<string, Record<string, any>>} */
  const bodyOverrides = new Map();

  function getMaterialPipeline() {
    return deps.materialPipeline || deps.getMaterialPipeline?.() || store.get('materialPipeline') || null;
  }

  function getOverrideKey(/** @type {any} */ bodyId) {
    return String(bodyId);
  }

  /** @param {any} matOrArr @returns {any[]} */
  function toMatArray(matOrArr) {
    if (!matOrArr) return [];
    return Array.isArray(matOrArr) ? matOrArr.filter(Boolean) : [matOrArr];
  }

  /** @param {any} b @returns {any[]} */
  function getBodyMats(b) {
    if (!b) return [];
    const out = [];
    if (b.mesh?.material) out.push(...toMatArray(b.mesh.material));
    if (b.material && b.material !== b.mesh?.material) {
      for (const m of toMatArray(b.material)) {
        if (!out.includes(m)) out.push(m);
      }
    }
    return out;
  }

  /** @param {any} matName */
  function resolveMaterialEntry(matName) {
    if (!matName) return null;
    const allFromEngine = deps.materialsEngine?.getAllMaterials?.() || deps.materialsEngine?.getStandardMaterials?.() || null;
    if (Array.isArray(allFromEngine)) {
      const hit = allFromEngine.find(
        (m) => m && (m.name === matName || m.id === matName)
      );
      if (hit) return hit;
    }
    const found = deps.materialsEngine?.findMaterial?.(matName) || null;
    if (found) return found;
    return MATERIAL_VISUAL_PRESETS[matName] || null;
  }

  /** @param {any} preset @param {string} matName */
  function is3DPrintingMaterial(preset, matName) {
    const cat = String(preset?.category || '').trim().toLowerCase();
    if (cat) {
      return cat.includes('3d') || cat.includes('print') || cat.includes('resin') || cat.includes('filament') || cat.includes('fdm') || cat.includes('sla');
    }
    const norm = String(matName || preset?.name || '').toLowerCase();
    return /\b(pla|petg|abs|tpu|asa|uv resin|resin|nylon pa12|pa12|pva)\b/.test(norm);
  }

  function refreshAutoEdgeStyle() {
    if (store.get('edgeStyle') === 'auto' || deps.rendererCore?.getEdgeStyle?.() === 'auto') {
      deps.rendererCore?.setEdgeStyle?.('auto');
    }
  }

  function getAssemblyTree() {
    return deps.getAssemblyTree?.() || deps.assemblyTree || null;
  }

  function toast(/** @type {string} */ msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  function reqRender(frames = 3) {
    const count = typeof frames === 'number' && frames > 0 ? Math.ceil(frames) : 3;
    if (typeof deps.requestRender === 'function') deps.requestRender(count);
    store.emit('renderRequested', { reason: 'appearancePopover', frames: count, updateShadows: true });
  }

  function getBodies() {
    const list = deps.getModelBodies?.() || store.get('modelBodies');
    return Array.isArray(list) ? list : [];
  }

  /** @param {any} bodyId */
  function findBody(bodyId) {
    return getBodies().find((item) => item && item.id === bodyId) || null;
  }

  /**
   * Position the appearance popover cleanly:
   * - When opened from Context Menu (clientX/clientY) or when Right Drawer is closed,
   *   anchor near the cursor / click point and clamp strictly inside the viewport.
   * - When Right Drawer is open and opened from a tree swatch, anchor to the left of the drawer.
   * @param {any} [anchorEl]
   */
  function positionColorPopover(anchorEl) {
    if (typeof document === 'undefined') return;
    const popover = document.getElementById('color-picker-popover');
    if (!popover) return;

    const vw = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const margin = 10;

    // Reset maxHeight before measuring so content height is evaluated accurately
    popover.style.maxHeight = `${Math.max(220, vh - 24)}px`;
    const popW = popover.offsetWidth || 288;

    const drawer = document.getElementById('inspector-drawer');
    const isDrawerOpen = Boolean(drawer?.classList?.contains('open'));
    const hasCursorPoint = anchorEl && typeof anchorEl.clientX === 'number' && typeof anchorEl.clientY === 'number';

    let left = margin;
    let top = 68;

    if (hasCursorPoint || !isDrawerOpen) {
      const anchorRect = !hasCursorPoint && anchorEl?.getBoundingClientRect ? anchorEl.getBoundingClientRect() : null;
      const px = hasCursorPoint ? anchorEl.clientX : anchorRect ? anchorRect.left : Math.round(vw / 2);
      const py = hasCursorPoint ? anchorEl.clientY : anchorRect ? anchorRect.top : 100;
      left = px + 12;
      if (left + popW > vw - margin) left = px - popW - 12;
      top = py - 24;
    } else if (drawer) {
      const drawerRect = drawer.getBoundingClientRect();
      left = drawerRect.left - popW - 10;
      if (anchorEl?.getBoundingClientRect) {
        top = anchorEl.getBoundingClientRect().top - 20;
      } else {
        top = drawerRect.top + 16;
      }
    }

    left = Math.max(margin, Math.min(left, Math.max(margin, vw - popW - margin)));

    // Keep clear of top-right ViewCube when horizontally overlapping it
    let minTop = 64;
    const vc = document.getElementById('viewcube-container');
    if (vc && typeof vc.getBoundingClientRect === 'function') {
      const vcRect = vc.getBoundingClientRect();
      if (vcRect.width > 0 && vcRect.height > 0) {
        const overlapsX = left < vcRect.right + 8 && left + popW > vcRect.left - 8;
        if (overlapsX) {
          minTop = Math.max(minTop, Math.ceil(vcRect.bottom + 8));
        }
      }
    }

    const availMaxH = Math.max(220, vh - minTop - margin);
    popover.style.maxHeight = `${availMaxH}px`;
    const popH = Math.min(popover.offsetHeight || 520, availMaxH);
    top = Math.max(minTop, Math.min(top, Math.max(minTop, vh - popH - margin)));
    // Final guarantee: popover bottom never overflows viewport
    popover.style.maxHeight = `${Math.max(200, vh - top - margin)}px`;
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.style.right = 'auto';
  }

  /** @param {any} b */
  function updatePopoverMaterialMeter(b) {
    if (typeof document === 'undefined' || !b) return;
    const matNameEl = document.getElementById('meter-mat-name');
    const massEl = document.getElementById('meter-mat-mass');
    const lengthEl = document.getElementById('meter-mat-length');

    document.querySelectorAll?.('.mat-preset-btn').forEach((btn) => {
      const el = /** @type {HTMLElement} */ (btn);
      el.classList.toggle('active', el.dataset?.mat === b.materialPreset);
    });

    const unit = store.get('currentUnit') || 'mm';
    const volMm3 = Math.abs(Number(b.data?.volumeMm3 || b.volumeMm3 || 0)) || 0;
    const preset = b.materialPreset ? resolveMaterialEntry(b.materialPreset) : null;
    const density = (typeof b.materialDensity === 'number' && Number.isFinite(b.materialDensity) && b.materialDensity > 0)
      ? b.materialDensity
      : (Number(deps.materialsEngine?.getBodyDensity?.(b)) || Number(preset?.density) || 0);

    if (!b.materialPreset) {
      if (matNameEl) matNameEl.textContent = 'Custom / CAD Native';
      if (volMm3 > 0 && density > 0) {
        const massG = (volMm3 / 1000.0) * density;
        if (massEl) massEl.textContent = formatMass(massG, unit);
      } else {
        if (massEl) massEl.textContent = volMm3 > 0 ? 'N/A' : '-';
      }
      if (lengthEl) lengthEl.textContent = volMm3 > 0 ? formatVolume(volMm3, unit) : '-';
      return;
    }

    if (matNameEl) matNameEl.textContent = `${b.materialPreset} (${density > 0 ? density.toFixed(2) : '-'} g/cm³)`;
    if (volMm3 > 0) {
      const massG = density > 0 ? (volMm3 / 1000.0) * density : 0;
      if (massEl) massEl.textContent = massG > 0 ? formatMass(massG, unit) : 'N/A';
      if (lengthEl) {
        if (is3DPrintingMaterial(preset, b.materialPreset)) {
          const isResin = String(b.materialPreset || '').toLowerCase().includes('resin') || String(preset?.process || '').toLowerCase() === 'sla';
          lengthEl.textContent = isResin
            ? `${(volMm3 / 1000.0).toFixed(1)} mL (Liquid)`
            : `${(volMm3 / 2405.28).toFixed(2)} m (1.75mm)`;
        } else {
          lengthEl.textContent = formatVolume(volMm3, unit);
        }
      }
    } else {
      if (massEl) massEl.textContent = 'N/A';
      if (lengthEl) lengthEl.textContent = 'N/A';
    }
  }

  /** @param {any} bodyId @param {any} [anchorEl] */
  function openColorPickerPopover(bodyId, anchorEl) {
    const b = findBody(bodyId);
    if (!b?.mesh || typeof document === 'undefined') return;
    activeColorPopoverBodyId = bodyId;
    const popover = document.getElementById('color-picker-popover');
    if (!popover) return;

    const titleEl = document.getElementById('color-popover-body-name');
    if (titleEl) titleEl.textContent = `${b.name} Appearance`;

    const fp = store.get('formatProfile');
    const origLabel = fp?.capabilities?.originalColorLabel || 'Original CAD Color';
    const resetBtn = document.getElementById('btn-reset-orig-color');
    const resetLabelEl = document.getElementById('popover-orig-label')
      || popover.querySelector?.('.cad-orig-title')
      || resetBtn?.querySelector?.('.orig-color-label');
    if (resetLabelEl) resetLabelEl.textContent = origLabel;
    if (resetBtn) resetBtn.title = `Reset to ${origLabel}`;

    const mats = getBodyMats(b);
    const firstMat = mats[0] || null;
    const origColor = b.originalColor || b.mesh.userData?.originalColor || firstMat?.color || new THREE.Color(0xb8c0cc);
    const origHex = '#' + linearToSrgbHexString(origColor);
    const origSwatch = document.getElementById('popover-orig-swatch');
    if (origSwatch) origSwatch.style.backgroundColor = origHex;
    const origHexEl = document.getElementById('popover-orig-hex');
    if (origHexEl) origHexEl.textContent = origHex.toUpperCase();

    const pipe = getMaterialPipeline();
    const override = bodyOverrides.get(getOverrideKey(bodyId)) || null;
    const exportInfo = pipe?.resolveExportMaterial?.(b) || null;
    const curHex = (override?.colorHex && String(override.colorHex))
      || (exportInfo?.colorHex && String(exportInfo.colorHex))
      || (b.customColor && String(b.customColor))
      || ('#' + linearToSrgbHexString(firstMat?.color || origColor));
    const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
    if (colorInput) colorInput.value = curHex;
    const hexValEl = document.getElementById('popover-color-hex-val');
    if (hexValEl) hexValEl.textContent = curHex.toUpperCase();

    const liveOpacity = typeof override?.opacity === 'number'
      ? override.opacity
      : (typeof exportInfo?.opacity === 'number'
        ? exportInfo.opacity
        : (firstMat?.opacity !== undefined ? firstMat.opacity : 1.0));
    const curOpacity = Math.round(Math.max(0.1, Math.min(1.0, liveOpacity)) * 100);
    const opSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-opacity-slider'));
    if (opSlider) opSlider.value = String(curOpacity);
    const opVal = document.getElementById('popover-opacity-val');
    if (opVal) opVal.textContent = `${curOpacity}%`;

    updatePopoverMaterialMeter(b);
    popover.style.display = 'flex';
    positionColorPopover(anchorEl);
  }

  function closeColorPickerPopover() {
    activeColorPopoverBodyId = null;
    if (typeof document !== 'undefined') {
      const popover = document.getElementById('color-picker-popover');
      if (popover) popover.style.display = 'none';
    }
  }

  /**
   * @param {any} bodyId
   * @param {string} hexColor
   * @param {number} [metalness]
   * @param {number} [roughness]
   * @param {number} [clearcoat]
   * @param {number} [clearcoatRoughness]
   */
  function setBodyColor(bodyId, hexColor, metalness, roughness, clearcoat, clearcoatRoughness) {
    const b = findBody(bodyId);
    if (!b?.mesh) return;

    const pipe = getMaterialPipeline();
    const key = getOverrideKey(bodyId);
    const prev = bodyOverrides.get(key) || {};
    /** @type {Record<string, any>} */
    const nextOv = { ...prev, colorHex: hexColor };
    if (metalness !== undefined) nextOv.metalness = metalness;
    if (roughness !== undefined) nextOv.roughness = roughness;
    if (clearcoat !== undefined) nextOv.clearcoat = clearcoat;
    if (clearcoatRoughness !== undefined) nextOv.clearcoatRoughness = clearcoatRoughness;
    bodyOverrides.set(key, nextOv);

    if (pipe && typeof pipe.setAppearanceOverride === 'function') {
      pipe.setAppearanceOverride(bodyId, nextOv);
    } else {
      const resolved = resolveThreeColor(hexColor);
      const applyToMat = (/** @type {any} */ mat) => {
        if (!mat || !mat.color) return;
        mat.vertexColors = false;
        if (typeof mat.color.copy === 'function') mat.color.copy(resolved);
        else if (typeof mat.color.set === 'function') mat.color.set(hexColor);
        if (metalness !== undefined) mat.metalness = metalness;
        if (roughness !== undefined) mat.roughness = roughness;
        if (clearcoat !== undefined) mat.clearcoat = clearcoat;
        if (clearcoatRoughness !== undefined) mat.clearcoatRoughness = clearcoatRoughness;
        mat.needsUpdate = true;
      };
      for (const m of getBodyMats(b)) applyToMat(m);
    }

    if (b.mesh.userData) b.mesh.userData.hasCustomMaterial = true;
    b.customColor = hexColor;

    getAssemblyTree()?.updateTreeItemState?.(bodyId);
    refreshAutoEdgeStyle();

    if (typeof document !== 'undefined') {
      const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
      if (colorInput) colorInput.value = hexColor;
      const hexValEl = document.getElementById('popover-color-hex-val');
      if (hexValEl) hexValEl.textContent = String(hexColor).toUpperCase();
    }
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    reqRender(3);
  }

  /**
   * Reset body appearance through MaterialPipeline (preserving native transparency
   * and avoiding singleton crashes during Matcap/Zebra/X-Ray/Analysis modes).
   * @param {any} bodyId
   */
  function resetBodyColor(bodyId) {
    const b = findBody(bodyId);
    if (!b?.mesh) return;

    const key = getOverrideKey(bodyId);
    bodyOverrides.delete(key);

    const pipe = getMaterialPipeline();
    const firstMat = getBodyMats(b)[0] || null;
    const origColor = b.originalColor || b.mesh.userData?.originalColor || firstMat?.color || new THREE.Color(0xb8c0cc);
    const origOpacity = typeof b.originalOpacity === 'number'
      ? b.originalOpacity
      : (typeof b.mesh.userData?.originalOpacity === 'number' ? b.mesh.userData.originalOpacity : 1.0);
    const origTransparent = typeof b.originalTransparent === 'boolean'
      ? b.originalTransparent
      : origOpacity < 0.999;

    if (pipe && typeof pipe.resetAppearanceOverride === 'function') {
      pipe.setGhostState?.(bodyId, false);
      pipe.resetAppearanceOverride(bodyId);
    } else {
      const hasFaceColors = Boolean(b.mesh.userData?.hasOriginalFaceColors && b.mesh.geometry?.attributes?.color);
      const isRv = Boolean(deps.realView?.isActive?.());
      const defaults = isRv ? REALVIEW_PBR_DEFAULTS : STUDIO_PBR_DEFAULTS;
      for (const mat of getBodyMats(b)) {
        if (!mat) continue;
        if (mat.userData) {
          delete mat.userData.triplanarSurface;
          delete mat.userData.triplanarUniforms;
          delete mat.userData.triplanarActive;
        }
        mat.onBeforeCompile = () => {};
        mat.customProgramCacheKey = () => '';
        mat.vertexColors = hasFaceColors;
        if (mat.color && typeof mat.color.copy === 'function') {
          mat.color.copy(hasFaceColors ? new THREE.Color(0xffffff) : origColor);
        }
        mat.metalness = defaults.metalness;
        mat.roughness = defaults.roughness;
        mat.envMapIntensity = defaults.envMapIntensity;
        if ('clearcoat' in mat) mat.clearcoat = 0;
        if ('clearcoatRoughness' in mat) mat.clearcoatRoughness = 0;
        mat.opacity = origOpacity;
        mat.transparent = origTransparent;
        mat.depthWrite = origOpacity > 0.85;
        mat.needsUpdate = true;
      }
    }

    if (b.mesh.userData) {
      b.mesh.userData.hasCustomMaterial = false;
      b.mesh.userData.isGhosted = false;
    }
    if (b.mesh) b.mesh.renderOrder = 0;

    b.customColor = null;
    b.materialPreset = null;
    b.materialDensity = null;
    b.isGhosted = false;

    getAssemblyTree()?.updateTreeItemState?.(bodyId);
    updatePopoverMaterialMeter(b);
    refreshAutoEdgeStyle();

    if (typeof document !== 'undefined') {
      const curHex = '#' + linearToSrgbHexString(origColor);
      const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
      if (colorInput) colorInput.value = curHex;
      const hexValEl = document.getElementById('popover-color-hex-val');
      if (hexValEl) hexValEl.textContent = curHex.toUpperCase();
      const opPct = Math.round(Math.max(0.1, Math.min(1.0, origOpacity)) * 100);
      const opSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-opacity-slider'));
      if (opSlider) opSlider.value = String(opPct);
      const opVal = document.getElementById('popover-opacity-val');
      if (opVal) opVal.textContent = `${opPct}%`;
    }

    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    store.emit('ghostChanged', { bodyId, opacity: origOpacity, isGhosted: false });
    store.emit('materialsChanged', { bodyId, material: null, density: null });
    toast(`Restored original CAD color for ${b.name}`);
    reqRender(3);
  }

  /**
   * Set body opacity through MaterialPipeline and clear ghost flag at all alphas (including 100%).
   * @param {any} bodyId
   * @param {number} percent
   */
  function setBodyOpacity(bodyId, percent) {
    const b = findBody(bodyId);
    if (!b?.mesh) return;
    const clampedPct = Math.max(10, Math.min(100, Math.round(Number(percent) || 100)));
    const alpha = Math.max(0.1, Math.min(1.0, clampedPct / 100.0));

    b.isGhosted = false;
    if (b.mesh.userData) b.mesh.userData.isGhosted = false;

    const pipe = getMaterialPipeline();
    const key = getOverrideKey(bodyId);
    const prev = bodyOverrides.get(key) || {};
    const nextOv = { ...prev, opacity: alpha, transparent: alpha < 0.999 };
    bodyOverrides.set(key, nextOv);

    if (pipe && typeof pipe.setAppearanceOverride === 'function') {
      pipe.setGhostState?.(bodyId, false);
      pipe.setAppearanceOverride(bodyId, nextOv);
    } else {
      for (const mat of getBodyMats(b)) {
        if (!mat) continue;
        mat.opacity = alpha;
        mat.transparent = alpha < 0.999;
        mat.depthWrite = alpha > 0.85;
        mat.needsUpdate = true;
      }
    }

    if (typeof document !== 'undefined') {
      const opSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-opacity-slider'));
      if (opSlider) opSlider.value = String(clampedPct);
      const opVal = document.getElementById('popover-opacity-val');
      if (opVal) opVal.textContent = `${clampedPct}%`;
    }

    getAssemblyTree()?.updateTreeItemState?.(bodyId);
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    store.emit('ghostChanged', { bodyId, opacity: alpha, isGhosted: false });
    reqRender(3);
  }

  /** @param {any} bodyId @param {string} matName @param {number} [density] @param {string} [hexColor] @param {number} [roughness] */
  function setBody3DPrintMaterial(bodyId, matName, density, hexColor, roughness) {
    const b = findBody(bodyId);
    if (!b?.mesh) return;
    const preset = resolveMaterialEntry(matName);
    b.materialPreset = matName;
    b.materialDensity = typeof density === 'number' && !isNaN(density) && density > 0
      ? density
      : (Number(preset?.density) || 1.24);

    const pbr = preset ? preset.pbr || preset : null;
    const finalHex = hexColor || pbr?.color || preset?.hex || '#0284c7';
    const finalMetal = typeof pbr?.metalness === 'number' ? pbr.metalness : 0.04;
    const finalRough = typeof roughness === 'number' && !isNaN(roughness) ? roughness : typeof pbr?.roughness === 'number' ? pbr.roughness : 0.45;
    const finalClearcoat = typeof pbr?.clearcoat === 'number' ? pbr.clearcoat : 0.1;
    const finalClearcoatRough = typeof pbr?.clearcoatRoughness === 'number' ? pbr.clearcoatRoughness : 0.3;

    setBodyColor(bodyId, finalHex, finalMetal, finalRough, finalClearcoat, finalClearcoatRough);
    if (pbr && typeof pbr.opacity === 'number' && (pbr.transparent || pbr.opacity < 0.999)) {
      setBodyOpacity(bodyId, Math.round(pbr.opacity * 100));
    } else {
      setBodyOpacity(bodyId, 100);
    }
    updatePopoverMaterialMeter(b);
    store.emit('materialsChanged', { bodyId, material: matName, density: b.materialDensity });
    toast(`Applied ${matName} preset (${b.materialDensity} g/cm³) to ${b.name}`);
  }

  function autoColorizeAssembly() {
    const bodies = getBodies();
    if (bodies.length === 0) return;
    const pipe = getMaterialPipeline();
    bodies.forEach((b, idx) => {
      if (!b?.mesh) return;
      const color = AUTO_COLOR_PALETTE[idx % AUTO_COLOR_PALETTE.length];
      const key = getOverrideKey(b.id);
      const nextOv = { ...(bodyOverrides.get(key) || {}), colorHex: color };
      bodyOverrides.set(key, nextOv);

      if (pipe && typeof pipe.setAppearanceOverride === 'function') {
        pipe.setAppearanceOverride(b.id, nextOv);
      } else {
        const resolved = resolveThreeColor(color);
        for (const mat of getBodyMats(b)) {
          if (!mat || !mat.color) continue;
          mat.vertexColors = false;
          if (typeof mat.color.copy === 'function') mat.color.copy(resolved);
          else mat.color.set?.(color);
          mat.needsUpdate = true;
        }
      }
      if (b.mesh.userData) b.mesh.userData.hasCustomMaterial = true;
      b.customColor = color;
      getAssemblyTree()?.updateTreeItemState?.(b.id);
    });
    refreshAutoEdgeStyle();
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    toast(`Auto-colorized assembly (${bodies.length} bodies)`);
    reqRender(3);
  }

  function resetAllColors() {
    bodyOverrides.clear();
    const pipe = getMaterialPipeline();
    if (pipe && typeof pipe.resetAllAppearanceOverrides === 'function') {
      pipe.resetAllAppearanceOverrides();
    }
    for (const b of getBodies()) {
      if (!b?.mesh) continue;
      if (!pipe) {
        resetBodyColor(b.id);
        continue;
      }
      b.customColor = null;
      if (b.mesh.userData) b.mesh.userData.hasCustomMaterial = false;
      getAssemblyTree()?.updateTreeItemState?.(b.id);
    }
    refreshAutoEdgeStyle();
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    reqRender(3);
  }

  function updatePropsBodySelect() {
    if (typeof document === 'undefined') return;
    const row = document.getElementById('props-body-row');
    const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('props-body-select'));
    if (!row || !select) return;
    const bodies = getBodies();
    if (bodies.length <= 1) {
      row.style.display = 'none';
      store.set('selectedBodyForProps', -1);
      return;
    }
    row.style.display = 'block';
    let html = `<option value="-1">Entire Assembly (Combined ${bodies.length} Bodies)</option>`;
    for (const b of bodies) {
      const volCm3 = (((b.data && b.data.volumeMm3) || 0) / 1000.0).toFixed(1);
      html += `<option value="${b.id}">${escapeHtml(b.name)} (${volCm3} cm³)</option>`;
    }
    select.innerHTML = html;
    select.value = String(store.get('selectedBodyForProps') ?? -1);
    select.onchange = () => {
      store.set('selectedBodyForProps', parseInt(select.value, 10));
      deps.materialsEngine?.updatePhysicalPropertiesCard?.();
    };
  }

  function setupListeners() {
    if (typeof document === 'undefined' || listenersBound) return;
    listenersBound = true;

    document.getElementById('btn-close-color-popover')?.addEventListener('click', (e) => {
      e?.stopPropagation?.();
      closeColorPickerPopover();
    });
    document.getElementById('btn-reset-orig-color')?.addEventListener('click', () => {
      if (activeColorPopoverBodyId !== null) resetBodyColor(activeColorPopoverBodyId);
    });

    document.querySelectorAll?.('.swatch-btn').forEach((btn) => {
      const el = /** @type {HTMLElement} */ (btn);
      el.addEventListener('click', () => {
        if (activeColorPopoverBodyId === null) return;
        setBodyColor(
          activeColorPopoverBodyId,
          el.dataset?.color || '#94a3b8',
          parseFloat(el.dataset?.metal || '0.4'),
          parseFloat(el.dataset?.rough || '0.3')
        );
      });
    });

    document.querySelectorAll?.('.mat-preset-btn').forEach((btn) => {
      const el = /** @type {HTMLElement} */ (btn);
      el.addEventListener('click', () => {
        if (activeColorPopoverBodyId === null) return;
        setBody3DPrintMaterial(
          activeColorPopoverBodyId,
          el.dataset?.mat || 'PLA',
          parseFloat(el.dataset?.density || '1.24'),
          el.dataset?.color,
          parseFloat(el.dataset?.rough || '0.45')
        );
      });
    });

    const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
    colorInput?.addEventListener('input', () => {
      const val = colorInput.value;
      const hexEl = document.getElementById('popover-color-hex-val');
      if (hexEl) hexEl.textContent = val.toUpperCase();
      if (activeColorPopoverBodyId !== null) setBodyColor(activeColorPopoverBodyId, val);
    });

    document.getElementById('btn-apply-custom-color')?.addEventListener('click', () => {
      if (activeColorPopoverBodyId !== null && colorInput) {
        setBodyColor(activeColorPopoverBodyId, colorInput.value);
        toast(`Applied custom color ${colorInput.value.toUpperCase()}`);
      }
    });

    document.getElementById('popover-opacity-slider')?.addEventListener('input', (e) => {
      if (activeColorPopoverBodyId !== null) {
        setBodyOpacity(activeColorPopoverBodyId, parseInt(/** @type {HTMLInputElement} */ (e.target).value, 10));
      }
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pointerdown', (e) => {
        if (activeColorPopoverBodyId === null) return;
        const popover = document.getElementById('color-picker-popover');
        const t = /** @type {HTMLElement | null} */ (e?.target || null);
        if (
          popover &&
          t &&
          !popover.contains?.(t) &&
          !t.closest?.('.tree-color-swatch') &&
          !t.closest?.('#cad-context-menu')
        ) {
          closeColorPickerPopover();
        }
      });
    }
    if (typeof store.on === 'function') {
      store.on('modelLoaded', () => {
        bodyOverrides.clear();
        closeColorPickerPopover();
      });
      store.on('unitChanged', () => {
        if (activeColorPopoverBodyId !== null) {
          const b = findBody(activeColorPopoverBodyId);
          if (b) updatePopoverMaterialMeter(b);
        }
      });
    }
  }

  return {
    REALVIEW_PBR_DEFAULTS,
    STUDIO_PBR_DEFAULTS,
    MATERIAL_VISUAL_PRESETS,
    linearToSrgbHexString,
    positionColorPopover,
    openColorPickerPopover,
    closeColorPickerPopover,
    isOpen: () => activeColorPopoverBodyId !== null,
    setBodyColor,
    resetBodyColor,
    resetAllColors,
    setBody3DPrintMaterial,
    applyBodyMaterialPreset: setBody3DPrintMaterial,
    setBodyOpacity,
    autoColorizeAssembly,
    updatePropsBodySelect,
    setupListeners
  };
}
