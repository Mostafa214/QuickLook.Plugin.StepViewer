/**
 * 3D Model Format Conversion Exporter (Phase 4 / v3.0)
 * Exports the active Three.js CAD group to Binary STL (.stl), Wavefront OBJ (.obj),
 * or Binary glTF 2.0 (.glb) and dispatches over WebView2 IPC (or browser download).
 */
(function (rootScope) {
  'use strict';

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes).toString('base64');
    }
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return btoa(chunks.join(''));
  }

  function encodeUtf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(text);
    }
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(text, 'utf8');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const binStr = unescape(encodeURIComponent(text));
    const out = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) out[i] = binStr.charCodeAt(i);
    return out;
  }

  /**
   * Flips triangle winding (swaps vertex 1 and 2 of each triangle) when a mesh
   * has a mirrored transform (matrixWorld.determinant() < 0) so outward faces
   * stay CCW and never export inside-out.
   */
  function flipGeometryWinding(geom) {
    if (!geom) return;
    if (geom.index && geom.index.array) {
      const arr = geom.index.array;
      for (let i = 0; i + 2 < arr.length; i += 3) {
        const tmp = arr[i + 1];
        arr[i + 1] = arr[i + 2];
        arr[i + 2] = tmp;
      }
      geom.index.needsUpdate = true;
      return;
    }

    const attrs = geom.attributes;
    if (!attrs) return;
    const attrNames = Object.keys(attrs);
    for (let a = 0; a < attrNames.length; a++) {
      const attr = attrs[attrNames[a]];
      if (!attr || !attr.array || !attr.itemSize) continue;
      const arr = attr.array;
      const itemSize = attr.itemSize;
      const triVerts = Math.floor(attr.count / 3) * 3;
      for (let v = 0; v < triVerts; v += 3) {
        const i1 = (v + 1) * itemSize;
        const i2 = (v + 2) * itemSize;
        for (let k = 0; k < itemSize; k++) {
          const tmp = arr[i1 + k];
          arr[i1 + k] = arr[i2 + k];
          arr[i2 + k] = tmp;
        }
      }
      attr.needsUpdate = true;
    }
  }

  function buildExportGroup(sourceGroup, THREE_REF) {
    const exportGroup = new THREE_REF.Group();
    exportGroup.name = (sourceGroup && sourceGroup.name) || 'CAD_Model';
    if (!sourceGroup) return exportGroup;

    if (typeof sourceGroup.updateMatrixWorld === 'function') {
      sourceGroup.updateMatrixWorld(true);
    }

    const traverseMeshes = (node) => {
      // Skip entire subtree when any ancestor or node has visible === false
      if (!node || node.visible === false) return;

      if (node.isMesh && node.geometry) {
        const geom = node.geometry.clone();
        if (node.matrixWorld) {
          geom.applyMatrix4(node.matrixWorld);
          if (typeof node.matrixWorld.determinant === 'function' && node.matrixWorld.determinant() < 0) {
            flipGeometryWinding(geom);
          }
        }
        const cloneMesh = new THREE_REF.Mesh(geom, node.material);
        cloneMesh.name = node.name || 'Body';
        exportGroup.add(cloneMesh);
      }
      if (Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
          traverseMeshes(node.children[i]);
        }
      }
    };

    traverseMeshes(sourceGroup);
    return exportGroup;
  }

  function disposeExportGroup(exportGroup) {
    if (!exportGroup || !Array.isArray(exportGroup.children)) return;
    for (let i = 0; i < exportGroup.children.length; i++) {
      const child = exportGroup.children[i];
      if (child && child.geometry && typeof child.geometry.dispose === 'function') {
        child.geometry.dispose();
      }
    }
  }

  function serializeModel(format, sourceGroup) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const THREE_REF = rootScope.THREE || (typeof THREE !== 'undefined' ? THREE : null);
    if (!THREE_REF) {
      return Promise.reject(new Error('Three.js runtime is not loaded'));
    }

    const exportGroup = buildExportGroup(sourceGroup, THREE_REF);
    if (exportGroup.children.length === 0) {
      return Promise.reject(new Error('No visible 3D mesh geometry to export'));
    }

    return new Promise((resolve, reject) => {
      try {
        if (fmt === 'stl') {
          if (typeof THREE_REF.STLExporter !== 'function') {
            throw new Error('STLExporter is not loaded');
          }
          const exporter = new THREE_REF.STLExporter();
          const result = exporter.parse(exportGroup, { binary: true });
          const buffer = (result instanceof DataView)
            ? result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength)
            : (result instanceof ArrayBuffer ? result : encodeUtf8Bytes(String(result)).buffer);
          disposeExportGroup(exportGroup);
          resolve({
            format: 'stl',
            mimeType: 'model/stl',
            base64: arrayBufferToBase64(buffer),
            byteLength: buffer.byteLength
          });
          return;
        }

        if (fmt === 'obj') {
          if (typeof THREE_REF.OBJExporter !== 'function') {
            throw new Error('OBJExporter is not loaded');
          }
          const exporter = new THREE_REF.OBJExporter();
          const text = exporter.parse(exportGroup);
          disposeExportGroup(exportGroup);
          const utf8Bytes = encodeUtf8Bytes(text);
          const exactBuffer = utf8Bytes.buffer.slice(utf8Bytes.byteOffset, utf8Bytes.byteOffset + utf8Bytes.byteLength);
          resolve({
            format: 'obj',
            mimeType: 'text/plain',
            base64: arrayBufferToBase64(exactBuffer),
            byteLength: utf8Bytes.byteLength
          });
          return;
        }

        if (fmt === 'glb') {
          if (typeof THREE_REF.GLTFExporter !== 'function') {
            throw new Error('GLTFExporter is not loaded');
          }
          const exporter = new THREE_REF.GLTFExporter();
          // Scale mm -> metres on glTF export for Khronos glTF 2.0 compliance
          exportGroup.scale.set(0.001, 0.001, 0.001);
          exportGroup.updateMatrixWorld(true);

          const onDone = (gltfBuffer) => {
            disposeExportGroup(exportGroup);
            const isAb = (gltfBuffer instanceof ArrayBuffer) ||
              (Object.prototype.toString.call(gltfBuffer) === '[object ArrayBuffer]');
            if (!isAb) {
              reject(new Error('GLTFExporter did not return a binary ArrayBuffer'));
              return;
            }
            resolve({
              format: 'glb',
              mimeType: 'model/gltf-binary',
              base64: arrayBufferToBase64(gltfBuffer),
              byteLength: gltfBuffer.byteLength
            });
          };

          const onError = (err) => {
            disposeExportGroup(exportGroup);
            reject(err instanceof Error ? err : new Error(String(err || 'GLTFExporter failed')));
          };

          const revision = THREE_REF.REVISION ? parseInt(String(THREE_REF.REVISION), 10) : 0;
          const usesModernSignature = (typeof exporter.parse === 'function' && exporter.parse.length >= 4) ||
            (Number.isFinite(revision) && revision >= 138);

          if (usesModernSignature) {
            exporter.parse(exportGroup, onDone, onError, { binary: true });
          } else {
            exporter.parse(exportGroup, onDone, { binary: true });
          }
          return;
        }

        disposeExportGroup(exportGroup);
        reject(new Error(`Unsupported export format: ${fmt}`));
      } catch (err) {
        disposeExportGroup(exportGroup);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async function exportCurrentModel(format, baseName, sourceGroup) {
    const fmt = String(format || 'stl').trim().toLowerCase();
    const cleanBase = (baseName ? String(baseName).replace(/\.[^.]+$/, '') : 'CAD_Model') || 'CAD_Model';
    const defaultName = `${cleanBase}.${fmt}`;

    const serialized = await serializeModel(fmt, sourceGroup);
    if (rootScope.chrome && rootScope.chrome.webview && typeof rootScope.chrome.webview.postMessage === 'function') {
      rootScope.chrome.webview.postMessage({
        type: 'EXPORT_MODEL',
        action: 'EXPORT_MODEL',
        format: serialized.format,
        data: `data:${serialized.mimeType};base64,${serialized.base64}`,
        defaultName: defaultName
      });
      return serialized;
    }

    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
      const binStr = atob(serialized.base64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const blob = new Blob([bytes], { type: serialized.mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    return serialized;
  }

  const api = {
    serializeModel: serializeModel,
    exportCurrentModel: exportCurrentModel,
    flipGeometryWinding: flipGeometryWinding
  };

  rootScope.ModelExportEngine = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
