/**
 * QuickLook CAD Studio v4.5 - Multi-Angle Client Shot Pack Exporter (.zip)
 *
 * Captures calibrated multi-angle views (Isometric, Front, Top, Right, Back,
 * plus optional ISO 7200 Spec Sheet), generates README_Specs.txt using canonical
 * cadStore units, packages into an uncompressed ZIP via fflate, and dispatches
 * SAVE_FILE over WebView2 IPC (or browser <a download> fallback when IPC returns false).
 */

import * as THREE from 'three';
import { zipSync, strToU8 } from 'fflate';
import {
  cadStore,
  convertFromMm,
  formatDensity,
  formatMass,
  getUnitMeta
} from '../core/cadStore.js';
import { sanitizeFilename } from '../core/sanitize.js';

/** @type {readonly string[]} */
export const CLIENT_SHOT_PACK_VIEWS = Object.freeze(['iso', 'front', 'top', 'right', 'back']);

/** @type {Readonly<Record<string, string>>} */
export const SHOT_PACK_VIEW_FILENAMES = Object.freeze({
  iso: '01_Isometric',
  front: '02_Front',
  top: '03_Top',
  right: '04_Right',
  left: '04_Left_ISO_E',
  back: '05_Back',
  spec_sheet: '06_ISO_SpecSheet',
  four_view: '07_4View_ContactSheet',
  '4view': '07_4View_ContactSheet'
});

/**
 * Decode a base64 data URL (or raw base64 string) into a Uint8Array.
 * Works cleanly in both browser (atob) and Node.js (Buffer) environments.
 * @param {string} dataUrl
 * @returns {Uint8Array}
 */
export function dataUrlToUint8Array(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) {
    throw new Error('Invalid base64 data URL: empty or non-string input');
  }
  const trimmed = dataUrl.trim();
  let base64 = trimmed;
  if (/^data:/i.test(trimmed)) {
    const match = /^data:[^,]*;base64,(.*)$/is.exec(trimmed);
    if (!match) {
      throw new Error('Unsupported data URL: expected base64 encoding');
    }
    base64 = match[1];
  }
  const cleanB64 = base64.replace(/\s+/g, '');
  if (!cleanB64) return new Uint8Array(0);

  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    const buf = NodeBuffer.from(cleanB64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
  }

  if (typeof atob === 'function') {
    const binary = atob(cleanB64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  throw new Error('Base64 decoder is unavailable in this environment');
}

/**
 * Encode a Uint8Array (or ArrayBuffer) into a base64 string safely without stack overflow.
 * @param {Uint8Array | ArrayBuffer} bytes
 * @returns {string}
 */
export function uint8ArrayToBase64(bytes) {
  const u8 = bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));

  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  if (NodeBuffer) {
    return NodeBuffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
  }

  const chunkSize = 0x8000;
  /** @type {string[]} */
  const chunks = [];
  for (let i = 0; i < u8.length; i += chunkSize) {
    const sub = u8.subarray(i, i + chunkSize);
    let str = '';
    for (let j = 0; j < sub.length; j++) {
      str += String.fromCharCode(sub[j]);
    }
    chunks.push(str);
  }
  return btoa(chunks.join(''));
}

/**
 * @param {any} deps
 * @param {Record<string, any>} payload
 * @returns {boolean}
 */
