/**
 * QuickLook CAD Studio v4.5 - Capture Studio Pro Engine (ES module)
 *
 * Native RealView v3 + GTAO bilateral SSAO + 2048px Reflector + Alpha Shadow-Catcher,
 * decoupled Backdrop/Lighting controls, 4 One-Click Smart Presets, offline ISO 18004 QR
 * passport & client branding overlays (captureOverlays.js), live quick preview,
 * 360-degree RealView turntable video (.webm), and 5-angle client shot pack (.zip).
 */

import * as THREE from 'three';
import { cadStore, getUnitMeta } from '../core/cadStore.js';
import { sanitizeFilename } from '../core/sanitize.js';
import {
  resolveOverlayTheme,
  formatBoundingEnvelope,
  computeAssemblyMassAndMaterial,
  resolveCadFormatStandard,
  computeScaleBarSpec,
  drawStudioBackdrop,
  drawDynamicScaleBar as overlayDrawDynamicScaleBar,
  drawReviewCalloutBanner as overlayDrawReviewCalloutBanner,
  drawWatermarkOverlay,
  drawQrPassportCornerBadge,
  drawEngineeringTitleBlock as overlayDrawEngineeringTitleBlock
} from './captureOverlays.js';
import { createTurntableRecorder } from '../tools/turntableRecorder.js';
import { exportClientShotPack } from '../tools/shotPackExporter.js';

export {
  resolveOverlayTheme,
  formatBoundingEnvelope,
  computeAssemblyMassAndMaterial,
  resolveCadFormatStandard,
  computeScaleBarSpec,
  drawStudioBackdrop,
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
    label: 'Client Studio',
    snapExportMode: 'realview',
    snapTitleBlockMode: 'none',
    snapUseRealView: 'on',
    snapExportScale: 2,
    snapExportFormat: 'png',
    snapExport4View: false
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
    snapExport4View: false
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
    snapExport4View: false
  }),
  spec_sheet: Object.freeze({
    id: 'spec_sheet',
    buttonId: 'snap-preset-spec',
    label: 'Spec Sheet',
    snapExportMode: 'dark',
    snapTitleBlockMode: 'full',
    snapExportIncludeQR: true,
    snapExportIncludeMat: true,
    snapExportIncludeScaleBar: true,
    snapExportScale: 2
  })
});

