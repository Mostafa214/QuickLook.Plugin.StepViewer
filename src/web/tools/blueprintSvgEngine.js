/**
 * QuickLook CAD Studio v4.5 - 2D Drafting & Blueprint Studio Engine (Three.js 0.187.0 ESM)
 *
 * Integrates `blueprintCore.js` Vector Drawing IR + `blueprintWorker.js` off-thread HLR
 * with `blueprintPdfVector.js` (True Vector PDF 1.4) and `blueprintDxfExporter.js` (R12 DXF),
 * plus Pan/Zoom drafting canvas, Hybrid RealView Isometric Inset, and editable ISO 7200 Title Block.
 */

import * as THREE from 'three';
import {
  SVG_WIDTH,
  SVG_HEIGHT,
  TITLE_BLOCK_VERSION,
  assembleBlueprintDocument,
  getOrBuildMeshBVH,
  resolvePaperSpec,
  resolveSheetTheme
} from '../core/blueprintCore.js';
import { buildVectorPdfDataUrl } from './blueprintPdfVector.js';
import { buildBlueprintDxf } from './blueprintDxfExporter.js';
import { cadStore, formatMass, getUnitMeta } from '../core/cadStore.js';
import { escapeXml, sanitizeFilename } from '../core/sanitize.js';
import { createBrandingStore } from '../core/brandingStore.js';
import {
  drawArchitecturalFooterBar,
  drawSheetBorderAndGrid,
  drawOverallViewDimensions,
  drawProjectionSymbol,
  drawQrPassportCornerBadge
} from '../ui/captureOverlays.js';

export { TITLE_BLOCK_VERSION, escapeXml };

const MIN_STAGE_ZOOM = 0.25;
const MAX_STAGE_ZOOM = 4.0;
const VECTOR_EXPORT_DISABLED_TOOLTIP = 'Switch to Vector Drawing (HLR) for PDF/SVG/DXF export';
const BRAND_KEYS = Object.freeze({
  company: 'stepviewer_snap_company',
  engineer: 'stepviewer_snap_engineer',
  revision: 'stepviewer_snap_revision',
  logo: 'stepviewer_snap_logo',
  projection: 'stepviewer_bp_projection'
});

/**
 * Properly walks JPEG segments using 16-bit segment lengths to find true SOF dimensions.
 * @param {Uint8Array} jpegBytes
 */
export function parseJpegDimensions(jpegBytes) {
  if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xFF || jpegBytes[1] !== 0xD8) {
    return null;
  }
  let i = 2;
  while (i < jpegBytes.length - 1) {
    if (jpegBytes[i] !== 0xFF) { i++; continue; }
    while (i < jpegBytes.length && jpegBytes[i] === 0xFF) i++;
    if (i >= jpegBytes.length) break;

    const marker = jpegBytes[i++];
    if (marker === 0xDA || marker === 0xD9) break;
    if ((marker >= 0xD0 && marker <= 0xD8) || marker === 0x01 || marker === 0x00) continue;

    if (i + 1 >= jpegBytes.length) break;
    const segLen = (jpegBytes[i] << 8) | jpegBytes[i + 1];
    if (segLen < 2 || i + segLen > jpegBytes.length) break;

    const isSof = (marker >= 0xC0 && marker <= 0xCF) &&
      marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
    if (isSof && segLen >= 7) {
      const imgH = (jpegBytes[i + 3] << 8) | jpegBytes[i + 4];
      const imgW = (jpegBytes[i + 5] << 8) | jpegBytes[i + 6];
      return { width: imgW, height: imgH };
    }
    i += segLen;
  }
  return null;
}

/**
 * Wrap a JPEG data URL into a valid single-page PDF 1.4 byte array.
 * @param {string} jpegDataUrl
 * @param {number} widthPt
 * @param {number} heightPt
 */
export function jpegToPdfBytes(jpegDataUrl, widthPt, heightPt) {
  const base64 = jpegDataUrl.replace(/^data:image\/jpeg;base64,/, '');
  const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
  const binaryString = typeof atob === 'function'
    ? atob(base64)
    : (NodeBuffer ? NodeBuffer.from(base64, 'base64').toString('binary') : '');
  const jpegBytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    jpegBytes[i] = binaryString.charCodeAt(i);
  }

  const dims = parseJpegDimensions(jpegBytes);
  const imgW = dims ? dims.width : 2400;
  const imgH = dims ? dims.height : 1696;

  const enc = new TextEncoder();
  /** @type {Uint8Array[]} */
  const chunks = [];
  /** @type {number[]} */
  const offsets = [];
  let currentOffset = 0;

  const addString = (/** @type {string} */ str) => {
    const bytes = enc.encode(str);
    chunks.push(bytes);
    currentOffset += bytes.length;
  };
  const addBytes = (/** @type {Uint8Array} */ bytes) => {
    chunks.push(bytes);
    currentOffset += bytes.length;
  };

  addString('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  offsets.push(currentOffset);
  addString('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  offsets.push(currentOffset);
  addString('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  offsets.push(currentOffset);
  addString(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n`);
  offsets.push(currentOffset);
  const streamContent = `q\n${widthPt} 0 0 ${heightPt} 0 0 cm\n/Im0 Do\nQ\n`;
  addString(`4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}endstream\nendobj\n`);
  offsets.push(currentOffset);
  const imgHeader = `5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`;
  addString(imgHeader);
  addBytes(jpegBytes);
  addString('\nendstream\nendobj\n');

  const startXref = currentOffset;
  addString(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (let i = 0; i < offsets.length; i++) {
    addString(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  addString(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`);

  let totalLength = 0;
  for (let i = 0; i < chunks.length; i++) totalLength += chunks[i].length;
  const result = new Uint8Array(totalLength);
  let pos = 0;
  for (let i = 0; i < chunks.length; i++) {
    result.set(chunks[i], pos);
    pos += chunks[i].length;
  }
  return result;
}

/** @param {string} key */
function readLocalPref(key) {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem(key) || '';
    }
  } catch (_) {
    // Ignore storage access errors in restricted modes
  }
  return '';
}

/** @param {string} key @param {string} val */
function writeLocalPref(key, val) {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.setItem(key, String(val || ''));
    }
  } catch (_) {
    // Ignore storage quota or access errors
  }
}

/**
 * @typedef {Object} BlueprintEngineDeps
 * @property {any} [store]
 * @property {any} [brandingStore]
 * @property {any[]} [modelBodies]
 * @property {() => any[]} [getModelBodies]
 * @property {() => any[]} [getModelEdgeFeatures]
 * @property {() => string} [getLoadedFileName]
 * @property {() => THREE.Plane[]} [getActiveSectionPlanes]
 * @property {() => string} [getUpAxis]
 * @property {any} [upAxisController]
 * @property {() => string} [getDisplayMode]
 * @property {any} [sectionEngine]
 * @property {any} [materialsEngine]
 * @property {any} [captureStudio]
 * @property {() => any} [getCaptureStudio]
 * @property {(opts?: Record<string, any>) => Promise<string>} [captureIsoRealViewRender]
 * @property {(opts?: Record<string, any>) => Promise<string>} [captureShadedFourViewSheet]
 * @property {string} [workerUrl]
 * @property {(payload: any) => boolean | void} [postHostMessage]
 * @property {(msg: string) => void} [showToast]
 */

/**
 * Create an isolated 2D Drafting & Blueprint Studio Engine instance.
 * @param {BlueprintEngineDeps} [deps]
 */
