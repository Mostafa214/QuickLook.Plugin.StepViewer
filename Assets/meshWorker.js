// Web Worker for Non-blocking 3MF / OBJ / PLY / GLB / GLTF Parsing & Mesh Feature Detection
/* global importScripts, MeshFormatLoader, MeshFeatureDetector */

// Ensure browser-like globals expected by Three.js loaders exist inside WorkerGlobalScope
if (typeof self.window === 'undefined') {
  self.window = self;
}

if (typeof self.document === 'undefined') {
  self.document = {
    createElementNS: function () { return {}; },
    createElement: function () {
      return {
        getContext: function () { return null; }
      };
    }
  };
}

// Lightweight XML DOMParser polyfill for ThreeMFLoader inside Web Workers
if (typeof self.DOMParser === 'undefined') {
  self.DOMParser = function WorkerDOMParser() {};
  self.DOMParser.prototype.parseFromString = function (xmlStr) {
    function decodeEntities(str) {
      return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
        if (e === 'amp') return '&';
        if (e === 'lt') return '<';
        if (e === 'gt') return '>';
        if (e === 'quot') return '"';
        if (e === 'apos') return "'";
        if (e.charAt(0) === '#') {
          var code = e.charAt(1) === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
          return isFinite(code) ? String.fromCharCode(code) : m;
        }
        return m;
      });
    }

    function createNode(tag, attrList, attrMap) {
      var localName = tag.indexOf(':') >= 0 ? tag.split(':').pop() : tag;
      var node = {
        tagName: tag,
        nodeName: tag,
        localName: localName,
        nodeType: 1,
        attributes: attrList,
        _attrMap: attrMap,
        childNodes: [],
        children: [],
        textContent: '',
        getAttribute: function (k) {
          return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null;
        },
        querySelectorAll: function (selector) {
          var parts = String(selector || '').trim().split(/\s+/);
          var out = [];
          function matchesTag(el, pat) {
            return el.tagName === pat || el.localName === pat || el.tagName.toLowerCase() === pat.toLowerCase();
          }
          function walk(cur, depthIdx) {
            for (var c = 0; c < cur.children.length; c++) {
              var ch = cur.children[c];
              if (matchesTag(ch, parts[depthIdx])) {
                if (depthIdx === parts.length - 1) out.push(ch);
                else walk(ch, depthIdx + 1);
              } else {
                walk(ch, depthIdx);
              }
            }
          }
          walk(node, 0);
          return out;
        },
        querySelector: function (selector) {
          return node.querySelectorAll(selector)[0] || null;
        },
        getElementsByTagName: function (tagName) {
          return node.querySelectorAll(tagName);
        }
      };
      return node;
    }

    var text = String(xmlStr || '');
    var root = createNode('#root', [], {});
    var stack = [root];
    var len = text.length;
    var i = 0;

    while (i < len) {
      var lt = text.indexOf('<', i);
      if (lt < 0) {
        if (stack.length > 1) {
          stack[stack.length - 1].textContent += decodeEntities(text.slice(i));
        }
        break;
      }
      if (lt > i && stack.length > 1) {
        stack[stack.length - 1].textContent += decodeEntities(text.slice(i, lt));
      }
      i = lt;

      if (text.startsWith('<!--', i)) {
        var cEnd = text.indexOf('-->', i + 4);
        if (cEnd < 0) break;
        i = cEnd + 3;
        continue;
      }
      if (text.startsWith('<![CDATA[', i)) {
        var cdEnd = text.indexOf(']]>', i + 9);
        if (cdEnd < 0) break;
        if (stack.length > 1) stack[stack.length - 1].textContent += text.slice(i + 9, cdEnd);
        i = cdEnd + 3;
        continue;
      }
      if (text.startsWith('<?', i)) {
        var piEnd = text.indexOf('?>', i + 2);
        if (piEnd < 0) break;
        i = piEnd + 2;
        continue;
      }
      if (text.startsWith('<!', i)) {
        var dEnd = text.indexOf('>', i + 2);
        if (dEnd < 0) break;
        i = dEnd + 1;
        continue;
      }
      if (text.charAt(i + 1) === '/') {
        var closeEnd = text.indexOf('>', i + 2);
        if (closeEnd < 0) break;
        if (stack.length > 1) stack.pop();
        i = closeEnd + 1;
        continue;
      }

      var p = i + 1;
      while (p < len && text.charCodeAt(p) <= 32) p++;
      var nameStart = p;
      while (p < len) {
        var ch = text.charAt(p);
        if (ch === '>' || ch === '/' || text.charCodeAt(p) <= 32) break;
        p++;
      }
      var tag = text.slice(nameStart, p);
      if (!tag) {
        i++;
        continue;
      }

      var attrList = [];
      var attrMap = {};
      var selfClosing = false;

      while (p < len) {
        while (p < len && text.charCodeAt(p) <= 32) p++;
        if (p >= len) break;
        var cur = text.charAt(p);
        if (cur === '>') {
          p++;
          break;
        }
        if (cur === '/' && text.charAt(p + 1) === '>') {
          selfClosing = true;
          p += 2;
          break;
        }
        var aStart = p;
        while (p < len) {
          var ac = text.charAt(p);
          if (ac === '=' || ac === '>' || ac === '/' || text.charCodeAt(p) <= 32) break;
          p++;
        }
        var aName = text.slice(aStart, p);
        while (p < len && text.charCodeAt(p) <= 32) p++;
        if (text.charAt(p) !== '=') continue;
        p++;
        while (p < len && text.charCodeAt(p) <= 32) p++;
        var q = text.charAt(p);
        var aVal = '';
        if (q === '"' || q === "'") {
          p++;
          var qEnd = text.indexOf(q, p);
          if (qEnd < 0) {
            aVal = text.slice(p);
            p = len;
          } else {
            aVal = text.slice(p, qEnd);
            p = qEnd + 1;
          }
        } else {
          var vStart = p;
          while (p < len && text.charCodeAt(p) > 32 && text.charAt(p) !== '>') p++;
          aVal = text.slice(vStart, p);
        }
        var decoded = decodeEntities(aVal);
        attrMap[aName] = decoded;
        attrList.push({ name: aName, value: decoded });
      }

      i = p;
      var el = createNode(tag, attrList, attrMap);
      var parent = stack[stack.length - 1];
      parent.children.push(el);
      parent.childNodes.push(el);
      if (!selfClosing) {
        stack.push(el);
      }
    }

    var docEl = root.children[0] || root;
    return {
      documentElement: docEl,
      querySelectorAll: function (sel) {
        var out = [];
        var parts = String(sel || '').trim().split(/\s+/);
        function matchesTag(el, pat) {
          return el.tagName === pat || el.localName === pat || el.tagName.toLowerCase() === pat.toLowerCase();
        }
        function walk(n, depthIdx) {
          if (matchesTag(n, parts[depthIdx])) {
            if (depthIdx === parts.length - 1) out.push(n);
            else {
              for (var c = 0; c < n.children.length; c++) walk(n.children[c], depthIdx + 1);
            }
            return;
          }
          for (var i2 = 0; i2 < n.children.length; i2++) walk(n.children[i2], depthIdx);
        }
        walk(docEl, 0);
        return out;
      },
      querySelector: function (sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getElementsByTagName: function (tagName) {
        return this.querySelectorAll(tagName);
      }
    };
  };
}

