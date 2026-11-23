/**
 * QuickLook CAD Studio - Advanced CAD Analysis Engine (v3.0.0)
 * Wave 3 Industrial Engineering Overhaul:
 * - Unified Material Stack Manager (Draft / Overhang / Collision / RealView compose & restore in any order)
 * - Draft Angle Heatmap Shader (flat faces evaluated before undercut, inverse-transpose cofactor normals, gl_FrontFacing, InstancedMesh, full disposal)
 * - Zero-Copy GPU Overhang Heatmap Shader (instant slider updates, build-plate contact exclusion, area-weighted overhang %)
 * - O(N) Precomputed AABB + BVH Interference Detection with Mate Epsilon & Voxel Interior Volume Estimation
 * - Volumetric Tetrahedron Center of Mass (hidden-body skipping, unified kg/mm^3 density, synced gizmo & full disposal)
 * - Zero-String-Key TypedArray Manifold & Boundary Edge Analyzer
 */
(function () {
  'use strict';

  // =========================================================================
  // CadStore Bridge (Safe Fallback in Standalone Node Tests)
  // =========================================================================
  function _getCadStore() {
    if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.emit === 'function') {
      return window.CadStore;
    }
    return null;
  }

  function _emitAnalysisChange(mode, active) {
    const store = _getCadStore();
    if (store) {
      store.emit('analysisModeChanged', { mode, active });
      store.emit('renderRequested');
    }
    if (typeof window !== 'undefined' && typeof window.requestRender === 'function') {
      window.requestRender();
    }
  }

  // =========================================================================
  // Unified Material Stack Manager
  // Guarantees Draft, Overhang, Collision, and RealView toggled in ANY order
  // always restore the exact original PBR material cleanly.
  // =========================================================================
  const materialStacks = new WeakMap(); // mesh -> { baseMaterial, stack: Array<{ mode, material }> }
  const activeModeMeshes = new Map();   // mode -> Set<mesh>

  function _resolveMesh(bodyOrMesh) {
    if (!bodyOrMesh) return null;
    if (bodyOrMesh.isMesh) return bodyOrMesh;
    if (bodyOrMesh.mesh && bodyOrMesh.mesh.isMesh) return bodyOrMesh.mesh;
    return null;
  }

  function pushMaterialOverride(mode, bodyOrMesh, mat) {
    const mesh = _resolveMesh(bodyOrMesh);
    if (!mode || !mesh || !mat) return false;

    let entry = materialStacks.get(mesh);
    if (!entry) {
      entry = { baseMaterial: mesh.material, stack: [] };
      materialStacks.set(mesh, entry);
    }

    const existingIdx = entry.stack.findIndex(item => item.mode === mode);
    if (existingIdx !== -1) {
      entry.stack[existingIdx].material = mat;
    } else {
      entry.stack.push({ mode, material: mat });
    }

    mesh.material = entry.stack[entry.stack.length - 1].material;

    let modeSet = activeModeMeshes.get(mode);
    if (!modeSet) {
      modeSet = new Set();
      activeModeMeshes.set(mode, modeSet);
    }
    modeSet.add(mesh);
    return true;
  }

  function popMaterialOverride(mode, optionalBodyOrMesh) {
    if (!mode) return;
    const singleMesh = _resolveMesh(optionalBodyOrMesh);
    const modeSet = activeModeMeshes.get(mode);
    const targets = singleMesh ? [singleMesh] : (modeSet ? Array.from(modeSet) : []);

    for (let i = 0; i < targets.length; i++) {
      const mesh = targets[i];
      const entry = materialStacks.get(mesh);
      if (entry) {
        const idx = entry.stack.findIndex(item => item.mode === mode);
        if (idx !== -1) {
          entry.stack.splice(idx, 1);
        }
        if (entry.stack.length > 0) {
          mesh.material = entry.stack[entry.stack.length - 1].material;
        } else {
          mesh.material = entry.baseMaterial;
          materialStacks.delete(mesh);
        }
      }
      if (modeSet) modeSet.delete(mesh);
    }

    if (!singleMesh || (modeSet && modeSet.size === 0)) {
      activeModeMeshes.delete(mode);
    }
  }

  function getOriginalMaterial(bodyOrMesh) {
    const mesh = _resolveMesh(bodyOrMesh);
    if (!mesh) return null;
    const entry = materialStacks.get(mesh);
    return entry ? entry.baseMaterial : mesh.material;
  }

  // =========================================================================
  // Shared Module State
  // =========================================================================
  let isCollisionActive = false;
  let collisionResults = [];
  let collisionHighlightMeshes = [];
  let activeCollisionMat = null;

  let isComGizmoActive = false;
  let comGizmoGroup = null;
  let comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };

  let isDraftAngleActive = false;
  let currentPullVector = new THREE.Vector3(0, 0, 1);
  let currentPullReference = 'XY';
  let isPullFlipped = false;
  let draftThresholdDeg = 3.0;
  let isPickingDraftFace = false;
  let draftPullArrow = null;
  let activeDraftShaderMat = null;

  const REFERENCE_PLANES = {
    'XY': new THREE.Vector3(0, 0, 1),
    'YZ': new THREE.Vector3(1, 0, 0),
    'ZX': new THREE.Vector3(0, 1, 0)
  };

  // =========================================================================
  // 1. Interference & Collision Detection (O(N) AABBs, Mate Epsilon, True Volume)
  // =========================================================================
  const SURFACE_MATE_EPS = 1e-3; // 1 micron clearance epsilon to ignore flush zero-clearance assembly mates

  function _isPointInsideClosedMesh(worldPt, mesh, bvh, invMatrixWorld) {
    const localPt = worldPt.clone().applyMatrix4(invMatrixWorld);
    // Cast a ray in local space along a slightly tilted direction to minimize vertex/edge grazing
    const rayDir = new THREE.Vector3(0.976187, 0.195237, 0.097619).normalize();
    const ray = new THREE.Ray(localPt, rayDir);

    if (bvh && typeof bvh.raycast === 'function') {
      const hits = bvh.raycast(ray, THREE.DoubleSide);
      if (!hits || hits.length === 0) return false;
      // Count distinct positive-distance crossings (deduplicate shared triangle edges within 1e-5)
      hits.sort((a, b) => a.distance - b.distance);
      let crossings = 0;
      let lastDist = -1;
      for (let i = 0; i < hits.length; i++) {
        const d = hits[i].distance;
        if (d > 1e-5 && Math.abs(d - lastDist) > 1e-4) {
          crossings++;
          lastDist = d;
        }
      }
      return (crossings & 1) === 1;
    }

    const rc = new THREE.Raycaster(worldPt, rayDir, 1e-5, Infinity);
    const origSide = mesh.material ? mesh.material.side : THREE.FrontSide;
    if (mesh.material) mesh.material.side = THREE.DoubleSide;
    const hits = rc.intersectObject(mesh, false);
    if (mesh.material) mesh.material.side = origSide;
    if (!hits || hits.length === 0) return false;
    let crossings = 0;
    let lastDist = -1;
    for (let i = 0; i < hits.length; i++) {
      if (Math.abs(hits[i].distance - lastDist) > 1e-4) {
        crossings++;
        lastDist = hits[i].distance;
      }
    }
    return (crossings & 1) === 1;
  }

  /**
   * Estimates true volumetric intersection inside overlapBox via 3D interior grid sampling.
   * Returns { volumeMm3, interiorHits, aabbVolMm3 }.
   */
  function estimateTrueOverlapVolume(ctxA, ctxB, overlapBox) {
    const size = overlapBox.getSize(new THREE.Vector3());
    const aabbVol = size.x * size.y * size.z;
    if (aabbVol <= 0) {
      return { volumeMm3: 0, interiorHits: 0, aabbVolMm3: 0 };
    }

    const N = 8; // 8x8x8 = 512 interior cell centers
    const dx = size.x / N;
    const dy = size.y / N;
    const dz = size.z / N;
    const cellVol = dx * dy * dz;
    const pt = new THREE.Vector3();
    let hits = 0;

    for (let ix = 0; ix < N; ix++) {
      const px = overlapBox.min.x + (ix + 0.5) * dx;
      for (let iy = 0; iy < N; iy++) {
        const py = overlapBox.min.y + (iy + 0.5) * dy;
        for (let iz = 0; iz < N; iz++) {
          const pz = overlapBox.min.z + (iz + 0.5) * dz;
          pt.set(px, py, pz);
          if (_isPointInsideClosedMesh(pt, ctxA.mesh, ctxA.bvh, ctxA.invMatrixWorld) &&
              _isPointInsideClosedMesh(pt, ctxB.mesh, ctxB.bvh, ctxB.invMatrixWorld)) {
            hits++;
          }
        }
      }
    }

    return {
      volumeMm3: hits * cellVol,
      interiorHits: hits,
      aabbVolMm3: aabbVol
    };
  }

  /**
   * Checks whether two meshes with intersecting geometry truly penetrate (vs exact zero-clearance surface mate).
   */
  function _hasTrueSolidPenetration(ctxA, ctxB, overlapBox, volEst) {
    if (volEst.interiorHits > 0) return true;

    // For ultra-thin genuine overlaps smaller than 1 voxel cell, test slightly eroded transform
    // (pulling meshB vertices 2*SURFACE_MATE_EPS toward meshB's centroid):
    // A flush mate separates immediately, whereas a genuine solid penetration still intersects.
    if (ctxA.bvh && ctxB.geom) {
      const sizeB = ctxB.box.getSize(new THREE.Vector3());
      const minDimB = Math.min(sizeB.x, sizeB.y, sizeB.z);
      if (minDimB > SURFACE_MATE_EPS * 4) {
        const centerBWorld = ctxB.box.getCenter(new THREE.Vector3());
        const shrinkX = Math.max(0.95, 1.0 - (SURFACE_MATE_EPS * 2) / Math.max(sizeB.x, 1e-3));
        const shrinkY = Math.max(0.95, 1.0 - (SURFACE_MATE_EPS * 2) / Math.max(sizeB.y, 1e-3));
        const shrinkZ = Math.max(0.95, 1.0 - (SURFACE_MATE_EPS * 2) / Math.max(sizeB.z, 1e-3));

        const tNeg = new THREE.Matrix4().makeTranslation(-centerBWorld.x, -centerBWorld.y, -centerBWorld.z);
        const sMat = new THREE.Matrix4().makeScale(shrinkX, shrinkY, shrinkZ);
        const tPos = new THREE.Matrix4().makeTranslation(centerBWorld.x, centerBWorld.y, centerBWorld.z);
        const erodedWorldB = new THREE.Matrix4().multiplyMatrices(tPos, sMat).multiply(tNeg).multiply(ctxB.mesh.matrixWorld);
        const erodedAtoB = new THREE.Matrix4().multiplyMatrices(ctxA.invMatrixWorld, erodedWorldB);
        return ctxA.bvh.intersectsGeometry(ctxB.geom, erodedAtoB);
      }
    }

    return false;
  }

  function checkAssemblyInterferences() {
    clearCollisionHighlights();
    collisionResults = [];

    if (!window.modelBodies || window.modelBodies.length < 2) {
      if (typeof window.showToast === 'function') {
        window.showToast('At least 2 bodies required for collision check');
      }
      renderCollisionResultsUI();
      return [];
    }

    const bodies = window.modelBodies.filter(b => b && b.mesh && b.mesh.visible);
    const n = bodies.length;
    if (n < 2) {
      renderCollisionResultsUI();
      return [];
    }

    const hasBvhLib = !!(window.MeshBVHLib && typeof window.MeshBVHLib.MeshBVH === 'function');

    // Precompute N AABBs, world inverses, and BVHs ONCE in O(N) (not O(N^2)!)
    const bodyCtxs = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = bodies[i];
      b.mesh.updateMatrixWorld(true);
      const geom = b.mesh.geometry;
      let bvh = null;
      if (hasBvhLib && geom && geom.attributes && geom.attributes.position && geom.attributes.position.count > 0) {
        if (!geom.boundsTree) {
          geom.boundsTree = new window.MeshBVHLib.MeshBVH(geom);
        }
        bvh = geom.boundsTree;
      }
      bodyCtxs[i] = {
        body: b,
        index: i,
        mesh: b.mesh,
        geom: geom,
        bvh: bvh,
        box: new THREE.Box3().setFromObject(b.mesh),
        invMatrixWorld: new THREE.Matrix4().copy(b.mesh.matrixWorld).invert()
      };
    }

    const overlapSize = new THREE.Vector3();
    const matAtoB = new THREE.Matrix4();

    for (let i = 0; i < n; i++) {
      const ctxA = bodyCtxs[i];

      for (let j = i + 1; j < n; j++) {
        const ctxB = bodyCtxs[j];

        // Broad-phase AABB test
        if (!ctxA.box.intersectsBox(ctxB.box)) continue;

        const overlapBox = ctxA.box.clone().intersect(ctxB.box);
        overlapBox.getSize(overlapSize);

        // Ignore zero-clearance flush surface mates (<= 1 micron thickness on any axis)
        // Note: NO arbitrary 0.05 mm^3 volume skip — thin genuine sheet overlaps are preserved!
        if (overlapSize.x <= SURFACE_MATE_EPS ||
            overlapSize.y <= SURFACE_MATE_EPS ||
            overlapSize.z <= SURFACE_MATE_EPS) {
          continue;
        }

        // Narrow-phase BVH triangle-triangle intersection test
        if (ctxA.bvh && ctxB.geom) {
          matAtoB.multiplyMatrices(ctxA.invMatrixWorld, ctxB.mesh.matrixWorld);
          if (!ctxA.bvh.intersectsGeometry(ctxB.geom, matAtoB)) {
            continue;
          }
        }

        // True volumetric overlap estimation via interior voxel sampling + mate verification
        const volEst = estimateTrueOverlapVolume(ctxA, ctxB, overlapBox);
        if (!_hasTrueSolidPenetration(ctxA, ctxB, overlapBox, volEst)) {
          continue;
        }

        const bA = ctxA.body;
        const bB = ctxB.body;
        // Use true estimated volume; if thin genuine penetration < 1 voxel, report minimal positive estimate
        const reportedVolMm3 = volEst.volumeMm3 > 0 ? volEst.volumeMm3 : Math.min(volEst.aabbVolMm3, volEst.aabbVolMm3 * 0.25);

        collisionResults.push({
          bodyIndexA: bA.id !== undefined ? bA.id : (bA.bodyId !== undefined ? bA.bodyId : i),
          bodyIndexB: bB.id !== undefined ? bB.id : (bB.bodyId !== undefined ? bB.bodyId : j),
          nameA: bA.name || `Body ${i + 1}`,
          nameB: bB.name || `Body ${j + 1}`,
          overlapBox: overlapBox,
          overlapCenter: overlapBox.getCenter(new THREE.Vector3()),
          overlapVolMm3: reportedVolMm3,
          aabbOverlapVolMm3: volEst.aabbVolMm3
        });
      }
    }

    if (collisionResults.length > 0) {
      isCollisionActive = true;
      highlightCollisions();
      if (typeof window.showToast === 'function') {
        window.showToast(`Detected ${collisionResults.length} part interference(s)!`);
      }
    } else {
      isCollisionActive = false;
      if (typeof window.showToast === 'function') {
        window.showToast('No part collisions detected. All clearances nominal.');
      }
    }

    renderCollisionResultsUI();
    _emitAnalysisChange('collision', isCollisionActive);
    return collisionResults;
  }

  function highlightCollisions() {
    clearCollisionHighlights();
    if (!window.scene) return;

    activeCollisionMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x991b1b,
      emissiveIntensity: 0.6,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthTest: true
    });

    const affectedBodyIds = new Set();
    collisionResults.forEach(res => {
      affectedBodyIds.add(res.bodyIndexA);
      affectedBodyIds.add(res.bodyIndexB);

      const boxGeom = new THREE.BoxGeometry(
        Math.max(res.overlapBox.max.x - res.overlapBox.min.x, 0.5),
        Math.max(res.overlapBox.max.y - res.overlapBox.min.y, 0.5),
        Math.max(res.overlapBox.max.z - res.overlapBox.min.z, 0.5)
      );
      const boxEdges = new THREE.EdgesGeometry(boxGeom);
      boxGeom.dispose(); // Dispose temporary source BoxGeometry immediately!

      const wireMesh = new THREE.LineSegments(
        boxEdges,
        new THREE.LineBasicMaterial({ color: 0xff0000, linewidth: 2 })
      );
      wireMesh.position.copy(res.overlapCenter);
      wireMesh.userData._isAnalysisOverlay = true;
      window.scene.add(wireMesh);
      collisionHighlightMeshes.push(wireMesh);
    });

    if (window.modelBodies) {
      window.modelBodies.forEach((b, idx) => {
        if (!b || !b.mesh) return;
        const bId = b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : idx);
        if (affectedBodyIds.has(bId) || (b.bodyId !== undefined && affectedBodyIds.has(b.bodyId))) {
          pushMaterialOverride('collision', b.mesh, activeCollisionMat);
        }
      });
    }
  }

  function clearCollisionHighlights() {
    popMaterialOverride('collision');

    if (activeCollisionMat) {
      activeCollisionMat.dispose();
      activeCollisionMat = null;
    }

    collisionHighlightMeshes.forEach(m => {
      if (window.scene) window.scene.remove(m);
      if (m.geometry) m.geometry.dispose();
      if (m.material) m.material.dispose();
    });
    collisionHighlightMeshes = [];
    isCollisionActive = false;
    _emitAnalysisChange('collision', false);
  }

  function renderCollisionResultsUI() {
    const container = document.getElementById('collision-results');
    if (!container) return;

    if (collisionResults.length === 0) {
      container.innerHTML = `
        <div style="padding: 10px; color: #94a3b8; font-size: 11px; text-align: center; border: 1px dashed rgba(255,255,255,0.1); border-radius: 6px;">
          No collisions detected. Click "Scan Interferences" to audit assembly clearance.
        </div>
      `;
      return;
    }

    const esc = typeof window.escapeHtml === 'function'
      ? window.escapeHtml
      : (s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));

    let html = `<div style="display: flex; flex-direction: column; gap: 6px;">`;
    collisionResults.forEach((c, idx) => {
      const volFormatted = typeof window.formatVol === 'function' ? window.formatVol(c.overlapVolMm3) : `${c.overlapVolMm3.toFixed(1)} mm³`;
      html += `
        <div class="collision-item" style="background: rgba(239,68,68,0.12); border: 1px solid rgba(239,68,68,0.3); border-radius: 6px; padding: 8px;">
          <div style="display: flex; justify-content: space-between; font-weight: 600; font-size: 11.5px; color: #fca5a5;">
            <span>#${idx + 1} Interference</span>
            <span>Vol: ${volFormatted}</span>
          </div>
          <div style="font-size: 10.5px; color: #e2e8f0; margin-top: 3px;">
            ${esc(c.nameA)} <span style="color:#ef4444;">⟷</span> ${esc(c.nameB)}
          </div>
        </div>
      `;
    });
    html += `</div>`;
    container.innerHTML = html;
  }

  // =========================================================================
  // 2. 3D Center of Mass (CoM) Coordinate Gizmo
  // =========================================================================
  /**
   * Normalizes density to kg/mm^3.
   * Inputs in g/cm^3 (e.g. Steel 7.85, Al 2.70, PLA 1.24) are converted via * 1e-6.
   * Inputs already in kg/mm^3 (e.g. 7.85e-6) are preserved directly.
   */
  function normalizeDensityToKgPerMm3(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return null;
    // Physical solid densities in g/cm^3 lie in [0.05, 25]; in kg/mm^3 they lie in [5e-8, 2.5e-5].
    return num > 0.01 ? (num * 1e-6) : num;
  }

  function computeGeometryCentroidAndVolume(mesh) {
    const geom = mesh && mesh.geometry;
    const pos = geom && geom.attributes && geom.attributes.position;
    if (!pos || pos.count < 3) return null;

    mesh.updateMatrixWorld(true);
    const index = geom.index;
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
    if (triCount <= 0) return null;

    const refIdx = index ? index.getX(0) : 0;
    const p0x = pos.getX(refIdx);
    const p0y = pos.getY(refIdx);
    const p0z = pos.getZ(refIdx);

    let signedVol6 = 0;
    let sumVx = 0, sumVy = 0, sumVz = 0;
    let totalArea2 = 0;
    let sumAx = 0, sumAy = 0, sumAz = 0;

    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

      const ax = pos.getX(i0) - p0x;
      const ay = pos.getY(i0) - p0y;
      const az = pos.getZ(i0) - p0z;

      const bx = pos.getX(i1) - p0x;
      const by = pos.getY(i1) - p0y;
      const bz = pos.getZ(i1) - p0z;

      const cx = pos.getX(i2) - p0x;
      const cy = pos.getY(i2) - p0y;
      const cz = pos.getZ(i2) - p0z;

      const bxcx = by * cz - bz * cy;
      const bxcy = bz * cx - bx * cz;
      const bxcz = bx * cy - by * cx;
      const v6 = ax * bxcx + ay * bxcy + az * bxcz;

      signedVol6 += v6;
      sumVx += v6 * (ax + bx + cx) * 0.25;
      sumVy += v6 * (ay + by + cy) * 0.25;
      sumVz += v6 * (az + bz + cz) * 0.25;

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const area2 = Math.sqrt(nx * nx + ny * ny + nz * nz);

      if (area2 > 0) {
        totalArea2 += area2;
        sumAx += area2 * (ax + bx + cx) / 3.0;
        sumAy += area2 * (ay + by + cy) / 3.0;
        sumAz += area2 * (az + bz + cz) / 3.0;
      }
    }

    const localCentroid = new THREE.Vector3();
    let volumeMm3 = 0;

    if (Math.abs(signedVol6) > 1e-6) {
      localCentroid.set(
        p0x + sumVx / signedVol6,
        p0y + sumVy / signedVol6,
        p0z + sumVz / signedVol6
      );
      const scaleDet = Math.abs(mesh.matrixWorld.determinant());
      volumeMm3 = (Math.abs(signedVol6) / 6.0) * (scaleDet > 0 ? scaleDet : 1.0);
    } else if (totalArea2 > 1e-6) {
      localCentroid.set(
        p0x + sumAx / totalArea2,
        p0y + sumAy / totalArea2,
        p0z + sumAz / totalArea2
      );
    } else {
      return null;
    }

    return {
      centroidWorld: localCentroid.applyMatrix4(mesh.matrixWorld),
      volumeMm3: volumeMm3
    };
  }

  function computeCenterOfMass() {
    if (!window.modelBodies || window.modelBodies.length === 0) {
      comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };
      return comCoords;
    }

    let sumMx = 0, sumMy = 0, sumMz = 0;
    let totalMass = 0;

    const selectedMat = window.MaterialsEngine && typeof window.MaterialsEngine.getSelectedMaterial === 'function'
      ? window.MaterialsEngine.getSelectedMaterial()
      : null;
    const selectedMatDensityKgMm3 = selectedMat ? normalizeDensityToKgPerMm3(selectedMat.density) : null;

    window.modelBodies.forEach((b, idx) => {
      // Skip hidden bodies!
      if (!b || !b.mesh || !b.mesh.visible) return;

      const box = new THREE.Box3().setFromObject(b.mesh);
      const size = box.getSize(new THREE.Vector3());
      const geomProps = computeGeometryCentroidAndVolume(b.mesh);
      const center = geomProps ? geomProps.centroidWorld : box.getCenter(new THREE.Vector3());

      let estVolMm3 = 0;
      if (b.data && typeof b.data.volumeMm3 === 'number' && b.data.volumeMm3 > 0) {
        estVolMm3 = Math.abs(b.data.volumeMm3);
      } else if (geomProps && geomProps.volumeMm3 > 0) {
        estVolMm3 = geomProps.volumeMm3;
      } else {
        estVolMm3 = Math.max(size.x * size.y * size.z * 0.45, 0);
      }
      if (estVolMm3 <= 0) return;

      // Unified kg/mm^3 density resolution (Steel default 7.85 g/cm^3 = 7.85e-6 kg/mm^3)
      let densityKgMm3 = normalizeDensityToKgPerMm3(b.materialDensity) || selectedMatDensityKgMm3 || 7.85e-6;
      if (window.MaterialsEngine && typeof window.MaterialsEngine.getBodyDensity === 'function') {
        const dRaw = window.MaterialsEngine.getBodyDensity(b.id !== undefined ? b.id : (b.bodyId !== undefined ? b.bodyId : idx));
        const dNorm = normalizeDensityToKgPerMm3(dRaw);
        if (dNorm !== null) densityKgMm3 = dNorm;
      }

      const bodyMassKg = estVolMm3 * densityKgMm3;
      totalMass += bodyMassKg;
      sumMx += center.x * bodyMassKg;
      sumMy += center.y * bodyMassKg;
      sumMz += center.z * bodyMassKg;
    });

    // No fake totalMass = 1.0 fabrication when no visible mass exists
    if (totalMass <= 0) {
      comCoords = { x: 0, y: 0, z: 0, totalMassKg: 0 };
      return comCoords;
    }

    comCoords = {
      x: sumMx / totalMass,
      y: sumMy / totalMass,
      z: sumMz / totalMass,
      totalMassKg: totalMass
    };

    return comCoords;
  }

  function createComQuadrantTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#eab308';
    ctx.fillRect(0, 0, 128, 128);

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillRect(64, 64, 64, 64);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(64, 0); ctx.lineTo(64, 128);
    ctx.moveTo(0, 64); ctx.lineTo(128, 64);
    ctx.stroke();

    return new THREE.CanvasTexture(canvas);
  }

  function disposeComGizmo() {
    if (!comGizmoGroup) return;
    if (comGizmoGroup.parent) {
      comGizmoGroup.parent.remove(comGizmoGroup);
    } else if (window.scene) {
      window.scene.remove(comGizmoGroup);
    }
    comGizmoGroup.traverse(child => {
      if (child.geometry && typeof child.geometry.dispose === 'function') {
        child.geometry.dispose();
      }
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(m => {
          if (m && m.map && typeof m.map.dispose === 'function') m.map.dispose();
          if (m && typeof m.dispose === 'function') m.dispose();
        });
      }
    });
    comGizmoGroup = null;
  }

  function toggleCenterOfMassGizmo(forceState) {
    if (forceState !== undefined) {
      isComGizmoActive = Boolean(forceState);
    } else {
      isComGizmoActive = !isComGizmoActive;
    }

    if (!isComGizmoActive) {
      disposeComGizmo();
      const readout = document.getElementById('com-coords-readout');
      if (readout) readout.innerText = 'Disabled';
      _emitAnalysisChange('com', false);
      return;
    }

    const com = computeCenterOfMass();
    if (!window.scene) return;

    if (!comGizmoGroup) {
      comGizmoGroup = new THREE.Group();
      comGizmoGroup.name = 'centerOfMassGizmoGroup';
      comGizmoGroup.userData._isAnalysisOverlay = true;

      const sphereGeom = new THREE.SphereGeometry(1.5, 32, 16);
      const sphereMat = new THREE.MeshBasicMaterial({
        map: createComQuadrantTexture(),
        depthTest: false,
        depthWrite: false
      });
      const sphere = new THREE.Mesh(sphereGeom, sphereMat);
      sphere.renderOrder = 9999;
      sphere.userData._isAnalysisOverlay = true;
      comGizmoGroup.add(sphere);

      const axesGeom = new THREE.BufferGeometry();
      const pos = [
        -6, 0, 0,  6, 0, 0,
        0, -6, 0,  0, 6, 0,
        0, 0, -6,  0, 0, 6
      ];
      axesGeom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      const colors = [
        1, 0, 0,   1, 0, 0,
        0, 1, 0,   0, 1, 0,
        0, 0.5, 1, 0, 0.5, 1
      ];
      axesGeom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      const axisLines = new THREE.LineSegments(axesGeom, new THREE.LineBasicMaterial({
        vertexColors: true,
        linewidth: 2,
        depthTest: false,
        depthWrite: false
      }));
      axisLines.renderOrder = 9999;
      axisLines.userData._isAnalysisOverlay = true;
      comGizmoGroup.add(axisLines);
    }

    comGizmoGroup.position.set(com.x, com.y, com.z);
    if (!comGizmoGroup.parent) {
      window.scene.add(comGizmoGroup);
    }

    if (window.modelGroup) {
      const box = new THREE.Box3().setFromObject(window.modelGroup);
      if (!box.isEmpty()) {
        const diag = box.min.distanceTo(box.max);
        const scale = Math.max(diag * 0.04, 0.4);
        comGizmoGroup.scale.set(scale, scale, scale);
      }
    }

    updateComReadout(com);
    _emitAnalysisChange('com', true);

    if (typeof window.showToast === 'function') {
      window.showToast(`CoM: X:${com.x.toFixed(1)}, Y:${com.y.toFixed(1)}, Z:${com.z.toFixed(1)} mm`);
    }
  }

  function updateComReadout(com) {
    const readout = document.getElementById('com-coords-readout');
    if (!readout || !com) return;
    const fallbackMeta = {
      mm: { label: 'mm', factor: 1, decimals: 2 },
      cm: { label: 'cm', factor: 0.1, decimals: 2 },
      m: { label: 'm', factor: 0.001, decimals: 4 },
      in: { label: 'in', factor: 1 / 25.4, decimals: 3 },
      ft: { label: 'ft', factor: 1 / 304.8, decimals: 4 }
    };
    const store = _getCadStore();
    const storeUnit = (store && typeof store.get === 'function')
      ? (store.get('currentUnit') || store.get('unit'))
      : null;
    const unitVal = (typeof storeUnit === 'string' && storeUnit)
      ? storeUnit
      : (typeof currentUnit !== 'undefined' ? currentUnit : (window.currentUnit || 'mm'));
    const meta = (store && typeof store.getUnitMeta === 'function')
      ? store.getUnitMeta(unitVal)
      : ((typeof window !== 'undefined' && window.CadState && typeof window.CadState.getUnitMeta === 'function')
        ? window.CadState.getUnitMeta(unitVal)
        : (fallbackMeta[unitVal] || fallbackMeta.mm));
    const u = meta.label;
    const factor = meta.factor;
    const dec = meta.decimals;
    const massKg = typeof com.totalMassKg === 'number' ? com.totalMassKg : 0;
    const massText = massKg >= 1
      ? `${massKg.toFixed(2)} kg`
      : `${(massKg * 1000).toFixed(1)} g`;
    readout.innerHTML = `
      <span style="color:#ef4444;">X: ${(com.x * factor).toFixed(dec)}</span>
      <span style="color:#22c55e; margin-left: 6px;">Y: ${(com.y * factor).toFixed(dec)}</span>
      <span style="color:#38bdf8; margin-left: 6px;">Z: ${(com.z * factor).toFixed(dec)} ${u}</span>
      <span style="color:#eab308; margin-left: 8px;">M: ${massText}</span>
    `;
  }

  function refreshComReadout() {
    if (!isComGizmoActive) return;
    const com = computeCenterOfMass();
    if (comGizmoGroup) {
      comGizmoGroup.position.set(com.x, com.y, com.z);
    }
    updateComReadout(com);
    _emitAnalysisChange('com', true);
  }

  // =========================================================================
  // 3. Draft Angle Heatmap Shader (Inverse-Transpose Cofactor Normals,
  //    gl_FrontFacing, InstancedMesh, Flat Face Ordered BEFORE Undercut)
  // =========================================================================
  const WORLD_NORMAL_GLSL_HELPERS = `
    mat3 computeCofactor3(mat3 m) {
      return mat3(
        cross(m[1], m[2]),
        cross(m[2], m[0]),
        cross(m[0], m[1])
      );
    }
  `;

  const DRAFT_VERTEX_SHADER = `
    ${WORLD_NORMAL_GLSL_HELPERS}
    varying vec3 vNormalWorld;
    varying vec3 vPositionWorld;

    void main() {
      mat4 worldMat = modelMatrix;
      #ifdef USE_INSTANCING
        worldMat = modelMatrix * instanceMatrix;
      #endif
      mat3 upper = mat3(worldMat);
      mat3 worldNormalMat = computeCofactor3(upper);
      float detSign = dot(upper[0], cross(upper[1], upper[2])) < 0.0 ? -1.0 : 1.0;
      vNormalWorld = normalize(worldNormalMat * normal * detSign);

      vec4 worldPos = worldMat * vec4(position, 1.0);
      vPositionWorld = worldPos.xyz;
      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `;

  const DRAFT_FRAGMENT_SHADER = `
    uniform vec3 uPullAxis;
    uniform float uThresholdDeg;
    varying vec3 vNormalWorld;
    varying vec3 vPositionWorld;

    void main() {
      vec3 N = normalize(vNormalWorld);
      if (!gl_FrontFacing) N = -N;
      vec3 D = normalize(uPullAxis);

      float cosAlpha = dot(N, D);
      float draftAngleDeg = 90.0 - degrees(acos(clamp(abs(cosAlpha), 0.0, 1.0)));

      vec3 color = vec3(0.15, 0.75, 0.25); // Green (Safe draft)

      // Flat top/bottom faces MUST be evaluated BEFORE negative cosAlpha undercut check
      if (abs(cosAlpha) > 0.98) {
        color = vec3(0.2, 0.55, 0.9); // Blue (Flat Top/Bottom Face)
      } else if (cosAlpha < -0.01) {
        color = vec3(0.93, 0.27, 0.27); // Warning Red (Undercut / Negative Draft)
      } else if (draftAngleDeg < uThresholdDeg) {
        color = vec3(0.95, 0.75, 0.1); // Yellow (Marginal Draft)
      }

      float diffuse = max(dot(N, normalize(vec3(0.5, 0.8, 0.6))), 0.25) * 0.5 + 0.5;
      gl_FragColor = vec4(color * diffuse, 1.0);
    }
  `;

  function resolvePlaneNormal(planeName, isFlipped = false) {
    const vec = new THREE.Vector3();
    if (planeName === 'XY') vec.set(0, 0, 1);
    else if (planeName === 'YZ') vec.set(1, 0, 0);
    else if (planeName === 'ZX') vec.set(0, 1, 0);
    else if (planeName === 'X') vec.set(1, 0, 0);
    else if (planeName === 'Y') vec.set(0, 1, 0);
    else if (planeName === 'Z') vec.set(0, 0, 1);
    else vec.set(0, 0, 1);
    if (isFlipped) vec.negate();
    return vec;
  }

  function setPullPlane(planeKey) {
    if (!REFERENCE_PLANES[planeKey]) return;
    currentPullReference = planeKey;
    currentPullVector.copy(REFERENCE_PLANES[planeKey]);
    if (isPullFlipped) currentPullVector.negate();
    onPullDirectionChanged();
  }

  function setCustomPullVector(vec, refLabel = 'CUSTOM') {
    if (!vec) return;
    currentPullReference = refLabel;
    currentPullVector.copy(vec).normalize();
    isPullFlipped = false;
    onPullDirectionChanged();
  }

  function flipPullDirection() {
    isPullFlipped = !isPullFlipped;
    currentPullVector.negate();
    onPullDirectionChanged();
  }

  function onPullDirectionChanged() {
    if (isDraftAngleActive && activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uPullAxis.value.copy(currentPullVector);
      activeDraftShaderMat.uniformsNeedUpdate = true;
    }
    updateDraftPullArrow();
    updateDraftUI();
    if (isDraftAngleActive) {
      updateDraftLegendThreshold(draftThresholdDeg);
    }
    _emitAnalysisChange('draft', isDraftAngleActive);
  }

  function setDraftThreshold(deg) {
    draftThresholdDeg = Math.max(0.1, Math.min(45.0, Number(deg) || 3.0));
    if (isDraftAngleActive && activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uThresholdDeg.value = draftThresholdDeg;
      activeDraftShaderMat.uniformsNeedUpdate = true;
    }
    updateDraftUI();
    if (isDraftAngleActive) {
      updateDraftLegendThreshold(draftThresholdDeg);
    }
    _emitAnalysisChange('draft', isDraftAngleActive);
  }

  function extractWorldNormalFromIntersection(hit) {
    if (!hit || !hit.face || !hit.face.normal || !hit.object) return null;
    let worldMatrix = hit.object.matrixWorld;
    if (hit.object.isInstancedMesh && hit.instanceId !== undefined) {
      const instMatrix = new THREE.Matrix4();
      hit.object.getMatrixAt(hit.instanceId, instMatrix);
      worldMatrix = new THREE.Matrix4().multiplyMatrices(hit.object.matrixWorld, instMatrix);
    }
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(worldMatrix);
    return hit.face.normal.clone().applyMatrix3(normalMatrix).normalize();
  }

  function startFacePicking() {
    isPickingDraftFace = true;
    const container = document.getElementById('canvas-container');
    if (container) container.style.cursor = 'crosshair';

    const btn = document.getElementById('btn-draft-pick-face') || document.getElementById('btn-pick-draft-face');
    if (btn) btn.classList.add('active');
    const txt = document.getElementById('btn-draft-pick-face-text') || document.getElementById('btn-pick-draft-face-text');
    if (txt) txt.innerText = 'Click Face in 3D...';

    if (typeof window.showToast === 'function') {
      window.showToast('Click any part surface to set pull direction');
    }
  }

  function stopFacePicking() {
    isPickingDraftFace = false;
    const container = document.getElementById('canvas-container');
    if (container) container.style.cursor = '';

    const btn = document.getElementById('btn-draft-pick-face') || document.getElementById('btn-pick-draft-face');
    if (btn) btn.classList.remove('active');
    const txt = document.getElementById('btn-draft-pick-face-text') || document.getElementById('btn-pick-draft-face-text');
    if (txt) txt.innerText = 'Pick Face Normal';
  }

  function handleFacePick(e) {
    if (!isPickingDraftFace) return false;
    const container = document.getElementById('canvas-container');
    if (!container || !window.camera) return false;

    const rect = container.getBoundingClientRect();
    const mouse = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, window.camera);

    const meshes = [];
    if (window.modelBodies && window.modelBodies.length > 0) {
      window.modelBodies.forEach(b => {
        if (b.mesh && b.mesh.visible) meshes.push(b.mesh);
      });
    } else if (window.modelGroup) {
      window.modelGroup.traverse(child => {
        if (child.isMesh && child.name !== 'solidworks_edges' && child.visible) {
          meshes.push(child);
        }
      });
    }

    const intersects = raycaster.intersectObjects(meshes, false);
    if (!intersects || intersects.length === 0) return false;

    const hit = intersects[0];
    const worldNormal = extractWorldNormalFromIntersection(hit);
    if (worldNormal) {
      setCustomPullVector(worldNormal, 'CUSTOM');
      updateDraftPullArrow(hit.point);
      if (!isDraftAngleActive) {
        toggleDraftAngleHeatmap(true);
      }
      stopFacePicking();
      if (typeof window.showToast === 'function') {
        window.showToast(`Pull direction set from face: [${worldNormal.x.toFixed(2)}, ${worldNormal.y.toFixed(2)}, ${worldNormal.z.toFixed(2)}]`);
      }
      return true;
    }
    return false;
  }

  function updateDraftPullArrow(customOrigin) {
    if (!window.scene) return;

    if (!isDraftAngleActive) {
      if (draftPullArrow) {
        window.scene.remove(draftPullArrow);
        if (draftPullArrow.line && draftPullArrow.line.geometry) draftPullArrow.line.geometry.dispose();
        if (draftPullArrow.line && draftPullArrow.line.material) draftPullArrow.line.material.dispose();
        if (draftPullArrow.cone && draftPullArrow.cone.geometry) draftPullArrow.cone.geometry.dispose();
        if (draftPullArrow.cone && draftPullArrow.cone.material) draftPullArrow.cone.material.dispose();
        draftPullArrow = null;
      }
      return;
    }

    let origin = customOrigin ? customOrigin.clone() : null;
    let arrowLength = 25;

    if (window.modelGroup) {
      const box = new THREE.Box3().setFromObject(window.modelGroup);
      if (!box.isEmpty()) {
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        arrowLength = Math.max(maxDim * 0.25, 10.0);
        if (!origin) origin = box.getCenter(new THREE.Vector3());
      }
    }
    if (!origin) origin = new THREE.Vector3(0, 0, 0);

    const headLength = arrowLength * 0.28;
    const headWidth = arrowLength * 0.16;

    if (!draftPullArrow) {
      draftPullArrow = new THREE.ArrowHelper(
        currentPullVector.clone().normalize(),
        origin,
        arrowLength,
        0x06b6d4,
        headLength,
        headWidth
      );
      draftPullArrow.name = 'draftPullArrowIndicator';
      draftPullArrow.userData._isAnalysisOverlay = true;
      if (draftPullArrow.line && draftPullArrow.line.material) draftPullArrow.line.material.depthTest = false;
      if (draftPullArrow.cone && draftPullArrow.cone.material) draftPullArrow.cone.material.depthTest = false;
      draftPullArrow.renderOrder = 9998;
      window.scene.add(draftPullArrow);
    } else {
      draftPullArrow.setDirection(currentPullVector.clone().normalize());
      draftPullArrow.setLength(arrowLength, headLength, headWidth);
      draftPullArrow.position.copy(origin);
    }
  }

  function updateDraftUI() {
    const btnXY = document.getElementById('btn-draft-plane-xy');
    const btnYZ = document.getElementById('btn-draft-plane-yz');
    const btnZX = document.getElementById('btn-draft-plane-zx');
    if (btnXY && btnYZ && btnZX) {
      btnXY.classList.toggle('active', currentPullReference === 'XY');
      btnYZ.classList.toggle('active', currentPullReference === 'YZ');
      btnZX.classList.toggle('active', currentPullReference === 'ZX');
    }

    const select = document.getElementById('draft-plane-select');
    if (select) {
      select.value = currentPullReference === 'CUSTOM' ? 'CUSTOM' : currentPullReference;
    }

    const readout = document.getElementById('draft-pull-dir-readout') || document.getElementById('draft-vector-readout');
    if (readout) {
      const refStr = currentPullReference === 'CUSTOM' ? 'Face' : currentPullReference;
      readout.innerText = `${refStr}: (${currentPullVector.x.toFixed(2)}, ${currentPullVector.y.toFixed(2)}, ${currentPullVector.z.toFixed(2)})`;
    }

    const slider = document.getElementById('draft-angle-slider') || document.getElementById('draft-threshold-input');
    if (slider) slider.value = draftThresholdDeg.toFixed(1);
    const valBadge = document.getElementById('draft-angle-val');
    if (valBadge) valBadge.innerText = `${draftThresholdDeg.toFixed(1)}°`;
  }

  function toggleDraftAngleHeatmap(forceState, axis = 'Z') {
    if (forceState !== undefined) {
      isDraftAngleActive = Boolean(forceState);
    } else {
      isDraftAngleActive = !isDraftAngleActive;
    }

    if (axis) {
      if (axis === 'XY' || axis === 'YZ' || axis === 'ZX') {
        currentPullReference = axis;
        currentPullVector.copy(REFERENCE_PLANES[axis]);
        if (isPullFlipped) currentPullVector.negate();
      } else if (axis === 'X' || axis === 'Y' || axis === 'Z') {
        currentPullReference = axis === 'Z' ? 'XY' : (axis === 'X' ? 'YZ' : 'ZX');
        currentPullVector.set(axis === 'X' ? 1 : 0, axis === 'Y' ? 1 : 0, axis === 'Z' ? 1 : 0);
        if (isPullFlipped) currentPullVector.negate();
      } else if (axis && typeof axis === 'object' && axis.isVector3) {
        currentPullReference = 'CUSTOM';
        currentPullVector.copy(axis).normalize();
      }
    }

    const panel = document.getElementById('draft-controls-panel') || document.getElementById('draft-controls-container');
    const toggleBtn = document.getElementById('btn-toggle-draft');

    if (!isDraftAngleActive) {
      popMaterialOverride('draft');
      if (activeDraftShaderMat) {
        activeDraftShaderMat.dispose();
        activeDraftShaderMat = null;
      }

      updateDraftPullArrow();
      if (isPickingDraftFace) stopFacePicking();

      if (panel) panel.style.display = 'none';
      if (toggleBtn) {
        toggleBtn.classList.remove('active');
        toggleBtn.innerText = 'Inspect Draft';
      }
      hideDraftLegend();
      _emitAnalysisChange('draft', false);
      if (typeof window.showToast === 'function') {
        window.showToast('Draft angle heatmap disabled');
      }
      return;
    }

    if (panel) panel.style.display = 'flex';
    if (toggleBtn) {
      toggleBtn.classList.add('active');
      toggleBtn.innerText = 'Reset View';
    }

    if (activeDraftShaderMat) {
      activeDraftShaderMat.uniforms.uPullAxis.value.copy(currentPullVector);
      activeDraftShaderMat.uniforms.uThresholdDeg.value = draftThresholdDeg;
      activeDraftShaderMat.uniformsNeedUpdate = true;
    } else {
      activeDraftShaderMat = new THREE.ShaderMaterial({
        uniforms: {
          uPullAxis: { value: currentPullVector.clone() },
          uThresholdDeg: { value: draftThresholdDeg }
        },
        vertexShader: DRAFT_VERTEX_SHADER,
        fragmentShader: DRAFT_FRAGMENT_SHADER,
        side: THREE.DoubleSide
      });

      const targetMeshes = collectTargetMeshes();
      targetMeshes.forEach(mesh => {
        pushMaterialOverride('draft', mesh, activeDraftShaderMat);
      });
    }

    updateDraftPullArrow();
    updateDraftUI();
    showDraftLegend(draftThresholdDeg);
    _emitAnalysisChange('draft', true);

    if (typeof window.showToast === 'function') {
      window.showToast(`Draft Heatmap Active (Pull: ${currentPullReference}, Limit: ${draftThresholdDeg.toFixed(1)}°)`);
    }
  }

  // =========================================================================
  // 4. Dynamic Draft Angle Graduation Algorithm & Legend HUD
  // =========================================================================
  function calculateDraftTicks(thresholdDeg) {
    const T = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || 3.0));
    let step = 1.0;
    if (T <= 0.75) step = 0.25;
    else if (T <= 1.5) step = 0.5;
    else if (T <= 5.0) step = 1.0;
    else if (T <= 12.0) step = 2.0;
    else if (T <= 25.0) step = 5.0;
    else if (T <= 40.0) step = 10.0;
    else step = 15.0;

    const allTicks = [{
      value: 0, angle: 0, label: '0.0°', percent: 50.0, pct: 50.0, isZero: true, isMajor: true
    }];

    let k = 1;
    while (k * step < T - (step * 0.2)) {
      const posVal = Math.round(k * step * 100) / 100;
      const negVal = -posVal;
      const decimals = step < 1 ? (step === 0.25 ? 2 : 1) : (posVal % 1 !== 0 ? 1 : 0);

      const posPct = Math.min(100, Math.max(0, Math.round((50.0 + (posVal / T) * 50.0) * 100) / 100));
      allTicks.push({
        value: posVal, angle: posVal, label: `+${posVal.toFixed(decimals)}°`,
        percent: posPct, pct: posPct, isZero: false, isMajor: false
      });

      const negPct = Math.min(100, Math.max(0, Math.round((50.0 + (negVal / T) * 50.0) * 100) / 100));
      allTicks.push({
        value: negVal, angle: negVal, label: `${negVal.toFixed(decimals)}°`,
        percent: negPct, pct: negPct, isZero: false, isMajor: false
      });

      k++;
    }

    const boundDecimals = T < 1 ? (step === 0.25 ? 2 : 1) : (T % 1 !== 0 ? 1 : 0);
    allTicks.push({
      value: -T, angle: -T, label: `-${T.toFixed(boundDecimals)}°`,
      percent: 0.0, pct: 0.0, isZero: false, isMajor: true
    });
    allTicks.push({
      value: T, angle: T, label: `+${T.toFixed(boundDecimals)}°`,
      percent: 100.0, pct: 100.0, isZero: false, isMajor: true
    });

    allTicks.sort((a, b) => a.angle - b.angle);

    const uniqueTicks = [];
    for (let i = 0; i < allTicks.length; i++) {
      const cur = allTicks[i];
      if (uniqueTicks.length === 0) {
        uniqueTicks.push(cur);
      } else {
        const prev = uniqueTicks[uniqueTicks.length - 1];
        if (Math.abs(cur.angle - prev.angle) >= 1e-4) {
          uniqueTicks.push(cur);
        } else if (cur.isZero || cur.isMajor) {
          uniqueTicks[uniqueTicks.length - 1] = cur;
        }
      }
    }

    if (uniqueTicks.length > 0) {
      uniqueTicks[0].angle = -T;
      uniqueTicks[0].value = -T;
      uniqueTicks[0].percent = 0.0;
      uniqueTicks[0].pct = 0.0;

      const last = uniqueTicks[uniqueTicks.length - 1];
      last.angle = T;
      last.value = T;
      last.percent = 100.0;
      last.pct = 100.0;
    }

    const zero = uniqueTicks.find(t => t.isZero || Math.abs(t.angle) < 1e-4);
    if (zero) {
      zero.angle = 0;
      zero.value = 0;
      zero.percent = 50.0;
      zero.pct = 50.0;
      zero.isZero = true;
      zero.isMajor = true;
      zero.label = '0.0°';
    }

    return { threshold: T, step: step, ticks: uniqueTicks };
  }

  const calculateDraftGraduations = calculateDraftTicks;

  function showDraftLegend(thresholdDeg) {
    if (thresholdDeg !== undefined) {
      draftThresholdDeg = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || 3.0));
    }
    let legend = document.getElementById('draft-angle-legend');
    if (!legend) {
      legend = document.createElement('div');
      legend.id = 'draft-angle-legend';
      legend.className = 'draft-angle-legend';
      const container = document.getElementById('canvas-container') || document.body;
      if (container && typeof container.appendChild === 'function') {
        container.appendChild(legend);
      }
    }
    if (legend && legend.style) legend.style.display = 'flex';
    if (legend && typeof legend.setAttribute === 'function') {
      legend.setAttribute('aria-hidden', 'false');
    }
    updateDraftLegendThreshold(draftThresholdDeg);
    return legend;
  }

  function hideDraftLegend() {
    const legend = document.getElementById('draft-angle-legend');
    if (legend) {
      if (legend.style) legend.style.display = 'none';
      if (typeof legend.setAttribute === 'function') {
        legend.setAttribute('aria-hidden', 'true');
      }
    }
  }

  function updateDraftLegendThreshold(thresholdDeg) {
    const deg = Math.max(0.1, Math.min(45.0, Number(thresholdDeg) || draftThresholdDeg || 3.0));
    draftThresholdDeg = deg;

    const badge = document.getElementById('legend-threshold-badge');
    if (badge) badge.innerText = `±${deg.toFixed(1)}°`;
    const lblSafe = document.getElementById('legend-lbl-safe');
    if (lblSafe) lblSafe.innerText = deg.toFixed(1);
    const valSafe = document.getElementById('legend-threshold-val');
    if (valSafe) valSafe.innerText = deg.toFixed(1);
    const lblWarn = document.getElementById('legend-lbl-warn');
    if (lblWarn) lblWarn.innerText = deg.toFixed(1);
    const valWarn = document.getElementById('legend-threshold-val-warn');
    if (valWarn) valWarn.innerText = deg.toFixed(1);

    const scaleContainer = document.getElementById('legend-scale') || document.getElementById('draft-legend-scale');
    if (!scaleContainer) return;

    const tickData = calculateDraftTicks(deg);
    scaleContainer.innerHTML = '';

    tickData.ticks.forEach(t => {
      const row = document.createElement('div');
      row.className = 'legend-tick-row' + (t.isMajor ? ' major-tick' : '') + (t.isZero ? ' zero-tick' : '');
      row.style.bottom = `${t.percent.toFixed(2)}%`;

      const line = document.createElement('span');
      line.className = 'legend-tick-line';

      const label = document.createElement('span');
      label.className = 'legend-tick-label';
      label.innerText = t.label;

      row.appendChild(line);
      row.appendChild(label);
      scaleContainer.appendChild(row);
    });
  }

  // =========================================================================
  // 5. 3D Printability Diagnostics: Zero-Copy GPU Overhang Shader & Manifold Edges
  // =========================================================================
  const OVERHANG_VERTEX_SHADER = `
    ${WORLD_NORMAL_GLSL_HELPERS}
    varying vec3 vNormalWorld;
    varying vec3 vPositionWorld;

    void main() {
      mat4 worldMat = modelMatrix;
      #ifdef USE_INSTANCING
        worldMat = modelMatrix * instanceMatrix;
      #endif
      mat3 upper = mat3(worldMat);
      mat3 worldNormalMat = computeCofactor3(upper);
      float detSign = dot(upper[0], cross(upper[1], upper[2])) < 0.0 ? -1.0 : 1.0;
      vNormalWorld = normalize(worldNormalMat * normal * detSign);

      vec4 worldPos = worldMat * vec4(position, 1.0);
      vPositionWorld = worldPos.xyz;
      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `;

  const OVERHANG_FRAGMENT_SHADER = `
    uniform vec3 uUpAxis;
    uniform float uThresholdDeg;
    uniform float uWarnDeg;
    uniform float uMinBedCoord;
    uniform float uBedTol;
    uniform vec3 uSafeColor;
    varying vec3 vNormalWorld;
    varying vec3 vPositionWorld;

    void main() {
      vec3 N = normalize(vNormalWorld);
      if (!gl_FrontFacing) N = -N;
      vec3 UP = normalize(uUpAxis);

      float bedDist = dot(vPositionWorld, UP) - uMinBedCoord;
      vec3 color = uSafeColor;

      // Exclude faces resting on the build plate (world coord <= minBed + bedTol)
      if (bedDist > uBedTol) {
        float downDot = -dot(N, UP);
        if (downDot > 0.0) {
          float overhangDeg = degrees(asin(clamp(downDot, 0.0, 1.0)));
          if (overhangDeg > uThresholdDeg) {
            color = vec3(0.937, 0.267, 0.267); // Critical Red (#ef4444)
          } else if (overhangDeg >= uWarnDeg) {
            color = vec3(0.961, 0.620, 0.043); // Warning Amber (#f59e0b)
          }
        }
      }

      float diffuse = max(dot(N, normalize(vec3(0.45, 0.8, 0.55))), 0.22) * 0.55 + 0.45;
      gl_FragColor = vec4(color * diffuse, 1.0);
    }
  `;

  const OVERHANG_BED_TOL = 0.25; // mm tolerance for build-plate contact exclusion

  let isOverhangActive = false;
  let overhangThresholdDeg = 45;
  let overhangAxis = 'Y';
  let overhangExplicitGroup = null;
  let overhangStats = {
    overhangTriangles: 0,
    totalTriangles: 0,
    overhangAreaMm2: 0,
    totalAreaMm2: 0,
    overhangPercent: 0,
    thresholdDeg: 45,
    axis: 'Y'
  };
  let activeOverhangMaterial = null;

  let isManifoldActive = false;
  let manifoldStats = {
    boundaryEdges: 0,
    nonManifoldEdges: 0,
    isWatertight: true,
    isManifold: true
  };
  let manifoldOverlayGroup = null;

  function collectTargetMeshes(explicitGroup) {
    const meshes = [];
    const seen = new Set();
    const addMesh = (m) => {
      if (!m || !m.isMesh || !m.visible || seen.has(m)) return;
      if (m.name === 'solidworks_edges' || (m.userData && m.userData._isAnalysisOverlay)) return;
      const pos = m.geometry && m.geometry.attributes && m.geometry.attributes.position;
      if (!pos || pos.count < 3) return;
      seen.add(m);
      meshes.push(m);
    };

    const group = explicitGroup || window.cadGroup || window.modelGroup;
    if (group && typeof group.traverse === 'function') {
      group.traverse(child => addMesh(child));
    }
    if (meshes.length === 0 && Array.isArray(window.modelBodies)) {
      window.modelBodies.forEach(b => {
        if (b && b.mesh) addMesh(b.mesh);
      });
    }
    return meshes;
  }

  function updateOverhangStatsUI() {
    const el = document.getElementById('overhang-stats');
    if (!el) return;
    if (!isOverhangActive) {
      el.textContent = 'Off';
      return;
    }
    el.textContent = `${overhangStats.overhangTriangles} / ${overhangStats.totalTriangles} faces (${overhangStats.overhangPercent.toFixed(1)}% area) | >${overhangStats.thresholdDeg}° (${overhangStats.axis}-up)`;
  }

  function computeOverhangStats(meshes, upVec) {
    let minBedCoord = Infinity;
    const meshBoxes = new Array(meshes.length);
    for (let m = 0; m < meshes.length; m++) {
      meshes[m].updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(meshes[m]);
      meshBoxes[m] = box;
      const bedMin = overhangAxis === 'Z' ? box.min.z : box.min.y;
      if (bedMin < minBedCoord) minBedCoord = bedMin;
    }
    if (!Number.isFinite(minBedCoord)) minBedCoord = 0;

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const v2 = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const cross = new THREE.Vector3();

    let totalTriangles = 0;
    let overhangTriangles = 0;
    let totalAreaMm2 = 0;
    let overhangAreaMm2 = 0;

    for (let m = 0; m < meshes.length; m++) {
      const mesh = meshes[m];
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const idx = geom.index;
      const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
      const matWorld = mesh.matrixWorld;

      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

        v0.fromBufferAttribute(pos, i0).applyMatrix4(matWorld);
        v1.fromBufferAttribute(pos, i1).applyMatrix4(matWorld);
        v2.fromBufferAttribute(pos, i2).applyMatrix4(matWorld);

        e1.subVectors(v1, v0);
        e2.subVectors(v2, v0);
        cross.crossVectors(e1, e2);
        const crossLen = cross.length();
        const triArea = crossLen * 0.5;
        totalTriangles++;
        if (triArea <= 1e-12) continue;
        totalAreaMm2 += triArea;

        // Exclude build-plate contact faces: all 3 vertices sit at <= minBedCoord + bedTol
        const h0 = v0.dot(upVec);
        const h1 = v1.dot(upVec);
        const h2 = v2.dot(upVec);
        const maxTriHeight = Math.max(h0, h1, h2);
        if (maxTriHeight <= minBedCoord + OVERHANG_BED_TOL) continue;

        const normalDotUp = (cross.x * upVec.x + cross.y * upVec.y + cross.z * upVec.z) / crossLen;
        if (normalDotUp < 0) {
          const clampedDown = Math.min(1, Math.max(0, -normalDotUp));
          const overhangDeg = THREE.MathUtils.radToDeg(Math.asin(clampedDown));
          if (overhangDeg > overhangThresholdDeg) {
            overhangTriangles++;
            overhangAreaMm2 += triArea;
          }
        }
      }
    }

    return {
      minBedCoord,
      overhangTriangles,
      totalTriangles,
      overhangAreaMm2,
      totalAreaMm2,
      overhangPercent: totalAreaMm2 > 0 ? (overhangAreaMm2 / totalAreaMm2) * 100 : 0,
      thresholdDeg: overhangThresholdDeg,
      axis: overhangAxis
    };
  }

  function restoreOverhangMeshes() {
    popMaterialOverride('overhang');
    if (activeOverhangMaterial) {
      activeOverhangMaterial.dispose();
      activeOverhangMaterial = null;
    }
    overhangExplicitGroup = null;
  }

  function applyOverhangHeatmap(explicitGroup) {
    const groupRef = explicitGroup || overhangExplicitGroup;
    overhangExplicitGroup = groupRef || null;

    const meshes = collectTargetMeshes(groupRef);
    const upVec = overhangAxis === 'Z' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const warnThreshold = Math.max(0, overhangThresholdDeg - 10);

    const computed = computeOverhangStats(meshes, upVec);

    // Zero-copy GPU ShaderMaterial: instant uniform updates without mutating or de-indexing geometry!
    if (activeOverhangMaterial) {
      activeOverhangMaterial.uniforms.uUpAxis.value.copy(upVec);
      activeOverhangMaterial.uniforms.uThresholdDeg.value = overhangThresholdDeg;
      activeOverhangMaterial.uniforms.uWarnDeg.value = warnThreshold;
      activeOverhangMaterial.uniforms.uMinBedCoord.value = computed.minBedCoord;
      activeOverhangMaterial.uniformsNeedUpdate = true;
    } else {
      activeOverhangMaterial = new THREE.ShaderMaterial({
        uniforms: {
          uUpAxis: { value: upVec.clone() },
          uThresholdDeg: { value: overhangThresholdDeg },
          uWarnDeg: { value: warnThreshold },
          uMinBedCoord: { value: computed.minBedCoord },
          uBedTol: { value: OVERHANG_BED_TOL },
          uSafeColor: { value: new THREE.Color(0x94a3b8) }
        },
        vertexShader: OVERHANG_VERTEX_SHADER,
        fragmentShader: OVERHANG_FRAGMENT_SHADER,
        side: THREE.DoubleSide
      });
    }

    for (let i = 0; i < meshes.length; i++) {
      pushMaterialOverride('overhang', meshes[i], activeOverhangMaterial);
    }

    overhangStats = {
      overhangTriangles: computed.overhangTriangles,
      totalTriangles: computed.totalTriangles,
      overhangAreaMm2: computed.overhangAreaMm2,
      totalAreaMm2: computed.totalAreaMm2,
      overhangPercent: computed.overhangPercent,
      thresholdDeg: overhangThresholdDeg,
      axis: overhangAxis
    };

    updateOverhangStatsUI();
    _emitAnalysisChange('overhang', true);
    return Object.assign({}, overhangStats);
  }

  function toggleOverhangHeatmap(enabled, explicitGroup) {
    if (enabled !== undefined) {
      isOverhangActive = Boolean(enabled);
    } else {
      isOverhangActive = !isOverhangActive;
    }

    if (!isOverhangActive) {
      restoreOverhangMeshes();
      overhangStats = {
        overhangTriangles: 0,
        totalTriangles: 0,
        overhangAreaMm2: 0,
        totalAreaMm2: 0,
        overhangPercent: 0,
        thresholdDeg: overhangThresholdDeg,
        axis: overhangAxis
      };
      updateOverhangStatsUI();
      _emitAnalysisChange('overhang', false);
      return Object.assign({}, overhangStats);
    }

    return applyOverhangHeatmap(explicitGroup);
  }

  function setOverhangThreshold(deg) {
    const parsed = Number(deg);
    const clamped = Math.max(15, Math.min(75, Number.isFinite(parsed) ? parsed : 45));
    overhangThresholdDeg = clamped;
    overhangStats.thresholdDeg = clamped;
    if (isOverhangActive) {
      return applyOverhangHeatmap();
    }
    updateOverhangStatsUI();
    return Object.assign({}, overhangStats);
  }

  function setOverhangAxis(axis) {
    const normalized = String(axis || 'Y').toUpperCase() === 'Z' ? 'Z' : 'Y';
    overhangAxis = normalized;
    overhangStats.axis = normalized;
    if (isOverhangActive) {
      return applyOverhangHeatmap();
    }
    updateOverhangStatsUI();
    return Object.assign({}, overhangStats);
  }

  // =========================================================================
  // 6. Zero-String-Key TypedArray Manifold & Boundary Edge Analyzer
  // =========================================================================
  function _nextPow2(v) {
    let p = 1;
    while (p < v) p <<= 1;
    return p;
  }

  function updateManifoldStatsUI() {
    const el = document.getElementById('manifold-stats');
    if (!el) return;
    if (!isManifoldActive) {
      el.textContent = 'Off';
      return;
    }
    const status = manifoldStats.isWatertight
      ? 'Watertight'
      : (manifoldStats.isManifold ? 'Open Boundary' : 'Non-Manifold');
    el.textContent = `${status} | Open: ${manifoldStats.boundaryEdges}, Non-Manifold: ${manifoldStats.nonManifoldEdges}`;
  }

  function clearManifoldOverlay() {
    if (manifoldOverlayGroup) {
      manifoldOverlayGroup.traverse(child => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      });
      if (manifoldOverlayGroup.parent) {
        manifoldOverlayGroup.parent.remove(manifoldOverlayGroup);
      } else if (window.scene) {
        window.scene.remove(manifoldOverlayGroup);
      }
      manifoldOverlayGroup = null;
    }
  }

  function analyzeManifoldEdges(group, renderOverlay) {
    const meshes = collectTargetMeshes(group);
    const QUANT = 1e4;

    let boundaryEdges = 0;
    let nonManifoldEdges = 0;
    let totalEdges = 0;

    const boundaryPositions = [];
    const nonManifoldPositions = [];
    const tmpV = new THREE.Vector3();

    for (let mi = 0; mi < meshes.length; mi++) {
      const mesh = meshes[mi];
      mesh.updateMatrixWorld(true);
      const geom = mesh.geometry;
      const pos = geom.attributes.position;
      const index = geom.index;
      const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
      if (triCount <= 0) continue;

      const maxVerts = triCount * 3;
      const vTableSize = _nextPow2(Math.max(256, maxVerts * 2));
      const vMask = vTableSize - 1;
      const vHead = new Int32Array(vTableSize);
      vHead.fill(-1);
      const vNext = new Int32Array(maxVerts);
      const qxArr = new Float64Array(maxVerts);
      const qyArr = new Float64Array(maxVerts);
      const qzArr = new Float64Array(maxVerts);
      const worldCoords = new Float32Array(maxVerts * 3);
      const triV = new Int32Array(maxVerts);
      let uniqueVerts = 0;

      // Stage A: Weld vertices numerically (zero string allocation)
      for (let t = 0; t < triCount; t++) {
        for (let c = 0; c < 3; c++) {
          const vi = index ? index.getX(t * 3 + c) : (t * 3 + c);
          const lx = pos.getX(vi);
          const ly = pos.getY(vi);
          const lz = pos.getZ(vi);
          const qx = Math.round(lx * QUANT);
          const qy = Math.round(ly * QUANT);
          const qz = Math.round(lz * QUANT);

          const h = (Math.imul(qx | 0, 73856093) ^ Math.imul(qy | 0, 19349663) ^ Math.imul(qz | 0, 83492791)) & vMask;
          let cur = vHead[h];
          let wid = -1;
          while (cur !== -1) {
            if (qxArr[cur] === qx && qyArr[cur] === qy && qzArr[cur] === qz) {
              wid = cur;
              break;
            }
            cur = vNext[cur];
          }
          if (wid === -1) {
            wid = uniqueVerts++;
            qxArr[wid] = qx;
            qyArr[wid] = qy;
            qzArr[wid] = qz;
            tmpV.set(lx, ly, lz).applyMatrix4(mesh.matrixWorld);
            worldCoords[wid * 3] = tmpV.x;
            worldCoords[wid * 3 + 1] = tmpV.y;
            worldCoords[wid * 3 + 2] = tmpV.z;
            vNext[wid] = vHead[h];
            vHead[h] = wid;
          }
          triV[t * 3 + c] = wid;
        }
      }

      // Stage B: Count undirected edges via flat typed-array hash table
      const maxEdges = triCount * 3;
      const eTableSize = _nextPow2(Math.max(256, maxEdges * 2));
      const eMask = eTableSize - 1;
      const eHead = new Int32Array(eTableSize);
      eHead.fill(-1);
      const eNext = new Int32Array(maxEdges);
      const eU = new Int32Array(maxEdges);
      const eV = new Int32Array(maxEdges);
      const eCount = new Int32Array(maxEdges);
      let edgeCount = 0;

      for (let t = 0; t < triCount; t++) {
        const a = triV[t * 3];
        const b = triV[t * 3 + 1];
        const c = triV[t * 3 + 2];
        if (a === b || b === c || a === c) continue;

        for (let s = 0; s < 3; s++) {
          const va = s === 0 ? a : (s === 1 ? b : c);
          const vb = s === 0 ? b : (s === 1 ? c : a);
          const u = va < vb ? va : vb;
          const v = va < vb ? vb : va;

          const eh = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & eMask;
          let ec = eHead[eh];
          let eIdx = -1;
          while (ec !== -1) {
            if (eU[ec] === u && eV[ec] === v) {
              eIdx = ec;
              break;
            }
            ec = eNext[ec];
          }
          if (eIdx !== -1) {
            eCount[eIdx]++;
          } else {
            eIdx = edgeCount++;
            eU[eIdx] = u;
            eV[eIdx] = v;
            eCount[eIdx] = 1;
            eNext[eIdx] = eHead[eh];
            eHead[eh] = eIdx;
          }
        }
      }

      for (let e = 0; e < edgeCount; e++) {
        totalEdges++;
        const cnt = eCount[e];
        if (cnt === 1) {
          boundaryEdges++;
          const u3 = eU[e] * 3;
          const v3 = eV[e] * 3;
          boundaryPositions.push(
            worldCoords[u3], worldCoords[u3 + 1], worldCoords[u3 + 2],
            worldCoords[v3], worldCoords[v3 + 1], worldCoords[v3 + 2]
          );
        } else if (cnt > 2) {
          nonManifoldEdges++;
          const u3 = eU[e] * 3;
          const v3 = eV[e] * 3;
          nonManifoldPositions.push(
            worldCoords[u3], worldCoords[u3 + 1], worldCoords[u3 + 2],
            worldCoords[v3], worldCoords[v3 + 1], worldCoords[v3 + 2]
          );
        }
      }
    }

    manifoldStats = {
      boundaryEdges: boundaryEdges,
      nonManifoldEdges: nonManifoldEdges,
      isWatertight: totalEdges > 0 && boundaryEdges === 0 && nonManifoldEdges === 0,
      isManifold: totalEdges > 0 && nonManifoldEdges === 0
    };

    if (renderOverlay && window.scene) {
      clearManifoldOverlay();
      manifoldOverlayGroup = new THREE.Group();
      manifoldOverlayGroup.name = 'manifoldEdgeOverlay';
      manifoldOverlayGroup.userData._isAnalysisOverlay = true;

      if (boundaryPositions.length > 0) {
        const bGeom = new THREE.BufferGeometry();
        bGeom.setAttribute('position', new THREE.Float32BufferAttribute(boundaryPositions, 3));
        const bMat = new THREE.LineBasicMaterial({
          color: 0xff00ff,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          transparent: true,
          opacity: 0.95
        });
        const bLines = new THREE.LineSegments(bGeom, bMat);
        bLines.name = 'manifoldBoundaryEdges';
        bLines.userData._isAnalysisOverlay = true;
        bLines.renderOrder = 999;
        manifoldOverlayGroup.add(bLines);
      }

      if (nonManifoldPositions.length > 0) {
        const nmGeom = new THREE.BufferGeometry();
        nmGeom.setAttribute('position', new THREE.Float32BufferAttribute(nonManifoldPositions, 3));
        const nmMat = new THREE.LineBasicMaterial({
          color: 0xff2222,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          transparent: true,
          opacity: 0.95
        });
        const nmLines = new THREE.LineSegments(nmGeom, nmMat);
        nmLines.name = 'manifoldNonManifoldEdges';
        nmLines.userData._isAnalysisOverlay = true;
        nmLines.renderOrder = 1000;
        manifoldOverlayGroup.add(nmLines);
      }

      window.scene.add(manifoldOverlayGroup);
    }

    updateManifoldStatsUI();
    _emitAnalysisChange('manifold', isManifoldActive);
    return Object.assign({}, manifoldStats);
  }

  function toggleManifoldEdges(enabled, group) {
    if (enabled !== undefined) {
      isManifoldActive = Boolean(enabled);
    } else {
      isManifoldActive = !isManifoldActive;
    }

    if (!isManifoldActive) {
      clearManifoldOverlay();
      updateManifoldStatsUI();
      _emitAnalysisChange('manifold', false);
      return Object.assign({}, manifoldStats);
    }

    return analyzeManifoldEdges(group, true);
  }

  function resetAnalysisState() {
    clearCollisionHighlights();
    collisionResults = [];
    renderCollisionResultsUI();
    if (isComGizmoActive) {
      toggleCenterOfMassGizmo(false);
    } else {
      disposeComGizmo();
    }
    if (isDraftAngleActive) {
      toggleDraftAngleHeatmap(false);
    } else {
      hideDraftLegend();
    }
    if (isOverhangActive) {
      toggleOverhangHeatmap(false);
    }
    if (isManifoldActive) {
      toggleManifoldEdges(false);
    } else {
      clearManifoldOverlay();
    }
  }

  // Subscribe cleanly to CadStore if present
  const _store = _getCadStore();
  if (_store && typeof _store.on === 'function') {
    _store.on('unitChanged', () => {
      if (isComGizmoActive) refreshComReadout();
    });
    _store.on('visibilityChanged', () => {
      if (isComGizmoActive) refreshComReadout();
    });
    _store.on('explodeChanged', () => {
      if (isComGizmoActive) refreshComReadout();
    });
  }

  // =========================================================================
  // Public Namespace Export
  // =========================================================================
  window.CadAnalysis = {
    resetAnalysisState: resetAnalysisState,
    pushMaterialOverride: pushMaterialOverride,
    popMaterialOverride: popMaterialOverride,
    getOriginalMaterial: getOriginalMaterial,
    checkCollisions: checkAssemblyInterferences,
    clearCollisions: clearCollisionHighlights,
    toggleCoM: toggleCenterOfMassGizmo,
    toggleCenterOfMass: toggleCenterOfMassGizmo,
    computeCoM: computeCenterOfMass,
    isComActive: () => isComGizmoActive,
    refreshCoM: refreshComReadout,
    toggleDraftHeatmap: toggleDraftAngleHeatmap,
    toggleDraftAngle: toggleDraftAngleHeatmap,
    setDraftThreshold: setDraftThreshold,
    getDraftThreshold: () => draftThresholdDeg,
    isDraftActive: () => isDraftAngleActive,
    isDraftAngleActive: () => isDraftAngleActive,
    showDraftLegend: showDraftLegend,
    hideDraftLegend: hideDraftLegend,
    updateDraftLegendThreshold: updateDraftLegendThreshold,
    calculateDraftTicks: calculateDraftTicks,
    calculateDraftGraduations: calculateDraftGraduations,
    setPullPlane: setPullPlane,
    setPullDirectionFromPlane: setPullPlane,
    setPullDirectionVector: setCustomPullVector,
    setCustomPullVector: setCustomPullVector,
    flipPullDirection: flipPullDirection,
    startFacePicking: startFacePicking,
    stopFacePicking: stopFacePicking,
    handleFacePick: handleFacePick,
    isPickingFace: () => isPickingDraftFace,
    getCurrentPullVector: () => currentPullVector.clone(),
    getCurrentPullReference: () => currentPullReference,
    extractWorldNormalFromIntersection: extractWorldNormalFromIntersection,
    resolvePlaneNormal: resolvePlaneNormal,
    updateDraftPullArrow: updateDraftPullArrow,
    REFERENCE_PLANES: REFERENCE_PLANES,
    toggleOverhangHeatmap: toggleOverhangHeatmap,
    setOverhangThreshold: setOverhangThreshold,
    getOverhangThreshold: () => overhangThresholdDeg,
    setOverhangAxis: setOverhangAxis,
    getOverhangAxis: () => overhangAxis,
    isOverhangActive: () => isOverhangActive,
    getOverhangStats: () => Object.assign({}, overhangStats),
    toggleManifoldEdges: toggleManifoldEdges,
    analyzeManifoldEdges: analyzeManifoldEdges,
    isManifoldActive: () => isManifoldActive,
    getManifoldStats: () => Object.assign({}, manifoldStats),
    _shaders: {
      DRAFT_VERTEX_SHADER,
      DRAFT_FRAGMENT_SHADER,
      OVERHANG_VERTEX_SHADER,
      OVERHANG_FRAGMENT_SHADER
    }
  };

  window.checkAssemblyInterferences = checkAssemblyInterferences;
  window.clearCollisionHighlights = clearCollisionHighlights;
  window.toggleCenterOfMassGizmo = toggleCenterOfMassGizmo;
  window.toggleDraftAngleHeatmap = toggleDraftAngleHeatmap;
  window.showDraftLegend = showDraftLegend;
  window.hideDraftLegend = hideDraftLegend;
  window.toggleOverhangHeatmap = toggleOverhangHeatmap;
  window.setOverhangThreshold = setOverhangThreshold;
  window.setOverhangAxis = setOverhangAxis;
  window.toggleManifoldEdges = toggleManifoldEdges;
  window.analyzeManifoldEdges = analyzeManifoldEdges;
})();
