/**
 * Web Worker for Non-blocking STL Parsing & Single-Pass Mesh Feature Detection (v4.0)
 * Bundled as IIFE by esbuild into `Assets/dist/workers/stlWorker.js`.
 */
import { StlLoader } from '../loaders/stlLoader.js';
import { detectFeatures } from '../loaders/meshFeatureDetector.js';

self.onmessage = function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'PARSE_STL') return;

  const { buffer, fileName, loadId } = msg;

  try {
    const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    const t0 = now();

    // Single-pass welded topology: StlLoader welds once via meshTopology.js and shares it with detectFeatures
    const result = StlLoader.parse(buffer, fileName, {
      skipTopology: false,
      includeWelded: true
    });
    result.loadId = loadId;

    /** @type {Set<ArrayBufferLike>} */
    const transferSet = new Set();
    /** @param {any} typedArray */
    const addTransferable = (typedArray) => {
      const buf = typedArray && typedArray.buffer;
      if (
        buf &&
        typeof buf.byteLength === 'number' &&
        Object.prototype.toString.call(buf) === '[object ArrayBuffer]'
      ) {
        transferSet.add(buf);
      }
    };

    if (result && Array.isArray(result.meshes)) {
      let allWatertight = result.meshes.length > 0;
      let allManifold = true;

      for (let i = 0; i < result.meshes.length; i++) {
        const m = result.meshes[i];
        const weldedTopo = m._weldedTopology || null;
        const features = detectFeatures(m, weldedTopo);
        if (features) {
          m.edgeFeatures = features.edgeFeatures || [];
          m.brepFaces = features.brepFaces || [];
          m.edgeIndices = features.edgeIndices || null;
          if (features.topology && typeof features.topology.isWatertight === 'boolean') {
            m.isWatertight = features.topology.isWatertight;
            m.isManifold = Boolean(features.topology.isManifold);
            m.topologyStatus = m.isWatertight ? 'Watertight' : (m.isManifold ? 'Open Shell' : 'Non-Manifold');
          }
        }
        m._featuresDetected = true;

        if (m._weldedTopology) {
          delete m._weldedTopology;
        }

        if (!m.isWatertight) allWatertight = false;
        if (!m.isManifold) allManifold = false;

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

      result.isWatertight = allWatertight;
      result.isManifold = allManifold;
      result.topologyStatus = allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold');
    }

    result.elapsedMs = Math.round(now() - t0);

    const transferables = /** @type {Transferable[]} */ (Array.from(transferSet));
    self.postMessage({
      type: 'STL_PARSE_SUCCESS',
      loadId,
      result
    }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'STL_PARSE_ERROR',
      loadId,
      message: (err && err.message) ? err.message : String(err)
    });
  }
};