function postHost(deps, payload) {
  if (typeof deps?.postHostMessage === 'function') {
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

/**
 * Trigger browser file download fallback (called ONLY when postHost returns false).
 * @param {string} dataUrl
 * @param {string} fileName
 * @returns {boolean}
 */
function triggerBrowserDownload(dataUrl, fileName) {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return false;
  }
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body?.appendChild?.(a);
  a.click();
  document.body?.removeChild?.(a);
  return true;
}

/**
 * Extract bounding box dimensions { x, y, z } in mm from flexible inputs.
 * @param {any} bboxInput
 * @returns {{ x: number, y: number, z: number } | null}
 */
function extractBboxMm(bboxInput) {
  if (!bboxInput) return null;
  let x = NaN;
  let y = NaN;
  let z = NaN;
  if (Array.isArray(bboxInput) && bboxInput.length >= 3) {
    x = Number(bboxInput[0]);
    y = Number(bboxInput[1]);
    z = Number(bboxInput[2]);
  } else if (typeof bboxInput === 'object') {
    x = Number(bboxInput.x);
    y = Number(bboxInput.y);
    z = Number(bboxInput.z);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return null;
  }
  return { x: Math.abs(x), y: Math.abs(y), z: Math.abs(z) };
}

/**
 * Resolve volume, mass, and material summary cleanly in canonical mm^3 and g/cm^3.
 * @param {Record<string, any>} meta
 * @param {ReturnType<typeof getUnitMeta>} unitMeta
 */
function resolveSpecsPhysicalSummary(meta, unitMeta) {
  const physProps = meta.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const bodies = Array.isArray(meta.bodies) ? meta.bodies : (cadStore.get('modelBodies') || []);
  const storeDensity = Number(cadStore.get('activeMaterialDensity'));
  const defaultDensity = (typeof meta.densityGPerCm3 === 'number' && meta.densityGPerCm3 > 0)
    ? meta.densityGPerCm3
    : (Number.isFinite(storeDensity) && storeDensity > 0 ? storeDensity : 2.7);
  const defaultMatName = String(
    meta.materialName || cadStore.get('activeMaterialName') || 'Aluminum 6061-T6'
  );

  const visibleBodies = bodies.filter((b) => b && !b.isHidden && (!b.mesh || b.mesh.visible !== false));

  let totalVolumeMm3 = typeof meta.volumeMm3 === 'number' && Number.isFinite(meta.volumeMm3)
    ? Math.abs(meta.volumeMm3)
    : 0;
  let totalMassGrams = typeof meta.massGrams === 'number' && Number.isFinite(meta.massGrams)
    ? Math.max(0, meta.massGrams)
    : -1;
  /** @type {Set<string>} */
  const matNames = new Set();
  /** @type {number[]} */
  const densities = [];

  if (totalVolumeMm3 <= 0 && visibleBodies.length > 0) {
    let computedMass = 0;
    for (let i = 0; i < visibleBodies.length; i++) {
      const b = visibleBodies[i];
      const rawVol = typeof b.volumeMm3 === 'number'
        ? b.volumeMm3
        : (b.data && typeof b.data.volumeMm3 === 'number'
            ? b.data.volumeMm3
            : (b.mesh?.userData && typeof b.mesh.userData.volumeMm3 === 'number' ? b.mesh.userData.volumeMm3 : 0));
      const vol = Math.abs(Number(rawVol) || 0);
      const dens = (typeof b.materialDensity === 'number' && b.materialDensity > 0)
        ? b.materialDensity
        : (b.data && typeof b.data.materialDensity === 'number' && b.data.materialDensity > 0
            ? b.data.materialDensity
            : defaultDensity);
      const mName = b.materialPreset || b.materialName || b.data?.materialPreset || defaultMatName;
      matNames.add(String(mName));
      densities.push(dens);
      totalVolumeMm3 += vol;
      if (typeof b.massGrams === 'number' && b.massGrams >= 0) {
        computedMass += b.massGrams;
      } else {
        computedMass += (vol / 1000.0) * dens;
      }
    }
    if (totalMassGrams < 0) totalMassGrams = computedMass;
  } else if (totalVolumeMm3 <= 0 && physProps && typeof physProps.volumeMm3 === 'number' && physProps.volumeMm3 > 0) {
    totalVolumeMm3 = Math.abs(physProps.volumeMm3);
  }

  if (totalMassGrams < 0) {
    totalMassGrams = (totalVolumeMm3 / 1000.0) * defaultDensity;
  }
  if (matNames.size === 0) {
    matNames.add(defaultMatName);
    densities.push(defaultDensity);
  }

  const materialLabel = matNames.size === 1
    ? `${Array.from(matNames)[0]} (${formatDensity(densities[0] || defaultDensity, unitMeta.id)})`
    : `Multi-Material (${Array.from(matNames).join(' + ')})`;

  const volFactor = Math.pow(unitMeta.factor, 3);
  const volumeConverted = totalVolumeMm3 * volFactor;
  const volumeLabel = `${volumeConverted.toFixed(unitMeta.volumeDecimals)} ${unitMeta.label}^3`;
  const massLabel = formatMass(totalMassGrams, unitMeta.id);

  const bodyCount = typeof meta.bodyCount === 'number'
    ? meta.bodyCount
    : (visibleBodies.length > 0 ? visibleBodies.length : (bodies.length || 1));
  const triangleCount = typeof meta.triangleCount === 'number'
    ? meta.triangleCount
    : (physProps && typeof physProps.triangles === 'number' ? Math.round(physProps.triangles) : 0);

  return {
    volumeLabel,
    massLabel,
    materialLabel,
    bodyCount,
    triangleCount
  };
}

/**
 * Build plain-text README_Specs.txt content for the Client Shot Pack archive.
 * Contains zero emojis and zero em dashes.
 * @param {Record<string, any>} [meta]
 * @returns {string}
 */
export function buildShotPackSpecsReadme(meta = {}) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const unitMeta = getUnitMeta(m.unit || cadStore.get('currentUnit') || 'mm');
  const partName = String(m.partName || m.fileName || m.modelName || cadStore.get('currentLoadedModelName') || 'CAD_Model');
  const format = String(m.format || cadStore.get('activeCadFormat') || 'STEP').toUpperCase();
  const dateStr = String(m.date || new Date().toISOString().slice(0, 10));
  const upAxis = String(m.upAxis || cadStore.get('effectiveUpAxis') || 'Y').toUpperCase();

  const physProps = m.physicalProps || cadStore.get('modelPhysicalProps') || null;
  const bboxMm = extractBboxMm(m.bbox || physProps?.bbox || null);
  let envelopeStr = 'N/A';
  if (bboxMm) {
    const dx = convertFromMm(bboxMm.x, unitMeta.id).toFixed(unitMeta.decimals);
    const dy = convertFromMm(bboxMm.y, unitMeta.id).toFixed(unitMeta.decimals);
    const dz = convertFromMm(bboxMm.z, unitMeta.id).toFixed(unitMeta.decimals);
    envelopeStr = `${dx} x ${dy} x ${dz} ${unitMeta.label}`;
  }

  const phys = resolveSpecsPhysicalSummary(m, unitMeta);
  const includedViews = Array.isArray(m.views) && m.views.length > 0
    ? m.views.join(', ')
    : CLIENT_SHOT_PACK_VIEWS.join(', ');
  const projectionStandardLabel = String(m.projectionStandard || 'iso').trim().toLowerCase() === 'asme'
    ? 'ASME Y14.3 Third-Angle (A)'
    : 'ISO 128-30 First-Angle (E)';

  const lines = [
    'QuickLook CAD Studio - Client Shot Pack Specification',
    '====================================================',
    `Part Name:           ${partName}`,
    `Format:              ${format}`,
    `Export Date:         ${dateStr}`,
    `Up-Axis:             ${upAxis}`,
    `Projection Standard: ${projectionStandardLabel}`,
    `Active Unit:         ${unitMeta.fullName} (${unitMeta.label})`,
    `Bounding Envelope:   ${envelopeStr}`,
    `Volume:              ${phys.volumeLabel}`,
    `Mass:                ${phys.massLabel}`,
    `Material:            ${phys.materialLabel}`,
    `Solids / Bodies:     ${phys.bodyCount}`,
    `Triangles:           ${phys.triangleCount}`,
    `Included Views:      ${includedViews}`
  ];

  if (typeof m.notes === 'string' && m.notes.trim()) {
    lines.push(`Notes:             ${m.notes.trim()}`);
  }

  lines.push('');
  return lines.join('\n');
}

