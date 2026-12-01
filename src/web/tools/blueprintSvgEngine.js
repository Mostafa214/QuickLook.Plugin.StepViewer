/**
 * QuickLook CAD Studio v4 - 2D Vector Blueprint Generator Engine (Three.js 0.187.0 ESM)
 *
 * Wave 2B thin wrapper over shared `../core/blueprintCore.js`:
 * - Delegates all HLR, ISO 128-30 truncated-cone First-Angle / ASME Third-Angle layout,
 *   world-space BVH ray distance + grazing-face handling, active section-plane clipping,
 *   sanitized XML text, and `v4.0` title block generation to `blueprintCore.js`.
 * - Offloads HLR to `blueprintWorker.js` with per-model BVH caching (and sync fallback).
 * - Replaces legacy 1500ms `setTimeout` export lock with strict `try / finally`.
 * - Exposes `openBlueprintPreview`, `closeBlueprintPreview`, and `refreshBlueprintPreview`.
 */

import * as THREE from 'three';
import {
  SVG_WIDTH,
  SVG_HEIGHT,
  TITLE_BLOCK_VERSION,
  assembleBlueprintSvg,
  getOrBuildMeshBVH
} from '../core/blueprintCore.js';
import { cadStore, getUnitMeta } from '../core/cadStore.js';
import { escapeXml, sanitizeFilename } from '../core/sanitize.js';

export { TITLE_BLOCK_VERSION, escapeXml };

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

/**
 * @typedef {Object} BlueprintEngineDeps
 * @property {any} [store]
 * @property {any[]} [modelBodies]
 * @property {() => any[]} [getModelBodies]
 * @property {() => string} [getLoadedFileName]
 * @property {() => THREE.Plane[]} [getActiveSectionPlanes]
 * @property {any} [sectionEngine]
 * @property {any} [materialsEngine]
 * @property {string} [workerUrl]
 * @property {(payload: any) => boolean | void} [postHostMessage]
 * @property {(msg: string) => void} [showToast]
 */

/**
 * Create an isolated 2D Vector Blueprint Engine instance.
 * @param {BlueprintEngineDeps} [deps]
 */
