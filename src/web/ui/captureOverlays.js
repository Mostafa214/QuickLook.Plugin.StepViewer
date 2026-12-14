/**
 * QuickLook CAD Studio v4.5 - Capture Studio Overlays, Themes & ISO 7200 Branding Engine (ES module)
 *
 * Powers both Capture Studio Pro (T07) and 2D Blueprint exports with calibrated
 * Light Paper / Industrial Dark contrast, offline ISO 18004 QR passport cells,
 * aspect-preserved company logos, and optional client watermarks.
 */

import {
  cadStore,
  convertFromMm,
  formatDensity,
  formatMass,
  getUnitMeta
} from '../core/cadStore.js';
import { buildPartPassportPayload, drawQrToCanvas } from '../core/qrEncoder.js';

const LIGHT_BACKDROP_MODES = new Set(['white', 'sw_studio_light', 'white_cyclorama']);
const DARK_BACKDROP_MODES = new Set([
  'dark',
  'industrial_dark',
  'showroom',
  'warm_workshop',
  'blueprint',
  'transparent'
]);

/**
 * Resolve high-contrast overlay ink and surface palette for the active backdrop or RealView preset.
 * @param {string} [backdropMode]
 * @param {boolean} [realViewPresetIsLight=false]
 */
export function resolveOverlayTheme(backdropMode, realViewPresetIsLight = false) {
  const mode = String(backdropMode || '').trim().toLowerCase();
  let isLight = Boolean(realViewPresetIsLight);
  if (LIGHT_BACKDROP_MODES.has(mode)) {
    isLight = true;
  } else if (DARK_BACKDROP_MODES.has(mode)) {
    isLight = false;
  }

  return Object.freeze({
    isLight,
    mode: mode || (isLight ? 'white' : 'dark'),
    panelBg: isLight ? '#F8FAFC' : '#15181E',
    panelTranslucent: isLight ? 'rgba(248, 250, 252, 0.94)' : 'rgba(21, 24, 30, 0.92)',
    headerBg: isLight ? '#F1F5F9' : '#1C2028',
    border: isLight ? '#94A3B8' : '#323846',
    frameBorder: isLight ? '#CBD5E1' : '#262B35',
    textPrimary: isLight ? '#0F172A' : '#F8FAFC',
    textSecondary: isLight ? '#1E293B' : '#E2E8F0',
    textMuted: isLight ? '#475569' : '#94A3B8',
    labelText: isLight ? '#64748B' : '#94A3B8',
    accent: '#EA580C',
    qrFg: '#0F172A',
    qrBg: '#FFFFFF',
    qrBorder: isLight ? '#CBD5E1' : '#323846',
    scaleTrackAlt: isLight ? '#E2E8F0' : '#323846',
    watermarkRgba: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(248, 250, 252, 0.08)'
  });
}

/**
 * Normalize either a theme object or backdrop mode string into an overlay theme object.
 * @param {ReturnType<typeof resolveOverlayTheme> | string | null | undefined} themeOrMode
 * @param {any} [opts]
 */
function ensureOverlayTheme(themeOrMode, opts) {
  if (themeOrMode && typeof themeOrMode === 'object' && typeof themeOrMode.isLight === 'boolean') {
    return themeOrMode;
  }
  const realViewPresetIsLight = Boolean(opts && opts.realViewPresetIsLight);
  return resolveOverlayTheme(typeof themeOrMode === 'string' ? themeOrMode : '', realViewPresetIsLight);
}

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
 * Sum total volume and mass across all visible bodies in canonical g/cm^3.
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
 * Calculate a calibrated real-world scale bar from camera frustum and active unit.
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
 * Draw studio backdrop onto a 2D composition canvas (blueprint grid, custom hex,
 * studio light cyclorama, or industrial dark studio with subtle radial vignette).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {string} mode
 * @param {string} [customColor]
 */