/**
 * Snapshot complete camera and controls state prior to multi-angle rendering.
 * @param {any} camera
 * @param {any} controls
 */
function snapshotCameraAndControls(camera, controls) {
  const camAny = /** @type {any} */ (camera);
  return {
    pos: camera.position?.clone ? camera.position.clone() : null,
    quat: camera.quaternion?.clone ? camera.quaternion.clone() : null,
    up: camera.up?.clone ? camera.up.clone() : null,
    target: controls?.target?.clone ? controls.target.clone() : null,
    autoRotate: controls && 'autoRotate' in controls ? controls.autoRotate : undefined,
    aspect: camAny.aspect,
    zoom: camAny.zoom,
    left: camAny.left,
    right: camAny.right,
    top: camAny.top,
    bottom: camAny.bottom,
    view: camAny.view ? Object.assign({}, camAny.view) : null,
    hasBaseHalfH: Boolean(camAny.userData && Object.prototype.hasOwnProperty.call(camAny.userData, 'baseHalfH')),
    baseHalfH: camAny.userData?.baseHalfH,
    hasBaseDistance: Boolean(camAny.userData && Object.prototype.hasOwnProperty.call(camAny.userData, 'baseDistance')),
    baseDistance: camAny.userData?.baseDistance
  };
}

/**
 * Restore camera and controls state unconditionally inside finally.
 * @param {any} camera
 * @param {any} controls
 * @param {ReturnType<typeof snapshotCameraAndControls>} snap
 */
