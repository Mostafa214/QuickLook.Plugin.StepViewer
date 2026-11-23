/**
 * Smart CAD Measure, Hole Pitch & Pro Inspection Engine (v3.0.0)
 * - Clean IIFE module scope (zero leaked top-level globals, no unrelated toolbar code)
 * - World-matrix-aware snapping (Exploded View & transformed assemblies)
 * - Section-plane-aware raycasting, snapping & occlusion tests
 * - Connected-component BFS coplanar area (click-only, zero hover CPU storm)
 * - Reusable rubberband geometry & shared pin sphere geometry (zero GC churn)
 * - Live CadStore unit refresh on pinned dimensions & bounding envelope
 * - Pro inspection tools: 3-Point Angle, 3-Point Partial Arc / Fillet Radius, 3D Bounding Envelope
 */
(function (rootScope) {
  'use strict';

  // =========================================================================
  // Internal Module State (Zero Leaked Top-Level Globals)
  // =========================================================================
  let pinnedMeasurements = [];
  let pinCounter = 0;
  let pinnedMeasureGroup = null;
  let lastActiveMeasurement = null;

  let isWallThicknessMode = false;
  let isClearanceMode = false;
  let isThreePointAngleMode = false;
  let isArcRadiusMode = false;
  let isBoundingEnvelopeActive = false;

  let clearanceSelectedMeshes = [];
  let threePointBuffer = [];
  let arcPointBuffer = [];
  let boundingEnvelopeGroup = null;
  let boundingEnvelopeBounds = null;

  let controlsChangeHooked = false;
  let cadStoreHooked = false;
  let isInitialized = false;

  // Reusable GPU resources to prevent GC churn on mousemove / pinning
  let sharedPinSphereGeom = null;
  let reusableRubberbandLine = null;
  let reusableRubberbandGeom = null;
  let reusableRubberbandMat = null;

  const _COPLANAR_COS_7DEG = 0.992546151641322; // cos(7 deg), Math.abs(dot - 1) < 0.0075
  const _SECTION_EPS = 1e-4;

  // =========================================================================
  // Safe Host / CadStore State Bridges
  // =========================================================================
  function _getCadStore() {
    if (rootScope && rootScope.CadStore && typeof rootScope.CadStore.on === 'function') {
      return rootScope.CadStore;
    }
    return null;
  }

  function _getMeasureGroup() {
    if (rootScope && rootScope.measureGroup) return rootScope.measureGroup;
    return null;
  }

  function _getCamera() {
    if (rootScope && rootScope.camera) return rootScope.camera;
    return null;
  }

  function _getRenderer() {
    if (rootScope && rootScope.renderer) return rootScope.renderer;
    return null;
  }

  function _getModelGroup() {
    if (rootScope && rootScope.modelGroup) return rootScope.modelGroup;
    return null;
  }

  function _getModelBodies() {
    if (rootScope && Array.isArray(rootScope.modelBodies)) return rootScope.modelBodies;
    return [];
  }

  function _getModelEdgeFeatures() {
    if (rootScope && Array.isArray(rootScope.modelEdgeFeatures)) return rootScope.modelEdgeFeatures;
    return [];
  }

  function _getModelCadVertices() {
    if (rootScope && Array.isArray(rootScope.modelCadVertices)) return rootScope.modelCadVertices;
    return [];
  }

  function _setModelCadVertices(arr) {
    if (rootScope) rootScope.modelCadVertices = arr;
  }

  function _getSelectedCadEntities() {
    if (rootScope && !Array.isArray(rootScope.selectedCadEntities)) {
      rootScope.selectedCadEntities = [];
    }
    return rootScope ? rootScope.selectedCadEntities : [];
  }

  function _setSelectedCadEntities(arr) {
    if (rootScope) rootScope.selectedCadEntities = arr;
  }

  function _getIsMeasureActive() {
    const store = _getCadStore();
    if (store && typeof store.get === 'function') {
      const val = store.get('isMeasureActive');
      if (typeof val === 'boolean') return val;
    }
    return !!(rootScope && rootScope.isMeasureActive);
  }

  function _setIsMeasureActive(val) {
    const b = !!val;
    const store = _getCadStore();
    if (store && typeof store.set === 'function') {
      store.set('isMeasureActive', b);
    }
    if (rootScope) rootScope.isMeasureActive = b;
  }

  function _getControls() {
    if (rootScope && rootScope.controls) return rootScope.controls;
    return null;
  }

  function _getModelDistance() {
    if (rootScope && typeof rootScope.currentModelDistance === 'number' && rootScope.currentModelDistance > 0) {
      return rootScope.currentModelDistance;
    }
    return 50;
  }

  function _getModelBoundingRadius() {
    const mg = _getModelGroup();
    if (mg && mg.children && mg.children.length > 0) {
      const box = new THREE.Box3().setFromObject(mg);
      if (!box.isEmpty()) {
        const sphere = new THREE.Sphere();
        box.getBoundingSphere(sphere);
        if (isFinite(sphere.radius) && sphere.radius > 1e-4) {
          return sphere.radius;
        }
      }
    }
    return Math.max(_getModelDistance() * 0.5, 10);
  }

  function _getActiveUnit() {
    const store = _getCadStore();
    if (store && typeof store.get === 'function') {
      const u = store.get('unit') || store.get('currentUnit');
      if (typeof u === 'string' && u) return u;
    }
    if (rootScope && typeof rootScope.currentUnit === 'string' && rootScope.currentUnit) {
      return rootScope.currentUnit;
    }
    return 'mm';
  }

  function _requestRender() {
    const store = _getCadStore();
    if (store && typeof store.emit === 'function') {
      store.emit('renderRequested');
    }
    if (rootScope && typeof rootScope.requestRender === 'function') {
      rootScope.requestRender();
    }
  }

  function _showToast(msg) {
    if (rootScope && typeof rootScope.showToast === 'function') {
      rootScope.showToast(msg);
    }
  }

  function _formatDim(mmVal) {
    const store = _getCadStore();
    if (store && typeof store.formatDimension === 'function') {
      return store.formatDimension(mmVal);
    }
    if (rootScope && rootScope.CadState && typeof rootScope.CadState.formatLength === 'function') {
      return rootScope.CadState.formatLength(mmVal, _getActiveUnit());
    }
    if (rootScope && typeof rootScope.formatDim === 'function') {
      return rootScope.formatDim(mmVal);
    }
    const unit = _getActiveUnit();
    const fallback = {
      mm: { factor: 1, decimals: 2, label: 'mm' },
      cm: { factor: 0.1, decimals: 2, label: 'cm' },
      m: { factor: 0.001, decimals: 4, label: 'm' },
      in: { factor: 1 / 25.4, decimals: 3, label: 'in' },
      ft: { factor: 1 / 304.8, decimals: 4, label: 'ft' }
    }[unit] || { factor: 1, decimals: 2, label: 'mm' };
    return `${(Number(mmVal) * fallback.factor).toFixed(fallback.decimals)} ${fallback.label}`;
  }

  function _formatCoord(mmVal) {
    const unit = _getActiveUnit();
    const store = _getCadStore();
    if (store && typeof store.convertFromMm === 'function') {
      const dec = unit === 'in' ? 3 : (unit === 'm' || unit === 'ft' ? 4 : 2);
      return Number(store.convertFromMm(mmVal, unit)).toFixed(dec);
    }
    if (rootScope && rootScope.CadState && typeof rootScope.CadState.convertFromMm === 'function') {
      const meta = rootScope.CadState.getUnitMeta(unit);
      return Number(rootScope.CadState.convertFromMm(mmVal, unit)).toFixed(meta.decimals);
    }
    if (rootScope && typeof rootScope.formatCoord === 'function') {
      return rootScope.formatCoord(mmVal);
    }
    return Number(mmVal).toFixed(2);
  }

  function _formatCircleDim(diameterMm, radiusMm) {
    if (rootScope && typeof rootScope.formatCircleDim === 'function' && _getActiveUnit() === 'mm') {
      return rootScope.formatCircleDim(diameterMm, radiusMm);
    }
    return `Ø ${_formatDim(diameterMm)} (R ${_formatDim(radiusMm)})`;
  }

  function _formatArea(areaMm2) {
    const unit = _getActiveUnit();
    if (rootScope && rootScope.CadState && typeof rootScope.CadState.formatArea === 'function') {
      return rootScope.CadState.formatArea(areaMm2, unit);
    }
    if (rootScope && typeof rootScope.formatArea === 'function') {
      return rootScope.formatArea(areaMm2);
    }
    if (unit === 'in') return `${(areaMm2 / 645.16).toFixed(3)} in²`;
    if (unit === 'cm') return `${(areaMm2 / 100).toFixed(2)} cm²`;
    if (unit === 'm') return `${(areaMm2 / 1e6).toFixed(4)} m²`;
    if (unit === 'ft') return `${(areaMm2 / 92903.04).toFixed(4)} ft²`;
    return `${areaMm2.toFixed(1)} mm² (${(areaMm2 / 100).toFixed(2)} cm²)`;
  }

  function _escapeHtml(str) {
    if (rootScope && typeof rootScope.escapeHtml === 'function') return rootScope.escapeHtml(str);
    return String(str == null ? '' : str).replace(/[&<>"']/g, ch => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  function _toVector3(v) {
    if (!v) return null;
    if (v.isVector3) return v.clone();
    if (Array.isArray(v)) return new THREE.Vector3(v[0] || 0, v[1] || 0, v[2] || 0);
    if (typeof v.x === 'number') return new THREE.Vector3(v.x, v.y || 0, v.z || 0);
    return null;
  }

  function _getSharedPinSphereGeom() {
    if (!sharedPinSphereGeom) {
      sharedPinSphereGeom = new THREE.SphereGeometry(1, 14, 14);
    }
    return sharedPinSphereGeom;
  }

  // =========================================================================
  // Section-Plane Awareness Helpers
  // =========================================================================
  function _getActiveSectionPlane() {
    const store = _getCadStore();
    if (store && typeof store.get === 'function') {
      const active = store.get('isSectionActive');
      if (active === false) return null;
      if (active === true) {
        const sp = store.get('sectionPlane');
        if (sp && typeof sp.distanceToPoint === 'function') return sp;
      }
    }
    if (rootScope && rootScope.isSectionActive && rootScope.sectionPlane &&
        typeof rootScope.sectionPlane.distanceToPoint === 'function') {
      return rootScope.sectionPlane;
    }
    return null;
  }

  function _isPointClippedBySection(pt) {
    const plane = _getActiveSectionPlane();
    if (!plane || !pt) return false;
    return plane.distanceToPoint(pt) < -_SECTION_EPS;
  }

  // =========================================================================
  // Mesh World-Matrix Resolution (Exploded View & Assembly Transforms)
  // =========================================================================
  function _getFeatureMesh(item) {
    if (!item) return null;
    if (item.mesh && item.mesh.isMesh) return item.mesh;
    if (item._mesh && item._mesh.isMesh) return item._mesh;
    const bodies = _getModelBodies();
    const bIdx = typeof item.bodyIndex === 'number' ? item.bodyIndex
      : (typeof item._bodyIndex === 'number' ? item._bodyIndex : -1);
    if (bIdx >= 0 && bIdx < bodies.length && bodies[bIdx] && bodies[bIdx].mesh) {
      return bodies[bIdx].mesh;
    }
    if (item.feature) {
      if (item.feature._mesh && item.feature._mesh.isMesh) return item.feature._mesh;
      const fbIdx = typeof item.feature._bodyIndex === 'number' ? item.feature._bodyIndex : -1;
      if (fbIdx >= 0 && fbIdx < bodies.length && bodies[fbIdx] && bodies[fbIdx].mesh) {
        return bodies[fbIdx].mesh;
      }
    }
    if (bodies.length === 1 && bodies[0] && bodies[0].mesh) {
      return bodies[0].mesh;
    }
    return null;
  }

  function _getFeatureMatrixWorld(item) {
    const mesh = _getFeatureMesh(item);
    if (!mesh || !mesh.matrixWorld) return null;
    if (typeof mesh.updateMatrixWorld === 'function') {
      mesh.updateMatrixWorld(false);
    }
    return mesh.matrixWorld;
  }

  function _transformPointByItem(pt, item) {
    const out = _toVector3(pt);
    if (!out) return null;
    const mat = _getFeatureMatrixWorld(item);
    if (mat) out.applyMatrix4(mat);
    return out;
  }

  function _transformDirectionByItem(dir, item) {
    const out = _toVector3(dir);
    if (!out) return new THREE.Vector3(0, 0, 1);
    const mat = _getFeatureMatrixWorld(item);
    if (mat) out.transformDirection(mat);
    return out.normalize();
  }

  function _getUniformScaleFromMatrix(mat) {
    if (!mat) return 1.0;
    const s = new THREE.Vector3();
    s.setFromMatrixScale(mat);
    return (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3.0;
  }

  // =========================================================================
  // 3D Geometry Primitives & Screen-Scaled Text Sprites
  // =========================================================================
  function createTextSprite(text) {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = 'rgba(15, 23, 42, 0.96)';
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.8)';
    ctx.lineWidth = 4;
    const r = 24, w = 496, h = 112, x = 8, y = 8;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 40px "Segoe UI", -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 64);

    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    const spriteMat = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.userData = { isScreenScaledSprite: true, pixelHeight: 34, aspect: 4.0 };

    const cam = _getCamera();
    const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
    const vFovRad = THREE.MathUtils.degToRad(fov);
    const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const worldPerPx = (2 * Math.tan(vFovRad / 2) * Math.max(_getModelDistance(), 10)) / winH;
    const sh = worldPerPx * 34;
    sprite.scale.set(sh * 4.0, sh, 1);
    return sprite;
  }

  function _createSafeTextSprite(text) {
    const cam = _getCamera();
    if (!cam || typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
      if (!ctx || typeof ctx.quadraticCurveTo !== 'function') return null;
      return createTextSprite(text);
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('MeasureEngine: text sprite creation skipped:', err && err.message ? err.message : err);
      }
      return null;
    }
  }

  function _disposeObject3D(root) {
    if (!root) return;
    root.traverse(obj => {
      if (obj.geometry && obj.geometry !== sharedPinSphereGeom && obj.geometry !== reusableRubberbandGeom &&
          typeof obj.geometry.dispose === 'function') {
        obj.geometry.dispose();
      }
      if (obj.material && obj.material !== reusableRubberbandMat) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach(m => {
          if (m && m.map && typeof m.map.dispose === 'function') m.map.dispose();
          if (m && typeof m.dispose === 'function') m.dispose();
        });
      }
    });
  }

  // =========================================================================
  // CAD Vertex Indexing (with Body/Mesh Tagging for World-Matrix Snapping)
  // =========================================================================
  function indexModelVertices(meshes) {
    const verts = [];
    const seen = new Set();
    const circleRims = [];

    function addVertex(pt, type, label, feat, bodyIndex, meshObj) {
      if (!pt) return;
      const k = `${bodyIndex}_${Math.round(pt.x * 100)}_${Math.round(pt.y * 100)}_${Math.round(pt.z * 100)}`;
      if (seen.has(k)) return;
      seen.add(k);
      verts.push({
        type: 'point',
        subType: type, // 'corner' | 'midpoint' | 'center'
        point: pt.clone(),
        label: label,
        feature: feat,
        bodyIndex: bodyIndex,
        mesh: meshObj || null
      });
    }

    // Tag per-mesh edgeFeatures with owning bodyIndex / mesh when meshes array is supplied
    if (meshes && Array.isArray(meshes)) {
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        const mEdgeFeats = m && Array.isArray(m.edgeFeatures) ? m.edgeFeatures : [];
        const meshObj = (m && m.isMesh) ? m : null;
        for (let j = 0; j < mEdgeFeats.length; j++) {
          mEdgeFeats[j]._bodyIndex = i;
          if (meshObj) mEdgeFeats[j]._mesh = meshObj;
        }
      }
    }

    const edgeFeatures = _getModelEdgeFeatures();
    for (let i = 0; i < edgeFeatures.length; i++) {
      const feat = edgeFeatures[i];
      const bIdx = typeof feat._bodyIndex === 'number' ? feat._bodyIndex : -1;
      const mObj = feat._mesh || null;
      if (feat.type === 'line') {
        const p1 = new THREE.Vector3(...feat.start);
        const p2 = new THREE.Vector3(...feat.end);
        addVertex(p1, 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        addVertex(p2, 'corner', 'Corner / Endpoint', feat, bIdx, mObj);
        const pMid = p1.clone().add(p2).multiplyScalar(0.5);
        addVertex(pMid, 'midpoint', 'Midpoint', feat, bIdx, mObj);
      } else if (feat.type === 'circle') {
        const c = new THREE.Vector3(...feat.center);
        circleRims.push({ center: c, radius: feat.radius, bodyIndex: bIdx });
        addVertex(c, 'center', feat.isHole === false ? 'Shaft Center' : 'Hole Center', feat, bIdx, mObj);
      }
    }

    if (meshes && Array.isArray(meshes)) {
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        const meshObj = (m && m.isMesh) ? m : null;
        const faces = (m && m.brepFaces) || (m && m.userData && m.userData.brepFaces) || [];
        for (let f = 0; f < faces.length; f++) {
          if (faces[f].surfaceType === 'cylinder' && faces[f].cylinder) {
            const cyl = faces[f].cylinder;
            const c = new THREE.Vector3(...cyl.center);
            const axis = new THREE.Vector3(...cyl.axis).normalize();

            // Skip adding a buried mid-axis cylinder center if coaxial rim circles are already indexed
            let hasCoaxialRim = false;
            for (let cr = 0; cr < circleRims.length; cr++) {
              const rim = circleRims[cr];
              if (Math.abs(rim.radius - cyl.radius) <= Math.max(0.25, cyl.radius * 0.12)) {
                const diff = rim.center.clone().sub(c);
                const perp = diff.sub(axis.clone().multiplyScalar(diff.dot(axis)));
                if (perp.length() < Math.max(0.3, cyl.radius * 0.15)) {
                  hasCoaxialRim = true;
                  break;
                }
              }
            }
            if (hasCoaxialRim) continue;

            addVertex(c, 'center', cyl.isHole ? 'Hole Center' : 'Cylinder Center', {
              type: 'cylinder',
              cylinder: cyl,
              center: cyl.center,
              radius: cyl.radius,
              diameter: cyl.diameter,
              depth: cyl.depth,
              axis: cyl.axis,
              isHole: cyl.isHole,
              _bodyIndex: i,
              _mesh: meshObj
            }, i, meshObj);
          }
        }
      }
    }

    _setModelCadVertices(verts);
  }

  // =========================================================================
  // Connected-Component BFS Coplanar Area (Click-Only, True cos(7 deg), World Scale)
  // =========================================================================
  function _getOrBuildTriAdjacency(geom) {
    if (!geom || !geom.attributes || !geom.attributes.position) return null;
    if (geom.userData && geom.userData._measureTriAdj) {
      return geom.userData._measureTriAdj;
    }

    const pos = geom.attributes.position;
    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount <= 0) return null;

    // Weld vertices by 1 micron for topological connectivity across non-indexed meshes
    const QUANT = 1000;
    const vertMap = new Map();
    const triVerts = new Int32Array(triCount * 3);
    let nextVid = 0;

    for (let t = 0; t < triCount; t++) {
      for (let c = 0; c < 3; c++) {
        const vi = idx ? idx.getX(t * 3 + c) : (t * 3 + c);
        const key = `${Math.round(pos.getX(vi) * QUANT)}_${Math.round(pos.getY(vi) * QUANT)}_${Math.round(pos.getZ(vi) * QUANT)}`;
        let wid = vertMap.get(key);
        if (wid === undefined) {
          wid = nextVid++;
          vertMap.set(key, wid);
        }
        triVerts[t * 3 + c] = wid;
      }
    }

    const edgeToTri = new Map();
    const neighbors = new Int32Array(triCount * 3);
    neighbors.fill(-1);

    for (let t = 0; t < triCount; t++) {
      const a = triVerts[t * 3];
      const b = triVerts[t * 3 + 1];
      const c = triVerts[t * 3 + 2];
      const pairs = [[a, b], [b, c], [c, a]];
      for (let e = 0; e < 3; e++) {
        const u = pairs[e][0] < pairs[e][1] ? pairs[e][0] : pairs[e][1];
        const v = pairs[e][0] < pairs[e][1] ? pairs[e][1] : pairs[e][0];
        const ek = u * 4294967296 + v;
        const other = edgeToTri.get(ek);
        if (other === undefined) {
          edgeToTri.set(ek, t * 3 + e);
        } else if (other >= 0) {
          const otherTri = Math.floor(other / 3);
          const otherSlot = other % 3;
          neighbors[t * 3 + e] = otherTri;
          neighbors[otherTri * 3 + otherSlot] = t;
          edgeToTri.set(ek, -2); // Mark non-manifold
        }
      }
    }

    const adj = { triCount, neighbors };
    geom.userData = geom.userData || {};
    geom.userData._measureTriAdj = adj;
    return adj;
  }

  function computeCoplanarArea(mesh, hitFaceIndex, localNormal, hitPoint) {
    if (!mesh || !mesh.geometry || !localNormal) return 0;
    const geom = mesh.geometry;
    const pos = geom.attributes.position;
    if (!pos) return 0;

    if (typeof mesh.updateMatrixWorld === 'function') {
      mesh.updateMatrixWorld(false);
    }

    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    if (triCount <= 0) return 0;

    const seedTri = (hitFaceIndex !== undefined && hitFaceIndex >= 0 && hitFaceIndex < triCount)
      ? hitFaceIndex
      : 0;

    const adj = _getOrBuildTriAdjacency(geom);
    const neighbors = adj ? adj.neighbors : null;

    const matWorld = mesh.matrixWorld;
    const normalMat = new THREE.Matrix3().getNormalMatrix(matWorld);
    const seedNormalWorld = localNormal.clone().applyMatrix3(normalMat).normalize();

    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const triCross = new THREE.Vector3();
    const triNorm = new THREE.Vector3();

    function loadTriWorld(tIdx) {
      const i3 = tIdx * 3;
      if (idx) {
        vA.fromBufferAttribute(pos, idx.getX(i3));
        vB.fromBufferAttribute(pos, idx.getX(i3 + 1));
        vC.fromBufferAttribute(pos, idx.getX(i3 + 2));
      } else {
        vA.fromBufferAttribute(pos, i3);
        vB.fromBufferAttribute(pos, i3 + 1);
        vC.fromBufferAttribute(pos, i3 + 2);
      }
      if (matWorld) {
        vA.applyMatrix4(matWorld);
        vB.applyMatrix4(matWorld);
        vC.applyMatrix4(matWorld);
      }
    }

    loadTriWorld(seedTri);
    const planeOrigin = hitPoint ? hitPoint.clone() : vA.clone();
    const planeD = -seedNormalWorld.dot(planeOrigin);

    const visited = new Uint8Array(triCount);
    const queue = new Int32Array(triCount);
    let qHead = 0;
    let qTail = 0;
    visited[seedTri] = 1;
    queue[qTail++] = seedTri;

    let totalArea = 0;
    let hitTriArea = 0;
    const planeDistTol = 0.25;

    while (qHead < qTail) {
      const cur = queue[qHead++];
      loadTriWorld(cur);
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      triCross.crossVectors(e1, e2);
      const area = triCross.length() * 0.5;
      if (area < 1e-9) continue;

      if (cur === seedTri) hitTriArea = area;
      triNorm.copy(triCross).normalize();

      // True cos(7 deg) ~= 0.9925 tolerance: Math.abs(dot - 1) < (1 - cos(7 deg))
      const dot = triNorm.dot(seedNormalWorld);
      if (cur !== seedTri && Math.abs(dot - 1.0) >= (1.0 - _COPLANAR_COS_7DEG)) continue;

      const dA = Math.abs(seedNormalWorld.dot(vA) + planeD);
      const dB = Math.abs(seedNormalWorld.dot(vB) + planeD);
      const dC = Math.abs(seedNormalWorld.dot(vC) + planeD);
      if (cur !== seedTri && (dA > planeDistTol || dB > planeDistTol || dC > planeDistTol)) continue;

      totalArea += area;

      if (neighbors) {
        for (let s = 0; s < 3; s++) {
          const nb = neighbors[cur * 3 + s];
          if (nb !== -1 && !visited[nb]) {
            visited[nb] = 1;
            queue[qTail++] = nb;
          }
        }
      }
    }

    return totalArea > 0 ? totalArea : hitTriArea;
  }

  // =========================================================================
  // Surface Raycasting & Section-Aware Occlusion Testing
  // =========================================================================
  function findSurfaceTarget(e, options) {
    const mg = _getModelGroup();
    const cam = _getCamera();
    const rend = _getRenderer();
    if (!mg || mg.children.length === 0 || !cam || !rend || !rend.domElement) return null;

    const opts = (options && typeof options === 'object') ? options : {};
    const rect = rend.domElement.getBoundingClientRect();
    const mouseX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const mouseY = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(mouseX, mouseY), cam);

    const meshes = [];
    mg.traverse(child => {
      if (child.isMesh && child.name !== 'solidworks_edges' && child.visible) meshes.push(child);
    });

    const intersects = ray.intersectObjects(meshes, false);
    if (!intersects || intersects.length === 0) return null;

    // Filter out hits clipped by active section plane
    let hit = null;
    for (let i = 0; i < intersects.length; i++) {
      if (!_isPointClippedBySection(intersects[i].point)) {
        hit = intersects[i];
        break;
      }
    }
    if (!hit) return null;

    const localNormal = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
    const worldNormal = localNormal.clone().applyMatrix3(normalMatrix).normalize();

    let matchedBrepFace = null;
    if (hit.object && hit.object.userData && hit.object.userData.brepFaces) {
      const tIdx = hit.faceIndex;
      matchedBrepFace = hit.object.userData.brepFaces.find(f =>
        (f.triangles ? f.triangles.includes(tIdx) : (f.first <= tIdx && tIdx <= f.last))
      );
    }

    if (matchedBrepFace && matchedBrepFace.surfaceType === 'cylinder' && matchedBrepFace.cylinder) {
      const cyl = matchedBrepFace.cylinder;
      const worldCenter = new THREE.Vector3(...cyl.center).applyMatrix4(hit.object.matrixWorld);
      const worldAxis = new THREE.Vector3(...cyl.axis).transformDirection(hit.object.matrixWorld).normalize();
      const scaleFactor = _getUniformScaleFromMatrix(hit.object.matrixWorld);

      return {
        type: 'cylinder',
        subType: cyl.isHole ? 'hole' : 'shaft',
        point: hit.point,
        normal: worldNormal,
        localNormal: localNormal,
        center: worldCenter,
        axis: worldAxis,
        radius: cyl.radius * scaleFactor,
        diameter: cyl.diameter * scaleFactor,
        depth: (cyl.depth || 0) * scaleFactor,
        isHole: cyl.isHole,
        areaMm2: (matchedBrepFace.areaMm2 || 0) * scaleFactor * scaleFactor,
        faceIndex: hit.faceIndex,
        brepFace: matchedBrepFace,
        mesh: hit.object,
        label: cyl.isHole ? 'Cylindrical Hole' : 'Cylindrical Shaft'
      };
    }

    // NEVER run computeCoplanarArea on hover! Use B-Rep cached area when available;
    // compute BFS coplanar area only on explicit click (opts.computeArea === true).
    const scaleFactor = _getUniformScaleFromMatrix(hit.object.matrixWorld);
    let areaMm2 = 0;
    if (matchedBrepFace && typeof matchedBrepFace.areaMm2 === 'number' && matchedBrepFace.areaMm2 > 0) {
      areaMm2 = matchedBrepFace.areaMm2 * scaleFactor * scaleFactor;
    } else if (opts.computeArea === true && hit.face && hit.object && hit.faceIndex !== undefined) {
      areaMm2 = computeCoplanarArea(hit.object, hit.faceIndex, localNormal, hit.point);
    }

    return {
      type: 'surface',
      subType: 'planar',
      point: hit.point,
      normal: worldNormal,
      localNormal: localNormal,
      areaMm2: areaMm2,
      faceIndex: hit.faceIndex,
      brepFace: matchedBrepFace,
      mesh: hit.object,
      label: 'Planar Face'
    };
  }

  function isPointOccluded(point) {
    const mg = _getModelGroup();
    const cam = _getCamera();
    if (!mg || mg.children.length === 0 || !cam || !point) return false;
    if (_isPointClippedBySection(point)) return true;

    const origin = cam.position.clone();
    const dir = point.clone().sub(origin);
    const targetDist = dir.length();
    if (targetDist < 0.05) return false;
    dir.normalize();

    // Scale pullback relative to model bounding radius so tiny parts don't miss occluders
    // and huge parts don't suffer self-occlusion z-fighting.
    const modelRadius = _getModelBoundingRadius();
    const pullback = Math.min(targetDist * 0.4, Math.max(modelRadius * 0.005, 0.05));
    const rayFar = Math.max(cam.near + 1e-4, targetDist - pullback);
    if (rayFar <= cam.near + 1e-4) return false;

    const ray = new THREE.Raycaster(origin, dir, cam.near, rayFar);
    const meshes = [];
    mg.traverse(child => {
      if (child.isMesh && child.name !== 'solidworks_edges' && child.visible &&
          (!child.material || !child.material.transparent)) {
        meshes.push(child);
      }
    });

    const hits = ray.intersectObjects(meshes, false);
    if (!hits || hits.length === 0) return false;

    // Ignore occluders on the clipped side of the active section plane
    for (let i = 0; i < hits.length; i++) {
      if (!_isPointClippedBySection(hits[i].point)) {
        return true;
      }
    }
    return false;
  }

  // =========================================================================
  // Precision Multi-Priority Snapping (World-Transformed, Oblique Circles, Section-Aware)
  // =========================================================================
  function _pointToSegmentDist2D(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) {
      return { dist: Math.hypot(px - ax, py - ay), t: 0 };
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    return { dist: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
  }

  function findSnapTarget(e) {
    const mg = _getModelGroup();
    const cam = _getCamera();
    const rend = _getRenderer();
    if (!_getIsMeasureActive() || !mg || mg.children.length === 0 || !cam || !rend || !rend.domElement) return null;

    const rect = rend.domElement.getBoundingClientRect();
    const mouseX = e.clientX;
    const mouseY = e.clientY;
    const cadVertices = _getModelCadVertices();
    const edgeFeatures = _getModelEdgeFeatures();

    // 1. Priority 1: CAD Vertex / Endpoint / Corner / Center (within 12px)
    let bestVertex = null;
    let bestWorldPt = null;
    let minVertexDist = 12;

    for (let i = 0; i < cadVertices.length; i++) {
      const v = cadVertices[i];
      const worldPt = _transformPointByItem(v.point, v);
      if (!worldPt || _isPointClippedBySection(worldPt)) continue;

      const proj = worldPt.clone().project(cam);
      if (proj.z > 1 || proj.z < -1) continue;
      const px = (proj.x * 0.5 + 0.5) * rect.width + rect.left;
      const py = (-proj.y * 0.5 + 0.5) * rect.height + rect.top;
      const dist = Math.hypot(mouseX - px, mouseY - py);
      if (dist < minVertexDist) {
        // For external shaft centers buried in solid material, skip center occlusion only if shaft rim is visible
        const isSolidCenter = v.subType === 'center' && v.feature && v.feature.isHole === false;
        if (isSolidCenter || !isPointOccluded(worldPt)) {
          minVertexDist = dist;
          bestVertex = v;
          bestWorldPt = worldPt;
        }
      }
    }

    if (bestVertex && bestWorldPt) {
      return {
        type: 'point',
        subType: bestVertex.subType || bestVertex.type,
        point: bestWorldPt.clone(),
        label: bestVertex.label,
        feature: bestVertex.feature,
        mesh: _getFeatureMesh(bestVertex),
        bodyIndex: bestVertex.bodyIndex
      };
    }

    // 2. Priority 2: CAD Edge or Oblique Circle Perimeter (within 15px)
    let bestFeature = null;
    let minEdgeDist = 15;
    let bestEdgePoint = null;
    let bestFeatureMesh = null;

    for (let i = 0; i < edgeFeatures.length; i++) {
      const feat = edgeFeatures[i];
      const featMat = _getFeatureMatrixWorld(feat);

      if (feat.type === 'circle') {
        // Project full circle perimeter polyline in 3D -> 2D screen segments
        // Correctly snaps oblique/foreshortened ellipses AND avoids shaft center self-occlusion!
        const rimPts = [];
        if (feat.points && feat.points.length >= 9) {
          const pCount = Math.floor(feat.points.length / 3);
          const step = pCount > 48 ? Math.floor(pCount / 48) : 1;
          for (let k = 0; k < pCount; k += step) {
            const wp = new THREE.Vector3(feat.points[k * 3], feat.points[k * 3 + 1], feat.points[k * 3 + 2]);
            if (featMat) wp.applyMatrix4(featMat);
            rimPts.push(wp);
          }
        } else if (feat.center && feat.radius > 0) {
          const cW = _transformPointByItem(feat.center, feat);
          const nW = _transformDirectionByItem(feat.normal || [0, 0, 1], feat);
          const rW = feat.radius * _getUniformScaleFromMatrix(featMat);
          const uVec = (Math.abs(nW.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).cross(nW).normalize();
          const vVec = new THREE.Vector3().crossVectors(nW, uVec).normalize();
          for (let k = 0; k < 24; k++) {
            const ang = (k / 24) * Math.PI * 2;
            rimPts.push(cW.clone().addScaledVector(uVec, Math.cos(ang) * rW).addScaledVector(vVec, Math.sin(ang) * rW));
          }
        }

        if (rimPts.length < 3) continue;

        let localMinDist = minEdgeDist;
        let closestRimPt = null;
        const projPts = new Array(rimPts.length);
        for (let k = 0; k < rimPts.length; k++) {
          const pr = rimPts[k].clone().project(cam);
          projPts[k] = {
            x: (pr.x * 0.5 + 0.5) * rect.width + rect.left,
            y: (-pr.y * 0.5 + 0.5) * rect.height + rect.top,
            z: pr.z
          };
        }

        for (let k = 0; k < rimPts.length; k++) {
          const kNext = (k + 1) % rimPts.length;
          const a2 = projPts[k];
          const b2 = projPts[kNext];
          if ((a2.z > 1 && b2.z > 1) || (a2.z < -1 && b2.z < -1)) continue;
          const seg = _pointToSegmentDist2D(mouseX, mouseY, a2.x, a2.y, b2.x, b2.y);
          if (seg.dist < localMinDist) {
            const candPt = rimPts[k].clone().lerp(rimPts[kNext], seg.t);
            if (!_isPointClippedBySection(candPt)) {
              localMinDist = seg.dist;
              closestRimPt = candPt;
            }
          }
        }

        if (closestRimPt && localMinDist < minEdgeDist) {
          // Test occlusion at the visible rim point (not the center, preventing shaft self-occlusion!)
          if (!isPointOccluded(closestRimPt)) {
            minEdgeDist = localMinDist;
            bestFeature = feat;
            bestEdgePoint = _transformPointByItem(feat.center, feat) || closestRimPt;
            bestFeatureMesh = _getFeatureMesh(feat);
          }
        }
      } else if (feat.type === 'line') {
        const wStart = _transformPointByItem(feat.start, feat);
        const wEnd = _transformPointByItem(feat.end, feat);
        if (!wStart || !wEnd) continue;

        const pA = wStart.clone().project(cam);
        const pB = wEnd.clone().project(cam);
        if ((pA.z > 1 && pB.z > 1) || (pA.z < -1 && pB.z < -1)) continue;

        const ax = (pA.x * 0.5 + 0.5) * rect.width + rect.left;
        const ay = (-pA.y * 0.5 + 0.5) * rect.height + rect.top;
        const bx = (pB.x * 0.5 + 0.5) * rect.width + rect.left;
        const by = (-pB.y * 0.5 + 0.5) * rect.height + rect.top;

        const seg = _pointToSegmentDist2D(mouseX, mouseY, ax, ay, bx, by);
        if (seg.dist < minEdgeDist) {
          const edgePt = wStart.clone().lerp(wEnd, seg.t);
          if (!_isPointClippedBySection(edgePt) && !isPointOccluded(edgePt)) {
            minEdgeDist = seg.dist;
            bestFeature = feat;
            bestEdgePoint = edgePt;
            bestFeatureMesh = _getFeatureMesh(feat);
          }
        }
      }
    }

    if (bestFeature) {
      if (bestFeature.type === 'circle' && !bestFeature.cylinder) {
        const bodies = _getModelBodies();
        const cCenter = new THREE.Vector3(...bestFeature.center);
        const cRadius = bestFeature.radius;
        for (let b = 0; b < bodies.length; b++) {
          const faces = (bodies[b].data && bodies[b].data.brepFaces) ||
            (bodies[b].mesh && bodies[b].mesh.userData && bodies[b].mesh.userData.brepFaces) || [];
          for (let f = 0; f < faces.length; f++) {
            if (faces[f].surfaceType === 'cylinder' && faces[f].cylinder) {
              const cyl = faces[f].cylinder;
              if (Math.abs(cyl.radius - cRadius) <= Math.max(0.2, cRadius * 0.1)) {
                const cylC = new THREE.Vector3(...cyl.center);
                const cylA = new THREE.Vector3(...cyl.axis).normalize();
                const v = cCenter.clone().sub(cylC);
                const perp = v.clone().sub(cylA.clone().multiplyScalar(v.dot(cylA)));
                if (perp.length() < Math.max(0.3, cRadius * 0.15)) {
                  bestFeature.cylinder = cyl;
                  break;
                }
              }
            }
          }
          if (bestFeature.cylinder) break;
        }
      }
      return {
        type: bestFeature.type,
        feature: bestFeature,
        point: bestEdgePoint,
        mesh: bestFeatureMesh
      };
    }

    // 3. Priority 3: Fallback Surface Raycast (zero hover CPU storm — no coplanar BFS here!)
    const snapSurface = findSurfaceTarget(e, { computeArea: false });
    if (snapSurface) {
      if (snapSurface.type === 'cylinder') {
        return snapSurface;
      }
      return {
        type: 'point',
        subType: 'surface',
        point: snapSurface.point.clone(),
        normal: snapSurface.normal,
        localNormal: snapSurface.localNormal,
        areaMm2: snapSurface.areaMm2,
        faceIndex: snapSurface.faceIndex,
        brepFace: snapSurface.brepFace,
        mesh: snapSurface.mesh,
        label: 'Planar Face'
      };
    }

    return null;
  }

  // =========================================================================
  // 3D Overlay Drawing Helpers (Shared Geometries & World Transforms)
  // =========================================================================
  function updateHoverEdgeGeometry(feat) {
    const hoverMesh = rootScope && rootScope.hoverEdgeMesh;
    if (!hoverMesh) return;
    if (!feat || !feat.points || feat.points.length === 0) {
      hoverMesh.visible = false;
      return;
    }
    const mat = _getFeatureMatrixWorld(feat);
    const pts = [];
    const pCount = feat.points.length / 3;
    for (let i = 0; i < pCount; i++) {
      const p = new THREE.Vector3(feat.points[i * 3], feat.points[i * 3 + 1], feat.points[i * 3 + 2]);
      if (mat) p.applyMatrix4(mat);
      pts.push(p);
    }
    if (feat.type === 'circle' && pts.length > 1) {
      pts.push(pts[0].clone());
    }
    if (hoverMesh.geometry) hoverMesh.geometry.dispose();
    hoverMesh.geometry = new THREE.BufferGeometry().setFromPoints(pts);
    hoverMesh.visible = true;
  }

  function drawCircleRing(feat, colorHex = 0x38bdf8) {
    const mg = _getMeasureGroup();
    if (!mg || !feat || !feat.points || feat.points.length === 0) return null;
    const matWorld = _getFeatureMatrixWorld(feat);
    const pts = [];
    const pCount = feat.points.length / 3;
    for (let i = 0; i < pCount; i++) {
      const p = new THREE.Vector3(feat.points[i * 3], feat.points[i * 3 + 1], feat.points[i * 3 + 2]);
      if (matWorld) p.applyMatrix4(matWorld);
      pts.push(p);
    }
    if (pts.length > 1) pts.push(pts[0].clone());
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 997;
    line.name = 'measure_element';
    mg.add(line);
    return line;
  }

  function draw3DCircleRing(center, axis, radius, colorHex = 0x38bdf8) {
    const mg = _getMeasureGroup();
    if (!mg) return null;
    const c = _toVector3(center);
    const a = _toVector3(axis).normalize();
    const u = new THREE.Vector3();
    if (Math.abs(a.x) < 0.8) u.set(1, 0, 0).cross(a).normalize();
    else u.set(0, 1, 0).cross(a).normalize();
    const v = new THREE.Vector3().crossVectors(a, u).normalize();

    const segs = 48;
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const theta = (i / segs) * Math.PI * 2;
      const p = c.clone()
        .addScaledVector(u, Math.cos(theta) * radius)
        .addScaledVector(v, Math.sin(theta) * radius);
      pts.push(p);
    }
    const geom = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 997;
    line.name = 'measure_element';
    mg.add(line);
    return line;
  }

  function drawCylinderAxisLine(center, axis, halfLen, colorHex = 0x38bdf8) {
    const mg = _getMeasureGroup();
    if (!mg) return null;
    const c = _toVector3(center);
    const a = _toVector3(axis).normalize();
    const p1 = c.clone().addScaledVector(a, -halfLen);
    const p2 = c.clone().addScaledVector(a, halfLen);

    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const mat = new THREE.LineDashedMaterial({
      color: colorHex,
      dashSize: 1.5,
      gapSize: 0.8,
      linewidth: 2,
      depthTest: false
    });
    const line = new THREE.Line(geom, mat);
    if (typeof line.computeLineDistances === 'function') line.computeLineDistances();
    line.renderOrder = 998;
    line.name = 'measure_element';
    mg.add(line);
    return line;
  }

  function drawPointPin(pt, colorHex = 0x38bdf8) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return null;
    const p = _toVector3(pt);
    const geom = _getSharedPinSphereGeom();
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
    const pin = new THREE.Mesh(geom, mat);
    pin.position.copy(p);
    pin.renderOrder = 999;
    pin.name = 'measure_element';
    pin.userData = { isScreenScaled: true, screenPixelRadius: 7.5 };

    const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
    const vFovRad = THREE.MathUtils.degToRad(fov);
    const dist = cam ? cam.position.distanceTo(p) : _getModelDistance();
    const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const worldPerPx = (2 * Math.tan(vFovRad / 2) * Math.max(dist, 0.1)) / winH;
    const r = Math.max(worldPerPx * 7.5, 0.0001);
    pin.scale.set(r, r, r);

    mg.add(pin);
    return pin;
  }

  function drawCADDimensionLine(startPt, endPt, len, label) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return;
    const vA = _toVector3(startPt);
    const vB = _toVector3(endPt);
    const lineDir = vB.clone().sub(vA);
    const lineLen = lineDir.length();
    if (lineLen < 1e-4) {
      const sprite = _createSafeTextSprite(label || _formatDim(len));
      if (sprite) {
        sprite.position.copy(vA);
        sprite.renderOrder = 1000;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
      return;
    }
    lineDir.normalize();

    const camPos = cam ? cam.position : new THREE.Vector3(0, 0, 100);
    const camUp = cam ? cam.up : new THREE.Vector3(0, 1, 0);
    const camDir = camPos.clone().sub(vA).normalize();
    let normal = new THREE.Vector3().crossVectors(lineDir, camDir).normalize();
    if (normal.lengthSq() < 0.1) normal = camUp.clone().normalize();

    const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
    const vFovRad = THREE.MathUtils.degToRad(fov);
    const distToCam = camPos.distanceTo(vA);
    const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const worldPerPx = (2 * Math.tan(vFovRad / 2) * Math.max(distToCam, 0.1)) / winH;

    const offsetDist = Math.max(worldPerPx * 24, Math.min(lineLen * 0.38, worldPerPx * 45));
    const offsetVec = normal.clone().multiplyScalar(offsetDist);

    const dA = vA.clone().add(offsetVec);
    const dB = vB.clone().add(offsetVec);

    const wA1 = vA.clone().addScaledVector(offsetVec, 0.06);
    const wA2 = dA.clone().addScaledVector(offsetVec, 0.15);
    const wB1 = vB.clone().addScaledVector(offsetVec, 0.06);
    const wB2 = dB.clone().addScaledVector(offsetVec, 0.15);

    const points = [wA1, wA2, wB1, wB2, dA, dB];

    const arrowLen = Math.min(lineLen * 0.25, worldPerPx * 14);
    const arrowWidth = arrowLen * 0.38;
    const perpArrow = normal.clone().multiplyScalar(arrowWidth);
    const dirArrow = lineDir.clone().multiplyScalar(arrowLen);

    points.push(dA, dA.clone().add(dirArrow).add(perpArrow));
    points.push(dA, dA.clone().add(dirArrow).sub(perpArrow));
    points.push(dB, dB.clone().sub(dirArrow).add(perpArrow));
    points.push(dB, dB.clone().sub(dirArrow).sub(perpArrow));

    const lineGeom = new THREE.BufferGeometry().setFromPoints(points);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      linewidth: 2,
      depthTest: false,
      transparent: true,
      opacity: 0.95
    });
    const dimLines = new THREE.LineSegments(lineGeom, lineMat);
    dimLines.renderOrder = 998;
    dimLines.name = 'measure_element';
    mg.add(dimLines);

    const edgeGeom = new THREE.BufferGeometry().setFromPoints([vA, vB]);
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
    const edgeLine = new THREE.Line(edgeGeom, edgeMat);
    edgeLine.renderOrder = 997;
    edgeLine.name = 'measure_element';
    mg.add(edgeLine);

    const mid = dA.clone().add(dB).multiplyScalar(0.5);
    const sprite = _createSafeTextSprite(label || _formatDim(len));
    if (sprite) {
      sprite.position.copy(mid).addScaledVector(offsetVec, 0.22);
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }
  }

  function drawCADCircleAnnotation(centerPt, radius, diameter) {
    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (!mg) return;
    const c = _toVector3(centerPt);
    const crossSize = Math.max(radius * 1.2, 0.5);

    const points = [
      c.clone().add(new THREE.Vector3(-crossSize, 0, 0)), c.clone().add(new THREE.Vector3(crossSize, 0, 0)),
      c.clone().add(new THREE.Vector3(0, -crossSize, 0)), c.clone().add(new THREE.Vector3(0, crossSize, 0))
    ];

    const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
    const vFovRad = THREE.MathUtils.degToRad(fov);
    const dist = cam ? cam.position.distanceTo(c) : _getModelDistance();
    const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const worldPerPx = (2 * Math.tan(vFovRad / 2) * Math.max(dist, 0.1)) / winH;

    const camUp = cam ? cam.up : new THREE.Vector3(0, 1, 0);
    const leaderOffset = camUp.clone().add(new THREE.Vector3(1, 0, 0)).normalize().multiplyScalar(Math.max(radius * 1.4, worldPerPx * 22));
    const leaderEnd = c.clone().add(leaderOffset);
    const leaderKnee = leaderEnd.clone().add(new THREE.Vector3(worldPerPx * 26, 0, 0));

    points.push(c, leaderEnd, leaderEnd, leaderKnee);

    const geom = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
    const leaderLine = new THREE.LineSegments(geom, mat);
    leaderLine.renderOrder = 998;
    leaderLine.name = 'measure_element';
    mg.add(leaderLine);

    const sprite = _createSafeTextSprite(_formatCircleDim(diameter, radius));
    if (sprite) {
      sprite.position.copy(leaderKnee).add(new THREE.Vector3(0, worldPerPx * 12, 0));
      sprite.renderOrder = 1000;
      sprite.name = 'measure_element';
      mg.add(sprite);
    }
  }

  // =========================================================================
  // Zero-GC Reusable Rubberband Line
  // =========================================================================
  function _ensureRubberband() {
    if (!reusableRubberbandLine) {
      reusableRubberbandGeom = new THREE.BufferGeometry();
      reusableRubberbandGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      reusableRubberbandMat = new THREE.LineDashedMaterial({
        color: 0xe06c35,
        dashSize: Math.max(_getModelDistance() * 0.02, 1),
        gapSize: Math.max(_getModelDistance() * 0.015, 0.7),
        depthTest: false
      });
      reusableRubberbandLine = new THREE.Line(reusableRubberbandGeom, reusableRubberbandMat);
      reusableRubberbandLine.renderOrder = 996;
      reusableRubberbandLine.name = 'rubberband';
      reusableRubberbandLine.visible = false;
    }
    const mg = _getMeasureGroup();
    if (mg && reusableRubberbandLine.parent !== mg) {
      mg.add(reusableRubberbandLine);
    }
    if (rootScope) rootScope.rubberbandLine = reusableRubberbandLine;
    return reusableRubberbandLine;
  }

  function updateRubberband(p1, currentPt) {
    const a = _toVector3(p1);
    const b = _toVector3(currentPt);
    if (!a || !b) return;

    const line = _ensureRubberband();
    const posAttr = reusableRubberbandGeom.attributes.position;
    posAttr.array[0] = a.x; posAttr.array[1] = a.y; posAttr.array[2] = a.z;
    posAttr.array[3] = b.x; posAttr.array[4] = b.y; posAttr.array[5] = b.z;
    posAttr.needsUpdate = true;
    reusableRubberbandGeom.computeBoundingSphere();

    const dist = _getModelDistance();
    reusableRubberbandMat.dashSize = Math.max(dist * 0.02, 1);
    reusableRubberbandMat.gapSize = Math.max(dist * 0.015, 0.7);
    if (typeof line.computeLineDistances === 'function') line.computeLineDistances();
    line.visible = true;
  }

  function removeRubberband() {
    if (reusableRubberbandLine) {
      reusableRubberbandLine.visible = false;
    }
  }

  // =========================================================================
  // Entity Classification & World-Space Feature Accessors
  // =========================================================================
  function getEntityOriginPoint(entity) {
    if (!entity) return null;
    if (entity.type === 'point' && entity.point) return entity.point.clone();
    if (entity.type === 'line' && entity.feature) {
      const s = _transformPointByItem(entity.feature.start, entity.feature);
      const e = _transformPointByItem(entity.feature.end, entity.feature);
      return s.add(e).multiplyScalar(0.5);
    }
    if (entity.type === 'circle' && entity.feature) {
      return _transformPointByItem(entity.feature.center, entity.feature);
    }
    if (entity.type === 'cylinder') {
      return entity.center ? _toVector3(entity.center) : (entity.point ? entity.point.clone() : null);
    }
    return entity.point ? entity.point.clone() : null;
  }

  function isHoleEntity(ent) {
    if (!ent) return false;
    if (ent.type === 'circle') return true;
    if (ent.type === 'cylinder') return true;
    if (ent.subType === 'hole' || ent.subType === 'center') return true;
    if (ent.feature && (ent.feature.type === 'circle' || ent.feature.type === 'cylinder')) return true;
    return false;
  }

  function getHoleInfo(ent) {
    if (!ent) return null;
    if (ent.type === 'circle' && ent.feature) {
      const feat = ent.feature;
      const mat = _getFeatureMatrixWorld(feat);
      const scale = _getUniformScaleFromMatrix(mat);
      const center = _transformPointByItem(feat.center, feat);
      const radius = feat.radius * scale;
      const diameter = feat.diameter * scale;
      const depth = (feat.cylinder ? feat.cylinder.depth : 0) * scale;
      const normal = _transformDirectionByItem(feat.normal || [0, 0, 1], feat);
      const axis = feat.cylinder && feat.cylinder.axis
        ? _transformDirectionByItem(feat.cylinder.axis, feat)
        : normal;
      return {
        center,
        radius,
        diameter,
        depth,
        axis,
        isHole: feat.cylinder ? feat.cylinder.isHole : (feat.isHole !== undefined ? feat.isHole : true),
        feature: feat
      };
    }
    if (ent.type === 'cylinder') {
      const c = ent.center ? _toVector3(ent.center) : ent.point.clone();
      const a = ent.axis ? _toVector3(ent.axis).normalize() : new THREE.Vector3(0, 0, 1);
      return {
        center: c,
        radius: ent.radius,
        diameter: ent.diameter,
        depth: ent.depth || 0,
        axis: a,
        isHole: ent.isHole !== undefined ? ent.isHole : true,
        feature: ent
      };
    }
    if (ent.subType === 'center' || ent.type === 'center' || (ent.feature && ent.feature.type === 'circle')) {
      const feat = ent.feature || {};
      const mat = _getFeatureMatrixWorld(ent);
      const scale = _getUniformScaleFromMatrix(mat);
      const c = ent.point ? ent.point.clone() : _transformPointByItem(feat.center || [0, 0, 0], ent);
      const r = (feat.radius || (feat.cylinder ? feat.cylinder.radius : 0)) * scale;
      const d = (feat.diameter || (feat.cylinder ? feat.cylinder.diameter : r * 2)) * scale;
      const depth = (feat.depth || (feat.cylinder ? feat.cylinder.depth : 0)) * scale;
      const a = _transformDirectionByItem(feat.axis || feat.normal || [0, 0, 1], ent);
      return {
        center: c,
        radius: r,
        diameter: d,
        depth,
        axis: a,
        isHole: feat.isHole !== undefined ? feat.isHole : true,
        feature: feat
      };
    }
    return null;
  }

  function isSurfaceTarget(t) {
    return !!(t && (t.type === 'surface' || t.subType === 'surface') && t.type !== 'cylinder');
  }

  function isPurePointTarget(t) {
    return !!(t && (t.type === 'point' || t.type === 'corner' || t.type === 'midpoint' || t.type === 'center') && t.subType !== 'surface' && t.type !== 'cylinder');
  }

  function isPointTarget(t) {
    return !!(t && (t.type === 'point' || t.type === 'corner' || t.type === 'midpoint' || t.type === 'center' || t.subType === 'surface' || t.type === 'surface') && t.type !== 'cylinder');
  }

  // =========================================================================
  // Closest Points Between Two Finite 3D Line Segments (Skew Line-to-Line Math)
  // =========================================================================
  function _closestPointsBetweenSegments(p1, q1, p2, q2) {
    const d1 = q1.clone().sub(p1);
    const d2 = q2.clone().sub(p2);
    const r = p1.clone().sub(p2);
    const a = d1.dot(d1);
    const e = d2.dot(d2);
    const f = d2.dot(r);
    const EPS = 1e-10;

    let s = 0, t = 0;
    if (a <= EPS && e <= EPS) {
      return { pointA: p1.clone(), pointB: p2.clone(), distance: p1.distanceTo(p2) };
    }
    if (a <= EPS) {
      t = Math.max(0, Math.min(1, f / e));
    } else {
      const c = d1.dot(r);
      if (e <= EPS) {
        s = Math.max(0, Math.min(1, -c / a));
      } else {
        const b = d1.dot(d2);
        const denom = a * e - b * b;
        if (denom > EPS) {
          s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
        } else {
          s = 0;
        }
        t = (b * s + f) / e;
        if (t < 0) {
          t = 0;
          s = Math.max(0, Math.min(1, -c / a));
        } else if (t > 1) {
          t = 1;
          s = Math.max(0, Math.min(1, (b - c) / a));
        }
      }
    }

    const pointA = p1.clone().addScaledVector(d1, s);
    const pointB = p2.clone().addScaledVector(d2, t);
    return { pointA, pointB, distance: pointA.distanceTo(pointB) };
  }

  // =========================================================================
  // Canonical Pin Value Formatting & Live Unit Refresh
  // =========================================================================
  function _formatCanonicalPinText(canonical, fallbackText) {
    if (!canonical) return fallbackText || '';
    switch (canonical.kind) {
      case 'length': {
        const pfx = canonical.prefix ? `${canonical.prefix}: ` : '';
        return `${pfx}${_formatDim(canonical.distanceMm)}`;
      }
      case 'circle': {
        const base = `Ø ${_formatDim(canonical.diameterMm)} (R ${_formatDim(canonical.radiusMm)})`;
        return canonical.depthMm > 0 ? `${base} • D ${_formatDim(canonical.depthMm)}` : base;
      }
      case 'arc':
        return `R ${_formatDim(canonical.radiusMm)} (Ø ${_formatDim(canonical.diameterMm)})`;
      case 'area':
        return canonical.areaMm2 > 0.01 ? `Area: ${_formatArea(canonical.areaMm2)}` : `Face (${canonical.orient || 'Planar'})`;
      case 'angle':
        return canonical.distanceMm > 1e-3
          ? `∠ ${canonical.angleDeg.toFixed(1)}° | Min: ${_formatDim(canonical.distanceMm)}`
          : `∠ ${canonical.angleDeg.toFixed(1)}°`;
      case 'point':
        return `(${_formatCoord(canonical.coordsMm[0])}, ${_formatCoord(canonical.coordsMm[1])}, ${_formatCoord(canonical.coordsMm[2])})`;
      default:
        return typeof canonical.distanceMm === 'number' ? _formatDim(canonical.distanceMm) : (fallbackText || '');
    }
  }

  function refreshPinnedUnits() {
    for (let i = 0; i < pinnedMeasurements.length; i++) {
      const pin = pinnedMeasurements[i];
      if (!pin.canonical) continue;
      const updatedText = _formatCanonicalPinText(pin.canonical, pin.valueText);
      pin.valueText = updatedText;

      if (pin.badgeEl) {
        pin.badgeEl.innerText = updatedText;
      }

      if (pin.group) {
        // Replace old sprite with freshly rendered unit text
        const oldSprite = pin.group.children.find(c => c && c.isSprite);
        if (oldSprite) {
          pin.group.remove(oldSprite);
          _disposeObject3D(oldSprite);
        }
        const newSprite = _createSafeTextSprite(updatedText);
        if (newSprite) {
          newSprite.position.copy(pin.anchorPoint);
          newSprite.renderOrder = 1001;
          pin.group.add(newSprite);
        }
      }
    }
    _renderPinnedListDom();

    if (isBoundingEnvelopeActive) {
      _rebuildBoundingEnvelope();
    }
    _requestRender();
  }

  // =========================================================================
  // Multi-Dimension Pinning Subsystem
  // =========================================================================
  function _ensurePinnedGroup() {
    const mg = _getMeasureGroup();
    if (!pinnedMeasureGroup) {
      pinnedMeasureGroup = new THREE.Group();
      pinnedMeasureGroup.name = 'pinned_measure_group';
    }
    if (mg && pinnedMeasureGroup.parent !== mg) {
      mg.add(pinnedMeasureGroup);
    }
    return pinnedMeasureGroup;
  }

  function _ensureControlsHook() {
    if (controlsChangeHooked) return;
    const ctrl = _getControls();
    if (ctrl && typeof ctrl.addEventListener === 'function') {
      ctrl.addEventListener('change', updatePinnedBadgePositions);
      controlsChangeHooked = true;
    }
  }

  function _ensureCadStoreHook() {
    if (cadStoreHooked) return;
    const store = _getCadStore();
    if (!store) return;
    store.on('unitChanged', refreshPinnedUnits);
    store.on('explodeChanged', () => {
      updatePinnedBadgePositions();
      if (isBoundingEnvelopeActive) _rebuildBoundingEnvelope();
    });
    store.on('visibilityChanged', () => {
      if (isBoundingEnvelopeActive) _rebuildBoundingEnvelope();
    });
    cadStoreHooked = true;
  }

  function updatePinnedBadgePositions() {
    const cam = _getCamera();
    const rend = _getRenderer();
    let rect = {
      left: 0,
      top: 0,
      width: (typeof window !== 'undefined' && window.innerWidth) || 800,
      height: (typeof window !== 'undefined' && window.innerHeight) || 600
    };
    if (rend && rend.domElement && typeof rend.domElement.getBoundingClientRect === 'function') {
      const r = rend.domElement.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) rect = r;
    }

    for (let i = 0; i < pinnedMeasurements.length; i++) {
      const pin = pinnedMeasurements[i];
      if (!pin.anchorPoint) continue;
      let x = 0, y = 0, visible = false;
      if (cam) {
        const proj = pin.anchorPoint.clone().project(cam);
        visible = proj.z >= -1 && proj.z <= 1;
        x = (proj.x * 0.5 + 0.5) * rect.width;
        y = (-proj.y * 0.5 + 0.5) * rect.height;
      }
      pin.screenPos = { x, y, visible };
      if (pin.badgeEl && pin.badgeEl.style) {
        pin.badgeEl.style.display = visible ? 'inline-flex' : 'none';
        pin.badgeEl.style.left = `${Math.round(x)}px`;
        pin.badgeEl.style.top = `${Math.round(y)}px`;
      }
    }
  }

  function _renderPinnedListDom() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
    const listEl = document.getElementById('measure-pins-list');
    if (!listEl) return;

    if (pinnedMeasurements.length === 0) {
      listEl.innerHTML = '<div class="measure-pins-empty">No pinned dimensions yet</div>';
      return;
    }

    listEl.innerHTML = pinnedMeasurements.map(pin => `
      <div class="measure-pin-item" data-pin-id="${_escapeHtml(pin.id)}">
        <div class="measure-pin-meta">
          <span class="measure-pin-title">${_escapeHtml(pin.title || 'Dimension')}</span>
          <span class="measure-pin-value">${_escapeHtml(pin.valueText || '')}</span>
        </div>
        <button type="button" class="measure-pin-remove" data-pin-id="${_escapeHtml(pin.id)}" title="Remove pin" aria-label="Remove pin">✕</button>
      </div>
    `).join('');

    if (typeof listEl.querySelectorAll === 'function') {
      listEl.querySelectorAll('.measure-pin-remove').forEach(btn => {
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const id = btn.getAttribute('data-pin-id');
          if (id) removePinnedMeasurement(id);
        });
      });
    }
  }

  function _createPinBadgeElement(pin) {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || typeof document.createElement !== 'function') return null;
    const container = document.getElementById('canvas-container');
    if (!container || typeof container.appendChild !== 'function') return null;
    const badge = document.createElement('div');
    badge.className = 'measure-pin-badge';
    badge.setAttribute('data-pin-id', pin.id);
    badge.style.position = 'absolute';
    badge.style.pointerEvents = 'none';
    badge.style.transform = 'translate(-50%, -120%)';
    badge.style.zIndex = '25';
    badge.innerText = pin.valueText || pin.title || '';
    container.appendChild(badge);
    return badge;
  }

  function pinMeasurement(customData) {
    _ensureCadStoreHook();
    const src = customData || lastActiveMeasurement;
    if (!src) return null;

    const points = Array.isArray(src.points)
      ? src.points.map(_toVector3).filter(Boolean)
      : [];
    let anchor = _toVector3(src.anchorPoint);
    if (!anchor) {
      if (points.length >= 2) {
        anchor = points[0].clone().add(points[1]).multiplyScalar(0.5);
      } else if (points.length === 1) {
        anchor = points[0].clone();
      } else {
        anchor = new THREE.Vector3();
      }
    }

    const id = `pin-${++pinCounter}`;
    const colorHex = src.color !== undefined ? src.color : 0xf59e0b;
    const canonical = src.canonical
      ? Object.assign({}, src.canonical)
      : (typeof src.distanceMm === 'number'
        ? { kind: 'length', distanceMm: src.distanceMm, prefix: src.prefix || '' }
        : null);

    const valueText = src.valueText ||
      (canonical ? _formatCanonicalPinText(canonical, '') : (rootScope && rootScope.currentMeasuredValue) || '');
    const title = src.title || 'Pinned Dimension';

    const pinGroup = new THREE.Group();
    pinGroup.name = `pinned_measure_${id}`;
    pinGroup.userData = { pinId: id };

    const cam = _getCamera();
    const distForScale = cam ? cam.position.distanceTo(anchor) : _getModelDistance();
    const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
    const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
    const worldPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.max(distForScale, 1)) / winH;
    const pinRadius = Math.max(worldPerPx * 6.5, 0.05);

    const sharedGeom = _getSharedPinSphereGeom();
    points.forEach(pt => {
      const mat = new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false });
      const marker = new THREE.Mesh(sharedGeom, mat);
      marker.position.copy(pt);
      marker.scale.set(pinRadius, pinRadius, pinRadius);
      marker.renderOrder = 999;
      marker.userData = { isScreenScaled: true, screenPixelRadius: 6.5 };
      pinGroup.add(marker);
    });

    if (points.length >= 2) {
      const lineGeom = new THREE.BufferGeometry().setFromPoints(points);
      const lineMat = new THREE.LineBasicMaterial({ color: colorHex, linewidth: 2, depthTest: false });
      const line = new THREE.Line(lineGeom, lineMat);
      line.renderOrder = 998;
      pinGroup.add(line);
    }

    const sprite = _createSafeTextSprite(valueText);
    if (sprite) {
      sprite.position.copy(anchor);
      sprite.renderOrder = 1001;
      pinGroup.add(sprite);
    }

    const rootGroup = _ensurePinnedGroup();
    rootGroup.add(pinGroup);

    const pin = {
      id,
      type: src.type || 'distance',
      title,
      valueText,
      distanceMm: typeof src.distanceMm === 'number' ? src.distanceMm : null,
      canonical,
      points,
      anchorPoint: anchor,
      color: colorHex,
      group: pinGroup,
      badgeEl: null,
      screenPos: { x: 0, y: 0, visible: false }
    };
    pin.badgeEl = _createPinBadgeElement(pin);

    pinnedMeasurements.push(pin);
    _ensureControlsHook();
    updatePinnedBadgePositions();
    _renderPinnedListDom();
    _requestRender();
    return pin;
  }

  function removePinnedMeasurement(id) {
    const idx = pinnedMeasurements.findIndex(p => p.id === id);
    if (idx === -1) return false;
    const pin = pinnedMeasurements[idx];
    if (pin.group && pin.group.parent) {
      pin.group.parent.remove(pin.group);
    }
    _disposeObject3D(pin.group);
    if (pin.badgeEl && pin.badgeEl.parentNode) {
      pin.badgeEl.parentNode.removeChild(pin.badgeEl);
    }
    pinnedMeasurements.splice(idx, 1);
    _renderPinnedListDom();
    _requestRender();
    return true;
  }

  function clearPinnedMeasurements() {
    for (let i = 0; i < pinnedMeasurements.length; i++) {
      const pin = pinnedMeasurements[i];
      if (pin.group && pin.group.parent) {
        pin.group.parent.remove(pin.group);
      }
      _disposeObject3D(pin.group);
      if (pin.badgeEl && pin.badgeEl.parentNode) {
        pin.badgeEl.parentNode.removeChild(pin.badgeEl);
      }
    }
    pinnedMeasurements = [];
    _renderPinnedListDom();
    _requestRender();
  }

  function getPinnedMeasurements() {
    return pinnedMeasurements.map(p => ({
      id: p.id,
      type: p.type,
      title: p.title,
      valueText: p.valueText,
      distanceMm: p.distanceMm,
      canonical: p.canonical ? Object.assign({}, p.canonical) : null,
      points: p.points.map(pt => pt.clone()),
      anchorPoint: p.anchorPoint.clone(),
      color: p.color,
      screenPos: p.screenPos ? Object.assign({}, p.screenPos) : null
    }));
  }

  // =========================================================================
  // BVH Helpers, Wall Thickness & Minimum Body Clearance
  // =========================================================================
  function _ensureGeometryBVH(mesh) {
    if (!mesh || !mesh.geometry) return null;
    if (mesh.geometry.boundsTree) return mesh.geometry.boundsTree;
    if (rootScope && rootScope.MeshBVHLib && typeof rootScope.MeshBVHLib.MeshBVH === 'function') {
      mesh.geometry.boundsTree = new rootScope.MeshBVHLib.MeshBVH(mesh.geometry);
      return mesh.geometry.boundsTree;
    }
    if (typeof MeshBVHLib !== 'undefined' && MeshBVHLib && typeof MeshBVHLib.MeshBVH === 'function') {
      mesh.geometry.boundsTree = new MeshBVHLib.MeshBVH(mesh.geometry);
      return mesh.geometry.boundsTree;
    }
    return null;
  }

  function _collectCandidateMeshes(targetMesh) {
    if (targetMesh) return [targetMesh];
    const mg = _getModelGroup();
    const meshes = [];
    if (mg && typeof mg.traverse === 'function') {
      mg.traverse(child => {
        if (child.isMesh && child.name !== 'solidworks_edges' && child.visible) {
          meshes.push(child);
        }
      });
    }
    return meshes;
  }

  function _resetSubModes(exceptMode) {
    if (exceptMode !== 'wall') isWallThicknessMode = false;
    if (exceptMode !== 'clearance') { isClearanceMode = false; clearanceSelectedMeshes = []; }
    if (exceptMode !== 'angle3pt') { isThreePointAngleMode = false; threePointBuffer = []; }
    if (exceptMode !== 'arc3pt') { isArcRadiusMode = false; arcPointBuffer = []; }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const btnWall = document.getElementById('btn-measure-wall');
      const btnClear = document.getElementById('btn-measure-clearance');
      const btnAngle = document.getElementById('btn-measure-angle3pt');
      const btnArc = document.getElementById('btn-measure-arc');
      if (btnWall) btnWall.classList.toggle('active', isWallThicknessMode);
      if (btnClear) btnClear.classList.toggle('active', isClearanceMode);
      if (btnAngle) btnAngle.classList.toggle('active', isThreePointAngleMode);
      if (btnArc) btnArc.classList.toggle('active', isArcRadiusMode);
    }
  }

  function toggleWallThicknessMode(enable) {
    isWallThicknessMode = (enable !== undefined) ? !!enable : !isWallThicknessMode;
    if (isWallThicknessMode) {
      _resetSubModes('wall');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
    } else {
      _resetSubModes(null);
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      if (isWallThicknessMode && titleEl) titleEl.innerText = '🧱 Wall Thickness Probe';
      if (isWallThicknessMode && distEl) distEl.innerText = 'Click any surface to probe thickness';
    }
    return isWallThicknessMode;
  }

  function measureWallThickness(hitPoint, faceNormal, targetMesh) {
    const entry = _toVector3(hitPoint);
    const nVec = _toVector3(faceNormal);
    if (!entry || !nVec || nVec.lengthSq() < 1e-12) return null;

    const normal = nVec.clone().normalize();
    const inwardDir = normal.clone().negate();
    const meshes = _collectCandidateMeshes(targetMesh);
    if (meshes.length === 0) return null;

    // Scale-relative inward ray start offset so micro parts and large assemblies both avoid self-hits
    let refDiag = _getModelBoundingRadius() * 2;
    if (targetMesh) {
      const tb = new THREE.Box3().setFromObject(targetMesh);
      if (!tb.isEmpty()) refDiag = tb.min.distanceTo(tb.max);
    }
    const rayOffset = Math.min(0.05, Math.max(refDiag * 1e-4, 1e-3));
    const origin = entry.clone().addScaledVector(inwardDir, rayOffset);

    let bestExitPoint = null;
    let bestDist = Infinity;
    let bestMesh = null;

    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i];
      mesh.updateMatrixWorld(true);
      const bvh = _ensureGeometryBVH(mesh);

      if (bvh && typeof bvh.raycastFirst === 'function') {
        const invMat = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
        const localRay = new THREE.Ray(origin.clone(), inwardDir.clone()).applyMatrix4(invMat);
        localRay.direction.normalize();
        const hit = bvh.raycastFirst(localRay, THREE.DoubleSide);
        if (hit && hit.point) {
          const worldHit = hit.point.clone().applyMatrix4(mesh.matrixWorld);
          if (!_isPointClippedBySection(worldHit)) {
            const thickness = entry.distanceTo(worldHit);
            if (thickness > rayOffset && thickness < bestDist) {
              bestDist = thickness;
              bestExitPoint = worldHit;
              bestMesh = mesh;
            }
          }
        }
      } else {
        const raycaster = new THREE.Raycaster(origin, inwardDir, 0, Infinity);
        const origSide = mesh.material ? mesh.material.side : THREE.FrontSide;
        if (mesh.material) mesh.material.side = THREE.DoubleSide;
        const hits = raycaster.intersectObject(mesh, false);
        if (mesh.material) mesh.material.side = origSide;
        if (hits && hits.length > 0) {
          for (let h = 0; h < hits.length; h++) {
            const worldHit = hits[h].point.clone();
            if (_isPointClippedBySection(worldHit)) continue;
            const thickness = entry.distanceTo(worldHit);
            if (thickness > rayOffset && thickness < bestDist) {
              bestDist = thickness;
              bestExitPoint = worldHit;
              bestMesh = mesh;
            }
            break;
          }
        }
      }
    }

    if (!bestExitPoint || !isFinite(bestDist)) return null;

    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (mg && cam) {
      clearMeasurement(false);
      drawPointPin(entry, 0xf59e0b);
      drawPointPin(bestExitPoint, 0xf59e0b);
      drawCADDimensionLine(entry, bestExitPoint, bestDist, `Wall: ${_formatDim(bestDist)}`);
    }

    const valueText = `Wall: ${_formatDim(bestDist)}`;
    if (rootScope) rootScope.currentMeasuredValue = valueText;
    lastActiveMeasurement = {
      type: 'wall-thickness',
      title: '🧱 Wall Thickness',
      valueText,
      distanceMm: bestDist,
      canonical: { kind: 'length', distanceMm: bestDist, prefix: 'Wall' },
      points: [entry.clone(), bestExitPoint.clone()],
      anchorPoint: entry.clone().add(bestExitPoint).multiplyScalar(0.5),
      color: 0xf59e0b
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = '🧱 Wall Thickness';
      if (distEl) distEl.innerText = _formatDim(bestDist);
      if (deltasEl) deltasEl.innerText = `Inward normal raycast across ${bestMesh && bestMesh.name ? bestMesh.name : 'body'}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return {
      thicknessMm: bestDist,
      entryPoint: entry.clone(),
      exitPoint: bestExitPoint.clone(),
      normal,
      mesh: bestMesh
    };
  }

  function toggleClearanceMode(enable) {
    isClearanceMode = (enable !== undefined) ? !!enable : !isClearanceMode;
    clearanceSelectedMeshes = [];
    if (isClearanceMode) {
      _resetSubModes('clearance');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
    } else {
      _resetSubModes(null);
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      if (isClearanceMode && titleEl) titleEl.innerText = '↔️ Min Body Clearance';
      if (isClearanceMode && distEl) distEl.innerText = 'Click 1st body/mesh';
    }
    return isClearanceMode;
  }

  function _sampleWorldSurfacePoints(mesh, maxSamples = 2500) {
    const geom = mesh.geometry;
    const pos = geom && geom.attributes ? geom.attributes.position : null;
    if (!pos || pos.count === 0) return [];

    const idx = geom.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
    const pts = [];
    const seen = new Set();

    function pushUnique(v) {
      const k = `${Math.round(v.x * 1e3)}_${Math.round(v.y * 1e3)}_${Math.round(v.z * 1e3)}`;
      if (!seen.has(k)) {
        seen.add(k);
        pts.push(v);
      }
    }

    // Vertices
    const vStride = Math.max(1, Math.floor(pos.count / maxSamples));
    for (let i = 0; i < pos.count; i += vStride) {
      pushUnique(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
    }

    // Face centroids & edge midpoints for improved face/edge refinement on coarse boxes/meshes
    if (triCount > 0 && pts.length < maxSamples) {
      const tStride = Math.max(1, Math.floor(triCount / Math.min(600, maxSamples)));
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      for (let t = 0; t < triCount; t += tStride) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
        pushUnique(a.clone().add(b).add(c).multiplyScalar(1 / 3));
        pushUnique(a.clone().add(b).multiplyScalar(0.5));
        pushUnique(b.clone().add(c).multiplyScalar(0.5));
        pushUnique(c.clone().add(a).multiplyScalar(0.5));
      }
    }
    return pts;
  }

  function _findActualIntersectionPoint(meshA, meshB, bvhA, bvhB) {
    const boxA = new THREE.Box3().setFromObject(meshA);
    const boxB = new THREE.Box3().setFromObject(meshB);
    const overlapBox = boxA.clone().intersect(boxB);
    const invA = new THREE.Matrix4().copy(meshA.matrixWorld).invert();
    const invB = new THREE.Matrix4().copy(meshB.matrixWorld).invert();
    const target = { point: new THREE.Vector3(), distance: Infinity, faceIndex: -1 };

    // 1. Sample points from meshA inside overlapBox and find exact contact with bvhB
    let bestD = Infinity;
    let bestPt = null;
    const ptsA = _sampleWorldSurfacePoints(meshA, 1000);
    for (let i = 0; i < ptsA.length; i++) {
      const p = ptsA[i];
      if (!overlapBox.isEmpty() && !overlapBox.containsPoint(p)) continue;
      if (typeof bvhB.closestPointToPoint === 'function') {
        const cp = bvhB.closestPointToPoint(p.clone().applyMatrix4(invB), target);
        if (cp && cp.point) {
          const wb = cp.point.clone().applyMatrix4(meshB.matrixWorld);
          const d = p.distanceTo(wb);
          if (d < bestD) {
            bestD = d;
            bestPt = p.clone().add(wb).multiplyScalar(0.5);
          }
        }
      }
    }

    // 2. Also test overlapBox center projected onto both surfaces via alternating projection
    if (!overlapBox.isEmpty() && typeof bvhA.closestPointToPoint === 'function' && typeof bvhB.closestPointToPoint === 'function') {
      let curA = overlapBox.getCenter(new THREE.Vector3());
      let curB = curA.clone();
      for (let iter = 0; iter < 6; iter++) {
        const cpB = bvhB.closestPointToPoint(curA.clone().applyMatrix4(invB), target);
        if (cpB && cpB.point) curB = cpB.point.clone().applyMatrix4(meshB.matrixWorld);
        const cpA = bvhA.closestPointToPoint(curB.clone().applyMatrix4(invA), target);
        if (cpA && cpA.point) curA = cpA.point.clone().applyMatrix4(meshA.matrixWorld);
      }
      const d = curA.distanceTo(curB);
      if (d < bestD) {
        bestD = d;
        bestPt = curA.clone().add(curB).multiplyScalar(0.5);
      }
    }

    if (bestPt) return bestPt;
    if (!overlapBox.isEmpty()) return overlapBox.getCenter(new THREE.Vector3());
    return new THREE.Vector3().setFromMatrixPosition(meshA.matrixWorld);
  }

  function measureMinClearance(meshA, meshB) {
    if (!meshA || !meshB || !meshA.geometry || !meshB.geometry) return null;
    meshA.updateMatrixWorld(true);
    meshB.updateMatrixWorld(true);

    const bvhA = _ensureGeometryBVH(meshA);
    const bvhB = _ensureGeometryBVH(meshB);

    let bestDist = Infinity;
    let bestPointA = null;
    let bestPointB = null;

    if (bvhA && bvhB && typeof bvhA.intersectsGeometry === 'function') {
      const matAtoB = new THREE.Matrix4().copy(meshA.matrixWorld).invert().multiply(meshB.matrixWorld);
      if (bvhA.intersectsGeometry(meshB.geometry, matAtoB)) {
        const hitPt = _findActualIntersectionPoint(meshA, meshB, bvhA, bvhB);
        bestDist = 0;
        bestPointA = hitPt.clone();
        bestPointB = hitPt.clone();
      }
    }

    if (bestDist > 0 && bvhA && bvhB && typeof bvhA.closestPointToPoint === 'function') {
      const invA = new THREE.Matrix4().copy(meshA.matrixWorld).invert();
      const invB = new THREE.Matrix4().copy(meshB.matrixWorld).invert();
      const target = { point: new THREE.Vector3(), distance: Infinity, faceIndex: -1 };

      const vertsA = _sampleWorldSurfacePoints(meshA, 2500);
      for (let i = 0; i < vertsA.length; i++) {
        const localAInB = vertsA[i].clone().applyMatrix4(invB);
        const cp = bvhB.closestPointToPoint(localAInB, target);
        if (cp && cp.point) {
          const worldB = cp.point.clone().applyMatrix4(meshB.matrixWorld);
          const d = vertsA[i].distanceTo(worldB);
          if (d < bestDist) {
            bestDist = d;
            bestPointA = vertsA[i].clone();
            bestPointB = worldB;
          }
        }
      }

      const vertsB = _sampleWorldSurfacePoints(meshB, 2500);
      for (let i = 0; i < vertsB.length; i++) {
        const localBInA = vertsB[i].clone().applyMatrix4(invA);
        const cp = bvhA.closestPointToPoint(localBInA, target);
        if (cp && cp.point) {
          const worldA = cp.point.clone().applyMatrix4(meshA.matrixWorld);
          const d = worldA.distanceTo(vertsB[i]);
          if (d < bestDist) {
            bestDist = d;
            bestPointA = worldA;
            bestPointB = vertsB[i].clone();
          }
        }
      }

      // Alternating projection refinement (8 iterations) for curved/face/edge-to-edge precision
      if (bestPointA && bestPointB) {
        for (let iter = 0; iter < 8; iter++) {
          const prevDist = bestDist;
          const cpB = bvhB.closestPointToPoint(bestPointA.clone().applyMatrix4(invB), target);
          if (cpB && cpB.point) bestPointB = cpB.point.clone().applyMatrix4(meshB.matrixWorld);
          const cpA = bvhA.closestPointToPoint(bestPointB.clone().applyMatrix4(invA), target);
          if (cpA && cpA.point) bestPointA = cpA.point.clone().applyMatrix4(meshA.matrixWorld);
          bestDist = bestPointA.distanceTo(bestPointB);
          if (Math.abs(prevDist - bestDist) < 1e-6) break;
        }
      }
    } else if (bestDist > 0) {
      const vertsA = _sampleWorldSurfacePoints(meshA, 800);
      const vertsB = _sampleWorldSurfacePoints(meshB, 800);
      for (let i = 0; i < vertsA.length; i++) {
        for (let j = 0; j < vertsB.length; j++) {
          const d = vertsA[i].distanceTo(vertsB[j]);
          if (d < bestDist) {
            bestDist = d;
            bestPointA = vertsA[i].clone();
            bestPointB = vertsB[j].clone();
          }
        }
      }
    }

    if (!bestPointA || !bestPointB || !isFinite(bestDist)) return null;

    const mg = _getMeasureGroup();
    const cam = _getCamera();
    if (mg) {
      clearMeasurement(false);
      if (cam) {
        drawPointPin(bestPointA, 0x34d399);
        drawPointPin(bestPointB, 0x34d399);
      }
      const geom = new THREE.BufferGeometry().setFromPoints([bestPointA, bestPointB]);
      const mat = new THREE.LineDashedMaterial({
        color: 0x34d399,
        dashSize: Math.max(_getModelDistance() * 0.02, 0.8),
        gapSize: Math.max(_getModelDistance() * 0.012, 0.4),
        linewidth: 2,
        depthTest: false
      });
      const clearanceLine = new THREE.Line(geom, mat);
      if (typeof clearanceLine.computeLineDistances === 'function') clearanceLine.computeLineDistances();
      clearanceLine.renderOrder = 999;
      clearanceLine.name = 'measure_element';
      mg.add(clearanceLine);

      const sprite = _createSafeTextSprite(`Clearance: ${_formatDim(bestDist)}`);
      if (sprite) {
        sprite.position.copy(bestPointA).add(bestPointB).multiplyScalar(0.5);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `Clearance: ${_formatDim(bestDist)}`;
    if (rootScope) rootScope.currentMeasuredValue = valueText;
    lastActiveMeasurement = {
      type: 'min-clearance',
      title: '↔️ Min Clearance',
      valueText,
      distanceMm: bestDist,
      canonical: { kind: 'length', distanceMm: bestDist, prefix: 'Clearance' },
      points: [bestPointA.clone(), bestPointB.clone()],
      anchorPoint: bestPointA.clone().add(bestPointB).multiplyScalar(0.5),
      color: 0x34d399
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = '↔️ Min Body Clearance';
      if (distEl) distEl.innerText = _formatDim(bestDist);
      if (deltasEl) deltasEl.innerText = `${meshA.name || 'Body A'} ↔ ${meshB.name || 'Body B'}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return {
      distanceMm: bestDist,
      pointA: bestPointA,
      pointB: bestPointB
    };
  }

  // =========================================================================
  // Pro Inspection Tool 1: 3-Point Angle Measurement
  // =========================================================================
  function toggleThreePointAngleMode(enable) {
    isThreePointAngleMode = (enable !== undefined) ? !!enable : !isThreePointAngleMode;
    threePointBuffer = [];
    if (isThreePointAngleMode) {
      _resetSubModes('angle3pt');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
    } else {
      _resetSubModes(null);
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      if (isThreePointAngleMode && titleEl) titleEl.innerText = '📐 3-Point Angle';
      if (isThreePointAngleMode && distEl) distEl.innerText = 'Click Point 1 (Leg A)';
    }
    return isThreePointAngleMode;
  }

  function measureThreePointAngle(pA, pVertex, pC) {
    const A = _toVector3(pA);
    const B = _toVector3(pVertex);
    const C = _toVector3(pC);
    if (!A || !B || !C) return null;

    const v1 = A.clone().sub(B);
    const v2 = C.clone().sub(B);
    const len1 = v1.length();
    const len2 = v2.length();
    if (len1 < 1e-6 || len2 < 1e-6) return null;

    const u1 = v1.clone().divideScalar(len1);
    const u2 = v2.clone().divideScalar(len2);
    const cosTheta = Math.max(-1, Math.min(1, u1.dot(u2)));
    const angleRad = Math.acos(cosTheta);
    const angleDeg = THREE.MathUtils.radToDeg(angleRad);
    const supplementDeg = 180.0 - angleDeg;

    const mg = _getMeasureGroup();
    if (mg) {
      clearMeasurement(false);
      drawPointPin(A, 0x38bdf8);
      drawPointPin(B, 0xf59e0b);
      drawPointPin(C, 0x34d399);

      const legsGeom = new THREE.BufferGeometry().setFromPoints([A, B, B, C]);
      const legsMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
      const legsLine = new THREE.LineSegments(legsGeom, legsMat);
      legsLine.renderOrder = 998;
      legsLine.name = 'measure_element';
      mg.add(legsLine);

      // Draw circular angle arc in the plane of (u1, u2)
      const arcRadius = Math.min(len1, len2) * 0.35;
      const planeNormal = new THREE.Vector3().crossVectors(u1, u2);
      const arcPts = [];
      let midArcPt = B.clone().addScaledVector(u1.clone().add(u2).normalize(), arcRadius);
      if (planeNormal.lengthSq() > 1e-10) {
        planeNormal.normalize();
        const ortho = new THREE.Vector3().crossVectors(planeNormal, u1).normalize();
        const segs = 24;
        for (let i = 0; i <= segs; i++) {
          const t = (i / segs) * angleRad;
          const pt = B.clone()
            .addScaledVector(u1, Math.cos(t) * arcRadius)
            .addScaledVector(ortho, Math.sin(t) * arcRadius);
          arcPts.push(pt);
          if (i === Math.floor(segs / 2)) midArcPt = pt.clone();
        }
        const arcGeom = new THREE.BufferGeometry().setFromPoints(arcPts);
        const arcMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, linewidth: 2, depthTest: false });
        const arcLine = new THREE.Line(arcGeom, arcMat);
        arcLine.renderOrder = 999;
        arcLine.name = 'measure_element';
        mg.add(arcLine);
      }

      const sprite = _createSafeTextSprite(`∠ ${angleDeg.toFixed(2)}°`);
      if (sprite) {
        sprite.position.copy(midArcPt);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `∠ ${angleDeg.toFixed(2)}°`;
    if (rootScope) rootScope.currentMeasuredValue = valueText;
    lastActiveMeasurement = {
      type: 'three-point-angle',
      title: '📐 3-Point Angle',
      valueText,
      distanceMm: null,
      canonical: { kind: 'angle', angleDeg },
      points: [A.clone(), B.clone(), C.clone()],
      anchorPoint: B.clone(),
      color: 0xf59e0b
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = '📐 3-Point Angle';
      if (distEl) distEl.innerText = `${angleDeg.toFixed(2)}°`;
      if (deltasEl) deltasEl.innerText = `Supplement: ${supplementDeg.toFixed(2)}° | Legs: ${_formatDim(len1)}, ${_formatDim(len2)}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return {
      angleDeg,
      angleRad,
      supplementDeg,
      leg1Mm: len1,
      leg2Mm: len2,
      vertex: B.clone()
    };
  }

  // =========================================================================
  // Pro Inspection Tool 2: Partial Arc / Fillet Radius (3-Point Circumcircle)
  // =========================================================================
  function toggleArcRadiusMode(enable) {
    isArcRadiusMode = (enable !== undefined) ? !!enable : !isArcRadiusMode;
    arcPointBuffer = [];
    if (isArcRadiusMode) {
      _resetSubModes('arc3pt');
      if (!_getIsMeasureActive()) toggleMeasureMode(true);
    } else {
      _resetSubModes(null);
    }
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      if (isArcRadiusMode && titleEl) titleEl.innerText = '⌒ Partial Arc / Fillet Radius';
      if (isArcRadiusMode && distEl) distEl.innerText = 'Click Point 1 on arc';
    }
    return isArcRadiusMode;
  }

  function measureThreePointArc(p1, p2, p3) {
    const A = _toVector3(p1);
    const B = _toVector3(p2);
    const C = _toVector3(p3);
    if (!A || !B || !C) return null;

    const a = B.clone().sub(A);
    const b = C.clone().sub(A);
    const abCross = new THREE.Vector3().crossVectors(a, b);
    const crossLenSq = abCross.lengthSq();
    if (crossLenSq < 1e-10) {
      _showToast('Points are collinear — select 3 non-collinear points on the arc');
      return null;
    }

    // Exact 3D circumcenter relative to A:
    // offset = (|b|^2 * (a x b) x a + |a|^2 * b x (a x b)) / (2 * |a x b|^2)
    const term1 = new THREE.Vector3().crossVectors(abCross, a).multiplyScalar(b.lengthSq());
    const term2 = new THREE.Vector3().crossVectors(b, abCross).multiplyScalar(a.lengthSq());
    const offset = term1.add(term2).divideScalar(2.0 * crossLenSq);

    const center = A.clone().add(offset);
    const radiusMm = offset.length();
    const diameterMm = radiusMm * 2.0;
    const normal = abCross.clone().normalize();

    // Compute oriented angles on circle plane from A through B to C
    const u = A.clone().sub(center).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    function angleOf(pt) {
      const rel = pt.clone().sub(center);
      let ang = Math.atan2(rel.dot(v), rel.dot(u));
      if (ang < 0) ang += Math.PI * 2;
      return ang;
    }
    const angB = angleOf(B);
    const angC = angleOf(C);
    const sweepRad = (angB <= angC) ? angC : (Math.PI * 2 - angC);
    const sweepDir = (angB <= angC) ? 1 : -1;
    const arcAngleDeg = THREE.MathUtils.radToDeg(sweepRad);
    const arcLengthMm = radiusMm * sweepRad;

    const mg = _getMeasureGroup();
    if (mg) {
      clearMeasurement(false);
      drawPointPin(A, 0x38bdf8);
      drawPointPin(B, 0x38bdf8);
      drawPointPin(C, 0x38bdf8);
      drawPointPin(center, 0xf59e0b);

      const segs = 36;
      const arcPts = [];
      for (let i = 0; i <= segs; i++) {
        const theta = sweepDir * (i / segs) * sweepRad;
        arcPts.push(center.clone().addScaledVector(u, Math.cos(theta) * radiusMm).addScaledVector(v, Math.sin(theta) * radiusMm));
      }
      const arcGeom = new THREE.BufferGeometry().setFromPoints(arcPts);
      const arcMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, linewidth: 2, depthTest: false });
      const arcLine = new THREE.Line(arcGeom, arcMat);
      arcLine.renderOrder = 998;
      arcLine.name = 'measure_element';
      mg.add(arcLine);

      const radGeom = new THREE.BufferGeometry().setFromPoints([center, B]);
      const radMat = new THREE.LineDashedMaterial({ color: 0x38bdf8, dashSize: 1.0, gapSize: 0.6, depthTest: false });
      const radLine = new THREE.Line(radGeom, radMat);
      if (typeof radLine.computeLineDistances === 'function') radLine.computeLineDistances();
      radLine.renderOrder = 998;
      radLine.name = 'measure_element';
      mg.add(radLine);

      const sprite = _createSafeTextSprite(`R ${_formatDim(radiusMm)} (Ø ${_formatDim(diameterMm)})`);
      if (sprite) {
        sprite.position.copy(B);
        sprite.renderOrder = 1001;
        sprite.name = 'measure_element';
        mg.add(sprite);
      }
    }

    const valueText = `R ${_formatDim(radiusMm)} (Ø ${_formatDim(diameterMm)})`;
    if (rootScope) rootScope.currentMeasuredValue = valueText;
    lastActiveMeasurement = {
      type: 'partial-arc',
      title: '⌒ Partial Arc / Fillet',
      valueText,
      distanceMm: radiusMm,
      canonical: { kind: 'arc', radiusMm, diameterMm, arcAngleDeg, arcLengthMm },
      points: [center.clone(), B.clone()],
      anchorPoint: B.clone(),
      color: 0xf59e0b
    };

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      const titleEl = document.getElementById('measure-card-title');
      const distEl = document.getElementById('measure-dist');
      const deltasEl = document.getElementById('measure-deltas');
      const extraEl = document.getElementById('measure-extra');
      if (card) card.style.display = 'flex';
      if (titleEl) titleEl.innerText = '⌒ Partial Arc / Fillet Radius';
      if (distEl) distEl.innerText = `R ${_formatDim(radiusMm)}`;
      if (deltasEl) deltasEl.innerText = `Diameter: Ø ${_formatDim(diameterMm)} | Sweep: ${arcAngleDeg.toFixed(1)}° | Arc: ${_formatDim(arcLengthMm)}`;
      if (extraEl) extraEl.style.display = 'none';
    }

    _requestRender();
    return {
      radiusMm,
      diameterMm,
      center,
      normal,
      arcAngleDeg,
      arcLengthMm
    };
  }

  // =========================================================================
  // Pro Inspection Tool 3: 3D Bounding Envelope Toggle
  // =========================================================================
  function _disposeBoundingEnvelope() {
    if (boundingEnvelopeGroup) {
      if (boundingEnvelopeGroup.parent) {
        boundingEnvelopeGroup.parent.remove(boundingEnvelopeGroup);
      }
      _disposeObject3D(boundingEnvelopeGroup);
      boundingEnvelopeGroup = null;
    }
    boundingEnvelopeBounds = null;
  }

  function _rebuildBoundingEnvelope() {
    _disposeBoundingEnvelope();
    const mg = _getMeasureGroup();
    const modelGrp = _getModelGroup();
    const bodies = _getModelBodies();

    const box = new THREE.Box3();
    if (bodies.length > 0) {
      for (let i = 0; i < bodies.length; i++) {
        const b = bodies[i];
        if (b && b.mesh && b.mesh.visible) {
          b.mesh.updateMatrixWorld(true);
          box.union(new THREE.Box3().setFromObject(b.mesh));
        }
      }
    } else if (modelGrp) {
      modelGrp.traverse(child => {
        if (child.isMesh && child.name !== 'solidworks_edges' && child.visible) {
          child.updateMatrixWorld(true);
          box.union(new THREE.Box3().setFromObject(child));
        }
      });
    }

    if (box.isEmpty()) return null;

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const diagonalMm = box.min.distanceTo(box.max);
    boundingEnvelopeBounds = {
      box: box.clone(),
      sizeMm: { x: size.x, y: size.y, z: size.z },
      center: center.clone(),
      diagonalMm
    };

    if (mg) {
      boundingEnvelopeGroup = new THREE.Group();
      boundingEnvelopeGroup.name = 'bounding_envelope_group';

      const boxGeom = new THREE.BoxGeometry(Math.max(size.x, 1e-4), Math.max(size.y, 1e-4), Math.max(size.z, 1e-4));
      const edgesGeom = new THREE.EdgesGeometry(boxGeom);
      boxGeom.dispose();

      const dashMat = new THREE.LineDashedMaterial({
        color: 0x38bdf8,
        dashSize: Math.max(diagonalMm * 0.025, 0.8),
        gapSize: Math.max(diagonalMm * 0.015, 0.5),
        transparent: true,
        opacity: 0.9,
        depthTest: false
      });
      const wire = new THREE.LineSegments(edgesGeom, dashMat);
      wire.position.copy(center);
      if (typeof wire.computeLineDistances === 'function') wire.computeLineDistances();
      wire.renderOrder = 995;
      boundingEnvelopeGroup.add(wire);

      const lblX = _createSafeTextSprite(`X: ${_formatDim(size.x)}`);
      if (lblX) {
        lblX.position.set(center.x, box.min.y, box.max.z);
        lblX.renderOrder = 1000;
        boundingEnvelopeGroup.add(lblX);
      }
      const lblY = _createSafeTextSprite(`Y: ${_formatDim(size.y)}`);
      if (lblY) {
        lblY.position.set(box.max.x, center.y, box.max.z);
        lblY.renderOrder = 1000;
        boundingEnvelopeGroup.add(lblY);
      }
      const lblZ = _createSafeTextSprite(`Z: ${_formatDim(size.z)}`);
      if (lblZ) {
        lblZ.position.set(box.max.x, box.min.y, center.z);
        lblZ.renderOrder = 1000;
        boundingEnvelopeGroup.add(lblZ);
      }

      mg.add(boundingEnvelopeGroup);
    }

    return boundingEnvelopeBounds;
  }

  function toggleBoundingEnvelope(enable) {
    _ensureCadStoreHook();
    isBoundingEnvelopeActive = (enable !== undefined) ? !!enable : !isBoundingEnvelopeActive;
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const btn = document.getElementById('btn-measure-envelope');
      if (btn) btn.classList.toggle('active', isBoundingEnvelopeActive);
    }

    if (!isBoundingEnvelopeActive) {
      _disposeBoundingEnvelope();
      _requestRender();
      return { active: false, box: null, sizeMm: null, center: null, diagonalMm: 0 };
    }

    const info = _rebuildBoundingEnvelope();
    _requestRender();
    if (!info) {
      isBoundingEnvelopeActive = false;
      return { active: false, box: null, sizeMm: null, center: null, diagonalMm: 0 };
    }
    return Object.assign({ active: true }, info);
  }

  // =========================================================================
  // Unified Click Dispatcher
  // =========================================================================
  function handleUnifiedClick(snap) {
    if (!snap) return;

    // 1. Wall Thickness Probe Mode
    if (isWallThicknessMode) {
      const hasValidNormal = snap.normal && typeof snap.normal.lengthSq === 'function' && snap.normal.lengthSq() > 1e-12;
      if (!snap.point || !hasValidNormal) {
        _showToast('Click a planar or curved surface (not a vertex or edge) to probe wall thickness');
        const distEl = typeof document !== 'undefined' && document.getElementById('measure-dist');
        if (distEl) distEl.innerText = 'Select a surface face (no face normal on vertex/edge)';
        return;
      }
      measureWallThickness(snap.point, snap.normal, snap.mesh || null);
      return;
    }

    // 2. Min Body Clearance Mode
    if (isClearanceMode) {
      const targetMesh = snap.mesh || _getFeatureMesh(snap);
      if (!targetMesh) return;
      if (clearanceSelectedMeshes.length === 0) {
        clearanceSelectedMeshes.push(targetMesh);
        const distEl = typeof document !== 'undefined' && document.getElementById('measure-dist');
        if (distEl) distEl.innerText = 'Click 2nd body/mesh';
        return;
      }
      if (targetMesh !== clearanceSelectedMeshes[0]) {
        const mA = clearanceSelectedMeshes[0];
        clearanceSelectedMeshes = [];
        measureMinClearance(mA, targetMesh);
      }
      return;
    }

    // 3. 3-Point Angle Mode
    if (isThreePointAngleMode) {
      const pt = getEntityOriginPoint(snap) || snap.point;
      if (!pt) return;
      threePointBuffer.push(pt.clone());
      drawPointPin(pt, threePointBuffer.length === 2 ? 0xf59e0b : 0x38bdf8);
      const distEl = typeof document !== 'undefined' && document.getElementById('measure-dist');
      if (threePointBuffer.length === 1) {
        if (distEl) distEl.innerText = 'Click Point 2 (Vertex)';
      } else if (threePointBuffer.length === 2) {
        if (distEl) distEl.innerText = 'Click Point 3 (Leg B)';
      } else if (threePointBuffer.length >= 3) {
        const [a, v, c] = threePointBuffer;
        threePointBuffer = [];
        measureThreePointAngle(a, v, c);
      }
      return;
    }

    // 4. 3-Point Partial Arc / Fillet Radius Mode
    if (isArcRadiusMode) {
      const pt = getEntityOriginPoint(snap) || snap.point;
      if (!pt) return;
      arcPointBuffer.push(pt.clone());
      drawPointPin(pt, 0x38bdf8);
      const distEl = typeof document !== 'undefined' && document.getElementById('measure-dist');
      if (arcPointBuffer.length === 1) {
        if (distEl) distEl.innerText = 'Click Point 2 (Midpoint on arc)';
      } else if (arcPointBuffer.length === 2) {
        if (distEl) distEl.innerText = 'Click Point 3 (End of arc)';
      } else if (arcPointBuffer.length >= 3) {
        const [a, b, c] = arcPointBuffer;
        arcPointBuffer = [];
        measureThreePointArc(a, b, c);
      }
      return;
    }

    const card = typeof document !== 'undefined' ? document.getElementById('measure-card') : null;
    const distEl = typeof document !== 'undefined' ? document.getElementById('measure-dist') : null;
    const deltasEl = typeof document !== 'undefined' ? document.getElementById('measure-deltas') : null;
    const extraEl = typeof document !== 'undefined' ? document.getElementById('measure-extra') : null;
    const angleEl = typeof document !== 'undefined' ? document.getElementById('measure-angle') : null;
    const titleEl = typeof document !== 'undefined' ? document.getElementById('measure-card-title') : null;

    if (card) card.style.display = 'flex';
    const selected = _getSelectedCadEntities();
    const mg = _getMeasureGroup();
    const cam = _getCamera();

    // =========================================================================
    // First-Click Single-Entity Inspection (Now Pinnable!)
    // =========================================================================
    if (selected.length === 0) {
      clearMeasurement(false);
      _getSelectedCadEntities().push(snap);

      if (snap.type === 'line' && snap.feature) {
        const feat = snap.feature;
        const wStart = _transformPointByItem(feat.start, feat);
        const wEnd = _transformPointByItem(feat.end, feat);
        const edgeLen = wStart.distanceTo(wEnd);
        drawCADDimensionLine(wStart, wEnd, edgeLen);

        const dx = Math.abs(wEnd.x - wStart.x);
        const dy = Math.abs(wEnd.y - wStart.y);
        const dz = Math.abs(wEnd.z - wStart.z);

        if (titleEl) titleEl.innerText = '📏 Straight Edge';
        if (distEl) distEl.innerText = _formatDim(edgeLen);
        if (deltasEl) deltasEl.innerHTML = `<span style="color:#e05656">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:#3eb86f">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:#4a9eed">ΔZ:</span> ${_formatCoord(dz)}`;
        if (extraEl) {
          extraEl.innerHTML = '<span style="color:#38bdf8; font-weight:600;">👉 Click 2nd Point, Edge, or Hole for dual dimension</span>';
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        const valTxt = _formatDim(edgeLen);
        if (rootScope) rootScope.currentMeasuredValue = valTxt;
        lastActiveMeasurement = {
          type: 'line',
          title: '📏 Straight Edge',
          valueText: valTxt,
          distanceMm: edgeLen,
          canonical: { kind: 'length', distanceMm: edgeLen, prefix: '' },
          points: [wStart.clone(), wEnd.clone()],
          anchorPoint: wStart.clone().add(wEnd).multiplyScalar(0.5)
        };
      } else if (isHoleEntity(snap)) {
        const hInfo = getHoleInfo(snap);
        drawPointPin(hInfo.center, 0x38bdf8);
        drawCADCircleAnnotation(hInfo.center, hInfo.radius, hInfo.diameter);
        if (snap.type === 'circle' && snap.feature) {
          drawCircleRing(snap.feature, 0x38bdf8);
        } else {
          draw3DCircleRing(hInfo.center, hInfo.axis, hInfo.radius, 0x38bdf8);
          drawCylinderAxisLine(hInfo.center, hInfo.axis, Math.max(hInfo.depth * 0.6, hInfo.radius * 1.5), 0x38bdf8);
        }

        const kind = hInfo.isHole ? '⭕ Cylindrical Hole' : '🔵 Cylindrical Shaft';
        const depthStr = hInfo.depth > 0 ? ` &nbsp;|&nbsp; Depth: <strong>${_formatDim(hInfo.depth)}</strong>` : '';
        if (titleEl) titleEl.innerText = kind;
        if (distEl) distEl.innerText = `Ø ${_formatDim(hInfo.diameter)}`;
        if (deltasEl) deltasEl.innerHTML = `Radius (R): <strong>${_formatDim(hInfo.radius)}</strong>${depthStr}`;
        if (extraEl) {
          extraEl.innerHTML = `Center: (${_formatCoord(hInfo.center.x)}, ${_formatCoord(hInfo.center.y)}, ${_formatCoord(hInfo.center.z)})<br><span style="color:#38bdf8; font-weight:600;">👉 Click 2nd Hole, Edge, or Face for dual dimension</span>`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';

        const valTxt = _formatCircleDim(hInfo.diameter, hInfo.radius);
        if (rootScope) rootScope.currentMeasuredValue = valTxt;
        lastActiveMeasurement = {
          type: snap.type === 'cylinder' ? 'cylinder' : 'circle',
          title: kind,
          valueText: valTxt,
          distanceMm: hInfo.diameter,
          canonical: { kind: 'circle', diameterMm: hInfo.diameter, radiusMm: hInfo.radius, depthMm: hInfo.depth },
          points: [hInfo.center.clone()],
          anchorPoint: hInfo.center.clone()
        };
      } else if (isPointTarget(snap) || isSurfaceTarget(snap)) {
        drawPointPin(snap.point, 0x38bdf8);

        if (isSurfaceTarget(snap)) {
          // Click-only connected-component BFS area when B-Rep area wasn't cached
          if (!(snap.areaMm2 > 0) && snap.mesh && snap.faceIndex !== undefined) {
            const locNorm = snap.localNormal || snap.normal;
            snap.areaMm2 = computeCoplanarArea(snap.mesh, snap.faceIndex, locNorm, snap.point);
          }

          const n = snap.normal ? snap.normal.clone().normalize() : new THREE.Vector3(0, 1, 0);
          let orient = '';
          if (Math.abs(n.z) > 0.85) orient = n.z > 0 ? 'Top (+Z)' : 'Bottom (-Z)';
          else if (Math.abs(n.y) > 0.85) orient = n.y > 0 ? 'Front (+Y)' : 'Back (-Y)';
          else if (Math.abs(n.x) > 0.85) orient = n.x > 0 ? 'Right (+X)' : 'Left (-X)';
          else orient = `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;

          const areaVal = snap.areaMm2 || 0;
          const areaStr = areaVal > 0.01 ? _formatArea(areaVal) : 'Solid Face';
          const faceBadgeText = areaVal > 0.01 ? `Area: ${_formatArea(areaVal)}` : `Face (${orient})`;

          const faceSprite = _createSafeTextSprite(faceBadgeText);
          if (faceSprite && mg) {
            const fov = (cam && typeof cam.fov === 'number') ? cam.fov : 45;
            const distToCam = cam ? cam.position.distanceTo(snap.point) : _getModelDistance();
            const winH = (typeof window !== 'undefined' && window.innerHeight) || 800;
            const worldPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.max(distToCam, 0.1)) / winH;
            faceSprite.position.copy(snap.point).addScaledVector(n, worldPerPx * 26);
            faceSprite.renderOrder = 1000;
            faceSprite.name = 'measure_element';
            mg.add(faceSprite);
          }

          if (titleEl) titleEl.innerText = '🟦 Planar Face Selected';
          if (distEl) distEl.innerText = areaVal > 0.01 ? `Area: ${areaStr}` : 'Planar Surface';
          if (deltasEl) deltasEl.innerHTML = `<span style="color:#38bdf8">Orientation:</span> <strong>${orient}</strong> &nbsp;|&nbsp; <span style="color:#94a3b8">Center: (${_formatCoord(snap.point.x)}, ${_formatCoord(snap.point.y)}, ${_formatCoord(snap.point.z)})</span>`;
          if (extraEl) {
            extraEl.innerHTML = '<span style="color:#38bdf8; font-weight:600;">👉 Select 2nd entity (Point, Edge, Hole, or Face) to measure distance or angle.</span>';
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';

          if (rootScope) rootScope.currentMeasuredValue = faceBadgeText;
          lastActiveMeasurement = {
            type: 'surface',
            title: '🟦 Planar Face',
            valueText: faceBadgeText,
            distanceMm: null,
            areaMm2: areaVal,
            canonical: { kind: 'area', areaMm2: areaVal, orient },
            points: [snap.point.clone()],
            anchorPoint: snap.point.clone()
          };
        } else {
          const sub = snap.subType === 'midpoint' ? 'Midpoint' : (snap.subType === 'center' ? 'Hole Center' : 'Point');
          const coordText = `(${_formatCoord(snap.point.x)}, ${_formatCoord(snap.point.y)}, ${_formatCoord(snap.point.z)})`;
          if (titleEl) titleEl.innerText = `📍 ${sub} 1 Selected`;
          if (distEl) distEl.innerText = coordText;
          if (deltasEl) deltasEl.innerHTML = '<span style="color:#38bdf8; font-weight:600;">👉 Click 2nd Point, Edge, or Hole to measure distance</span>';
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';

          if (rootScope) rootScope.currentMeasuredValue = coordText;
          lastActiveMeasurement = {
            type: 'point',
            title: `📍 ${sub}`,
            valueText: coordText,
            distanceMm: null,
            canonical: { kind: 'point', coordsMm: [snap.point.x, snap.point.y, snap.point.z] },
            points: [snap.point.clone()],
            anchorPoint: snap.point.clone()
          };
        }
      }
      _requestRender();
      return;
    }

    // =========================================================================
    // Second-Click Dual-Entity Precision Measurement
    // =========================================================================
    if (selected.length === 1) {
      const e1 = selected[0];
      const e2 = snap;

      if (isPointTarget(e1) && isPointTarget(e2) && e1.point && e2.point && e1.point.distanceTo(e2.point) < 0.001) {
        return;
      }

      clearMeasurement(false);
      let pinPoints = null;
      let pinCanonical = null;
      let pinDistanceMm = null;
      let valTxt = '';

      // 1. Hole + Hole (Center-to-Center Pitch & Through-Hole Depth)
      if (isHoleEntity(e1) && isHoleEntity(e2)) {
        const h1 = getHoleInfo(e1);
        const h2 = getHoleInfo(e2);
        const c1 = h1.center;
        const c2 = h2.center;
        const cDist = c1.distanceTo(c2);

        drawPointPin(c1, 0x38bdf8);
        if (e1.type === 'circle' && e1.feature) drawCircleRing(e1.feature, 0x38bdf8);
        else draw3DCircleRing(c1, h1.axis, h1.radius, 0x38bdf8);

        drawPointPin(c2, 0x34d399);
        if (e2.type === 'circle' && e2.feature) drawCircleRing(e2.feature, 0x34d399);
        else draw3DCircleRing(c2, h2.axis, h2.radius, 0x34d399);

        const dx = Math.abs(c2.x - c1.x);
        const dy = Math.abs(c2.y - c1.y);
        const dz = Math.abs(c2.z - c1.z);

        const axisDot = Math.abs(h1.axis.dot(h2.axis));
        const diffVec = c2.clone().sub(c1);
        const axialOffset = Math.abs(diffVec.dot(h1.axis));
        const radialOffset = diffVec.clone().addScaledVector(h1.axis, -diffVec.dot(h1.axis)).length();

        pinPoints = [c1.clone(), c2.clone()];

        if (axisDot > 0.95 && radialOffset < 0.15 && Math.abs(h1.radius - h2.radius) < 0.15 && axialOffset > 0.1) {
          drawCADDimensionLine(c1, c2, axialOffset, `Depth: ${_formatDim(axialOffset)}`);
          if (titleEl) titleEl.innerText = '⭕ Through-Hole Depth & Diameter';
          if (distEl) distEl.innerText = `Depth: ${_formatDim(axialOffset)}`;
          if (deltasEl) deltasEl.innerHTML = `Diameter: <strong>Ø ${_formatDim(h1.diameter)}</strong> &nbsp;|&nbsp; Radius: <strong>${_formatDim(h1.radius)}</strong>`;
          if (extraEl) {
            extraEl.innerHTML = 'THRU Hole verified: Top rim to Bottom rim';
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Depth: ${_formatDim(axialOffset)}`;
          pinDistanceMm = axialOffset;
          pinCanonical = { kind: 'length', distanceMm: axialOffset, prefix: 'Depth' };
        } else {
          const minDist = Math.max(0, cDist - h1.radius - h2.radius);
          const maxDist = cDist + h1.radius + h2.radius;

          drawCADDimensionLine(c1, c2, cDist, `Pitch: ${_formatDim(cDist)}`);

          // Use true radialOffset perpendicular to h1.axis (NOT hardcoded Math.hypot(dx, dy)!)
          let parallelNote = '';
          if (axisDot > 0.96 && axialOffset > 0.05) {
            parallelNote = ` &nbsp;|&nbsp; Planar Pitch: <strong>${_formatDim(radialOffset)}</strong> &nbsp;|&nbsp; Axial Offset: <strong>${_formatDim(axialOffset)}</strong>`;
          }

          if (titleEl) titleEl.innerText = '⭕ Center-to-Center Holes (Pitch)';
          if (distEl) distEl.innerText = `Pitch: ${_formatDim(cDist)}`;
          if (deltasEl) deltasEl.innerHTML = `<span style="color:#e05656">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:#3eb86f">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:#4a9eed">ΔZ:</span> ${_formatCoord(dz)}`;
          if (extraEl) {
            extraEl.innerHTML = `<strong>Min Gap:</strong> ${_formatDim(minDist)} &nbsp;|&nbsp; <strong>Max Gap:</strong> ${_formatDim(maxDist)}${parallelNote}<br><span style="color:#94a3b8">Hole 1: Ø ${_formatDim(h1.diameter)} &nbsp;|&nbsp; Hole 2: Ø ${_formatDim(h2.diameter)}</span>`;
            extraEl.style.display = 'block';
          }
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Pitch: ${_formatDim(cDist)}`;
          pinDistanceMm = cDist;
          pinCanonical = { kind: 'length', distanceMm: cDist, prefix: 'Pitch' };
        }
      }
      // 2. Hole + Surface
      else if ((isHoleEntity(e1) && isSurfaceTarget(e2)) || (isSurfaceTarget(e1) && isHoleEntity(e2))) {
        const hEnt = isHoleEntity(e1) ? e1 : e2;
        const sEnt = isHoleEntity(e1) ? e2 : e1;
        const hInfo = getHoleInfo(hEnt);
        const c = hInfo.center;
        const sPt = sEnt.point;
        const n = sEnt.normal.clone().normalize();

        const diff = c.clone().sub(sPt);
        const perpDist = Math.abs(diff.dot(n));
        const proj = c.clone().addScaledVector(n, -diff.dot(n));

        drawPointPin(sPt, 0x38bdf8);
        drawPointPin(c, 0x34d399);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, 0x34d399);
        else draw3DCircleRing(c, hInfo.axis, hInfo.radius, 0x34d399);

        drawCADDimensionLine(proj, c, perpDist, `Normal: ${_formatDim(perpDist)}`);

        if (titleEl) titleEl.innerText = '📏 Hole Center to Face';
        if (distEl) distEl.innerText = `Distance: ${_formatDim(perpDist)}`;
        if (deltasEl) deltasEl.innerHTML = `Perpendicular distance from Hole (Ø ${_formatDim(hInfo.diameter)}) to Face`;
        if (extraEl) {
          extraEl.innerHTML = `Surface Normal: [${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = `Normal: ${_formatDim(perpDist)}`;
        pinPoints = [proj.clone(), c.clone()];
        pinDistanceMm = perpDist;
        pinCanonical = { kind: 'length', distanceMm: perpDist, prefix: 'Normal' };
      }
      // 3. Hole + Line (Clamped to Segment Endpoints [0, 1])
      else if ((isHoleEntity(e1) && e2.type === 'line') || (e1.type === 'line' && isHoleEntity(e2))) {
        const hEnt = isHoleEntity(e1) ? e1 : e2;
        const lEnt = isHoleEntity(e1) ? e2 : e1;
        const hInfo = getHoleInfo(hEnt);
        const c = hInfo.center;
        const s = _transformPointByItem(lEnt.feature.start, lEnt.feature);
        const end = _transformPointByItem(lEnt.feature.end, lEnt.feature);
        const segVec = end.clone().sub(s);
        const segLenSq = segVec.lengthSq();
        const tClamped = segLenSq > 1e-12 ? Math.max(0, Math.min(1, c.clone().sub(s).dot(segVec) / segLenSq)) : 0;
        const proj = s.clone().addScaledVector(segVec, tClamped);
        const distToLine = c.distanceTo(proj);

        drawPointPin(c, 0x34d399);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, 0x34d399);
        else draw3DCircleRing(c, hInfo.axis, hInfo.radius, 0x34d399);

        if (mg) {
          const lineGeom = new THREE.BufferGeometry().setFromPoints([s, end]);
          const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
          const lineMesh = new THREE.Line(lineGeom, lineMat);
          lineMesh.renderOrder = 997;
          lineMesh.name = 'measure_element';
          mg.add(lineMesh);
        }

        drawCADDimensionLine(proj, c, distToLine, `Dist: ${_formatDim(distToLine)}`);

        if (titleEl) titleEl.innerText = '📏 Hole Center to Edge';
        if (distEl) distEl.innerText = _formatDim(distToLine);
        if (deltasEl) deltasEl.innerText = `Closest distance from Hole (Ø ${_formatDim(hInfo.diameter)}) to Edge segment`;
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(distToLine);
        pinPoints = [proj.clone(), c.clone()];
        pinDistanceMm = distToLine;
        pinCanonical = { kind: 'length', distanceMm: distToLine, prefix: '' };
      }
      // 4. Hole + Pure Point
      else if ((isHoleEntity(e1) && isPurePointTarget(e2)) || (isPurePointTarget(e1) && isHoleEntity(e2))) {
        const hEnt = isHoleEntity(e1) ? e1 : e2;
        const pEnt = isHoleEntity(e1) ? e2 : e1;
        const hInfo = getHoleInfo(hEnt);
        const c = hInfo.center;
        const pt = pEnt.point;
        const cDist = pt.distanceTo(c);
        const minDist = Math.max(0, cDist - hInfo.radius);
        const maxDist = cDist + hInfo.radius;

        drawPointPin(pt, 0x38bdf8);
        drawPointPin(c, 0x34d399);
        if (hEnt.type === 'circle' && hEnt.feature) drawCircleRing(hEnt.feature, 0x34d399);
        else draw3DCircleRing(c, hInfo.axis, hInfo.radius, 0x34d399);

        drawCADDimensionLine(pt, c, cDist, `Dist: ${_formatDim(cDist)}`);

        if (titleEl) titleEl.innerText = '⭕ Point to Hole Distance';
        if (distEl) distEl.innerText = `${_formatDim(cDist)} (Center)`;
        if (deltasEl) deltasEl.innerHTML = `Min: <strong>${_formatDim(minDist)}</strong> &nbsp;|&nbsp; Max: <strong>${_formatDim(maxDist)}</strong>`;
        if (extraEl) {
          extraEl.innerHTML = `Hole Diameter: Ø ${_formatDim(hInfo.diameter)} (R ${_formatDim(hInfo.radius)})`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(cDist);
        pinPoints = [pt.clone(), c.clone()];
        pinDistanceMm = cDist;
        pinCanonical = { kind: 'length', distanceMm: cDist, prefix: '' };
      }
      // 5. Surface + Surface (FIXED: perpendicular across gap proj2 -> e2.point!)
      else if (isSurfaceTarget(e1) && isSurfaceTarget(e2)) {
        const n1 = e1.normal.clone().normalize();
        const n2 = e2.normal.clone().normalize();
        const dot = Math.abs(n1.dot(n2));

        drawPointPin(e1.point, 0x38bdf8);
        drawPointPin(e2.point, 0x34d399);

        if (dot > 0.96) {
          const diff = e2.point.clone().sub(e1.point);
          const signedGap = diff.dot(n1);
          const gap = Math.abs(signedGap);
          // proj2 lies on plane 1 directly opposite e2.point; proj2 -> e2.point spans the exact perpendicular gap!
          const proj2 = e2.point.clone().addScaledVector(n1, -signedGap);
          drawCADDimensionLine(proj2, e2.point, gap, `Gap: ${_formatDim(gap)}`);

          if (titleEl) titleEl.innerText = '📏 Parallel Faces Distance';
          if (distEl) distEl.innerText = `Thickness / Gap: ${_formatDim(gap)}`;
          if (deltasEl) deltasEl.innerHTML = `Parallel Planes (Normal Match: ${(dot * 100).toFixed(1)}%)`;
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `Gap: ${_formatDim(gap)}`;
          pinPoints = [proj2.clone(), e2.point.clone()];
          pinDistanceMm = gap;
          pinCanonical = { kind: 'length', distanceMm: gap, prefix: 'Gap' };
        } else {
          const clamped = Math.max(-1, Math.min(1, n1.dot(n2)));
          const deg = THREE.MathUtils.radToDeg(Math.acos(clamped));
          drawCADDimensionLine(e1.point, e2.point, 0, `∠ ${deg.toFixed(1)}°`);

          if (titleEl) titleEl.innerText = '📐 Face-to-Face Angle';
          if (distEl) distEl.innerText = `Angle: ${deg.toFixed(1)}° (${(180 - deg).toFixed(1)}° suppl)`;
          if (deltasEl) deltasEl.innerHTML = `Normal 1: [${n1.x.toFixed(2)}, ${n1.y.toFixed(2)}, ${n1.z.toFixed(2)}]<br>Normal 2: [${n2.x.toFixed(2)}, ${n2.y.toFixed(2)}, ${n2.z.toFixed(2)}]`;
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';
          valTxt = `∠ ${deg.toFixed(1)}°`;
          pinPoints = [e1.point.clone(), e2.point.clone()];
          pinCanonical = { kind: 'angle', angleDeg: deg };
        }
      }
      // 6. Surface + Pure Point
      else if ((isSurfaceTarget(e1) && isPurePointTarget(e2)) || (isPurePointTarget(e1) && isSurfaceTarget(e2))) {
        const sEnt = isSurfaceTarget(e1) ? e1 : e2;
        const pEnt = isSurfaceTarget(e1) ? e2 : e1;
        const pt = pEnt.point;
        const sPt = sEnt.point;
        const n = sEnt.normal.clone().normalize();

        const diff = pt.clone().sub(sPt);
        const perpDist = Math.abs(diff.dot(n));
        const euclidDist = pt.distanceTo(sPt);
        const projPt = pt.clone().addScaledVector(n, -diff.dot(n));

        drawPointPin(sPt, 0x38bdf8);
        drawPointPin(pt, 0x34d399);
        drawPointPin(projPt, 0xf59e0b);
        drawCADDimensionLine(projPt, pt, perpDist, `Normal: ${_formatDim(perpDist)}`);

        if (titleEl) titleEl.innerText = '📐 Point to Face Measurement';
        if (distEl) distEl.innerText = `Perpendicular: ${_formatDim(perpDist)}`;
        if (deltasEl) deltasEl.innerHTML = `Direct 3D Distance: <strong>${_formatDim(euclidDist)}</strong>`;
        if (extraEl) {
          extraEl.innerHTML = `Surface Normal: [${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]`;
          extraEl.style.display = 'block';
        }
        if (angleEl) angleEl.style.display = 'none';
        valTxt = `Normal: ${_formatDim(perpDist)}`;
        pinPoints = [projPt.clone(), pt.clone()];
        pinDistanceMm = perpDist;
        pinCanonical = { kind: 'length', distanceMm: perpDist, prefix: 'Normal' };
      }
      // 7. Surface + Line
      else if ((isSurfaceTarget(e1) && e2.type === 'line') || (e1.type === 'line' && isSurfaceTarget(e2))) {
        const sEnt = isSurfaceTarget(e1) ? e1 : e2;
        const lEnt = isSurfaceTarget(e1) ? e2 : e1;
        const sPt = sEnt.point;
        const n = sEnt.normal.clone().normalize();
        const start = _transformPointByItem(lEnt.feature.start, lEnt.feature);
        const end = _transformPointByItem(lEnt.feature.end, lEnt.feature);
        const midEdge = start.clone().add(end).multiplyScalar(0.5);

        const diff = midEdge.clone().sub(sPt);
        const perpDist = Math.abs(diff.dot(n));
        const projEdgeMid = midEdge.clone().addScaledVector(n, -diff.dot(n));

        drawPointPin(sPt, 0x38bdf8);
        drawPointPin(midEdge, 0x34d399);
        drawCADDimensionLine(projEdgeMid, midEdge, perpDist, `Normal: ${_formatDim(perpDist)}`);

        if (titleEl) titleEl.innerText = '📏 Edge to Face Distance';
        if (distEl) distEl.innerText = `Distance: ${_formatDim(perpDist)}`;
        if (deltasEl) deltasEl.innerHTML = 'Perpendicular distance from Edge to Planar Face';
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = `Normal: ${_formatDim(perpDist)}`;
        pinPoints = [projEdgeMid.clone(), midEdge.clone()];
        pinDistanceMm = perpDist;
        pinCanonical = { kind: 'length', distanceMm: perpDist, prefix: 'Normal' };
      }
      // 8. Pure Point + Pure Point
      else if (isPurePointTarget(e1) && isPurePointTarget(e2)) {
        const p1 = e1.point;
        const p2 = e2.point;
        const dist = p1.distanceTo(p2);
        const dx = Math.abs(p2.x - p1.x);
        const dy = Math.abs(p2.y - p1.y);
        const dz = Math.abs(p2.z - p1.z);

        drawPointPin(p1, 0x38bdf8);
        drawPointPin(p2, 0x34d399);
        drawCADDimensionLine(p1, p2, dist);

        if (titleEl) titleEl.innerText = '📐 Point-to-Point Distance';
        if (distEl) distEl.innerText = _formatDim(dist);
        if (deltasEl) deltasEl.innerHTML = `<span style="color:#e05656">ΔX:</span> ${_formatCoord(dx)} &nbsp;<span style="color:#3eb86f">ΔY:</span> ${_formatCoord(dy)} &nbsp;<span style="color:#4a9eed">ΔZ:</span> ${_formatCoord(dz)}`;
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(dist);
        pinPoints = [p1.clone(), p2.clone()];
        pinDistanceMm = dist;
        pinCanonical = { kind: 'length', distanceMm: dist, prefix: '' };
      }
      // 9. Pure Point + Line (Clamped to Segment Endpoints [0, 1])
      else if ((isPurePointTarget(e1) && e2.type === 'line') || (e1.type === 'line' && isPurePointTarget(e2))) {
        const pEnt = isPurePointTarget(e1) ? e1 : e2;
        const lEnt = e1.type === 'line' ? e1 : e2;
        const pt = pEnt.point;
        const s = _transformPointByItem(lEnt.feature.start, lEnt.feature);
        const end = _transformPointByItem(lEnt.feature.end, lEnt.feature);
        const segVec = end.clone().sub(s);
        const segLenSq = segVec.lengthSq();
        const tClamped = segLenSq > 1e-12 ? Math.max(0, Math.min(1, pt.clone().sub(s).dot(segVec) / segLenSq)) : 0;
        const proj = s.clone().addScaledVector(segVec, tClamped);
        const distToLine = pt.distanceTo(proj);

        drawPointPin(pt, 0x38bdf8);
        if (mg) {
          const geom = new THREE.BufferGeometry().setFromPoints([s, end]);
          const lineMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
          const lineMesh = new THREE.Line(geom, lineMat);
          lineMesh.renderOrder = 997;
          lineMesh.name = 'measure_element';
          mg.add(lineMesh);
        }

        drawCADDimensionLine(proj, pt, distToLine, `Dist: ${_formatDim(distToLine)}`);

        if (titleEl) titleEl.innerText = '📏 Point to Edge Distance';
        if (distEl) distEl.innerText = _formatDim(distToLine);
        if (deltasEl) deltasEl.innerText = 'Closest distance from Point to Edge segment';
        if (extraEl) extraEl.style.display = 'none';
        if (angleEl) angleEl.style.display = 'none';
        valTxt = _formatDim(distToLine);
        pinPoints = [proj.clone(), pt.clone()];
        pinDistanceMm = distToLine;
        pinCanonical = { kind: 'length', distanceMm: distToLine, prefix: '' };
      }
      // 10. Line + Line (Parallel distance OR true 3D skew minimum distance + angle!)
      else if (e1.type === 'line' && e2.type === 'line') {
        const f1 = e1.feature;
        const f2 = e2.feature;
        const a0 = _transformPointByItem(f1.start, f1);
        const a1 = _transformPointByItem(f1.end, f1);
        const b0 = _transformPointByItem(f2.start, f2);
        const b1 = _transformPointByItem(f2.end, f2);

        const d1 = a1.clone().sub(a0).normalize();
        const d2 = b1.clone().sub(b0).normalize();
        const dot = Math.abs(d1.dot(d2));

        if (mg) {
          [[a0, a1], [b0, b1]].forEach(([s, e]) => {
            const geom = new THREE.BufferGeometry().setFromPoints([s, e]);
            const mat = new THREE.LineBasicMaterial({ color: 0x38bdf8, linewidth: 2, depthTest: false });
            const line = new THREE.Line(geom, mat);
            line.renderOrder = 997;
            line.name = 'measure_element';
            mg.add(line);
          });
        }

        if (dot > 0.98) {
          const v = b0.clone().sub(a0);
          const perp = v.clone().addScaledVector(d1, -v.dot(d1));
          const normalDist = perp.length();
          const perpStart = a0.clone().addScaledVector(d1, v.dot(d1) * 0.5);
          const perpEnd = perpStart.clone().add(perp);

          drawCADDimensionLine(perpStart, perpEnd, normalDist, `Dist: ${_formatDim(normalDist)}`);

          if (titleEl) titleEl.innerText = '📏 Parallel Edges Distance';
          if (distEl) distEl.innerText = _formatDim(normalDist);
          if (deltasEl) deltasEl.innerText = 'Perpendicular (Normal) distance between parallel edges';
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';
          valTxt = _formatDim(normalDist);
          pinPoints = [perpStart.clone(), perpEnd.clone()];
          pinDistanceMm = normalDist;
          pinCanonical = { kind: 'length', distanceMm: normalDist, prefix: '' };
        } else {
          const angleRad = Math.acos(Math.min(1, Math.max(-1, d1.dot(d2))));
          const angleDeg = THREE.MathUtils.radToDeg(angleRad);
          const skew = _closestPointsBetweenSegments(a0, a1, b0, b1);

          drawPointPin(skew.pointA, 0x38bdf8);
          drawPointPin(skew.pointB, 0x34d399);
          const labelTxt = skew.distance > 1e-3
            ? `∠ ${angleDeg.toFixed(1)}° | Min: ${_formatDim(skew.distance)}`
            : `∠ ${angleDeg.toFixed(1)}°`;
          drawCADDimensionLine(skew.pointA, skew.pointB, skew.distance, labelTxt);

          if (titleEl) titleEl.innerText = '📐 Skew / Intersecting Edges';
          if (distEl) distEl.innerText = labelTxt;
          if (deltasEl) deltasEl.innerText = `Min 3D Dist: ${_formatDim(skew.distance)} | Supplement: ${(180 - angleDeg).toFixed(1)}°`;
          if (extraEl) extraEl.style.display = 'none';
          if (angleEl) angleEl.style.display = 'none';
          valTxt = labelTxt;
          pinPoints = [skew.pointA.clone(), skew.pointB.clone()];
          pinDistanceMm = skew.distance;
          pinCanonical = { kind: 'angle', angleDeg, distanceMm: skew.distance };
        }
      }

      if (valTxt) {
        if (rootScope) rootScope.currentMeasuredValue = valTxt;
        const pts = pinPoints || [getEntityOriginPoint(e1), getEntityOriginPoint(e2)].filter(Boolean);
        const anchor = pts.length >= 2
          ? pts[0].clone().add(pts[1]).multiplyScalar(0.5)
          : (pts[0] ? pts[0].clone() : new THREE.Vector3());
        lastActiveMeasurement = {
          type: pinCanonical ? pinCanonical.kind : 'distance',
          title: titleEl ? titleEl.innerText : 'Measurement',
          valueText: valTxt,
          distanceMm: pinDistanceMm !== null ? pinDistanceMm : (pts.length >= 2 ? pts[0].distanceTo(pts[1]) : null),
          canonical: pinCanonical,
          points: pts,
          anchorPoint: anchor
        };
      }

      _setSelectedCadEntities([]);
      _requestRender();
    }
  }

  // =========================================================================
  // Clear & Toggle Lifecycle (Fixes toggleMeasureMode(false) Bug!)
  // =========================================================================
  function _clearActiveMeasurementInternal(showNotification, keepActiveUi) {
    if (rootScope) {
      rootScope.measurePoints = [];
      rootScope.selectedFeatures = [];
      rootScope.selectedCadEntities = [];
      rootScope.currentHoverFeature = null;
      rootScope.currentHoverTarget = null;
      rootScope.currentMeasuredValue = '';
    }
    clearanceSelectedMeshes = [];
    threePointBuffer = [];
    arcPointBuffer = [];
    lastActiveMeasurement = null;

    if (rootScope && rootScope.hoverEdgeMesh) rootScope.hoverEdgeMesh.visible = false;
    if (rootScope && rootScope.snapIndicator) rootScope.snapIndicator.visible = false;
    removeRubberband();

    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const tooltip = document.getElementById('measure-tooltip');
      if (tooltip) tooltip.style.display = 'none';
    }

    const mg = _getMeasureGroup();
    if (mg && Array.isArray(mg.children)) {
      const toRemove = [];
      for (let i = 0; i < mg.children.length; i++) {
        const child = mg.children[i];
        const isSnap = (rootScope && child === rootScope.snapIndicator);
        const isHover = (rootScope && child === rootScope.hoverEdgeMesh);
        const isPinned = (pinnedMeasureGroup && child === pinnedMeasureGroup);
        const isRubberband = (reusableRubberbandLine && child === reusableRubberbandLine);
        const isEnvelope = (boundingEnvelopeGroup && child === boundingEnvelopeGroup);
        if (!isSnap && !isHover && !isPinned && !isRubberband && !isEnvelope) {
          toRemove.push(child);
        }
      }
      for (let i = 0; i < toRemove.length; i++) {
        mg.remove(toRemove[i]);
        _disposeObject3D(toRemove[i]);
      }
    }

    if (keepActiveUi && _getIsMeasureActive()) {
      if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const card = document.getElementById('measure-card');
        const distEl = document.getElementById('measure-dist');
        const deltasEl = document.getElementById('measure-deltas');
        const extraEl = document.getElementById('measure-extra');
        const angleEl = document.getElementById('measure-angle');
        const titleEl = document.getElementById('measure-card-title');
        if (card) card.style.display = 'flex';
        if (titleEl) titleEl.innerText = '📐 Smart Measure';
        if (distEl) distEl.innerText = 'Select Point, Edge, or Hole';
        if (deltasEl) deltasEl.innerText = 'Hover over corners, midpoints, edges, or holes';
        if (extraEl) {
          extraEl.style.display = 'none';
          extraEl.innerHTML = '';
        }
        if (angleEl) angleEl.style.display = 'none';

        const btn = document.getElementById('btn-measure');
        if (btn) btn.classList.add('active');
        const container = document.getElementById('canvas-container');
        if (container) container.style.cursor = 'crosshair';
        const hintClear = document.getElementById('hint-measure-clear');
        if (hintClear) hintClear.style.display = 'inline';
      }
      if (showNotification) {
        _showToast('Measurement cleared — click to measure again');
      }
    }

    _requestRender();
  }

  function clearActiveMeasurement(showNotification = true) {
    // NEVER flip isMeasureActive from false -> true!
    _clearActiveMeasurementInternal(showNotification, _getIsMeasureActive());
  }

  function clearMeasurement(closeCard = true) {
    _clearActiveMeasurementInternal(false, !closeCard && _getIsMeasureActive());
    if (closeCard && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const card = document.getElementById('measure-card');
      if (card) card.style.display = 'none';
    }
  }

  function toggleMeasureMode(enable) {
    const nextActive = (enable !== undefined) ? !!enable : !_getIsMeasureActive();
    _setIsMeasureActive(nextActive);

    const hasDom = typeof document !== 'undefined' && typeof document.getElementById === 'function';
    const btn = hasDom ? document.getElementById('btn-measure') : null;
    const card = hasDom ? document.getElementById('measure-card') : null;
    const container = hasDom ? document.getElementById('canvas-container') : null;
    const tooltip = hasDom ? document.getElementById('measure-tooltip') : null;
    const hintClear = hasDom ? document.getElementById('hint-measure-clear') : null;

    if (nextActive) {
      if (btn) btn.classList.add('active');
      if (card) card.style.display = 'flex';
      if (container) container.style.cursor = 'crosshair';
      if (hintClear) hintClear.style.display = 'inline';
      _clearActiveMeasurementInternal(false, true);
    } else {
      _resetSubModes(null);
      if (btn) btn.classList.remove('active');
      if (card) card.style.display = 'none';
      if (tooltip) tooltip.style.display = 'none';
      if (container) container.style.cursor = 'default';
      if (hintClear) hintClear.style.display = 'none';
      _clearActiveMeasurementInternal(false, false);
    }
    return nextActive;
  }

  function initMeasureEngine() {
    _ensureCadStoreHook();
    _ensureControlsHook();
    _getSharedPinSphereGeom();
    if (_getMeasureGroup()) {
      _ensureRubberband();
    }
    isInitialized = true;
    return true;
  }

  // Auto-initialize subscriptions & reusable geometries safely on load
  initMeasureEngine();

  // =========================================================================
  // Clean Exports (API Namespace + Backwards-Compatible Window Bindings)
  // =========================================================================
  const api = {
    initMeasureEngine,
    createTextSprite,
    indexModelVertices,
    computeCoplanarArea,
    findSurfaceTarget,
    isPointOccluded,
    findSnapTarget,
    updateHoverEdgeGeometry,
    drawCircleRing,
    draw3DCircleRing,
    drawCylinderAxisLine,
    drawPointPin,
    drawCADDimensionLine,
    drawCADCircleAnnotation,
    getEntityOriginPoint,
    updateRubberband,
    removeRubberband,
    isHoleEntity,
    getHoleInfo,
    isSurfaceTarget,
    isPurePointTarget,
    isPointTarget,
    handleUnifiedClick,
    clearMeasurement,
    clearActiveMeasurement,
    toggleMeasureMode,
    pinMeasurement,
    removePinnedMeasurement,
    clearPinnedMeasurements,
    getPinnedMeasurements,
    updatePinnedBadgePositions,
    refreshPinnedUnits,
    measureWallThickness,
    toggleWallThicknessMode,
    measureMinClearance,
    toggleClearanceMode,
    toggleThreePointAngleMode,
    measureThreePointAngle,
    toggleArcRadiusMode,
    measureThreePointArc,
    toggleBoundingEnvelope,
    isMeasureActive: () => _getIsMeasureActive(),
    isInitialized: () => isInitialized
  };

  if (rootScope) {
    rootScope.MeasureEngine = api;
    // Backwards-compatible flat window bindings for callers in viewerApp.js & workbenchUiEngine.js
    const flatExports = [
      'initMeasureEngine', 'createTextSprite', 'indexModelVertices', 'computeCoplanarArea',
      'findSurfaceTarget', 'isPointOccluded', 'findSnapTarget', 'updateHoverEdgeGeometry',
      'drawCircleRing', 'draw3DCircleRing', 'drawCylinderAxisLine', 'drawPointPin',
      'drawCADDimensionLine', 'drawCADCircleAnnotation', 'getEntityOriginPoint',
      'updateRubberband', 'removeRubberband', 'isHoleEntity', 'getHoleInfo',
      'isSurfaceTarget', 'isPurePointTarget', 'isPointTarget', 'handleUnifiedClick',
      'clearMeasurement', 'clearActiveMeasurement', 'toggleMeasureMode',
      'pinMeasurement', 'removePinnedMeasurement', 'clearPinnedMeasurements',
      'getPinnedMeasurements', 'updatePinnedBadgePositions', 'refreshPinnedUnits',
      'measureWallThickness', 'toggleWallThicknessMode',
      'measureMinClearance', 'toggleClearanceMode',
      'toggleThreePointAngleMode', 'measureThreePointAngle',
      'toggleArcRadiusMode', 'measureThreePointArc', 'toggleBoundingEnvelope'
    ];
    for (let i = 0; i < flatExports.length; i++) {
      rootScope[flatExports[i]] = api[flatExports[i]];
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