importScripts(
  'three.min.js',
  'js/vendor/fflate.min.js',
  'js/vendor/3MFLoader.js',
  'js/vendor/OBJLoader.js',
  'js/vendor/MTLLoader.js',
  'js/vendor/PLYLoader.js',
  'js/vendor/GLTFLoader.js',
  'js/meshFormatLoader.js',
  'js/meshFeatureDetector.js'
);

self.onmessage = async function (e) {
  const msg = e.data;
  if (!msg || msg.type !== 'PARSE_MESH') return;

  const { format, buffer, fileName, loadId } = msg;

  try {
    const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    const t0 = now();

    const result = await MeshFormatLoader.parse(format, buffer, fileName);
    result.loadId = loadId;

    const transferSet = new Set();
    const addTransferable = (typedArray) => {
      if (typedArray && typedArray.buffer && typeof typedArray.buffer.byteLength === 'number') {
        transferSet.add(typedArray.buffer);
      }
    };

    if (result && Array.isArray(result.meshes)) {
      const hasDetector = typeof MeshFeatureDetector !== 'undefined' && typeof MeshFeatureDetector.detectFeatures === 'function';
      for (let i = 0; i < result.meshes.length; i++) {
        const m = result.meshes[i];
        if (hasDetector && m.position && m.position.length > 0) {
          const features = MeshFeatureDetector.detectFeatures(m);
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

    const transferables = Array.from(transferSet);
    self.postMessage({
      type: 'MESH_PARSE_SUCCESS',
      loadId: loadId,
      result: result
    }, transferables);
  } catch (err) {
    self.postMessage({
      type: 'MESH_PARSE_ERROR',
      loadId: loadId,
      message: (err && err.message) ? err.message : String(err)
    });
  }
};
