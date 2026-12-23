/**
 * QuickLook CAD Studio v4.5.1 - Capture Studio Overlays, Themes & ISO 7200 Sheet Engine (ES module)
 *
 * Powers Capture Studio Pro (4-View Sheets, Hero PNGs, Shot Pack, 360 Turntable Video)
 * with mathematically guaranteed zero-overlap ISO 7200 / ISO 5457 / ISO 128-30 / ASME Y14.3
 * layouts, calibrated Dark Studio & Light Paper themes, offline ISO 18004 QR passport cells,
 * contrast-backed logos, and untruncated tabular metrology.
 */

import {
  cadStore,
  convertFromMm,
  formatDensity,
  formatMass,
  getUnitMeta
} from '../core/cadStore.js';
import { buildPartPassportPayload, drawQrToCanvas } from '../core/qrEncoder.js';

const LIGHT_BACKDROP_MODES = new Set(['white', 'sw_studio_light', 'white_cyclorama', 'light_paper']);
const DARK_BACKDROP_MODES = new Set([
  'dark',
  'industrial_dark',
  'dark_studio',
  'showroom',
  'warm_workshop',
  'blueprint',
  'transparent'
]);

export const SHEET_LAYOUT_STYLES = Object.freeze({
  architectural_strip: 'architectural_strip',
  floating_card: 'floating_card',
  clean_studio: 'clean_studio'
});

export const HUD_SCALE_TIERS = Object.freeze({
  compact: 0.86,
  standard: 1.0,
  presentation: 1.18
});

export const SHEET_THEMES_CAPTURE = Object.freeze({
  match: 'match',
  dark_studio: 'dark_studio',
  light_paper: 'light_paper'
});

export const PROJECTION_STANDARDS = Object.freeze({
  iso: Object.freeze({
    id: 'iso',
    code: 'E',
    shortTag: 'ISO-E',
    label: 'ISO-E (1st Angle)',
    standard: 'ISO 128-30'
  }),
  asme: Object.freeze({
    id: 'asme',
    code: 'A',
    shortTag: 'ASME-A',
    label: 'ASME-A (3rd Angle)',
    standard: 'ASME Y14.3'
  })
});

/**
 * @typedef {Object} OverlayTheme
 * @property {boolean} isLight
 * @property {string} mode
 * @property {string} [sheetTheme]
 * @property {string} bg
 * @property {string} panelBg
 * @property {string} panelTranslucent
 * @property {string} headerBg
 * @property {string} border
 * @property {string} frameBorder
 * @property {string} gridLine
 * @property {string} textPrimary
 * @property {string} textSecondary
 * @property {string} textMuted
 * @property {string} labelText
 * @property {string} accent
 * @property {string} qrFg
 * @property {string} qrBg
 * @property {string} qrBorder
 * @property {string | null} [logoBackingBg]
 * @property {string} scaleTrackAlt
 * @property {string} watermarkRgba
 */

/**
 * Resolve high-contrast overlay ink and surface palette for the active backdrop or RealView preset.
 * @param {string} [backdropMode]
 * @param {boolean} [realViewPresetIsLight=false]
 * @returns {OverlayTheme}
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
    bg: isLight ? '#FFFFFF' : '#0E1117',
    panelBg: isLight ? '#F8FAFC' : '#15181E',
    panelTranslucent: isLight ? 'rgba(248, 250, 252, 0.94)' : 'rgba(21, 24, 30, 0.92)',
    headerBg: isLight ? '#F1F5F9' : '#1C2028',
    border: isLight ? '#94A3B8' : '#323846',
    frameBorder: isLight ? '#CBD5E1' : '#262B35',
    gridLine: isLight ? '#CBD5E1' : '#232934',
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
 * Resolve presentation sheet theme (`match`, `dark_studio`, or `light_paper`) with boosted legibility.
 * @param {OverlayTheme | string | null | undefined} modeOrTheme
 * @param {string} [sheetThemeOverride='match']
 * @param {boolean} [realViewPresetIsLight=false]
 * @returns {OverlayTheme}
 */
export function resolveCaptureSheetTheme(modeOrTheme, sheetThemeOverride = 'match', realViewPresetIsLight = false) {
  const override = String(sheetThemeOverride || 'match').trim().toLowerCase();

  if (override === 'light_paper') {
    return Object.freeze({
      isLight: true,
      sheetTheme: 'light_paper',
      mode: 'light_paper',
      bg: '#FFFFFF',
      panelBg: '#F8FAFC',
      panelTranslucent: 'rgba(248, 250, 252, 0.96)',
      headerBg: '#F1F5F9',
      border: '#334155',
      frameBorder: '#334155',
      gridLine: '#CBD5E1',
      textPrimary: '#0F172A',
      textSecondary: '#1E293B',
      textMuted: '#475569',
      labelText: '#475569',
      accent: '#EA580C',
      qrFg: '#0F172A',
      qrBg: '#FFFFFF',
      qrBorder: '#334155',
      logoBackingBg: null,
      scaleTrackAlt: '#E2E8F0',
      watermarkRgba: 'rgba(15, 23, 42, 0.08)'
    });
  }

  if (override === 'dark_studio') {
    return Object.freeze({
      isLight: false,
      sheetTheme: 'dark_studio',
      mode: 'dark_studio',
      bg: '#0E1117',
      panelBg: '#141820',
      panelTranslucent: 'rgba(20, 24, 32, 0.95)',
      headerBg: '#1A202B',
      border: '#2A313D',
      frameBorder: '#2A313D',
      gridLine: '#232934',
      textPrimary: '#F8FAFC',
      textSecondary: '#E2E8F0',
      textMuted: '#94A3B8',
      labelText: '#94A3B8',
      accent: '#EA580C',
      qrFg: '#0F172A',
      qrBg: '#FFFFFF',
      qrBorder: '#2A313D',
      logoBackingBg: '#FFFFFF',
      scaleTrackAlt: '#2A313D',
      watermarkRgba: 'rgba(248, 250, 252, 0.08)'
    });
  }

  const base =
    modeOrTheme && typeof modeOrTheme === 'object' && typeof modeOrTheme.isLight === 'boolean'
      ? modeOrTheme
      : resolveOverlayTheme(typeof modeOrTheme === 'string' ? modeOrTheme : '', Boolean(realViewPresetIsLight));

  return Object.freeze(
    Object.assign({}, base, {
      sheetTheme: 'match',
      bg: base.bg || (base.isLight ? '#FFFFFF' : '#0E1117'),
      gridLine: base.gridLine || (base.isLight ? '#CBD5E1' : '#232934'),
      labelText: base.isLight ? '#475569' : '#CBD5E1',
      textMuted: base.isLight ? '#334155' : '#94A3B8',
      logoBackingBg: base.isLight ? null : '#FFFFFF'
    })
  );
}

/**
 * Normalize either a theme object or backdrop mode string into an overlay theme object.
 * @param {OverlayTheme | string | null | undefined} themeOrMode
 * @param {any} [opts]
 * @returns {OverlayTheme}
 */
function ensureOverlayTheme(themeOrMode, opts) {
  if (themeOrMode && typeof themeOrMode === 'object' && typeof themeOrMode.isLight === 'boolean') {
    if (opts && opts.sheetTheme && opts.sheetTheme !== 'match' && themeOrMode.sheetTheme !== opts.sheetTheme) {
      return resolveCaptureSheetTheme(themeOrMode, opts.sheetTheme, Boolean(opts.realViewPresetIsLight));
    }
    return themeOrMode;
  }
  const realViewPresetIsLight = Boolean(opts && opts.realViewPresetIsLight);
  if (opts && opts.sheetTheme) {
    return resolveCaptureSheetTheme(
      typeof themeOrMode === 'string' ? themeOrMode : '',
      opts.sheetTheme,
      realViewPresetIsLight
    );
  }
  return resolveOverlayTheme(typeof themeOrMode === 'string' ? themeOrMode : '', realViewPresetIsLight);
}

/**
 * Resolve numeric HUD multiplier from tier key or explicit scale number.
 * @param {string | number | null | undefined} hudScale
 */
function resolveHudScaleMultiplier(hudScale) {
  if (typeof hudScale === 'number' && isFinite(hudScale) && hudScale > 0) {
    return Math.min(1.35, Math.max(0.75, hudScale));
  }
  const key = String(hudScale || 'standard').trim().toLowerCase();
  return /** @type {Record<string, number>} */ (HUD_SCALE_TIERS)[key] || 1.0;
}

/**
 * Normalize projection standard string (`iso` vs `asme`).
 * @param {string | null | undefined} stdInput
 */
function resolveProjectionStandardMeta(stdInput) {
  const s = String(stdInput || 'iso').trim().toLowerCase();
  if (s === 'asme' || s === 'asme-a' || s === 'third' || s === 'third_angle') {
    return PROJECTION_STANDARDS.asme;
  }
  return PROJECTION_STANDARDS.iso;
}

/**
 * Compute mathematically guaranteed non-overlapping rectangles for 3D viewport, border,
 * footer bar, floating card, and camera safe-zone offset.
 * @param {number} targetW
 * @param {number} targetH
 * @param {{
 *   titleBlockMode?: string,
 *   is4View?: boolean,
 *   isVideo?: boolean,
 *   layoutStyle?: string,
 *   hudScale?: string | number,
 *   includeBorder?: boolean,
 *   includeHeader?: boolean,
 *   sheetTheme?: string
 * }} [options]
 */