export function createBlueprintSvgEngine(deps = {}) {
  const store = deps.store || cadStore;
  const workerUrl = deps.workerUrl || 'dist/workers/blueprintWorker.js';

  const studioState = {
    projection: 'first',
    showHiddenLines: true
  };

  /** @type {Worker|null} */
  let bpWorker = null;
  let bpWorkerFailed = false;
  let bpReqCounter = 0;
  let lastCachedWorkerModelKey = '';
  let previewSeq = 0;
  let isExportInProgress = false;
  /** @type {Map<number, { resolve: Function, reject: Function }>} */
  const bpPendingRequests = new Map();
  /** @type {Array<() => void>} */
  const unsubscribers = [];

  function _getModelBodies() {
    if (typeof deps.getModelBodies === 'function') return deps.getModelBodies() || [];
    if (Array.isArray(deps.modelBodies)) return deps.modelBodies;
    const b = store.get('modelBodies');
    return Array.isArray(b) ? b : [];
  }

  function _showToast(msg) {
    if (typeof deps.showToast === 'function') deps.showToast(msg);
  }

  function _getPrimarySectionPlaneSpec() {
    /** @type {THREE.Plane[]} */
    let planes = [];
    if (typeof deps.getActiveSectionPlanes === 'function') {
      planes = deps.getActiveSectionPlanes() || [];
    } else if (deps.sectionEngine && typeof deps.sectionEngine.getActiveSectionPlanes === 'function') {
      planes = deps.sectionEngine.getActiveSectionPlanes() || [];
    } else if (store.get('isSectionActive') === true && store.get('sectionPlane')) {
      planes = [store.get('sectionPlane')];
    }
    const p = planes.find((pl) => pl && pl.normal && typeof pl.constant === 'number');
    if (!p) return null;
    return { normal: [p.normal.x, p.normal.y, p.normal.z], constant: p.constant };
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

    let rawMassText = '0.000 kg';
    if (deps.materialsEngine && typeof deps.materialsEngine.getTotalMassKg === 'function') {
      const massVal = deps.materialsEngine.getTotalMassKg();
      if (typeof massVal === 'number' && !Number.isNaN(massVal) && massVal > 0) {
        rawMassText = `${massVal.toFixed(3)} kg`;
      }
    }

    let rawMatName = 'Structural Steel / As-Machined';
    if (deps.materialsEngine && typeof deps.materialsEngine.getSelectedMaterialName === 'function') {
      rawMatName = deps.materialsEngine.getSelectedMaterialName();
    }

    const unit = explicitUnit || store.get('currentUnit') || 'mm';
    return {
      partName: rawPartName,
      totalMassText: rawMassText,
      materialText: rawMatName,
      dateStr: new Date().toISOString().split('T')[0],
      unitMeta: getUnitMeta(unit)
    };
  }

  /**
   * Temporarily subtracts active explode offset without zeroing assembled transforms.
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
      if (explodeFactor > 0 && b.explodeOffset && typeof b.explodeOffset.x === 'number') {
        saved.push({ mesh: b.mesh, pos: b.mesh.position.clone() });
        b.mesh.position.set(
          b.mesh.position.x - b.explodeOffset.x * explodeFactor,
          b.mesh.position.y - b.explodeOffset.y * explodeFactor,
          b.mesh.position.z - b.explodeOffset.z * explodeFactor
        );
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

  function _computeModelKey(bodies) {
    const parts = [];
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (!b || !b.mesh || !b.mesh.geometry || b.mesh.visible === false) continue;
      parts.push(b.mesh.geometry.uuid || String(i));
    }
    return parts.join('|');
  }

  /** @param {Record<string, any>} [options] */
  function generateBlueprintSvg(options = {}) {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return null;
    }

    /** @type {Record<string, any>} */
    const opts = options && typeof options === 'object' ? options : {};
    const meta = _resolveTitleBlockMetadata(opts.unit);
    meta.projection = opts.projection === 'third' ? 'third' : 'first';
    meta.showHiddenLines = opts.showHiddenLines !== false;
    meta.sectionPlane = opts.sectionPlane !== undefined ? opts.sectionPlane : _getPrimarySectionPlaneSpec();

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
      return assembleBlueprintSvg(bodyContexts, meta);
    });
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
        if (msg.ok) pending.resolve(msg.svg);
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

  /** @param {Record<string, any>} [options] */
  function generateBlueprintSvgAsync(options = {}) {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return Promise.resolve(null);
    }

    /** @type {Record<string, any>} */
    const opts = options && typeof options === 'object' ? options : {};
    const worker = _getBlueprintWorker();
    if (!worker) {
      return Promise.resolve(generateBlueprintSvg(opts));
    }

    const meta = _resolveTitleBlockMetadata(opts.unit);
    meta.projection = opts.projection === 'third' ? 'third' : 'first';
    meta.showHiddenLines = opts.showHiddenLines !== false;
    meta.sectionPlane = opts.sectionPlane !== undefined ? opts.sectionPlane : _getPrimarySectionPlaneSpec();

    const modelKey = _computeModelKey(bodies);
    const needsGeometry = !modelKey || modelKey !== lastCachedWorkerModelKey;
    const { serialized, bodyMatrices, transferables } = _serializeBodiesForWorker(needsGeometry);
    if (bodyMatrices.length === 0) return Promise.resolve(null);

    return new Promise((resolve) => {
      const id = ++bpReqCounter;
      bpPendingRequests.set(id, {
        resolve: (/** @type {string|null} */ svg) => {
          lastCachedWorkerModelKey = modelKey;
          resolve(svg);
        },
        reject: () => {
          lastCachedWorkerModelKey = '';
          resolve(generateBlueprintSvg(opts));
        }
      });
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
    });
  }

  function convertSvgToPngDataUrl(svgString, scale = 2) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
        resolve('data:image/svg+xml;base64,' + (NodeBuffer ? NodeBuffer.from(svgString).toString('base64') : ''));
        return;
      }
      try {
        const width = SVG_WIDTH * scale;
        const height = SVG_HEIGHT * scale;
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
              ctx.fillStyle = '#ffffff';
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

  function convertSvgToPdfDataUrl(svgString, scale = 2) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        const NodeBuffer = /** @type {any} */ (globalThis).Buffer;
        resolve('data:application/pdf;base64,' + (NodeBuffer ? NodeBuffer.from('%PDF-1.4\n').toString('base64') : ''));
        return;
      }
      try {
        const width = SVG_WIDTH * scale;
        const height = SVG_HEIGHT * scale;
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
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, width, height);
              ctx.drawImage(img, 0, 0, width, height);
            }
            URL.revokeObjectURL(url);
            const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.95);
            const pdfBytes = jpegToPdfBytes(jpegDataUrl, 1191, 842);
            const chunkParts = [];
            for (let i = 0; i < pdfBytes.length; i++) chunkParts.push(String.fromCharCode(pdfBytes[i]));
            resolve('data:application/pdf;base64,' + btoa(chunkParts.join('')));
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

  /**
   * Export blueprint as PNG, PDF, or SVG with strict try/finally re-entrancy lock (no 1500ms timer).
   */
  async function downloadBlueprint(format = 'png', filename = null, options = null) {
    if (isExportInProgress) return false;
    isExportInProgress = true;
    try {
      const svgOptions = options && typeof options === 'object'
        ? options
        : { projection: studioState.projection, showHiddenLines: studioState.showHiddenLines };
      const svgData = typeof Worker === 'function'
        ? await generateBlueprintSvgAsync(svgOptions)
        : generateBlueprintSvg(svgOptions);
      if (!svgData) return false;

      const rawBase = _getResolvedModelFileName().replace(/^.*[\\/]/, '').replace(/\.[^/.]+$/, '').trim() || 'CAD_Model';
      const safeBaseName = sanitizeFilename(rawBase, 'CAD_Model');
      const dateStr = new Date().toISOString().slice(0, 10);
      const ext = String(format || 'png').toLowerCase();
      const defaultFilename = `${safeBaseName}_Blueprint_${dateStr}.${ext}`;
      const safeFilename = filename ? sanitizeFilename(filename, defaultFilename) : defaultFilename;

      let payloadDataUrl;
      try {
        if (ext === 'png') payloadDataUrl = await convertSvgToPngDataUrl(svgData, 2);
        else if (ext === 'pdf') payloadDataUrl = await convertSvgToPdfDataUrl(svgData, 2);
        else payloadDataUrl = _encodeSvgDataUrl(svgData);
      } catch (_) {
        payloadDataUrl = _encodeSvgDataUrl(svgData);
      }

      const hostMsg = {
        type: 'SAVE_SNAPSHOT',
        action: 'SAVE_SNAPSHOT',
        data: payloadDataUrl,
        defaultName: safeFilename
      };

      if (typeof deps.postHostMessage === 'function') {
        if (deps.postHostMessage(hostMsg) !== false) {
          return true;
        }
      }

      const win = typeof window !== 'undefined' ? /** @type {any} */ (window) : null;
      if (win && win.chrome && win.chrome.webview && typeof win.chrome.webview.postMessage === 'function') {
        win.chrome.webview.postMessage(hostMsg);
        return true;
      }

      if (typeof document !== 'undefined' && typeof document.createElement === 'function' && document.body) {
        const link = document.createElement('a');
        link.href = payloadDataUrl;
        link.download = safeFilename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }

      _showToast(`Blueprint exported (${safeFilename})`);
      return true;
    } finally {
      isExportInProgress = false;
    }
  }

  function syncStudioControls() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const btnFirst = document.getElementById('btn-bp-proj-first');
    const btnThird = document.getElementById('btn-bp-proj-third');
    const btnDashed = document.getElementById('btn-bp-hlr-dashed');
    const btnClean = document.getElementById('btn-bp-hlr-clean');
    const isThird = studioState.projection === 'third';

    if (btnFirst) { btnFirst.classList.toggle('active', !isThird); btnFirst.setAttribute('aria-pressed', String(!isThird)); }
    if (btnThird) { btnThird.classList.toggle('active', isThird); btnThird.setAttribute('aria-pressed', String(isThird)); }
    if (btnDashed) { btnDashed.classList.toggle('active', studioState.showHiddenLines); btnDashed.setAttribute('aria-pressed', String(studioState.showHiddenLines)); }
    if (btnClean) { btnClean.classList.toggle('active', !studioState.showHiddenLines); btnClean.setAttribute('aria-pressed', String(!studioState.showHiddenLines)); }
  }

  function refreshBlueprintPreview(overrides = null) {
    if (overrides && typeof overrides === 'object') {
      if (overrides.projection === 'first' || overrides.projection === 'third') {
        studioState.projection = overrides.projection;
      }
      if (typeof overrides.showHiddenLines === 'boolean') {
        studioState.showHiddenLines = overrides.showHiddenLines;
      }
    }
    syncStudioControls();

    const opts = {
      projection: studioState.projection,
      showHiddenLines: studioState.showHiddenLines
    };

    if (typeof Worker === 'function' && !bpWorkerFailed) {
      const seq = ++previewSeq;
      const stage = typeof document !== 'undefined' ? document.getElementById('blueprint-preview-stage') : null;
      return generateBlueprintSvgAsync(opts).then((svg) => {
        if (seq === previewSeq && svg && stage) stage.innerHTML = svg;
        return svg;
      });
    }

    const svg = generateBlueprintSvg(opts);
    if (svg && typeof document !== 'undefined') {
      const stage = document.getElementById('blueprint-preview-stage');
      if (stage) stage.innerHTML = svg;
    }
    return svg;
  }

  function openBlueprintPreview() {
    const bodies = _getModelBodies();
    if (!bodies || bodies.length === 0) {
      _showToast('No CAD model loaded to generate blueprint');
      return false;
    }
    if (typeof document === 'undefined') return false;
    const modal = document.getElementById('blueprint-preview-modal');
    if (modal) {
      modal.style.display = 'flex';
      modal.setAttribute('aria-hidden', 'false');
      modal.classList.add('is-open');
    }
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
    if (bpWorker) {
      bpWorker.postMessage({ type: 'CLEAR_CACHE', id: ++bpReqCounter });
    }
  }

  function dispose() {
    closeBlueprintPreview();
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
    clearWorkerCache();
  }));

  return {
    generateSvg: generateBlueprintSvg,
    generateBlueprintSvg,
    generateSvgAsync: generateBlueprintSvgAsync,
    generateBlueprintSvgAsync,
    downloadBlueprint,
    downloadSvg: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('svg', fn, opts),
    downloadPng: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('png', fn, opts),
    downloadPdf: (/** @type {string|null} */ fn, /** @type {any} */ opts) => downloadBlueprint('pdf', fn, opts),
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