export function drawStudioBackdrop(ctx, w, h, mode, customColor = '') {
  if (!ctx) return { mode: String(mode || 'transparent'), painted: false };
  const targetW = Math.max(1, Math.round(Number(w) || 1920));
  const targetH = Math.max(1, Math.round(Number(h) || 1080));
  const normalizedMode = String(mode || 'transparent').trim().toLowerCase();

  if (normalizedMode === 'transparent') {
    if (typeof ctx.clearRect === 'function') {
      ctx.clearRect(0, 0, targetW, targetH);
    }
    return { mode: 'transparent', painted: false };
  }

  ctx.save();

  if (normalizedMode === 'blueprint') {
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
  } else if (customColor || normalizedMode === 'custom') {
    const baseColor = String(customColor || '#1A1E26').trim() || '#1A1E26';
    ctx.fillStyle = baseColor;
    ctx.fillRect(0, 0, targetW, targetH);
  } else if (LIGHT_BACKDROP_MODES.has(normalizedMode)) {
    const bgHex = normalizedMode === 'white' ? '#FFFFFF' : '#F8FAFC';
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, targetW, targetH);
  } else {
    const darkHex = normalizedMode === 'warm_workshop' ? '#1A1714' : '#111317';
    ctx.fillStyle = darkHex;
    ctx.fillRect(0, 0, targetW, targetH);
  }

  if (typeof ctx.createRadialGradient === 'function' && normalizedMode !== 'white') {
    const cx = targetW * 0.5;
    const cy = targetH * 0.44;
    const innerR = Math.min(targetW, targetH) * 0.2;
    const outerR = Math.hypot(targetW, targetH) * 0.6;
    const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, outerR);
    if (LIGHT_BACKDROP_MODES.has(normalizedMode)) {
      grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      grad.addColorStop(1, 'rgba(148, 163, 184, 0.16)');
    } else {
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.03)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0.28)');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, targetW, targetH);
  }

  ctx.restore();
  return { mode: normalizedMode, painted: true };
}

/**
 * Draw calibrated real-world scale bar with crisp tabular numerals.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {ReturnType<typeof resolveOverlayTheme> | string} themeOrMode
 * @param {any} [opts]
 */
export function drawDynamicScaleBar(ctx, w, h, themeOrMode, opts = {}) {
  if (!ctx) return null;
  const options = opts && typeof opts === 'object' ? opts : {};
  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const uiScale = Math.max(targetW / 1280, 1.0);
  const theme = ensureOverlayTheme(themeOrMode, options);
  const spec = computeScaleBarSpec(
    targetW,
    targetH,
    options.camera,
    options.controls,
    options.unit || cadStore.get('currentUnit')
  );

  const pad = Math.round(24 * uiScale);
  const barW = spec.pixelLength;
  const barH = Math.max(5, Math.round(6 * uiScale));
  const boxW = barW + Math.round(32 * uiScale);
  const boxH = Math.round(42 * uiScale);
  const x0 = pad;
  const y0 = targetH - boxH - pad;

  ctx.save();
  ctx.fillStyle = theme.panelTranslucent;
  ctx.fillRect(x0, y0, boxW, boxH);
  ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
  ctx.strokeStyle = theme.frameBorder;
  ctx.strokeRect(x0, y0, boxW, boxH);

  const bx = x0 + Math.round(16 * uiScale);
  const by = y0 + Math.round(26 * uiScale);
  ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillStyle = theme.textMuted;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('SCALE', bx, y0 + Math.round(8 * uiScale));
  ctx.fillStyle = theme.textPrimary;
  ctx.textAlign = 'right';
  ctx.fillText(spec.label, bx + barW, y0 + Math.round(8 * uiScale));

  const segCount = 4;
  const segW = barW / segCount;
  for (let i = 0; i < segCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? theme.accent : theme.scaleTrackAlt;
    ctx.fillRect(Math.round(bx + i * segW), by, Math.ceil(segW), barH);
  }
  ctx.strokeStyle = theme.textPrimary;
  ctx.strokeRect(bx, by, barW, barH);
  ctx.restore();
  return spec;
}

/**
 * Draw clean top-left engineering review callout banner.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {string} text
 * @param {ReturnType<typeof resolveOverlayTheme> | string} themeOrMode
 */