export function computeSheetLayoutSpec(targetW, targetH, options = {}) {
  const w = Math.max(200, Math.round(Number(targetW) || 1920));
  const h = Math.max(200, Math.round(Number(targetH) || 1080));
  const opts = options && typeof options === 'object' ? options : {};

  const is4View = Boolean(opts.is4View);
  const isVideo = Boolean(opts.isVideo);
  const tbMode = String(opts.titleBlockMode || 'full').trim().toLowerCase();
  const hudScaleMult = resolveHudScaleMultiplier(opts.hudScale);

  const rawLayout = String(opts.layoutStyle || 'architectural_strip').trim().toLowerCase();
  const hasFooterEligibility =
    isVideo ||
    (is4View && tbMode !== 'none' && tbMode !== 'clean' && tbMode !== 'studio') ||
    tbMode === 'full' ||
    tbMode === 'spec_sheet';

  let layoutStyle = rawLayout;
  if (tbMode === 'none' || tbMode === 'clean' || tbMode === 'studio' || rawLayout === 'clean_studio' || rawLayout === 'off') {
    layoutStyle = 'clean_studio';
  } else if (rawLayout === 'floating_card') {
    layoutStyle = is4View ? 'architectural_strip' : 'floating_card';
  } else {
    layoutStyle = 'architectural_strip';
  }

  const wantsBorder = opts.includeBorder !== undefined ? Boolean(opts.includeBorder) : is4View;
  const borderInset = wantsBorder ? Math.max(8, Math.round(Math.min(w, h) * 0.026)) : 0;
  const innerW = Math.max(64, w - borderInset * 2);
  const innerH = Math.max(64, h - borderInset * 2);

  if (layoutStyle === 'clean_studio') {
    return {
      layoutStyle: 'clean_studio',
      targetW: w,
      targetH: h,
      borderInset,
      hudScale: hudScaleMult,
      footerRatio: 0,
      viewportRect: { x: borderInset, y: borderInset, w: innerW, h: innerH },
      footerRect: null,
      cardRect: null,
      safeCameraShift: { offsetX: 0, offsetY: 0 }
    };
  }

  if (layoutStyle === 'floating_card') {
    const uiScale = Math.max(w / 1280, 1.0);
    const pad = Math.round(Math.min(w, h) * 0.022);
    const cardW = Math.min(
      innerW - pad * 2,
      Math.max(Math.round(w * 0.44 * Math.min(1.16, hudScaleMult)), Math.round(520 * uiScale))
    );
    const cardH = Math.min(
      Math.round(innerH * 0.36),
      Math.round(186 * uiScale * hudScaleMult)
    );
    return {
      layoutStyle: 'floating_card',
      targetW: w,
      targetH: h,
      borderInset,
      hudScale: hudScaleMult,
      footerRatio: 0,
      viewportRect: { x: borderInset, y: borderInset, w: innerW, h: innerH },
      footerRect: null,
      cardRect: {
        x: w - borderInset - pad - cardW,
        y: h - borderInset - pad - cardH,
        w: cardW,
        h: cardH
      },
      safeCameraShift: hasFooterEligibility ? { offsetX: 0.07, offsetY: 0.08 } : { offsetX: 0, offsetY: 0 }
    };
  }

  if (!hasFooterEligibility) {
    return {
      layoutStyle: 'architectural_strip',
      targetW: w,
      targetH: h,
      borderInset,
      hudScale: hudScaleMult,
      footerRatio: 0,
      viewportRect: { x: borderInset, y: borderInset, w: innerW, h: innerH },
      footerRect: null,
      cardRect: null,
      safeCameraShift: { offsetX: 0, offsetY: 0 }
    };
  }

  const baseRatio = is4View ? 0.175 : 0.135;
  const footerRatio = Math.min(0.23, Math.max(0.11, baseRatio * hudScaleMult));
  const rawFooterH = Math.round(h * footerRatio);
  const footerH = Math.min(Math.max(56, rawFooterH), Math.max(56, innerH - 64));
  const vpH = Math.max(64, innerH - footerH);

  return {
    layoutStyle: 'architectural_strip',
    targetW: w,
    targetH: h,
    borderInset,
    hudScale: hudScaleMult,
    footerRatio,
    viewportRect: { x: borderInset, y: borderInset, w: innerW, h: vpH },
    footerRect: { x: borderInset, y: borderInset + vpH, w: innerW, h: footerH },
    cardRect: null,
    safeCameraShift: { offsetX: 0, offsetY: 0 }
  };
}

/**
 * Format mass deterministically in `g` or `kg` without ever truncating digits or units.
 * @param {number} massGrams
 * @param {string} [fallbackText='']
 */
export function formatSmartMassDisplay(massGrams, fallbackText = '') {
  const n = Number(massGrams);
  if (!isFinite(n) || n <= 0) {
    return String(fallbackText || '0.0 g');
  }
  if (n >= 1000) {
    return `${(n / 1000).toFixed(2)} kg`;
  }
  if (n < 10) {
    return `${n.toFixed(2)} g`;
  }
  return `${n.toFixed(1)} g`;
}

/**
 * Measure text width with graceful estimation fallback for minimal headless spies.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} fontPx
 */
function measureTextWidth(ctx, text, fontPx) {
  const str = String(text || '');
  if (!str) return 0;
  if (typeof ctx.measureText === 'function') {
    const measured = ctx.measureText(str);
    if (measured && typeof measured.width === 'number' && isFinite(measured.width)) {
      return measured.width;
    }
  }
  return str.length * fontPx * 0.58;
}

/**
 * Shrink font smoothly within `[minFontPx, baseFontPx]` so critical text fits `maxWidth`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} baseFontPx
 * @param {number} minFontPx
 * @param {string | ((px: number) => string)} fontTemplate
 */
function fitTextToWidth(ctx, text, maxWidth, baseFontPx, minFontPx, fontTemplate) {
  const str = String(text || '');
  const startPx = Math.max(8, Math.round(baseFontPx));
  const floorPx = Math.max(7, Math.min(startPx, Math.round(minFontPx)));
  const buildFont = (/** @type {number} */ px) =>
    typeof fontTemplate === 'function' ? fontTemplate(px) : fontTemplate.replace('{px}', String(px));

  let chosenPx = startPx;
  let width = 0;
  for (let px = startPx; px >= floorPx; px--) {
    ctx.font = buildFont(px);
    width = measureTextWidth(ctx, str, px);
    chosenPx = px;
    if (width <= maxWidth) {
      return { fontPx: chosenPx, text: str, width };
    }
  }

  ctx.font = buildFont(chosenPx);
  return { fontPx: chosenPx, text: str, width };
}

/**
 * Wrap string cleanly into up to `maxLines` lines constrained to `maxWidth`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @param {number} [maxLines=2]
 * @param {number} [fontPx=12]
 */