function restoreCameraAndControls(camera, controls, snap) {
  const camAny = /** @type {any} */ (camera);
  if (controls && snap.autoRotate !== undefined && 'autoRotate' in controls) {
    controls.autoRotate = snap.autoRotate;
  }

  if (snap.pos && camera.position?.copy) camera.position.copy(snap.pos);
  if (snap.up && camera.up?.copy) camera.up.copy(snap.up);
  if (snap.quat && camera.quaternion?.copy) camera.quaternion.copy(snap.quat);

  if (snap.target && controls?.target?.copy) {
    controls.target.copy(snap.target);
    controls.update?.();
    if (snap.pos && camera.position?.copy) camera.position.copy(snap.pos);
    if (snap.up && camera.up?.copy) camera.up.copy(snap.up);
    if (snap.quat && camera.quaternion?.copy) camera.quaternion.copy(snap.quat);
  }

  if (snap.view && snap.view.enabled && typeof camAny.setViewOffset === 'function') {
    camAny.setViewOffset(
      snap.view.fullWidth,
      snap.view.fullHeight,
      snap.view.offsetX,
      snap.view.offsetY,
      snap.view.width,
      snap.view.height
    );
  } else if (typeof camAny.clearViewOffset === 'function') {
    camAny.clearViewOffset();
  } else if (camAny.view) {
    if (snap.view) Object.assign(camAny.view, snap.view);
    else camAny.view.enabled = false;
  }

  if (snap.aspect !== undefined) camAny.aspect = snap.aspect;
  if (typeof snap.zoom === 'number') camAny.zoom = snap.zoom;
  if (camAny.isOrthographicCamera) {
    if (snap.left !== undefined) camAny.left = snap.left;
    if (snap.right !== undefined) camAny.right = snap.right;
    if (snap.top !== undefined) camAny.top = snap.top;
    if (snap.bottom !== undefined) camAny.bottom = snap.bottom;
  }

  if (camAny.userData) {
    if (snap.hasBaseHalfH) camAny.userData.baseHalfH = snap.baseHalfH;
    else delete camAny.userData.baseHalfH;
    if (snap.hasBaseDistance) camAny.userData.baseDistance = snap.baseDistance;
    else delete camAny.userData.baseDistance;
  }

  camera.updateProjectionMatrix?.();
}

/**
 * Export a multi-angle Client Shot Pack (.zip) containing calibrated standard views,
 * optional ISO 7200 Spec Sheet, and README_Specs.txt.
 *
 * @param {{
 *   store?: typeof cadStore,
 *   getCamera?: () => any,
 *   camera?: any,
 *   getControls?: () => any,
 *   controls?: any,
 *   getModelGroup?: () => any,
 *   modelGroup?: any,
 *   getUpAxisController?: () => any,
 *   upAxisController?: any,
 *   getModelName?: () => string,
 *   renderSingleCapture: (opts: Record<string, any>) => Promise<string>,
 *   postHostMessage?: (payload: Record<string, any>) => (boolean | void),
 *   showToast?: (msg: string, level?: string) => void,
 *   requestRender?: (frames?: number) => void
 * }} [deps]
 * @param {Record<string, any>} [options]
 */
