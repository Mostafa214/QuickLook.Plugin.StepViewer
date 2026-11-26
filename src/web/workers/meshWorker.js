/**
 * Web Worker for Non-blocking 3MF / OBJ / PLY / GLB / GLTF Parsing & Mesh Feature Detection (v4.0)
 * Bundled as IIFE by esbuild into `Assets/dist/workers/meshWorker.js`.
 *
 * Uses `../core/xmlParser.js` for the lightweight Worker `DOMParser` polyfill (zero duplicate XML parser).
 */
import { parseXml } from '../core/xmlParser.js';
import { MeshFormatLoader } from '../loaders/meshFormatLoader.js';
import { detectFeatures } from '../loaders/meshFeatureDetector.js';

const g = /** @type {any} */ (typeof self !== 'undefined' ? self : globalThis);

if (typeof g.window === 'undefined') {
  g.window = g;
}

if (typeof g.document === 'undefined') {
  g.document = {
    createElementNS() { return {}; },
    createElement() {
      return { getContext() { return null; } };
    }
  };
}

/**
 * Adapt an `xmlParser.js` XmlNode tree into the DOM subset expected by Three.js `ThreeMFLoader`.
 * @param {any} xmlNode
 */
function wrapXmlNode(xmlNode) {
  const tag = xmlNode.name || '';
  const localName = tag.indexOf(':') >= 0 ? tag.split(':').pop() : tag;
  const attrMap = xmlNode.attrs || {};
  const attrList = Object.keys(attrMap).map((k) => ({ name: k, value: attrMap[k] }));
  const childEls = (xmlNode.children || []).map(wrapXmlNode);

  /** @param {any} el @param {string} pat */
  function matchesTag(el, pat) {
    return el.tagName === pat || el.localName === pat || el.tagName.toLowerCase() === pat.toLowerCase();
  }

  /** @type {any} */
  const el = {
    tagName: tag,
    nodeName: tag,
    localName,
    nodeType: 1,
    attributes: attrList,
    _attrMap: attrMap,
    childNodes: childEls,
    children: childEls,
    textContent: xmlNode.text || '',
    getAttribute(/** @type {string} */ k) {
      return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null;
    },
    querySelectorAll(/** @type {string} */ selector) {
      const parts = String(selector || '').trim().split(/\s+/);
      /** @type {any[]} */
      const out = [];
      /** @param {any} cur @param {number} depthIdx */
      function walk(cur, depthIdx) {
        for (let c = 0; c < cur.children.length; c++) {
          const ch = cur.children[c];
          if (matchesTag(ch, parts[depthIdx])) {
            if (depthIdx === parts.length - 1) out.push(ch);
            else walk(ch, depthIdx + 1);
          } else {
            walk(ch, depthIdx);
          }
        }
      }
      walk(el, 0);
      return out;
    },
    querySelector(/** @type {string} */ selector) {
      return el.querySelectorAll(selector)[0] || null;
    },
    getElementsByTagName(/** @type {string} */ tagName) {
      return el.querySelectorAll(tagName);
    },
    getElementsByTagNameNS(/** @type {string} */ _ns, /** @type {string} */ tagName) {
      return el.querySelectorAll(tagName);
    }
  };
  return el;
}

if (typeof g.DOMParser === 'undefined') {
  g.DOMParser = function WorkerDOMParser() {};
  g.DOMParser.prototype.parseFromString = function (/** @type {string} */ xmlStr) {
    const doc = parseXml(xmlStr);
    const rootXml = (doc && doc.children && doc.children[0]) || doc;
    const docEl = wrapXmlNode(rootXml);
    return {
      documentElement: docEl,
      querySelectorAll(/** @type {string} */ sel) {
        const parts = String(sel || '').trim().split(/\s+/);
        /** @type {any[]} */
        const out = [];
        /** @param {any} el @param {string} pat */
        function matchesTag(el, pat) {
          return el.tagName === pat || el.localName === pat || el.tagName.toLowerCase() === pat.toLowerCase();
        }
        /** @param {any} n @param {number} depthIdx */
        function walk(n, depthIdx) {
          if (matchesTag(n, parts[depthIdx])) {
            if (depthIdx === parts.length - 1) out.push(n);
            else {
              for (let c = 0; c < n.children.length; c++) walk(n.children[c], depthIdx + 1);
            }
            return;
          }
          for (let i = 0; i < n.children.length; i++) walk(n.children[i], depthIdx);
        }
        walk(docEl, 0);
        return out;
      },
      querySelector(/** @type {string} */ sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getElementsByTagName(/** @type {string} */ tagName) {
        return this.querySelectorAll(tagName);
      },
      getElementsByTagNameNS(/** @type {string} */ _ns, /** @type {string} */ tagName) {
        return this.querySelectorAll(tagName);
      }
    };
  };
}

self.onmessage = async function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'PARSE_MESH') return;

  const { format, buffer, fileName, loadId, tokenId, streamTokenId } = msg;
  const resolvedTokenId = tokenId || streamTokenId || '';

  try {
    const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    const t0 = now();

    const idSuffix = resolvedTokenId ? ('&id=' + encodeURIComponent(String(resolvedTokenId))) : '';
    const siblingUrlBuilder = (/** @type {string} */ sibName) =>
      'https://cad-stream.local/cad-sibling?name=' + encodeURIComponent(sibName) + idSuffix;

    const siblingResolver = (typeof fetch === 'function')
      ? async (/** @type {string} */ sibName) => {
          try {
            const res = await fetch(siblingUrlBuilder(sibName));
            if (!res || !res.ok) return null;
            return await res.arrayBuffer();
          } catch (err) {
            console.warn('[MeshWorker] Sibling fetch failed for "' + sibName + '":', err && err.message ? err.message : err);
            return null;
          }
        }
      : undefined;

    const result = /** @type {any} */ (await MeshFormatLoader.parse(format, buffer, fileName, {
      siblingResolver,
      siblingUrlBuilder
    }));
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
          const features = detectFeatures(m);
          if (features) {
            m.edgeFeatures = features.edgeFeatures || [];
            m.brepFaces = features.brepFaces || [];
            m.edgeIndices = features.edgeIndices || null;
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

    result.elapsedMs = Math.round(now() - t0);

    const transferables = /** @type {Transferable[]} */ (Array.from(transferSet));
    self.postMessage({
      type: 'MESH_PARSE_SUCCESS',
      loadId,
      result
    }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'MESH_PARSE_ERROR',
      loadId,
      message: (err && err.message) ? err.message : String(err)
    });
  }
};