export function drawReviewCalloutBanner(ctx, w, h, text, themeOrMode) {
  if (!ctx) return false;
  const rawText = text !== undefined && text !== null ? String(text).trim() : '';
  if (!rawText) return false;

  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const uiScale = Math.max(targetW / 1280, 1.0);
  const theme = ensureOverlayTheme(themeOrMode);
  const pad = Math.round(24 * uiScale);
  const tagW = Math.round(74 * uiScale);
  const fontPx = Math.round(11 * uiScale);

  ctx.save();
  ctx.font = `600 ${fontPx}px "Inter", "Segoe UI", sans-serif`;
  const measuredW =
    typeof ctx.measureText === 'function' ? ctx.measureText(rawText).width : rawText.length * fontPx * 0.6;
  const boxW = Math.min(targetW - pad * 2, Math.round(tagW + measuredW + 32 * uiScale));
  const boxH = Math.round(32 * uiScale);

  ctx.fillStyle = theme.panelBg;
  ctx.fillRect(pad, pad, boxW, boxH);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(pad, pad, tagW, boxH);
  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
  ctx.strokeRect(pad, pad, boxW, boxH);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('REV NOTE', pad + Math.round(tagW / 2), pad + Math.round(boxH / 2));

  ctx.fillStyle = theme.textPrimary;
  ctx.font = `600 ${fontPx}px "Inter", "Segoe UI", sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillText(rawText, pad + tagW + Math.round(12 * uiScale), pad + Math.round(boxH / 2));
  ctx.restore();
  return true;
}

/**
 * Draw an optional low-opacity client watermark (`CONFIDENTIAL`, `FOR CLIENT REVIEW`,
 * `PRELIMINARY`, or custom text) either diagonally across the sheet or in the top-right corner.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {string | { enabled?: boolean, text?: string, style?: 'diagonal'|'corner', opacity?: number } | null | undefined} watermarkConfig
 * @param {ReturnType<typeof resolveOverlayTheme> | string} themeOrMode
 */
export function drawWatermarkOverlay(ctx, w, h, watermarkConfig, themeOrMode) {
  if (!ctx || !watermarkConfig) return false;
  const cfg =
    typeof watermarkConfig === 'string'
      ? { enabled: Boolean(watermarkConfig.trim()), text: watermarkConfig.trim(), style: 'diagonal', opacity: 0.08 }
      : watermarkConfig;

  if (cfg.enabled === false) return false;
  const text = String(cfg.text || '').trim();
  if (!text) return false;

  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const uiScale = Math.max(targetW / 1280, 1.0);
  const theme = ensureOverlayTheme(themeOrMode);
  const rawOpacity = Number(cfg.opacity);
  const opacity = isFinite(rawOpacity) && rawOpacity > 0 ? Math.min(0.25, Math.max(0.03, rawOpacity)) : 0.08;
  const fillRgba = theme.isLight ? `rgba(15, 23, 42, ${opacity})` : `rgba(248, 250, 252, ${opacity})`;
  const style = cfg.style === 'corner' ? 'corner' : 'diagonal';

  ctx.save();
  if (style === 'corner') {
    const pad = Math.round(24 * uiScale);
    const fontPx = Math.round(11 * uiScale);
    ctx.font = `700 ${fontPx}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = theme.isLight ? 'rgba(15, 23, 42, 0.34)' : 'rgba(248, 250, 252, 0.34)';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(text.toUpperCase(), targetW - pad, pad);
    ctx.restore();
    return true;
  }

  const fontPx = Math.round(34 * uiScale);
  ctx.font = `700 ${fontPx}px "Inter", "Segoe UI", sans-serif`;
  ctx.fillStyle = fillRgba;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const cols = [-0.3, 0.25];
  const rows = [-0.24, 0.24];
  const label = text.toUpperCase();

  ctx.translate(targetW * 0.5, targetH * 0.5);
  ctx.rotate((-28 * Math.PI) / 180);
  for (const ry of rows) {
    for (const cx of cols) {
      ctx.fillText(label, Math.round(cx * targetW), Math.round(ry * targetH));
    }
  }
  ctx.restore();
  return true;
}