const MAX_IPC_ZIP_WARNING_BYTES = 56 * 1024 * 1024;

/**
 * Multi-angle client shot pack exporter.
 *
 * @param {{
 *   store?: typeof cadStore,
 *   getCamera?: () => any,
 *   camera?: any,
 *   getControls?: () => any,
 *   controls?: any,
 *   getModelGroup?: () => any,
 *   modelGroup?: any,
 *   getUpAxisController?: () => any,
 *   upAxisController?: any,
 *   getModelName?: () => string,
 *   acquireSession?: (opts?: Record<string, any>) => any,
 *   renderSingleCapture: (opts: Record<string, any>) => Promise<string>,
 *   postHostMessage?: (payload: Record<string, any>) => (boolean | void),
 *   showToast?: (msg: string, level?: string) => void,
 *   requestRender?: (frames?: number) => void
 * }} deps
 * @param {{
 *   views?: string[],
 *   includeSpecSheet?: boolean,
 *   includeFourView?: boolean,
 *   imageFormat?: 'png'|'jpeg'|'jpg'|'webp'|string,
 *   format?: 'png'|'jpeg'|'jpg'|'webp'|string,
 *   width?: number,
 *   height?: number,
 *   margin?: number,
 *   signal?: AbortSignal | null,
 *   destination?: 'host'|'memory',
 *   onProgress?: (percent: number, meta?: { viewKey: string, index: number, total: number }) => void,
 *   fileName?: string,
 *   modelName?: string,
 *   partName?: string,
 *   cadFormat?: string,
 *   date?: string,
 *   upAxis?: string,
 *   projectionStandard?: 'iso'|'asme'|string,
 *   layoutStyle?: string,
 *   hudScale?: string,
 *   sheetTheme?: string,
 *   autoOverallDims?: boolean,
 *   fourView?: boolean,
 *   viewTitleBlockMode?: string,
 *   unit?: string,
 *   bbox?: { x: number, y: number, z: number } | null,
 *   physicalProps?: any,
 *   bodies?: any[],
 *   materialName?: string,
 *   densityGPerCm3?: number,
 *   volumeMm3?: number,
 *   massGrams?: number,
 *   notes?: string
 * }} [options]
 */