function wrapLinesToWidth(ctx, text, maxWidth, maxLines = 2, fontPx = 12) {
  const raw = String(text || '').trim();
  if (!raw) return [''];
  const tokens = raw.split(/\s+/);
  /** @type {string[]} */
  const lines = [];
  let current = '';

  const pushWrappedToken = (/** @type {string} */ token) => {
    let rem = token;
    while (rem.length > 0 && lines.length < maxLines) {
      let cut = rem.length;
      while (cut > 4 && measureTextWidth(ctx, rem.slice(0, cut), fontPx) > maxWidth) {
        cut--;
      }
      lines.push(rem.slice(0, cut));
      rem = rem.slice(cut);
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const candidate = current ? `${current} ${tok}` : tok;
    if (measureTextWidth(ctx, candidate, fontPx) <= maxWidth) {
      current = candidate;
    } else if (!current) {
      pushWrappedToken(tok);
      if (lines.length >= maxLines) break;
    } else {
      lines.push(current);
      current = tok;
      if (lines.length >= maxLines) {
        current = '';
        break;
      }
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === 0) return [raw];

  const joinedCount = lines.join(' ').length;
  if (joinedCount + 2 < raw.length && lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (last.length > 4 && measureTextWidth(ctx, `${last}..`, fontPx) > maxWidth) {
      last = last.slice(0, -1);
    }
    if (!last.endsWith('..')) {
      lines[maxLines - 1] = `${last}..`;
    }
  }
  return lines;
}

/**
 * Paint a clean rectangle with rounded corners when supported, or sharp fallback on spies.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
function fillRoundedRectSafe(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  if (radius > 0 && typeof ctx.quadraticCurveTo === 'function' && typeof ctx.closePath === 'function' && typeof ctx.fill === 'function') {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, w, h);
}

/**
 * Sample an uploaded logo on a tiny 24x24 offscreen canvas to check if dark themes need a light pill.
 * Returns `true` (dark logo), `false` (bright logo), or `null` (pixel inspection unavailable).
 * @param {any} logoImage
 */
export function detectDarkLogoNeedsLightBacking(logoImage) {
  if (!logoImage) return false;
  const rawW = Number(logoImage.naturalWidth || logoImage.videoWidth || logoImage.width || 0);
  const rawH = Number(logoImage.naturalHeight || logoImage.videoHeight || logoImage.height || 0);
  if (!(rawW > 0 && rawH > 0)) return false;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }

  try {
    const probe = document.createElement('canvas');
    probe.width = 24;
    probe.height = 24;
    const pctx = probe.getContext('2d');
    if (!pctx || typeof pctx.drawImage !== 'function' || typeof pctx.getImageData !== 'function') {
      return null;
    }
    pctx.clearRect(0, 0, 24, 24);
    pctx.drawImage(logoImage, 0, 0, 24, 24);
    const data = pctx.getImageData(0, 0, 24, 24).data;

    let lumWeighted = 0;
    let alphaTotal = 0;
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] / 255;
      if (a < 0.1) continue;
      const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
      lumWeighted += lum * a;
      alphaTotal += a;
    }
    if (alphaTotal <= 0) return null;
    return lumWeighted / alphaTotal < 0.36;
  } catch (_) {
    return null;
  }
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
    const bgHex = normalizedMode === 'white' || normalizedMode === 'light_paper' ? '#FFFFFF' : '#F8FAFC';
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, targetW, targetH);
  } else {
    const darkHex = normalizedMode === 'warm_workshop' ? '#1A1714' : '#111317';
    ctx.fillStyle = darkHex;
    ctx.fillRect(0, 0, targetW, targetH);
  }

  if (
    typeof ctx.createRadialGradient === 'function' &&
    normalizedMode !== 'white' &&
    normalizedMode !== 'light_paper'
  ) {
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
 * Draw crisp vector ISO 128-30 First-Angle `[E]` (cone LEFT, circles RIGHT) or
 * ASME Y14.3 Third-Angle `[A]` (circles LEFT, cone RIGHT) projection symbol.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {'iso'|'asme'|string} [standard='iso']
 * @param {OverlayTheme | string} [themeOrMode]
 */
export function drawProjectionSymbol(ctx, x, y, width, height, standard = 'iso', themeOrMode) {
  if (!ctx) return null;
  const stdMeta = resolveProjectionStandardMeta(standard);
  const theme = ensureOverlayTheme(themeOrMode);
  const w = Math.max(28, Number(width) || 56);
  const h = Math.max(16, Number(height) || 26);

  const cy = y + h * 0.5;
  const outerR = Math.min(h * 0.41, w * 0.17);
  const innerR = outerR * 0.52;
  const coneLen = Math.min(w * 0.4, outerR * 2.55);
  const gap = Math.max(4, w * 0.1);
  const groupW = outerR * 2 + gap + coneLen;
  const leftEdge = x + (w - groupW) * 0.5;

  const isAsme = stdMeta.id === 'asme';
  const circleCx = isAsme ? leftEdge + outerR : leftEdge + coneLen + gap + outerR;
  const coneX0 = isAsme ? leftEdge + outerR * 2 + gap : leftEdge;
  const coneX1 = coneX0 + coneLen;

  ctx.save();
  ctx.lineWidth = Math.max(1.2, Math.round(h * 0.065));
  ctx.strokeStyle = theme.textPrimary;

  // Concentric circles
  ctx.beginPath();
  if (typeof ctx.arc === 'function') {
    ctx.arc(circleCx, cy, outerR, 0, Math.PI * 2);
    ctx.moveTo(circleCx + innerR, cy);
    ctx.arc(circleCx, cy, innerR, 0, Math.PI * 2);
  } else {
    ctx.moveTo(circleCx - outerR, cy - outerR);
    ctx.lineTo(circleCx + outerR, cy - outerR);
    ctx.lineTo(circleCx + outerR, cy + outerR);
    ctx.lineTo(circleCx - outerR, cy + outerR);
    ctx.lineTo(circleCx - outerR, cy - outerR);
  }
  ctx.stroke();

  // Truncated cone trapezoid (narrow end facing away from circles in ISO-E, facing circles in ASME-A)
  const leftHalf = innerR;
  const rightHalf = outerR;
  ctx.beginPath();
  ctx.moveTo(coneX0, cy - leftHalf);
  ctx.lineTo(coneX1, cy - rightHalf);
  ctx.lineTo(coneX1, cy + rightHalf);
  ctx.lineTo(coneX0, cy + leftHalf);
  if (typeof ctx.closePath === 'function') {
    ctx.closePath();
  } else {
    ctx.lineTo(coneX0, cy - leftHalf);
  }
  ctx.stroke();

  // Thin centerlines across both elements
  ctx.strokeStyle = theme.labelText;
  ctx.lineWidth = Math.max(0.8, Math.round(h * 0.035));
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([Math.max(3, w * 0.08), Math.max(2, w * 0.04)]);
  }
  ctx.beginPath();
  ctx.moveTo(leftEdge - 3, cy);
  ctx.lineTo(leftEdge + groupW + 3, cy);
  ctx.moveTo(circleCx, cy - outerR - 3);
  ctx.lineTo(circleCx, cy + outerR + 3);
  ctx.stroke();
  if (typeof ctx.setLineDash === 'function') {
    ctx.setLineDash([]);
  }

  ctx.restore();
  return { standard: stdMeta.id, code: stdMeta.code, shortTag: stdMeta.shortTag };
}

/**
 * Draw ISO 5457 outer/inner sheet border and alphanumeric reference zone grid (`1..6`, `A..D`).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} targetW
 * @param {number} targetH
 * @param {ReturnType<typeof computeSheetLayoutSpec> | { borderInset?: number }} layoutSpec
 * @param {OverlayTheme | string} themeOrMode
 */
export function drawSheetBorderAndGrid(ctx, targetW, targetH, layoutSpec, themeOrMode) {
  if (!ctx) return null;
  const w = Math.max(200, Math.round(Number(targetW) || 1920));
  const h = Math.max(200, Math.round(Number(targetH) || 1080));
  const inset = Math.max(
    12,
    Math.round(
      layoutSpec && typeof layoutSpec.borderInset === 'number' && layoutSpec.borderInset > 0
        ? layoutSpec.borderInset
        : Math.min(w, h) * 0.026
    )
  );
  const outerPad = Math.max(4, Math.round(inset * 0.34));
  const theme = ensureOverlayTheme(themeOrMode);

  const cols = 6;
  const rows = 4;
  const rowLabels = ['A', 'B', 'C', 'D'];
  const innerW = w - inset * 2;
  const innerH = h - inset * 2;
  const trackH = inset - outerPad;
  const fontPx = Math.max(8, Math.round(trackH * 0.56));

  ctx.save();
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = Math.max(1, Math.round(w / 1400));
  ctx.strokeRect(outerPad, outerPad, w - outerPad * 2, h - outerPad * 2);
  ctx.lineWidth = Math.max(1.5, Math.round(w / 960));
  ctx.strokeRect(inset, inset, innerW, innerH);

  ctx.lineWidth = 1;
  ctx.strokeStyle = theme.frameBorder;
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${fontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const colW = innerW / cols;
  for (let c = 0; c < cols; c++) {
    const cx = inset + colW * (c + 0.5);
    ctx.fillText(String(c + 1), cx, outerPad + trackH * 0.5);
    ctx.fillText(String(c + 1), cx, h - outerPad - trackH * 0.5);
    if (c > 0) {
      const tickX = Math.round(inset + colW * c) + 0.5;
      ctx.beginPath();
      ctx.moveTo(tickX, outerPad);
      ctx.lineTo(tickX, inset);
      ctx.moveTo(tickX, h - inset);
      ctx.lineTo(tickX, h - outerPad);
      ctx.stroke();
    }
  }

  const rowH = innerH / rows;
  for (let r = 0; r < rows; r++) {
    const ry = inset + rowH * (r + 0.5);
    const label = rowLabels[r] || String(r + 1);
    ctx.fillText(label, outerPad + trackH * 0.5, ry);
    ctx.fillText(label, w - outerPad - trackH * 0.5, ry);
    if (r > 0) {
      const tickY = Math.round(inset + rowH * r) + 0.5;
      ctx.beginPath();
      ctx.moveTo(outerPad, tickY);
      ctx.lineTo(inset, tickY);
      ctx.moveTo(w - inset, tickY);
      ctx.lineTo(w - outerPad, tickY);
      ctx.stroke();
    }
  }

  ctx.restore();
  return { inset, outerPad, cols, rows };
}

/**
 * Draw calibrated overall CAD extension + dimension lines around a projected view silhouette,
 * clamped safely inside `cellRect` so arrows and tabular values never clip edges.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ x: number, y: number, w: number, h: number }} cellRect
 * @param {{ minX: number, minY: number, maxX: number, maxY: number } | null | undefined} projBounds
 * @param {{ widthLabel?: string, heightLabel?: string, showHorizontal?: boolean, showVertical?: boolean }} dimsSpec
 * @param {OverlayTheme | string} themeOrMode
 * @param {number} [uiScale=1]
 */
export function drawOverallViewDimensions(ctx, cellRect, projBounds, dimsSpec, themeOrMode, uiScale = 1) {
  if (!ctx || !cellRect || !dimsSpec) return false;
  const theme = ensureOverlayTheme(themeOrMode);
  const s = Math.max(0.75, Number(uiScale) || 1);
  const pad = Math.round(12 * s);
  const topHeaderClear = Math.round(28 * s);

  const bounds = projBounds && isFinite(projBounds.minX) && isFinite(projBounds.maxX)
    ? projBounds
    : {
        minX: cellRect.x + cellRect.w * 0.2,
        maxX: cellRect.x + cellRect.w * 0.8,
        minY: cellRect.y + cellRect.h * 0.22,
        maxY: cellRect.y + cellRect.h * 0.78
      };

  const minX = Math.max(cellRect.x + pad, Math.min(cellRect.x + cellRect.w - pad * 2, bounds.minX));
  const maxX = Math.min(cellRect.x + cellRect.w - pad, Math.max(minX + 24, bounds.maxX));
  const minY = Math.max(cellRect.y + topHeaderClear, Math.min(cellRect.y + cellRect.h - pad * 2, bounds.minY));
  const maxY = Math.min(cellRect.y + cellRect.h - pad, Math.max(minY + 24, bounds.maxY));

  const arrowLen = Math.max(6, Math.round(8 * s));
  const arrowHalf = Math.max(2.5, Math.round(3 * s));
  const fontPx = Math.max(9, Math.round(10.5 * s));
  const gap = Math.round(4 * s);
  const offset = Math.round(18 * s);
  const overshoot = Math.round(5 * s);

  const drawArrowhead = (/** @type {number} */ tipX, /** @type {number} */ tipY, /** @type {number} */ dx, /** @type {number} */ dy) => {
    const baseX = tipX - dx * arrowLen;
    const baseY = tipY - dy * arrowLen;
    const perpX = -dy * arrowHalf;
    const perpY = dx * arrowHalf;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(baseX + perpX, baseY + perpY);
    ctx.lineTo(baseX - perpX, baseY - perpY);
    if (typeof ctx.closePath === 'function') ctx.closePath();
    if (typeof ctx.fill === 'function') ctx.fill();
  };

  ctx.save();
  ctx.lineWidth = Math.max(1, Math.round(1 * s));
  ctx.font = `700 ${fontPx}px "JetBrains Mono", Consolas, monospace`;

  let drewAny = false;

  if (dimsSpec.showHorizontal !== false && dimsSpec.widthLabel) {
    const dimY = Math.min(cellRect.y + cellRect.h - Math.round(16 * s), maxY + offset);
    if (maxX - minX >= 28 && dimY > minY + 4) {
      ctx.strokeStyle = theme.textMuted;
      ctx.beginPath();
      ctx.moveTo(minX, Math.min(maxY + gap, dimY));
      ctx.lineTo(minX, dimY + overshoot);
      ctx.moveTo(maxX, Math.min(maxY + gap, dimY));
      ctx.lineTo(maxX, dimY + overshoot);
      ctx.moveTo(minX, dimY);
      ctx.lineTo(maxX, dimY);
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      drawArrowhead(minX, dimY, -1, 0);
      drawArrowhead(maxX, dimY, 1, 0);

      const label = String(dimsSpec.widthLabel);
      const labelW = measureTextWidth(ctx, label, fontPx);
      const pillW = labelW + Math.round(12 * s);
      const pillH = Math.round(fontPx + 6 * s);
      const rawCenterX = (minX + maxX) * 0.5;
      const clampedCx = Math.max(
        cellRect.x + pad + pillW * 0.5,
        Math.min(cellRect.x + cellRect.w - pad - pillW * 0.5, rawCenterX)
      );

      ctx.fillStyle = theme.bg || theme.panelBg;
      ctx.fillRect(Math.round(clampedCx - pillW * 0.5), Math.round(dimY - pillH * 0.5), Math.round(pillW), pillH);
      ctx.fillStyle = theme.textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, clampedCx, dimY);
      drewAny = true;
    }
  }

  if (dimsSpec.showVertical !== false && dimsSpec.heightLabel) {
    const dimX = Math.min(cellRect.x + cellRect.w - Math.round(18 * s), maxX + offset);
    if (maxY - minY >= 28 && dimX > minX + 4) {
      ctx.strokeStyle = theme.textMuted;
      ctx.beginPath();
      ctx.moveTo(Math.min(maxX + gap, dimX), minY);
      ctx.lineTo(dimX + overshoot, minY);
      ctx.moveTo(Math.min(maxX + gap, dimX), maxY);
      ctx.lineTo(dimX + overshoot, maxY);
      ctx.moveTo(dimX, minY);
      ctx.lineTo(dimX, maxY);
      ctx.stroke();

      ctx.fillStyle = theme.accent;
      drawArrowhead(dimX, minY, 0, -1);
      drawArrowhead(dimX, maxY, 0, 1);

      const label = String(dimsSpec.heightLabel);
      const labelW = measureTextWidth(ctx, label, fontPx);
      const pillW = labelW + Math.round(10 * s);
      const pillH = Math.round(fontPx + 6 * s);
      const rawCy = (minY + maxY) * 0.5;
      const clampedCy = Math.max(
        cellRect.y + topHeaderClear + pillH * 0.5,
        Math.min(cellRect.y + cellRect.h - pad - pillH * 0.5, rawCy)
      );
      const pillX = Math.min(
        cellRect.x + cellRect.w - pad - pillW,
        Math.max(cellRect.x + pad, dimX - pillW * 0.5)
      );

      ctx.fillStyle = theme.bg || theme.panelBg;
      ctx.fillRect(Math.round(pillX), Math.round(clampedCy - pillH * 0.5), Math.round(pillW), pillH);
      ctx.fillStyle = theme.textPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + pillW * 0.5, clampedCy);
      drewAny = true;
    }
  }

  ctx.restore();
  return drewAny;
}

