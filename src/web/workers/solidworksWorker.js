/**
 * Web Worker for Non-blocking SolidWorks (.SLDPRT / .SLDASM) Parsing & Mesh Feature Detection (v4.0)
 * Bundled as IIFE by esbuild into `Assets/dist/workers/solidworksWorker.js`.
 */
import { SolidWorksLoader, mergeAnalyticAndPaintedFaces } from '../loaders/solidworksLoader.js';
import { detectFeatures } from '../loaders/meshFeatureDetector.js';

self.onmessage = async function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'PARSE_SOLIDWORKS') return;

  const { buffer, fileName, loadId, tokenId, streamTokenId } = msg;
  const resolvedTokenId = tokenId || streamTokenId || '';

  try {
    const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    const t0 = now();

    const siblingResolver = (typeof fetch === 'function')
      ? async (/** @type {string} */ sibName) => {
          try {
            const idSuffix = resolvedTokenId ? ('&id=' + encodeURIComponent(String(resolvedTokenId))) : '';
            const res = await fetch('https://cad-stream.local/cad-sibling?name=' + encodeURIComponent(sibName) + idSuffix);
            if (!res || !res.ok) return null;
            return await res.arrayBuffer();
          } catch (err) {
            console.warn('[SolidWorksWorker] Sibling fetch failed for "' + sibName + '":', err && err.message ? err.message : err);
            return null;
          }
        }
      : undefined;

    const result = /** @type {any} */ (await SolidWorksLoader.parse(buffer, fileName, siblingResolver));
    result.loadId = loadId;

    /** @type {Set<ArrayBufferLike>} */
    const transferSet = new Set();
    /** @param {any} typedArray */
    const addTransferable = (typedArray) => {
      if (typedArray && typedArray.buffer && typeof typedArray.buffer.byteLength === 'number') {
        transferSet.add(typedArray.buffer);
      }
    };

    if (result && Array.isArray(result.meshes)) {
      for (let i = 0; i < result.meshes.length; i++) {
        const m = result.meshes[i];
        if (m.position && m.position.length > 0) {
          const existingBrepFaces = m.brepFaces;
          const features = detectFeatures(m);
          if (features) {
            m.edgeFeatures = features.edgeFeatures || [];
            m.edgeIndices = features.edgeIndices || null;
            if (existingBrepFaces && existingBrepFaces.length > 0 && existingBrepFaces.some((/** @type {any} */ bf) => bf && bf.color)) {
              // Merge analytic surface classification (plane/cylinder/cone/sphere) with painted brepFaces colors
              m.brepFaces = mergeAnalyticAndPaintedFaces(existingBrepFaces, features.brepFaces || []);
            } else {
              m.brepFaces = features.brepFaces || [];
            }
          }
          m._featuresDetected = true;
        }

        addTransferable(m.position);
        addTransferable(m.normal);
        addTransferable(m.vertexColors);
        addTransferable(m.index);
        addTransferable(m.edgeIndices);

        if (Array.isArray(m.edgeFeatures)) {
          for (let j = 0; j < m.edgeFeatures.length; j++) {
            const ef = m.edgeFeatures[j];
            if (ef) addTransferable(ef.points);
          }
        }

        if (Array.isArray(m.brepFaces)) {
          for (let j = 0; j < m.brepFaces.length; j++) {
            const bf = m.brepFaces[j];
            if (bf) addTransferable(bf.triangles);
          }
        }
      }
    }

    if (result && result.swMetadata === undefined) result.swMetadata = null;
    if (result && result.featureTree === undefined) result.featureTree = null;
    result.elapsedMs = Math.round(now() - t0);

    const transferables = /** @type {Transferable[]} */ (Array.from(transferSet));
    self.postMessage({
      type: 'SOLIDWORKS_PARSE_SUCCESS',
      loadId,
      result
    }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'SOLIDWORKS_PARSE_ERROR',
      loadId,
      message: (err && err.message) ? err.message : String(err)
    });
  }
};