export async function exportClientShotPack(deps = /** @type {any} */ ({}), options = {}) {
  const signal = options.signal || null;
  if (signal && signal.aborted) {
    return {
      cancelled: true,
      saved: false,
      dispatchedVia: 'cancelled',
      fileName: '',
      zipBytes: new Uint8Array(0),
      dataUrl: '',
      entries: []
    };
  }

  const store = deps.store || cadStore;
  const camera = deps.getCamera?.() || deps.camera || store.get('camera') || null;
  const controls = deps.getControls?.() || deps.controls || store.get('controls') || null;
  const modelGroup = deps.getModelGroup?.() || deps.modelGroup || store.get('modelGroup') || null;
  const upAxisController = deps.getUpAxisController?.() || deps.upAxisController || store.get('upAxisController') || null;

  if (!camera) {
    throw new Error('Viewport camera is not initialized for shot pack export');
  }
  if (typeof deps.renderSingleCapture !== 'function') {
    throw new Error('renderSingleCapture dependency is required for shot pack export');
  }

  const baseViews = Array.isArray(options.views) && options.views.length > 0
    ? options.views.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
    : Array.from(CLIENT_SHOT_PACK_VIEWS);
  /** @type {string[]} */
  const viewList = [];
  for (let i = 0; i < baseViews.length; i++) {
    if (!viewList.includes(baseViews[i])) viewList.push(baseViews[i]);
  }
  if (options.includeSpecSheet === true && !viewList.includes('spec_sheet')) {
    viewList.push('spec_sheet');
  }
  if (options.includeFourView === true && !viewList.includes('4view') && !viewList.includes('four_view')) {
    viewList.push('four_view');
  }

  const projectionStandard = String(options.projectionStandard || 'iso').trim().toLowerCase() === 'asme'
    ? 'asme'
    : 'iso';
  const layoutStyle = options.layoutStyle !== undefined ? options.layoutStyle : undefined;
  const hudScale = options.hudScale !== undefined ? options.hudScale : undefined;
  const sheetTheme = options.sheetTheme !== undefined ? options.sheetTheme : undefined;
  const autoOverallDims = options.autoOverallDims !== undefined ? Boolean(options.autoOverallDims) : undefined;

  const rawFormat = String(options.imageFormat || options.format || 'png').toLowerCase();
  const normalizedFormat = rawFormat === 'jpeg' || rawFormat === 'jpg'
    ? 'jpeg'
    : (rawFormat === 'webp' ? 'webp' : 'png');
  const ext = normalizedFormat === 'jpeg' ? 'jpg' : normalizedFormat;

  const margin = THREE.MathUtils.clamp(
    typeof options.margin === 'number' && Number.isFinite(options.margin) ? options.margin : 0.15,
    0,
    0.45
  );
  const paddingMult = 1 / Math.max(0.2, 1 - margin);

  const views = (upAxisController && typeof upAxisController.getStandardViews === 'function')
    ? upAxisController.getStandardViews()
    : {
        iso: new THREE.Vector3(1, 0.85, 1).normalize(),
        top: new THREE.Vector3(0, 1, 0),
        bottom: new THREE.Vector3(0, -1, 0),
        front: new THREE.Vector3(0, 0, 1),
        back: new THREE.Vector3(0, 0, -1),
        right: new THREE.Vector3(1, 0, 0),
        left: new THREE.Vector3(-1, 0, 0),
        up: new THREE.Vector3(0, 1, 0)
      };

  const snap = snapshotCameraAndControls(camera, controls);
  const camAny = /** @type {any} */ (camera);
  /** @type {any} */
  let sharedSession = null;

  try {
    if (typeof deps.acquireSession === 'function') {
      sharedSession = deps.acquireSession({
        ...options,
        format: normalizedFormat,
        destination: 'memory'
      });
    }

    if (controls && 'autoRotate' in controls) {
      controls.autoRotate = false;
    }

    if (typeof camAny.clearViewOffset === 'function') {
      camAny.clearViewOffset();
    } else if (camAny.view) {
      camAny.view.enabled = false;
    }

    // Compute bounding box & sphere of modelGroup in world space
    const box = new THREE.Box3();
    if (modelGroup) {
      modelGroup.updateMatrixWorld?.(true);
      box.setFromObject(modelGroup);
    }

    let center = controls?.target?.clone ? controls.target.clone() : new THREE.Vector3(0, 0, 0);
    let radius = 50;
    if (!box.isEmpty()) {
      center = box.getCenter(new THREE.Vector3());
      const sphere = new THREE.Sphere();
      box.getBoundingSphere(sphere);
      radius = Math.max(sphere.radius, 1.0);
    } else if (camera.position && controls?.target) {
      radius = Math.max(camera.position.distanceTo(controls.target) * 0.4, 1.0);
    }

    const aspect = (typeof options.width === 'number' && typeof options.height === 'number' && options.height > 0)
      ? (options.width / options.height)
      : (typeof camAny.aspect === 'number' && camAny.aspect > 0)
        ? camAny.aspect
        : ((typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0)
            ? (window.innerWidth / window.innerHeight)
            : (16 / 9));
    const fovDeg = (typeof camAny.fov === 'number' && camAny.fov > 0) ? camAny.fov : 45;
    const vFovRad = (fovDeg * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * Math.max(0.1, aspect));
    const distV = radius / Math.sin(vFovRad / 2);
    const distH = radius / Math.sin(hFovRad / 2);
    const dist = Math.max(distV, distH, 10) * paddingMult;

    if (camAny.isOrthographicCamera) {
      const halfH = Math.max(radius, radius / Math.max(0.1, aspect)) * paddingMult;
      const halfW = halfH * Math.max(0.1, aspect);
      camAny.left = -halfW;
      camAny.right = halfW;
      camAny.top = halfH;
      camAny.bottom = -halfH;
      camAny.zoom = 1.0;
      camAny.userData = Object.assign({}, camAny.userData, { baseHalfH: halfH, baseDistance: dist });
      camera.updateProjectionMatrix?.();
    }

    /** @type {Record<string, Uint8Array>} */
    const files = {};
    const totalViews = viewList.length;

    for (let i = 0; i < totalViews; i++) {
      if (signal && signal.aborted) {
        return {
          cancelled: true,
          saved: false,
          dispatchedVia: 'cancelled',
          fileName: '',
          zipBytes: new Uint8Array(0),
          dataUrl: '',
          entries: []
        };
      }

      const viewKey = viewList[i];
      const isFourViewKey = viewKey === '4view' || viewKey === 'four_view';
      const isSpecOrFourView = viewKey === 'spec_sheet' || isFourViewKey;
      const dirKey = isSpecOrFourView ? 'iso' : viewKey;
      const isIsoLeftView = dirKey === 'right' && projectionStandard === 'iso';
      const rawDir = isIsoLeftView
        ? (views.left || (views.right ? views.right.clone().negate() : new THREE.Vector3(-1, 0, 0)))
        : (views[dirKey] || views.iso || new THREE.Vector3(1, 0.85, 1));
      const dir = rawDir.clone().normalize();
      const targetUp = dirKey === 'top'
        ? (views.front ? views.front.clone().negate() : new THREE.Vector3(0, 0, -1))
        : dirKey === 'bottom'
          ? (views.front ? views.front.clone() : new THREE.Vector3(0, 0, 1))
          : (views.up ? views.up.clone() : new THREE.Vector3(0, 1, 0));
      if (targetUp.lengthSq() > 1e-10) targetUp.normalize();

      camera.position.copy(center).addScaledVector(dir, dist);
      camera.up.copy(targetUp);
      camera.lookAt(center);
      if (controls?.target?.copy) {
        controls.target.copy(center);
      }
      controls?.update?.();
      camera.up.copy(targetUp);
      camera.lookAt(center);

      const useFourView = isSpecOrFourView
        ? (options.fourView !== undefined ? Boolean(options.fourView) : true)
        : (options.fourView !== undefined ? Boolean(options.fourView) : false);
      const captureOpts = /** @type {Record<string, any>} */ ({
        ...options,
        format: normalizedFormat,
        destination: 'memory',
        viewKey,
        titleBlockMode: isSpecOrFourView ? 'full' : (options.viewTitleBlockMode || 'none'),
        projectionStandard,
        fourView: useFourView,
        camera,
        controls,
        sharedSession
      });
      if (layoutStyle !== undefined) captureOpts.layoutStyle = layoutStyle;
      if (hudScale !== undefined) captureOpts.hudScale = hudScale;
      if (sheetTheme !== undefined) captureOpts.sheetTheme = sheetTheme;
      if (autoOverallDims !== undefined) {
        captureOpts.autoOverallDims = autoOverallDims;
      } else if (useFourView) {
        captureOpts.autoOverallDims = true;
      }

      const dataUrl = await deps.renderSingleCapture(captureOpts);
      if (signal && signal.aborted) {
        return {
          cancelled: true,
          saved: false,
          dispatchedVia: 'cancelled',
          fileName: '',
          zipBytes: new Uint8Array(0),
          dataUrl: '',
          entries: []
        };
      }
      if (typeof dataUrl !== 'string' || !dataUrl) {
        throw new Error(`renderSingleCapture returned empty result for view "${viewKey}"`);
      }

      const entryBase = isIsoLeftView
        ? SHOT_PACK_VIEW_FILENAMES.left
        : (SHOT_PACK_VIEW_FILENAMES[viewKey] || sanitizeFilename(viewKey, `view_${i + 1}`));
      const entryName = `${entryBase}.${ext}`;
      files[entryName] = dataUrlToUint8Array(dataUrl);

      if (typeof options.onProgress === 'function') {
        options.onProgress(Math.round(((i + 1) / totalViews) * 100), {
          viewKey,
          index: i,
          total: totalViews
        });
      }
    }

    const boxSize = !box.isEmpty() ? box.getSize(new THREE.Vector3()) : null;
    const rawModelName = options.fileName || options.modelName || store.get('currentLoadedModelName') || deps.getModelName?.() || 'CAD_Model';
    const baseName = sanitizeFilename(String(rawModelName).replace(/\.[^/.]+$/, ''), 'CAD_Model');
    const dateStr = (typeof options.date === 'string' && options.date) ? options.date : new Date().toISOString().slice(0, 10);
    const activeUpAxis = (upAxisController && typeof upAxisController.getEffectiveAxisId === 'function')
      ? upAxisController.getEffectiveAxisId()
      : (store.get('effectiveUpAxis') || 'Y');

    const readmeText = buildShotPackSpecsReadme({
      partName: options.partName || rawModelName,
      format: options.cadFormat || store.get('activeCadFormat') || 'STEP',
      date: dateStr,
      upAxis: options.upAxis || activeUpAxis,
      projectionStandard,
      unit: options.unit || store.get('currentUnit') || 'mm',
      bbox: options.bbox || store.get('modelPhysicalProps')?.bbox || (boxSize ? { x: boxSize.x, y: boxSize.y, z: boxSize.z } : null),
      physicalProps: options.physicalProps || store.get('modelPhysicalProps') || null,
      bodies: options.bodies || store.get('modelBodies') || [],
      materialName: options.materialName,
      densityGPerCm3: options.densityGPerCm3,
      volumeMm3: options.volumeMm3,
      massGrams: options.massGrams,
      views: Object.keys(files),
      notes: options.notes
    });
    files['README_Specs.txt'] = strToU8(readmeText);

    const zipBytes = zipSync(files, { level: 6 });
    if (zipBytes.length > MAX_IPC_ZIP_WARNING_BYTES) {
      deps.showToast?.('Shot pack exceeds 56 MB IPC headroom; consider JPEG/WebP or lower scale.', 'warning');
    }
    const outFileName = (typeof options.fileName === 'string' && options.fileName.toLowerCase().endsWith('.zip'))
      ? sanitizeFilename(options.fileName, `${baseName}_ClientPack_${dateStr}.zip`)
      : `${baseName}_ClientPack_${dateStr}.zip`;
    const zipDataUrl = 'data:application/zip;base64,' + uint8ArrayToBase64(zipBytes);

    let dispatchedVia = 'memory';
    let saved = false;
    if (options.destination !== 'memory') {
      const payload = {
        type: 'SAVE_FILE',
        action: 'SAVE_FILE',
        format: 'zip',
        encoding: 'base64',
        mimeType: 'application/zip',
        fileName: outFileName,
        data: zipDataUrl
      };
      const sent = postHost(deps, payload);
      if (sent === true) {
        dispatchedVia = 'host';
        saved = true;
        deps.showToast?.(`Saving ${outFileName}...`);
      } else {
        const downloaded = triggerBrowserDownload(zipDataUrl, outFileName);
        if (downloaded) {
          dispatchedVia = 'download';
          saved = true;
          deps.showToast?.(`Saved ${outFileName}`);
        } else {
          dispatchedVia = 'none';
        }
      }
    }

    return {
      cancelled: false,
      saved,
      dispatchedVia,
      fileName: outFileName,
      zipBytes,
      dataUrl: zipDataUrl,
      entries: Object.keys(files)
    };
  } finally {
    if (sharedSession && typeof sharedSession.restore === 'function') {
      sharedSession.restore();
    }
    restoreCameraAndControls(camera, controls, snap);
    deps.requestRender?.(2);
  }
}
