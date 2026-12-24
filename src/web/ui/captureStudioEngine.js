/**
 * QuickLook CAD Studio v4.5 - Capture Studio Pro Engine (ES module)
 *
 * Native RealView v3 + GTAO bilateral SSAO + 2048px Reflector + Alpha Shadow-Catcher,
 * decoupled Backdrop/Lighting controls, 4 One-Click Smart Presets, offline ISO 18004 QR
 * passport & client branding overlays (captureOverlays.js), live quick preview,
 * 360-degree RealView turntable video (.webm), and 5-angle client shot pack (.zip).
 */

import * as THREE from 'three';
import { cadStore, convertFromMm, getUnitMeta } from '../core/cadStore.js';
import { sanitizeFilename } from '../core/sanitize.js';
import { createBrandingStore } from '../core/brandingStore.js';
import {
  SHEET_LAYOUT_STYLES,
  HUD_SCALE_TIERS,
  SHEET_THEMES_CAPTURE,
  PROJECTION_STANDARDS,
  resolveOverlayTheme,
  resolveCaptureSheetTheme,
  computeSheetLayoutSpec,
  formatBoundingEnvelope,
  computeAssemblyMassAndMaterial,
  resolveCadFormatStandard,
  computeScaleBarSpec,
  drawStudioBackdrop,
  drawProjectionSymbol,
  drawSheetBorderAndGrid,
  drawOverallViewDimensions,
  drawArchitecturalFooterBar,
  drawVideoFrameHud,
  drawDynamicScaleBar as overlayDrawDynamicScaleBar,
  drawReviewCalloutBanner as overlayDrawReviewCalloutBanner,
  drawWatermarkOverlay,
  drawQrPassportCornerBadge,
  drawEngineeringTitleBlock as overlayDrawEngineeringTitleBlock
} from './captureOverlays.js';
import { createTurntableRecorder } from '../tools/turntableRecorder.js';
import { exportClientShotPack } from '../tools/shotPackExporter.js';

export {
  SHEET_LAYOUT_STYLES,
  HUD_SCALE_TIERS,
  SHEET_THEMES_CAPTURE,
  PROJECTION_STANDARDS,
  resolveOverlayTheme,
  resolveCaptureSheetTheme,
  computeSheetLayoutSpec,
  formatBoundingEnvelope,
  computeAssemblyMassAndMaterial,
  resolveCadFormatStandard,
  computeScaleBarSpec,
  drawStudioBackdrop,
  drawProjectionSymbol,
  drawSheetBorderAndGrid,
  drawOverallViewDimensions,
  drawArchitecturalFooterBar,
  drawVideoFrameHud,
  drawWatermarkOverlay,
  drawQrPassportCornerBadge
};

export const ASPECT_RATIOS = Object.freeze({
  free: null,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  '1:1': 1.0,
  a3: 420 / 297,
  a4: 297 / 210
});

export const FORMAT_MIME_MAP = Object.freeze({
  png: { mime: 'image/png', ext: 'png' },
  jpeg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
  jpg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
  webp: { mime: 'image/webp', ext: 'webp', quality: 0.95 }
});

export const STUDIO_SMART_PRESETS = Object.freeze({
  client_studio: Object.freeze({
    id: 'client_studio',
    buttonId: 'snap-preset-studio',
    label: 'Studio',
    snapExportMode: 'realview',
    snapTitleBlockMode: 'none',
    snapUseRealView: 'on',
    snapExportScale: 2,
    snapExportFormat: 'png',
    snapExport4View: false,
    snapSheetTheme: 'match'
  }),
  cutout_png: Object.freeze({
    id: 'cutout_png',
    buttonId: 'snap-preset-cutout',
    label: 'Cutout PNG',
    snapExportMode: 'transparent',
    snapTitleBlockMode: 'none',
    snapUseRealView: 'on',
    snapExportIncludeShadow: true,
    snapExportScale: 2,
    snapExportFormat: 'png',
    snapExport4View: false,
    snapSheetTheme: 'match'
  }),
  review_shot: Object.freeze({
    id: 'review_shot',
    buttonId: 'snap-preset-review',
    label: 'Review Shot',
    snapExportMode: 'realview',
    snapTitleBlockMode: 'review',
    snapUseRealView: 'on',
    snapExportIncludeScaleBar: true,
    snapExportIncludeDims: true,
    snapExportScale: 2,
    snapExport4View: false,
    snapSheetTheme: 'match'
  })
});

const RV_LIGHTING_BUTTON_IDS = Object.freeze({
  auto: 'snap-rv-auto',
  on: 'snap-rv-on',
  off: 'snap-rv-off'
});
const PROJ_STD_BUTTON_IDS = Object.freeze({
  iso: 'snap-proj-iso',
  asme: 'snap-proj-asme'
});
const SHEET_LAYOUT_BUTTON_IDS = Object.freeze({
  architectural_strip: 'snap-layout-strip',
  floating_card: 'snap-layout-card',
  clean_studio: 'snap-layout-clean'
});
const HUD_SCALE_BUTTON_IDS = Object.freeze({
  compact: 'snap-hud-compact',
  standard: 'snap-hud-standard',
  presentation: 'snap-hud-presentation'
});
const SHEET_THEME_BUTTON_IDS = Object.freeze({
  match: 'snap-stheme-match',
  dark_studio: 'snap-stheme-dark',
  light_paper: 'snap-stheme-light'
});
const VIDEO_OVERLAY_BUTTON_IDS = Object.freeze({
  architectural_strip: 'snap-voverlay-strip',
  floating_card: 'snap-voverlay-card',
  clean_studio: 'snap-voverlay-clean',
  off: 'snap-voverlay-off'
});

const VALID_BACKDROP_MODES = new Set(['realview', 'transparent', 'dark', 'white', 'blueprint', 'custom']);
const VALID_RV_LIGHTING = new Set(['auto', 'on', 'off']);
const VALID_RV_PRESETS = new Set([
  'match',
  'sw_studio_light',
  'industrial_dark',
  'showroom',
  'warm_workshop',
  'white_cyclorama'
]);
const VALID_PROJECTION_STANDARDS = new Set(['iso', 'asme']);
const VALID_SHEET_LAYOUTS = new Set(['architectural_strip', 'floating_card', 'clean_studio']);
const VALID_HUD_SCALES = new Set(['compact', 'standard', 'presentation']);
const VALID_SHEET_THEMES = new Set(['match', 'dark_studio', 'light_paper']);
const VALID_VIDEO_OVERLAYS = new Set(['architectural_strip', 'floating_card', 'clean_studio', 'off']);

const ISO_5455_SCALES = [50, 20, 10, 5, 2, 1, 0.5, 0.4, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002];

/**
 * Snap a raw ratio to a standard ISO 5455 scale string (`1:1`, `1:2`, `1:2.5`, `2:1`, etc.).
 * @param {number} rawRatio
 */
function snapIso5455ScaleLabel(rawRatio) {
  const r = isFinite(rawRatio) && rawRatio > 0 ? rawRatio : 1;
  let chosen = ISO_5455_SCALES[ISO_5455_SCALES.length - 1];
  for (let i = 0; i < ISO_5455_SCALES.length; i++) {
    if (ISO_5455_SCALES[i] <= r * 1.12) {
      chosen = ISO_5455_SCALES[i];
      break;
    }
  }
  if (chosen >= 1) return `${chosen}:1`;
  if (Math.abs(1 / chosen - 2.5) < 0.05) return '1:2.5';
  return `1:${Math.round(1 / chosen)}`;
}

/**
 * Compute world-space bounding box of model geometry excluding RealView floor/shadow/helper meshes.
 * @param {any} sceneObj
 * @param {any} modelGroup
 * @param {any} physProps
 * @param {THREE.Vector3} fallbackCenter
 */