/**
 * Compute visible-only bounding envelope and triangle count for overlay title blocks.
 * Falls back to `physProps` only when no per-body mesh/geometry data is available.
 * @param {any[]} bodies
 * @param {any} physProps
 * @param {Record<string, any>} [opts]
 */
function resolveVisibleEnvelopeAndTriangles(bodies, physProps, opts) {
  const visibleBodies = Array.isArray(bodies)
    ? bodies.filter((b) => b && !b.isHidden && (!b.mesh || b.mesh.visible !== false))
    : [];

  let visibleTriangles = 0;
  let countedTriBodies = 0;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let hasBbox = false;

  const matEng = opts && opts.materialsEngine;
  const massSummary = (matEng && typeof matEng.computeAssemblyMassSummary === 'function')
    ? matEng.computeAssemblyMassSummary({ visibleOnly: true })
    : null;

  for (let i = 0; i < visibleBodies.length; i++) {
    const b = visibleBodies[i];
    if (typeof b.triangles === 'number' && Number.isFinite(b.triangles) && b.triangles >= 0) {
      visibleTriangles += b.triangles;
      countedTriBodies++;
    } else if (typeof b.triangleCount === 'number' && Number.isFinite(b.triangleCount) && b.triangleCount >= 0) {
      visibleTriangles += b.triangleCount;
      countedTriBodies++;
    } else if (b.mesh && b.mesh.geometry && b.mesh.geometry.attributes && b.mesh.geometry.attributes.position) {
      const geom = b.mesh.geometry;
      const cnt = geom.index ? geom.index.count : geom.attributes.position.count;
      visibleTriangles += Math.floor(cnt / 3);
      countedTriBodies++;
    }

    const bb = b.bbox || (b.mesh && b.mesh.userData && b.mesh.userData.bbox);
    if (bb && typeof bb.minX === 'number' && typeof bb.maxX === 'number') {
      minX = Math.min(minX, bb.minX); minY = Math.min(minY, bb.minY); minZ = Math.min(minZ, bb.minZ);
      maxX = Math.max(maxX, bb.maxX); maxY = Math.max(maxY, bb.maxY); maxZ = Math.max(maxZ, bb.maxZ);
      hasBbox = true;
    } else if (bb && typeof bb.x === 'number' && typeof bb.y === 'number' && typeof bb.z === 'number' && visibleBodies.length === 1) {
      minX = 0; minY = 0; minZ = 0;
      maxX = bb.x; maxY = bb.y; maxZ = bb.z;
      hasBbox = true;
    }
  }

  const bbox = hasBbox
    ? { x: Math.max(0, maxX - minX), y: Math.max(0, maxY - minY), z: Math.max(0, maxZ - minZ) }
    : (massSummary && massSummary.bbox ? massSummary.bbox : (physProps && physProps.bbox ? physProps.bbox : null));

  const triangles = countedTriBodies > 0
    ? visibleTriangles
    : (massSummary && typeof massSummary.triangles === 'number'
      ? massSummary.triangles
      : (physProps && physProps.triangles ? physProps.triangles : 0));

  return {
    visibleBodyCount: visibleBodies.length,
    bbox,
    triangles
  };
}

/**
 * Draw the dedicated 5-column ISO 7200 Architectural Footer Bar strictly inside `footerRect`.
 * Zero overlap with the 3D viewport, full untruncated mass/envelope/material, prominent logo,
 * and vector projection symbol (`ISO-E` or `ASME-A`).
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ x: number, y: number, w: number, h: number }} footerRect
 * @param {OverlayTheme | string} themeOrMode
 * @param {Record<string, any>} [options]
 */
