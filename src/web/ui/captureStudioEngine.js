/**
 * QuickLook CAD Studio v4 - 3-Mode Capture Studio & High-DPI Engineering Export Engine (ES module)
 *
 * Wave 3 fixes:
 * - Saves & clears camera.view (setViewOffset) before rendering snapshots & 4-View Contact Sheets,
 *   restoring it in finally (eliminates ~180px left shift when inspector drawer is open).
 * - Hides realViewFloorDisc & realViewReflector on Transparent/White backdrops and hides section plane helpers.
 * - Routes ALL multi-unit envelope, mass & density formatting through cadStore (convertFromMm, getUnitMeta,
 *   formatMass, formatDensity) — fixes cm/m/ft lies and the 27.6x mass under-reporting bug.
 * - Sends COPY_PNG / SAVE_PNG via C# WebView2 IPC without racing navigator.clipboard.write.
 */

import * as THREE from 'three';
import {
  cadStore,
  convertFromMm,
  formatDensity,
  formatMass,
  getUnitMeta
} from '../core/cadStore.js';
import { sanitizeFilename } from '../core/sanitize.js';

const ASPECT_RATIOS = Object.freeze({
  free: null,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '1:1': 1.0,
  a3: 420 / 297,
  a4: 297 / 210
});

const FORMAT_MIME_MAP = Object.freeze({
  png: { mime: 'image/png', ext: 'png' },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
  jpg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
  webp: { mime: 'image/webp', ext: 'webp', quality: 0.95 }
});

/**
 * Format a bounding box `{ x, y, z }` (or `[x, y, z]`) in mm into the active unit using cadStore.
 * @param {{ x?: number, y?: number, z?: number } | number[] | null | undefined} bboxMm
 * @param {string} [unitId]
 */
export function formatBoundingEnvelope(bboxMm, unitId) {
  if (!bboxMm) return 'Bounding: -';
  let x = 0;
  let y = 0;
  let z = 0;
  if (Array.isArray(bboxMm) && bboxMm.length >= 3) {
    x = Number(bboxMm[0]);
    y = Number(bboxMm[1]);
    z = Number(bboxMm[2]);
  } else if (typeof bboxMm === 'object') {
    const obj = /** @type {any} */ (bboxMm);
    x = Number(obj.x);
    y = Number(obj.y);
    z = Number(obj.z);
  }
  if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return 'Bounding: -';
  const meta = getUnitMeta(unitId || cadStore.get('currentUnit') || 'mm');
  const dx = convertFromMm(x, meta.id).toFixed(meta.decimals);
  const dy = convertFromMm(y, meta.id).toFixed(meta.decimals);
  const dz = convertFromMm(z, meta.id).toFixed(meta.decimals);
  return `${dx} × ${dy} × ${dz} ${meta.label}`;
}

/**
 * Sums total volume and mass across ALL visible modelBodies in canonical g/cm^3
 * (never parses unit-converted DOM innerText, preventing the 27.6x imperial density bug!).
 * @param {any[]} [bodiesInput]
 * @param {any} [physicalPropsInput]
 * @param {{ defaultDensity?: number, defaultMaterialName?: string, unit?: string }} [options]
 */
export function computeAssemblyMassAndMaterial(bodiesInput, physicalPropsInput, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const bodies = Array.isArray(bodiesInput) ? bodiesInput : (cadStore.get('modelBodies') || []);
  const physProps = physicalPropsInput || cadStore.get('modelPhysicalProps') || null;
  const unitId = getUnitMeta(opts.unit || cadStore.get('currentUnit') || 'mm').id;

  const storeDens = Number(cadStore.get('activeMaterialDensity'));
  const defaultDensity =
    typeof opts.defaultDensity === 'number' && opts.defaultDensity > 0
      ? opts.defaultDensity
      : (isFinite(storeDens) && storeDens > 0 ? storeDens : 2.7);
  const defaultMaterialName =
    opts.defaultMaterialName || cadStore.get('activeMaterialName') || 'Aluminum 6061-T6';

  const visibleBodies = bodies.filter((b) => b && !b.isHidden && (!b.mesh || b.mesh.visible !== false));

  let totalVolumeMm3 = 0;
  let totalMassGrams = 0;
  const materialNames = new Set();
  /** @type {number[]} */
  const densitiesUsed = [];

  if (visibleBodies.length > 0) {
    for (let i = 0; i < visibleBodies.length; i++) {
      const b = visibleBodies[i];
      const rawVol =
        typeof b.volumeMm3 === 'number'
          ? b.volumeMm3
          : b.data && typeof b.data.volumeMm3 === 'number'
            ? b.data.volumeMm3
            : b.mesh?.userData && typeof b.mesh.userData.volumeMm3 === 'number'
              ? b.mesh.userData.volumeMm3
              : 0;
      const volMm3 = Math.abs(Number(rawVol) || 0);
      const density =
        typeof b.materialDensity === 'number' && b.materialDensity > 0
          ? b.materialDensity
          : b.data && typeof b.data.materialDensity === 'number' && b.data.materialDensity > 0
            ? b.data.materialDensity
            : defaultDensity;
      const matName = b.materialPreset || b.materialName || b.data?.materialPreset || defaultMaterialName;

      materialNames.add(matName);
      densitiesUsed.push(density);
      totalVolumeMm3 += volMm3;

      if (typeof b.massGrams === 'number' && b.massGrams >= 0) {
        totalMassGrams += b.massGrams;
      } else {
        totalMassGrams += (volMm3 / 1000.0) * density;
      }
    }
  } else if (physProps && typeof physProps.volumeMm3 === 'number' && physProps.volumeMm3 > 0) {
    totalVolumeMm3 = Math.abs(physProps.volumeMm3);
    totalMassGrams = (totalVolumeMm3 / 1000.0) * defaultDensity;
    materialNames.add(defaultMaterialName);
    densitiesUsed.push(defaultDensity);
  }

  const totalMassKg = totalMassGrams / 1000.0;
  const massLabel = formatMass(totalMassGrams, unitId);

  let materialLabel = defaultMaterialName;
  if (materialNames.size === 1) {
    const singleMat = Array.from(materialNames)[0];
    const singleDens = densitiesUsed[0] || defaultDensity;
    materialLabel = `${singleMat} (${formatDensity(singleDens, unitId)})`;
  } else if (materialNames.size > 1) {
    materialLabel = `Multi-Material (${Array.from(materialNames).join(' + ')})`;
  }

  return {
    visibleBodyCount: visibleBodies.length,
    totalBodyCount: bodies.length || 1,
    totalVolumeMm3,
    totalMassGrams,
    totalMassKg,
    massLabel,
    materialLabel,
    materialNames: Array.from(materialNames),
    summaryLine: `${materialLabel} • ${massLabel}`
  };
}

/**
 * Resolve ISO/industry standard specification string for the active CAD format.
 * @param {string} [fmtInput]
 */
export function resolveCadFormatStandard(fmtInput) {
  const raw = fmtInput || cadStore.get('activeCadFormat') || 'STEP';
  const fmt = String(raw || 'STEP').trim().toUpperCase();
  switch (fmt) {
    case 'STEP':
    case 'STP':
      return 'STEP ISO 10303-21';
    case 'IGES':
    case 'IGS':
      return 'IGES 5.3';
    case 'BREP':
      return 'OpenCASCADE B-Rep';
    case 'STL':
      return 'STL Mesh';
    case 'SLDPRT':
    case 'SLDASM':
    case 'SOLIDWORKS':
      return 'SolidWorks';
    case '3MF':
      return '3MF';
    case 'GLTF':
    case 'GLB':
      return 'glTF 2.0';
    case 'OBJ':
      return 'Wavefront OBJ';
    case 'PLY':
      return 'Stanford PLY';
    default:
      return 'STEP ISO 10303-21';
  }
}