/**
 * Draw compact bottom-right QR Part Passport corner card (usable in Studio Render or Review Shot).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {string} qrPayload
 * @param {ReturnType<typeof resolveOverlayTheme> | string} themeOrMode
 * @param {Record<string, any>} [meta]
 */
export function drawQrPassportCornerBadge(ctx, w, h, qrPayload, themeOrMode, meta = {}) {
  if (!ctx) return null;
  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const uiScale = Math.max(targetW / 1280, 1.0);
  const theme = ensureOverlayTheme(themeOrMode, meta);
  const m = meta && typeof meta === 'object' ? meta : {};

  const unitId = getUnitMeta(m.unit || cadStore.get('currentUnit') || 'mm').id;
  const rawName = String(m.partName || m.fileName || cadStore.get('currentLoadedModelName') || 'CAD_Model').trim();
  const cleanName = rawName.length > 24 ? rawName.slice(0, 22) + '..' : rawName;
  const physProps = m.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const dimStr = m.dimStr || (physProps?.bbox ? formatBoundingEnvelope(physProps.bbox, unitId) : '');
  const massInfo = m.massInfo || computeAssemblyMassAndMaterial(m.bodies, physProps, { unit: unitId });
  const dateStr = m.date || new Date().toISOString().slice(0, 10);

  const payload = buildPartPassportPayload({
    customText: qrPayload,
    partName: rawName,
    format: resolveCadFormatStandard(m.format),
    envelope: dimStr || 'N/A',
    mass: massInfo.massLabel,
    date: dateStr
  });

  const pad = Math.round(24 * uiScale);
  const innerPad = Math.round(10 * uiScale);
  const qrSize = Math.round(74 * uiScale);
  const textColW = Math.round(156 * uiScale);
  const cardW = innerPad * 3 + qrSize + textColW;
  const cardH = innerPad * 2 + qrSize + Math.round(14 * uiScale);
  const x0 = targetW - cardW - pad;
  const y0 = targetH - cardH - pad;

  ctx.save();
  ctx.fillStyle = theme.panelTranslucent;
  ctx.fillRect(x0, y0, cardW, cardH);
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
  ctx.strokeRect(x0, y0, cardW, cardH);

  ctx.fillStyle = theme.accent;
  ctx.fillRect(x0, y0, Math.max(2, Math.round(3 * uiScale)), cardH);

  const qrX = x0 + innerPad;
  const qrY = y0 + innerPad;
  drawQrToCanvas(ctx, payload, qrX, qrY, qrSize, {
    fgColor: theme.qrFg,
    bgColor: theme.qrBg,
    borderColor: theme.qrBorder,
    borderWidth: 1
  });

  ctx.font = `700 ${Math.round(7.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillStyle = theme.labelText;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('SCAN SPEC', qrX + Math.round(qrSize / 2), qrY + qrSize + Math.round(4 * uiScale));

  const tx = qrX + qrSize + innerPad;
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.accent;
  ctx.font = `700 ${Math.round(8 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText('PART PASSPORT', tx, qrY + Math.round(2 * uiScale));

  ctx.fillStyle = theme.textPrimary;
  ctx.font = `600 ${Math.round(10.5 * uiScale)}px "Inter", "Segoe UI", sans-serif`;
  ctx.fillText(cleanName, tx, qrY + Math.round(18 * uiScale));

  ctx.fillStyle = theme.textSecondary;
  ctx.font = `500 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  if (dimStr) {
    const shortDim = dimStr.length > 26 ? dimStr.slice(0, 24) + '..' : dimStr;
    ctx.fillText(shortDim, tx, qrY + Math.round(36 * uiScale));
  }
  ctx.fillStyle = theme.textMuted;
  ctx.fillText(`${massInfo.massLabel} | ${dateStr}`, tx, qrY + Math.round(54 * uiScale));
  ctx.restore();

  return { payload, cardRect: { x: x0, y: y0, w: cardW, h: cardH } };
}

/**
 * Draw an aspect-preserved image inside `(boxX, boxY, boxW, boxH)`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {any} img
 * @param {number} boxX
 * @param {number} boxY
 * @param {number} boxW
 * @param {number} boxH
 */
function drawAspectContainedLogo(ctx, img, boxX, boxY, boxW, boxH) {
  if (!img || typeof ctx.drawImage !== 'function') return false;
  const rawW = Number(img.naturalWidth || img.videoWidth || img.width || 0);
  const rawH = Number(img.naturalHeight || img.videoHeight || img.height || 0);
  if (!(rawW > 0 && rawH > 0)) return false;

  const scale = Math.min(boxW / rawW, boxH / rawH);
  const drawW = Math.max(1, Math.round(rawW * scale));
  const drawH = Math.max(1, Math.round(rawH * scale));
  const dx = Math.round(boxX + (boxW - drawW) * 0.5);
  const dy = Math.round(boxY + (boxH - drawH) * 0.5);
  ctx.drawImage(img, dx, dy, drawW, drawH);
  return true;
}

/**
 * Draw the upgraded ISO 7200 Spec Sheet / Review / Badge overlays on the composition canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {ReturnType<typeof resolveOverlayTheme> | string} themeOrMode
 * @param {Record<string, any>} [opts]
 */
export function drawEngineeringTitleBlock(ctx, w, h, themeOrMode, opts = {}) {
  if (!ctx) return null;
  const options = opts && typeof opts === 'object' ? opts : {};
  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const theme = ensureOverlayTheme(themeOrMode, options);
  const activeTbMode = String(options.titleBlockMode || 'full').trim().toLowerCase();

  const watermarkDrawn = drawWatermarkOverlay(ctx, targetW, targetH, options.watermark, theme);

  if (activeTbMode === 'none' || activeTbMode === 'clean' || activeTbMode === 'studio') {
    if (options.includeQR === true) {
      const badge = drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', theme, options);
      return { mode: activeTbMode, qrBadge: badge, watermarkDrawn };
    }
    return watermarkDrawn ? { mode: activeTbMode, watermarkDrawn } : null;
  }

  if (activeTbMode === 'badge') {
    const scaleSpec = options.includeScaleBar ? drawDynamicScaleBar(ctx, targetW, targetH, theme, options) : null;
    const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, options.calloutText || '', theme);
    const qrBadge = drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', theme, options);
    return { mode: 'badge', scaleBar: scaleSpec, drewCallout, qrBadge, watermarkDrawn };
  }

  if (activeTbMode === 'review') {
    const scaleSpec = options.includeScaleBar !== false ? drawDynamicScaleBar(ctx, targetW, targetH, theme, options) : null;
    const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, options.calloutText || '', theme);
    const qrBadge =
      options.includeQR === true
        ? drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', theme, options)
        : null;
    return { mode: 'review', scaleBar: scaleSpec, drewCallout, qrBadge, watermarkDrawn };
  }

  const uiScale = Math.max(targetW / 1280, 1.0);
  const unitId = getUnitMeta(options.unit || cadStore.get('currentUnit') || 'mm').id;
  const rawName = String(
    options.partName || options.fileName || cadStore.get('currentLoadedModelName') || 'CAD_Model'
  ).trim();
  const cleanName = rawName.length > 34 ? rawName.slice(0, 32) + '..' : rawName;
  const dateStr = String(options.date || new Date().toISOString().slice(0, 10)).trim();
  const revisionStr = String(options.revision || 'REV 4.5').trim();
  const companyName = String(options.companyName || '').trim();
  const drawnBy = String(options.drawnBy || options.engineer || '').trim();

  const physProps = options.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const dimStr =
    options.dimStr || (physProps && physProps.bbox ? formatBoundingEnvelope(physProps.bbox, unitId) : 'Bounding: -');
  const bodies = options.bodies || cadStore.get('modelBodies') || [];
  const massInfo = computeAssemblyMassAndMaterial(bodies, physProps, Object.assign({}, options, { unit: unitId }));
  const visibleCount = massInfo.visibleBodyCount || (bodies.length > 0 ? bodies.length : 1);
  const triNum = physProps && physProps.triangles ? Math.round(physProps.triangles).toLocaleString() : '0';
  const topologyStr = `${visibleCount} Solid${visibleCount > 1 ? 's' : ''} | ${triNum} Tri`;
  const formatStandard = resolveCadFormatStandard(options.format);
  const includeMat = options.includeMat !== undefined ? Boolean(options.includeMat) : true;
  const customNote = String(options.note !== undefined ? options.note : options.calloutText || '').trim();
  const includeQR = Boolean(options.includeQR);

  ctx.save();
  ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));

  const frameMargin = Math.round(16 * uiScale);
  const frameW = targetW - frameMargin * 2;
  const frameH = targetH - frameMargin * 2;
  ctx.strokeStyle = theme.frameBorder;
  ctx.strokeRect(frameMargin, frameMargin, frameW, frameH);

  if (options.includeScaleBar !== false) {
    drawDynamicScaleBar(ctx, targetW, targetH, theme, options);
  }
  if (customNote && !customNote.startsWith('http')) {
    drawReviewCalloutBanner(ctx, targetW, targetH, customNote, theme);
  }

  const headerH = Math.round(28 * uiScale);
  const rowH = Math.round(28 * uiScale);
  const tbH = headerH + rowH * 4;
  const mainGridW = Math.round(456 * uiScale);
  const qrCellW = includeQR ? tbH : 0;
  const totalTbW = Math.min(frameW, mainGridW + qrCellW);
  const actualMainW = totalTbW - qrCellW;

  const tbX = frameMargin + frameW - totalTbW;
  const tbY = frameMargin + frameH - tbH;

  ctx.fillStyle = theme.panelBg;
  ctx.fillRect(tbX, tbY, totalTbW, tbH);
  ctx.fillStyle = theme.headerBg;
  ctx.fillRect(tbX, tbY, actualMainW, headerH);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(tbX, tbY, Math.max(2, Math.round(3 * uiScale)), headerH);
  ctx.strokeStyle = theme.border;
  ctx.strokeRect(tbX, tbY, totalTbW, tbH);

  const r1Y = tbY + headerH;
  const r2Y = r1Y + rowH;
  const r3Y = r2Y + rowH;
  const r4Y = r3Y + rowH;
  const colSplitX = tbX + Math.round(actualMainW * 0.56);

  ctx.beginPath();
  ctx.moveTo(tbX, r1Y);
  ctx.lineTo(tbX + actualMainW, r1Y);
  ctx.moveTo(tbX, r2Y);
  ctx.lineTo(tbX + actualMainW, r2Y);
  ctx.moveTo(tbX, r3Y);
  ctx.lineTo(tbX + actualMainW, r3Y);
  ctx.moveTo(tbX, r4Y);
  ctx.lineTo(tbX + actualMainW, r4Y);
  ctx.moveTo(colSplitX, r1Y);
  ctx.lineTo(colSplitX, tbY + tbH);
  if (includeQR) {
    ctx.moveTo(tbX + actualMainW, tbY);
    ctx.lineTo(tbX + actualMainW, tbY + tbH);
  }
  ctx.stroke();

  let titleStartX = tbX + Math.round(10 * uiScale);
  let hasLogo = false;
  if (options.logoImage) {
    const logoBoxW = Math.round(26 * uiScale);
    const logoBoxH = Math.round(20 * uiScale);
    const logoX = tbX + Math.round(8 * uiScale);
    const logoY = tbY + Math.round((headerH - logoBoxH) * 0.5);
    hasLogo = drawAspectContainedLogo(ctx, options.logoImage, logoX, logoY, logoBoxW, logoBoxH);
    if (hasLogo) {
      titleStartX = logoX + logoBoxW + Math.round(8 * uiScale);
    }
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.accent;
  ctx.font = `700 ${Math.round(9 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  const headerTitle = companyName
    ? `${companyName.toUpperCase()} | ISO 7200 SPEC`
    : 'ISO 7200 TECHNICAL SPECIFICATION SHEET';
  ctx.fillText(headerTitle, titleStartX, tbY + Math.round(headerH / 2));

  ctx.textAlign = 'right';
  ctx.fillStyle = theme.labelText;
  ctx.font = `600 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText(`UNITS: ${unitId.toUpperCase()}`, tbX + actualMainW - Math.round(8 * uiScale), tbY + Math.round(headerH / 2));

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
    ctx.fillStyle = theme.labelText;
    ctx.font = `700 ${Math.round(7.2 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText(label, cellX + padX, cellY + Math.round(4 * uiScale));

    ctx.fillStyle = isAccentValue ? theme.accent : theme.textSecondary;
    ctx.font = `600 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    let valStr = String(value || '-');
    const maxChars = Math.max(12, Math.floor((cellW - padX * 2) / (6.0 * uiScale)));
    if (valStr.length > maxChars) valStr = valStr.slice(0, maxChars - 2) + '..';
    ctx.fillText(valStr, cellX + padX, cellY + Math.round(14 * uiScale));
  };

  const col1W = colSplitX - tbX;
  const col2W = tbX + actualMainW - colSplitX;
  drawCell(tbX, r1Y, col1W, 'PART / ASSEMBLY', cleanName, false);
  drawCell(colSplitX, r1Y, col2W, 'FORMAT STANDARD', formatStandard, false);
  drawCell(tbX, r2Y, col1W, `BOUNDING ENVELOPE (${unitId.toUpperCase()})`, dimStr, true);
  drawCell(colSplitX, r2Y, col2W, 'TOPOLOGY / SOLIDS', topologyStr, false);
  drawCell(
    tbX,
    r3Y,
    col1W,
    'TOTAL ASSEMBLY MASS & MATERIAL',
    includeMat ? massInfo.summaryLine : 'Mass omitted',
    false
  );
  drawCell(colSplitX, r3Y, col2W, 'COMPANY / ORGANIZATION', companyName || '-', false);
  drawCell(tbX, r4Y, col1W, 'ENGINEER / DRAWN BY', drawnBy || '-', false);
  drawCell(
    colSplitX,
    r4Y,
    col2W,
    'DATE / REVISION',
    customNote ? `${dateStr} | ${customNote}` : `${dateStr} | ${revisionStr}`,
    false
  );

  let qrPayload = '';
  if (includeQR) {
    qrPayload = buildPartPassportPayload({
      customText: options.qrText || '',
      partName: rawName,
      format: formatStandard,
      envelope: dimStr,
      mass: massInfo.massLabel,
      date: dateStr
    });
    const qrCellX = tbX + actualMainW;
    const qrPad = Math.round(10 * uiScale);
    const captionH = Math.round(14 * uiScale);
    const qrBox = Math.max(40, Math.min(qrCellW - qrPad * 2, tbH - qrPad * 2 - captionH));
    const qrX = Math.round(qrCellX + (qrCellW - qrBox) * 0.5);
    const qrY = Math.round(tbY + qrPad);

    drawQrToCanvas(ctx, qrPayload, qrX, qrY, qrBox, {
      fgColor: theme.qrFg,
      bgColor: theme.qrBg,
      borderColor: theme.qrBorder,
      borderWidth: 1
    });

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = theme.labelText;
    ctx.font = `700 ${Math.round(7.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText('SCAN SPEC', qrCellX + Math.round(qrCellW * 0.5), qrY + qrBox + Math.round(4 * uiScale));
  }

  ctx.restore();
  return {
    mode: 'spec_sheet',
    theme,
    partName: cleanName,
    companyName,
    drawnBy,
    revision: revisionStr,
    dimStr,
    topologyStr,
    formatStandard,
    massInfo,
    hasQR: includeQR,
    qrPayload,
    hasLogo,
    watermarkDrawn
  };
}