export function drawArchitecturalFooterBar(ctx, footerRect, themeOrMode, options = {}) {
  if (!ctx || !footerRect) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const theme = ensureOverlayTheme(themeOrMode, opts);
  const hudMult = resolveHudScaleMultiplier(opts.hudScale);
  const x0 = Math.round(footerRect.x);
  const y0 = Math.round(footerRect.y);
  const w = Math.max(320, Math.round(footerRect.w));
  const h = Math.max(72, Math.round(footerRect.h));

  const s = Math.max(Math.min(w / 1720, h / 140), 0.68) * Math.min(1.12, Math.max(0.86, hudMult));
  const unitId = getUnitMeta(opts.unit || cadStore.get('currentUnit') || 'mm').id;
  const unitMeta = getUnitMeta(unitId);

  const rawName = String(
    opts.partName || opts.fileName || cadStore.get('currentLoadedModelName') || 'CAD_Model'
  ).trim();
  const dateStr = String(opts.date || new Date().toISOString().slice(0, 10)).trim();
  const revisionStr = String(opts.revision || 'REV A').trim();
  const companyName = String(opts.companyName || '').trim();
  const drawnBy = String(opts.drawnBy || opts.engineer || '').trim();
  const customNote = String(opts.note !== undefined ? opts.note : opts.calloutText || '').trim();
  const scaleLabel = String(opts.scaleLabel || 'NTS').trim();

  const physProps = opts.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const bodies = opts.bodies || cadStore.get('modelBodies') || [];
  const visMetrics = resolveVisibleEnvelopeAndTriangles(bodies, physProps, opts);
  const dimStr =
    opts.dimStr || (visMetrics.bbox ? formatBoundingEnvelope(visMetrics.bbox, unitId) : 'Bounding: -');
  const massInfo =
    opts.massInfo ||
    computeAssemblyMassAndMaterial(bodies, physProps, Object.assign({}, opts, { unit: unitId }));
  const smartMass =
    unitMeta.system === 'imperial'
      ? massInfo.massLabel
      : formatSmartMassDisplay(massInfo.totalMassGrams, massInfo.massLabel);

  const visibleCount = visMetrics.visibleBodyCount || massInfo.visibleBodyCount || (bodies.length > 0 ? bodies.length : 1);
  const triNum = Math.round(visMetrics.triangles || 0).toLocaleString();
  const topologyStr = `${visibleCount} Solid${visibleCount > 1 ? 's' : ''} | ${triNum} Tri`;
  const formatStandard = resolveCadFormatStandard(opts.format);
  const includeMat = opts.includeMat !== undefined ? Boolean(opts.includeMat) : true;
  const includeQR = Boolean(opts.includeQR);
  const projInfo = resolveProjectionStandardMeta(opts.projectionStandard);

  // Column proportions
  const w1 = Math.round(w * (includeQR ? 0.15 : 0.165));
  const w2 = Math.round(w * (includeQR ? 0.23 : 0.265));
  const w3 = Math.round(w * (includeQR ? 0.25 : 0.29));
  const w5 = includeQR ? Math.max(h, Math.round(w * 0.12)) : 0;
  const w4 = Math.max(120, w - w1 - w2 - w3 - w5);

  const c1X = x0;
  const c2X = c1X + w1;
  const c3X = c2X + w2;
  const c4X = c3X + w3;
  const c5X = c4X + w4;

  ctx.save();
  ctx.fillStyle = theme.panelBg;
  ctx.fillRect(x0, y0, w, h);

  ctx.strokeStyle = theme.border;
  ctx.lineWidth = Math.max(1, Math.round(1.2 * s));
  ctx.strokeRect(x0, y0, w, h);

  // Left 3px+ accent stripe
  const stripeW = Math.max(3, Math.round(4 * s));
  ctx.fillStyle = theme.accent;
  ctx.fillRect(x0, y0, stripeW, h);

  // Column dividers
  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = Math.max(1, Math.round(1 * s));
  ctx.beginPath();
  for (const divX of [c2X, c3X, c4X]) {
    ctx.moveTo(divX, y0);
    ctx.lineTo(divX, y0 + h);
  }
  if (includeQR) {
    ctx.moveTo(c5X, y0);
    ctx.lineTo(c5X, y0 + h);
  }
  ctx.stroke();

  const padX = Math.max(10, Math.round(14 * s));
  const padY = Math.max(8, Math.round(11 * s));
  const labelFontPx = Math.max(8, Math.round(9.5 * s));
  const valueFontPx = Math.max(11, Math.round(13.5 * s));
  const minFitPx = Math.max(8, Math.round(9.5 * s));

  // --- Col 1: Brand / Logo ---
  let hasLogo = false;
  const c1InnerX = c1X + stripeW + Math.round(10 * s);
  const c1InnerW = Math.max(40, w1 - stripeW - Math.round(20 * s));
  let brandTextStartY = y0 + padY;

  if (opts.logoImage) {
    const maxLogoH = Math.max(36, Math.round(h * (companyName ? 0.50 : 0.68)));
    const logoBoxW = c1InnerW;
    const logoBoxH = Math.max(36, Math.min(maxLogoH, h - padY * 2 - (companyName ? Math.round(30 * s) : Math.round(18 * s))));
    const logoX = c1InnerX;
    const logoY = y0 + padY;
    const drawRect = computeLogoDrawRect(opts.logoImage, logoX, logoY, logoBoxW, logoBoxH);

    if (drawRect) {
      const needsLightBacking = !theme.isLight ? detectDarkLogoNeedsLightBacking(opts.logoImage) : false;
      if (!theme.isLight && needsLightBacking === true) {
        ctx.fillStyle = '#FFFFFF';
        fillRoundedRectSafe(ctx, drawRect.dx - 4, drawRect.dy - 3, drawRect.drawW + 8, drawRect.drawH + 6, Math.round(5 * s));
      } else if (!theme.isLight && needsLightBacking === null) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.12)';
        fillRoundedRectSafe(ctx, drawRect.dx - 4, drawRect.dy - 3, drawRect.drawW + 8, drawRect.drawH + 6, Math.round(5 * s));
      }
      hasLogo = drawAspectContainedLogo(ctx, opts.logoImage, logoX, logoY, logoBoxW, logoBoxH);
      if (hasLogo) {
        brandTextStartY = drawRect.dy + drawRect.drawH + Math.round(7 * s);
      }
    }
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const orgTitle = companyName || 'QUICKLOOK CAD STUDIO';
  const orgSub = companyName ? formatStandard : 'ISO 7200 SPEC';
  ctx.fillStyle = theme.textPrimary;
  const orgFit = fitTextToWidth(
    ctx,
    orgTitle,
    c1InnerW,
    Math.round(13.5 * s),
    minFitPx,
    (px) => `700 ${px}px "Inter", "Segoe UI", sans-serif`
  );
  ctx.fillText(orgFit.text, c1InnerX, brandTextStartY);

  ctx.fillStyle = theme.labelText;
  const subFit = fitTextToWidth(
    ctx,
    orgSub,
    c1InnerW,
    Math.round(9.5 * s),
    7,
    (px) => `600 ${px}px "JetBrains Mono", Consolas, monospace`
  );
  ctx.fillText(subFit.text, c1InnerX, Math.min(y0 + h - padY - subFit.fontPx, brandTextStartY + orgFit.fontPx + Math.round(4 * s)));

  // --- Col 2: Document Identity (PART / ASSEMBLY + NOTES / REV) ---
  const c2InnerX = c2X + padX;
  const c2InnerW = Math.max(60, w2 - padX * 2);

  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${labelFontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText('PART / ASSEMBLY', c2InnerX, y0 + padY);

  ctx.fillStyle = theme.textPrimary;
  const partFit = fitTextToWidth(
    ctx,
    rawName,
    c2InnerW,
    Math.round(15 * s),
    Math.round(10 * s),
    (px) => `700 ${px}px "Inter", "Segoe UI", sans-serif`
  );
  ctx.fillText(partFit.text, c2InnerX, y0 + padY + labelFontPx + Math.round(4 * s));

  const notesLabelY = y0 + Math.round(h * 0.52);
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${labelFontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText('NOTES / REV', c2InnerX, notesLabelY);

  const notesText = customNote ? `${revisionStr} | ${customNote}` : revisionStr;
  const noteFontPx = Math.max(9, Math.round(11.5 * s));
  ctx.fillStyle = theme.textSecondary;
  ctx.font = `600 ${noteFontPx}px "Inter", "Segoe UI", sans-serif`;
  const noteLines = wrapLinesToWidth(ctx, notesText, c2InnerW, 2, noteFontPx);
  for (let i = 0; i < noteLines.length; i++) {
    ctx.fillText(noteLines[i], c2InnerX, notesLabelY + labelFontPx + Math.round(4 * s) + i * (noteFontPx + Math.round(3 * s)));
  }

  // --- Col 3: Metrology & Material (Zero Truncation on Mass/Envelope + Safe Wrapping on Long Multi-Material) ---
  const c3InnerX = c3X + padX;
  const c3InnerW = Math.max(60, w3 - padX * 2);

  ctx.save();
  if (typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(c3X + 2, y0 + 2, w3 - 4, h - 4);
    ctx.clip();
  }

  // Row 3.1: Material
  const r31Y = y0 + padY;
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${labelFontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText('MATERIAL', c3InnerX, r31Y);
  const matText = includeMat ? massInfo.materialLabel : 'Material omitted';
  ctx.fillStyle = theme.textSecondary;
  const matFit = fitTextToWidth(
    ctx,
    matText,
    c3InnerW,
    Math.round(12 * s),
    Math.round(8.5 * s),
    (px) => `600 ${px}px "Inter", "Segoe UI", sans-serif`
  );
  if (matFit.width <= c3InnerW) {
    ctx.fillText(matFit.text, c3InnerX, r31Y + labelFontPx + Math.round(2 * s));
  } else {
    const matLines = wrapLinesToWidth(ctx, matText, c3InnerW, 2, matFit.fontPx);
    for (let i = 0; i < matLines.length; i++) {
      ctx.fillText(
        matLines[i],
        c3InnerX,
        r31Y + labelFontPx + Math.round(2 * s) + i * (matFit.fontPx + Math.round(2 * s))
      );
    }
  }

  // Row 3.2: Mass (Prominent, Untruncated)
  const r32Y = y0 + Math.round(h * 0.43);
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${labelFontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText('MASS', c3InnerX, r32Y);
  ctx.fillStyle = theme.accent;
  const massValStr = includeMat ? smartMass : 'Omitted';
  const massFit = fitTextToWidth(
    ctx,
    massValStr,
    c3InnerW,
    Math.round(16 * s),
    Math.round(10.5 * s),
    (px) => `700 ${px}px "JetBrains Mono", Consolas, monospace`
  );
  ctx.fillText(massFit.text, c3InnerX, r32Y + labelFontPx + Math.round(2 * s));

  // Row 3.3: Envelope
  const r33Y = y0 + Math.round(h * 0.71);
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${labelFontPx}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillText(`ENVELOPE (${unitId.toUpperCase()})`, c3InnerX, r33Y);
  ctx.fillStyle = theme.textPrimary;
  const envFit = fitTextToWidth(
    ctx,
    dimStr,
    c3InnerW,
    Math.round(12.5 * s),
    Math.round(8.5 * s),
    (px) => `600 ${px}px "JetBrains Mono", Consolas, monospace`
  );
  ctx.fillText(envFit.text, c3InnerX, r33Y + labelFontPx + Math.round(2 * s));
  ctx.restore();

  // --- Col 4: Standard, Projection Symbol & Metadata ---
  const c4InnerX = c4X + padX;
  const c4InnerW = Math.max(80, w4 - padX * 2);
  const symBoxW = Math.max(46, Math.round(60 * s));
  const symBoxH = Math.max(22, Math.round(28 * s));
  const symX = c4X + w4 - padX - symBoxW;
  const symY = y0 + padY;

  drawProjectionSymbol(ctx, symX, symY, symBoxW, symBoxH, projInfo.id, theme);
  ctx.fillStyle = theme.labelText;
  ctx.font = `700 ${Math.max(7.5, Math.round(8.5 * s))}px "JetBrains Mono", Consolas, monospace`;
  ctx.textAlign = 'center';
  ctx.fillText(projInfo.shortTag, symX + symBoxW * 0.5, symY + symBoxH + Math.round(2 * s));

  ctx.textAlign = 'left';
  const c4TextMaxW = Math.max(60, c4InnerW - symBoxW - Math.round(10 * s));
  const specHeaderTitle = companyName
    ? `${companyName.toUpperCase()} | ISO 7200 SPEC`
    : 'ISO 7200 TECHNICAL SPECIFICATION SHEET';
  ctx.fillStyle = theme.accent;
  const specFit = fitTextToWidth(
    ctx,
    specHeaderTitle,
    c4TextMaxW,
    Math.round(10.5 * s),
    Math.round(7.5 * s),
    (px) => `700 ${px}px "JetBrains Mono", Consolas, monospace`
  );
  ctx.fillText(specFit.text, c4InnerX, y0 + padY);

  const lineStep4 = Math.round((h - padY * 2 - Math.round(18 * s)) / 3);
  const metaRows = [
    `SCALE: ${scaleLabel} | UNITS: ${unitId.toUpperCase()} | ${projInfo.standard}`,
    `FORMAT: ${formatStandard} | ${dateStr}`,
    `DRAWN BY: ${drawnBy || '-'} | ${topologyStr}`
  ];
  ctx.fillStyle = theme.textSecondary;
  for (let i = 0; i < metaRows.length; i++) {
    const rowY = y0 + padY + Math.round(18 * s) + i * lineStep4;
    const maxW = i === 0 ? c4TextMaxW : c4InnerW;
    const fit = fitTextToWidth(
      ctx,
      metaRows[i],
      maxW,
      Math.round(11 * s),
      Math.round(8 * s),
      (px) => `500 ${px}px "JetBrains Mono", Consolas, monospace`
    );
    ctx.fillText(fit.text, c4InnerX, rowY);
  }

  // --- Col 5: QR Passport Cell ---
  let qrPayload = '';
  if (includeQR) {
    qrPayload = buildPartPassportPayload({
      customText: opts.qrText || '',
      partName: rawName,
      format: formatStandard,
      envelope: dimStr,
      mass: smartMass,
      date: dateStr
    });
    const qrPad = Math.max(8, Math.round(10 * s));
    const captionH = Math.round(14 * s);
    const qrBox = Math.max(44, Math.min(w5 - qrPad * 2, h - qrPad * 2 - captionH));
    const qrX = Math.round(c5X + (w5 - qrBox) * 0.5);
    const qrY = Math.round(y0 + Math.max(4, (h - qrBox - captionH) * 0.48));

    drawQrToCanvas(ctx, qrPayload, qrX, qrY, qrBox, {
      fgColor: theme.qrFg,
      bgColor: theme.qrBg,
      borderColor: theme.qrBorder,
      borderWidth: 1
    });

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = theme.labelText;
    ctx.font = `700 ${Math.max(7.5, Math.round(8.5 * s))}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText('SCAN SPEC', c5X + Math.round(w5 * 0.5), qrY + qrBox + Math.round(3 * s));
  }

  ctx.restore();
  return {
    footerRect: { x: x0, y: y0, w, h },
    viewportRect: opts.viewportRect || null,
    projectionStandard: projInfo.id,
    partName: rawName,
    companyName,
    drawnBy,
    revision: revisionStr,
    dimStr,
    topologyStr,
    formatStandard,
    massInfo,
    smartMass,
    hasQR: includeQR,
    qrPayload,
    hasLogo
  };
}

/**
 * Draw live 360-degree turntable telemetry HUD cleanly in the top safe zone of `viewportRect`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} targetW
 * @param {number} targetH
 * @param {ReturnType<typeof computeSheetLayoutSpec> | { viewportRect?: { x: number, y: number, w: number, h: number } }} layoutSpec
 * @param {{ frameIndex?: number, totalFrames?: number, t?: number, angleDeg?: number, explodePercent?: number }} frameMeta
 * @param {OverlayTheme | string} themeOrMode
 * @param {Record<string, any>} [options]
 */
export function drawVideoFrameHud(ctx, targetW, targetH, layoutSpec, frameMeta, themeOrMode, options = {}) {
  if (!ctx) return null;
  const opts = options && typeof options === 'object' ? options : {};
  const theme = ensureOverlayTheme(themeOrMode, opts);
  const w = Math.max(200, Math.round(Number(targetW) || 1920));
  const h = Math.max(200, Math.round(Number(targetH) || 1080));
  const vp = layoutSpec && layoutSpec.viewportRect ? layoutSpec.viewportRect : { x: 0, y: 0, w, h };

  const hudMult = resolveHudScaleMultiplier(opts.hudScale);
  const s = Math.max(w / 1280, 0.85) * hudMult;
  const pad = Math.round(18 * s);
  const fontPx = Math.max(10, Math.round(11 * s));

  const meta = frameMeta && typeof frameMeta === 'object' ? frameMeta : {};
  const rawAngle = Math.round(Number(meta.angleDeg) || 0) % 360;
  const angleDeg = rawAngle < 0 ? rawAngle + 360 : rawAngle;
  const anglePadded = String(angleDeg).padStart(3, '0');
  const explodePct = Math.max(0, Math.round(Number(meta.explodePercent) || 0));
  const progress = Math.max(0, Math.min(1, Number(meta.t) || 0));

  const telemetryText =
    explodePct > 0
      ? `EXPLODE ${explodePct}% • ${anglePadded}°`
      : `360° TURNTABLE • ${anglePadded}°`;

  ctx.save();
  ctx.font = `700 ${fontPx}px "JetBrains Mono", Consolas, monospace`;

  // Optional compact top-left REV/part pill
  const partLabel = String(opts.partName || '').trim();
  const revLabel = String(opts.revision || '').trim();
  if (opts.showPartPill !== false && (partLabel || revLabel)) {
    const pillText = revLabel && partLabel ? `${revLabel} | ${partLabel}` : partLabel || revLabel;
    const maxLeftW = Math.round(vp.w * 0.42);
    const pillH = Math.round(28 * s);
    const fitLeft = fitTextToWidth(ctx, pillText, maxLeftW - Math.round(20 * s), fontPx, 9, (px) => `600 ${px}px "Inter", "Segoe UI", sans-serif`);
    const leftW = Math.min(maxLeftW, Math.round(fitLeft.width + Math.round(22 * s)));
    const lx = vp.x + pad;
    const ly = vp.y + pad;

    ctx.fillStyle = theme.panelTranslucent;
    ctx.fillRect(lx, ly, leftW, pillH);
    ctx.strokeStyle = theme.frameBorder;
    ctx.lineWidth = 1;
    ctx.strokeRect(lx, ly, leftW, pillH);
    ctx.fillStyle = theme.accent;
    ctx.fillRect(lx, ly, Math.max(3, Math.round(3 * s)), pillH);

    ctx.fillStyle = theme.textPrimary;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fitLeft.text, lx + Math.round(10 * s), ly + pillH * 0.5);
  }

  // Top-right turntable progress + angle readout pill
  ctx.font = `700 ${fontPx}px "JetBrains Mono", Consolas, monospace`;
  const textW = measureTextWidth(ctx, telemetryText, fontPx);
  const pillW = Math.round(textW + 26 * s);
  const pillH = Math.round(30 * s);
  const rx = vp.x + vp.w - pad - pillW;
  const ry = vp.y + pad;

  ctx.fillStyle = theme.panelTranslucent;
  ctx.fillRect(rx, ry, pillW, pillH);
  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = 1;
  ctx.strokeRect(rx, ry, pillW, pillH);

  ctx.fillStyle = theme.textPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(telemetryText, rx + pillW * 0.5, ry + Math.round((pillH - 3) * 0.5));

  // Progress bar along bottom edge of pill
  const trackH = Math.max(2, Math.round(3 * s));
  ctx.fillStyle = theme.scaleTrackAlt;
  ctx.fillRect(rx, ry + pillH - trackH, pillW, trackH);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(rx, ry + pillH - trackH, Math.round(pillW * progress), trackH);

  ctx.restore();
  return { angleDeg, explodePercent: explodePct, progress, text: telemetryText };
}

/**
 * Draw calibrated real-world scale bar with crisp tabular numerals inside `viewportRect`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {OverlayTheme | string} themeOrMode
 * @param {any} [opts]
 */
export function drawDynamicScaleBar(ctx, w, h, themeOrMode, opts = {}) {
  if (!ctx) return null;
  const options = opts && typeof opts === 'object' ? opts : {};
  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const vp = options.viewportRect || { x: 0, y: 0, w: targetW, h: targetH };
  const hudMult = resolveHudScaleMultiplier(options.hudScale);
  const uiScale = Math.max(targetW / 1280, 1.0) * Math.min(1.12, Math.max(0.88, hudMult));
  const theme = ensureOverlayTheme(themeOrMode, options);
  const spec = computeScaleBarSpec(
    vp.w || targetW,
    vp.h || targetH,
    options.camera,
    options.controls,
    options.unit || cadStore.get('currentUnit')
  );

  const pad = Math.round(18 * uiScale);
  const barW = Math.min(spec.pixelLength, Math.max(48, vp.w - pad * 3));
  const barH = Math.max(5, Math.round(6 * uiScale));
  const boxW = barW + Math.round(32 * uiScale);
  const boxH = Math.round(40 * uiScale);
  const x0 = vp.x + pad;
  const y0 = vp.y + vp.h - boxH - pad;

  ctx.save();
  ctx.fillStyle = theme.panelTranslucent;
  ctx.fillRect(x0, y0, boxW, boxH);
  ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
  ctx.strokeStyle = theme.frameBorder;
  ctx.strokeRect(x0, y0, boxW, boxH);

  const bx = x0 + Math.round(16 * uiScale);
  const by = y0 + Math.round(25 * uiScale);
  ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
  ctx.fillStyle = theme.textMuted;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('SCALE', bx, y0 + Math.round(7 * uiScale));
  ctx.fillStyle = theme.textPrimary;
  ctx.textAlign = 'right';
  ctx.fillText(spec.label, bx + barW, y0 + Math.round(7 * uiScale));

  const segCount = 4;
  const segW = barW / segCount;
  for (let i = 0; i < segCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? theme.accent : theme.scaleTrackAlt;
    ctx.fillRect(Math.round(bx + i * segW), by, Math.ceil(segW), barH);
  }
  ctx.strokeStyle = theme.textPrimary;
  ctx.strokeRect(bx, by, barW, barH);
  ctx.restore();
  return Object.assign({}, spec, { rect: { x: x0, y: y0, w: boxW, h: boxH } });
}

/**
 * Draw clean top-left engineering review callout banner.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {string} text
 * @param {OverlayTheme | string} themeOrMode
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
 * @param {OverlayTheme | string} themeOrMode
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
 * @param {OverlayTheme | string} themeOrMode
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
 * Compute aspect-contained draw rectangle for a logo inside `(boxX, boxY, boxW, boxH)`.
 * @param {any} img
 * @param {number} boxX
 * @param {number} boxY
 * @param {number} boxW
 * @param {number} boxH
 */
function computeLogoDrawRect(img, boxX, boxY, boxW, boxH) {
  if (!img) return null;
  const rawW = Number(img.naturalWidth || img.videoWidth || img.width || 0);
  const rawH = Number(img.naturalHeight || img.videoHeight || img.height || 0);
  if (!(rawW > 0 && rawH > 0)) return null;

  const scale = Math.min(boxW / rawW, boxH / rawH);
  const drawW = Math.max(1, Math.round(rawW * scale));
  const drawH = Math.max(1, Math.round(rawH * scale));
  const dx = Math.round(boxX + (boxW - drawW) * 0.5);
  const dy = Math.round(boxY + (boxH - drawH) * 0.5);
  return { dx, dy, drawW, drawH };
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
  const rect = computeLogoDrawRect(img, boxX, boxY, boxW, boxH);
  if (!rect) return false;
  ctx.drawImage(img, rect.dx, rect.dy, rect.drawW, rect.drawH);
  return true;
}

/**
 * Draw upgraded floating bottom-right engineering spec card when `layoutStyle === 'floating_card'`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ x: number, y: number, w: number, h: number }} cardRect
 * @param {OverlayTheme} theme
 * @param {Record<string, any>} opts
 */
function drawFloatingSpecCard(ctx, cardRect, theme, opts) {
  const hudMult = resolveHudScaleMultiplier(opts.hudScale);
  const s = Math.max(cardRect.w / 620, 0.8) * Math.min(1.12, Math.max(0.86, hudMult));
  const unitId = getUnitMeta(opts.unit || cadStore.get('currentUnit') || 'mm').id;
  const unitMeta = getUnitMeta(unitId);

  const rawName = String(
    opts.partName || opts.fileName || cadStore.get('currentLoadedModelName') || 'CAD_Model'
  ).trim();
  const dateStr = String(opts.date || new Date().toISOString().slice(0, 10)).trim();
  const revisionStr = String(opts.revision || 'REV A').trim();
  const companyName = String(opts.companyName || '').trim();
  const drawnBy = String(opts.drawnBy || opts.engineer || '').trim();
  const customNote = String(opts.note !== undefined ? opts.note : opts.calloutText || '').trim();
  const scaleLabel = String(opts.scaleLabel || 'NTS').trim();

  const physProps = opts.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const bodies = opts.bodies || cadStore.get('modelBodies') || [];
  const visMetrics = resolveVisibleEnvelopeAndTriangles(bodies, physProps, opts);
  const dimStr =
    opts.dimStr || (visMetrics.bbox ? formatBoundingEnvelope(visMetrics.bbox, unitId) : 'Bounding: -');
  const massInfo = computeAssemblyMassAndMaterial(bodies, physProps, Object.assign({}, opts, { unit: unitId }));
  const smartMass =
    unitMeta.system === 'imperial'
      ? massInfo.massLabel
      : formatSmartMassDisplay(massInfo.totalMassGrams, massInfo.massLabel);
  const visibleCount = visMetrics.visibleBodyCount || massInfo.visibleBodyCount || (bodies.length > 0 ? bodies.length : 1);
  const triNum = Math.round(visMetrics.triangles || 0).toLocaleString();
  const topologyStr = `${visibleCount} Solid${visibleCount > 1 ? 's' : ''} | ${triNum} Tri`;
  const formatStandard = resolveCadFormatStandard(opts.format);
  const includeMat = opts.includeMat !== undefined ? Boolean(opts.includeMat) : true;
  const includeQR = Boolean(opts.includeQR);
  const projInfo = resolveProjectionStandardMeta(opts.projectionStandard);

  const tbX = Math.round(cardRect.x);
  const tbY = Math.round(cardRect.y);
  const totalTbW = Math.round(cardRect.w);
  const tbH = Math.round(cardRect.h);
  const headerH = Math.round(Math.min(40 * s, tbH * 0.24));
  const qrCellW = includeQR ? Math.min(Math.round(tbH * 0.88), Math.round(totalTbW * 0.25)) : 0;
  const actualMainW = totalTbW - qrCellW;

  ctx.save();
  ctx.fillStyle = theme.panelTranslucent;
  ctx.fillRect(tbX, tbY, totalTbW, tbH);
  ctx.fillStyle = theme.headerBg;
  ctx.fillRect(tbX, tbY, actualMainW, headerH);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(tbX, tbY, Math.max(3, Math.round(4 * s)), headerH);
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = Math.max(1, Math.round(1.2 * s));
  ctx.strokeRect(tbX, tbY, totalTbW, tbH);

  let titleStartX = tbX + Math.round(12 * s);
  let hasLogo = false;
  if (opts.logoImage) {
    const logoBoxW = Math.round(44 * s);
    const logoBoxH = Math.max(26, Math.round(headerH * 0.78));
    const logoX = tbX + Math.round(10 * s);
    const logoY = tbY + Math.round((headerH - logoBoxH) * 0.5);
    const needsLightBacking = !theme.isLight ? detectDarkLogoNeedsLightBacking(opts.logoImage) : false;
    if (!theme.isLight && needsLightBacking !== false) {
      ctx.fillStyle = needsLightBacking === true ? '#FFFFFF' : 'rgba(248, 250, 252, 0.14)';
      fillRoundedRectSafe(ctx, logoX - 2, logoY - 2, logoBoxW + 4, logoBoxH + 4, 4);
    }
    hasLogo = drawAspectContainedLogo(ctx, opts.logoImage, logoX, logoY, logoBoxW, logoBoxH);
    if (hasLogo) {
      titleStartX = logoX + logoBoxW + Math.round(10 * s);
    }
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.accent;
  const headerTitle = companyName
    ? `${companyName.toUpperCase()} | ISO 7200 SPEC`
    : 'ISO 7200 TECHNICAL SPECIFICATION SHEET';
  const hdrFit = fitTextToWidth(
    ctx,
    headerTitle,
    Math.max(80, actualMainW - (titleStartX - tbX) - Math.round(110 * s)),
    Math.round(11 * s),
    8,
    (px) => `700 ${px}px "JetBrains Mono", Consolas, monospace`
  );
  ctx.fillText(hdrFit.text, titleStartX, tbY + headerH * 0.5);

  const symW = Math.round(36 * s);
  const symH = Math.round(headerH * 0.68);
  drawProjectionSymbol(ctx, tbX + actualMainW - symW - Math.round(8 * s), tbY + (headerH - symH) * 0.5, symW, symH, projInfo.id, theme);

  const bodyH = tbH - headerH;
  const rowH = bodyH / 3;
  const colSplitX = tbX + Math.round(actualMainW * 0.54);

  ctx.strokeStyle = theme.frameBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let r = 0; r <= 2; r++) {
    const ry = tbY + headerH + r * rowH;
    ctx.moveTo(tbX, ry);
    ctx.lineTo(tbX + actualMainW, ry);
  }
  ctx.moveTo(colSplitX, tbY + headerH);
  ctx.lineTo(colSplitX, tbY + tbH);
  if (includeQR) {
    ctx.moveTo(tbX + actualMainW, tbY);
    ctx.lineTo(tbX + actualMainW, tbY + tbH);
  }
  ctx.stroke();

  const drawCardCell = (
    /** @type {number} */ cx,
    /** @type {number} */ cy,
    /** @type {number} */ cw,
    /** @type {string} */ label,
    /** @type {string} */ val,
    /** @type {boolean} */ accentVal
  ) => {
    const padX = Math.round(10 * s);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = theme.labelText;
    ctx.font = `700 ${Math.max(8, Math.round(8.5 * s))}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText(label, cx + padX, cy + Math.round(5 * s));
    ctx.fillStyle = accentVal ? theme.accent : theme.textPrimary;
    const fit = fitTextToWidth(
      ctx,
      val,
      Math.max(40, cw - padX * 2),
      Math.round(12 * s),
      8,
      (px) => `600 ${px}px "JetBrains Mono", Consolas, monospace`
    );
    ctx.fillText(fit.text, cx + padX, cy + Math.round(16 * s));
  };

  const c1W = colSplitX - tbX;
  const c2W = tbX + actualMainW - colSplitX;
  const r1Y = tbY + headerH;
  const r2Y = r1Y + rowH;
  const r3Y = r2Y + rowH;

  drawCardCell(tbX, r1Y, c1W, 'PART / ASSEMBLY', rawName, false);
  drawCardCell(colSplitX, r1Y, c2W, `FORMAT | ${projInfo.shortTag}`, `${formatStandard} | ${scaleLabel}`, false);
  drawCardCell(tbX, r2Y, c1W, `ENVELOPE (${unitId.toUpperCase()})`, dimStr, false);
  drawCardCell(colSplitX, r2Y, c2W, 'MASS', includeMat ? smartMass : 'Omitted', true);
  drawCardCell(tbX, r3Y, c1W, 'MATERIAL', includeMat ? massInfo.materialLabel : 'Material omitted', false);
  drawCardCell(
    colSplitX,
    r3Y,
    c2W,
    'DRAWN / REV',
    `${drawnBy || '-'} | ${customNote ? `${revisionStr} (${customNote})` : `${dateStr} | ${revisionStr}`}`,
    false
  );

  let qrPayload = '';
  if (includeQR) {
    qrPayload = buildPartPassportPayload({
      customText: opts.qrText || '',
      partName: rawName,
      format: formatStandard,
      envelope: dimStr,
      mass: smartMass,
      date: dateStr
    });
    const qrCellX = tbX + actualMainW;
    const qrPad = Math.round(10 * s);
    const captionH = Math.round(14 * s);
    const qrBox = Math.max(40, Math.min(qrCellW - qrPad * 2, tbH - qrPad * 2 - captionH));
    const qrX = Math.round(qrCellX + (qrCellW - qrBox) * 0.5);
    const qrY = Math.round(tbY + (tbH - qrBox - captionH) * 0.48);

    drawQrToCanvas(ctx, qrPayload, qrX, qrY, qrBox, {
      fgColor: theme.qrFg,
      bgColor: theme.qrBg,
      borderColor: theme.qrBorder,
      borderWidth: 1
    });

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = theme.labelText;
    ctx.font = `700 ${Math.round(8 * s)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText('SCAN SPEC', qrCellX + Math.round(qrCellW * 0.5), qrY + qrBox + Math.round(3 * s));
  }

  ctx.restore();
  return {
    mode: 'spec_sheet',
    theme,
    bounds: { x: tbX, y: tbY, w: totalTbW, h: tbH },
    partName: rawName,
    companyName,
    drawnBy,
    revision: revisionStr,
    dimStr,
    topologyStr,
    formatStandard,
    massInfo,
    smartMass,
    hasQR: includeQR,
    qrPayload,
    hasLogo
  };
}

/**
 * Draw the upgraded ISO 7200 Spec Sheet / Review / Badge overlays on the composition canvas.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} w
 * @param {number} h
 * @param {OverlayTheme | string} themeOrMode
 * @param {Record<string, any>} [opts]
 */
export function drawEngineeringTitleBlock(ctx, w, h, themeOrMode, opts = {}) {
  if (!ctx) return null;
  const options = opts && typeof opts === 'object' ? opts : {};
  const targetW = Math.max(200, Math.round(Number(w) || 1920));
  const targetH = Math.max(200, Math.round(Number(h) || 1080));
  const sheetThemeObj = resolveCaptureSheetTheme(
    themeOrMode,
    options.sheetTheme || 'match',
    Boolean(options.realViewPresetIsLight)
  );
  const activeTbMode = String(options.titleBlockMode || 'full').trim().toLowerCase();
  const projInfo = resolveProjectionStandardMeta(options.projectionStandard);
  const layoutSpec =
    options.layoutSpec ||
    computeSheetLayoutSpec(targetW, targetH, {
      titleBlockMode: activeTbMode,
      is4View: Boolean(options.is4View),
      isVideo: Boolean(options.isVideo),
      layoutStyle: options.layoutStyle || 'architectural_strip',
      hudScale: options.hudScale || 'standard',
      includeBorder: options.includeBorder,
      sheetTheme: options.sheetTheme
    });

  const watermarkDrawn = drawWatermarkOverlay(
    ctx,
    targetW,
    targetH,
    options.watermark,
    sheetThemeObj
  );

  if (
    activeTbMode === 'none' ||
    activeTbMode === 'clean' ||
    activeTbMode === 'studio' ||
    layoutSpec.layoutStyle === 'clean_studio'
  ) {
    if (options.includeQR === true) {
      const badge = drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', sheetThemeObj, options);
      return {
        mode: activeTbMode,
        theme: sheetThemeObj,
        layoutSpec,
        viewportRect: layoutSpec.viewportRect,
        footerRect: null,
        projectionStandard: projInfo.id,
        qrBadge: badge,
        watermarkDrawn
      };
    }
    return {
      mode: layoutSpec.layoutStyle === 'clean_studio' && activeTbMode === 'full' ? 'clean_studio' : activeTbMode,
      theme: sheetThemeObj,
      layoutSpec,
      viewportRect: layoutSpec.viewportRect,
      footerRect: null,
      projectionStandard: projInfo.id,
      watermarkDrawn
    };
  }

  if (activeTbMode === 'badge') {
    const scaleSpec = options.includeScaleBar
      ? drawDynamicScaleBar(ctx, targetW, targetH, sheetThemeObj, Object.assign({}, options, { viewportRect: layoutSpec.viewportRect }))
      : null;
    const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, options.calloutText || '', sheetThemeObj);
    const qrBadge = drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', sheetThemeObj, options);
    return {
      mode: 'badge',
      theme: sheetThemeObj,
      layoutSpec,
      viewportRect: layoutSpec.viewportRect,
      footerRect: null,
      projectionStandard: projInfo.id,
      scaleBar: scaleSpec,
      drewCallout,
      qrBadge,
      watermarkDrawn
    };
  }

  if (activeTbMode === 'review') {
    const scaleSpec =
      options.includeScaleBar !== false
        ? drawDynamicScaleBar(ctx, targetW, targetH, sheetThemeObj, Object.assign({}, options, { viewportRect: layoutSpec.viewportRect }))
        : null;
    const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, options.calloutText || '', sheetThemeObj);
    const qrBadge =
      options.includeQR === true
        ? drawQrPassportCornerBadge(ctx, targetW, targetH, options.qrText || '', sheetThemeObj, options)
        : null;
    return {
      mode: 'review',
      theme: sheetThemeObj,
      layoutSpec,
      viewportRect: layoutSpec.viewportRect,
      footerRect: null,
      projectionStandard: projInfo.id,
      scaleBar: scaleSpec,
      drewCallout,
      qrBadge,
      watermarkDrawn
    };
  }

  if (layoutSpec.layoutStyle === 'architectural_strip' && layoutSpec.footerRect) {
    if (options.is4View && options.skipBorderDraw !== true) {
      drawSheetBorderAndGrid(ctx, targetW, targetH, layoutSpec, sheetThemeObj);
    } else if (!options.is4View && options.includeBorder !== false) {
      ctx.save();
      ctx.strokeStyle = sheetThemeObj.frameBorder;
      ctx.lineWidth = Math.max(1, Math.round(targetW / 1400));
      ctx.strokeRect(
        layoutSpec.viewportRect.x + 0.5,
        layoutSpec.viewportRect.y + 0.5,
        layoutSpec.viewportRect.w - 1,
        layoutSpec.viewportRect.h - 1
      );
      ctx.restore();
    }

    if (options.includeScaleBar !== false) {
      drawDynamicScaleBar(
        ctx,
        targetW,
        targetH,
        sheetThemeObj,
        Object.assign({}, options, { viewportRect: layoutSpec.viewportRect })
      );
    }

    const footerRes = drawArchitecturalFooterBar(
      ctx,
      layoutSpec.footerRect,
      sheetThemeObj,
      Object.assign({}, options, {
        projectionStandard: projInfo.id,
        viewportRect: layoutSpec.viewportRect
      })
    );

    return {
      mode: 'spec_sheet',
      theme: sheetThemeObj,
      layoutSpec,
      bounds: layoutSpec.footerRect,
      footerRect: layoutSpec.footerRect,
      viewportRect: layoutSpec.viewportRect,
      projectionStandard: projInfo.id,
      partName: footerRes.partName,
      companyName: footerRes.companyName,
      drawnBy: footerRes.drawnBy,
      revision: footerRes.revision,
      dimStr: footerRes.dimStr,
      topologyStr: footerRes.topologyStr,
      formatStandard: footerRes.formatStandard,
      massInfo: footerRes.massInfo,
      smartMass: footerRes.smartMass,
      hasQR: footerRes.hasQR,
      qrPayload: footerRes.qrPayload,
      hasLogo: footerRes.hasLogo,
      watermarkDrawn
    };
  }

  // Floating card fallback layout
  const cardRect =
    layoutSpec.cardRect ||
    computeSheetLayoutSpec(targetW, targetH, {
      titleBlockMode: 'full',
      layoutStyle: 'floating_card',
      hudScale: options.hudScale
    }).cardRect;

  ctx.save();
  const frameMargin = Math.round(16 * Math.max(targetW / 1280, 1));
  ctx.strokeStyle = sheetThemeObj.frameBorder;
  ctx.lineWidth = Math.max(1, Math.round(targetW / 1400));
  ctx.strokeRect(frameMargin, frameMargin, targetW - frameMargin * 2, targetH - frameMargin * 2);
  ctx.restore();

  if (options.includeScaleBar !== false) {
    drawDynamicScaleBar(
      ctx,
      targetW,
      targetH,
      sheetThemeObj,
      Object.assign({}, options, { viewportRect: layoutSpec.viewportRect })
    );
  }
  const customNote = String(options.note !== undefined ? options.note : options.calloutText || '').trim();
  if (customNote && !customNote.startsWith('http') && !options.is4View) {
    drawReviewCalloutBanner(ctx, targetW, targetH, customNote, sheetThemeObj);
  }

  const cardRes = drawFloatingSpecCard(ctx, cardRect, sheetThemeObj, Object.assign({}, options, { projectionStandard: projInfo.id }));
  return Object.assign({}, cardRes, {
    layoutSpec,
    footerRect: null,
    viewportRect: layoutSpec.viewportRect,
    projectionStandard: projInfo.id,
    watermarkDrawn
  });
}