/**
 * Compute target pixel dimensions respecting aspect ratio preset and 4096px WebGL cap.
 * @param {number} [baseWInput]
 * @param {number} [baseHInput]
 * @param {number} [scaleInput]
 * @param {string} [aspectPresetInput]
 */
export function computeTargetDimensions(baseWInput, baseHInput, scaleInput = 2, aspectPresetInput = 'free') {
  const baseW = Math.max(100, Number(baseWInput) || (typeof window !== 'undefined' && window.innerWidth) || 1280);
  const baseH = Math.max(100, Number(baseHInput) || (typeof window !== 'undefined' && window.innerHeight) || 800);
  const scale = Math.max(1, Number(scaleInput) || 2);
  const preset = String(aspectPresetInput || 'free').toLowerCase();
  const ratio = (/** @type {Record<string, number | null>} */ (ASPECT_RATIOS))[preset] || null;

  let frameW = baseW;
  let frameH = baseH;
  if (ratio && isFinite(ratio) && ratio > 0) {
    const viewportRatio = baseW / baseH;
    if (viewportRatio > ratio) {
      frameH = baseH;
      frameW = Math.round(baseH * ratio);
    } else {
      frameW = baseW;
      frameH = Math.round(baseW / ratio);
    }
  }

  let targetW = Math.round(frameW * scale);
  let targetH = Math.round(frameH * scale);
  if (targetW > 4096 || targetH > 4096) {
    const maxDim = Math.max(targetW, targetH);
    const clampFactor = 4096 / maxDim;
    targetW = Math.max(1, Math.round(targetW * clampFactor));
    targetH = Math.max(1, Math.round(targetH * clampFactor));
  }

  return {
    targetW,
    targetH,
    frameW,
    frameH,
    aspectRatio: targetW / targetH,
    aspectLabel: preset === 'free' ? 'Free' : preset === 'a3' || preset === 'a4' ? 'ISO A3' : preset
  };
}

/**
 * Calculate a calibrated real-world scale bar from camera frustum & active unit.
 * @param {number} targetW
 * @param {number} targetH
 * @param {any} [cameraInput]
 * @param {any} [controlsInput]
 * @param {string} [unitIdInput]
 */
export function computeScaleBarSpec(targetW, targetH, cameraInput, controlsInput, unitIdInput) {
  const w = Math.max(200, Number(targetW) || 1920);
  const h = Math.max(200, Number(targetH) || 1080);
  const cam = cameraInput || cadStore.get('camera') || null;
  const ctrls = controlsInput || cadStore.get('controls') || null;
  const meta = getUnitMeta(unitIdInput || cadStore.get('currentUnit') || 'mm');

  let worldHeightMm = 200;
  if (cam) {
    if (cam.isOrthographicCamera && typeof cam.top === 'number' && typeof cam.bottom === 'number') {
      const zoom = typeof cam.zoom === 'number' && cam.zoom > 0 ? cam.zoom : 1.0;
      worldHeightMm = Math.abs(cam.top - cam.bottom) / zoom;
    } else {
      let dist = 150;
      if (ctrls?.target && cam.position && typeof cam.position.distanceTo === 'function') {
        dist = cam.position.distanceTo(ctrls.target);
      } else if (cam.position && typeof cam.position.length === 'function') {
        dist = cam.position.length();
      }
      const fovDeg = typeof cam.fov === 'number' && cam.fov > 0 ? cam.fov : 45;
      const vFovRad = (fovDeg * Math.PI) / 180;
      worldHeightMm = 2 * Math.max(dist, 1e-3) * Math.tan(vFovRad / 2);
    }
  }

  const mmPerPixel = Math.max(worldHeightMm / h, 1e-6);
  const unitsPerPixel = Math.max(convertFromMm(mmPerPixel, meta.id), 1e-9);
  const idealPixelWidth = Math.max(90, Math.min(w * 0.18, 320));
  const rawUnits = idealPixelWidth * unitsPerPixel;

  const exponent = Math.floor(Math.log10(rawUnits));
  const magnitude = Math.pow(10, exponent);
  const normalized = rawUnits / magnitude;
  const niceMultiplier = normalized >= 3.5 ? 5 : normalized >= 1.6 ? 2 : 1;
  const niceValue = niceMultiplier * magnitude;
  const pixelLength = Math.round(niceValue / unitsPerPixel);

  const formattedVal =
    niceValue >= 1
      ? Number.isInteger(niceValue)
        ? String(niceValue)
        : niceValue.toFixed(1)
      : niceValue.toFixed(Math.min(4, Math.max(1, -exponent)));

  return {
    unit: meta.id,
    valueInUnits: niceValue,
    valueInMm: niceValue / (convertFromMm(1, meta.id) || 1),
    pixelLength: Math.max(36, pixelLength),
    mmPerPixel,
    unitsPerPixel,
    label: `${formattedVal} ${meta.label}`
  };
}

/**
 * Create the v4 Capture Studio controller.
 * @param {Record<string, any>} [deps]
 */
