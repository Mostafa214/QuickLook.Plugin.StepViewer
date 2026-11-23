// Web Worker for Non-blocking STL Parsing & Mesh Feature Detection
/* global importScripts, StlLoader, MeshFeatureDetector */

importScripts('js/stlLoader.js', 'js/meshFeatureDetector.js');

self.onmessage = function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'PARSE_STL') return;

  const { buffer, fileName, loadId } = msg;

  try {
    const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    const t0 = now();

    const hasDetector = typeof MeshFeatureDetector !== 'undefined' && typeof MeshFeatureDetector.detectFeatures === 'function';
    const detectorReturnsTopology = Boolean(hasDetector && MeshFeatureDetector.returnsTopology);

    // Avoid duplicate vertex-welding pass:
    // - If MeshFeatureDetector emits topology directly, skip StlLoader's topology pass.
    // - Otherwise request welded topology once from StlLoader and pass it to MeshFeatureDetector.
    const result = StlLoader.parse(buffer, fileName, {
      skipTopology: detectorReturnsTopology,
      includeWelded: hasDetector && !detectorReturnsTopology
    });
    result.loadId = loadId;

    const transferSet = new Set();
    const addTransferable = (typedArray) => {
      if (typedArray && typedArray.buffer && typeof typedArray.buffer.byteLength === 'number') {
        transferSet.add(typedArray.buffer);
      }
    };

    if (result && Array.isArray(result.meshes)) {
      let allWatertight = result.meshes.length > 0;
      let allManifold = true;

      for (let i = 0; i < result.meshes.length; i++) {
        const m = result.meshes[i];
        const weldedTopo = m._weldedTopology || null;
        if (hasDetector) {
          const features = (weldedTopo && typeof MeshFeatureDetector.detectFeaturesFromWelded === 'function')
            ? MeshFeatureDetector.detectFeaturesFromWelded(m, weldedTopo)
            : MeshFeatureDetector.detectFeatures(m, weldedTopo);
          if (features) {
            m.edgeFeatures = features.edgeFeatures || [];
            m.brepFaces = features.brepFaces || [];
            m.edgeIndices = features.edgeIndices || null;
            if (features.topology && typeof features.topology.isWatertight === 'boolean') {
              m.isWatertight = features.topology.isWatertight;
              m.isManifold = Boolean(features.topology.isManifold);
            }
          }
          m._featuresDetected = true;
        }
        // Remove transient welded topology cache prior to structured clone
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

      if (detectorReturnsTopology) {
        result.isWatertight = allWatertight;
        result.isManifold = allManifold;
      }
    }

    result.elapsedMs = Math.round(now() - t0);

    const transferables = Array.from(transferSet);
    self.postMessage({
      type: 'STL_PARSE_SUCCESS',
      loadId: loadId,
      result: result
    }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'STL_PARSE_ERROR',
      loadId: loadId,
      message: (err && err.message) ? err.message : String(err)
    });
  }
};