export function createBlueprintSvgEngine(deps = {}) {
  const store = deps.store || cadStore;
  const brandingStore = deps.brandingStore || createBrandingStore({ store });
  const workerUrl = deps.workerUrl || 'dist/workers/blueprintWorker.js';

  const initialBrand = brandingStore.get();
  const initialProjection = initialBrand.projectionStandard === 'asme'
    ? 'third'
    : (readLocalPref(BRAND_KEYS.projection) === 'third' ? 'third' : 'first');

  const studioState = {
    sheetStyle: /** @type {'vector_hlr'|'shaded_4view'} */ ('vector_hlr'),
    projection: /** @type {'first'|'third'} */ (initialProjection),
    showHiddenLines: true,
    showCenterlines: true,
    showDimensions: true,
    showHoleCallouts: true,
    includeQR: false,
    paperSize: /** @type {'A4'|'A3'|'A2'} */ ('A3'),
    orientation: /** @type {'landscape'|'portrait'} */ ('landscape'),
    scaleOverride: 'auto',
    upAxis: 'auto',
    frontDir: 'auto',
    enabledViews: {
      front: true,
      top: true,
      right: true,
      left: false,
      iso: true
    },
    isoMode: /** @type {'hlr'|'realview'} */ ('hlr'),
    lineWeightPreset: /** @type {'iso'|'bold'|'hairline'} */ ('iso'),
    sheetTheme: /** @type {'paper'|'blueprint'|'dark'} */ ('paper'),
    titleBlock: {
      title: '',
      drawingNo: 'STP-DWG-01',
      revision: TITLE_BLOCK_VERSION,
      drawnBy: '',
      checkedBy: '',
      company: '',
      material: '',
      finishRa: 'Ra 1.6 µm',
      tolerance: 'ISO 2768-mK',
      notes: ''
    },
    zoom: 1,
    panX: 0,
    panY: 0,
    sidebarCollapsed: false
  };

  /** @type {Worker|null} */
  let bpWorker = null;
  let bpWorkerFailed = false;
  let bpReqCounter = 0;
  let lastCachedWorkerModelKey = '';
  let previewSeq = 0;
  let isExportInProgress = false;
  let listenersBound = false;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let titleBlockDebounceTimer = null;
  /** @type {string|null} */
  let lastBlueprintSvg = null;
  /** @type {any} */
  let lastBlueprintDoc = null;
  /** @type {string} */
  let lastShadedFourViewDataUrl = '';
  /** @type {string} */
  let lastGeneratedStateKey = '';
  /** @type {string} */
  let cachedIsoRealViewKey = '';
  /** @type {string} */
  let cachedIsoRealViewDataUrl = '';
  /** @type {Map<number, { resolve: Function, reject: Function }>} */
  const bpPendingRequests = new Map();
  /** @type {Array<() => void>} */
  const unsubscribers = [];
  /** @type {Array<() => void>} */
  const domCleanupFns = [];

  function _getModelBodies() {
    if (typeof deps.getModelBodies === 'function') return deps.getModelBodies() || [];
    if (Array.isArray(deps.modelBodies)) return deps.modelBodies;
    const b = store.get('modelBodies');
    return Array.isArray(b) ? b : [];
  }

  /**
   * Build lookup map of body objects keyed by id / name / index so features
   * can resolve their owning mesh visibility and matrixWorld transform.
   * @param {any[]} bodies
   */
  function _buildBodyLookup(bodies) {
    /** @type {Map<string, any>} */
    const byKey = new Map();
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b) continue;
      if (b.id !== undefined && b.id !== null) byKey.set(String(b.id), b);
      if (b.bodyId !== undefined && b.bodyId !== null) byKey.set(String(b.bodyId), b);
      if (b.uuid) byKey.set(String(b.uuid), b);
      if (b.mesh?.uuid) byKey.set(String(b.mesh.uuid), b);
      if (b.name) byKey.set(String(b.name), b);
    }
    return byKey;
  }

  /**
   * Transform a local-space hole center and normal into world space using `mesh.matrixWorld`.
   * @param {number[]} center
   * @param {number[]} normal
   * @param {any} mesh
   */
  function _transformFeatureToWorld(center, normal, mesh) {
    if (!mesh || !mesh.matrixWorld || typeof mesh.matrixWorld.elements === 'undefined') {
      return { center, normal };
    }
    mesh.updateMatrixWorld?.(true);
    const cVec = new THREE.Vector3(center[0], center[1], center[2]).applyMatrix4(mesh.matrixWorld);
    const nVec = new THREE.Vector3(normal[0], normal[1], normal[2]).transformDirection(mesh.matrixWorld);
    if (nVec.lengthSq() > 1e-12) nVec.normalize();
    return {
      center: [cVec.x, cVec.y, cVec.z],
      normal: [nVec.x, nVec.y, nVec.z]
    };
  }

  function _sanitizeEdgeFeaturesForBlueprint(list) {
    const bodies = _getModelBodies();
    const bodyByKey = _buildBodyLookup(bodies);
    const out = [];
    const tmpCenter = (/** @type {any} */ f) => Array.isArray(f.center)
      ? [Number(f.center[0]) || 0, Number(f.center[1]) || 0, Number(f.center[2]) || 0]
      : (f.center && typeof f.center.x === 'number' ? [Number(f.center.x) || 0, Number(f.center.y) || 0, Number(f.center.z) || 0] : null);
    const tmpNormal = (/** @type {any} */ f) => Array.isArray(f.normal)
      ? [Number(f.normal[0]) || 0, Number(f.normal[1]) || 0, Number(f.normal[2]) || 0]
      : (f.normal && typeof f.normal.x === 'number' ? [Number(f.normal.x) || 0, Number(f.normal.y) || 0, Number(f.normal.z) || 0] : null);

    if (Array.isArray(list)) {
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (!f || typeof f !== 'object' || f.type !== 'circle') continue;
        // Strict full-hole filter: reject partial arcs, fillets, outer bosses/shafts, and hex flats.
        if (f.isHole !== true || f.isClosed === false || f.isFullCircle === false) continue;

        const ownerKey = f.bodyId !== undefined && f.bodyId !== null
          ? String(f.bodyId)
          : (f.bodyUuid ? String(f.bodyUuid) : (f.meshUuid ? String(f.meshUuid) : ''));
        const ownerBody = (ownerKey && bodyByKey.get(ownerKey)) || f.body || null;
        if (ownerBody && (ownerBody.isHidden === true || ownerBody.mesh?.visible === false)) {
          continue;
        }
        if (ownerBody === null && bodies.length === 1 && (bodies[0]?.isHidden === true || bodies[0]?.mesh?.visible === false)) {
          continue;
        }

        const rawCenter = tmpCenter(f);
        const rawNormal = tmpNormal(f);
        if (!rawCenter || !rawNormal) continue;

        const ownerMesh = ownerBody?.mesh || (f.isLocalSpace && bodies.length === 1 ? bodies[0]?.mesh : null);
        const shouldTransform = Boolean(ownerMesh && (f.isLocalSpace === true || f.space === 'local' || ownerMesh.matrixWorld));
        const worldPair = shouldTransform
          ? _transformFeatureToWorld(rawCenter, rawNormal, ownerMesh)
          : { center: rawCenter, normal: rawNormal };

        out.push({
          type: 'circle',
          isHole: true,
          isClosed: true,
          isFullCircle: true,
          diameter: Number(f.diameter) || 0,
          radius: Number(f.radius) || 0,
          center: worldPair.center,
          normal: worldPair.normal,
          bodyId: typeof f.bodyId === 'number' || typeof f.bodyId === 'string' ? f.bodyId : undefined
        });
      }
    }

    // Also include full-circle cylindrical hole faces from body.brepFaces if present.
    for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
      const b = bodies[bIdx];
      if (!b || b.isHidden === true || b.mesh?.visible === false) continue;
      const faces = Array.isArray(b.brepFaces) ? b.brepFaces : [];
      for (let fIdx = 0; fIdx < faces.length; fIdx++) {
        const cyl = faces[fIdx];
        if (!cyl || (cyl.type !== 'cylinder' && cyl.kind !== 'cylinder')) continue;
        if (cyl.isFullCircle !== true || cyl.isHole !== true) continue;
        const rawCenter = tmpCenter(cyl);
        const rawNormal = tmpNormal({ normal: cyl.axis || cyl.normal });
        if (!rawCenter || !rawNormal) continue;
        const worldPair = _transformFeatureToWorld(rawCenter, rawNormal, b.mesh);
        out.push({
          type: 'circle',
          isHole: true,
          isClosed: true,
          isFullCircle: true,
          diameter: Number(cyl.diameter) || (Number(cyl.radius) > 0 ? Number(cyl.radius) * 2 : 0),
          radius: Number(cyl.radius) || 0,
          center: worldPair.center,
          normal: worldPair.normal,
          bodyId: b.id !== undefined ? b.id : bIdx
        });
      }
    }

    return out;
  }

  function _getEdgeFeatures() {
    if (typeof deps.getModelEdgeFeatures === 'function') {
      const f = deps.getModelEdgeFeatures();
      if (Array.isArray(f)) return _sanitizeEdgeFeaturesForBlueprint(f);
    }
    const stored = store.get('modelEdgeFeatures');
    return _sanitizeEdgeFeaturesForBlueprint(stored);
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  function _getActiveSectionPlaneSpecs() {
    /** @type {THREE.Plane[]} */
    let planes = [];
    if (typeof deps.getActiveSectionPlanes === 'function') {
      planes = deps.getActiveSectionPlanes() || [];
    } else if (deps.sectionEngine && typeof deps.sectionEngine.getActiveSectionPlanes === 'function') {
      planes = deps.sectionEngine.getActiveSectionPlanes() || [];
    } else if (store.get('isSectionActive') === true && store.get('sectionPlane')) {
      planes = [store.get('sectionPlane')];
      const sec2 = store.get('secondarySectionPlane');
      if (sec2) planes.push(sec2);
    }
    const specs = [];
    for (let i = 0; i < planes.length; i++) {
      const p = planes[i];
      if (!p || !p.normal || typeof p.constant !== 'number') continue;
      specs.push({ normal: [p.normal.x, p.normal.y, p.normal.z], constant: p.constant });
    }
    return specs;
  }

  function _getPrimarySectionPlaneSpec() {
    const specs = _getActiveSectionPlaneSpecs();
    return specs.length > 0 ? specs[0] : null;
  }

  function _computeMaterialHash(bodies) {
    const parts = [];
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || b.isHidden === true || b.mesh?.visible === false) continue;
      const mat = Array.isArray(b.mesh?.material) ? b.mesh.material[0] : b.mesh?.material;
      const col = mat && mat.color && typeof mat.color.getHexString === 'function' ? mat.color.getHexString() : '';
      const op = mat && typeof mat.opacity === 'number' ? mat.opacity.toFixed(2) : '1';
      parts.push(`${i}:${col}:${op}`);
    }
    return parts.join(',');
  }

  function _resolveEffectiveUpVector(upAxisId) {
    if (String(upAxisId || '').toUpperCase() === 'CUSTOM') {
      const ctrl = deps.upAxisController || store.get('upAxisController');
      const v = ctrl && typeof ctrl.getEffectiveUpVector === 'function' ? ctrl.getEffectiveUpVector() : null;
      if (v && typeof v.x === 'number') return [v.x, v.y, v.z];
    }
    return null;
  }

  function _computeIsoCacheKey(modelKey, meta) {
    const displayMode = typeof deps.getDisplayMode === 'function'
      ? deps.getDisplayMode()
      : (store.get('displayMode') || 'shaded_edges');
    const explodePct = Number(store.get('currentExplodePercent')) || 0;
    const sectionSpecs = Array.isArray(meta.sectionPlanes)
      ? meta.sectionPlanes
      : (meta.sectionPlane ? [meta.sectionPlane] : []);
    const sectionSig = sectionSpecs.map((s) => `${s.normal.map((n) => Number(n).toFixed(3)).join(',')}:${Number(s.constant).toFixed(2)}`).join(';');
    const matHash = _computeMaterialHash(_getModelBodies());
    return `${modelKey}|${meta.sheetTheme}|${meta.upAxis}|${meta.frontDir || 'auto'}|${displayMode}|${explodePct}|${sectionSig}|${matHash}`;
  }

  function _getResolvedModelFileName() {
    if (typeof deps.getLoadedFileName === 'function') {
      const name = deps.getLoadedFileName();
      if (name) return String(name);
    }
    const bodies = _getModelBodies();
    if (bodies.length === 1 && bodies[0] && bodies[0].name) return String(bodies[0].name);
    if (bodies.length > 1) return `Assembly_${bodies.length}_Bodies`;
    return 'CAD_Model';
  }

  function _getCaptureStudio() {
    if (typeof deps.getCaptureStudio === 'function') return deps.getCaptureStudio() || null;
    return deps.captureStudio || null;
  }

  function _syncBrandingAndSwSeed() {
    const brand = brandingStore.get();
    const cap = _getCaptureStudio();
    const capState = typeof cap?.getState === 'function' ? cap.getState() : null;
    const lsCompany = brand.company || capState?.snapCompanyName || readLocalPref(BRAND_KEYS.company);
    const lsEngineer = brand.engineer || capState?.snapEngineerName || readLocalPref(BRAND_KEYS.engineer);
    const lsRev = brand.revision || capState?.snapRevision || readLocalPref(BRAND_KEYS.revision);
    const lsNotes = brand.notes || '';

    const swMeta = store.get('swMetadata');
    const customProps = swMeta && typeof swMeta === 'object' ? (swMeta.customProperties || swMeta.properties || swMeta) : null;
    const pickSw = (/** @type {string[]} */ keys) => {
      if (!customProps || typeof customProps !== 'object') return '';
      for (const k of keys) {
        for (const [pk, pv] of Object.entries(customProps)) {
          if (pk.toLowerCase() === k.toLowerCase() && pv !== undefined && pv !== null && String(pv).trim()) {
            return String(pv).trim();
          }
        }
      }
      return '';
    };

    if (!studioState.titleBlock.company) {
      studioState.titleBlock.company = lsCompany || pickSw(['Company', 'Organization']) || '';
    }
    if (!studioState.titleBlock.drawnBy) {
      studioState.titleBlock.drawnBy = lsEngineer || pickSw(['Author', 'DrawnBy', 'Engineer', 'Drawn By']) || '';
    }
    if (!studioState.titleBlock.checkedBy) {
      studioState.titleBlock.checkedBy = brand.checkedBy || pickSw(['CheckedBy', 'Checked By', 'ApprovedBy']) || '';
    }
    if (studioState.titleBlock.revision === TITLE_BLOCK_VERSION) {
      const seedRev = pickSw(['Revision', 'Rev']) || (lsRev && lsRev !== 'REV 4.5' && lsRev !== 'A' ? lsRev : '');
      if (seedRev) studioState.titleBlock.revision = seedRev;
    }
    const swDwg = pickSw(['PartNo', 'DrawingNo', 'Number', 'DocumentNumber']);
    if (studioState.titleBlock.drawingNo === 'STP-DWG-01' && swDwg) {
      studioState.titleBlock.drawingNo = swDwg;
    }
    if (!studioState.titleBlock.material) {
      const swMat = pickSw(['Material', 'SW-Material']);
      if (swMat) studioState.titleBlock.material = swMat;
    }
    if (!studioState.titleBlock.finishRa || studioState.titleBlock.finishRa === 'Ra 1.6 µm') {
      const swFinish = pickSw(['Finish', 'SurfaceFinish']);
      if (swFinish) studioState.titleBlock.finishRa = swFinish;
    }
    if (!studioState.titleBlock.notes) {
      const swNotes = lsNotes || pickSw(['Description', 'Notes', 'Comment']);
      if (swNotes) studioState.titleBlock.notes = swNotes.slice(0, 72);
    }
  }

  function _resolveBrandingLogoDataUrl() {
    const brand = brandingStore.get();
    if (brand.logoDataUrl && brand.logoDataUrl.startsWith('data:image/')) {
      return brand.logoDataUrl;
    }
    const cap = _getCaptureStudio();
    const capState = typeof cap?.getState === 'function' ? cap.getState() : null;
    const raw = capState?.snapCompanyLogoDataUrl || readLocalPref(BRAND_KEYS.logo) || '';
    return typeof raw === 'string' && raw.startsWith('data:image/') ? raw : '';
  }

  function _resolveTitleBlockMetadata(explicitUnit) {
    let rawPartName = _getResolvedModelFileName()
      .replace(/^.*[\\/]/, '')
      .replace(/\.[^/.]+$/, '')
      .trim();
    if (!rawPartName || rawPartName.toLowerCase() === 'cad model' || rawPartName.toLowerCase() === 'cad_model') {
      const bodies = _getModelBodies();
      if (bodies.length === 1 && bodies[0].name) rawPartName = bodies[0].name;
      else if (bodies.length > 1) rawPartName = `Assembly (${bodies.length} Bodies)`;
      else rawPartName = 'CAD Component';
    }

    const unit = explicitUnit || store.get('currentUnit') || 'mm';
    let massGrams = 0;
    if (deps.materialsEngine && typeof deps.materialsEngine.getTotalMassKg === 'function') {
      const massVal = deps.materialsEngine.getTotalMassKg();
      if (typeof massVal === 'number' && Number.isFinite(massVal) && massVal > 0) {
        massGrams = massVal * 1000;
      }
    }
    if (massGrams <= 0 && deps.materialsEngine && typeof deps.materialsEngine.getAssemblyMassBreakdown === 'function') {
      const rows = deps.materialsEngine.getAssemblyMassBreakdown();
      if (Array.isArray(rows) && rows.length > 0) {
        massGrams = rows.reduce((acc, row) => acc + (Number(row?.massGrams) || 0), 0);
      }
    }
    if (massGrams <= 0 && deps.materialsEngine && typeof deps.materialsEngine.computePhysicalProperties === 'function') {
      const storePhys = store.get('modelPhysicalProps');
      const volMm3 = Number(storePhys?.volumeMm3 || 0);
      const selectedMat =
        typeof deps.materialsEngine.getSelectedMaterial === 'function'
          ? deps.materialsEngine.getSelectedMaterial()
          : null;
      const density = Number(selectedMat?.density || 0);
      if (volMm3 > 0 && density > 0) {
        const props = deps.materialsEngine.computePhysicalProperties({
          volumeMm3: volMm3,
          densityGPerCm3: density,
          unit
        });
        if (props && Number.isFinite(props.massGrams) && props.massGrams > 0) {
          massGrams = props.massGrams;
        }
      }
    }
    const rawMassText = formatMass(massGrams, unit);

    let rawMatName = 'Structural Steel / As-Machined';
    if (deps.materialsEngine && typeof deps.materialsEngine.getSelectedMaterialName === 'function') {
      rawMatName = deps.materialsEngine.getSelectedMaterialName();
    } else if (deps.materialsEngine && typeof deps.materialsEngine.getSelectedMaterial === 'function') {
      const selectedMat = deps.materialsEngine.getSelectedMaterial();
      if (selectedMat && selectedMat.name) rawMatName = String(selectedMat.name);
    }

    return {
      partName: rawPartName,
      totalMassText: rawMassText,
      materialText: rawMatName,
      dateStr: new Date().toISOString().split('T')[0],
      unitMeta: getUnitMeta(unit)
    };
  }

  /**
   * Build the full BlueprintCore metadata payload merging `studioState` and explicit `opts`.
   * @param {Record<string, any>} [opts]
   */
  function _buildBlueprintMeta(opts = {}) {
    _syncBrandingAndSwSeed();
    const baseMeta = _resolveTitleBlockMetadata(opts.unit);
    const activeUpAxis = opts.upAxis && opts.upAxis !== 'auto'
      ? opts.upAxis
      : (studioState.upAxis !== 'auto'
        ? studioState.upAxis
        : (typeof deps.getUpAxis === 'function' ? deps.getUpAxis() : (store.get('effectiveUpAxis') || 'Y')));

    const tbOverride = opts.titleBlock && typeof opts.titleBlock === 'object' ? opts.titleBlock : {};
    const mergedTb = {
      ...studioState.titleBlock,
      ...tbOverride
    };
    if (!mergedTb.title) mergedTb.title = baseMeta.partName;
    if (!mergedTb.material) mergedTb.material = baseMeta.materialText;

    const mergedViews = {
      ...studioState.enabledViews,
      ...(opts.enabledViews && typeof opts.enabledViews === 'object' ? opts.enabledViews : {})
    };

    const isoMode = opts.isoMode || studioState.isoMode;
    const sheetTheme = opts.sheetTheme || studioState.sheetTheme;
    const sectionPlanes = opts.sectionPlanes !== undefined
      ? opts.sectionPlanes
      : (opts.sectionPlane !== undefined
        ? (opts.sectionPlane ? [opts.sectionPlane] : [])
        : _getActiveSectionPlaneSpecs());
    const sectionPlane = sectionPlanes.length > 0 ? sectionPlanes[0] : null;
    const frontDir = opts.frontDir !== undefined ? opts.frontDir : studioState.frontDir;
    const rvKey = _computeIsoCacheKey(_computeModelKey(_getModelBodies()), {
      sheetTheme,
      upAxis: activeUpAxis,
      frontDir,
      sectionPlane,
      sectionPlanes
    });
    const resolvedIsoDataUrl = opts.isoRenderDataUrl
      || (isoMode === 'realview' && cachedIsoRealViewKey === rvKey ? cachedIsoRealViewDataUrl : '');

    return {
      ...baseMeta,
      sheetStyle: opts.sheetStyle || studioState.sheetStyle,
      projection: opts.projection === 'third'
        ? 'third'
        : (opts.projection === 'first' ? 'first' : (studioState.projection === 'third' ? 'third' : 'first')),
      showHiddenLines: opts.showHiddenLines !== undefined ? Boolean(optionsBool(opts.showHiddenLines)) : studioState.showHiddenLines,
      showCenterlines: opts.showCenterlines !== undefined ? Boolean(opts.showCenterlines) : studioState.showCenterlines,
      showDimensions: opts.showDimensions !== undefined ? Boolean(opts.showDimensions) : studioState.showDimensions,
      showHoleCallouts: opts.showHoleCallouts !== undefined ? Boolean(opts.showHoleCallouts) : studioState.showHoleCallouts,
      includeQR: opts.includeQR !== undefined ? Boolean(opts.includeQR) : studioState.includeQR,
      qrText: opts.qrText || '',
      paperSize: opts.paperSize || studioState.paperSize,
      orientation: opts.orientation || studioState.orientation,
      scaleOverride: opts.scaleOverride !== undefined ? opts.scaleOverride : studioState.scaleOverride,
      upAxis: activeUpAxis,
      frontDir,
      enabledViews: mergedViews,
      isoMode,
      isoRenderDataUrl: resolvedIsoDataUrl,
      lineWeightPreset: opts.lineWeightPreset || studioState.lineWeightPreset,
      sheetTheme,
      sectionPlane,
      sectionPlanes,
      edgeFeatures: Array.isArray(opts.edgeFeatures) ? _sanitizeEdgeFeaturesForBlueprint(opts.edgeFeatures) : _getEdgeFeatures(),
      companyLogoDataUrl: opts.companyLogoDataUrl !== undefined ? opts.companyLogoDataUrl : _resolveBrandingLogoDataUrl(),
      titleBlock: mergedTb
    };
  }

  /** @param {any} v */
  function optionsBool(v) {
    return Boolean(v);
  }

  /**
   * Temporarily restore exact `b.homePosition` (avoiding floor-clamp residual drift)
   * or subtract active explode offset when `homePosition` is absent.
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  function _withAssembledBodyTransforms(fn) {
    /** @type {Array<{ mesh: THREE.Mesh, pos: THREE.Vector3 }>} */
    const saved = [];
    const explodePct = Number(store.get('currentExplodePercent')) || 0;
    const explodeFactor = explodePct > 0 ? (explodePct / 100.0) : 0;
    const bodies = _getModelBodies();

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh) continue;
      if (explodeFactor > 0) {
        if (b.homePosition && typeof b.homePosition.x === 'number') {
          saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
          b.mesh.position.copy(b.homePosition);
        } else if (b.explodeOffset && typeof b.explodeOffset.x === 'number') {
          saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
          b.mesh.position.set(
            b.mesh.position.x - b.explodeOffset.x * explodeFactor,
            b.mesh.position.y - b.explodeOffset.y * explodeFactor,
            b.mesh.position.z - b.explodeOffset.z * explodeFactor
          );
        }
      }
      b.mesh.updateMatrixWorld(true);
    }

    try {
      return fn();
    } finally {
      for (let i = 0; i < saved.length; i++) {
        saved[i].mesh.position.copy(saved[i].pos);
        saved[i].mesh.updateMatrixWorld(true);
      }
    }
  }

  /**
   * Async version of `_withAssembledBodyTransforms` so RealView Iso capture and
   * orthographic HLR share the exact same assembled body positions.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function _withAssembledBodyTransformsAsync(fn) {
    /** @type {Array<{ mesh: THREE.Mesh, pos: THREE.Vector3 }>} */
    const saved = [];
    const explodePct = Number(store.get('currentExplodePercent')) || 0;
    const explodeFactor = explodePct > 0 ? (explodePct / 100.0) : 0;
    const bodies = _getModelBodies();

    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh) continue;
      if (explodeFactor > 0) {
        if (b.homePosition && typeof b.homePosition.x === 'number') {
          saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
          b.mesh.position.copy(b.homePosition);
        } else if (b.explodeOffset && typeof b.explodeOffset.x === 'number') {
          saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
          b.mesh.position.set(
            b.mesh.position.x - b.explodeOffset.x * explodeFactor,
            b.mesh.position.y - b.explodeOffset.y * explodeFactor,
            b.mesh.position.z - b.explodeOffset.z * explodeFactor
          );
        }
      }
      b.mesh.updateMatrixWorld(true);
    }

    try {
      return await fn();
    } finally {
      for (let i = 0; i < saved.length; i++) {
        saved[i].mesh.position.copy(saved[i].pos);
        saved[i].mesh.updateMatrixWorld(true);
      }
    }
  }

  function _computeModelKey(bodies) {
    const parts = [];
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh || !b.mesh.geometry || b.mesh.visible === false) continue;
      parts.push(b.mesh.geometry.uuid || String(i));
    }
    return parts.join('|');
  }

  function _computeStateSignature(bodies) {
    return JSON.stringify({
      modelKey: _computeModelKey(bodies),
      unit: store.get('currentUnit') || 'mm',
      sections: _getActiveSectionPlaneSpecs(),
      displayMode: typeof deps.getDisplayMode === 'function' ? deps.getDisplayMode() : (store.get('displayMode') || 'shaded_edges'),
      explode: Number(store.get('currentExplodePercent')) || 0,
      matHash: _computeMaterialHash(bodies),
      state: studioState
    });
  }

  /**
   * Generate `{ svg, doc }` synchronously.
   * @param {Record<string, any>} [options]
   */
  function generateBlueprintDocument(options = {}) {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return null;
    }

    const opts = options && typeof options === 'object' ? options : {};
    const meta = _buildBlueprintMeta(opts);

    return _withAssembledBodyTransforms(() => {
      /** @type {Array<{ mesh: THREE.Mesh, bvh: any, invMatrixWorld: THREE.Matrix4 }>} */
      const bodyContexts = [];
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (b && b.mesh && b.mesh.geometry && b.mesh.visible !== false) {
          bodyContexts.push({
            mesh: b.mesh,
            bvh: getOrBuildMeshBVH(b.mesh.geometry),
            invMatrixWorld: new THREE.Matrix4().copy(b.mesh.matrixWorld).invert()
          });
        }
      }
      if (bodyContexts.length === 0) return null;
      const result = assembleBlueprintDocument(bodyContexts, meta);
      if (result) {
        lastBlueprintSvg = result.svg;
        lastBlueprintDoc = result.doc;
        lastGeneratedStateKey = _computeStateSignature(bodies);
      }
      return result;
    });
  }

  /** @param {Record<string, any>} [options] */
  function generateBlueprintSvg(options = {}) {
    const res = generateBlueprintDocument(options);
    return res ? res.svg : null;
  }

  function _getBlueprintWorker() {
    if (bpWorkerFailed || typeof Worker !== 'function') return null;
    if (bpWorker) return bpWorker;
    try {
      bpWorker = new Worker(workerUrl);
      bpWorker.onmessage = function (ev) {
        const msg = ev && ev.data;
        if (!msg || typeof msg.id !== 'number') return;
        const pending = bpPendingRequests.get(msg.id);
        if (!pending) return;
        bpPendingRequests.delete(msg.id);
        if (msg.ok) pending.resolve({ svg: msg.svg || null, doc: msg.doc || null });
        else pending.reject(new Error(msg.error || 'Blueprint worker failed'));
      };
      bpWorker.onerror = function (err) {
        bpWorkerFailed = true;
        bpPendingRequests.forEach((p) => p.reject(err));
        bpPendingRequests.clear();
        if (bpWorker) { bpWorker.terminate(); bpWorker = null; }
      };
      return bpWorker;
    } catch (_) {
      bpWorkerFailed = true;
      return null;
    }
  }

  function _serializeBodiesForWorker(includeGeometry) {
    return _withAssembledBodyTransforms(() => {
      const bodies = _getModelBodies();
      const serialized = [];
      const bodyMatrices = [];
      /** @type {Transferable[]} */
      const transferables = [];

      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (!b || !b.mesh || !b.mesh.geometry || b.mesh.visible === false) continue;
        const posAttr = b.mesh.geometry.attributes && b.mesh.geometry.attributes.position;
        if (!posAttr || posAttr.count < 3) continue;

        const matArr = Array.from(b.mesh.matrixWorld.elements);
        bodyMatrices.push(matArr);

        if (includeGeometry) {
          const posCopy = new Float32Array(posAttr.array.length);
          posCopy.set(posAttr.array);
          transferables.push(posCopy.buffer);

          let idxCopy = null;
          if (b.mesh.geometry.index && b.mesh.geometry.index.array) {
            const srcIdx = b.mesh.geometry.index.array;
            idxCopy = new Uint32Array(srcIdx.length);
            idxCopy.set(srcIdx);
            transferables.push(idxCopy.buffer);
          }
          serialized.push({ positions: posCopy, indices: idxCopy, matrixWorld: matArr });
        }
      }
      return { serialized, bodyMatrices, transferables };
    });
  }

  /**
   * Capture a matching Isometric RealView render keyed by model, theme, axis,
   * front direction, section state, display mode, explode percent, and material hash.
   * @param {Record<string, any>} meta
   * @param {string} modelKey
   */
  async function _resolveIsoRealViewDataUrl(meta, modelKey) {
    if (meta.isoMode !== 'realview') return '';
    if (typeof meta.isoRenderDataUrl === 'string' && meta.isoRenderDataUrl.startsWith('data:image/')) {
      return meta.isoRenderDataUrl;
    }
    if (typeof deps.captureIsoRealViewRender !== 'function') return '';
    const cacheKey = _computeIsoCacheKey(modelKey, meta);
    if (cachedIsoRealViewKey === cacheKey && cachedIsoRealViewDataUrl) {
      return cachedIsoRealViewDataUrl;
    }
    try {
      const url = await deps.captureIsoRealViewRender({
        sheetTheme: meta.sheetTheme,
        upAxis: meta.upAxis,
        upVector: _resolveEffectiveUpVector(meta.upAxis),
        frontDir: meta.frontDir,
        sectionPlane: meta.sectionPlane,
        sectionPlanes: meta.sectionPlanes,
        bypassDrawerInset: true
      });
      if (typeof url === 'string' && url.startsWith('data:image/')) {
        cachedIsoRealViewKey = cacheKey;
        cachedIsoRealViewDataUrl = url;
        return url;
      }
    } catch (_) {
      // Fallback safely to vector HLR if capture fails
    }
    return '';
  }

  /**
   * Render a crisp 4-View RealView 3D Shaded Engineering Sheet using unified brandingStore
   * and captureOverlays helpers (ISO 5457 border, overall dimensions, ISO 7200 footer).
   * @param {Record<string, any>} [opts]
   */
  async function _renderShadedFourViewDataUrl(opts = {}) {
    const meta = _buildBlueprintMeta(opts);
    const projStd = meta.projection === 'third' ? 'asme' : 'iso';
    const brand = brandingStore.get();
    const logoDataUrl = meta.companyLogoDataUrl || brand.logoDataUrl || '';

    if (typeof deps.captureShadedFourViewSheet === 'function') {
      const url = await deps.captureShadedFourViewSheet({
        ...meta,
        projectionStandard: projStd,
        companyName: meta.titleBlock.company,
        engineer: meta.titleBlock.drawnBy,
        revision: meta.titleBlock.revision,
        note: meta.titleBlock.notes,
        logoDataUrl,
        overlayHelpers: {
          drawArchitecturalFooterBar,
          drawSheetBorderAndGrid,
          drawOverallViewDimensions,
          drawProjectionSymbol,
          drawQrPassportCornerBadge
        }
      });
      if (typeof url === 'string' && url) {
        lastShadedFourViewDataUrl = url;
        return url;
      }
    }

    const cap = _getCaptureStudio();
    if (cap && typeof cap.executeEngineeringExport === 'function') {
      const url = await cap.executeEngineeringExport('memory', '', {
        fourView: true,
        titleBlockMode: 'full',
        projectionStandard: projStd,
        autoOverallDims: Boolean(meta.showDimensions),
        includeQR: Boolean(meta.includeQR),
        sheetTheme: meta.sheetTheme === 'dark' ? 'dark_studio' : 'match',
        companyName: meta.titleBlock.company,
        drawnBy: meta.titleBlock.drawnBy,
        revision: meta.titleBlock.revision,
        note: meta.titleBlock.notes,
        logoDataUrl,
        scale: 2
      });
      if (typeof url === 'string' && url) {
        lastShadedFourViewDataUrl = url;
        return url;
      }
    }

    return '';
  }

  /**
   * Generate `{ svg, doc }` asynchronously via Web Worker (with sync fallback).
   * Wraps both RealView Iso capture and HLR serialization inside `_withAssembledBodyTransformsAsync`
   * so orthographic views and the RealView Iso inset always share identical assembled poses.
   * @param {Record<string, any>} [options]
   */
  async function generateBlueprintDocumentAsync(options = {}) {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return null;
    }

    const opts = options && typeof options === 'object' ? options : {};
    const meta = _buildBlueprintMeta(opts);
    const modelKey = _computeModelKey(bodies);

    return _withAssembledBodyTransformsAsync(async () => {
      if (meta.isoMode === 'realview') {
        const rvUrl = await _resolveIsoRealViewDataUrl(meta, modelKey);
        if (rvUrl) meta.isoRenderDataUrl = rvUrl;
      }

      const worker = _getBlueprintWorker();
      if (!worker) {
        return generateBlueprintDocument({ ...opts, isoRenderDataUrl: meta.isoRenderDataUrl });
      }

      const needsGeometry = !modelKey || modelKey !== lastCachedWorkerModelKey;
      const { serialized, bodyMatrices, transferables } = _serializeBodiesForWorker(needsGeometry);
      if (bodyMatrices.length === 0) return null;

      return new Promise((resolve) => {
        const id = ++bpReqCounter;
        bpPendingRequests.set(id, {
          resolve: (/** @type {{ svg: string|null, doc: any }|null} */ res) => {
            lastCachedWorkerModelKey = modelKey;
            if (res && res.svg) {
              lastBlueprintSvg = res.svg;
              lastBlueprintDoc = res.doc || null;
              lastGeneratedStateKey = _computeStateSignature(bodies);
            }
            resolve(res);
          },
          reject: () => {
            lastCachedWorkerModelKey = '';
            resolve(generateBlueprintDocument({ ...opts, isoRenderDataUrl: meta.isoRenderDataUrl }));
          }
        });
        try {
          worker.postMessage({
            type: 'GENERATE_BLUEPRINT',
            id,
            payload: {
              modelKey,
              bodies: needsGeometry ? serialized : undefined,
              bodyMatrices,
              meta
            }
          }, transferables);
        } catch (_) {
          bpPendingRequests.delete(id);
          lastCachedWorkerModelKey = '';
          resolve(generateBlueprintDocument({ ...opts, isoRenderDataUrl: meta.isoRenderDataUrl }));
        }
      });
    });
  }

  /** @param {Record<string, any>} [options] */
  async function generateBlueprintSvgAsync(options = {}) {
    const res = await generateBlueprintDocumentAsync(options);
    return res ? res.svg : null;
  }

  /**
   * Rasterize an SVG drawing to PNG data URL at 300 DPI for the active paper size.
   * @param {string} svgString
   * @param {any} [doc]
   */
  function convertSvgToPngDataUrl(svgString, doc = null) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
        resolve('data:image/svg+xml;base64,' + (NodeBuffer ? NodeBuffer.from(svgString).toString('base64') : ''));
        return;
      }
      try {
        const paper = doc?.paper || resolvePaperSpec(studioState.paperSize, studioState.orientation);
        const themeBg = doc?.theme?.bg || resolveSheetTheme(studioState.sheetTheme).bg || '#ffffff';
        const width = Math.min(4961, Math.max(SVG_WIDTH, Math.round((paper.widthMm / 25.4) * 300)));
        const height = Math.min(4961, Math.max(SVG_HEIGHT, Math.round((paper.heightMm / 25.4) * 300)));
        const img = new Image();
        const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = themeBg;
              ctx.fillRect(0, 0, width, height);
              ctx.drawImage(img, 0, 0, width, height);
            }
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL('image/png'));
          } catch (e) {
            URL.revokeObjectURL(url);
            reject(e);
          }
        };
        img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Convert non-JPEG image entries in `doc.layers.images` to JPEG data URLs in browser contexts
   * so the PDF 1.4 `/DCTDecode` pipeline embeds PNG RealView insets and company logos cleanly.
   * @param {any} doc
   * @returns {Promise<Record<string, string>>}
   */
  async function _prepareJpegOverridesForDoc(doc) {
    /** @type {Record<string, string>} */
    const out = {};
    const imgs = doc?.layers?.images;
    if (!Array.isArray(imgs) || imgs.length === 0) return out;
    if (typeof Image === 'undefined' || typeof document === 'undefined') return out;

    for (const item of imgs) {
      if (!item || typeof item.dataUrl !== 'string' || !item.role) continue;
      if (item.dataUrl.startsWith('data:image/jpeg;base64,')) continue;
      if (!item.dataUrl.startsWith('data:image/')) continue;
      try {
        const jpegUrl = await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement('canvas');
              canvas.width = Math.max(1, img.naturalWidth || Math.round(item.w * 2) || 400);
              canvas.height = Math.max(1, img.naturalHeight || Math.round(item.h * 2) || 300);
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', 0.92));
              } else {
                resolve('');
              }
            } catch (_) {
              resolve('');
            }
          };
          img.onerror = () => resolve('');
          img.src = item.dataUrl;
        });
        if (jpegUrl) out[item.role] = jpegUrl;
      } catch (_) {
        // Skip image on failure rather than aborting vector PDF export
      }
    }
    return out;
  }

  function _encodeSvgDataUrl(svgData) {
    const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
    if (NodeBuffer) {
      return 'data:image/svg+xml;base64,' + NodeBuffer.from(svgData, 'utf8').toString('base64');
    }
    const bytes = new TextEncoder().encode(svgData);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return 'data:image/svg+xml;base64,' + btoa(bin);
  }

  function _postHost(msg) {
    if (typeof deps.postHostMessage === 'function') {
      if (deps.postHostMessage(msg) !== false) return true;
    }
    const win = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
    if (win && win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
      win.chrome.webview.postMessage(msg);
      return true;
    }
    return false;
  }

  /** @param {string} href @param {string} filename */
  function _triggerBrowserDownload(href, filename) {
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && document.body) {
      const link = document.createElement('a');
      link.href = href;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
  }

  function _buildDefaultExportFilename(ext, customFilename = null) {
    const rawBase = _getResolvedModelFileName().replace(/^.*[\\/]/, '').replace(/\.[^/.]+$/, '').trim() || 'CAD_Model';
    const safeBaseName = sanitizeFilename(rawBase, 'CAD_Model');
    const dateStr = new Date().toISOString().slice(0, 10);
    const defaultFilename = `${safeBaseName}_Blueprint_${dateStr}.${ext}`;
    return customFilename ? sanitizeFilename(customFilename, defaultFilename) : defaultFilename;
  }

  /**
   * Ensure a fresh `{ svg, doc }` pair respecting `options` or current `studioState`.
   * @param {Record<string, any>|null} options
   */
  async function _resolveExportDocAndSvg(options) {
    const hasExplicitOpts = Boolean(options && typeof options === 'object');
    const curKey = _computeStateSignature(_getModelBodies());
    if (!hasExplicitOpts && lastBlueprintSvg && lastBlueprintDoc && lastGeneratedStateKey === curKey) {
      return { svg: lastBlueprintSvg, doc: lastBlueprintDoc };
    }
    const svgOptions = hasExplicitOpts ? options : undefined;
    return await generateBlueprintDocumentAsync(svgOptions || {});
  }

  /**
   * Export blueprint as `png`, `pdf` (True Vector PDF 1.4), `svg`, or `dxf` (Layered R12 DXF)
   * with strict `try / finally` re-entrancy lock.
   * @param {'png'|'pdf'|'svg'|'dxf'|string} [format='png']
   * @param {string|null} [filename=null]
   * @param {Record<string, any>|null} [options=null]
   */
  async function downloadBlueprint(format = 'png', filename = null, options = null) {
    if (isExportInProgress) return false;
    isExportInProgress = true;
    try {
      const ext = String(format || 'png').toLowerCase();
      const effectiveStyle = (options && options.sheetStyle) || studioState.sheetStyle;

      if (effectiveStyle === 'shaded_4view' && (ext === 'pdf' || ext === 'svg' || ext === 'dxf')) {
        _showToast(VECTOR_EXPORT_DISABLED_TOOLTIP);
        return false;
      }

      const safeFilename = _buildDefaultExportFilename(ext, filename);

      if (effectiveStyle === 'shaded_4view' && ext === 'png') {
        const pngDataUrl = lastShadedFourViewDataUrl || await _renderShadedFourViewDataUrl(options || {});
        if (!pngDataUrl) return false;
        const sent = _postHost({
          type: 'SAVE_SNAPSHOT',
          action: 'SAVE_SNAPSHOT',
          format: 'png',
          data: pngDataUrl,
          defaultName: safeFilename
        });
        if (sent) {
          _showToast('Opening Save dialog...');
        } else {
          _triggerBrowserDownload(pngDataUrl, safeFilename);
          _showToast(`Blueprint exported (${safeFilename})`);
        }
        return true;
      }

      const result = await _resolveExportDocAndSvg(options);
      if (!result || !result.svg) return false;

      if (ext === 'dxf') {
        const dxfString = buildBlueprintDxf(result.doc);
        const hostMsg = {
          type: 'SAVE_FILE',
          action: 'SAVE_FILE',
          format: 'dxf',
          fileName: safeFilename,
          defaultName: safeFilename,
          data: dxfString,
          mimeType: 'application/dxf'
        };
        const sent = _postHost(hostMsg);
        if (sent) {
          _showToast('Opening Save dialog...');
        } else {
          const dxfUrl = typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(new Blob([dxfString], { type: 'application/dxf' }))
            : 'data:application/dxf;charset=utf-8,' + encodeURIComponent(dxfString);
          _triggerBrowserDownload(dxfUrl, safeFilename);
          _showToast(`CAD DXF exported (${safeFilename})`);
        }
        return true;
      }

      let payloadDataUrl;
      if (ext === 'png') {
        payloadDataUrl = await convertSvgToPngDataUrl(result.svg, result.doc);
      } else if (ext === 'pdf') {
        const jpegDataUrls = await _prepareJpegOverridesForDoc(result.doc);
        payloadDataUrl = buildVectorPdfDataUrl(result.doc, { jpegDataUrls });
      } else {
        payloadDataUrl = _encodeSvgDataUrl(result.svg);
      }

      const hostMsg = {
        type: 'SAVE_SNAPSHOT',
        action: 'SAVE_SNAPSHOT',
        format: ext,
        data: payloadDataUrl,
        defaultName: safeFilename
      };

      const sent = _postHost(hostMsg);
      if (sent) {
        _showToast('Opening Save dialog...');
      } else {
        _triggerBrowserDownload(payloadDataUrl, safeFilename);
        _showToast(`Blueprint exported (${safeFilename})`);
      }
      return true;
    } finally {
      isExportInProgress = false;
    }
  }

  /**
   * Copy current blueprint sheet as crisp 300 DPI PNG to clipboard via Host IPC first,
   * falling back to browser `navigator.clipboard.write` only when Host IPC is unavailable.
   * @param {Record<string, any>|null} [options=null]
   */
  async function copyBlueprintPng(options = null) {
    if (isExportInProgress) return false;
    isExportInProgress = true;
    try {
      const effectiveStyle = (options && options.sheetStyle) || studioState.sheetStyle;
      let pngDataUrl = '';
      if (effectiveStyle === 'shaded_4view') {
        pngDataUrl = lastShadedFourViewDataUrl || await _renderShadedFourViewDataUrl(options || {});
      } else {
        const result = await _resolveExportDocAndSvg(options);
        if (!result || !result.svg) return false;
        pngDataUrl = await convertSvgToPngDataUrl(result.svg, result.doc);
      }
      if (!pngDataUrl) return false;

      const sent = _postHost({
        type: 'COPY_SNAPSHOT_CLIPBOARD',
        action: 'COPY_SNAPSHOT_CLIPBOARD',
        format: 'png',
        data: pngDataUrl
      });
      if (sent) {
        _showToast('Copying Blueprint PNG...');
        return true;
      }

      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined' && typeof fetch === 'function') {
        try {
          const resp = await fetch(pngDataUrl);
          const blob = await resp.blob();
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          _showToast('Blueprint PNG copied to clipboard');
          return true;
        } catch (_) {
          // Ignore clipboard permission errors in headless contexts
        }
      }
      return false;
    } finally {
      isExportInProgress = false;
    }
  }

  function _clampPanBounds() {
    const maxPan = 900 * Math.max(1, studioState.zoom);
    studioState.panX = Math.max(-maxPan, Math.min(maxPan, studioState.panX));
    studioState.panY = Math.max(-maxPan, Math.min(maxPan, studioState.panY));
  }

  /** Apply zoom/pan transform to `#blueprint-preview-stage` and update `#bp-zoom-readout`. */
  function _applyStageTransform() {
    _clampPanBounds();
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const stage = document.getElementById('blueprint-preview-stage');
    if (stage && stage.style) {
      stage.style.transform = `translate(${studioState.panX.toFixed(1)}px, ${studioState.panY.toFixed(1)}px) scale(${studioState.zoom.toFixed(3)})`;
    }
    const readout = document.getElementById('bp-zoom-readout');
    if (readout) {
      readout.textContent = `${Math.round(studioState.zoom * 100)}%`;
    }
  }

  /**
   * Clamp and apply canvas zoom (`0.25 .. 4.0`). Optionally zooms smoothly around `(clientX, clientY)`.
   * @param {number} nextZoom
   * @param {number} [anchorClientX]
   * @param {number} [anchorClientY]
   */
  function setZoom(nextZoom, anchorClientX, anchorClientY) {
    const prevZoom = studioState.zoom;
    const clamped = Math.max(MIN_STAGE_ZOOM, Math.min(MAX_STAGE_ZOOM, Number(nextZoom) || 1));
    if (typeof anchorClientX === 'number' && typeof anchorClientY === 'number' && typeof document !== 'undefined') {
      const vp = document.getElementById('bp-stage-viewport');
      if (vp && typeof vp.getBoundingClientRect === 'function') {
        const rect = vp.getBoundingClientRect();
        const cx = rect.left + rect.width * 0.5;
        const cy = rect.top + rect.height * 0.5;
        const ratio = clamped / prevZoom;
        studioState.panX = (anchorClientX - cx) - ((anchorClientX - cx) - studioState.panX) * ratio;
        studioState.panY = (anchorClientY - cy) - ((anchorClientY - cy) - studioState.panY) * ratio;
      }
    }
    studioState.zoom = clamped;
    _applyStageTransform();
    return studioState.zoom;
  }

  function zoomIn() {
    return setZoom(studioState.zoom * 1.2);
  }

  function zoomOut() {
    return setZoom(studioState.zoom / 1.2);
  }

  /** Fit the active sheet cleanly inside `#bp-stage-viewport` (distinct from true 100% 1:1 CSS scale). */
  function resetZoomAndPan() {
    let fitZoom = 1;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const vp = document.getElementById('bp-stage-viewport');
      if (vp && typeof vp.getBoundingClientRect === 'function') {
        const rect = vp.getBoundingClientRect();
        const paper = resolvePaperSpec(studioState.paperSize, studioState.orientation);
        if (rect.width > 40 && rect.height > 40 && paper.svgWidth > 0 && paper.svgHeight > 0) {
          const padW = Math.max(20, rect.width - 32);
          const padH = Math.max(20, rect.height - 32);
          fitZoom = Math.max(MIN_STAGE_ZOOM, Math.min(1.0, Math.min(padW / paper.svgWidth, padH / paper.svgHeight)));
        }
      }
    }
    studioState.zoom = fitZoom;
    studioState.panX = 0;
    studioState.panY = 0;
    _applyStageTransform();
    return { zoom: fitZoom, panX: 0, panY: 0 };
  }

  function setZoomActualSize() {
    studioState.zoom = 1;
    studioState.panX = 0;
    studioState.panY = 0;
    _applyStageTransform();
    return 1;
  }

  function syncStudioControls() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const setSeg = (/** @type {string} */ id, /** @type {boolean} */ active) => {
      const el = document.getElementById(id);
      if (el) {
        el.classList.toggle('active', active);
        el.setAttribute('aria-pressed', String(active));
      }
    };
    const setChk = (/** @type {string} */ id, /** @type {boolean} */ val) => {
      const el = /** @type {HTMLInputElement|null} */ (document.getElementById(id));
      if (el) el.checked = Boolean(val);
    };
    const setVal = (/** @type {string} */ id, /** @type {string} */ val) => {
      const el = /** @type {HTMLInputElement|HTMLSelectElement|null} */ (document.getElementById(id));
      if (el && el.value !== val) el.value = val;
    };

    const isShaded4View = studioState.sheetStyle === 'shaded_4view';
    setSeg('btn-bp-style-vector', !isShaded4View);
    setSeg('btn-bp-style-shaded', isShaded4View);

    const vectorExportIds = ['btn-bp-export-pdf', 'btn-bp-export-svg', 'btn-bp-export-dxf'];
    for (const id of vectorExportIds) {
      const btn = /** @type {HTMLButtonElement|null} */ (document.getElementById(id));
      if (btn) {
        btn.disabled = isShaded4View;
        btn.title = isShaded4View ? VECTOR_EXPORT_DISABLED_TOOLTIP : '';
      }
    }

    const isThird = studioState.projection === 'third';
    setSeg('btn-bp-proj-first', !isThird);
    setSeg('btn-bp-proj-third', isThird);
    setSeg('btn-bp-hlr-dashed', studioState.showHiddenLines);
    setSeg('btn-bp-hlr-clean', !studioState.showHiddenLines);

    setSeg('btn-bp-paper-a4', studioState.paperSize === 'A4');
    setSeg('btn-bp-paper-a3', studioState.paperSize === 'A3');
    setSeg('btn-bp-paper-a2', studioState.paperSize === 'A2');
    setSeg('btn-bp-orient-landscape', studioState.orientation === 'landscape');
    setSeg('btn-bp-orient-portrait', studioState.orientation === 'portrait');

    setSeg('btn-bp-iso-hlr', studioState.isoMode === 'hlr');
    setSeg('btn-bp-iso-realview', studioState.isoMode === 'realview');

    setSeg('btn-bp-lw-iso', studioState.lineWeightPreset === 'iso');
    setSeg('btn-bp-lw-bold', studioState.lineWeightPreset === 'bold');
    setSeg('btn-bp-lw-hairline', studioState.lineWeightPreset === 'hairline');

    setSeg('btn-bp-theme-paper', studioState.sheetTheme === 'paper');
    setSeg('btn-bp-theme-blueprint', studioState.sheetTheme === 'blueprint');
    setSeg('btn-bp-theme-dark', studioState.sheetTheme === 'dark');

    setVal('bp-scale-select', studioState.scaleOverride);
    setVal('bp-up-axis-select', studioState.upAxis);
    setVal('bp-front-dir-select', studioState.frontDir);

    setChk('chk-bp-view-front', studioState.enabledViews.front);
    setChk('chk-bp-view-top', studioState.enabledViews.top);
    setChk('chk-bp-view-right', studioState.enabledViews.right);
    setChk('chk-bp-view-left', studioState.enabledViews.left);
    setChk('chk-bp-view-iso', studioState.enabledViews.iso);

    setChk('chk-bp-hidden', studioState.showHiddenLines);
    setChk('chk-bp-centerlines', studioState.showCenterlines);
    setChk('chk-bp-dims', studioState.showDimensions);
    setChk('chk-bp-hole-callouts', studioState.showHoleCallouts);
    setChk('chk-bp-qr', studioState.includeQR);

    const tb = studioState.titleBlock;
    setVal('bp-tb-title', tb.title || _resolveTitleBlockMetadata().partName);
    setVal('bp-tb-drawing-no', tb.drawingNo);
    setVal('bp-tb-revision', tb.revision);
    setVal('bp-tb-drawn-by', tb.drawnBy);
    setVal('bp-tb-checked-by', tb.checkedBy);
    setVal('bp-tb-company', tb.company);
    setVal('bp-tb-material', tb.material || _resolveTitleBlockMetadata().materialText);
    setVal('bp-tb-finish', tb.finishRa);
    setVal('bp-tb-tolerance', tb.tolerance);
    setVal('bp-tb-notes', tb.notes);

    const paper = resolvePaperSpec(studioState.paperSize, studioState.orientation);
    const orientCap = paper.orientation === 'portrait' ? 'Portrait' : 'Landscape';
    const scaleLabel = lastBlueprintDoc?.scaleStr || studioState.scaleOverride || 'Auto';
    const subtitle = document.getElementById('bp-modal-subtitle');
    if (subtitle) {
      subtitle.textContent = `${isThird ? 'ASME Y14.3' : 'ISO 5457'} • ${paper.id} ${orientCap} • Scale ${scaleLabel}`;
    }
    const footerPill = document.getElementById('bp-footer-paper-pill');
    if (footerPill) {
      footerPill.textContent = `${paper.id} (${paper.widthMm} × ${paper.heightMm} mm) • Scale ${scaleLabel}`;
    }

    const sidebar = document.getElementById('bp-studio-sidebar');
    if (sidebar && sidebar.classList) {
      sidebar.classList.toggle('is-collapsed', studioState.sidebarCollapsed);
    }
    const toggleSidebarBtn = document.getElementById('btn-bp-toggle-sidebar');
    if (toggleSidebarBtn) {
      toggleSidebarBtn.setAttribute('aria-expanded', String(!studioState.sidebarCollapsed));
    }

    _applyStageTransform();
  }

  /**
   * Merge partial drafting studio options into `studioState`.
   * @param {Record<string, any>} overrides
   */
  function setStudioOptions(overrides) {
    if (!overrides || typeof overrides !== 'object') return;
    if (overrides.sheetStyle === 'vector_hlr' || overrides.sheetStyle === 'shaded_4view') {
      studioState.sheetStyle = overrides.sheetStyle;
    }
    if (overrides.projection === 'first' || overrides.projection === 'third') {
      studioState.projection = overrides.projection;
      brandingStore.set({ projectionStandard: overrides.projection === 'third' ? 'asme' : 'iso' });
    }
    if (typeof overrides.showHiddenLines === 'boolean') studioState.showHiddenLines = overrides.showHiddenLines;
    if (typeof overrides.showCenterlines === 'boolean') studioState.showCenterlines = overrides.showCenterlines;
    if (typeof overrides.showDimensions === 'boolean') studioState.showDimensions = overrides.showDimensions;
    if (typeof overrides.showHoleCallouts === 'boolean') studioState.showHoleCallouts = overrides.showHoleCallouts;
    if (typeof overrides.includeQR === 'boolean') studioState.includeQR = overrides.includeQR;
    if (overrides.paperSize === 'A4' || overrides.paperSize === 'A3' || overrides.paperSize === 'A2') studioState.paperSize = overrides.paperSize;
    if (overrides.orientation === 'landscape' || overrides.orientation === 'portrait') studioState.orientation = overrides.orientation;
    if (typeof overrides.scaleOverride === 'string') studioState.scaleOverride = overrides.scaleOverride;
    if (typeof overrides.upAxis === 'string') studioState.upAxis = overrides.upAxis;
    if (typeof overrides.frontDir === 'string') studioState.frontDir = overrides.frontDir;
    if (overrides.enabledViews && typeof overrides.enabledViews === 'object') {
      studioState.enabledViews = { ...studioState.enabledViews, ...overrides.enabledViews };
    }
    if (overrides.isoMode === 'hlr' || overrides.isoMode === 'realview') studioState.isoMode = overrides.isoMode;
    if (overrides.lineWeightPreset === 'iso' || overrides.lineWeightPreset === 'bold' || overrides.lineWeightPreset === 'hairline') {
      studioState.lineWeightPreset = overrides.lineWeightPreset;
    }
    if (overrides.sheetTheme === 'paper' || overrides.sheetTheme === 'blueprint' || overrides.sheetTheme === 'dark') {
      studioState.sheetTheme = overrides.sheetTheme;
    }
    if (overrides.titleBlock && typeof overrides.titleBlock === 'object') {
      studioState.titleBlock = { ...studioState.titleBlock, ...overrides.titleBlock };
    }
  }

  function _setCanvasLoading(loading, errText = '') {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const loader = document.getElementById('bp-loading-indicator');
    if (loader && loader.style) {
      loader.style.display = loading ? 'flex' : 'none';
    }
    const errEl = document.getElementById('bp-error-banner');
    if (errEl && errEl.style) {
      errEl.style.display = errText ? 'flex' : 'none';
      errEl.textContent = errText;
    }
  }

  function refreshBlueprintPreview(overrides = null) {
    _syncBrandingAndSwSeed();
    if (overrides && typeof overrides === 'object') {
      setStudioOptions(overrides);
    }
    syncStudioControls();

    const stage = typeof document !== 'undefined' ? document.getElementById('blueprint-preview-stage') : null;
    if (studioState.sheetStyle === 'shaded_4view') {
      const seq = ++previewSeq;
      _setCanvasLoading(true, '');
      return _renderShadedFourViewDataUrl()
        .then((url) => {
          if (seq !== previewSeq) return url;
          _setCanvasLoading(false, url ? '' : 'Unable to render 3D shaded 4-view sheet.');
          if (url && stage) {
            stage.innerHTML = `<img src="${escapeXml(url)}" alt="3D Shaded 4-View Engineering Sheet" style="max-width:100%;height:auto;display:block;" />`;
          }
          syncStudioControls();
          return url || null;
        })
        .catch((err) => {
          if (seq === previewSeq) {
            _setCanvasLoading(false, err instanceof Error ? err.message : 'Shaded sheet generation failed');
          }
          return null;
        });
    }

    const activeUpAxis = studioState.upAxis !== 'auto'
      ? studioState.upAxis
      : (typeof deps.getUpAxis === 'function' ? deps.getUpAxis() : (store.get('effectiveUpAxis') || 'Y'));
    const rvKey = _computeIsoCacheKey(_computeModelKey(_getModelBodies()), {
      sheetTheme: studioState.sheetTheme,
      upAxis: activeUpAxis,
      frontDir: studioState.frontDir,
      sectionPlanes: _getActiveSectionPlaneSpecs()
    });
    const needsAsyncRealView = studioState.isoMode === 'realview'
      && typeof deps.captureIsoRealViewRender === 'function'
      && !(cachedIsoRealViewKey === rvKey && cachedIsoRealViewDataUrl);

    if ((typeof Worker === 'function' && !bpWorkerFailed) || needsAsyncRealView) {
      const seq = ++previewSeq;
      _setCanvasLoading(true, '');
      return generateBlueprintDocumentAsync()
        .then((res) => {
          if (seq !== previewSeq) return res ? res.svg : null;
          _setCanvasLoading(false, res && res.svg ? '' : 'Unable to generate blueprint from current geometry.');
          if (res && res.svg && stage) {
            stage.innerHTML = res.svg;
          }
          syncStudioControls();
          return res ? res.svg : null;
        })
        .catch((err) => {
          if (seq === previewSeq) {
            _setCanvasLoading(false, err instanceof Error ? err.message : 'Blueprint generation failed');
          }
          return null;
        });
    }

    const res = generateBlueprintDocument();
    _setCanvasLoading(false, res && res.svg ? '' : 'Unable to generate blueprint from current geometry.');
    if (res && res.svg && stage) {
      stage.innerHTML = res.svg;
    }
    syncStudioControls();
    return res ? res.svg : null;
  }

  function setupStudioListeners() {
    if (listenersBound || typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const modal = document.getElementById('blueprint-preview-modal');
    if (!modal || typeof modal.addEventListener !== 'function') return;
    listenersBound = true;

    const on = (/** @type {any} */ el, /** @type {string} */ ev, /** @type {any} */ fn, /** @type {any} */ opts = undefined) => {
      if (!el || typeof el.addEventListener !== 'function') return;
      el.addEventListener(ev, fn, opts);
      domCleanupFns.push(() => el.removeEventListener?.(ev, fn, opts));
    };

    const bindClick = (/** @type {string} */ id, /** @type {() => void} */ fn) => {
      on(document.getElementById(id), 'click', fn);
    };

    bindClick('btn-bp-toggle-sidebar', () => {
      studioState.sidebarCollapsed = !studioState.sidebarCollapsed;
      syncStudioControls();
    });
    bindClick('btn-bp-close', () => closeBlueprintPreview());
    bindClick('btn-bp-style-vector', () => refreshBlueprintPreview({ sheetStyle: 'vector_hlr' }));
    bindClick('btn-bp-style-shaded', () => refreshBlueprintPreview({ sheetStyle: 'shaded_4view' }));
    bindClick('btn-bp-proj-first', () => refreshBlueprintPreview({ projection: 'first' }));
    bindClick('btn-bp-proj-third', () => refreshBlueprintPreview({ projection: 'third' }));
    bindClick('btn-bp-hlr-dashed', () => refreshBlueprintPreview({ showHiddenLines: true }));
    bindClick('btn-bp-hlr-clean', () => refreshBlueprintPreview({ showHiddenLines: false }));

    bindClick('btn-bp-paper-a4', () => refreshBlueprintPreview({ paperSize: 'A4' }));
    bindClick('btn-bp-paper-a3', () => refreshBlueprintPreview({ paperSize: 'A3' }));
    bindClick('btn-bp-paper-a2', () => refreshBlueprintPreview({ paperSize: 'A2' }));
    bindClick('btn-bp-orient-landscape', () => refreshBlueprintPreview({ orientation: 'landscape' }));
    bindClick('btn-bp-orient-portrait', () => refreshBlueprintPreview({ orientation: 'portrait' }));

    bindClick('btn-bp-iso-hlr', () => refreshBlueprintPreview({ isoMode: 'hlr' }));
    bindClick('btn-bp-iso-realview', () => refreshBlueprintPreview({ isoMode: 'realview' }));

    bindClick('btn-bp-lw-iso', () => refreshBlueprintPreview({ lineWeightPreset: 'iso' }));
    bindClick('btn-bp-lw-bold', () => refreshBlueprintPreview({ lineWeightPreset: 'bold' }));
    bindClick('btn-bp-lw-hairline', () => refreshBlueprintPreview({ lineWeightPreset: 'hairline' }));

    bindClick('btn-bp-theme-paper', () => refreshBlueprintPreview({ sheetTheme: 'paper' }));
    bindClick('btn-bp-theme-blueprint', () => refreshBlueprintPreview({ sheetTheme: 'blueprint' }));
    bindClick('btn-bp-theme-dark', () => refreshBlueprintPreview({ sheetTheme: 'dark' }));

    on(document.getElementById('bp-scale-select'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ scaleOverride: e?.target?.value || 'auto' });
    });
    on(document.getElementById('bp-up-axis-select'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ upAxis: e?.target?.value || 'auto' });
    });
    on(document.getElementById('bp-front-dir-select'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ frontDir: e?.target?.value || 'auto' });
    });

    const viewMap = [
      ['chk-bp-view-front', 'front'],
      ['chk-bp-view-top', 'top'],
      ['chk-bp-view-right', 'right'],
      ['chk-bp-view-left', 'left'],
      ['chk-bp-view-iso', 'iso']
    ];
    for (const [id, key] of viewMap) {
      on(document.getElementById(id), 'change', (/** @type {any} */ e) => {
        const nextChecked = Boolean(e?.target?.checked);
        if (!nextChecked) {
          const activeCount = Object.values(studioState.enabledViews).filter(Boolean).length;
          const wasOn = Boolean(studioState.enabledViews[/** @type {keyof typeof studioState.enabledViews} */ (key)]);
          if (wasOn && activeCount <= 1) {
            if (e?.target) e.target.checked = true;
            _showToast('At least 1 view is required');
            return;
          }
        }
        refreshBlueprintPreview({ enabledViews: { [key]: nextChecked } });
      });
    }

    on(document.getElementById('chk-bp-hidden'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ showHiddenLines: Boolean(e?.target?.checked) });
    });
    on(document.getElementById('chk-bp-centerlines'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ showCenterlines: Boolean(e?.target?.checked) });
    });
    on(document.getElementById('chk-bp-dims'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ showDimensions: Boolean(e?.target?.checked) });
    });
    on(document.getElementById('chk-bp-hole-callouts'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ showHoleCallouts: Boolean(e?.target?.checked) });
    });
    on(document.getElementById('chk-bp-qr'), 'change', (/** @type {any} */ e) => {
      refreshBlueprintPreview({ includeQR: Boolean(e?.target?.checked) });
    });

    const tbFieldMap = [
      ['bp-tb-title', 'title'],
      ['bp-tb-drawing-no', 'drawingNo'],
      ['bp-tb-revision', 'revision'],
      ['bp-tb-drawn-by', 'drawnBy'],
      ['bp-tb-checked-by', 'checkedBy'],
      ['bp-tb-company', 'company'],
      ['bp-tb-material', 'material'],
      ['bp-tb-finish', 'finishRa'],
      ['bp-tb-tolerance', 'tolerance'],
      ['bp-tb-notes', 'notes']
    ];
    const scheduleTitleBlockRefresh = () => {
      if (titleBlockDebounceTimer) clearTimeout(titleBlockDebounceTimer);
      titleBlockDebounceTimer = setTimeout(() => {
        titleBlockDebounceTimer = null;
        refreshBlueprintPreview();
      }, 250);
    };
    for (const [id, field] of tbFieldMap) {
      on(document.getElementById(id), 'input', (/** @type {any} */ e) => {
        const val = String(e?.target?.value ?? '');
        studioState.titleBlock[/** @type {keyof typeof studioState.titleBlock} */ (field)] = val;
        if (field === 'company') {
          writeLocalPref(BRAND_KEYS.company, val);
          brandingStore.set({ company: val });
        }
        if (field === 'drawnBy') {
          writeLocalPref(BRAND_KEYS.engineer, val);
          brandingStore.set({ engineer: val });
        }
        if (field === 'revision') {
          writeLocalPref(BRAND_KEYS.revision, val);
          brandingStore.set({ revision: val });
        }
        if (field === 'notes') {
          brandingStore.set({ notes: val });
        }
        scheduleTitleBlockRefresh();
      });
    }

    bindClick('btn-bp-logo-upload', () => {
      document.getElementById('bp-brand-logo-input')?.click?.();
    });
    on(document.getElementById('bp-brand-logo-input'), 'change', (/** @type {any} */ e) => {
      const file = e?.target?.files?.[0];
      if (!file || typeof FileReader === 'undefined') return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
          brandingStore.set({ logoDataUrl: reader.result });
          writeLocalPref(BRAND_KEYS.logo, reader.result);
          refreshBlueprintPreview();
        }
      };
      reader.readAsDataURL(file);
    });
    bindClick('btn-bp-logo-clear', () => {
      brandingStore.clearLogo();
      writeLocalPref(BRAND_KEYS.logo, '');
      refreshBlueprintPreview();
    });

    bindClick('btn-bp-zoom-out', () => zoomOut());
    bindClick('btn-bp-zoom-in', () => zoomIn());
    bindClick('btn-bp-zoom-fit', () => resetZoomAndPan());
    bindClick('btn-bp-zoom-100', () => setZoomActualSize());

    bindClick('btn-bp-copy-png', () => { copyBlueprintPng(); });
    bindClick('btn-bp-export-png', () => { downloadBlueprint('png'); });
    bindClick('btn-bp-export-pdf', () => { downloadBlueprint('pdf'); });
    bindClick('btn-bp-export-svg', () => { downloadBlueprint('svg'); });
    bindClick('btn-bp-export-dxf', () => { downloadBlueprint('dxf'); });

    const viewport = document.getElementById('bp-stage-viewport');
    if (viewport) {
      on(viewport, 'wheel', (/** @type {WheelEvent} */ e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : (1 / 1.12);
        setZoom(studioState.zoom * factor, e.clientX, e.clientY);
      }, { passive: false });

      let dragging = false;
      let activePointerId = -1;
      let startX = 0;
      let startY = 0;
      let startPanX = 0;
      let startPanY = 0;
      const stopDrag = () => {
        if (!dragging) return;
        dragging = false;
        if (activePointerId >= 0 && typeof viewport.releasePointerCapture === 'function') {
          try { viewport.releasePointerCapture(activePointerId); } catch (_) {}
        }
        activePointerId = -1;
        viewport.classList?.remove('is-panning');
      };
      on(viewport, 'pointerdown', (/** @type {PointerEvent} */ e) => {
        if (e.button !== 0) return;
        dragging = true;
        activePointerId = typeof e.pointerId === 'number' ? e.pointerId : -1;
        if (activePointerId >= 0 && typeof viewport.setPointerCapture === 'function') {
          try { viewport.setPointerCapture(activePointerId); } catch (_) {}
        }
        startX = e.clientX;
        startY = e.clientY;
        startPanX = studioState.panX;
        startPanY = studioState.panY;
        viewport.classList?.add('is-panning');
      });
      on(window, 'pointermove', (/** @type {PointerEvent} */ e) => {
        if (!dragging) return;
        studioState.panX = startPanX + (e.clientX - startX);
        studioState.panY = startPanY + (e.clientY - startY);
        _applyStageTransform();
      });
      on(window, 'pointerup', stopDrag);
      on(window, 'pointercancel', stopDrag);
    }
  }

  function openBlueprintPreview() {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return false;
    }
    if (typeof document === 'undefined') return false;
    setupStudioListeners();
    const modal = document.getElementById('blueprint-preview-modal');
    if (modal) {
      modal.style.display = 'flex';
      modal.setAttribute('aria-hidden', 'false');
      modal.classList.add('is-open');
    }
    resetZoomAndPan();
    refreshBlueprintPreview();
    return true;
  }

  function closeBlueprintPreview() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const modal = document.getElementById('blueprint-preview-modal');
    if (modal) {
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
      modal.classList.remove('is-open');
    }
  }

  function clearWorkerCache() {
    lastCachedWorkerModelKey = '';
    cachedIsoRealViewKey = '';
    cachedIsoRealViewDataUrl = '';
    lastShadedFourViewDataUrl = '';
    lastBlueprintSvg = null;
    lastBlueprintDoc = null;
    lastGeneratedStateKey = '';
    if (bpWorker) {
      bpWorker.postMessage({ type: 'CLEAR_CACHE', id: ++bpReqCounter });
    }
  }

  function dispose() {
    closeBlueprintPreview();
    if (titleBlockDebounceTimer) {
      clearTimeout(titleBlockDebounceTimer);
      titleBlockDebounceTimer = null;
    }
    while (domCleanupFns.length > 0) {
      const fn = domCleanupFns.pop();
      if (fn) fn();
    }
    listenersBound = false;
    while (unsubscribers.length > 0) {
      const fn = unsubscribers.pop();
      if (fn) fn();
    }
    if (bpWorker) {
      bpWorker.terminate();
      bpWorker = null;
    }
    bpPendingRequests.clear();
  }

  unsubscribers.push(store.on('unitChanged', () => {
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const modal = document.getElementById('blueprint-preview-modal');
      if (modal && modal.classList && modal.classList.contains('is-open')) {
        refreshBlueprintPreview();
      }
    }
  }));
  unsubscribers.push(store.on('modelLoaded', () => {
    studioState.titleBlock.title = '';
    studioState.titleBlock.material = '';
    clearWorkerCache();
  }));
  unsubscribers.push(brandingStore.subscribe((snap, changedKeys) => {
    let dirty = false;
    if (changedKeys.includes('company') && studioState.titleBlock.company !== snap.company) {
      studioState.titleBlock.company = snap.company;
      dirty = true;
    }
    if (changedKeys.includes('engineer') && studioState.titleBlock.drawnBy !== snap.engineer) {
      studioState.titleBlock.drawnBy = snap.engineer;
      dirty = true;
    }
    if (changedKeys.includes('revision') && studioState.titleBlock.revision !== snap.revision) {
      studioState.titleBlock.revision = snap.revision;
      dirty = true;
    }
    if (changedKeys.includes('notes') && studioState.titleBlock.notes !== snap.notes) {
      studioState.titleBlock.notes = snap.notes;
      dirty = true;
    }
    if (changedKeys.includes('projectionStandard')) {
      const nextProj = snap.projectionStandard === 'asme' ? 'third' : 'first';
      if (studioState.projection !== nextProj) {
        studioState.projection = nextProj;
        dirty = true;
      }
    }
    if (dirty) syncStudioControls();
  }));

  return {
    generateSvg: generateBlueprintSvg,
    generateBlueprintSvg,
    generateSvgAsync: generateBlueprintSvgAsync,
    generateBlueprintSvgAsync,
    generateDocument: generateBlueprintDocument,
    generateDocumentAsync: generateBlueprintDocumentAsync,
    getLastDocument: () => lastBlueprintDoc,
    getLastSvg: () => lastBlueprintSvg,
    getStudioState: () => ({
      ...studioState,
      enabledViews: { ...studioState.enabledViews },
      titleBlock: { ...studioState.titleBlock }
    }),
    setStudioOptions,
    setZoom,
    zoomIn,
    zoomOut,
    resetZoomAndPan,
    setZoomActualSize,
    setupStudioListeners,
    downloadBlueprint,
    downloadSvg: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('svg', fn, opts),
    downloadPng: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('png', fn, opts),
    downloadPdf: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('pdf', fn, opts),
    downloadDxf: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('dxf', fn, opts),
    copyBlueprintPng,
    generateAndDownload: () => downloadBlueprint('png'),
    openBlueprintPreview,
    closeBlueprintPreview,
    refreshBlueprintPreview,
    openPreview: openBlueprintPreview,
    closePreview: closeBlueprintPreview,
    refreshPreview: refreshBlueprintPreview,
    clearWorkerCache,
    isExportInProgress: () => isExportInProgress,
    parseJpegDimensions,
    jpegToPdfBytes,
    escapeXml,
    dispose
  };
}