export function createCaptureStudio(deps = {}) {
  const store = deps.store || cadStore;

  let isSnapshotActive = false;
  let snapExportMode = 'transparent';
  let snapExportScale = 2;
  let snapTitleBlockMode = 'full';
  let snapAspectRatio = 'free';
  let snapExportFormat = 'png';
  let snapExportIncludeQR = false;
  let snapExportIncludeMat = true;
  let snapExportIncludeShadow = true;
  let snapExportIncludeDims = true;
  let snapExportIncludeScaleBar = true;
  let snapExport4View = false;
  let snapReviewCalloutText = '';
  let snapQrNoteText = '';
  let listenersBound = false;

  /** @param {string} msg @param {string} [level] */
  function toast(msg, level) {
    if (typeof deps.showToast === 'function') deps.showToast(msg, level);
  }

  /** @param {Record<string, any>} payload */
  function postHost(payload) {
    if (typeof deps.postHostMessage === 'function') {
      const res = deps.postHostMessage(payload);
      return res !== false;
    }
    const win = /** @type {any} */ (typeof window !== 'undefined' ? window : null);
    if (win?.chrome?.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(payload);
      return true;
    }
    return false;
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} targetW @param {number} targetH */
  function drawBlueprintGridBackdrop(ctx, targetW, targetH) {
    if (!ctx) return;
    ctx.save();
    ctx.fillStyle = '#0D1B2A';
    ctx.fillRect(0, 0, targetW, targetH);

    const minorStep = Math.max(20, Math.round(targetW / 64));
    const majorStep = minorStep * 5;
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.08)';
    ctx.beginPath();
    for (let x = 0; x <= targetW; x += minorStep) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, targetH);
    }
    for (let y = 0; y <= targetH; y += minorStep) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(targetW, y + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(249, 115, 22, 0.18)';
    ctx.beginPath();
    for (let x = 0; x <= targetW; x += majorStep) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, targetH);
    }
    for (let y = 0; y <= targetH; y += majorStep) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(targetW, y + 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} targetW @param {number} targetH @param {string} mode @param {any} [options] */
  function drawDynamicScaleBar(ctx, targetW, targetH, mode, options) {
    if (!ctx) return null;
    const opts = options && typeof options === 'object' ? options : {};
    const uiScale = Math.max(targetW / 1280, 1.0);
    const spec = computeScaleBarSpec(targetW, targetH, opts.camera, opts.controls, opts.unit || store.get('currentUnit'));

    const isLightBg = mode === 'white';
    const panelBg = isLightBg ? 'rgba(248, 250, 252, 0.94)' : 'rgba(21, 24, 30, 0.92)';
    const borderCol = isLightBg ? '#CBD5E1' : '#262B35';
    const primaryCol = isLightBg ? '#0F172A' : '#F8FAFC';
    const accentCol = '#EA580C';
    const mutedCol = isLightBg ? '#475569' : '#94A3B8';

    const pad = Math.round(24 * uiScale);
    const barW = spec.pixelLength;
    const barH = Math.max(5, Math.round(6 * uiScale));
    const boxW = barW + Math.round(32 * uiScale);
    const boxH = Math.round(42 * uiScale);
    const x0 = pad;
    const y0 = targetH - boxH - pad;

    ctx.save();
    ctx.fillStyle = panelBg;
    ctx.fillRect(x0, y0, boxW, boxH);
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    ctx.strokeStyle = borderCol;
    ctx.strokeRect(x0, y0, boxW, boxH);

    const bx = x0 + Math.round(16 * uiScale);
    const by = y0 + Math.round(26 * uiScale);
    ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = mutedCol;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('SCALE', bx, y0 + Math.round(8 * uiScale));
    ctx.fillStyle = primaryCol;
    ctx.textAlign = 'right';
    ctx.fillText(spec.label, bx + barW, y0 + Math.round(8 * uiScale));

    const segCount = 4;
    const segW = barW / segCount;
    for (let i = 0; i < segCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? accentCol : isLightBg ? '#E2E8F0' : '#323846';
      ctx.fillRect(Math.round(bx + i * segW), by, Math.ceil(segW), barH);
    }
    ctx.strokeStyle = primaryCol;
    ctx.strokeRect(bx, by, barW, barH);
    ctx.restore();
    return spec;
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} targetW @param {number} targetH @param {string} [calloutTextInput] @param {string} [mode] */
  function drawReviewCalloutBanner(ctx, targetW, targetH, calloutTextInput, mode) {
    if (!ctx) return false;
    const inputEl = typeof document !== 'undefined' ? /** @type {HTMLInputElement | null} */ (document.getElementById('snap-review-callout')) : null;
    const rawText = (calloutTextInput !== undefined && calloutTextInput !== null ? String(calloutTextInput) : snapReviewCalloutText || inputEl?.value || '').trim();
    if (!rawText) return false;

    const uiScale = Math.max(targetW / 1280, 1.0);
    const isLightBg = mode === 'white';
    const pad = Math.round(24 * uiScale);
    const tagW = Math.round(74 * uiScale);
    const fontPx = Math.round(11 * uiScale);
    ctx.save();
    ctx.font = `600 ${fontPx}px "JetBrains Mono", Consolas, sans-serif`;
    const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(rawText).width : rawText.length * fontPx * 0.6;
    const boxW = Math.min(targetW - pad * 2, Math.round(tagW + measuredW + 32 * uiScale));
    const boxH = Math.round(32 * uiScale);

    ctx.fillStyle = isLightBg ? '#F8FAFC' : '#15181E';
    ctx.fillRect(pad, pad, boxW, boxH);
    ctx.fillStyle = '#EA580C';
    ctx.fillRect(pad, pad, tagW, boxH);
    ctx.strokeStyle = isLightBg ? '#CBD5E1' : '#262B35';
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    ctx.strokeRect(pad, pad, boxW, boxH);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('REV NOTE', pad + Math.round(tagW / 2), pad + Math.round(boxH / 2));

    ctx.fillStyle = isLightBg ? '#0F172A' : '#F8FAFC';
    ctx.font = `600 ${fontPx}px "Inter", "Segoe UI", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(rawText, pad + tagW + Math.round(12 * uiScale), pad + Math.round(boxH / 2));
    ctx.restore();
    return true;
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} targetW @param {number} targetH @param {string} mode @param {any} [options] */
  function drawEngineeringTitleBlock(ctx, targetW, targetH, mode, options) {
    if (!ctx) return null;
    const opts = options && typeof options === 'object' ? options : {};
    const activeTbMode = opts.titleBlockMode || snapTitleBlockMode;
    if (activeTbMode === 'none' || activeTbMode === 'clean' || activeTbMode === 'studio') return null;

    if (activeTbMode === 'review') {
      const scaleSpec =
        opts.includeScaleBar !== false && snapExportIncludeScaleBar
          ? drawDynamicScaleBar(ctx, targetW, targetH, mode, opts)
          : null;
      const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, opts.calloutText, mode);
      return { mode: 'review', scaleBar: scaleSpec, drewCallout };
    }

    const uiScale = Math.max(targetW / 1280, 1.0);
    const unitId = getUnitMeta(opts.unit || store.get('currentUnit') || 'mm').id;
    const rawName = opts.fileName || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
    const cleanName = rawName.length > 34 ? rawName.slice(0, 32) + '...' : rawName;
    const dateStr = opts.date || new Date().toISOString().slice(0, 10);

    const physProps = opts.physicalProps || store.get('modelPhysicalProps') || null;
    const dimStr = physProps && physProps.bbox ? formatBoundingEnvelope(physProps.bbox, unitId) : 'Bounding: -';
    const bodies = opts.bodies || store.get('modelBodies') || [];
    const massInfo = computeAssemblyMassAndMaterial(bodies, physProps, Object.assign({}, opts, { unit: unitId }));
    const visibleCount = massInfo.visibleBodyCount || (bodies.length > 0 ? bodies.length : 1);
    const triNum = physProps && physProps.triangles ? Math.round(physProps.triangles).toLocaleString() : '0';
    const topologyStr = `${visibleCount} Solid${visibleCount > 1 ? 's' : ''} • ${triNum} Tri`;
    const formatStandard = resolveCadFormatStandard(opts.format);
    const includeMat = opts.includeMat !== undefined ? Boolean(opts.includeMat) : Boolean(snapExportIncludeMat);
    const customNote = (opts.note !== undefined ? String(opts.note) : snapQrNoteText || snapReviewCalloutText || '').trim();

    const isLightBg = mode === 'white';
    const panelBg = isLightBg ? '#F8FAFC' : '#15181E';
    const headerBg = isLightBg ? '#F1F5F9' : '#1C2028';
    const borderCol = isLightBg ? '#94A3B8' : '#323846';
    const frameCol = isLightBg ? '#CBD5E1' : '#262B35';
    const valueCol = isLightBg ? '#1E293B' : '#E2E8F0';
    const labelCol = isLightBg ? '#64748B' : '#94A3B8';
    const accentCol = '#EA580C';

    ctx.save();
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));

    const frameMargin = Math.round(16 * uiScale);
    const frameW = targetW - frameMargin * 2;
    const frameH = targetH - frameMargin * 2;
    ctx.strokeStyle = frameCol;
    ctx.strokeRect(frameMargin, frameMargin, frameW, frameH);

    if (opts.includeScaleBar !== false && snapExportIncludeScaleBar) {
      drawDynamicScaleBar(ctx, targetW, targetH, mode, opts);
    }
    if (customNote && !customNote.startsWith('http')) {
      drawReviewCalloutBanner(ctx, targetW, targetH, customNote, mode);
    }

    const mainGridW = Math.round(440 * uiScale);
    const rowH = Math.round(32 * uiScale);
    const headerH = Math.round(24 * uiScale);
    const tbH = headerH + rowH * 3;
    const tbX = frameMargin + frameW - mainGridW;
    const tbY = frameMargin + frameH - tbH;

    ctx.fillStyle = panelBg;
    ctx.fillRect(tbX, tbY, mainGridW, tbH);
    ctx.fillStyle = headerBg;
    ctx.fillRect(tbX, tbY, mainGridW, headerH);
    ctx.fillStyle = accentCol;
    ctx.fillRect(tbX, tbY, Math.max(2, Math.round(3 * uiScale)), headerH);
    ctx.strokeStyle = borderCol;
    ctx.strokeRect(tbX, tbY, mainGridW, tbH);

    const r1Y = tbY + headerH;
    const r2Y = r1Y + rowH;
    const r3Y = r2Y + rowH;
    const colSplitX = tbX + Math.round(mainGridW * 0.56);

    ctx.beginPath();
    ctx.moveTo(tbX, r1Y);
    ctx.lineTo(tbX + mainGridW, r1Y);
    ctx.moveTo(tbX, r2Y);
    ctx.lineTo(tbX + mainGridW, r2Y);
    ctx.moveTo(tbX, r3Y);
    ctx.lineTo(tbX + mainGridW, r3Y);
    ctx.moveTo(colSplitX, r1Y);
    ctx.lineTo(colSplitX, tbY + tbH);
    ctx.stroke();

    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = accentCol;
    ctx.font = `700 ${Math.round(9 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText('ISO 7200 TECHNICAL SPECIFICATION SHEET', tbX + Math.round(10 * uiScale), tbY + Math.round(headerH / 2));

    ctx.textAlign = 'right';
    ctx.fillStyle = labelCol;
    ctx.font = `600 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText(`UNITS: ${unitId.toUpperCase()}`, tbX + mainGridW - Math.round(8 * uiScale), tbY + Math.round(headerH / 2));

    const drawCell = (
      /** @type {number} */ cellX,
      /** @type {number} */ cellY,
      /** @type {number} */ cellW,
      /** @type {string} */ label,
      /** @type {string} */ value,
      /** @type {boolean} */ isAccentValue
    ) => {
      const padX = Math.round(8 * uiScale);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = labelCol;
      ctx.font = `700 ${Math.round(7.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      ctx.fillText(label, cellX + padX, cellY + Math.round(4 * uiScale));

      ctx.fillStyle = isAccentValue ? accentCol : valueCol;
      ctx.font = `600 ${Math.round(10 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      let valStr = String(value || '-');
      const maxChars = Math.max(12, Math.floor((cellW - padX * 2) / (6.2 * uiScale)));
      if (valStr.length > maxChars) valStr = valStr.slice(0, maxChars - 2) + '..';
      ctx.fillText(valStr, cellX + padX, cellY + Math.round(15 * uiScale));
    };

    const col1W = colSplitX - tbX;
    const col2W = tbX + mainGridW - colSplitX;
    drawCell(tbX, r1Y, col1W, 'PART / ASSEMBLY', cleanName, false);
    drawCell(colSplitX, r1Y, col2W, 'FORMAT STANDARD', formatStandard, false);
    drawCell(tbX, r2Y, col1W, `BOUNDING ENVELOPE (${unitId.toUpperCase()})`, dimStr, true);
    drawCell(colSplitX, r2Y, col2W, 'TOPOLOGY / SOLIDS', topologyStr, false);
    drawCell(tbX, r3Y, col1W, 'TOTAL ASSEMBLY MASS & MATERIAL', includeMat ? massInfo.summaryLine : 'Mass omitted', false);
    drawCell(colSplitX, r3Y, col2W, 'DATE / REVISION', customNote ? `${dateStr} • ${customNote}` : `${dateStr} • REV 4.0`, false);

    ctx.restore();
    return { mode: 'spec_sheet', partName: cleanName, dimStr, topologyStr, formatStandard, massInfo };
  }

  /**
   * 4-Up Multi-View Contact Sheet Renderer (Front, Right, Top, Isometric).
   * Assumes caller has already cleared camera.view (setViewOffset).
   * @param {CanvasRenderingContext2D} compCtx
   * @param {number} targetW
   * @param {number} targetH
   * @param {any} sceneObj
   * @param {any} cameraObj
   * @param {any} rendererObj
   * @param {any} controlsObj
   * @param {string} mode
   */
  function renderFourViewContactSheetToCanvas(compCtx, targetW, targetH, sceneObj, cameraObj, rendererObj, controlsObj, mode) {
    if (!compCtx || !sceneObj || !cameraObj || !rendererObj) return false;
    const halfW = Math.floor(targetW / 2);
    const halfH = Math.floor(targetH / 2);
    const center = controlsObj?.target ? controlsObj.target.clone() : new THREE.Vector3(0, 0, 0);
    const dist = cameraObj.position?.distanceTo ? Math.max(cameraObj.position.distanceTo(center), 10) : 100;

    const views = [
      { label: 'FRONT', x: 0, y: 0, dir: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0) },
      { label: 'RIGHT', x: halfW, y: 0, dir: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
      { label: 'TOP', x: 0, y: halfH, dir: new THREE.Vector3(0, 1, 0), up: new THREE.Vector3(0, 0, -1) },
      { label: 'ISOMETRIC', x: halfW, y: halfH, dir: new THREE.Vector3(1, 0.85, 1).normalize(), up: new THREE.Vector3(0, 1, 0) }
    ];

    rendererObj.setPixelRatio?.(1);
    rendererObj.setSize?.(halfW, halfH, false);
    if (cameraObj.isOrthographicCamera && cameraObj.userData?.baseHalfH) {
      const hH = cameraObj.userData.baseHalfH;
      const asp = halfW / halfH;
      cameraObj.left = -hH * asp;
      cameraObj.right = hH * asp;
      cameraObj.top = hH;
      cameraObj.bottom = -hH;
    } else {
      cameraObj.aspect = halfW / halfH;
    }
    cameraObj.updateProjectionMatrix?.();

    const uiScale = Math.max(targetW / 1280, 1.0);
    const isLightBg = mode === 'white';

    for (const v of views) {
      cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
      cameraObj.up.copy(v.up);
      cameraObj.lookAt(center);
      if (controlsObj?.update) {
        controlsObj.target.copy(center);
        controlsObj.update();
      }
      rendererObj.render(sceneObj, cameraObj);
      compCtx.drawImage(rendererObj.domElement, v.x, v.y, halfW, halfH);

      compCtx.save();
      const tagPad = Math.round(22 * uiScale);
      const tagX = v.x + tagPad;
      const tagY = v.y + tagPad;
      const tw = Math.round(78 * uiScale);
      const th = Math.round(20 * uiScale);
      compCtx.fillStyle = isLightBg ? 'rgba(241, 245, 249, 0.92)' : 'rgba(21, 24, 30, 0.90)';
      compCtx.strokeStyle = isLightBg ? '#CBD5E1' : '#262B35';
      compCtx.lineWidth = 1;
      compCtx.fillRect(tagX, tagY, tw, th);
      compCtx.strokeRect(tagX, tagY, tw, th);
      compCtx.fillStyle = '#EA580C';
      compCtx.font = `700 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      compCtx.textAlign = 'center';
      compCtx.textBaseline = 'middle';
      compCtx.fillText(v.label, tagX + Math.round(tw / 2), tagY + Math.round(th / 2));
      compCtx.restore();
    }

    compCtx.save();
    compCtx.strokeStyle = isLightBg ? '#CBD5E1' : '#262B35';
    compCtx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    compCtx.beginPath();
    compCtx.moveTo(halfW + 0.5, 0);
    compCtx.lineTo(halfW + 0.5, targetH);
    compCtx.moveTo(0, halfH + 0.5);
    compCtx.lineTo(targetW, halfH + 0.5);
    compCtx.stroke();
    compCtx.restore();
    return true;
  }

  /**
   * Reliability-first Capture Studio export with guaranteed try/finally restoration:
   * - Clears camera.view (setViewOffset) before rendering and restores it in finally.
   * - Hides realViewFloorDisc & realViewReflector on Transparent/White backdrops.
   * - Hides section plane helpers & gizmos during capture.
   * - Dispatches COPY_PNG / SAVE_PNG via C# WebView2 IPC without racing navigator.clipboard.write.
   *
   * @param {'clipboard'|'file'|'test'|'memory'} [destination='clipboard']
   * @param {string} [targetPath='']
   * @param {Record<string, any> | null} [overrideOptions=null]
   */
  async function executeEngineeringExport(destination = 'clipboard', targetPath = '', overrideOptions = null) {
    const opts = overrideOptions && typeof overrideOptions === 'object' ? overrideOptions : {};
    const exportMode = opts.mode || snapExportMode;
    const exportScale = opts.scale || snapExportScale;
    const exportTbMode = opts.titleBlockMode || snapTitleBlockMode;
    const exportAspect = opts.aspectRatio || snapAspectRatio;
    const exportFormatKey = String(opts.format || snapExportFormat || 'png').toLowerCase();
    const formatMeta = (/** @type {Record<string, any>} */ (FORMAT_MIME_MAP))[exportFormatKey] || FORMAT_MIME_MAP.png;
    const effectiveFormatMeta = destination === 'clipboard' ? FORMAT_MIME_MAP.png : formatMeta;
    const includeShadow = opts.includeShadow !== undefined ? Boolean(opts.includeShadow) : Boolean(snapExportIncludeShadow);
    const includeDims = opts.includeDims !== undefined ? Boolean(opts.includeDims) : Boolean(snapExportIncludeDims);
    const use4View =
      opts.fourView !== undefined
        ? Boolean(opts.fourView)
        : Boolean(snapExport4View && (exportTbMode === 'full' || exportTbMode === 'spec_sheet'));

    const copyLabel = typeof document !== 'undefined' ? document.getElementById('snap-copy-label') : null;
    const origCopyText = copyLabel ? copyLabel.textContent || 'Copy Image' : 'Copy Image';
    if (destination === 'clipboard' && copyLabel) copyLabel.textContent = 'Rendering...';

    const sceneObj = opts.scene || deps.getScene?.() || store.get('scene') || null;
    const cameraObj = opts.camera || deps.getCamera?.() || store.get('camera') || null;
    const rendererObj = opts.renderer || deps.getRenderer?.() || store.get('renderer') || null;
    const controlsObj = opts.controls || deps.getControls?.() || store.get('controls') || null;

    if (!sceneObj || !cameraObj || !rendererObj) {
      if (copyLabel) copyLabel.textContent = origCopyText;
      const err = new Error('Viewport renderer or scene is not initialized');
      toast(`Capture export failed: ${err.message}`, 'error');
      throw err;
    }

    const gridObj = opts.gridHelper !== undefined ? opts.gridHelper : deps.getGridHelper?.() || store.get('gridHelper') || null;
    const snapIndObj = opts.snapIndicator !== undefined ? opts.snapIndicator : store.get('snapIndicator') || null;
    const hoverEdgeObj = opts.hoverEdgeMesh !== undefined ? opts.hoverEdgeMesh : store.get('hoverEdgeMesh') || null;
    const measureGrpObj = opts.measureGroup !== undefined ? opts.measureGroup : store.get('measureGroup') || null;
    const shadowMeshObj = opts.contactShadowMesh !== undefined ? opts.contactShadowMesh : deps.getContactShadowMesh?.() || null;
    const shadowMatObj = opts.contactShadowMaterial !== undefined ? opts.contactShadowMaterial : shadowMeshObj?.material || null;

    // RealView floor objects (must hide on Transparent/White backdrops!)
    const rvFloorObjs = deps.realView?.getFloorObjects?.() || {};
    const rvFloorDisc = opts.realViewFloorDisc !== undefined ? opts.realViewFloorDisc : rvFloorObjs.realViewFloorDisc || null;
    const rvReflector = opts.realViewReflector !== undefined ? opts.realViewReflector : rvFloorObjs.realViewReflector || null;

    // Section plane helpers & gizmo (must hide during clean snapshot!)
    const secHelpers = deps.sectionEngine?.getHelperMeshes?.() || {};
    const secPrimaryHelper = opts.sectionPlaneHelperMesh !== undefined ? opts.sectionPlaneHelperMesh : secHelpers.primaryHelperMesh || store.get('sectionPlaneHelperMesh') || null;
    const secSecondaryHelper = opts.secondarySectionHelperMesh !== undefined ? opts.secondarySectionHelperMesh : secHelpers.secondaryHelperMesh || null;
    const secGizmoObj = opts.sectionGizmoMesh !== undefined ? opts.sectionGizmoMesh : deps.sectionEngine?.getGizmoMesh?.() || store.get('sectionGizmoMesh') || null;

    const origW = (typeof window !== 'undefined' && window.innerWidth) || 1280;
    const origH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const { targetW, targetH } = computeTargetDimensions(origW, origH, exportScale, exportAspect);

    // 1. Save complete immutable state BEFORE any mutation
    const prevBg = sceneObj.background;
    const prevPixelRatio = typeof rendererObj.getPixelRatio === 'function' ? rendererObj.getPixelRatio() : 1;
    const prevClearColor = new THREE.Color();
    if (typeof rendererObj.getClearColor === 'function') rendererObj.getClearColor(prevClearColor);
    const prevClearAlpha = typeof rendererObj.getClearAlpha === 'function' ? rendererObj.getClearAlpha() : 1;

    // Save camera.view (setViewOffset) so drawer inset never shifts snapshots by ~180px!
    const prevCamView = cameraObj.view ? Object.assign({}, cameraObj.view) : null;
    const prevCamAspect = cameraObj.aspect;
    const prevCamLeft = cameraObj.left;
    const prevCamRight = cameraObj.right;
    const prevCamTop = cameraObj.top;
    const prevCamBottom = cameraObj.bottom;
    const prevCamZoom = cameraObj.zoom;
    const prevCamPos = cameraObj.position?.clone ? cameraObj.position.clone() : null;
    const prevCamQuat = cameraObj.quaternion?.clone ? cameraObj.quaternion.clone() : null;
    const prevCamUp = cameraObj.up?.clone ? cameraObj.up.clone() : null;
    const prevTarget = controlsObj?.target?.clone ? controlsObj.target.clone() : null;

    const prevGridVisible = gridObj ? gridObj.visible : false;
    const prevSnapVisible = snapIndObj ? snapIndObj.visible : false;
    const prevHoverVisible = hoverEdgeObj ? hoverEdgeObj.visible : false;
    const prevMeasureVisible = measureGrpObj ? measureGrpObj.visible : false;
    const prevShadowVisible = shadowMeshObj ? shadowMeshObj.visible : false;
    const prevShadowOpacity = shadowMatObj ? shadowMatObj.opacity : 0.3;
    const prevSecGizmoVisible = secGizmoObj ? secGizmoObj.visible : false;
    const prevSecPrimaryHelperVisible = secPrimaryHelper ? secPrimaryHelper.visible : false;
    const prevSecSecondaryHelperVisible = secSecondaryHelper ? secSecondaryHelper.visible : false;
    const prevRvDiscVisible = rvFloorDisc ? rvFloorDisc.visible : false;
    const prevRvReflectorVisible = rvReflector ? rvReflector.visible : false;

    let dataUrl = '';

    try {
      // 2. Clear camera.view offset so renders are perfectly centered
      if (typeof cameraObj.clearViewOffset === 'function') {
        cameraObj.clearViewOffset();
      } else if (cameraObj.view) {
        cameraObj.view.enabled = false;
      }

      // 3. Hide viewport helpers, gizmos, and RealView floor on Transparent/White
      if (gridObj) gridObj.visible = false;
      if (snapIndObj) snapIndObj.visible = false;
      if (hoverEdgeObj) hoverEdgeObj.visible = false;
      if (secGizmoObj) secGizmoObj.visible = false;
      if (secPrimaryHelper) secPrimaryHelper.visible = false;
      if (secSecondaryHelper) secSecondaryHelper.visible = false;
      if (measureGrpObj) {
        measureGrpObj.visible = exportTbMode === 'none' || exportTbMode === 'studio' || exportTbMode === 'clean' ? false : includeDims;
      }

      const effectiveBackdrop =
        effectiveFormatMeta.ext === 'jpg' && exportMode === 'transparent'
          ? 'dark'
          : exportMode;

      if (effectiveBackdrop === 'transparent' || effectiveBackdrop === 'white') {
        if (rvFloorDisc) rvFloorDisc.visible = false;
        if (rvReflector) rvReflector.visible = false;
      }

      if (shadowMeshObj && shadowMatObj) {
        if (!includeShadow || effectiveBackdrop === 'transparent') {
          shadowMeshObj.visible = false;
        } else {
          shadowMeshObj.visible = true;
          shadowMatObj.opacity = effectiveBackdrop === 'white' ? 0.24 : 0.5;
        }
      }

      if (effectiveBackdrop === 'transparent' || effectiveBackdrop === 'blueprint') {
        sceneObj.background = null;
        rendererObj.setClearColor?.(0x000000, 0);
      } else if (effectiveBackdrop === 'white') {
        sceneObj.background = new THREE.Color(0xffffff);
        rendererObj.setClearColor?.(0xffffff, 1);
      } else {
        sceneObj.background = new THREE.Color(0x111317);
        rendererObj.setClearColor?.(0x111317, 1);
      }

      // 4. Create 2D composite canvas
      const compCanvas =
        typeof opts.createCanvas === 'function' ? opts.createCanvas(targetW, targetH) : document.createElement('canvas');
      compCanvas.width = targetW;
      compCanvas.height = targetH;
      const ctx = compCanvas.getContext('2d');

      if (effectiveBackdrop === 'blueprint') {
        drawBlueprintGridBackdrop(ctx, targetW, targetH);
      }

      // 5. Render 4-View Contact Sheet or Single Supersampled View
      if (use4View) {
        renderFourViewContactSheetToCanvas(ctx, targetW, targetH, sceneObj, cameraObj, rendererObj, controlsObj, effectiveBackdrop);
      } else {
        rendererObj.setPixelRatio?.(1);
        rendererObj.setSize?.(targetW, targetH, false);

        const targetAspect = targetW / targetH;
        if (cameraObj.isOrthographicCamera && cameraObj.userData?.baseHalfH) {
          const halfH = cameraObj.userData.baseHalfH;
          cameraObj.left = -halfH * targetAspect;
          cameraObj.right = halfH * targetAspect;
          cameraObj.top = halfH;
          cameraObj.bottom = -halfH;
        } else {
          cameraObj.aspect = targetAspect;
        }
        cameraObj.updateProjectionMatrix?.();

        if (includeDims && typeof deps.updateScreenSpaceAnnotations === 'function') {
          deps.updateScreenSpaceAnnotations();
        }

        rendererObj.render(sceneObj, cameraObj);
        ctx.drawImage(rendererObj.domElement, 0, 0, targetW, targetH);
      }

      // 6. Composite Engineering Title Block / Review Overlays
      if (exportTbMode !== 'none' && exportTbMode !== 'clean' && exportTbMode !== 'studio') {
        drawEngineeringTitleBlock(
          ctx,
          targetW,
          targetH,
          effectiveBackdrop,
          Object.assign({}, opts, {
            titleBlockMode: exportTbMode,
            camera: cameraObj,
            controls: controlsObj
          })
        );
      }

      dataUrl =
        effectiveFormatMeta.quality !== undefined
          ? compCanvas.toDataURL(effectiveFormatMeta.mime, effectiveFormatMeta.quality)
          : compCanvas.toDataURL(effectiveFormatMeta.mime);

      // 7. Dispatch cleanly to WebView2 IPC (no navigator.clipboard.write race!) or browser fallback
      const rawFileName = store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
      const baseName = sanitizeFilename(String(rawFileName).replace(/\.[^/.]+$/, ''), 'CAD_Model');
      const dateStr = new Date().toISOString().slice(0, 10);
      const modeTag =
        exportTbMode === 'none' || exportTbMode === 'studio' || exportTbMode === 'clean'
          ? 'studio'
          : exportTbMode === 'review'
            ? 'review'
            : 'iso7200';
      const defaultName = `${baseName}_${modeTag}_${targetW}x${targetH}_${dateStr}.${effectiveFormatMeta.ext}`;

      if (destination === 'clipboard') {
        const sent = postHost({
          type: 'COPY_SNAPSHOT_CLIPBOARD',
          action: 'COPY_SNAPSHOT_CLIPBOARD',
          format: effectiveFormatMeta.ext,
          data: dataUrl
        });
        if (sent === true) {
          toast(`Copying ${targetW}×${targetH} ${modeTag.toUpperCase()} render to Clipboard...`);
          if (copyLabel) {
            copyLabel.textContent = 'Copied!';
            setTimeout(() => {
              if (copyLabel) copyLabel.textContent = origCopyText;
            }, 1800);
          }
        } else if (
          typeof compCanvas.toBlob === 'function' &&
          typeof navigator !== 'undefined' &&
          navigator.clipboard &&
          typeof navigator.clipboard.write === 'function' &&
          typeof ClipboardItem !== 'undefined'
        ) {
          const copiedBrowser = await new Promise((resolve) => {
            try {
              compCanvas.toBlob((/** @type {Blob | null} */ blob) => {
                if (!blob) {
                  resolve(false);
                  return;
                }
                navigator.clipboard
                  .write([new ClipboardItem({ [effectiveFormatMeta.mime]: blob })])
                  .then(() => resolve(true))
                  .catch(() => resolve(false));
              }, effectiveFormatMeta.mime);
            } catch (_) {
              resolve(false);
            }
          });
          if (copiedBrowser) {
            toast(`Copied ${targetW}×${targetH} ${modeTag.toUpperCase()} render to Clipboard`);
            if (copyLabel) {
              copyLabel.textContent = 'Copied!';
              setTimeout(() => {
                if (copyLabel) copyLabel.textContent = origCopyText;
              }, 1800);
            }
          } else {
            toast('Clipboard image copy failed in this browser.', 'error');
          }
        } else {
          toast('Clipboard image copy is unavailable in this browser.', 'warning');
        }
      } else if (destination !== 'test' && destination !== 'memory') {
        /** @type {Record<string, any>} */
        const savePayload = {
          type: 'SAVE_SNAPSHOT',
          action: 'SAVE_SNAPSHOT',
          format: effectiveFormatMeta.ext,
          data: dataUrl,
          defaultName
        };
        if (targetPath) {
          savePayload.targetPath = targetPath;
        }
        const sent = postHost(savePayload);
        if (sent === true) {
          toast('Opening Save dialog...');
        } else if (typeof document !== 'undefined') {
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = defaultName;
          document.body?.appendChild(a);
          a.click();
          document.body?.removeChild(a);
          toast('Saved: ' + defaultName);
        }
      }

      return dataUrl;
    } catch (err) {
      toast(`Capture export failed: ${err && err.message ? err.message : err}`, 'error');
      throw err;
    } finally {
      // 8. Guaranteed 100% state restoration even if rendering throws
      sceneObj.background = prevBg;
      rendererObj.setClearColor?.(prevClearColor, prevClearAlpha);
      if (gridObj) gridObj.visible = prevGridVisible;
      if (snapIndObj) snapIndObj.visible = prevSnapVisible;
      if (hoverEdgeObj) hoverEdgeObj.visible = prevHoverVisible;
      if (secGizmoObj) secGizmoObj.visible = prevSecGizmoVisible;
      if (secPrimaryHelper) secPrimaryHelper.visible = prevSecPrimaryHelperVisible;
      if (secSecondaryHelper) secSecondaryHelper.visible = prevSecSecondaryHelperVisible;
      if (rvFloorDisc) rvFloorDisc.visible = prevRvDiscVisible;
      if (rvReflector) rvReflector.visible = prevRvReflectorVisible;
      if (measureGrpObj) measureGrpObj.visible = prevMeasureVisible;
      if (shadowMeshObj && shadowMatObj) {
        shadowMeshObj.visible = prevShadowVisible;
        shadowMatObj.opacity = prevShadowOpacity;
      }

      if (prevCamPos && cameraObj.position?.copy) cameraObj.position.copy(prevCamPos);
      if (prevCamQuat && cameraObj.quaternion?.copy) cameraObj.quaternion.copy(prevCamQuat);
      if (prevCamUp && cameraObj.up?.copy) cameraObj.up.copy(prevCamUp);
      if (prevTarget && controlsObj?.target?.copy) {
        controlsObj.target.copy(prevTarget);
        controlsObj.update?.();
      }

      cameraObj.aspect = prevCamAspect;
      if (cameraObj.isOrthographicCamera) {
        cameraObj.left = prevCamLeft;
        cameraObj.right = prevCamRight;
        cameraObj.top = prevCamTop;
        cameraObj.bottom = prevCamBottom;
        cameraObj.zoom = prevCamZoom;
      }

      // Restore camera.view (setViewOffset)
      if (prevCamView && prevCamView.enabled && typeof cameraObj.setViewOffset === 'function') {
        cameraObj.setViewOffset(
          prevCamView.fullWidth,
          prevCamView.fullHeight,
          prevCamView.offsetX,
          prevCamView.offsetY,
          prevCamView.width,
          prevCamView.height
        );
      } else if (typeof cameraObj.clearViewOffset === 'function') {
        cameraObj.clearViewOffset();
      }

      cameraObj.updateProjectionMatrix?.();
      rendererObj.setPixelRatio?.(prevPixelRatio);
      rendererObj.setSize?.(origW, origH);
      deps.updateScreenSpaceAnnotations?.();
      try {
        rendererObj.render(sceneObj, cameraObj);
      } catch (_) {
        // preserve original error
      }
      if (copyLabel && copyLabel.textContent === 'Rendering...') {
        copyLabel.textContent = origCopyText;
      }
    }
  }

  async function quickCopyStudioRender() {
    try {
      return await executeEngineeringExport('clipboard', '', {
        titleBlockMode: 'none',
        scale: 2,
        fourView: false
      });
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[CaptureStudio] Quick copy failed:', err);
      }
      return '';
    }
  }

  function autoFrameModel(paddingFraction = 0.15) {
    const grp = deps.getModelGroup?.() || store.get('modelGroup') || null;
    const cam = deps.getCamera?.() || store.get('camera') || null;
    const ctrls = deps.getControls?.() || store.get('controls') || null;
    if (!grp || !cam) return false;

    const box = new THREE.Box3().setFromObject(grp);
    if (box.isEmpty()) return false;

    const paddingMultiplier = 1 / Math.max(0.2, 1 - Math.max(0, Math.min(0.45, Number(paddingFraction) || 0.15)));
    const center = box.getCenter(new THREE.Vector3());
    const sphere = new THREE.Sphere();
    box.getBoundingSphere(sphere);
    const radius = Math.max(sphere.radius, 1.0);

    const dims = computeTargetDimensions(undefined, undefined, snapExportScale, snapAspectRatio);
    const aspect = Math.max(0.1, dims.aspectRatio || 1.0);
    const fov = cam.fov && cam.fov > 0 ? cam.fov : 45;
    const vFovRad = (fov * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
    const safeDistance = Math.max(radius / Math.sin(vFovRad / 2), radius / Math.sin(hFovRad / 2), 10) * paddingMultiplier;

    const currentTarget = ctrls?.target ? ctrls.target.clone() : center;
    const viewDir = cam.position.clone().sub(currentTarget);
    if (viewDir.lengthSq() < 1e-5) viewDir.set(1, 0.85, 1);
    viewDir.normalize();

    cam.position.copy(center).add(viewDir.multiplyScalar(safeDistance));
    cam.lookAt(center);
    if (cam.isOrthographicCamera) {
      const vpAspect = typeof window !== 'undefined' && window.innerWidth && window.innerHeight ? window.innerWidth / window.innerHeight : aspect;
      const halfH = safeDistance * Math.tan(vFovRad / 2);
      const halfW = halfH * vpAspect;
      cam.left = -halfW;
      cam.right = halfW;
      cam.top = halfH;
      cam.bottom = -halfH;
      cam.zoom = 1.0;
      cam.userData = Object.assign({}, cam.userData, { baseHalfH: halfH, baseDistance: safeDistance });
    }
    cam.updateProjectionMatrix?.();
    if (ctrls) {
      ctrls.target.copy(center);
      ctrls.update?.();
    }
    toast('Auto-Framed model with 15% studio margin');
    return true;
  }

  function updateViewfinderOverlay() {
    if (typeof document === 'undefined') return;
    const dims = computeTargetDimensions(undefined, undefined, snapExportScale, snapAspectRatio);
    const resStr = `${dims.targetW} × ${dims.targetH} px`;

    const resPill = document.getElementById('snap-live-res-readout');
    if (resPill) resPill.textContent = resStr;
    const frameReadout = document.getElementById('capture-frame-readout');
    if (frameReadout) frameReadout.textContent = `${resStr} • ${dims.aspectLabel.toUpperCase()}`;

    const safeFrame = document.getElementById('capture-safe-frame');
    if (!safeFrame) return;
    const ratio = (/** @type {Record<string, number | null>} */ (ASPECT_RATIOS))[snapAspectRatio];
    if (!ratio) {
      safeFrame.style.width = '100%';
      safeFrame.style.height = '100%';
    } else {
      const availW = Math.max(200, ((typeof window !== 'undefined' && window.innerWidth) || 1024) - (isSnapshotActive ? 410 : 48));
      const availH = Math.max(200, ((typeof window !== 'undefined' && window.innerHeight) || 768) - 120);
      let boxW = availW;
      let boxH = Math.round(boxW / ratio);
      if (boxH > availH) {
        boxH = availH;
        boxW = Math.round(boxH * ratio);
      }
      safeFrame.style.width = `${boxW}px`;
      safeFrame.style.height = `${boxH}px`;
    }
  }

  /** @param {boolean} isOpen */
  function onCaptureStudioVisibilityChanged(isOpen) {
    isSnapshotActive = Boolean(isOpen);
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('capture-viewfinder-overlay');
    if (overlay) {
      overlay.style.display = isSnapshotActive ? 'flex' : 'none';
      overlay.setAttribute('aria-hidden', isSnapshotActive ? 'false' : 'true');
    }
    if (isSnapshotActive) updateViewfinderOverlay();
  }

  function updateSnapshotUIFromState() {
    if (typeof document === 'undefined') return;
    document.querySelectorAll?.('.snap-mode-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-mode') === snapExportMode));
    document.querySelectorAll?.('.snap-res-btn').forEach((b) => b.classList.toggle('active', parseInt(b.getAttribute('data-scale') || '2', 10) === snapExportScale));
    document.querySelectorAll?.('.snap-tb-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tb') === snapTitleBlockMode));
    document.querySelectorAll?.('.snap-aspect-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-aspect') === snapAspectRatio));
    document.querySelectorAll?.('.snap-format-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-format') === snapExportFormat));

    const setChk = (/** @type {string} */ id, /** @type {boolean} */ val) => {
      const el = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
      if (el) el.checked = val;
    };
    setChk('snap-opt-qr', snapExportIncludeQR);
    setChk('snap-opt-mat', snapExportIncludeMat);
    setChk('snap-opt-shadow', snapExportIncludeShadow);
    setChk('snap-opt-dims', snapExportIncludeDims);
    setChk('snap-opt-scalebar', snapExportIncludeScaleBar);
    setChk('snap-opt-4view', snapExport4View);

    const isSpecSheet = snapTitleBlockMode === 'full' || snapTitleBlockMode === 'spec_sheet';
    const isReview = snapTitleBlockMode === 'review';
    const setDisp = (/** @type {string} */ id, /** @type {boolean} */ show) => {
      const el = document.getElementById(id);
      if (el) el.style.display = show ? 'flex' : 'none';
    };
    setDisp('row-opt-qr', isSpecSheet);
    setDisp('row-opt-4view', isSpecSheet);
    setDisp('row-opt-mat', isSpecSheet);
    setDisp('row-opt-scalebar', isReview || isSpecSheet);
    setDisp('snap-review-callout-container', isReview || isSpecSheet);
    setDisp('snap-qr-custom-container', snapTitleBlockMode === 'badge' || (isSpecSheet && snapExportIncludeQR));

    updateViewfinderOverlay();
  }

  function init() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const sMode = localStorage.getItem('stepviewer_snap_mode');
        if (sMode) snapExportMode = sMode;
        const sScale = localStorage.getItem('stepviewer_snap_scale');
        if (sScale) snapExportScale = parseInt(sScale, 10) || 2;
        const sTb = localStorage.getItem('stepviewer_snap_tb');
        if (sTb) snapTitleBlockMode = sTb;
        const sAsp = localStorage.getItem('stepviewer_snap_aspect');
        if (sAsp && Object.prototype.hasOwnProperty.call(ASPECT_RATIOS, sAsp)) snapAspectRatio = sAsp;
        const sFmt = localStorage.getItem('stepviewer_snap_format');
        if (sFmt && Object.prototype.hasOwnProperty.call(FORMAT_MIME_MAP, sFmt)) snapExportFormat = sFmt;
      }
    } catch (_) {
      // ignore storage errors
    }
    updateSnapshotUIFromState();
  }

  function setupListeners() {
    if (typeof document === 'undefined' || listenersBound) return;
    listenersBound = true;
    const saveLocal = (/** @type {string} */ k, /** @type {any} */ v) => {
      try {
        localStorage?.setItem(k, String(v));
      } catch (_) {
        // ignore storage errors
      }
    };

    document.querySelectorAll?.('.snap-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode');
        if (mode) {
          snapExportMode = mode;
          saveLocal('stepviewer_snap_mode', mode);
          updateSnapshotUIFromState();
        }
      });
    });
    document.querySelectorAll?.('.snap-res-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sc = parseInt(btn.getAttribute('data-scale') || '2', 10);
        if (sc) {
          snapExportScale = sc;
          saveLocal('stepviewer_snap_scale', sc);
          updateSnapshotUIFromState();
        }
      });
    });
    document.querySelectorAll?.('.snap-aspect-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const asp = btn.getAttribute('data-aspect');
        if (asp && Object.prototype.hasOwnProperty.call(ASPECT_RATIOS, asp)) {
          snapAspectRatio = asp;
          saveLocal('stepviewer_snap_aspect', asp);
          updateSnapshotUIFromState();
        }
      });
    });
    document.querySelectorAll?.('.snap-format-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.getAttribute('data-format');
        if (fmt && Object.prototype.hasOwnProperty.call(FORMAT_MIME_MAP, fmt)) {
          snapExportFormat = fmt;
          saveLocal('stepviewer_snap_format', fmt);
          updateSnapshotUIFromState();
        }
      });
    });
    document.querySelectorAll?.('.snap-angle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const angle = btn.getAttribute('data-angle');
        if (angle) document.getElementById('btn-view-' + angle)?.click();
        document.querySelectorAll('.snap-angle-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });
    document.querySelectorAll?.('.snap-tb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tb = btn.getAttribute('data-tb');
        if (tb) {
          snapTitleBlockMode = tb;
          saveLocal('stepviewer_snap_tb', tb);
          updateSnapshotUIFromState();
        }
      });
    });

    document.getElementById('snap-btn-autoframe')?.addEventListener('click', () => autoFrameModel(0.15));
    document.getElementById('btn-snap-autoframe')?.addEventListener('click', () => autoFrameModel(0.15));
    document.getElementById('snap-opt-qr')?.addEventListener('change', (e) => {
      snapExportIncludeQR = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_qr', snapExportIncludeQR);
      updateSnapshotUIFromState();
    });
    document.getElementById('snap-opt-mat')?.addEventListener('change', (e) => {
      snapExportIncludeMat = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_mat', snapExportIncludeMat);
    });
    document.getElementById('snap-opt-shadow')?.addEventListener('change', (e) => {
      snapExportIncludeShadow = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_shadow', snapExportIncludeShadow);
    });
    document.getElementById('snap-opt-dims')?.addEventListener('change', (e) => {
      snapExportIncludeDims = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_dims', snapExportIncludeDims);
    });
    document.getElementById('snap-opt-scalebar')?.addEventListener('change', (e) => {
      snapExportIncludeScaleBar = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_scalebar', snapExportIncludeScaleBar);
    });
    document.getElementById('snap-opt-4view')?.addEventListener('change', (e) => {
      snapExport4View = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_4view', snapExport4View);
    });
    document.getElementById('snap-review-callout')?.addEventListener('input', (e) => {
      snapReviewCalloutText = /** @type {HTMLInputElement} */ (e.target).value;
    });
    document.getElementById('snap-qr-note')?.addEventListener('input', (e) => {
      snapQrNoteText = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_note', snapQrNoteText);
    });
    const runSafeExport = async (/** @type {'clipboard'|'file'|'test'|'memory'} */ dest, tp = '', ov = null) => {
      try {
        return await executeEngineeringExport(dest, tp, ov);
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[CaptureStudio] Export failed:', err);
        }
        return '';
      }
    };
    document.getElementById('snap-btn-copy')?.addEventListener('click', () => runSafeExport('clipboard'));
    document.getElementById('btn-snap-copy')?.addEventListener('click', () => runSafeExport('clipboard'));
    document.getElementById('snap-btn-save')?.addEventListener('click', () => runSafeExport('file'));
    document.getElementById('btn-snap-save')?.addEventListener('click', () => runSafeExport('file'));
    document.getElementById('btn-snap-contact-sheet')?.addEventListener('click', () =>
      runSafeExport('file', '', { titleBlockMode: 'full', fourView: true })
    );
    document.getElementById('btn-snap-svg')?.addEventListener('click', () => {
      document.getElementById('btn-blueprint-svg')?.click();
    });

    init();
  }

  return {
    init,
    setupListeners,
    executeEngineeringExport,
    quickCopyStudioRender,
    drawEngineeringTitleBlock,
    drawDynamicScaleBar,
    drawReviewCalloutBanner,
    formatBoundingEnvelope,
    computeAssemblyMassAndMaterial,
    resolveCadFormatStandard,
    computeTargetDimensions,
    computeScaleBarSpec,
    autoFrameModel,
    updateViewfinderOverlay,
    onCaptureStudioVisibilityChanged,
    getState: () => ({
      isSnapshotActive,
      snapExportMode,
      snapExportScale,
      snapTitleBlockMode,
      snapAspectRatio,
      snapExportFormat,
      snapExportIncludeQR,
      snapExportIncludeMat,
      snapExportIncludeShadow,
      snapExportIncludeDims,
      snapExportIncludeScaleBar,
      snapExport4View
    }),
    setState: (/** @type {Record<string, any>} */ partial) => {
      if (!partial || typeof partial !== 'object') return;
      if (partial.snapExportMode !== undefined) snapExportMode = partial.snapExportMode;
      if (partial.snapExportScale !== undefined) snapExportScale = partial.snapExportScale;
      if (partial.snapTitleBlockMode !== undefined) snapTitleBlockMode = partial.snapTitleBlockMode;
      if (partial.snapAspectRatio !== undefined) snapAspectRatio = partial.snapAspectRatio;
      if (partial.snapExportFormat !== undefined) snapExportFormat = partial.snapExportFormat;
      if (partial.snapExportIncludeQR !== undefined) snapExportIncludeQR = Boolean(partial.snapExportIncludeQR);
      if (partial.snapExportIncludeMat !== undefined) snapExportIncludeMat = Boolean(partial.snapExportIncludeMat);
      if (partial.snapExportIncludeShadow !== undefined) snapExportIncludeShadow = Boolean(partial.snapExportIncludeShadow);
      if (partial.snapExportIncludeDims !== undefined) snapExportIncludeDims = Boolean(partial.snapExportIncludeDims);
      if (partial.snapExportIncludeScaleBar !== undefined) snapExportIncludeScaleBar = Boolean(partial.snapExportIncludeScaleBar);
      if (partial.snapExport4View !== undefined) snapExport4View = Boolean(partial.snapExport4View);
      updateSnapshotUIFromState();
    }
  };
}
