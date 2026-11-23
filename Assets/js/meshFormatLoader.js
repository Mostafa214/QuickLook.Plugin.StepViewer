/**
 * Unified 3D Mesh Format Loader (v3.0)
 * Normalizes 3MF, OBJ, PLY, GLB, and GLTF assets into the QuickLook CAD
 * tessellation schema (position/normal/vertexColors/index, signed volume,
 * surface area, bbox, accurate edge-count watertightness, unit scaling,
 * mirrored-winding correction, colorSpace tagging, and resource disposal).
 */
(function (rootScope) {
  'use strict';

  var THREEMF_UNIT_TO_MM = {
    micron: 0.001,
    millimeter: 1.0,
    millimetre: 1.0,
    centimeter: 10.0,
    centimetre: 10.0,
    inch: 25.4,
    foot: 304.8,
    meter: 1000.0,
    metre: 1000.0
  };

  function nextPowerOfTwo(v) {
    var p = 1;
    while (p < v && p < 0x40000000) p <<= 1;
    return p;
  }

  function decodeUtf8(buffer) {
    var u8 = (buffer instanceof Uint8Array)
      ? buffer
      : (ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer));
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(u8);
    }
    var out = '';
    for (var i = 0; i < u8.length; i++) out += String.fromCharCode(u8[i]);
    return out;
  }

  /**
   * Inspect a 3MF ZIP archive to extract `<model unit="...">` and return the scale factor to mm.
   */
  function detect3mfUnitScale(buffer) {
    var fflateRef = rootScope.fflate || (typeof fflate !== 'undefined' ? fflate : null);
    if (!fflateRef || typeof fflateRef.unzipSync !== 'function' || !buffer) {
      return { unit: 'millimeter', scaleToMm: 1.0 };
    }
    try {
      var u8 = (buffer instanceof Uint8Array)
        ? buffer
        : (ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer));
      var entries = fflateRef.unzipSync(u8);
      var keys = Object.keys(entries);
      for (var i = 0; i < keys.length; i++) {
        if (/\.model$/i.test(keys[i])) {
          var snippet = decodeUtf8(entries[keys[i]].subarray(0, Math.min(entries[keys[i]].length, 4096)));
          var modelTagMatch = snippet.match(/<(?:\w+:)?model\b[^>]*>/i);
          if (modelTagMatch) {
            var unitMatch = modelTagMatch[0].match(/\bunit\s*=\s*["']([^"']+)["']/i);
            if (unitMatch) {
              var unitName = unitMatch[1].trim().toLowerCase();
              if (Object.prototype.hasOwnProperty.call(THREEMF_UNIT_TO_MM, unitName)) {
                return { unit: unitName, scaleToMm: THREEMF_UNIT_TO_MM[unitName] };
              }
            }
          }
          break;
        }
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MeshFormatLoader] Failed inspecting 3MF unit attribute:', err && err.message ? err.message : err);
      }
    }
    return { unit: 'millimeter', scaleToMm: 1.0 };
  }

  /**
   * Compute surface area, signed volume, AABB, and accurate watertight/manifold status
   * from boundary edge occurrence counts (NOT volumeMm3 > 0).
   */
  function computeGeometryMetrics(geometry) {
    var pos = geometry && geometry.attributes && geometry.attributes.position;
    if (!pos || pos.count < 3) {
      return {
        triangles: 0,
        surfaceAreaMm2: 0,
        areaMm2: 0,
        volumeMm3: 0,
        bbox: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] },
        isWatertight: false,
        isManifold: false,
        boundaryEdges: 0,
        nonManifoldEdges: 0
      };
    }

    var index = geometry.index;
    var triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    var arr = pos.array;
    var idxArr = index ? index.array : null;

    var area = 0;
    var signedVol = 0;
    var minX = Infinity, minY = Infinity, minZ = Infinity;
    var maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    // Flat zero-allocation spatial vertex welder + (u, v) edge table for accurate watertightness
    var maxVerts = triCount * 3;
    var invTol = 10000; // 0.1 micron precision
    var vertTableSize = triCount > 0 ? nextPowerOfTwo(Math.max(1024, maxVerts * 2)) : 0;
    var vertMask = vertTableSize - 1;
    var vertHead = triCount > 0 ? new Int32Array(vertTableSize) : null;
    if (vertHead) vertHead.fill(-1);
    var vertNext = triCount > 0 ? new Int32Array(maxVerts) : null;
    var qxArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var qyArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var qzArr = triCount > 0 ? new Float64Array(maxVerts) : null;
    var nextVertId = 0;

    var edgeTableSize = triCount > 0 ? nextPowerOfTwo(Math.max(1024, triCount * 4)) : 0;
    var edgeMask = edgeTableSize - 1;
    var edgeU = triCount > 0 ? new Int32Array(edgeTableSize) : null;
    if (edgeU) edgeU.fill(-1);
    var edgeV = triCount > 0 ? new Int32Array(edgeTableSize) : null;
    var edgeCounts = triCount > 0 ? new Uint32Array(edgeTableSize) : null;
    var uniqueEdges = 0;

    function getVertId(x, y, z) {
      var qx = Math.round(x * invTol);
      var qy = Math.round(y * invTol);
      var qz = Math.round(z * invTol);
      var hx = (qx | 0) ^ (Math.floor(qx / 4294967296) | 0);
      var hy = (qy | 0) ^ (Math.floor(qy / 4294967296) | 0);
      var hz = (qz | 0) ^ (Math.floor(qz / 4294967296) | 0);
      var h = (Math.imul(hx, 73856093) ^ Math.imul(hy, 19349663) ^ Math.imul(hz, 83492791)) & vertMask;
      var cur = vertHead[h];
      while (cur !== -1) {
        if (qxArr[cur] === qx && qyArr[cur] === qy && qzArr[cur] === qz) {
          return cur;
        }
        cur = vertNext[cur];
      }
      var id = nextVertId++;
      qxArr[id] = qx;
      qyArr[id] = qy;
      qzArr[id] = qz;
      vertNext[id] = vertHead[h];
      vertHead[h] = id;
      return id;
    }

    function addEdge(a, b) {
      if (a === b) return;
      var u = a < b ? a : b;
      var v = a < b ? b : a;
      var slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & edgeMask;
      while (true) {
        var eu = edgeU[slot];
        if (eu === -1) {
          edgeU[slot] = u;
          edgeV[slot] = v;
          edgeCounts[slot] = 1;
          uniqueEdges++;
          return;
        }
        if (eu === u && edgeV[slot] === v) {
          edgeCounts[slot]++;
          return;
        }
        slot = (slot + 1) & edgeMask;
      }
    }

    for (var t = 0; t < triCount; t++) {
      var i0 = (idxArr ? idxArr[t * 3] : t * 3) * 3;
      var i1 = (idxArr ? idxArr[t * 3 + 1] : t * 3 + 1) * 3;
      var i2 = (idxArr ? idxArr[t * 3 + 2] : t * 3 + 2) * 3;

      var x0 = arr[i0], y0 = arr[i0 + 1], z0 = arr[i0 + 2];
      var x1 = arr[i1], y1 = arr[i1 + 1], z1 = arr[i1 + 2];
      var x2 = arr[i2], y2 = arr[i2 + 1], z2 = arr[i2 + 2];

      if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
      if (z0 < minZ) minZ = z0; if (z0 > maxZ) maxZ = z0;
      if (x1 < minX) minX = x1; if (x1 > maxX) maxX = x1;
      if (y1 < minY) minY = y1; if (y1 > maxY) maxY = y1;
      if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
      if (x2 < minX) minX = x2; if (x2 > maxX) maxX = x2;
      if (y2 < minY) minY = y2; if (y2 > maxY) maxY = y2;
      if (z2 < minZ) minZ = z2; if (z2 > maxZ) maxZ = z2;

      var ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
      var vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;

      var cx = uy * vz - uz * vy;
      var cy = uz * vx - ux * vz;
      var cz = ux * vy - uy * vx;

      area += 0.5 * Math.hypot(cx, cy, cz);
      signedVol += (x0 * (y1 * z2 - y2 * z1) +
                    y0 * (z1 * x2 - z2 * x1) +
                    z0 * (x1 * y2 - x2 * y1)) / 6.0;

      var va = getVertId(x0, y0, z0);
      var vb = getVertId(x1, y1, z1);
      var vc = getVertId(x2, y2, z2);
      if (va !== vb && vb !== vc && vc !== va) {
        addEdge(va, vb);
        addEdge(vb, vc);
        addEdge(vc, va);
      }
    }

    if (triCount === 0) {
      minX = minY = minZ = maxX = maxY = maxZ = 0;
    }

    var isWatertight = uniqueEdges > 0;
    var isManifold = uniqueEdges > 0;
    var boundaryEdges = 0;
    var nonManifoldEdges = 0;

    for (var s = 0; s < edgeTableSize; s++) {
      var cnt = edgeCounts[s];
      if (cnt === 0) continue;
      if (cnt !== 2) {
        isWatertight = false;
        if (cnt === 1) boundaryEdges++;
        else if (cnt > 2) {
          isManifold = false;
          nonManifoldEdges++;
        }
      }
    }

    return {
      triangles: triCount,
      surfaceAreaMm2: area,
      areaMm2: area,
      volumeMm3: Math.abs(signedVol),
      bbox: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        size: [maxX - minX, maxY - minY, maxZ - minZ]
      },
      isWatertight: isWatertight,
      isManifold: isManifold,
      boundaryEdges: boundaryEdges,
      nonManifoldEdges: nonManifoldEdges
    };
  }

  /**
   * Flip triangle winding on a cloned BufferGeometry when its world transform has negative determinant.
   */
  function flipGeometryWinding(geom) {
    if (!geom) return;
    if (geom.index && geom.index.array) {
      var idxArr = geom.index.array;
      for (var i = 0; i + 2 < idxArr.length; i += 3) {
        var tmp = idxArr[i + 1];
        idxArr[i + 1] = idxArr[i + 2];
        idxArr[i + 2] = tmp;
      }
      geom.index.needsUpdate = true;
    } else if (geom.attributes && geom.attributes.position) {
      var attrNames = ['position', 'normal', 'color'];
      for (var a = 0; a < attrNames.length; a++) {
        var attr = geom.attributes[attrNames[a]];
        if (!attr || !attr.array) continue;
        var itemSize = attr.itemSize || 3;
        var arr = attr.array;
        var triVerts = Math.floor(attr.count / 3);
        for (var t = 0; t < triVerts; t++) {
          var v1Off = (t * 3 + 1) * itemSize;
          var v2Off = (t * 3 + 2) * itemSize;
          for (var c = 0; c < itemSize; c++) {
            var swap = arr[v1Off + c];
            arr[v1Off + c] = arr[v2Off + c];
            arr[v2Off + c] = swap;
          }
        }
        attr.needsUpdate = true;
      }
    }
  }

  /**
   * Extract normalized RGB Float32Array (count * 3) from `geom.attributes.color` if present.
   */
  function extractVertexColors(geom) {
    var colAttr = geom && geom.attributes && geom.attributes.color;
    if (!colAttr || !colAttr.array || colAttr.count === 0) return null;

    var count = colAttr.count;
    var itemSize = colAttr.itemSize || 3;
    var src = colAttr.array;
    var out = new Float32Array(count * 3);

    var scale = 1.0;
    if (colAttr.normalized) {
      if (src instanceof Uint8Array || src instanceof Uint8ClampedArray) scale = 1.0 / 255.0;
      else if (src instanceof Uint16Array) scale = 1.0 / 65535.0;
    }

    for (var i = 0; i < count; i++) {
      var sIdx = i * itemSize;
      out[i * 3]     = src[sIdx] * scale;
      out[i * 3 + 1] = src[sIdx + 1] * scale;
      out[i * 3 + 2] = src[sIdx + 2] * scale;
    }
    return out;
  }

  function extractMeshColor(mesh) {
    var mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (mat && mat.color && typeof mat.color.r === 'number') {
      return {
        rgb: [mat.color.r, mat.color.g, mat.color.b],
        hasOriginalColor: true
      };
    }
    return {
      rgb: [0.722, 0.753, 0.800],
      hasOriginalColor: false
    };
  }

  function disposeMaterial(mat) {
    if (!mat) return;
    var texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap'];
    for (var i = 0; i < texKeys.length; i++) {
      var tex = mat[texKeys[i]];
      if (tex && typeof tex.dispose === 'function') {
        tex.dispose();
      }
    }
    if (typeof mat.dispose === 'function') {
      mat.dispose();
    }
  }

  function disposeObjectTree(rootObj) {
    if (!rootObj) return;
    var visitedGeoms = new Set();
    var visitedMats = new Set();

    var walk = function (node) {
      if (!node) return;
      if (node.geometry && !visitedGeoms.has(node.geometry)) {
        visitedGeoms.add(node.geometry);
        if (typeof node.geometry.dispose === 'function') {
          node.geometry.dispose();
        }
      }
      if (node.material) {
        var mats = Array.isArray(node.material) ? node.material : [node.material];
        for (var i = 0; i < mats.length; i++) {
          if (mats[i] && !visitedMats.has(mats[i])) {
            visitedMats.add(mats[i]);
            disposeMaterial(mats[i]);
          }
        }
      }
      if (Array.isArray(node.children)) {
        for (var c = 0; c < node.children.length; c++) {
          walk(node.children[c]);
        }
      }
    };

    walk(rootObj);
  }

  function normalizeObjectToMeshes(object3d, unitScale, defaultBaseName, options) {
    var meshes = [];
    if (!object3d) return meshes;

    var colorSpace = (options && options.colorSpace) ? options.colorSpace : 'srgb';

    if (typeof object3d.updateMatrixWorld === 'function') {
      object3d.updateMatrixWorld(true);
    }

    var meshIndex = 0;
    var collect = function (node) {
      if (node && node.isMesh && node.geometry) {
        meshIndex++;
        var geom = node.geometry.clone();
        var isMirrored = false;

        if (node.matrixWorld) {
          if (typeof node.matrixWorld.determinant === 'function') {
            isMirrored = node.matrixWorld.determinant() < 0;
          }
          geom.applyMatrix4(node.matrixWorld);
        }

        if (unitScale !== 1 && typeof geom.scale === 'function') {
          geom.scale(unitScale, unitScale, unitScale);
          if (unitScale < 0) isMirrored = !isMirrored;
        }

        // Flip triangle winding on negative-determinant mirrored transforms BEFORE computing normals/metrics
        if (isMirrored) {
          flipGeometryWinding(geom);
        }

        if (!geom.attributes.normal && typeof geom.computeVertexNormals === 'function') {
          geom.computeVertexNormals();
        }

        var posAttr = geom.attributes.position;
        if (posAttr && posAttr.count >= 3) {
          var normAttr = geom.attributes.normal;
          var idxAttr = geom.index;
          var metrics = computeGeometryMetrics(geom);
          if (metrics.triangles > 0) {
            var posCopy = new Float32Array(posAttr.array);
            var normCopy = normAttr ? new Float32Array(normAttr.array) : null;
            var idxCopy = null;
            if (idxAttr && idxAttr.array) {
              idxCopy = (idxAttr.array instanceof Uint32Array)
                ? new Uint32Array(idxAttr.array)
                : Uint32Array.from(idxAttr.array);
            }
            var vertexColors = extractVertexColors(geom);
            var colorInfo = extractMeshColor(node);
            var id = meshes.length;

            meshes.push({
              id: id,
              name: (node.name && node.name.trim()) ? node.name.trim() : (defaultBaseName + '_' + meshIndex),
              color: colorInfo.rgb,
              hasOriginalColor: Boolean(colorInfo.hasOriginalColor || vertexColors),
              colorSpace: colorSpace,
              vertexColors: vertexColors,
              hasVertexColors: Boolean(vertexColors),
              position: posCopy,
              normal: normCopy,
              index: idxCopy,
              edgeIndices: null,
              edgeFeatures: [],
              brepFaces: [],
              triangles: metrics.triangles,
              surfaceAreaMm2: metrics.surfaceAreaMm2,
              areaMm2: metrics.areaMm2,
              volumeMm3: metrics.volumeMm3,
              bbox: metrics.bbox,
              isWatertight: metrics.isWatertight,
              isManifold: metrics.isManifold,
              topologyStatus: metrics.isWatertight ? 'Watertight' : (metrics.isManifold ? 'Open Shell' : 'Non-Manifold')
            });
          }
        }
        if (typeof geom.dispose === 'function') geom.dispose();
      }

      if (node && Array.isArray(node.children)) {
        for (var i = 0; i < node.children.length; i++) {
          collect(node.children[i]);
        }
      }
    };

    collect(object3d);
    return meshes;
  }

  function parse(format, buffer, fileName) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    var fmt = String(format || '').toUpperCase();
    var baseName = (fileName ? String(fileName).replace(/\.[^.]+$/, '') : fmt) || 'Mesh';
    var colorSpace = (fmt === 'GLB' || fmt === 'GLTF') ? 'linear' : 'srgb';

    return new Promise(function (resolve, reject) {
      try {
        var THREE_REF = rootScope.THREE || (typeof THREE !== 'undefined' ? THREE : null);
        if (!THREE_REF) {
          throw new Error('Three.js runtime is not loaded');
        }

        var finalize = function (rootObj, unitScale, sourceUnit) {
          var meshes = normalizeObjectToMeshes(rootObj, unitScale, baseName, { colorSpace: colorSpace });
          disposeObjectTree(rootObj);

          var totalTriangles = 0;
          var totalArea = 0;
          var totalVol = 0;
          var allWatertight = meshes.length > 0;
          var allManifold = true;

          for (var i = 0; i < meshes.length; i++) {
            totalTriangles += meshes[i].triangles;
            totalArea += meshes[i].areaMm2;
            totalVol += meshes[i].volumeMm3;
            if (!meshes[i].isWatertight) allWatertight = false;
            if (!meshes[i].isManifold) allManifold = false;
          }

          var elapsedMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0);
          resolve({
            format: fmt,
            fileName: fileName || (baseName + '.' + fmt.toLowerCase()),
            bufferSize: buffer ? buffer.byteLength : 0,
            elapsedMs: elapsedMs,
            meshCount: meshes.length,
            isMultiBody: meshes.length > 1,
            colorSpace: colorSpace,
            sourceUnit: sourceUnit || 'millimeter',
            totalTriangles: totalTriangles,
            surfaceAreaMm2: totalArea,
            areaMm2: totalArea,
            volumeMm3: totalVol,
            isWatertight: allWatertight,
            isManifold: allManifold,
            topologyStatus: allWatertight ? 'Watertight' : (allManifold ? 'Open Shell' : 'Non-Manifold'),
            meshes: meshes
          });
        };

        if (fmt === '3MF') {
          if (typeof THREE_REF.ThreeMFLoader !== 'function') {
            throw new Error('ThreeMFLoader is not loaded');
          }
          var unitInfo = detect3mfUnitScale(buffer);
          var loader3mf = new THREE_REF.ThreeMFLoader();
          var group3mf = loader3mf.parse(buffer);
          finalize(group3mf, unitInfo.scaleToMm, unitInfo.unit);
          return;
        }

        if (fmt === 'OBJ') {
          if (typeof THREE_REF.OBJLoader !== 'function') {
            throw new Error('OBJLoader is not loaded');
          }
          var loaderObj = new THREE_REF.OBJLoader();
          var textObj = decodeUtf8(buffer);
          var groupObj = loaderObj.parse(textObj);
          finalize(groupObj, 1, 'millimeter');
          return;
        }

        if (fmt === 'PLY') {
          if (typeof THREE_REF.PLYLoader !== 'function') {
            throw new Error('PLYLoader is not loaded');
          }
          var loaderPly = new THREE_REF.PLYLoader();
          var geometryPly = loaderPly.parse(buffer);
          if (geometryPly && !geometryPly.attributes.normal) {
            geometryPly.computeVertexNormals();
          }
          var hasVertexColor = Boolean(geometryPly && geometryPly.attributes && geometryPly.attributes.color);
          var matPly = new THREE_REF.MeshStandardMaterial({
            color: 0xb8c2cc,
            vertexColors: hasVertexColor
          });
          var meshPly = new THREE_REF.Mesh(geometryPly, matPly);
          meshPly.name = baseName;
          finalize(meshPly, 1, 'millimeter');
          return;
        }

        if (fmt === 'GLB' || fmt === 'GLTF') {
          if (typeof THREE_REF.GLTFLoader !== 'function') {
            throw new Error('GLTFLoader is not loaded');
          }
          var loaderGltf = new THREE_REF.GLTFLoader();
          var inputGltf = (fmt === 'GLTF') ? decodeUtf8(buffer) : buffer;
          loaderGltf.parse(
            inputGltf,
            '',
            function (gltf) {
              // glTF 2.0 specification units are metres; convert to millimetres for CAD consistency
              var sceneRoot = (gltf && gltf.scene) ? gltf.scene : (gltf && gltf.scenes && gltf.scenes[0]) || null;
              finalize(sceneRoot, 1000, 'meter');
            },
            function (err) {
              reject(err instanceof Error ? err : new Error(String((err && err.message) || err || 'glTF parse error')));
            }
          );
          return;
        }

        throw new Error('Unsupported mesh format: ' + fmt);
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  var api = {
    parse: parse,
    normalizeObjectToMeshes: normalizeObjectToMeshes,
    computeGeometryMetrics: computeGeometryMetrics,
    detect3mfUnitScale: detect3mfUnitScale,
    flipGeometryWinding: flipGeometryWinding,
    THREEMF_UNIT_TO_MM: THREEMF_UNIT_TO_MM
  };

  rootScope.MeshFormatLoader = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : (typeof self !== 'undefined' ? self : globalThis));
