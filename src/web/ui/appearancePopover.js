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
import { cadStore } from '../core/cadStore.js';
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

    const volMm3 = b.data?.volumeMm3 || 0;
    if (!b.materialPreset) {
      if (matNameEl) matNameEl.textContent = 'Custom / CAD Native';
      if (volMm3 > 0) {
        if (massEl) massEl.textContent = `${((volMm3 / 1000.0) * 1.24).toFixed(1)} g (if PLA)`;
        if (lengthEl) lengthEl.textContent = `${(volMm3 / 2405.28).toFixed(2)} m (1.75mm)`;
      } else {
        if (massEl) massEl.textContent = '-';
        if (lengthEl) lengthEl.textContent = '-';
      }
      return;
    }

    if (matNameEl) matNameEl.textContent = `${b.materialPreset} (${b.materialDensity} g/cm³)`;
    if (volMm3 > 0) {
      if (massEl) massEl.textContent = `${((volMm3 / 1000.0) * b.materialDensity).toFixed(1)} g`;
      if (lengthEl) {
        lengthEl.textContent =
          b.materialPreset === 'UV Resin'
            ? `${(volMm3 / 1000.0).toFixed(1)} mL (Liquid)`
            : `${(volMm3 / 2405.28).toFixed(2)} m (1.75mm)`;
      }
    } else {
      if (massEl) massEl.textContent = 'N/A';
      if (lengthEl) lengthEl.textContent = 'N/A';
    }
  }

  /** @param {any} bodyId @param {any} [anchorEl] */
  function openColorPickerPopover(bodyId, anchorEl) {
    const b = findBody(bodyId);
    if (!b?.mesh?.material || typeof document === 'undefined') return;
    activeColorPopoverBodyId = bodyId;
    const popover = document.getElementById('color-picker-popover');
    if (!popover) return;

    const titleEl = document.getElementById('color-popover-body-name');
    if (titleEl) titleEl.textContent = `${b.name} Appearance`;

    const origColor = b.originalColor || b.mesh.userData?.originalColor || b.mesh.material.color;
    const origHex = '#' + linearToSrgbHexString(origColor);
    const origSwatch = document.getElementById('popover-orig-swatch');
    if (origSwatch) origSwatch.style.backgroundColor = origHex;
    const origHexEl = document.getElementById('popover-orig-hex');
    if (origHexEl) origHexEl.textContent = origHex.toUpperCase();

    const curHex = '#' + linearToSrgbHexString(b.mesh.material.color);
    const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
    if (colorInput) colorInput.value = curHex;
    const hexValEl = document.getElementById('popover-color-hex-val');
    if (hexValEl) hexValEl.textContent = curHex.toUpperCase();

    const curOpacity = Math.round((b.mesh.material.opacity !== undefined ? b.mesh.material.opacity : 1.0) * 100);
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
    if (!b?.mesh?.material) return;

    const resolved = resolveThreeColor(hexColor);
    const applyToMat = (/** @type {any} */ mat) => {
      if (!mat) return;
      mat.vertexColors = false;
      if (mat.color) {
        if (typeof mat.color.copy === 'function') mat.color.copy(resolved);
        else if (typeof mat.color.set === 'function') mat.color.set(hexColor);
      }
      if (metalness !== undefined) mat.metalness = metalness;
      if (roughness !== undefined) mat.roughness = roughness;
      if (clearcoat !== undefined) mat.clearcoat = clearcoat;
      if (clearcoatRoughness !== undefined) mat.clearcoatRoughness = clearcoatRoughness;
      mat.needsUpdate = true;
    };

    applyToMat(b.mesh.material);
    if (b.material && b.material !== b.mesh.material) {
      applyToMat(b.material);
    }
    if (b.mesh.userData) b.mesh.userData.hasCustomMaterial = true;
    b.customColor = hexColor;

    getAssemblyTree()?.updateTreeItemState?.(bodyId);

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
   * Reset body appearance AND clear any attached triplanar micro-surface shader hooks.
   * @param {any} bodyId
   */
  function resetBodyColor(bodyId) {
    const b = findBody(bodyId);
    if (!b?.mesh?.material) return;
    const mat = b.mesh.material;

    const origColor = b.originalColor || b.mesh.userData?.originalColor || new THREE.Color(0xb8c0cc);
    const hasFaceColors = Boolean(b.mesh.userData?.hasOriginalFaceColors && b.mesh.geometry?.attributes?.color);
    const isRv = Boolean(deps.realView?.isActive?.());
    const defaults = isRv ? REALVIEW_PBR_DEFAULTS : STUDIO_PBR_DEFAULTS;

    // Clear triplanar micro-surface shader hook cleanly
    if (mat.userData) {
      delete mat.userData.triplanarSurface;
      delete mat.userData.triplanarUniforms;
      delete mat.userData.triplanarActive;
    }
    mat.onBeforeCompile = () => {};
    mat.customProgramCacheKey = () => '';

    mat.vertexColors = hasFaceColors;
    mat.color.copy(hasFaceColors ? new THREE.Color(0xffffff) : origColor);
    mat.metalness = defaults.metalness;
    mat.roughness = defaults.roughness;
    mat.envMapIntensity = defaults.envMapIntensity;
    if ('clearcoat' in mat) mat.clearcoat = 0;
    if ('clearcoatRoughness' in mat) mat.clearcoatRoughness = 0;
    mat.opacity = 1.0;
    mat.transparent = false;
    mat.depthWrite = true;
    mat.needsUpdate = true;
    if (b.material && b.material !== mat) {
      b.material.vertexColors = hasFaceColors;
      b.material.color?.copy?.(hasFaceColors ? new THREE.Color(0xffffff) : origColor);
      b.material.opacity = 1.0;
      b.material.transparent = false;
      b.material.depthWrite = true;
      b.material.needsUpdate = true;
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

    if (typeof document !== 'undefined') {
      const curHex = '#' + linearToSrgbHexString(origColor);
      const colorInput = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-color-input'));
      if (colorInput) colorInput.value = curHex;
      const hexValEl = document.getElementById('popover-color-hex-val');
      if (hexValEl) hexValEl.textContent = curHex.toUpperCase();
      const opSlider = /** @type {HTMLInputElement | null} */ (document.getElementById('popover-opacity-slider'));
      if (opSlider) opSlider.value = '100';
      const opVal = document.getElementById('popover-opacity-val');
      if (opVal) opVal.textContent = '100%';
    }

    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    store.emit('ghostChanged', { bodyId, opacity: 1.0, isGhosted: false });
    toast(`Restored original CAD color for ${b.name}`);
    reqRender(3);
  }

  /**
   * Set body opacity and notify Section Engine so cross-section caps stay synced.
   * @param {any} bodyId
   * @param {number} percent
   */
  function setBodyOpacity(bodyId, percent) {
    const b = findBody(bodyId);
    if (!b?.mesh?.material) return;
    const alpha = Math.max(0.1, Math.min(1.0, percent / 100.0));
    b.mesh.material.opacity = alpha;
    b.mesh.material.transparent = alpha < 0.999;
    b.mesh.material.depthWrite = alpha > 0.85;
    b.mesh.material.needsUpdate = true;
    if (b.material && b.material !== b.mesh.material) {
      b.material.opacity = alpha;
      b.material.transparent = alpha < 0.999;
      b.material.depthWrite = alpha > 0.85;
      b.material.needsUpdate = true;
    }

    if (alpha < 0.999) b.isGhosted = false;
    if (b.mesh.userData) b.mesh.userData.isGhosted = Boolean(b.isGhosted);

    if (typeof document !== 'undefined') {
      const opVal = document.getElementById('popover-opacity-val');
      if (opVal) opVal.textContent = `${percent}%`;
    }

    // Notify Section Engine on opacity change
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    store.emit('ghostChanged', { bodyId, opacity: alpha, isGhosted: b.isGhosted });
    reqRender(3);
  }

  /** @param {any} bodyId @param {string} matName @param {number} [density] @param {string} [hexColor] @param {number} [roughness] */
  function setBody3DPrintMaterial(bodyId, matName, density, hexColor, roughness) {
    const b = findBody(bodyId);
    if (!b?.mesh?.material) return;
    const preset = MATERIAL_VISUAL_PRESETS[matName] || deps.materialsEngine?.findMaterial?.(matName) || null;
    b.materialPreset = matName;
    b.materialDensity = typeof density === 'number' && !isNaN(density) ? density : preset?.density || 1.24;

    const pbr = preset ? preset.pbr || preset : null;
    const finalHex = hexColor || pbr?.color || '#0284c7';
    const finalMetal = typeof pbr?.metalness === 'number' ? pbr.metalness : 0.04;
    const finalRough = typeof roughness === 'number' && !isNaN(roughness) ? roughness : typeof pbr?.roughness === 'number' ? pbr.roughness : 0.45;
    const finalClearcoat = typeof pbr?.clearcoat === 'number' ? pbr.clearcoat : 0.1;
    const finalClearcoatRough = typeof pbr?.clearcoatRoughness === 'number' ? pbr.clearcoatRoughness : 0.3;

    setBodyColor(bodyId, finalHex, finalMetal, finalRough, finalClearcoat, finalClearcoatRough);
    if (pbr && typeof pbr.opacity === 'number' && (pbr.transparent || pbr.opacity < 0.999)) {
      setBodyOpacity(bodyId, Math.round(pbr.opacity * 100));
    } else if (b.mesh.material.transparent || b.mesh.material.opacity < 0.999) {
      setBodyOpacity(bodyId, 100);
    }
    updatePopoverMaterialMeter(b);
    toast(`Applied ${matName} preset (${b.materialDensity} g/cm³) to ${b.name}`);
  }

  function autoColorizeAssembly() {
    const bodies = getBodies();
    if (bodies.length === 0) return;
    bodies.forEach((b, idx) => {
      if (!b?.mesh?.material) return;
      const color = AUTO_COLOR_PALETTE[idx % AUTO_COLOR_PALETTE.length];
      const resolved = resolveThreeColor(color);
      b.mesh.material.vertexColors = false;
      if (typeof b.mesh.material.color?.copy === 'function') {
        b.mesh.material.color.copy(resolved);
      } else {
        b.mesh.material.color?.set?.(color);
      }
      if (b.material && b.material !== b.mesh.material && b.material.color) {
        b.material.vertexColors = false;
        b.material.color.copy?.(resolved);
        b.material.needsUpdate = true;
      }
      if (b.mesh.userData) b.mesh.userData.hasCustomMaterial = true;
      b.mesh.material.needsUpdate = true;
      b.customColor = color;
      getAssemblyTree()?.updateTreeItemState?.(b.id);
    });
    if (store.get('isSectionActive')) {
      deps.sectionEngine?.rebuildSectionStencilMeshes?.();
    }
    toast(`Auto-colorized assembly (${bodies.length} bodies)`);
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
      window.addEventListener('click', (e) => {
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
    setBody3DPrintMaterial,
    applyBodyMaterialPreset: setBody3DPrintMaterial,
    setBodyOpacity,
    autoColorizeAssembly,
    updatePropsBodySelect,
    setupListeners
  };
}