const RV_LIGHTING_BUTTON_IDS = Object.freeze({
  auto: 'snap-rv-auto',
  on: 'snap-rv-on',
  off: 'snap-rv-off'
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
function extractSwMetadataSeeds(swMeta) {
  if (!swMeta || typeof swMeta !== 'object') return {};
  const custom = swMeta.customProperties && typeof swMeta.customProperties === 'object' ? swMeta.customProperties : {};
  const pick = (/** @type {string[]} */ keys) => {
    for (const k of keys) {
      const v = swMeta[k] !== undefined ? swMeta[k] : custom[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  };
  return {
    partName: pick(['partName', 'PartName', 'title', 'Title', 'PartNo', 'DocumentName']),
    companyName: pick(['companyName', 'CompanyName', 'Company', 'Organization']),
    engineerName: pick(['engineerName', 'drawnBy', 'DrawnBy', 'Author', 'Engineer']),
    revision: pick(['revision', 'Revision', 'Rev']),
    description: pick(['description', 'Description', 'Subject']),
    material: pick(['material', 'Material'])
  };
}

/**
 * Create the v4.5 Capture Studio Pro controller.
 * @param {Record<string, any>} [deps]
 */
export function createCaptureStudio(deps = {}) {
  const store = deps.store || cadStore;

  let isSnapshotActive = false;
  let snapExportMode = 'realview';
  let snapCustomBgColor = '#1A1E26';
  let snapUseRealView = 'auto';
  let snapRealViewPreset = 'match';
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
  let snapShowThirds = false;
  let snapReviewCalloutText = '';
  let snapQrNoteText = '';
  let snapCompanyName = '';
  let snapEngineerName = '';
  let snapRevision = 'REV 4.5';
  let snapCompanyLogoDataUrl = '';
  /** @type {any} */
  let snapLogoImageObj = null;
  let snapWatermarkEnabled = false;
  let snapWatermarkText = 'CONFIDENTIAL';
  let snapTurntableDurationSec = 6;
  let snapTurntableExplode = false;
  let snapShotPackIncludeSpec = true;
  let activePresetId = '';
  let lastPreviewDataUrl = '';
  let lastPreviewMetaText = '';
  let listenersBound = false;
  let storeUnsubModelLoaded = /** @type {(() => void) | null} */ (null);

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
    if (seeds.revision && snapRevision === 'REV 4.5') snapRevision = seeds.revision;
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
      revision: opts.revision !== undefined ? opts.revision : snapRevision || swSeeds.revision || 'REV 4.5',
      logoImage: opts.logoImage !== undefined ? opts.logoImage : snapLogoImageObj,
      includeQR,
      includeScaleBar,
      includeMat,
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
   * 4-Up Multi-View Contact Sheet Renderer aligned with active Up-Axis (`Y`, `Z`, `X`, or Custom).
   * @param {CanvasRenderingContext2D} compCtx
   * @param {number} targetW
   * @param {number} targetH
   * @param {any} sceneObj
   * @param {any} cameraObj
   * @param {any} rendererObj
   * @param {any} controlsObj
   * @param {string} mode
   * @param {{ renderPassFn?: (w: number, h: number) => void, upAxisController?: any, theme?: any }} [extra]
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
    const halfW = Math.floor(targetW / 2);
    const halfH = Math.floor(targetH / 2);
    const center = controlsObj?.target ? controlsObj.target.clone() : new THREE.Vector3(0, 0, 0);
    const dist = cameraObj.position?.distanceTo ? Math.max(cameraObj.position.distanceTo(center), 10) : 100;

    const upCtrl = extra.upAxisController || deps.upAxisController || store.get('upAxisController') || null;
    const std = upCtrl && typeof upCtrl.getStandardViews === 'function' ? upCtrl.getStandardViews() : null;
    const upBase = std?.up ? std.up.clone().normalize() : new THREE.Vector3(0, 1, 0);
    const frontDir = std?.front ? std.front.clone().normalize() : new THREE.Vector3(0, 0, 1);
    const rightDir = std?.right ? std.right.clone().normalize() : new THREE.Vector3(1, 0, 0);
    const topDir = std?.top ? std.top.clone().normalize() : upBase.clone();
    const isoDir = std?.iso ? std.iso.clone().normalize() : new THREE.Vector3(1, 0.85, 1).normalize();
    const topUp = frontDir.clone().negate();

    const views = [
      { label: 'FRONT', x: 0, y: 0, dir: frontDir, up: upBase },
      { label: 'RIGHT', x: halfW, y: 0, dir: rightDir, up: upBase },
      { label: 'TOP', x: 0, y: halfH, dir: topDir, up: topUp },
      { label: 'ISOMETRIC', x: halfW, y: halfH, dir: isoDir, up: upBase }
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
    const theme = extra.theme || resolveOverlayTheme(mode);

    for (const v of views) {
      cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
      cameraObj.up.copy(v.up);
      cameraObj.lookAt(center);
      if (controlsObj?.update) {
        controlsObj.target.copy(center);
        controlsObj.update();
        // Enforce exact view direction & up even if orbit controller nudged it
        cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
        cameraObj.up.copy(v.up);
        cameraObj.lookAt(center);
      }

      if (typeof extra.renderPassFn === 'function') {
        extra.renderPassFn(halfW, halfH);
      } else {
        rendererObj.render(sceneObj, cameraObj);
      }
      compCtx.drawImage(rendererObj.domElement, v.x, v.y, halfW, halfH);

      compCtx.save();
      const tagPad = Math.round(22 * uiScale);
      const tagX = v.x + tagPad;
      const tagY = v.y + tagPad;
      const tw = Math.round(78 * uiScale);
      const th = Math.round(20 * uiScale);
      compCtx.fillStyle = theme.panelTranslucent;
      compCtx.strokeStyle = theme.frameBorder;
      compCtx.lineWidth = 1;
      compCtx.fillRect(tagX, tagY, tw, th);
      compCtx.strokeRect(tagX, tagY, tw, th);
      compCtx.fillStyle = theme.accent;
      compCtx.font = `700 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      compCtx.textAlign = 'center';
      compCtx.textBaseline = 'middle';
      compCtx.fillText(v.label, tagX + Math.round(tw / 2), tagY + Math.round(th / 2));
      compCtx.restore();
    }

    compCtx.save();
    compCtx.strokeStyle = theme.frameBorder;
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
    if (effectiveBackdrop === 'transparent' || effectiveBackdrop === 'blueprint' || effectiveBackdrop === 'custom') {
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
     */
    function renderPass(w, h) {
      rendererObj.setPixelRatio?.(1);
      rendererObj.setSize?.(w, h, false);
      if (ssaoShouldRun) {
        ssaoObj.renderOffscreen(rendererObj, sceneObj, cameraObj, null, {
          width: w,
          height: h,
          displayMode: activeDisplayMode
        });
      } else {
        rendererObj.render(sceneObj, cameraObj);
      }
    }

    const realViewPresetIsLight = isRealViewPresetLight(resolvedRvPresetId, realViewObj);
    const overlayTheme = resolveOverlayTheme(effectiveBackdrop, realViewPresetIsLight);

    function restore() {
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
    const use4View =
      opts.fourView !== undefined
        ? Boolean(opts.fourView)
        : Boolean(snapExport4View && (exportTbMode === 'full' || exportTbMode === 'spec_sheet'));

    const copyLabel = typeof document !== 'undefined' ? document.getElementById('snap-copy-label') : null;
    const origCopyText = copyLabel ? copyLabel.textContent || 'Copy Image' : 'Copy Image';
    if (destination === 'clipboard' && copyLabel) copyLabel.textContent = 'Rendering...';

    let session = null;
    let dataUrl = '';

    try {
      session = acquireStudioCaptureSession(Object.assign({}, opts, { destination }));
      const { targetW, targetH } = computeTargetDimensions(session.origW, session.origH, exportScale, exportAspect);

      const compCanvas =
        typeof opts.createCanvas === 'function' ? opts.createCanvas(targetW, targetH) : document.createElement('canvas');
      compCanvas.width = targetW;
      compCanvas.height = targetH;
      const ctx = compCanvas.getContext('2d');

      if (session.effectiveBackdrop === 'blueprint' || session.effectiveBackdrop === 'custom') {
        drawStudioBackdrop(ctx, targetW, targetH, session.effectiveBackdrop, session.customColor);
      }

      if (use4View) {
        renderFourViewContactSheetToCanvas(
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
            theme: session.overlayTheme
          }
        );
      } else {
        const targetAspect = targetW / targetH;
        const cam = session.cameraObj;
        if (cam.isOrthographicCamera && cam.userData?.baseHalfH) {
          const halfH = cam.userData.baseHalfH;
          cam.left = -halfH * targetAspect;
          cam.right = halfH * targetAspect;
          cam.top = halfH;
          cam.bottom = -halfH;
        } else {
          cam.aspect = targetAspect;
        }
        cam.updateProjectionMatrix?.();

        if (session.includeDims && typeof deps.updateScreenSpaceAnnotations === 'function') {
          deps.updateScreenSpaceAnnotations();
        }

        session.renderPass(targetW, targetH);
        ctx.drawImage(session.rendererObj.domElement, 0, 0, targetW, targetH);
      }

      drawEngineeringTitleBlock(
        ctx,
        targetW,
        targetH,
        session.overlayTheme,
        Object.assign({}, opts, {
          titleBlockMode: session.exportTbMode,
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
      if (session) session.restore();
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

  /**
   * Apply one of the 4 one-click Smart Studio Presets and refresh UI.
   * @param {'client_studio'|'cutout_png'|'review_shot'|'spec_sheet'|string} presetId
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
    updateSnapshotUIFromState();
    toast('Company logo loaded for ISO 7200 Spec Sheet');
    return true;
  }

  function clearBrandingLogo() {
    syncLogoImageCache('');
    saveLocal('stepviewer_snap_logo', '');
    updateSnapshotUIFromState();
  }

  const turntableRecorder = createTurntableRecorder({
    store,
    getScene: () => deps.getScene?.() || store.get('scene'),
    getCamera: () => deps.getCamera?.() || store.get('camera'),
    getRenderer: () => deps.getRenderer?.() || store.get('renderer'),
    getControls: () => deps.getControls?.() || store.get('controls'),
    getUpAxisController: () => deps.upAxisController || store.get('upAxisController'),
    getExplodedView: () => deps.explodedView || store.get('explodedView'),
    getBodies: () => deps.getBodies?.() || store.get('modelBodies') || [],
    getModelName: () => deps.getModelName?.() || store.get('currentLoadedModelName') || 'CAD_Model',
    postHostMessage: (msg) => postHost(msg),
    requestRender: (n) => deps.requestRender?.(n),
    showToast: toast
  });

  /** @param {Record<string, any>} [options] */
  async function startTurntableRecording(options = {}) {
    const durationSec = Number(options.durationSec || snapTurntableDurationSec || 6);
    const includeExplode =
      options.includeExplode !== undefined ? Boolean(options.includeExplode) : Boolean(snapTurntableExplode);
    const width = Number(options.width || (snapExportScale >= 2 ? 1920 : 1280));
    const height = Number(options.height || (snapExportScale >= 2 ? 1080 : 720));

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
        scale: options.scale || snapExportScale
      })
    );

    const frameRec = createTurntableRecorder({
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
    if (turntableRecorder.isRecording()) {
      turntableRecorder.cancel();
      return true;
    }
    return false;
  }

  /** @param {Record<string, any>} [options] */
  async function runClientShotPack(options = {}) {
    const includeSpecSheet =
      options.includeSpecSheet !== undefined ? Boolean(options.includeSpecSheet) : Boolean(snapShotPackIncludeSpec);
    const statusEl = typeof document !== 'undefined' ? document.getElementById('snap-shotpack-status') : null;
    if (statusEl) statusEl.textContent = 'Capturing angles...';

    try {
      const result = await exportClientShotPack(
        {
          store,
          getCamera: () => deps.getCamera?.() || store.get('camera'),
          getControls: () => deps.getControls?.() || store.get('controls'),
          getModelGroup: () => deps.getModelGroup?.() || store.get('modelGroup'),
          getUpAxisController: () => deps.upAxisController || store.get('upAxisController'),
          getModelName: () => deps.getModelName?.() || store.get('currentLoadedModelName') || 'CAD_Model',
          postHostMessage: (msg) => postHost(msg),
          requestRender: (n) => deps.requestRender?.(n),
          showToast: toast,
          renderSingleCapture: (viewOpts) => executeEngineeringExport('memory', '', viewOpts)
        },
        Object.assign({}, options, {
          includeSpecSheet,
          scale: options.scale || snapExportScale,
          mode: options.mode || snapExportMode,
          format: options.format || (snapExportFormat === 'webp' ? 'webp' : 'png'),
          onProgress: (pct, info) => {
            if (statusEl) statusEl.textContent = `Packing ${info.viewKey} (${pct}%)...`;
            options.onProgress?.(pct, info);
          }
        })
      );
      if (statusEl) statusEl.textContent = `Ready (${result.entries.length} files)`;
      return result;
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Export failed';
      throw err;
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
    const safeDistance =
      Math.max(radius / Math.sin(vFovRad / 2), radius / Math.sin(hFovRad / 2), 10) * paddingMultiplier;

    const currentTarget = ctrls?.target ? ctrls.target.clone() : center;
    const viewDir = cam.position.clone().sub(currentTarget);
    if (viewDir.lengthSq() < 1e-5) viewDir.set(1, 0.85, 1);
    viewDir.normalize();

    cam.position.copy(center).add(viewDir.multiplyScalar(safeDistance));
    cam.lookAt(center);
    if (cam.isOrthographicCamera) {
      const vpAspect =
        typeof window !== 'undefined' && window.innerWidth && window.innerHeight
          ? window.innerWidth / window.innerHeight
          : aspect;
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
    safeFrame.classList?.toggle?.('thirds-visible', Boolean(snapShowThirds));
    const ratio = (/** @type {Record<string, number | null>} */ (ASPECT_RATIOS))[snapAspectRatio];
    if (!ratio) {
      safeFrame.style.width = '100%';
      safeFrame.style.height = '100%';
    } else {
      const availW = Math.max(
        200,
        ((typeof window !== 'undefined' && window.innerWidth) || 1024) - (isSnapshotActive ? 410 : 48)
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
    setDisp('row-opt-mat', isSpecSheet);
    setDisp('row-opt-scalebar', isReview || isSpecSheet || isBadge);
    setDisp('snap-review-callout-container', isReview || isSpecSheet, 'flex');
    setDisp('snap-qr-custom-container', isBadge || Boolean(snapExportIncludeQR), 'flex');
    setDisp('snap-watermark-input-row', snapWatermarkEnabled, 'flex');

    updateViewfinderOverlay();
  }

  function init() {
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
        if (sCo !== null) snapCompanyName = sCo;
        const sEng = localStorage.getItem('stepviewer_snap_engineer');
        if (sEng !== null) snapEngineerName = sEng;
        const sRev = localStorage.getItem('stepviewer_snap_revision');
        if (sRev) snapRevision = sRev;
        const sLogo = localStorage.getItem('stepviewer_snap_logo');
        if (sLogo) syncLogoImageCache(sLogo);
        const sWmOn = localStorage.getItem('stepviewer_snap_wm_on');
        if (sWmOn === 'true' || sWmOn === 'false') snapWatermarkEnabled = sWmOn === 'true';
        const sWmTxt = localStorage.getItem('stepviewer_snap_wm_text');
        if (sWmTxt !== null) snapWatermarkText = sWmTxt;
        const sNote = localStorage.getItem('stepviewer_snap_note');
        if (sNote !== null) snapQrNoteText = sNote;
      }
    } catch (_) {
      // Ignore storage access failures in sandboxed contexts
    }

    seedFromSwMetadata();
    if (!storeUnsubModelLoaded && typeof store?.on === 'function') {
      storeUnsubModelLoaded = store.on('modelLoaded', (payload) => {
        seedFromSwMetadata(payload?.swMetadata || store.get('swMetadata'));
        updateSnapshotUIFromState();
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
        if (angle) document.getElementById('btn-view-' + angle)?.click();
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

    document.getElementById('snap-btn-autoframe')?.addEventListener('click', () => autoFrameModel(0.15));
    document.getElementById('btn-snap-autoframe')?.addEventListener('click', () => autoFrameModel(0.15));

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
    });
    document.getElementById('snap-review-callout')?.addEventListener('input', (e) => {
      snapReviewCalloutText = /** @type {HTMLInputElement} */ (e.target).value;
    });
    document.getElementById('snap-qr-note')?.addEventListener('input', (e) => {
      snapQrNoteText = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_note', snapQrNoteText);
    });

    document.getElementById('snap-brand-company')?.addEventListener('input', (e) => {
      snapCompanyName = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_company', snapCompanyName);
    });
    document.getElementById('snap-brand-engineer')?.addEventListener('input', (e) => {
      snapEngineerName = /** @type {HTMLInputElement} */ (e.target).value;
      saveLocal('stepviewer_snap_engineer', snapEngineerName);
    });
    document.getElementById('snap-brand-revision')?.addEventListener('input', (e) => {
      snapRevision = /** @type {HTMLInputElement} */ (e.target).value || 'REV 4.5';
      saveLocal('stepviewer_snap_revision', snapRevision);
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
    });
    document.getElementById('snap-btn-turntable')?.addEventListener('click', () => {
      startTurntableRecording().catch((err) => toast(`Turntable export failed: ${err?.message || err}`, 'error'));
    });
    document.getElementById('snap-btn-turntable-cancel')?.addEventListener('click', () => cancelTurntableRecording());
    document.getElementById('snap-opt-shotpack-spec')?.addEventListener('change', (e) => {
      snapShotPackIncludeSpec = Boolean(/** @type {HTMLInputElement} */ (e.target).checked);
    });
    document.getElementById('snap-btn-shotpack')?.addEventListener('click', () => {
      runClientShotPack().catch((err) => toast(`Shot pack export failed: ${err?.message || err}`, 'error'));
    });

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
    applyStudioPreset,
    generateLivePreview,
    startTurntableRecording,
    cancelTurntableRecording,
    runClientShotPack,
    handleLogoFileChange,
    clearBrandingLogo,
    getTurntableRecorder: () => activeTurntableCtrl || turntableRecorder,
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
      if (partial.snapRevision !== undefined) snapRevision = String(partial.snapRevision || 'REV 4.5');
      if (partial.snapCompanyLogoDataUrl !== undefined) syncLogoImageCache(String(partial.snapCompanyLogoDataUrl || ''));
      if (partial.snapWatermarkEnabled !== undefined) snapWatermarkEnabled = Boolean(partial.snapWatermarkEnabled);
      if (partial.snapWatermarkText !== undefined) snapWatermarkText = String(partial.snapWatermarkText || '');
      if (partial.snapTurntableDurationSec !== undefined) {
        snapTurntableDurationSec = Number(partial.snapTurntableDurationSec) || 6;
      }
      if (partial.snapTurntableExplode !== undefined) snapTurntableExplode = Boolean(partial.snapTurntableExplode);
      if (partial.snapShotPackIncludeSpec !== undefined) snapShotPackIncludeSpec = Boolean(partial.snapShotPackIncludeSpec);
      updateSnapshotUIFromState();
    }
  };
}