function computeCleanModelBox(sceneObj, modelGroup, physProps, fallbackCenter) {
  const excludedNames = new Set([
    'realview_floor_reflector',
    'realview_floor_disc',
    'realview_ground_shadow_plane',
    'ground_contact_shadow',
    'grid_helper',
    'section_gizmo',
    'section_plane_helper'
  ]);
  const box = new THREE.Box3();
  const root = modelGroup || sceneObj;
  if (root && typeof root.traverse === 'function') {
    root.traverse((/** @type {any} */ obj) => {
      if (!obj || !obj.isMesh || !obj.visible || !obj.geometry) return;
      const nm = String(obj.name || '').toLowerCase();
      if (excludedNames.has(nm) || obj.userData?.isHelper || obj.userData?.isShadowPlane) return;
      box.expandByObject(obj);
    });
  }
  if (box.isEmpty() && physProps && physProps.bbox) {
    const b = physProps.bbox;
    const x = Math.abs(Number(b.x)) || 100;
    const y = Math.abs(Number(b.y)) || 80;
    const z = Math.abs(Number(b.z)) || 60;
    const c = fallbackCenter || new THREE.Vector3(0, 0, 0);
    box.setFromCenterAndSize(c, new THREE.Vector3(x, y, z));
  }
  return box;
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
 * Format byte size cleanly for preview badge.
 * @param {number} bytes
 */
function formatEstimatedBytes(bytes) {
  const b = Math.max(0, Number(bytes) || 0);
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} B`;
}

/**
 * Extract normalized SolidWorks/CAD metadata fields when present in cadStore.
 * @param {any} swMeta
 */
export function extractSwMetadataSeeds(swMeta) {
  if (!swMeta || typeof swMeta !== 'object') return {};
  /** @type {Record<string, string>} */
  const customMap = {};
  if (Array.isArray(swMeta.customProperties)) {
    for (const entry of swMeta.customProperties) {
      if (!entry || typeof entry !== 'object') continue;
      const rawName = String(entry.name || entry.key || '').trim();
      const rawVal = entry.value !== undefined && entry.value !== null ? String(entry.value).trim() : '';
      if (!rawName || !rawVal) continue;
      if (!customMap[rawName]) customMap[rawName] = rawVal;
      const lower = rawName.toLowerCase();
      if (!customMap[lower]) customMap[lower] = rawVal;
    }
  } else if (swMeta.customProperties && typeof swMeta.customProperties === 'object') {
    for (const [k, v] of Object.entries(swMeta.customProperties)) {
      if (v === undefined || v === null) continue;
      const s = String(v).trim();
      if (!s) continue;
      customMap[k] = s;
      customMap[k.toLowerCase()] = s;
    }
  }
  const pick = (/** @type {string[]} */ keys) => {
    for (const k of keys) {
      const direct = swMeta[k];
      if (typeof direct === 'string' && direct.trim()) return direct.trim();
      const fromCustom = customMap[k] || customMap[k.toLowerCase()];
      if (typeof fromCustom === 'string' && fromCustom.trim()) return fromCustom.trim();
    }
    return '';
  };
  return {
    partName: pick(['partName', 'PartName', 'title', 'Title', 'PartNo', 'partNo', 'Number', 'DocumentName']),
    companyName: pick(['companyName', 'CompanyName', 'Company', 'Organization']),
    engineerName: pick(['engineerName', 'drawnBy', 'DrawnBy', 'Author', 'author', 'Engineer']),
    revision: pick(['revision', 'Revision', 'Rev']),
    description: pick(['description', 'Description', 'Subject']),
    material: pick(['material', 'Material'])
  };
}

/**
 * Compute exact 8-corner oriented bounding box camera framing inside the active safe zone.
 * Ensures zero corners dip beneath the bottom ISO 7200 footer strip or floating title card.
 * Pure, unit-testable helper with zero DOM mutation.
 *
 * @param {THREE.Box3} box
 * @param {any} camera
 * @param {THREE.Vector3} viewDir
 * @param {THREE.Vector3 | null | undefined} camUp
 * @param {{ footerRatio?: number, layoutStyle?: string, safeCameraShift?: { offsetX?: number, offsetY?: number } } | null | undefined} layoutSpec
 * @param {{
 *   paddingFraction?: number,
 *   aspectRatio?: number,
 *   targetW?: number,
 *   targetH?: number,
 *   viewportAspect?: number,
 *   isSnapshotActive?: boolean
 * }} [options]
 */
export function computeCaptureSafeZoneFrame(box, camera, viewDir, camUp, layoutSpec, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const spec = layoutSpec && typeof layoutSpec === 'object' ? layoutSpec : {};
  const center = box.getCenter(new THREE.Vector3());

  const vDir = viewDir && typeof viewDir.clone === 'function' ? viewDir.clone() : new THREE.Vector3(1, 0.85, 1);
  if (vDir.lengthSq() < 1e-8) vDir.set(1, 0.85, 1);
  vDir.normalize();

  const upHint = camUp && typeof camUp.clone === 'function' ? camUp.clone() : new THREE.Vector3(0, 1, 0);
  if (upHint.lengthSq() < 1e-8) upHint.set(0, 1, 0);
  upHint.normalize();

  // Right-handed camera basis: camRight (+X) = upHint x viewDir (+Z), orthoUp (+Y) = viewDir x camRight
  const camRight = new THREE.Vector3().crossVectors(upHint, vDir);
  if (camRight.lengthSq() < 1e-6) {
    const fallback = Math.abs(vDir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    camRight.crossVectors(fallback, vDir);
  }
  camRight.normalize();
  const orthoUp = new THREE.Vector3().crossVectors(vDir, camRight).normalize();

  const xs = [box.min.x, box.max.x];
  const ys = [box.min.y, box.max.y];
  const zs = [box.min.z, box.max.z];
  const cornerVec = new THREE.Vector3();

  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minW = Infinity, maxW = -Infinity;
  for (let ix = 0; ix < 2; ix++) {
    for (let iy = 0; iy < 2; iy++) {
      for (let iz = 0; iz < 2; iz++) {
        cornerVec.set(xs[ix] - center.x, ys[iy] - center.y, zs[iz] - center.z);
        const u = cornerVec.dot(camRight);
        const v = cornerVec.dot(orthoUp);
        const w = cornerVec.dot(vDir);
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
      }
    }
  }

  const projW = Math.max(0.1, maxU - minU);
  const projH = Math.max(0.1, maxV - minV);
  const projDepth = Math.max(0, maxW - minW);

  const layoutStyle = String(spec.layoutStyle || 'clean_studio').toLowerCase();
  const footerRatio = Math.max(0, Math.min(0.45, Number(spec.footerRatio) || 0));
  const safeShift = spec.safeCameraShift || { offsetX: 0, offsetY: 0 };

  let topRatio = 0;
  let bottomRatio = 0;
  let leftRatio = 0;
  let rightRatio = 0;

  if (footerRatio > 0) {
    bottomRatio = footerRatio;
    topRatio = 0.035;
    leftRatio = 0.02;
    rightRatio = 0.02;
  } else if (layoutStyle === 'floating_card') {
    const sy = Math.max(0, Number(safeShift.offsetY) || 0);
    const sx = Math.max(0, Number(safeShift.offsetX) || 0);
    bottomRatio = Math.min(0.32, sy * 2.0 + 0.04);
    topRatio = 0.03;
    rightRatio = Math.min(0.28, sx * 2.0 + 0.03);
    leftRatio = 0.03;
  }

  const usableH = Math.max(0.45, 1.0 - topRatio - bottomRatio);
  const usableW = Math.max(0.5, 1.0 - leftRatio - rightRatio);
  const pad = Math.max(0, Math.min(0.35, opts.paddingFraction !== undefined ? Number(opts.paddingFraction) : 0.10));
  const fill = Math.max(0.2, 1.0 - 2.0 * pad);

  const effectiveAspect = Math.max(
    0.1,
    Number(opts.aspectRatio) ||
      (opts.targetW && opts.targetH ? Number(opts.targetW) / Number(opts.targetH) : 0) ||
      Number(opts.viewportAspect) ||
      Number(camera?.aspect) ||
      (16 / 9)
  );

  const reqHalfH_fromH = (projH * 0.5) / (usableH * fill);
  const reqHalfH_fromW = (projW * 0.5) / (usableW * fill * effectiveAspect);
  const targetHalfH = Math.max(reqHalfH_fromH, reqHalfH_fromW, 1.0);

  const fov = camera && Number(camera.fov) > 0 ? Number(camera.fov) : 45;
  const vFovRad = (fov * Math.PI) / 180;
  const halfTan = Math.max(1e-4, Math.tan(vFovRad / 2));
  const targetDistance = targetHalfH / halfTan + projDepth * 0.5;

  // Shifting BOTH camera.position and controls.target along -orthoUp moves the rendered model UP into [topRatio .. 1 - bottomRatio]
  const ndcCenterOffsetY = 0.5 * (bottomRatio - topRatio);
  const worldShiftY = 2 * targetHalfH * ndcCenterOffsetY;
  const ndcCenterOffsetX = 0.5 * (rightRatio - leftRatio);
  const worldShiftX = 2 * targetHalfH * effectiveAspect * ndcCenterOffsetX;

  const shiftedTarget = center
    .clone()
    .addScaledVector(orthoUp, -worldShiftY)
    .addScaledVector(camRight, worldShiftX);
  const camPos = shiftedTarget.clone().addScaledVector(vDir, targetDistance);

  return {
    center,
    target: shiftedTarget,
    position: camPos,
    viewDir: vDir,
    camRight,
    camUp: orthoUp,
    projW,
    projH,
    projDepth,
    topRatio,
    bottomRatio,
    leftRatio,
    rightRatio,
    usableH,
    usableW,
    footerRatio,
    effectiveAspect,
    targetHalfH,
    targetDistance,
    worldShiftY,
    worldShiftX
  };
}

/**
 * Create the v4.5 Capture Studio Pro controller.
 * @param {Record<string, any>} [deps]
 */
export function createCaptureStudio(deps = {}) {
  const store = deps.store || cadStore;
  const brandingStore = deps.brandingStore || createBrandingStore({ store });
  const initialBrand = brandingStore.get();
  const formatRevDefault = (/** @type {any} */ r) => {
    const s = String(r ?? '').trim();
    if (!s || s === 'A') return 'REV A';
    return s;
  };

  let isSnapshotActive = false;
  let snapExportMode = 'realview';
  let snapCustomBgColor = '#1A1E26';
  let snapUseRealView = 'auto';
  let snapRealViewPreset = 'match';
  let snapExportScale = 2;
  let snapTitleBlockMode = 'none';
  let snapAspectRatio = 'free';
  let snapExportFormat = 'png';
  let snapExportIncludeQR = false;
  let snapExportIncludeMat = true;
  let snapExportIncludeShadow = true;
  let snapExportIncludeDims = true;
  let snapExportIncludeScaleBar = true;
  let snapExport4View = false;
  let snapShowThirds = false;
  let snapReviewCalloutText = '';
  let snapQrNoteText = initialBrand.qrNote || initialBrand.notes || '';
  let snapCompanyName = initialBrand.company || '';
  let snapEngineerName = initialBrand.engineer || '';
  let snapRevision = formatRevDefault(initialBrand.revision);
  let snapCompanyLogoDataUrl = initialBrand.logoDataUrl || '';
  /** @type {any} */
  let snapLogoImageObj = null;
  let snapWatermarkEnabled = false;
  let snapWatermarkText = 'CONFIDENTIAL';
  let snapTurntableDurationSec = 6;
  let snapTurntableExplode = false;
  let snapShotPackIncludeSpec = true;
  let snapProjectionStandard = initialBrand.projectionStandard === 'asme' ? 'asme' : 'iso';
  let snapSheetLayoutStyle = 'architectural_strip';
  let snapHudScale = 'standard';
  let snapSheetTheme = 'match';
  let snapAutoOverallDims = true;
  let snapVideoOverlayMode = 'architectural_strip';
  let activePresetId = '';
  let lastPreviewDataUrl = '';
  let lastPreviewMetaText = '';
  let listenersBound = false;
  let storeUnsubModelLoaded = /** @type {(() => void) | null} */ (null);
  let brandingUnsub = /** @type {(() => void) | null} */ (null);
  let controlsStartUnsub = /** @type {(() => void) | null} */ (null);
  /** @type {AbortController | null} */
  let activeShotPackAbort = null;
  let shotPackRunning = false;
  /** @type {(() => void) | null} */
  let resizeCleanupFn = null;

  /**
   * Compute active Capture Studio sheet layout spec matching the live viewfinder.
   * @param {number} [w]
   * @param {number} [h]
   */
  function getActivePreviewLayoutSpec(w, h) {
    const dims = computeTargetDimensions(w, h, snapExportScale, snapAspectRatio);
    const use4View = Boolean(snapExport4View && (snapTitleBlockMode === 'full' || snapTitleBlockMode === 'spec_sheet'));
    const layout = computeSheetLayoutSpec(dims.targetW, dims.targetH, {
      titleBlockMode: snapTitleBlockMode,
      is4View: use4View,
      layoutStyle: use4View ? 'architectural_strip' : snapSheetLayoutStyle,
      hudScale: snapHudScale,
      sheetTheme: snapSheetTheme
    });
    return { dims, layout };
  }

  /** Clear cached live safe-zone framing metadata when user manually orbits/pans or switches to clean studio. */
  function clearCaptureSafeZoneMeta() {
    const cam = deps.getCamera?.() || store.get('camera') || null;
    if (cam?.userData && 'captureSafeZoneMeta' in cam.userData) {
      delete cam.userData.captureSafeZoneMeta;
    }
  }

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

  /** @param {string} key @param {any} val */
  function saveLocal(key, val) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        localStorage.setItem(key, String(val));
      }
    } catch (_) {
      // Ignore storage quota or private-mode access errors
    }
  }

  /** @param {string} dataUrl */
  function syncLogoImageCache(dataUrl) {
    snapCompanyLogoDataUrl = typeof dataUrl === 'string' ? dataUrl.trim() : '';
    if (!snapCompanyLogoDataUrl) {
      snapLogoImageObj = null;
      return;
    }
    if (typeof Image !== 'undefined') {
      try {
        const img = new Image();
        img.onload = () => {
          snapLogoImageObj = img;
        };
        img.src = snapCompanyLogoDataUrl;
        snapLogoImageObj = img;
      } catch (_) {
        snapLogoImageObj = null;
      }
    }
  }

  /**
   * Seed branding/callout fields from SolidWorks/CAD metadata if user has not customized them.
   * @param {any} [swMetaInput]
   */
  function seedFromSwMetadata(swMetaInput) {
    const swMeta = swMetaInput || store.get('swMetadata');
    const seeds = extractSwMetadataSeeds(swMeta);
    if (seeds.companyName && !snapCompanyName) snapCompanyName = seeds.companyName;
    if (seeds.engineerName && !snapEngineerName) snapEngineerName = seeds.engineerName;
    if (seeds.revision && (!snapRevision || snapRevision === 'REV A' || snapRevision === 'REV 4.5')) snapRevision = seeds.revision;
    if (seeds.description && !snapReviewCalloutText) snapReviewCalloutText = seeds.description.slice(0, 120);
  }

  /** @param {string} presetId @param {any} [realViewObj] */
  function isRealViewPresetLight(presetId, realViewObj) {
    const presets = realViewObj?.REALVIEW_SCENE_PRESETS;
    if (presets && presetId && presets[presetId]) {
      return Boolean(presets[presetId].isLight);
    }
    return presetId === 'sw_studio_light' || presetId === 'white_cyclorama';
  }

  /**
   * Resolve active overlay theme and forward scale bar rendering to captureOverlays.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} targetW
   * @param {number} targetH
   * @param {string} mode
   * @param {any} [options]
   */
  function drawDynamicScaleBar(ctx, targetW, targetH, mode, options = {}) {
    return overlayDrawDynamicScaleBar(ctx, targetW, targetH, mode, {
      camera: options.camera || deps.getCamera?.() || store.get('camera'),
      controls: options.controls || deps.getControls?.() || store.get('controls'),
      unit: options.unit || store.get('currentUnit'),
      realViewPresetIsLight: options.realViewPresetIsLight
    });
  }

  /**
   * Forward review callout rendering to captureOverlays.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} targetW
   * @param {number} targetH
   * @param {string} [calloutTextInput]
   * @param {string} [mode]
   */
  function drawReviewCalloutBanner(ctx, targetW, targetH, calloutTextInput, mode) {
    const inputEl =
      typeof document !== 'undefined'
        ? /** @type {HTMLInputElement | null} */ (document.getElementById('snap-review-callout'))
        : null;
    const rawText = (
      calloutTextInput !== undefined && calloutTextInput !== null
        ? String(calloutTextInput)
        : snapReviewCalloutText || inputEl?.value || ''
    ).trim();
    if (!rawText) return false;
    return overlayDrawReviewCalloutBanner(ctx, targetW, targetH, rawText, mode || 'dark');
  }

  /**
   * Compose engineering title block, scale bar, callouts, watermark, logo, and QR cell via captureOverlays.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} targetW
   * @param {number} targetH
   * @param {string | ReturnType<typeof resolveOverlayTheme>} modeOrTheme
   * @param {Record<string, any>} [options]
   */
  function drawEngineeringTitleBlock(ctx, targetW, targetH, modeOrTheme, options = {}) {
    if (!ctx) return null;
    const opts = options && typeof options === 'object' ? options : {};
    const swSeeds = extractSwMetadataSeeds(opts.swMetadata || store.get('swMetadata'));
    const activeTbMode = opts.titleBlockMode || snapTitleBlockMode;
    const includeQR = opts.includeQR !== undefined ? Boolean(opts.includeQR) : Boolean(snapExportIncludeQR);
    const includeScaleBar =
      opts.includeScaleBar !== undefined ? Boolean(opts.includeScaleBar) : Boolean(snapExportIncludeScaleBar);
    const includeMat = opts.includeMat !== undefined ? Boolean(opts.includeMat) : Boolean(snapExportIncludeMat);

    const watermarkOpt =
      opts.watermark !== undefined
        ? opts.watermark
        : snapWatermarkEnabled && snapWatermarkText.trim()
          ? { enabled: true, text: snapWatermarkText.trim(), style: 'diagonal', opacity: 0.08 }
          : null;

    const mergedOpts = Object.assign({}, opts, {
      titleBlockMode: activeTbMode,
      unit: opts.unit || store.get('currentUnit') || 'mm',
      fileName: opts.fileName || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model',
      partName: opts.partName || swSeeds.partName || opts.fileName || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model',
      companyName: opts.companyName !== undefined ? opts.companyName : snapCompanyName || swSeeds.companyName,
      drawnBy: opts.drawnBy !== undefined ? opts.drawnBy : opts.engineer || snapEngineerName || swSeeds.engineerName,
      revision: opts.revision !== undefined ? opts.revision : snapRevision || swSeeds.revision || 'REV A',
      logoImage: opts.logoImage !== undefined ? opts.logoImage : snapLogoImageObj,
      includeQR,
      includeScaleBar,
      includeMat,
      projectionStandard: opts.projectionStandard || snapProjectionStandard,
      layoutStyle: opts.layoutStyle || snapSheetLayoutStyle,
      hudScale: opts.hudScale || snapHudScale,
      sheetTheme: opts.sheetTheme || snapSheetTheme,
      qrText: opts.qrText !== undefined ? opts.qrText : snapQrNoteText,
      calloutText: opts.calloutText !== undefined ? opts.calloutText : snapReviewCalloutText || swSeeds.description,
      note: opts.note !== undefined ? opts.note : snapQrNoteText || snapReviewCalloutText,
      watermark: watermarkOpt,
      camera: opts.camera || deps.getCamera?.() || store.get('camera'),
      controls: opts.controls || deps.getControls?.() || store.get('controls'),
      physicalProps: opts.physicalProps || store.get('modelPhysicalProps') || null,
      bodies: opts.bodies || store.get('modelBodies') || []
    });

    const result = overlayDrawEngineeringTitleBlock(ctx, targetW, targetH, modeOrTheme, mergedOpts);
    if (!result) return null;
    return Object.assign({}, result, {
      includeQR: Boolean(result.hasQR || (result.qrBadge && includeQR))
    });
  }

  /**
   * 4-Up Multi-View Engineering Sheet Renderer with Zero-Overlap ISO 7200 layout,
   * ISO-E / ASME-A projection order, locked ISO 5455 shared orthographic scale,
   * ortho floor/shadow suppression vs RealView Isometric preservation, and overall dims.
   * @param {CanvasRenderingContext2D} compCtx
   * @param {number} targetW
   * @param {number} targetH
   * @param {any} sceneObj
   * @param {any} cameraObj
   * @param {any} rendererObj
   * @param {any} controlsObj
   * @param {string} mode
   * @param {{
   *   renderPassFn?: (w: number, h: number, camOverride?: any) => void,
   *   upAxisController?: any,
   *   theme?: any,
   *   layoutSpec?: any,
   *   titleBlockMode?: string,
   *   projectionStandard?: string,
   *   layoutStyle?: string,
   *   hudScale?: string,
   *   sheetTheme?: string,
   *   autoOverallDims?: boolean,
   *   unit?: string,
   *   physicalProps?: any,
   *   modelGroup?: any,
   *   realView?: any,
   *   contactShadowMesh?: any,
   *   realViewPresetIsLight?: boolean
   * }} [extra]
   */
  function renderFourViewContactSheetToCanvas(
    compCtx,
    targetW,
    targetH,
    sceneObj,
    cameraObj,
    rendererObj,
    controlsObj,
    mode,
    extra = {}
  ) {
    if (!compCtx || !sceneObj || !cameraObj || !rendererObj) return false;
    const tbMode = String(extra.titleBlockMode || snapTitleBlockMode || 'full').toLowerCase();
    const projStd = String(extra.projectionStandard || snapProjectionStandard || 'iso').toLowerCase() === 'asme' ? 'asme' : 'iso';
    const hudScaleVal = extra.hudScale || snapHudScale || 'standard';
    const sheetThemeKey = extra.sheetTheme || snapSheetTheme || 'match';
    const autoDims = extra.autoOverallDims !== undefined ? Boolean(extra.autoOverallDims) : Boolean(snapAutoOverallDims);
    const unitMeta = getUnitMeta(extra.unit || store.get('currentUnit') || 'mm');

    const sheetThemeObj =
      extra.theme && extra.theme.bg
        ? extra.theme
        : resolveCaptureSheetTheme(mode, sheetThemeKey, Boolean(extra.realViewPresetIsLight));

    const layoutSpec =
      extra.layoutSpec ||
      computeSheetLayoutSpec(targetW, targetH, {
        titleBlockMode: tbMode,
        is4View: true,
        layoutStyle: 'architectural_strip',
        hudScale: hudScaleVal,
        sheetTheme: sheetThemeKey
      });

    const vp = layoutSpec.viewportRect || { x: 0, y: 0, w: targetW, h: targetH };
    const cellW = Math.max(64, Math.floor(vp.w / 2));
    const cellH = Math.max(64, Math.floor(vp.h / 2));

    const upCtrl = extra.upAxisController || deps.upAxisController || store.get('upAxisController') || null;
    const std = upCtrl && typeof upCtrl.getStandardViews === 'function' ? upCtrl.getStandardViews() : null;
    const upBase = std?.up ? std.up.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const frontDir = std?.front ? std.front.clone().normalize() : new THREE.Vector3(0, 0, 1);
    const rightDir = std?.right ? std.right.clone().normalize() : new THREE.Vector3(1, 0, 0);
    const leftDir = std?.left ? std.left.clone().normalize() : rightDir.clone().negate();
    const topDir = std?.top ? std.top.clone().normalize() : upBase.clone();
    const isoDir = std?.iso ? std.iso.clone().normalize() : new THREE.Vector3(1, 0.85, 1).normalize();
    const topUp = frontDir.clone().negate();

    const fallbackCenter = controlsObj?.target ? controlsObj.target.clone() : new THREE.Vector3(0, 0, 0);
    const physProps = extra.physicalProps || store.get('modelPhysicalProps') || null;
    const modelGroup = extra.modelGroup || deps.getModelGroup?.() || store.get('modelGroup') || null;
    const modelBox = computeCleanModelBox(sceneObj, modelGroup, physProps, fallbackCenter);
    const center = !modelBox.isEmpty() ? modelBox.getCenter(new THREE.Vector3()) : fallbackCenter;

    const halfSize = !modelBox.isEmpty()
      ? modelBox.getSize(new THREE.Vector3()).multiplyScalar(0.5)
      : new THREE.Vector3(50, 40, 30);
    const projectSpan = (/** @type {THREE.Vector3} */ axis) =>
      2 * (Math.abs(axis.x) * halfSize.x + Math.abs(axis.y) * halfSize.y + Math.abs(axis.z) * halfSize.z);
    const spanR = Math.max(1, projectSpan(rightDir));
    const spanU = Math.max(1, projectSpan(upBase));
    const spanF = Math.max(1, projectSpan(frontDir));

    const cellAspect = cellW / cellH;
    const maxOrthoW = Math.max(spanR, spanF);
    const maxOrthoH = Math.max(spanU, spanF);
    const fillFactor = 0.72;
    const commonHalfH = Math.max(
      maxOrthoH / (2 * fillFactor),
      maxOrthoW / (2 * fillFactor * cellAspect),
      1
    );
    const commonHalfW = commonHalfH * cellAspect;
    const dist = Math.max(
      cameraObj.position?.distanceTo ? cameraObj.position.distanceTo(center) : 100,
      maxOrthoW * 2.2,
      maxOrthoH * 2.2,
      50
    );
    const cellHeightMmPaper = Math.max(60, cellH / 4.2);
    const scaleLabel = snapIso5455ScaleLabel(cellHeightMmPaper / (commonHalfH * 2));

    const fmtDim = (/** @type {number} */ mmVal) =>
      `${convertFromMm(mmVal, unitMeta.id).toFixed(unitMeta.decimals)} ${unitMeta.label}`;

    const views =
      projStd === 'asme'
        ? [
            { label: 'TOP', x: vp.x, y: vp.y, dir: topDir, up: topUp, isOrthoView: true, spanW: spanR, spanH: spanF, showDims: false },
            { label: 'ISOMETRIC (REALVIEW)', x: vp.x + cellW, y: vp.y, dir: isoDir, up: upBase, isOrthoView: false, spanW: spanR, spanH: spanU, showDims: false },
            { label: 'FRONT', x: vp.x, y: vp.y + cellH, dir: frontDir, up: upBase, isOrthoView: true, spanW: spanR, spanH: spanU, showDims: true, dimVertical: true },
            { label: 'RIGHT (ASME-A)', x: vp.x + cellW, y: vp.y + cellH, dir: rightDir, up: upBase, isOrthoView: true, spanW: spanF, spanH: spanU, showDims: true, dimVertical: false }
          ]
        : [
            { label: 'FRONT', x: vp.x, y: vp.y, dir: frontDir, up: upBase, isOrthoView: true, spanW: spanR, spanH: spanU, showDims: true, dimVertical: true },
            { label: 'LEFT (ISO-E)', x: vp.x + cellW, y: vp.y, dir: leftDir, up: upBase, isOrthoView: true, spanW: spanF, spanH: spanU, showDims: true, dimVertical: false },
            { label: 'TOP', x: vp.x, y: vp.y + cellH, dir: topDir, up: topUp, isOrthoView: true, spanW: spanR, spanH: spanF, showDims: false },
            { label: 'ISOMETRIC (REALVIEW)', x: vp.x + cellW, y: vp.y + cellH, dir: isoDir, up: upBase, isOrthoView: false, spanW: spanR, spanH: spanU, showDims: false }
          ];

    const floorNames = new Set([
      'realview_floor_reflector',
      'realview_floor_disc',
      'realview_ground_shadow_plane',
      'ground_contact_shadow'
    ]);
    /** @type {Array<{ obj: any, visible: boolean }>} */
    const floorMeshes = [];
    const seenFloorObjs = new Set();
    const registerFloorObj = (/** @type {any} */ obj) => {
      if (obj && !seenFloorObjs.has(obj)) {
        seenFloorObjs.add(obj);
        floorMeshes.push({ obj, visible: Boolean(obj.visible) });
      }
    };
    const rvObj = extra.realView || deps.realView || null;
    const rvFloors = rvObj?.getFloorObjects?.() || {};
    registerFloorObj(rvFloors.realViewFloorDisc);
    registerFloorObj(rvFloors.realViewReflector);
    registerFloorObj(extra.contactShadowMesh || deps.getContactShadowMesh?.());
    if (typeof sceneObj.traverse === 'function') {
      sceneObj.traverse((/** @type {any} */ obj) => {
        if (!obj) return;
        const nm = String(obj.name || '').toLowerCase();
        if (floorNames.has(nm) || obj.userData?.isShadowPlane) {
          registerFloorObj(obj);
        }
      });
    }
    /** @type {Array<{ light: any, castShadow: boolean }>} */
    const dirLights = [];
    if (typeof sceneObj.traverse === 'function') {
      sceneObj.traverse((/** @type {any} */ obj) => {
        if (obj && obj.isDirectionalLight && typeof obj.castShadow === 'boolean') {
          dirLights.push({ light: obj, castShadow: obj.castShadow });
        }
      });
    }

    const orthoNear = Math.max(0.1, dist * 0.01);
    const orthoFar = Math.max(5000, dist * 8 + maxOrthoW * 4);
    const orthoCam = new THREE.OrthographicCamera(
      -commonHalfW,
      commonHalfW,
      commonHalfH,
      -commonHalfH,
      orthoNear,
      orthoFar
    );
    orthoCam.zoom = 1;

    rendererObj.setPixelRatio?.(1);
    rendererObj.setSize?.(cellW, cellH, false);
    if (cameraObj.isOrthographicCamera && cameraObj.userData?.baseHalfH) {
      const hH = cameraObj.userData.baseHalfH;
      cameraObj.left = -hH * cellAspect;
      cameraObj.right = hH * cellAspect;
      cameraObj.top = hH;
      cameraObj.bottom = -hH;
    } else {
      cameraObj.aspect = cellAspect;
    }
    cameraObj.updateProjectionMatrix?.();

    const uiScale = Math.max(targetW / 1280, 1.0);

    try {
      for (const v of views) {
        if (v.isOrthoView) {
          for (const f of floorMeshes) f.obj.visible = false;
          for (const d of dirLights) d.light.castShadow = false;
        } else {
          for (const f of floorMeshes) f.obj.visible = f.visible;
          for (const d of dirLights) d.light.castShadow = d.castShadow;
        }

        cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
        cameraObj.up.copy(v.up);
        cameraObj.lookAt(center);
        if (controlsObj?.update) {
          controlsObj.target.copy(center);
          controlsObj.update();
          cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
          cameraObj.up.copy(v.up);
          cameraObj.lookAt(center);
        }

        let activeCam = cameraObj;
        if (v.isOrthoView) {
          orthoCam.position.copy(cameraObj.position);
          orthoCam.up.copy(cameraObj.up);
          orthoCam.quaternion.copy(cameraObj.quaternion);
          orthoCam.lookAt(center);
          orthoCam.updateProjectionMatrix();
          activeCam = orthoCam;
        }

        if (typeof extra.renderPassFn === 'function') {
          extra.renderPassFn(cellW, cellH, activeCam);
        } else {
          rendererObj.render(sceneObj, activeCam);
        }
        compCtx.drawImage(rendererObj.domElement, v.x, v.y, cellW, cellH);

        if (autoDims && v.showDims) {
          const pxW = (v.spanW / (commonHalfW * 2)) * cellW;
          const pxH = (v.spanH / (commonHalfH * 2)) * cellH;
          const projBounds = {
            minX: v.x + (cellW - pxW) * 0.5,
            maxX: v.x + (cellW + pxW) * 0.5,
            minY: v.y + (cellH - pxH) * 0.5,
            maxY: v.y + (cellH + pxH) * 0.5
          };
          drawOverallViewDimensions(
            compCtx,
            { x: v.x, y: v.y, w: cellW, h: cellH },
            projBounds,
            {
              widthLabel: fmtDim(v.spanW),
              heightLabel: v.dimVertical ? fmtDim(v.spanH) : undefined,
              showHorizontal: true,
              showVertical: Boolean(v.dimVertical)
            },
            sheetThemeObj,
            uiScale
          );
        }

        compCtx.save();
        const tagPad = Math.round(16 * uiScale);
        const tagX = v.x + tagPad;
        const tagY = v.y + tagPad;
        const tagFontPx = Math.max(8, Math.round(8.5 * uiScale));
        compCtx.font = `700 ${tagFontPx}px "JetBrains Mono", Consolas, monospace`;
        const measuredLabelW =
          typeof compCtx.measureText === 'function'
            ? compCtx.measureText(v.label).width
            : v.label.length * tagFontPx * 0.62;
        const tw = Math.max(Math.round(74 * uiScale), Math.round(measuredLabelW + 18 * uiScale));
        const th = Math.round(20 * uiScale);
        compCtx.fillStyle = sheetThemeObj.panelTranslucent;
        compCtx.strokeStyle = sheetThemeObj.frameBorder;
        compCtx.lineWidth = 1;
        compCtx.fillRect(tagX, tagY, tw, th);
        compCtx.strokeRect(tagX, tagY, tw, th);
        compCtx.fillStyle = sheetThemeObj.accent;
        compCtx.textAlign = 'center';
        compCtx.textBaseline = 'middle';
        compCtx.fillText(v.label, tagX + Math.round(tw / 2), tagY + Math.round(th / 2));
        compCtx.restore();
      }
    } finally {
      for (const f of floorMeshes) f.obj.visible = f.visible;
      for (const d of dirLights) d.light.castShadow = d.castShadow;
    }

    compCtx.save();
    compCtx.strokeStyle = sheetThemeObj.frameBorder;
    compCtx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    compCtx.beginPath();
    compCtx.moveTo(vp.x + cellW + 0.5, vp.y);
    compCtx.lineTo(vp.x + cellW + 0.5, vp.y + vp.h);
    compCtx.moveTo(vp.x, vp.y + cellH + 0.5);
    compCtx.lineTo(vp.x + vp.w, vp.y + cellH + 0.5);
    compCtx.stroke();
    compCtx.restore();

    drawSheetBorderAndGrid(compCtx, targetW, targetH, layoutSpec, sheetThemeObj);

    return {
      ok: true,
      scaleLabel,
      projectionStandard: projStd,
      layoutSpec,
      sheetTheme: sheetThemeObj
    };
  }

  /**
   * Prepare WebGL scene, RealView lighting/preset/reflector/alpha-catcher, camera view offset,
   * and helper visibility for deterministic capture; returns an idempotent restore() closure.
   * @param {Record<string, any>} opts
   */
  function acquireStudioCaptureSession(opts = {}) {
    const sceneObj = opts.scene || deps.getScene?.() || store.get('scene') || null;
    const cameraObj = opts.camera || deps.getCamera?.() || store.get('camera') || null;
    const rendererObj = opts.renderer || deps.getRenderer?.() || store.get('renderer') || null;
    const controlsObj = opts.controls || deps.getControls?.() || store.get('controls') || null;

    if (!sceneObj || !cameraObj || !rendererObj) {
      throw new Error('Viewport renderer or scene is not initialized');
    }

    const exportMode = String(opts.mode || snapExportMode || 'realview').toLowerCase();
    const exportScale = Number(opts.scale || snapExportScale || 2);
    const exportTbMode = String(opts.titleBlockMode || snapTitleBlockMode || 'full').toLowerCase();
    const exportFormatKey = String(opts.format || snapExportFormat || 'png').toLowerCase();
    const effectiveFormatMeta =
      opts.destination === 'clipboard'
        ? FORMAT_MIME_MAP.png
        : (/** @type {Record<string, any>} */ (FORMAT_MIME_MAP))[exportFormatKey] || FORMAT_MIME_MAP.png;

    const effectiveBackdrop =
      effectiveFormatMeta.ext === 'jpg' && exportMode === 'transparent' ? 'dark' : exportMode;
    const customColor = String(opts.customBgColor || snapCustomBgColor || '#1A1E26').trim();

    const includeShadow = opts.includeShadow !== undefined ? Boolean(opts.includeShadow) : Boolean(snapExportIncludeShadow);
    const includeDims = opts.includeDims !== undefined ? Boolean(opts.includeDims) : Boolean(snapExportIncludeDims);

    const gridObj = opts.gridHelper !== undefined ? opts.gridHelper : deps.getGridHelper?.() || store.get('gridHelper') || null;
    const snapIndObj = opts.snapIndicator !== undefined ? opts.snapIndicator : store.get('snapIndicator') || null;
    const hoverEdgeObj = opts.hoverEdgeMesh !== undefined ? opts.hoverEdgeMesh : store.get('hoverEdgeMesh') || null;
    const measureGrpObj = opts.measureGroup !== undefined ? opts.measureGroup : store.get('measureGroup') || null;
    const shadowMeshObj = opts.contactShadowMesh !== undefined ? opts.contactShadowMesh : deps.getContactShadowMesh?.() || null;
    const shadowMatObj = opts.contactShadowMaterial !== undefined ? opts.contactShadowMaterial : shadowMeshObj?.material || null;

    const secHelpers = deps.sectionEngine?.getHelperMeshes?.() || {};
    const secPrimaryHelper =
      opts.sectionPlaneHelperMesh !== undefined
        ? opts.sectionPlaneHelperMesh
        : secHelpers.primaryHelperMesh || store.get('sectionPlaneHelperMesh') || null;
    const secSecondaryHelper =
      opts.secondarySectionHelperMesh !== undefined
        ? opts.secondarySectionHelperMesh
        : secHelpers.secondaryHelperMesh || null;
    const secGizmoObj =
      opts.sectionGizmoMesh !== undefined
        ? opts.sectionGizmoMesh
        : deps.sectionEngine?.getGizmoMesh?.() || store.get('sectionGizmoMesh') || null;

    const realViewObj = opts.realView !== undefined ? opts.realView : deps.realView || null;
    const ssaoObj = opts.ssaoPipeline !== undefined ? opts.ssaoPipeline : deps.ssaoPipeline || null;
    const upAxisControllerObj =
      opts.upAxisController !== undefined ? opts.upAxisController : deps.upAxisController || store.get('upAxisController') || null;

    const origW =
      (typeof opts.origWidth === 'number' && opts.origWidth > 0 ? opts.origWidth : null) ||
      (typeof window !== 'undefined' && window.innerWidth) ||
      1280;
    const origH =
      (typeof opts.origHeight === 'number' && opts.origHeight > 0 ? opts.origHeight : null) ||
      (typeof window !== 'undefined' && window.innerHeight) ||
      800;

    // 1. Save complete immutable state BEFORE any mutation
    const prevBg = sceneObj.background;
    const prevPixelRatio = typeof rendererObj.getPixelRatio === 'function' ? rendererObj.getPixelRatio() : 1;
    const prevRendererSize = new THREE.Vector2(origW, origH);
    if (typeof rendererObj.getSize === 'function') {
      rendererObj.getSize(prevRendererSize);
    }
    const prevClearColor = new THREE.Color();
    if (typeof rendererObj.getClearColor === 'function') rendererObj.getClearColor(prevClearColor);
    const prevClearAlpha = typeof rendererObj.getClearAlpha === 'function' ? rendererObj.getClearAlpha() : 1;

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

    // Hide every viewport helper descendant tagged with userData.isViewportHelper === true
    /** @type {Array<{ obj: any, visible: boolean }>} */
    const hiddenViewportHelpers = [];
    if (typeof sceneObj.traverse === 'function') {
      sceneObj.traverse((/** @type {any} */ node) => {
        if (node && node.userData && node.userData.isViewportHelper === true) {
          hiddenViewportHelpers.push({ obj: node, visible: Boolean(node.visible) });
          node.visible = false;
        }
      });
    } else if (Array.isArray(sceneObj.children)) {
      const walk = (/** @type {any} */ node) => {
        if (!node) return;
        if (node.userData && node.userData.isViewportHelper === true) {
          hiddenViewportHelpers.push({ obj: node, visible: Boolean(node.visible) });
          node.visible = false;
        }
        if (Array.isArray(node.children)) {
          for (let i = 0; i < node.children.length; i++) walk(node.children[i]);
        }
      };
      walk(sceneObj);
    }

    const secStencilObj = opts.sectionStencilGroup !== undefined
      ? opts.sectionStencilGroup
      : (secHelpers.stencilGroup || store.get('sectionStencilGroup') || null);
    const prevSecStencilVisible = secStencilObj ? secStencilObj.visible : false;
    if (secStencilObj && secStencilObj.userData?.isGizmo) {
      secStencilObj.visible = false;
    }

    const prevRvActive = realViewObj && typeof realViewObj.isActive === 'function' ? Boolean(realViewObj.isActive()) : false;
    const prevRvScene = realViewObj && typeof realViewObj.getActiveScene === 'function' ? realViewObj.getActiveScene() : null;
    const prevAlphaCatcher =
      realViewObj && typeof realViewObj.isAlphaShadowCatcherEnabled === 'function'
        ? Boolean(realViewObj.isAlphaShadowCatcherEnabled())
        : false;
    const initialRvFloors = realViewObj?.getFloorObjects?.() || {};
    const initialRvDisc = opts.realViewFloorDisc !== undefined ? opts.realViewFloorDisc : initialRvFloors.realViewFloorDisc || null;
    const initialRvReflector =
      opts.realViewReflector !== undefined ? opts.realViewReflector : initialRvFloors.realViewReflector || null;
    const prevRvDiscVisible = initialRvDisc ? initialRvDisc.visible : false;
    const prevRvReflectorVisible = initialRvReflector ? initialRvReflector.visible : false;

    /** @type {{ width: number, height: number } | null} */
    let prevReflectorRes = null;
    /** @type {any} */
    let mutatedReflector = null;
    let didMutateRvActive = false;
    let didMutateRvScene = false;
    let didMutateAlphaCatcher = false;
    let resolvedRvPresetId = prevRvScene || 'industrial_dark';

    // 2. Clear camera.view offset so captures never shift under open drawers
    if (typeof cameraObj.clearViewOffset === 'function') {
      cameraObj.clearViewOffset();
    } else if (cameraObj.view) {
      cameraObj.view.enabled = false;
    }

    // 3. Hide viewport helpers & gizmos
    if (gridObj) gridObj.visible = false;
    if (snapIndObj) snapIndObj.visible = false;
    if (hoverEdgeObj) hoverEdgeObj.visible = false;
    if (secGizmoObj) secGizmoObj.visible = false;
    if (secPrimaryHelper) secPrimaryHelper.visible = false;
    if (secSecondaryHelper) secSecondaryHelper.visible = false;
    if (measureGrpObj) {
      measureGrpObj.visible =
        exportTbMode === 'none' || exportTbMode === 'studio' || exportTbMode === 'clean' || exportTbMode === 'badge'
          ? false
          : includeDims;
    }

    // 4. Configure decoupled RealView v3 lighting, 2K reflector & Alpha Shadow-Catcher
    const useRvSetting = String(opts.useRealView || snapUseRealView || 'auto').toLowerCase();
    const chosenRvPreset = String(opts.realViewPreset || snapRealViewPreset || 'match');
    const effectiveUseRealView =
      useRvSetting === 'on'
        ? true
        : useRvSetting === 'off'
          ? false
          : Boolean(prevRvActive || effectiveBackdrop === 'realview');

    if (realViewObj) {
      if (effectiveUseRealView && !prevRvActive && typeof realViewObj.toggleRealViewMode === 'function') {
        realViewObj.toggleRealViewMode(true);
        didMutateRvActive = true;
      } else if (!effectiveUseRealView && prevRvActive && typeof realViewObj.toggleRealViewMode === 'function') {
        realViewObj.toggleRealViewMode(false);
        didMutateRvActive = true;
      }

      if (effectiveUseRealView && chosenRvPreset !== 'match' && chosenRvPreset !== prevRvScene && typeof realViewObj.setRealViewScene === 'function') {
        realViewObj.setRealViewScene(chosenRvPreset);
        didMutateRvScene = true;
      }
      resolvedRvPresetId =
        (typeof realViewObj.getActiveScene === 'function' && realViewObj.getActiveScene()) ||
        (chosenRvPreset !== 'match' ? chosenRvPreset : prevRvScene || 'industrial_dark');
    } else if (chosenRvPreset !== 'match') {
      resolvedRvPresetId = chosenRvPreset;
    }

    const materialPipelineObj = opts.materialPipeline !== undefined ? opts.materialPipeline : deps.materialPipeline || null;
    /** @type {(() => void) | null} */
    let restoreMaterialOverride = null;
    if (effectiveUseRealView && materialPipelineObj && typeof materialPipelineObj.resolveCaptureOverride === 'function') {
      restoreMaterialOverride = materialPipelineObj.resolveCaptureOverride({
        forceRealView: useRvSetting === 'on'
      });
    }

    const activeRvFloors = realViewObj?.getFloorObjects?.() || {};
    const rvFloorDisc = opts.realViewFloorDisc !== undefined ? opts.realViewFloorDisc : activeRvFloors.realViewFloorDisc || null;
    const rvReflector = opts.realViewReflector !== undefined ? opts.realViewReflector : activeRvFloors.realViewReflector || null;
    const rvBackdropTex = activeRvFloors.realViewBackdropTex || null;

    if (effectiveBackdrop === 'transparent' && effectiveUseRealView && includeShadow && realViewObj && typeof realViewObj.configureAlphaShadowCatcher === 'function') {
      realViewObj.configureAlphaShadowCatcher(true);
      didMutateAlphaCatcher = true;
    } else {
      if (prevAlphaCatcher && realViewObj && typeof realViewObj.configureAlphaShadowCatcher === 'function') {
        realViewObj.configureAlphaShadowCatcher(false);
        didMutateAlphaCatcher = true;
      }
      if (effectiveBackdrop !== 'realview') {
        if (rvFloorDisc) rvFloorDisc.visible = false;
        if (rvReflector) rvReflector.visible = false;
      } else if (effectiveUseRealView && exportScale >= 2 && rvReflector && typeof rvReflector.setResolution === 'function') {
        prevReflectorRes = typeof rvReflector.getResolution === 'function' ? rvReflector.getResolution() : { width: 1024, height: 1024 };
        mutatedReflector = rvReflector;
        rvReflector.setResolution(2048, 2048);
      }
    }

    if (shadowMeshObj && shadowMatObj) {
      if (!includeShadow || effectiveBackdrop === 'transparent') {
        shadowMeshObj.visible = false;
      } else {
        shadowMeshObj.visible = true;
        shadowMatObj.opacity = effectiveBackdrop === 'white' ? 0.24 : 0.5;
      }
    }

    // 5. Configure WebGL scene background & clear color
    // `light_paper` only applies when explicitly requested by a sheet export option.
    const requestedSheetTheme = String(opts.sheetTheme || snapSheetTheme || 'match').toLowerCase();
    if (requestedSheetTheme === 'light_paper' && effectiveBackdrop !== 'transparent' && effectiveBackdrop !== 'blueprint') {
      sceneObj.background = new THREE.Color(0xffffff);
      rendererObj.setClearColor?.(0xffffff, 1);
      if (rvFloorDisc) rvFloorDisc.visible = false;
      if (rvReflector) rvReflector.visible = false;
    } else if (effectiveBackdrop === 'transparent' || effectiveBackdrop === 'blueprint' || effectiveBackdrop === 'custom') {
      sceneObj.background = null;
      rendererObj.setClearColor?.(0x000000, 0);
    } else if (effectiveBackdrop === 'white') {
      sceneObj.background = new THREE.Color(0xffffff);
      rendererObj.setClearColor?.(0xffffff, 1);
    } else if (effectiveBackdrop === 'realview') {
      if (rvBackdropTex) {
        sceneObj.background = rvBackdropTex;
      } else if (!effectiveUseRealView || !sceneObj.background) {
        sceneObj.background = new THREE.Color(0x111317);
        rendererObj.setClearColor?.(0x111317, 1);
      }
    } else {
      sceneObj.background = new THREE.Color(0x111317);
      rendererObj.setClearColor?.(0x111317, 1);
    }

    const activeDisplayMode =
      (typeof opts.displayMode === 'string' && opts.displayMode) ||
      deps.getDisplayMode?.() ||
      store.get('displayMode') ||
      'shaded_edges';
    const ssaoShouldRun = Boolean(
      ssaoObj &&
        typeof ssaoObj.renderOffscreen === 'function' &&
        (typeof ssaoObj.isEnabled !== 'function' || ssaoObj.isEnabled())
    );

    /**
     * Render one frame at `(w, h)` through GTAO bilateral SSAO + AgX when active, else WebGLRenderer.
     * @param {number} w
     * @param {number} h
     * @param {any} [camOverride]
     */
    function renderPass(w, h, camOverride = null) {
      const activeCam = camOverride || cameraObj;
      rendererObj.setPixelRatio?.(1);
      rendererObj.setSize?.(w, h, false);
      if (ssaoShouldRun) {
        ssaoObj.renderOffscreen(rendererObj, sceneObj, activeCam, null, {
          width: w,
          height: h,
          displayMode: activeDisplayMode
        });
      } else {
        rendererObj.render(sceneObj, activeCam);
      }
    }

    const realViewPresetIsLight = isRealViewPresetLight(resolvedRvPresetId, realViewObj);
    const overlayTheme = resolveCaptureSheetTheme(
      effectiveBackdrop,
      requestedSheetTheme,
      realViewPresetIsLight
    );

    function restore() {
      if (typeof restoreMaterialOverride === 'function') {
        try {
          restoreMaterialOverride();
        } catch (_) {
          // Ignore material override restore errors during capture teardown
        }
        restoreMaterialOverride = null;
      }
      if (mutatedReflector && prevReflectorRes && typeof mutatedReflector.setResolution === 'function') {
        mutatedReflector.setResolution(prevReflectorRes.width, prevReflectorRes.height);
      }
      if (didMutateAlphaCatcher && realViewObj && typeof realViewObj.configureAlphaShadowCatcher === 'function') {
        realViewObj.configureAlphaShadowCatcher(prevAlphaCatcher);
      }
      if (didMutateRvScene && prevRvScene && realViewObj && typeof realViewObj.setRealViewScene === 'function') {
        realViewObj.setRealViewScene(prevRvScene);
      }
      if (didMutateRvActive && realViewObj && typeof realViewObj.toggleRealViewMode === 'function') {
        realViewObj.toggleRealViewMode(prevRvActive);
      }

      const restoreFloors = realViewObj?.getFloorObjects?.() || {};
      const restoreDisc = opts.realViewFloorDisc !== undefined ? opts.realViewFloorDisc : restoreFloors.realViewFloorDisc || initialRvDisc;
      const restoreReflector =
        opts.realViewReflector !== undefined ? opts.realViewReflector : restoreFloors.realViewReflector || initialRvReflector;
      if (restoreDisc) restoreDisc.visible = prevRvDiscVisible;
      if (restoreReflector) restoreReflector.visible = prevRvReflectorVisible;

      sceneObj.background = prevBg;
      rendererObj.setClearColor?.(prevClearColor, prevClearAlpha);
      if (gridObj) gridObj.visible = prevGridVisible;
      if (snapIndObj) snapIndObj.visible = prevSnapVisible;
      if (hoverEdgeObj) hoverEdgeObj.visible = prevHoverVisible;
      if (secGizmoObj) secGizmoObj.visible = prevSecGizmoVisible;
      if (secPrimaryHelper) secPrimaryHelper.visible = prevSecPrimaryHelperVisible;
      if (secSecondaryHelper) secSecondaryHelper.visible = prevSecSecondaryHelperVisible;
      if (secStencilObj && secStencilObj.userData?.isGizmo) secStencilObj.visible = prevSecStencilVisible;
      for (let i = 0; i < hiddenViewportHelpers.length; i++) {
        hiddenViewportHelpers[i].obj.visible = hiddenViewportHelpers[i].visible;
      }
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
        if (prevCamPos && cameraObj.position?.copy) cameraObj.position.copy(prevCamPos);
        if (prevCamQuat && cameraObj.quaternion?.copy) cameraObj.quaternion.copy(prevCamQuat);
        if (prevCamUp && cameraObj.up?.copy) cameraObj.up.copy(prevCamUp);
      }

      // Restore viewOffset before aspect/ortho/zoom so setViewOffset cannot overwrite saved aspect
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
      } else if (cameraObj.view) {
        cameraObj.view.enabled = false;
      }

      cameraObj.aspect = prevCamAspect;
      if (cameraObj.isOrthographicCamera) {
        cameraObj.left = prevCamLeft;
        cameraObj.right = prevCamRight;
        cameraObj.top = prevCamTop;
        cameraObj.bottom = prevCamBottom;
        cameraObj.zoom = prevCamZoom;
      }
      cameraObj.updateProjectionMatrix?.();

      const restoreW = Math.max(1, Math.round(prevRendererSize.x || origW));
      const restoreH = Math.max(1, Math.round(prevRendererSize.y || origH));
      rendererObj.setPixelRatio?.(prevPixelRatio);
      rendererObj.setSize?.(restoreW, restoreH, false);
      if (ssaoObj && typeof ssaoObj.resize === 'function') {
        ssaoObj.resize(Math.round(restoreW * prevPixelRatio), Math.round(restoreH * prevPixelRatio));
      }
      deps.updateScreenSpaceAnnotations?.();
      try {
        rendererObj.render(sceneObj, cameraObj);
      } catch (_) {
        // Preserve any primary export error during cleanup
      }
      deps.requestRender?.(2);
    }

    return {
      sceneObj,
      cameraObj,
      rendererObj,
      controlsObj,
      upAxisControllerObj,
      effectiveBackdrop,
      customColor,
      exportScale,
      exportTbMode,
      effectiveFormatMeta,
      includeDims,
      overlayTheme,
      realViewPresetIsLight,
      origW,
      origH,
      renderPass,
      restore
    };
  }

  /**
   * Reliability-first Capture Studio Pro export with guaranteed try/finally restoration.
   * @param {'clipboard'|'file'|'test'|'memory'} [destination='clipboard']
   * @param {string} [targetPath='']
   * @param {Record<string, any> | null} [overrideOptions=null]
   */
  async function executeEngineeringExport(destination = 'clipboard', targetPath = '', overrideOptions = null) {
    const opts = overrideOptions && typeof overrideOptions === 'object' ? overrideOptions : {};
    const exportScale = opts.scale || snapExportScale;
    const exportAspect = opts.aspectRatio || snapAspectRatio;
    const exportTbMode = opts.titleBlockMode || snapTitleBlockMode;
    const effectiveProjectionStandard = String(opts.projectionStandard || snapProjectionStandard || 'iso').toLowerCase();
    const effectiveLayoutStyle = String(opts.layoutStyle || snapSheetLayoutStyle || 'architectural_strip').toLowerCase();
    const effectiveHudScale = String(opts.hudScale || snapHudScale || 'standard').toLowerCase();
    const effectiveSheetTheme = String(opts.sheetTheme || snapSheetTheme || 'match').toLowerCase();
    const effectiveAutoDims = opts.autoOverallDims !== undefined ? Boolean(opts.autoOverallDims) : Boolean(snapAutoOverallDims);
    const use4View =
      opts.fourView !== undefined
        ? Boolean(opts.fourView)
        : Boolean(snapExport4View && (exportTbMode === 'full' || exportTbMode === 'spec_sheet'));

    const copyLabel = typeof document !== 'undefined' ? document.getElementById('snap-copy-label') : null;
    const origCopyText = copyLabel ? copyLabel.textContent || 'Copy Image' : 'Copy Image';
    if (destination === 'clipboard' && copyLabel) copyLabel.textContent = 'Rendering...';

    let session = null;
    const ownsSession = !opts.sharedSession;
    let dataUrl = '';

    try {
      session = opts.sharedSession || acquireStudioCaptureSession(Object.assign({}, opts, { destination, sheetTheme: effectiveSheetTheme }));
      const { targetW, targetH } = computeTargetDimensions(session.origW, session.origH, exportScale, exportAspect);

      const layout = computeSheetLayoutSpec(targetW, targetH, {
        titleBlockMode: session.exportTbMode,
        is4View: use4View,
        layoutStyle: use4View ? 'architectural_strip' : effectiveLayoutStyle,
        hudScale: effectiveHudScale,
        sheetTheme: effectiveSheetTheme
      });
      const sheetThemeObj = resolveCaptureSheetTheme(
        session.effectiveBackdrop,
        effectiveSheetTheme,
        session.realViewPresetIsLight
      );

      const compCanvas =
        typeof opts.createCanvas === 'function' ? opts.createCanvas(targetW, targetH) : document.createElement('canvas');
      compCanvas.width = targetW;
      compCanvas.height = targetH;
      const ctx = compCanvas.getContext('2d');

      if (session.effectiveBackdrop === 'blueprint' || session.effectiveBackdrop === 'custom') {
        drawStudioBackdrop(ctx, targetW, targetH, session.effectiveBackdrop, session.customColor);
      } else if (
        effectiveSheetTheme === 'light_paper' ||
        (effectiveSheetTheme === 'dark_studio' && session.effectiveBackdrop !== 'transparent') ||
        (layout.footerRect && session.effectiveBackdrop !== 'transparent')
      ) {
        ctx.save();
        ctx.fillStyle = sheetThemeObj.bg;
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.restore();
      }

      /** @type {any} */
      let fourViewRes = null;
      if (use4View) {
        fourViewRes = renderFourViewContactSheetToCanvas(
          ctx,
          targetW,
          targetH,
          session.sceneObj,
          session.cameraObj,
          session.rendererObj,
          session.controlsObj,
          session.effectiveBackdrop,
          {
            renderPassFn: session.renderPass,
            upAxisController: session.upAxisControllerObj,
            theme: sheetThemeObj,
            layoutSpec: layout,
            titleBlockMode: session.exportTbMode,
            projectionStandard: effectiveProjectionStandard,
            layoutStyle: 'architectural_strip',
            hudScale: effectiveHudScale,
            sheetTheme: effectiveSheetTheme,
            autoOverallDims: effectiveAutoDims,
            unit: opts.unit || store.get('currentUnit'),
            physicalProps: opts.physicalProps || store.get('modelPhysicalProps'),
            modelGroup: deps.getModelGroup?.() || store.get('modelGroup'),
            realView: opts.realView !== undefined ? opts.realView : deps.realView,
            contactShadowMesh: opts.contactShadowMesh !== undefined ? opts.contactShadowMesh : deps.getContactShadowMesh?.(),
            realViewPresetIsLight: session.realViewPresetIsLight
          }
        );
      } else {
        const vp = layout.viewportRect || { x: 0, y: 0, w: targetW, h: targetH };
        const renderW = layout.footerRect ? vp.w : targetW;
        const renderH = layout.footerRect ? vp.h : targetH;
        const destX = layout.footerRect ? vp.x : 0;
        const destY = layout.footerRect ? vp.y : 0;

        const targetAspect = renderW / renderH;
        const cam = session.cameraObj;
        const prevLocalPos = cam.position?.clone ? cam.position.clone() : null;
        const prevLocalTarget = session.controlsObj?.target?.clone ? session.controlsObj.target.clone() : null;
        const prevLocalMeta = cam.userData?.captureSafeZoneMeta ? Object.assign({}, cam.userData.captureSafeZoneMeta) : null;
        let appliedSafeZoneUndo = false;
        let appliedViewOffset = false;

        const matchingSafeMeta =
          Boolean(layout.footerRect) &&
          prevLocalMeta &&
          Number(prevLocalMeta.footerRatio) > 0 &&
          typeof prevLocalMeta.worldShiftY === 'number' &&
          Array.isArray(prevLocalMeta.camUp) &&
          Math.abs(Number(prevLocalMeta.footerRatio) - layout.footerRatio) < 0.08;

        if (matchingSafeMeta && prevLocalMeta) {
          // 1:1 WYSIWYG handoff: undo live safe-zone shift & scale frustum strictly for vp.h (zero double-shift!)
          const upVec = new THREE.Vector3(prevLocalMeta.camUp[0], prevLocalMeta.camUp[1], prevLocalMeta.camUp[2]);
          if (upVec.lengthSq() > 1e-8) {
            upVec.normalize();
            const shiftVec = upVec.clone().multiplyScalar(prevLocalMeta.worldShiftY);
            if (Array.isArray(prevLocalMeta.camRight) && typeof prevLocalMeta.worldShiftX === 'number' && Math.abs(prevLocalMeta.worldShiftX) > 1e-5) {
              const rVec = new THREE.Vector3(prevLocalMeta.camRight[0], prevLocalMeta.camRight[1], prevLocalMeta.camRight[2]);
              if (rVec.lengthSq() > 1e-8) {
                shiftVec.addScaledVector(rVec.normalize(), -prevLocalMeta.worldShiftX);
              }
            }
            const vpScale = Math.max(0.5, renderH / targetH);
            if (cam.position?.add) cam.position.add(shiftVec);
            if (session.controlsObj?.target?.add) session.controlsObj.target.add(shiftVec);
            if (cam.isOrthographicCamera) {
              const baseH = Number(prevLocalMeta.targetHalfH || cam.userData?.baseHalfH) || Math.abs((cam.top - cam.bottom) * 0.5);
              const exportHalfH = baseH * vpScale;
              cam.left = -exportHalfH * targetAspect;
              cam.right = exportHalfH * targetAspect;
              cam.top = exportHalfH;
              cam.bottom = -exportHalfH;
            } else {
              cam.aspect = targetAspect;
              const centerRef = Array.isArray(prevLocalMeta.modelCenter)
                ? new THREE.Vector3(prevLocalMeta.modelCenter[0], prevLocalMeta.modelCenter[1], prevLocalMeta.modelCenter[2])
                : (session.controlsObj?.target?.clone ? session.controlsObj.target.clone() : new THREE.Vector3());
              if (cam.position?.sub && cam.position?.multiplyScalar && cam.position?.add) {
                cam.position.sub(centerRef).multiplyScalar(vpScale).add(centerRef);
              }
            }
            appliedSafeZoneUndo = true;
          }
        } else if (layout.footerRect && typeof cam.setViewOffset === 'function') {
          // Manual orbit/zoom fallback: capture exact top [0 .. vp.h] sub-rect above the ISO 7200 footer line
          const fullAspect = targetW / targetH;
          if (cam.isOrthographicCamera && cam.userData?.baseHalfH) {
            const halfH = cam.userData.baseHalfH;
            cam.left = -halfH * fullAspect;
            cam.right = halfH * fullAspect;
            cam.top = halfH;
            cam.bottom = -halfH;
          } else {
            cam.aspect = fullAspect;
          }
          cam.setViewOffset(targetW, targetH, 0, 0, renderW, renderH);
          appliedViewOffset = true;
        } else {
          if (cam.isOrthographicCamera && cam.userData?.baseHalfH) {
            const halfH = cam.userData.baseHalfH;
            cam.left = -halfH * targetAspect;
            cam.right = halfH * targetAspect;
            cam.top = halfH;
            cam.bottom = -halfH;
          } else {
            cam.aspect = targetAspect;
          }

          const shift = layout.safeCameraShift || { offsetX: 0, offsetY: 0 };
          appliedViewOffset =
            !layout.footerRect &&
            layout.layoutStyle === 'floating_card' &&
            (Math.abs(shift.offsetX) > 1e-5 || Math.abs(shift.offsetY) > 1e-5) &&
            typeof cam.setViewOffset === 'function';

          if (appliedViewOffset) {
            cam.setViewOffset(
              renderW,
              renderH,
              Math.round(renderW * shift.offsetX),
              Math.round(renderH * shift.offsetY),
              renderW,
              renderH
            );
          }
        }
        cam.updateProjectionMatrix?.();

        if (session.includeDims && typeof deps.updateScreenSpaceAnnotations === 'function') {
          deps.updateScreenSpaceAnnotations();
        }

        try {
          session.renderPass(renderW, renderH);
        } finally {
          if (appliedViewOffset && typeof cam.clearViewOffset === 'function') {
            cam.clearViewOffset();
          }
          if (appliedSafeZoneUndo) {
            if (prevLocalPos && cam.position?.copy) cam.position.copy(prevLocalPos);
            if (prevLocalTarget && session.controlsObj?.target?.copy) session.controlsObj.target.copy(prevLocalTarget);
            if (prevLocalMeta) {
              cam.userData = Object.assign({}, cam.userData, { captureSafeZoneMeta: prevLocalMeta });
            }
          }
        }
        ctx.drawImage(session.rendererObj.domElement, destX, destY, renderW, renderH);
      }

      drawEngineeringTitleBlock(
        ctx,
        targetW,
        targetH,
        sheetThemeObj,
        Object.assign({}, opts, {
          titleBlockMode: session.exportTbMode,
          is4View: use4View,
          skipBorderDraw: Boolean(use4View),
          layoutSpec: layout,
          layoutStyle: use4View ? 'architectural_strip' : effectiveLayoutStyle,
          hudScale: effectiveHudScale,
          sheetTheme: effectiveSheetTheme,
          projectionStandard: effectiveProjectionStandard,
          scaleLabel: (fourViewRes && typeof fourViewRes === 'object' && fourViewRes.scaleLabel) || opts.scaleLabel || 'NTS',
          camera: session.cameraObj,
          controls: session.controlsObj,
          realViewPresetIsLight: session.realViewPresetIsLight
        })
      );

      dataUrl =
        session.effectiveFormatMeta.quality !== undefined
          ? compCanvas.toDataURL(session.effectiveFormatMeta.mime, session.effectiveFormatMeta.quality)
          : compCanvas.toDataURL(session.effectiveFormatMeta.mime);

      const rawFileName = store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
      const baseName = sanitizeFilename(String(rawFileName).replace(/\.[^/.]+$/, ''), 'CAD_Model');
      const dateStr = new Date().toISOString().slice(0, 10);
      const modeTag =
        session.exportTbMode === 'none' || session.exportTbMode === 'studio' || session.exportTbMode === 'clean'
          ? 'studio'
          : session.exportTbMode === 'review'
            ? 'review'
            : session.exportTbMode === 'badge'
              ? 'badge'
              : 'iso7200';
      const defaultName = `${baseName}_${modeTag}_${targetW}x${targetH}_${dateStr}.${session.effectiveFormatMeta.ext}`;

      if (destination === 'clipboard') {
        const sent = postHost({
          type: 'COPY_SNAPSHOT_CLIPBOARD',
          action: 'COPY_SNAPSHOT_CLIPBOARD',
          format: session.effectiveFormatMeta.ext,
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
                  .write([new ClipboardItem({ [session.effectiveFormatMeta.mime]: blob })])
                  .then(() => resolve(true))
                  .catch(() => resolve(false));
              }, session.effectiveFormatMeta.mime);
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
          format: session.effectiveFormatMeta.ext,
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
      if (ownsSession && session) session.restore();
      if (destination === 'clipboard' && copyLabel && copyLabel.textContent === 'Rendering...') {
        copyLabel.textContent = origCopyText;
      }
    }
  }

  async function quickCopyStudioRender() {
    try {
      return await executeEngineeringExport('clipboard', '', {
        titleBlockMode: 'none',
        sheetTheme: 'match',
        mode: snapExportMode === 'transparent' ? 'transparent' : 'realview',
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

  /**
   * Apply one of the 3 streamlined single-shot Studio presets and refresh UI.
   * Never sets sticky `light_paper` overrides.
   * @param {'client_studio'|'cutout_png'|'review_shot'|string} presetId
   */
  function applyStudioPreset(presetId) {
    const key = String(presetId || '').trim().toLowerCase();
    const preset = (/** @type {Record<string, any>} */ (STUDIO_SMART_PRESETS))[key];
    if (!preset) return false;

    activePresetId = preset.id;
    if (preset.snapExportMode !== undefined) {
      snapExportMode = preset.snapExportMode;
      saveLocal('stepviewer_snap_mode', snapExportMode);
    }
    snapSheetTheme = 'match';
    saveLocal('stepviewer_snap_sheet_theme', snapSheetTheme);
    if (preset.snapTitleBlockMode !== undefined) {
      snapTitleBlockMode = preset.snapTitleBlockMode;
      saveLocal('stepviewer_snap_tb', snapTitleBlockMode);
    }
    if (preset.snapUseRealView !== undefined) {
      snapUseRealView = preset.snapUseRealView;
      saveLocal('stepviewer_snap_rv', snapUseRealView);
    }
    if (preset.snapExportScale !== undefined) {
      snapExportScale = preset.snapExportScale;
      saveLocal('stepviewer_snap_scale', snapExportScale);
    }
    if (preset.snapExportFormat !== undefined) {
      snapExportFormat = preset.snapExportFormat;
      saveLocal('stepviewer_snap_format', snapExportFormat);
    }
    if (preset.snapExportIncludeShadow !== undefined) {
      snapExportIncludeShadow = Boolean(preset.snapExportIncludeShadow);
      saveLocal('stepviewer_snap_shadow', snapExportIncludeShadow);
    }
    if (preset.snapExportIncludeDims !== undefined) {
      snapExportIncludeDims = Boolean(preset.snapExportIncludeDims);
      saveLocal('stepviewer_snap_dims', snapExportIncludeDims);
    }
    if (preset.snapExportIncludeScaleBar !== undefined) {
      snapExportIncludeScaleBar = Boolean(preset.snapExportIncludeScaleBar);
      saveLocal('stepviewer_snap_scalebar', snapExportIncludeScaleBar);
    }
    if (preset.snapExportIncludeMat !== undefined) {
      snapExportIncludeMat = Boolean(preset.snapExportIncludeMat);
      saveLocal('stepviewer_snap_mat', snapExportIncludeMat);
    }
    if (preset.snapExportIncludeQR !== undefined) {
      snapExportIncludeQR = Boolean(preset.snapExportIncludeQR);
      saveLocal('stepviewer_snap_qr', snapExportIncludeQR);
    }
    if (preset.snapExport4View !== undefined) {
      snapExport4View = Boolean(preset.snapExport4View);
      saveLocal('stepviewer_snap_4view', snapExport4View);
    }

    updateSnapshotUIFromState();
    if (
      (key === 'spec_sheet' || key === 'review_shot') &&
      isSnapshotActive &&
      (deps.getModelGroup?.() || store.get('modelGroup'))
    ) {
      autoFrameModel(0.10);
    }
    toast(`Preset applied: ${preset.label}`);
    return true;
  }

  /**
   * Render a quick 1x preview thumbnail + estimated byte size inside the panel.
   * @param {Record<string, any> | null} [overrideOptions]
   */
  async function generateLivePreview(overrideOptions = null) {
    const dataUrl = await executeEngineeringExport(
      'memory',
      '',
      Object.assign({}, overrideOptions || {}, { scale: 1 })
    );
    lastPreviewDataUrl = dataUrl;
    const commaIdx = dataUrl.indexOf(',');
    const b64Len = commaIdx >= 0 ? dataUrl.length - commaIdx - 1 : dataUrl.length;
    const estBytes = Math.max(0, Math.round(b64Len * 0.75));
    const dims = computeTargetDimensions(undefined, undefined, snapExportScale, snapAspectRatio);
    const fmt = String(snapExportFormat || 'png').toUpperCase();
    lastPreviewMetaText = `${dims.targetW}x${dims.targetH} ${fmt} | Preview ~${formatEstimatedBytes(estBytes)}`;

    if (typeof document !== 'undefined') {
      const box = document.getElementById('snap-preview-box');
      const img = /** @type {HTMLImageElement | null} */ (document.getElementById('snap-preview-img'));
      const meta = document.getElementById('snap-preview-meta');
      if (img) img.src = dataUrl;
      if (meta) meta.textContent = lastPreviewMetaText;
      if (box) box.style.display = 'flex';
    }
    return { dataUrl, estimatedBytes: estBytes, metaText: lastPreviewMetaText };
  }

  /**
   * Resize and persist an uploaded company logo image (capped at 256px) for ISO 7200 title blocks.
   * @param {File | Blob | null | undefined} file
   */
  async function handleLogoFileChange(file) {
    if (!file) return false;
    const rawDataUrl = await new Promise((resolve, reject) => {
      if (typeof FileReader !== 'undefined') {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read company logo file'));
        reader.readAsDataURL(file);
      } else {
        reject(new Error('FileReader is unavailable'));
      }
    });

    let finalDataUrl = rawDataUrl;
    if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
      try {
        const loadedImg = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('Invalid logo image'));
          img.src = rawDataUrl;
        });
        const w = Number(loadedImg.naturalWidth || loadedImg.width || 0);
        const h = Number(loadedImg.naturalHeight || loadedImg.height || 0);
        if (w > 0 && h > 0) {
          const maxSide = Math.max(w, h);
          const scale = maxSide > 256 ? 256 / maxSide : 1;
          const outW = Math.max(1, Math.round(w * scale));
          const outH = Math.max(1, Math.round(h * scale));
          const canvas = document.createElement('canvas');
          canvas.width = outW;
          canvas.height = outH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(loadedImg, 0, 0, outW, outH);
            finalDataUrl = canvas.toDataURL('image/png');
          }
        }
      } catch (_) {
        // Fallback to raw data URL if canvas downscaling is unavailable
      }
    }

    syncLogoImageCache(finalDataUrl);
    saveLocal('stepviewer_snap_logo', finalDataUrl);
    brandingStore.set({ logoDataUrl: finalDataUrl });
    updateSnapshotUIFromState();
    toast('Company logo loaded for ISO 7200 title blocks');
    return true;
  }

  function clearBrandingLogo() {
    syncLogoImageCache('');
    saveLocal('stepviewer_snap_logo', '');
    brandingStore.clearLogo();
    updateSnapshotUIFromState();
  }

  /** @param {Record<string, any>} [options] */
  async function startTurntableRecording(options = {}) {
    const durationSec = Number(options.durationSec || snapTurntableDurationSec || 6);
    const includeExplode =
      options.includeExplode !== undefined ? Boolean(options.includeExplode) : Boolean(snapTurntableExplode);
    const width = Number(options.width || (snapExportScale >= 2 ? 1920 : 1280));
    const height = Number(options.height || (snapExportScale >= 2 ? 1080 : 720));
    const videoOverlayMode = String(
      options.videoOverlayMode !== undefined ? options.videoOverlayMode : snapVideoOverlayMode || 'architectural_strip'
    ).toLowerCase();
    const effectiveHudScale = String(options.hudScale || snapHudScale || 'standard').toLowerCase();
    const effectiveSheetTheme = String(options.sheetTheme || snapSheetTheme || 'match').toLowerCase();
    const effectiveProjStd = String(options.projectionStandard || snapProjectionStandard || 'iso').toLowerCase();

    const updateProgressDom = (/** @type {number} */ pct, /** @type {boolean} */ active) => {
      if (typeof document === 'undefined') return;
      const wrap = document.getElementById('snap-turntable-progress-wrap');
      const bar = document.getElementById('snap-turntable-bar');
      const status = document.getElementById('snap-turntable-status');
      const btnStart = /** @type {HTMLButtonElement | null} */ (document.getElementById('snap-btn-turntable'));
      const btnCancel = document.getElementById('snap-btn-turntable-cancel');
      if (wrap) wrap.style.display = active ? 'flex' : 'none';
      if (bar) bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      if (status) status.textContent = active ? `Recording 360°... ${pct}%` : 'Idle';
      if (btnStart) btnStart.disabled = active;
      if (btnCancel) btnCancel.style.display = active ? 'inline-flex' : 'none';
    };

    const session = acquireStudioCaptureSession(
      Object.assign({}, options, {
        destination: 'file',
        mode: options.mode || snapExportMode || 'realview',
        scale: options.scale || snapExportScale,
        sheetTheme: effectiveSheetTheme
      })
    );

    const frameRec =
      typeof deps.createTurntableRecorder === 'function'
        ? deps.createTurntableRecorder({ session, store })
        : createTurntableRecorder({
            store,
            MediaRecorder: deps.MediaRecorder,
            getScene: () => session.sceneObj,
            getCamera: () => session.cameraObj,
            getRenderer: () => session.rendererObj,
            getControls: () => session.controlsObj,
            getUpAxisController: () => session.upAxisControllerObj,
            getExplodedView: () => deps.explodedView || store.get('explodedView'),
            getBodies: () => deps.getBodies?.() || store.get('modelBodies') || [],
            getModelName: () => deps.getModelName?.() || store.get('currentLoadedModelName') || 'CAD_Model',
            postHostMessage: (msg) => postHost(msg),
            showToast: toast,
            renderFrameForCapture: (w, h) => {
              session.renderPass(w, h);
            }
          });

    let overlayCfg;
    if (options.overlay !== undefined) {
      overlayCfg = options.overlay;
    } else if (videoOverlayMode !== 'off') {
      const swSeeds = extractSwMetadataSeeds(store.get('swMetadata'));
      const partName =
        swSeeds.partName ||
        store.get('currentLoadedModelName') ||
        deps.getModelName?.() ||
        'CAD_Model';
      const videoTheme = resolveCaptureSheetTheme(
        session.effectiveBackdrop,
        effectiveSheetTheme,
        session.realViewPresetIsLight
      );
      const videoLayout = computeSheetLayoutSpec(width, height, {
        titleBlockMode: videoOverlayMode === 'clean_studio' ? 'none' : 'full',
        is4View: false,
        isVideo: true,
        layoutStyle: videoOverlayMode,
        hudScale: effectiveHudScale,
        sheetTheme: effectiveSheetTheme
      });
      const footerOpts = {
        partName,
        fileName: partName,
        unit: store.get('currentUnit') || 'mm',
        companyName: snapCompanyName || swSeeds.companyName,
        drawnBy: snapEngineerName || swSeeds.engineerName,
        revision: snapRevision || swSeeds.revision || 'REV A',
        logoImage: snapLogoImageObj,
        includeQR: Boolean(snapExportIncludeQR),
        includeMat: Boolean(snapExportIncludeMat),
        qrText: snapQrNoteText,
        calloutText: snapReviewCalloutText || swSeeds.description,
        note: snapQrNoteText || snapReviewCalloutText,
        projectionStandard: effectiveProjStd,
        hudScale: effectiveHudScale,
        sheetTheme: effectiveSheetTheme,
        physicalProps: store.get('modelPhysicalProps') || null,
        bodies: store.get('modelBodies') || []
      };
      const drawStaticFooter =
        videoLayout.footerRect && videoOverlayMode === 'architectural_strip'
          ? (/** @type {CanvasRenderingContext2D} */ compCtx) => {
              drawArchitecturalFooterBar(compCtx, videoLayout.footerRect, videoTheme, footerOpts);
            }
          : videoOverlayMode === 'floating_card'
            ? (/** @type {CanvasRenderingContext2D} */ compCtx, /** @type {number} */ w, /** @type {number} */ h) => {
                overlayDrawEngineeringTitleBlock(
                  compCtx,
                  w,
                  h,
                  videoTheme,
                  Object.assign({}, footerOpts, {
                    titleBlockMode: 'full',
                    layoutStyle: 'floating_card',
                    layoutSpec: videoLayout,
                    includeScaleBar: false
                  })
                );
              }
            : null;
      const drawFrameHud = (
        /** @type {CanvasRenderingContext2D} */ compCtx,
        /** @type {number} */ w,
        /** @type {number} */ h,
        /** @type {any} */ frameMeta
      ) => {
        drawVideoFrameHud(compCtx, w, h, videoLayout, frameMeta, videoTheme, {
          hudScale: effectiveHudScale,
          partName,
          revision: footerOpts.revision
        });
      };
      overlayCfg = {
        enabled: true,
        layoutStyle: videoOverlayMode,
        footerHeightPx: videoLayout.footerRect ? videoLayout.footerRect.h : 0,
        safeCameraShift: videoLayout.safeCameraShift,
        backdropColor: videoTheme.bg,
        drawStaticFooter,
        drawFrameHud
      };
    }

    activeTurntableCtrl = frameRec;
    updateProgressDom(0, true);
    try {
      const res = await frameRec.recordTurntableVideo({
        durationSec,
        fps: options.fps || 30,
        width,
        height,
        includeExplode,
        easeExplode: options.easeExplode !== false,
        overlay: overlayCfg,
        onProgress: (pct) => {
          updateProgressDom(pct, true);
          options.onProgress?.(pct);
        }
      });
      return res;
    } finally {
      activeTurntableCtrl = null;
      updateProgressDom(0, false);
      session.restore();
    }
  }

  /** @type {ReturnType<typeof createTurntableRecorder> | null} */
  let activeTurntableCtrl = null;

  function cancelTurntableRecording() {
    if (activeTurntableCtrl) {
      activeTurntableCtrl.cancel();
      return true;
    }
    return false;
  }

  function cancelClientShotPack() {
    if (activeShotPackAbort) {
      activeShotPackAbort.abort();
      return true;
    }
    return false;
  }

  /** @param {Record<string, any>} [options] */
  async function runClientShotPack(options = {}) {
    if (shotPackRunning) return { cancelled: false, saved: false, dispatchedVia: 'busy', fileName: '', zipBytes: new Uint8Array(0), dataUrl: '', entries: [] };
    const includeSpecSheet =
      options.includeSpecSheet !== undefined ? Boolean(options.includeSpecSheet) : Boolean(snapShotPackIncludeSpec);
    const statusEl = typeof document !== 'undefined' ? document.getElementById('snap-shotpack-status') : null;
    const btnStart = typeof document !== 'undefined' ? /** @type {HTMLButtonElement | null} */ (document.getElementById('snap-btn-shotpack')) : null;
    const btnCancel = typeof document !== 'undefined' ? document.getElementById('snap-btn-shotpack-cancel') : null;
    if (statusEl) statusEl.textContent = 'Capturing angles...';
    if (btnStart) btnStart.disabled = true;
    if (btnCancel) btnCancel.style.display = 'inline-flex';

    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeShotPackAbort = abortCtrl;
    shotPackRunning = true;

    try {
      const result = await exportClientShotPack(
        {
          store,
          getCamera: () => deps.getCamera?.() || store.get('camera'),
          getControls: () => deps.getControls?.() || store.get('controls'),
          getModelGroup: () => deps.getModelGroup?.() || store.get('modelGroup'),
          getUpAxisController: () => deps.upAxisController || store.get('upAxisController'),
          getModelName: () => deps.getModelName?.() || store.get('currentLoadedModelName') || 'CAD_Model',
          acquireSession: (sOpts) => acquireStudioCaptureSession(Object.assign({}, sOpts, { destination: 'memory' })),
          postHostMessage: (msg) => postHost(msg),
          requestRender: (n) => deps.requestRender?.(n),
          showToast: toast,
          renderSingleCapture: (viewOpts) => executeEngineeringExport('memory', '', viewOpts)
        },
        Object.assign({}, options, {
          includeSpecSheet,
          signal: options.signal || (abortCtrl ? abortCtrl.signal : null),
          scale: options.scale || snapExportScale,
          mode: options.mode || snapExportMode,
          format: options.format || snapExportFormat || 'png',
          projectionStandard: options.projectionStandard || snapProjectionStandard,
          layoutStyle: options.layoutStyle || snapSheetLayoutStyle,
          hudScale: options.hudScale || snapHudScale,
          sheetTheme: options.sheetTheme || snapSheetTheme,
          autoOverallDims:
            options.autoOverallDims !== undefined ? Boolean(options.autoOverallDims) : Boolean(snapAutoOverallDims),
          onProgress: (pct, info) => {
            if (statusEl) statusEl.textContent = `Packing ${info.viewKey} (${pct}%)...`;
            options.onProgress?.(pct, info);
          }
        })
      );
      if (statusEl) {
        statusEl.textContent = result.cancelled ? 'Cancelled' : `Ready (${result.entries.length} files)`;
      }
      return result;
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Export failed';
      throw err;
    } finally {
      shotPackRunning = false;
      activeShotPackAbort = null;
      if (btnStart) btnStart.disabled = false;
      if (btnCancel) btnCancel.style.display = 'none';
    }
  }

  function autoFrameModel(paddingFraction = 0.10) {
    const grp = deps.getModelGroup?.() || store.get('modelGroup') || null;
    const cam = deps.getCamera?.() || store.get('camera') || null;
    const ctrls = deps.getControls?.() || store.get('controls') || null;
    if (!grp || !cam) return false;

    const box = new THREE.Box3().setFromObject(grp);
    if (box.isEmpty()) return false;

    const { dims, layout } = getActivePreviewLayoutSpec();

    let drawerWidthPx = 360;
    if (typeof getComputedStyle === 'function' && typeof document !== 'undefined' && document.documentElement) {
      const raw = getComputedStyle(document.documentElement).getPropertyValue('--token-drawer-width').trim();
      const parsed = parseFloat(raw);
      if (Number.isFinite(parsed) && parsed > 0) drawerWidthPx = parsed;
    }
    const winW = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : dims.targetW;
    const winH = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : dims.targetH;
    const rendEl = (deps.getRenderer?.() || store.get('renderer'))?.domElement;
    const existingCamAspect = cam.isOrthographicCamera
      ? Math.abs((cam.right - cam.left) / Math.max(1e-6, cam.top - cam.bottom))
      : (Number(cam.aspect) > 0 ? Number(cam.aspect) : 0);
    // Live WebGL canvas fills the full window; camera projection MUST always match the
    // physical canvas aspect ratio (drawer inset uses setViewOffset) so geometry is never stretched.
    const canvasAspect = Math.max(
      0.1,
      (rendEl && rendEl.clientWidth > 0 && rendEl.clientHeight > 0)
        ? (rendEl.clientWidth / rendEl.clientHeight)
        : (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0)
          ? (window.innerWidth / window.innerHeight)
          : (existingCamAspect || (dims.aspectRatio || 1.0))
    );
    const freeAvailW = isSnapshotActive ? Math.max(200, winW - drawerWidthPx) : winW;
    const fitAspect = Math.max(0.1, snapAspectRatio === 'free' ? freeAvailW / Math.max(1, winH) : (dims.aspectRatio || 1.0));

    const center = box.getCenter(new THREE.Vector3());
    const currentTarget = ctrls?.target ? ctrls.target.clone() : center;
    const viewDir = cam.position.clone().sub(currentTarget);
    if (viewDir.lengthSq() < 1e-5) viewDir.set(1, 0.85, 1);
    viewDir.normalize();

    const frame = computeCaptureSafeZoneFrame(box, cam, viewDir, cam.up, layout, {
      paddingFraction,
      aspectRatio: fitAspect,
      targetW: dims.targetW,
      targetH: dims.targetH,
      viewportAspect: fitAspect,
      isSnapshotActive
    });

    cam.position.copy(frame.position);
    cam.up.copy(frame.camUp);
    cam.lookAt(frame.target);
    if (cam.isOrthographicCamera) {
      const halfH = frame.targetHalfH;
      const halfW = halfH * canvasAspect;
      cam.left = -halfW;
      cam.right = halfW;
      cam.top = halfH;
      cam.bottom = -halfH;
      cam.zoom = 1.0;
      cam.userData = Object.assign({}, cam.userData, {
        baseHalfH: halfH,
        baseDistance: frame.targetDistance
      });
    } else {
      cam.aspect = canvasAspect;
    }
    cam.updateProjectionMatrix?.();
    if (ctrls) {
      ctrls.target.copy(frame.target);
      ctrls.update?.();
    }

    if (frame.footerRatio > 0 || layout.layoutStyle === 'floating_card') {
      cam.userData = Object.assign({}, cam.userData, {
        captureSafeZoneMeta: {
          footerRatio: frame.footerRatio,
          layoutStyle: layout.layoutStyle,
          worldShiftY: frame.worldShiftY,
          worldShiftX: frame.worldShiftX,
          camUp: frame.camUp.toArray(),
          camRight: frame.camRight.toArray(),
          modelCenter: frame.center.toArray(),
          targetHalfH: frame.targetHalfH,
          appliedAt: Date.now()
        }
      });
    } else {
      clearCaptureSafeZoneMeta();
    }

    deps.requestRender?.(3);
    toast(
      frame.footerRatio > 0
        ? 'Auto-framed cleanly above ISO 7200 footer'
        : 'Auto-framed model with studio margin'
    );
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
    safeFrame.classList?.toggle?.('thirds-visible', Boolean(snapShowThirds));

    const stripGuide = document.getElementById('capture-strip-guide');
    if (stripGuide) {
      const showStripGuide =
        snapSheetLayoutStyle === 'architectural_strip' &&
        (snapTitleBlockMode === 'full' || snapTitleBlockMode === 'spec_sheet' || snapExport4View);
      if (showStripGuide) {
        const previewLayout = computeSheetLayoutSpec(dims.targetW, dims.targetH, {
          titleBlockMode: snapTitleBlockMode,
          is4View: snapExport4View,
          layoutStyle: snapSheetLayoutStyle,
          hudScale: snapHudScale
        });
        stripGuide.style.display = 'block';
        stripGuide.style.height = `${(previewLayout.footerRatio * 100).toFixed(2)}%`;
      } else {
        stripGuide.style.display = 'none';
      }
    }

    const overlay = document.getElementById('capture-viewfinder-overlay');
    const cleanHudActive = Boolean(document.body?.classList?.contains?.('clean-hud'));
    if (overlay) {
      const visible = isSnapshotActive && !cleanHudActive;
      overlay.style.display = visible ? 'flex' : 'none';
      overlay.setAttribute('aria-hidden', visible ? 'false' : 'true');
    }

    const ratio = (/** @type {Record<string, number | null>} */ (ASPECT_RATIOS))[snapAspectRatio];
    if (!ratio) {
      safeFrame.style.width = '100%';
      safeFrame.style.height = '100%';
    } else {
      let drawerWidthPx = 360;
      if (typeof getComputedStyle === 'function' && document.documentElement) {
        const raw = getComputedStyle(document.documentElement).getPropertyValue('--token-drawer-width').trim();
        const parsed = parseFloat(raw);
        if (Number.isFinite(parsed) && parsed > 0) drawerWidthPx = parsed;
      }
      const availW = Math.max(
        200,
        ((typeof window !== 'undefined' && window.innerWidth) || 1024) - (isSnapshotActive ? drawerWidthPx + 24 : 48)
      );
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
    document.querySelectorAll?.('.snap-preset-btn').forEach((b) => {
      const isActive = b.getAttribute('data-preset') === activePresetId;
      b.classList.toggle('active', isActive);
      b.setAttribute?.('aria-pressed', isActive ? 'true' : 'false');
    });
    for (const [rvKey, rvBtnId] of Object.entries(RV_LIGHTING_BUTTON_IDS)) {
      const rvEl = document.getElementById(rvBtnId);
      if (rvEl) {
        const isActive = snapUseRealView === rvKey;
        rvEl.classList?.toggle?.('active', isActive);
        rvEl.setAttribute?.('aria-pressed', isActive ? 'true' : 'false');
      }
    }
    const badgeTbBtn = document.getElementById('snap-tb-badge');
    if (badgeTbBtn) {
      const isBadge = snapTitleBlockMode === 'badge';
      badgeTbBtn.classList?.toggle?.('active', isBadge);
      badgeTbBtn.setAttribute?.('aria-pressed', isBadge ? 'true' : 'false');
    }
    document.querySelectorAll?.('.snap-mode-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-mode') === snapExportMode)
    );
    document.querySelectorAll?.('.snap-rv-toggle-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-rv') === snapUseRealView)
    );
    document.querySelectorAll?.('.snap-res-btn').forEach((b) =>
      b.classList.toggle('active', parseInt(b.getAttribute('data-scale') || '2', 10) === snapExportScale)
    );
    document.querySelectorAll?.('.snap-tb-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-tb') === snapTitleBlockMode)
    );
    document.querySelectorAll?.('.snap-aspect-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-aspect') === snapAspectRatio)
    );
    document.querySelectorAll?.('.snap-format-btn').forEach((b) =>
      b.classList.toggle('active', b.getAttribute('data-format') === snapExportFormat)
    );
    document.querySelectorAll?.('.snap-turntable-dur-btn').forEach((b) =>
      b.classList.toggle('active', parseInt(b.getAttribute('data-dur') || '6', 10) === snapTurntableDurationSec)
    );
    const syncButtonGroupByIds = (
      /** @type {Record<string, string>} */ idMap,
      /** @type {string} */ activeVal,
      /** @type {string} */ selector,
      /** @type {string} */ attrName
    ) => {
      const seen = new Set();
      for (const [keyVal, btnId] of Object.entries(idMap)) {
        const el = document.getElementById(btnId);
        if (el) {
          seen.add(el);
          const isAct = keyVal === activeVal;
          el.classList?.toggle?.('active', isAct);
          el.setAttribute?.('aria-pressed', isAct ? 'true' : 'false');
        }
      }
      document.querySelectorAll?.(selector).forEach((btn) => {
        if (seen.has(btn)) return;
        const isAct = btn.getAttribute(attrName) === activeVal;
        btn.classList.toggle('active', isAct);
        btn.setAttribute?.('aria-pressed', isAct ? 'true' : 'false');
      });
    };

    syncButtonGroupByIds(PROJ_STD_BUTTON_IDS, snapProjectionStandard, '.snap-proj-btn', 'data-proj');
    syncButtonGroupByIds(SHEET_LAYOUT_BUTTON_IDS, snapSheetLayoutStyle, '.snap-layout-btn', 'data-layout');
    syncButtonGroupByIds(HUD_SCALE_BUTTON_IDS, snapHudScale, '.snap-hud-btn', 'data-hud');
    syncButtonGroupByIds(SHEET_THEME_BUTTON_IDS, snapSheetTheme, '.snap-stheme-btn', 'data-stheme');
    syncButtonGroupByIds(VIDEO_OVERLAY_BUTTON_IDS, snapVideoOverlayMode, '.snap-voverlay-btn', 'data-voverlay');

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
    setChk('snap-opt-overall-dims', snapAutoOverallDims);
    setChk('snap-opt-thirds', snapShowThirds);
    setChk('snap-opt-watermark', snapWatermarkEnabled);
    setChk('snap-opt-turntable-explode', snapTurntableExplode);
    setChk('snap-opt-shotpack-spec', snapShotPackIncludeSpec);

    const setVal = (/** @type {string} */ id, /** @type {string} */ val) => {
      const el = /** @type {HTMLInputElement | HTMLSelectElement | null} */ (document.getElementById(id));
      if (el && el.value !== val) el.value = val;
    };
    setVal('snap-rv-preset', snapRealViewPreset);
    setVal('snap-custom-color', snapCustomBgColor);
    setVal('snap-review-callout', snapReviewCalloutText);
    setVal('snap-qr-note', snapQrNoteText);
    setVal('snap-brand-company', snapCompanyName);
    setVal('snap-brand-engineer', snapEngineerName);
    setVal('snap-brand-revision', snapRevision);
    setVal('snap-watermark-text', snapWatermarkText);

    const hexLbl = document.getElementById('snap-custom-color-hex');
    if (hexLbl) hexLbl.textContent = snapCustomBgColor.toUpperCase();

    const logoStatus = document.getElementById('snap-brand-logo-status');
    const logoClear = document.getElementById('snap-btn-logo-clear');
    if (logoStatus) logoStatus.textContent = snapCompanyLogoDataUrl ? 'Logo attached' : 'No logo';
    if (logoClear) logoClear.style.display = snapCompanyLogoDataUrl ? 'inline-flex' : 'none';

    const isSpecSheet = snapTitleBlockMode === 'full' || snapTitleBlockMode === 'spec_sheet';
    const isReview = snapTitleBlockMode === 'review';
    const isBadge = snapTitleBlockMode === 'badge';
    const setDisp = (/** @type {string} */ id, /** @type {boolean} */ show, /** @type {string} */ disp = 'flex') => {
      const el = document.getElementById(id);
      if (el) el.style.display = show ? disp : 'none';
    };
    setDisp('snap-custom-color-row', snapExportMode === 'custom');
    setDisp('row-opt-4view', isSpecSheet);
    setDisp('row-opt-overall-dims', isSpecSheet);
    setDisp('snap-sheet-layout-group', isSpecSheet, 'flex');
    setDisp('row-opt-mat', isSpecSheet);
    setDisp('row-opt-scalebar', isReview || isSpecSheet || isBadge);
    setDisp('snap-review-callout-container', isReview || isSpecSheet, 'flex');
    setDisp('snap-qr-custom-container', isBadge || Boolean(snapExportIncludeQR), 'flex');
    setDisp('snap-watermark-input-row', snapWatermarkEnabled, 'flex');

    updateViewfinderOverlay();
  }

  function init() {
    const loadedFromLocal = { co: false, eng: false, rev: false, logo: false, note: false, proj: false };
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const sMode = localStorage.getItem('stepviewer_snap_mode');
        if (sMode && VALID_BACKDROP_MODES.has(sMode)) snapExportMode = sMode;
        const sCustom = localStorage.getItem('stepviewer_snap_custom_color');
        if (sCustom) snapCustomBgColor = sCustom;
        const sRv = localStorage.getItem('stepviewer_snap_rv');
        if (sRv && VALID_RV_LIGHTING.has(sRv)) snapUseRealView = sRv;
        const sRvPreset = localStorage.getItem('stepviewer_snap_rv_preset');
        if (sRvPreset && VALID_RV_PRESETS.has(sRvPreset)) snapRealViewPreset = sRvPreset;
        const sScale = localStorage.getItem('stepviewer_snap_scale');
        if (sScale) snapExportScale = parseInt(sScale, 10) || 2;
        const sTb = localStorage.getItem('stepviewer_snap_tb');
        if (sTb) snapTitleBlockMode = sTb;
        const sAsp = localStorage.getItem('stepviewer_snap_aspect');
        if (sAsp && Object.prototype.hasOwnProperty.call(ASPECT_RATIOS, sAsp)) snapAspectRatio = sAsp;
        const sFmt = localStorage.getItem('stepviewer_snap_format');
        if (sFmt && Object.prototype.hasOwnProperty.call(FORMAT_MIME_MAP, sFmt)) snapExportFormat = sFmt;
        const sThirds = localStorage.getItem('stepviewer_snap_thirds');
        if (sThirds === 'true' || sThirds === 'false') snapShowThirds = sThirds === 'true';
        const sCo = localStorage.getItem('stepviewer_snap_company');
        if (sCo !== null) { snapCompanyName = sCo; loadedFromLocal.co = true; }
        const sEng = localStorage.getItem('stepviewer_snap_engineer');
        if (sEng !== null) { snapEngineerName = sEng; loadedFromLocal.eng = true; }
        const sRev = localStorage.getItem('stepviewer_snap_revision');
        if (sRev) { snapRevision = sRev; loadedFromLocal.rev = true; }
        const sLogo = localStorage.getItem('stepviewer_snap_logo');
        if (sLogo) { syncLogoImageCache(sLogo); loadedFromLocal.logo = true; }
        const sWmOn = localStorage.getItem('stepviewer_snap_wm_on');
        if (sWmOn === 'true' || sWmOn === 'false') snapWatermarkEnabled = sWmOn === 'true';
        const sWmTxt = localStorage.getItem('stepviewer_snap_wm_text');
        if (sWmTxt !== null) snapWatermarkText = sWmTxt;
        const sNote = localStorage.getItem('stepviewer_snap_note');
        if (sNote !== null) { snapQrNoteText = sNote; loadedFromLocal.note = true; }
        const sProj = localStorage.getItem('stepviewer_snap_proj_std');
        if (sProj && VALID_PROJECTION_STANDARDS.has(sProj)) { snapProjectionStandard = sProj; loadedFromLocal.proj = true; }
        const sLayout = localStorage.getItem('stepviewer_snap_layout_style');
        if (sLayout && VALID_SHEET_LAYOUTS.has(sLayout)) snapSheetLayoutStyle = sLayout;
        const sHud = localStorage.getItem('stepviewer_snap_hud_scale');
        if (sHud && VALID_HUD_SCALES.has(sHud)) snapHudScale = sHud;
        const sTheme = localStorage.getItem('stepviewer_snap_sheet_theme');
        if (sTheme && VALID_SHEET_THEMES.has(sTheme)) snapSheetTheme = sTheme;
        const sOverallDims = localStorage.getItem('stepviewer_snap_auto_overall_dims');
        if (sOverallDims === 'true' || sOverallDims === 'false') snapAutoOverallDims = sOverallDims === 'true';
        const sQr = localStorage.getItem('stepviewer_snap_qr');
        if (sQr === 'true' || sQr === 'false') snapExportIncludeQR = sQr === 'true';
        const sMat = localStorage.getItem('stepviewer_snap_mat');
        if (sMat === 'true' || sMat === 'false') snapExportIncludeMat = sMat === 'true';
        const sShadow = localStorage.getItem('stepviewer_snap_shadow');
        if (sShadow === 'true' || sShadow === 'false') snapExportIncludeShadow = sShadow === 'true';
        const sDims = localStorage.getItem('stepviewer_snap_dims');
        if (sDims === 'true' || sDims === 'false') snapExportIncludeDims = sDims === 'true';
        const sScaleBar = localStorage.getItem('stepviewer_snap_scalebar');
        if (sScaleBar === 'true' || sScaleBar === 'false') snapExportIncludeScaleBar = sScaleBar === 'true';
        const s4View = localStorage.getItem('stepviewer_snap_4view');
        if (s4View === 'true' || s4View === 'false') snapExport4View = s4View === 'true';
        const sTtExplode = localStorage.getItem('stepviewer_snap_turntable_explode');
        if (sTtExplode === 'true' || sTtExplode === 'false') snapTurntableExplode = sTtExplode === 'true';
        const sPackSpec = localStorage.getItem('stepviewer_snap_shotpack_spec');
        if (sPackSpec === 'true' || sPackSpec === 'false') snapShotPackIncludeSpec = sPackSpec === 'true';
        const sVidOverlay = localStorage.getItem('stepviewer_snap_video_overlay');
        if (sVidOverlay && VALID_VIDEO_OVERLAYS.has(sVidOverlay)) snapVideoOverlayMode = sVidOverlay;
      }
    } catch (_) {
      // Ignore storage access failures in sandboxed contexts
    }

    // Re-sync branding fields from unified brandingStore without clobbering freshly loaded localStorage values
    const b = brandingStore.get();
    if (!loadedFromLocal.co && b.company) snapCompanyName = b.company;
    if (!loadedFromLocal.eng && b.engineer) snapEngineerName = b.engineer;
    if (!loadedFromLocal.rev && b.revision) snapRevision = formatRevDefault(b.revision);
    if (!loadedFromLocal.logo && b.logoDataUrl) syncLogoImageCache(b.logoDataUrl);
    if (!loadedFromLocal.note && (b.qrNote || b.notes)) snapQrNoteText = b.qrNote || b.notes;
    if (!loadedFromLocal.proj) snapProjectionStandard = b.projectionStandard === 'asme' ? 'asme' : 'iso';

    seedFromSwMetadata();
    if (!storeUnsubModelLoaded && typeof store?.on === 'function') {
      storeUnsubModelLoaded = store.on('modelLoaded', (payload) => {
        seedFromSwMetadata(payload?.swMetadata || store.get('swMetadata'));
        updateSnapshotUIFromState();
      });
    }
    if (!brandingUnsub && typeof brandingStore.subscribe === 'function') {
      brandingUnsub = brandingStore.subscribe((snap, changedKeys) => {
        let dirty = false;
        if (changedKeys.includes('company') && snapCompanyName !== snap.company) { snapCompanyName = snap.company; dirty = true; }
        if (changedKeys.includes('engineer') && snapEngineerName !== snap.engineer) { snapEngineerName = snap.engineer; dirty = true; }
        if (changedKeys.includes('revision') && snapRevision !== snap.revision) { snapRevision = formatRevDefault(snap.revision); dirty = true; }
        if (changedKeys.includes('logoDataUrl') && snapCompanyLogoDataUrl !== snap.logoDataUrl) { syncLogoImageCache(snap.logoDataUrl); dirty = true; }
        if ((changedKeys.includes('qrNote') || changedKeys.includes('notes')) && snapQrNoteText !== (snap.qrNote || snap.notes)) {
          snapQrNoteText = snap.qrNote || snap.notes;
          dirty = true;
        }
        if (changedKeys.includes('projectionStandard')) {
          const np = snap.projectionStandard === 'asme' ? 'asme' : 'iso';
          if (snapProjectionStandard !== np) { snapProjectionStandard = np; dirty = true; }
        }
        if (dirty) updateSnapshotUIFromState();
      });
    }

    updateSnapshotUIFromState();
  }

  function setupListeners() {
    if (typeof document === 'undefined' || listenersBound) return;
    listenersBound = true;

    document.querySelectorAll?.('.snap-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const presetId = btn.getAttribute('data-preset');
        if (presetId) applyStudioPreset(presetId);
      });
    });

    document.querySelectorAll?.('.snap-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mode');
        if (mode && VALID_BACKDROP_MODES.has(mode)) {
          activePresetId = '';
          snapExportMode = mode;
          saveLocal('stepviewer_snap_mode', mode);
          updateSnapshotUIFromState();
        }
      });
    });

    document.getElementById('snap-custom-color')?.addEventListener('input', (e) => {
      const val = String(/** @type {HTMLInputElement} */ (e.target).value || '#1A1E26');
      snapCustomBgColor = val;
      saveLocal('stepviewer_snap_custom_color', val);
      updateSnapshotUIFromState();
    });

    document.querySelectorAll?.('.snap-rv-toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rv = btn.getAttribute('data-rv');
        if (rv && VALID_RV_LIGHTING.has(rv)) {
          activePresetId = '';
          snapUseRealView = rv;
          saveLocal('stepviewer_snap_rv', rv);
          updateSnapshotUIFromState();
        }
      });
    });

    document.getElementById('snap-rv-preset')?.addEventListener('change', (e) => {
      const val = String(/** @type {HTMLSelectElement} */ (e.target).value || 'match');
      if (VALID_RV_PRESETS.has(val)) {
        snapRealViewPreset = val;
        saveLocal('stepviewer_snap_rv_preset', val);
      }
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
        if (angle) {
          const cf = deps.cameraFraming || store.get('cameraFraming');
          if (cf && typeof cf.setStandardView === 'function') {
            cf.setStandardView(angle, { allowFlip: false });
          } else {
            document.getElementById('btn-view-' + angle)?.click();
          }
        }
        document.querySelectorAll('.snap-angle-btn').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.querySelectorAll?.('.snap-tb-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tb = btn.getAttribute('data-tb');
        if (tb) {
          activePresetId = '';
          snapTitleBlockMode = tb;
          saveLocal('stepviewer_snap_tb', tb);
          updateSnapshotUIFromState();
        }
      });
    });

    document.getElementById('snap-btn-autoframe')?.addEventListener('click', () => autoFrameModel(0.10));

    const boundCtrls = deps.getControls?.() || store.get('controls') || null;
    if (boundCtrls && typeof boundCtrls.addEventListener === 'function' && !controlsStartUnsub) {
      const onManualControlStart = () => clearCaptureSafeZoneMeta();
      boundCtrls.addEventListener('start', onManualControlStart);
      controlsStartUnsub = () => {
        if (typeof boundCtrls.removeEventListener === 'function') {
          boundCtrls.removeEventListener('start', onManualControlStart);
        }
      };
    }

    document.getElementById('snap-opt-thirds')?.addEventListener('change', (e) => {
      snapShowThirds = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_thirds', snapShowThirds);
      updateViewfinderOverlay();
    });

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
      updateViewfinderOverlay();
    });
    document.getElementById('snap-opt-overall-dims')?.addEventListener('change', (e) => {
      snapAutoOverallDims = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_auto_overall_dims', snapAutoOverallDims);
    });
    const bindSegmentedByIds = (
      /** @type {Record<string, string>} */ idMap,
      /** @type {string} */ selector,
      /** @type {string} */ attrName,
      /** @type {(val: string) => void} */ onSelect
    ) => {
      const seen = new Set();
      for (const [valKey, btnId] of Object.entries(idMap)) {
        const el = document.getElementById(btnId);
        if (el) {
          seen.add(el);
          el.addEventListener?.('click', () => onSelect(valKey));
        }
      }
      document.querySelectorAll?.(selector).forEach((btn) => {
        if (seen.has(btn)) return;
        btn.addEventListener('click', () => {
          const val = btn.getAttribute(attrName);
          if (val) onSelect(val);
        });
      });
    };

    bindSegmentedByIds(PROJ_STD_BUTTON_IDS, '.snap-proj-btn', 'data-proj', (proj) => {
      if (VALID_PROJECTION_STANDARDS.has(proj)) {
        snapProjectionStandard = proj;
        saveLocal('stepviewer_snap_proj_std', proj);
        updateSnapshotUIFromState();
      }
    });
    bindSegmentedByIds(SHEET_LAYOUT_BUTTON_IDS, '.snap-layout-btn', 'data-layout', (layout) => {
      if (VALID_SHEET_LAYOUTS.has(layout)) {
        snapSheetLayoutStyle = layout;
        saveLocal('stepviewer_snap_layout_style', layout);
        if (layout === 'clean_studio') clearCaptureSafeZoneMeta();
        updateSnapshotUIFromState();
        if (isSnapshotActive && (deps.getModelGroup?.() || store.get('modelGroup'))) {
          autoFrameModel(0.10);
        }
      }
    });
    bindSegmentedByIds(HUD_SCALE_BUTTON_IDS, '.snap-hud-btn', 'data-hud', (hud) => {
      if (VALID_HUD_SCALES.has(hud)) {
        snapHudScale = hud;
        saveLocal('stepviewer_snap_hud_scale', hud);
        updateSnapshotUIFromState();
      }
    });
    bindSegmentedByIds(SHEET_THEME_BUTTON_IDS, '.snap-stheme-btn', 'data-stheme', (stheme) => {
      if (VALID_SHEET_THEMES.has(stheme)) {
        snapSheetTheme = stheme;
        saveLocal('stepviewer_snap_sheet_theme', stheme);
        updateSnapshotUIFromState();
      }
    });
    bindSegmentedByIds(VIDEO_OVERLAY_BUTTON_IDS, '.snap-voverlay-btn', 'data-voverlay', (vo) => {
      if (VALID_VIDEO_OVERLAYS.has(vo)) {
        snapVideoOverlayMode = vo;
        saveLocal('stepviewer_snap_video_overlay', vo);
        updateSnapshotUIFromState();
      }
    });
    document.getElementById('snap-review-callout')?.addEventListener('input', (e) => {
      snapReviewCalloutText = /** @type {HTMLInputElement} */ (e.target).value;
    });
    document.getElementById('snap-qr-note')?.addEventListener('input', (e) => {
      snapQrNoteText = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_note', snapQrNoteText);
      brandingStore.set({ qrNote: snapQrNoteText, notes: snapQrNoteText });
    });

    document.getElementById('snap-brand-company')?.addEventListener('input', (e) => {
      snapCompanyName = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_company', snapCompanyName);
      brandingStore.set({ company: snapCompanyName });
    });
    document.getElementById('snap-brand-engineer')?.addEventListener('input', (e) => {
      snapEngineerName = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_engineer', snapEngineerName);
      brandingStore.set({ engineer: snapEngineerName });
    });
    document.getElementById('snap-brand-revision')?.addEventListener('input', (e) => {
      snapRevision = /** @type {HTMLInputElement} */ (e.target).value || 'REV A';
      saveLocal('stepviewer_snap_revision', snapRevision);
      brandingStore.set({ revision: snapRevision });
    });
    document.getElementById('snap-btn-logo-upload')?.addEventListener('click', () => {
      document.getElementById('snap-brand-logo-input')?.click();
    });
    document.getElementById('snap-brand-logo-input')?.addEventListener('change', (e) => {
      const input = /** @type {HTMLInputElement} */ (e.target);
      const file = input?.files?.[0];
      if (file) {
        handleLogoFileChange(file).catch((err) => toast(`Logo upload failed: ${err?.message || err}`, 'error'));
      }
    });
    document.getElementById('snap-btn-logo-clear')?.addEventListener('click', () => clearBrandingLogo());
    document.getElementById('snap-opt-watermark')?.addEventListener('change', (e) => {
      snapWatermarkEnabled = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_wm_on', snapWatermarkEnabled);
      updateSnapshotUIFromState();
    });
    document.getElementById('snap-watermark-text')?.addEventListener('input', (e) => {
      snapWatermarkText = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_wm_text', snapWatermarkText);
    });

    document.querySelectorAll?.('.snap-turntable-dur-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dur = parseInt(btn.getAttribute('data-dur') || '6', 10);
        if (dur) {
          snapTurntableDurationSec = dur;
          updateSnapshotUIFromState();
        }
      });
    });
    document.getElementById('snap-opt-turntable-explode')?.addEventListener('change', (e) => {
      snapTurntableExplode = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_turntable_explode', snapTurntableExplode);
    });
    document.getElementById('snap-btn-turntable')?.addEventListener('click', () => {
      startTurntableRecording().catch((err) => toast(`Turntable export failed: ${err?.message || err}`, 'error'));
    });
    document.getElementById('snap-btn-turntable-cancel')?.addEventListener('click', () => cancelTurntableRecording());
    document.getElementById('snap-opt-shotpack-spec')?.addEventListener('change', (e) => {
      snapShotPackIncludeSpec = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
      saveLocal('stepviewer_snap_shotpack_spec', snapShotPackIncludeSpec);
    });
    document.getElementById('snap-btn-shotpack')?.addEventListener('click', () => {
      runClientShotPack().catch((err) => toast(`Shot pack export failed: ${err?.message || err}`, 'error'));
    });
    document.getElementById('snap-btn-shotpack-cancel')?.addEventListener('click', () => cancelClientShotPack());

    document.getElementById('snap-btn-preview')?.addEventListener('click', () => {
      generateLivePreview().catch((err) => toast(`Preview failed: ${err?.message || err}`, 'error'));
    });
    document.getElementById('snap-btn-preview-clear')?.addEventListener('click', () => {
      lastPreviewDataUrl = '';
      lastPreviewMetaText = '';
      const box = document.getElementById('snap-preview-box');
      if (box) box.style.display = 'none';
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

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !resizeCleanupFn) {
      const onResize = () => {
        if (isSnapshotActive) updateViewfinderOverlay();
      };
      window.addEventListener('resize', onResize);
      resizeCleanupFn = () => window.removeEventListener('resize', onResize);
    }

    init();
  }

  return {
    init,
    setupListeners,
    executeEngineeringExport,
    quickCopyStudioRender,
    applyStudioPreset,
    generateLivePreview,
    startTurntableRecording,
    cancelTurntableRecording,
    runClientShotPack,
    cancelClientShotPack,
    handleLogoFileChange,
    clearBrandingLogo,
    getTurntableRecorder: () => activeTurntableCtrl,
    drawEngineeringTitleBlock,
    drawDynamicScaleBar,
    drawReviewCalloutBanner,
    formatBoundingEnvelope,
    computeAssemblyMassAndMaterial,
    resolveCadFormatStandard,
    computeTargetDimensions,
    computeScaleBarSpec,
    computeCaptureSafeZoneFrame,
    autoFrameModel,
    updateViewfinderOverlay,
    onCaptureStudioVisibilityChanged,
    getState: () => ({
      isSnapshotActive,
      activePresetId,
      snapExportMode,
      snapCustomBgColor,
      snapUseRealView,
      snapRealViewPreset,
      snapExportScale,
      snapTitleBlockMode,
      snapAspectRatio,
      snapExportFormat,
      snapExportIncludeQR,
      snapExportIncludeMat,
      snapExportIncludeShadow,
      snapExportIncludeDims,
      snapExportIncludeScaleBar,
      snapExport4View,
      snapShowThirds,
      snapReviewCalloutText,
      snapQrNoteText,
      snapCompanyName,
      snapEngineerName,
      snapRevision,
      snapCompanyLogoDataUrl,
      snapWatermarkEnabled,
      snapWatermarkText,
      snapTurntableDurationSec,
      snapTurntableExplode,
      snapShotPackIncludeSpec,
      snapProjectionStandard,
      snapSheetLayoutStyle,
      snapHudScale,
      snapSheetTheme,
      snapAutoOverallDims,
      snapVideoOverlayMode,
      lastPreviewDataUrl,
      lastPreviewMetaText
    }),
    setState: (/** @type {Record<string, any>} */ partial) => {
      if (!partial || typeof partial !== 'object') return;
      if (partial.activePresetId !== undefined) activePresetId = String(partial.activePresetId || '');
      if (partial.snapExportMode !== undefined) snapExportMode = partial.snapExportMode;
      if (partial.snapCustomBgColor !== undefined) snapCustomBgColor = String(partial.snapCustomBgColor || '#1A1E26');
      if (partial.snapUseRealView !== undefined) snapUseRealView = partial.snapUseRealView;
      if (partial.snapRealViewPreset !== undefined) snapRealViewPreset = partial.snapRealViewPreset;
      if (partial.snapExportScale !== undefined) snapExportScale = partial.snapExportScale;
      if (partial.snapTitleBlockMode !== undefined) snapTitleBlockMode = partial.snapTitleBlockMode;
      if (partial.snapAspectRatio !== undefined) snapAspectRatio = partial.snapAspectRatio;
      if (partial.snapExportFormat !== undefined) snapExportFormat = partial.snapExportFormat;
      if (partial.snapExportIncludeQR !== undefined) snapExportIncludeQR = Boolean(partial.snapExportIncludeQR);
      if (partial.snapExportIncludeMat !== undefined) snapExportIncludeMat = Boolean(partial.snapExportIncludeMat);
      if (partial.snapExportIncludeShadow !== undefined) snapExportIncludeShadow = Boolean(partial.snapExportIncludeShadow);
      if (partial.snapExportIncludeDims !== undefined) snapExportIncludeDims = Boolean(partial.snapExportIncludeDims);
      if (partial.snapExportIncludeScaleBar !== undefined) {
        snapExportIncludeScaleBar = Boolean(partial.snapExportIncludeScaleBar);
      }
      if (partial.snapExport4View !== undefined) snapExport4View = Boolean(partial.snapExport4View);
      if (partial.snapShowThirds !== undefined) snapShowThirds = Boolean(partial.snapShowThirds);
      if (partial.snapReviewCalloutText !== undefined) snapReviewCalloutText = String(partial.snapReviewCalloutText || '');
      if (partial.snapQrNoteText !== undefined) snapQrNoteText = String(partial.snapQrNoteText || '');
      if (partial.snapCompanyName !== undefined) snapCompanyName = String(partial.snapCompanyName || '');
      if (partial.snapEngineerName !== undefined) snapEngineerName = String(partial.snapEngineerName || '');
      if (partial.snapRevision !== undefined) snapRevision = String(partial.snapRevision || 'REV A');
      if (partial.snapCompanyLogoDataUrl !== undefined) syncLogoImageCache(String(partial.snapCompanyLogoDataUrl || ''));
      if (partial.snapWatermarkEnabled !== undefined) snapWatermarkEnabled = Boolean(partial.snapWatermarkEnabled);
      if (partial.snapWatermarkText !== undefined) snapWatermarkText = String(partial.snapWatermarkText || '');
      if (partial.snapTurntableDurationSec !== undefined) {
        snapTurntableDurationSec = Number(partial.snapTurntableDurationSec) || 6;
      }
      if (partial.snapTurntableExplode !== undefined) snapTurntableExplode = Boolean(partial.snapTurntableExplode);
      if (partial.snapShotPackIncludeSpec !== undefined) snapShotPackIncludeSpec = Boolean(partial.snapShotPackIncludeSpec);
      if (partial.snapProjectionStandard !== undefined && VALID_PROJECTION_STANDARDS.has(String(partial.snapProjectionStandard))) {
        snapProjectionStandard = String(partial.snapProjectionStandard);
      }
      if (partial.snapSheetLayoutStyle !== undefined && VALID_SHEET_LAYOUTS.has(String(partial.snapSheetLayoutStyle))) {
        snapSheetLayoutStyle = String(partial.snapSheetLayoutStyle);
      }
      if (partial.snapHudScale !== undefined && VALID_HUD_SCALES.has(String(partial.snapHudScale))) {
        snapHudScale = String(partial.snapHudScale);
      }
      if (partial.snapSheetTheme !== undefined && VALID_SHEET_THEMES.has(String(partial.snapSheetTheme))) {
        snapSheetTheme = String(partial.snapSheetTheme);
      }
      if (partial.snapAutoOverallDims !== undefined) snapAutoOverallDims = Boolean(partial.snapAutoOverallDims);
      if (partial.snapVideoOverlayMode !== undefined && VALID_VIDEO_OVERLAYS.has(String(partial.snapVideoOverlayMode))) {
        snapVideoOverlayMode = String(partial.snapVideoOverlayMode);
      }
      updateSnapshotUIFromState();
    }
  };
}
