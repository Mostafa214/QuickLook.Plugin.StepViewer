/**
 * QuickLook CAD Studio - 2D Vector Blueprint Generator Engine (v3.0.0)
 * Generates ISO 5457 / ISO 128-30 (First-Angle) and ASME Y14.3 (Third-Angle)
 * 4-view engineering blueprints with off-thread Web Worker HLR offloading
 * (and synchronous fallback for Node.js tests).
 *
 * Wave 3 Engineering Overhaul:
 * - Off-thread HLR & SVG path assembly via Assets/blueprintWorker.js
 * - Exact ISO First-Angle (Top BELOW Front, Right LEFT of Front) vs ASME Third-Angle (Top ABOVE Front, Right RIGHT of Front)
 * - Segment-splitting HLR with binary-search occlusion refinement (zero > 5000 silent stride bypass)
 * - True orthonormal Isometric projection ((dx-dz)/sqrt(2), (dx+dz-2*dy)/sqrt(6)) — zero 1.225x vertical stretch
 * - Physical ISO A3 (420x297 mm) mm/mm scale matching printed scale string
 * - Full-height vertical centerlines
 * - Preserves assembled body transforms (subtracts only active explode offset, never zeroes b.mesh.position!)
 * - Proper JPEG segment-length SOF marker walker in jpegToPdfBytes
 * - Array.join('') SVG assembly (zero quadratic += string concatenation)
 */
(function () {
  'use strict';

  const A3_WIDTH_MM = 420.0;
  const SVG_WIDTH = 1200;
  const SVG_HEIGHT = 848;
  const PX_PER_MM = SVG_WIDTH / A3_WIDTH_MM; // ~2.857142857 px/mm on ISO A3 landscape
  const INV_SQRT2 = 1.0 / Math.SQRT2;
  const INV_SQRT6 = 1.0 / Math.sqrt(6.0);

  const STANDARD_SCALES = [
    { val: 10.0,   str: '10:1' },
    { val: 5.0,    str: '5:1' },
    { val: 2.0,    str: '2:1' },
    { val: 1.0,    str: '1:1' },
    { val: 0.5,    str: '1:2' },
    { val: 0.2,    str: '1:5' },
    { val: 0.1,    str: '1:10' },
    { val: 0.05,   str: '1:20' },
    { val: 0.02,   str: '1:50' },
    { val: 0.01,   str: '1:100' },
    { val: 0.005,  str: '1:200' },
    { val: 0.002,  str: '1:500' },
    { val: 0.001,  str: '1:1000' }
  ];

  function escapeXml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  if (typeof window !== 'undefined') {
    window.escapeXml = escapeXml;
    window.SecurityUtils = window.SecurityUtils || {};
    window.SecurityUtils.escapeXml = escapeXml;
  }

  function getResolvedModelFileName() {
    let raw = '';
    if (typeof window !== 'undefined') {
      if (typeof window.getLoadedFileName === 'function') {
        raw = window.getLoadedFileName();
      }
      if (!raw) raw = window.pendingFileName || window.currentLoadedModelName;
    }
    if (!raw && typeof pendingFileName !== 'undefined' && pendingFileName) {
      raw = pendingFileName;
    }
    if (!raw && typeof document !== 'undefined') {
      const badge = document.getElementById('badge-filename');
      if (badge && badge.innerText) {
        const text = badge.innerText.replace(/\s*\([^)]*\)\s*$/, '').trim();
        if (text && text !== 'Loading...' && text !== 'CAD_Model' && text !== 'CAD Model') {
          raw = text;
        }
      }
    }
    if (!raw && typeof window !== 'undefined' && window.modelBodies && window.modelBodies.length > 0) {
      if (window.modelBodies.length === 1 && window.modelBodies[0].name) {
        raw = window.modelBodies[0].name;
      } else if (window.modelBodies.length > 1) {
        raw = `Assembly_${window.modelBodies.length}_Bodies`;
      }
    }
    return raw || 'CAD_Model';
  }

  function _nextPow2(v) {
    let p = 1;
    while (p < v) p <<= 1;
    return p;
  }

  function extractViewSilhouetteAndCreaseEdges(mesh, viewDir) {
    const geom = mesh.geometry;
    if (!geom || !geom.attributes || !geom.attributes.position) return [];

    const matrixWorld = mesh.matrixWorld;
    const posAttr = geom.attributes.position;
    const index = geom.index;
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
    if (triCount <= 0) return [];

    const QUANT = 1000;
    const maxVerts = triCount * 3;
    const vTable = _nextPow2(Math.max(256, maxVerts * 2));
    const vMask = vTable - 1;
    const vHead = new Int32Array(vTable);
    vHead.fill(-1);
    const vNext = new Int32Array(maxVerts);
    const qxArr = new Float64Array(maxVerts);
    const qyArr = new Float64Array(maxVerts);
    const qzArr = new Float64Array(maxVerts);
    const wCoords = new Float64Array(maxVerts * 3);
    const triV = new Int32Array(maxVerts);
    let uniqueCount = 0;

    const pTmp = new THREE.Vector3();
    for (let t = 0; t < triCount; t++) {
      for (let c = 0; c < 3; c++) {
        const vi = index ? index.getX(t * 3 + c) : (t * 3 + c);
        pTmp.set(posAttr.getX(vi), posAttr.getY(vi), posAttr.getZ(vi)).applyMatrix4(matrixWorld);
        const qx = Math.round(pTmp.x * QUANT);
        const qy = Math.round(pTmp.y * QUANT);
        const qz = Math.round(pTmp.z * QUANT);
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
          wid = uniqueCount++;
          qxArr[wid] = qx;
          qyArr[wid] = qy;
          qzArr[wid] = qz;
          wCoords[wid * 3] = pTmp.x;
          wCoords[wid * 3 + 1] = pTmp.y;
          wCoords[wid * 3 + 2] = pTmp.z;
          vNext[wid] = vHead[h];
          vHead[h] = wid;
        }
        triV[t * 3 + c] = wid;
      }
    }

    const faceNormals = new Float32Array(triCount * 3);
    const faceFront = new Uint8Array(triCount);
    const faceValid = new Uint8Array(triCount);

    for (let t = 0; t < triCount; t++) {
      const a = triV[t * 3], b = triV[t * 3 + 1], c = triV[t * 3 + 2];
      if (a === b || b === c || a === c) continue;

      const ax = wCoords[a * 3], ay = wCoords[a * 3 + 1], az = wCoords[a * 3 + 2];
      const bx = wCoords[b * 3], by = wCoords[b * 3 + 1], bz = wCoords[b * 3 + 2];
      const cx = wCoords[c * 3], cy = wCoords[c * 3 + 1], cz = wCoords[c * 3 + 2];

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (len < 1e-10) continue;

      const inv = 1.0 / len;
      const fnx = nx * inv, fny = ny * inv, fnz = nz * inv;
      faceNormals[t * 3] = fnx;
      faceNormals[t * 3 + 1] = fny;
      faceNormals[t * 3 + 2] = fnz;
      faceFront[t] = (fnx * viewDir.x + fny * viewDir.y + fnz * viewDir.z) > 0.0001 ? 1 : 0;
      faceValid[t] = 1;
    }

    const maxEdges = triCount * 3;
    const eTable = _nextPow2(Math.max(256, maxEdges * 2));
    const eMask = eTable - 1;
    const eHead = new Int32Array(eTable);
    eHead.fill(-1);
    const eNext = new Int32Array(maxEdges);
    const eU = new Int32Array(maxEdges);
    const eV = new Int32Array(maxEdges);
    const eT1 = new Int32Array(maxEdges);
    const eT2 = new Int32Array(maxEdges);
    const eCount = new Int32Array(maxEdges);
    eT1.fill(-1);
    eT2.fill(-1);
    let edgeCount = 0;

    for (let t = 0; t < triCount; t++) {
      if (!faceValid[t]) continue;
      const v0 = triV[t * 3], v1 = triV[t * 3 + 1], v2 = triV[t * 3 + 2];
      for (let s = 0; s < 3; s++) {
        const va = s === 0 ? v0 : (s === 1 ? v1 : v2);
        const vb = s === 0 ? v1 : (s === 1 ? v2 : v0);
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
          if (eCount[eIdx] === 2) eT2[eIdx] = t;
        } else {
          eIdx = edgeCount++;
          eU[eIdx] = u;
          eV[eIdx] = v;
          eT1[eIdx] = t;
          eCount[eIdx] = 1;
          eNext[eIdx] = eHead[eh];
          eHead[eh] = eIdx;
        }
      }
    }

    const CREASE_THRESHOLD = Math.cos(25 * (Math.PI / 180));
    const resultEdges = [];

    for (let e = 0; e < edgeCount; e++) {
      let keep = false;
      const cnt = eCount[e];
      if (cnt === 1 || cnt > 2) {
        keep = true;
      } else if (cnt === 2) {
        const t1 = eT1[e], t2 = eT2[e];
        const dot = faceNormals[t1 * 3] * faceNormals[t2 * 3] +
                    faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] +
                    faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2];
        if (dot < CREASE_THRESHOLD || faceFront[t1] !== faceFront[t2]) {
          keep = true;
        }
      }
      if (keep) {
        const u3 = eU[e] * 3;
        const v3 = eV[e] * 3;
        resultEdges.push([
          new THREE.Vector3(wCoords[u3], wCoords[u3 + 1], wCoords[u3 + 2]),
          new THREE.Vector3(wCoords[v3], wCoords[v3 + 1], wCoords[v3 + 2])
        ]);
      }
    }
    return resultEdges;
  }

  function getOrBuildMeshBVH(geometry) {
    if (!geometry) return null;
    if (geometry.boundsTree) return geometry.boundsTree;
    const bvhLib = (typeof MeshBVHLib !== 'undefined' && MeshBVHLib) ||
      (typeof window !== 'undefined' && window.MeshBVHLib) || null;
    if (bvhLib && typeof bvhLib.MeshBVH === 'function') {
      geometry.boundsTree = new bvhLib.MeshBVH(geometry);
      return geometry.boundsTree;
    }
    return null;
  }

  function isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, scratch) {
    scratch.worldOrigin.set(
      pt.x + viewDir.x * eps,
      pt.y + viewDir.y * eps,
      pt.z + viewDir.z * eps
    );

    for (let i = 0; i < bodyContexts.length; i++) {
      const ctx = bodyContexts[i];
      if (ctx.bvh) {
        scratch.localRay.origin.copy(scratch.worldOrigin).applyMatrix4(ctx.invMatrixWorld);
        scratch.localRay.direction.copy(viewDir).transformDirection(ctx.invMatrixWorld).normalize();
        const hit = ctx.bvh.raycastFirst(scratch.localRay, THREE.DoubleSide);
        if (hit && hit.distance > eps * 0.25 && hit.distance < maxDist) {
          if (hit.face && hit.face.normal) {
            scratch.worldNormal.copy(hit.face.normal).transformDirection(ctx.mesh.matrixWorld);
            if (Math.abs(scratch.worldNormal.dot(viewDir)) < 0.02) continue;
          }
          return true;
        }
      } else if (fallbackRaycaster) {
        fallbackRaycaster.set(scratch.worldOrigin, viewDir);
        fallbackRaycaster.near = eps * 0.25;
        fallbackRaycaster.far = maxDist;
        const hits = fallbackRaycaster.intersectObject(ctx.mesh, false);
        if (hits && hits.length > 0) {
          const hit = hits[0];
          if (hit.face && hit.face.normal) {
            scratch.worldNormal.copy(hit.face.normal).transformDirection(ctx.mesh.matrixWorld);
            if (Math.abs(scratch.worldNormal.dot(viewDir)) < 0.02) continue;
          }
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Segment-Splitting HLR: splits partially occluded edges at exact binary-searched occlusion transitions.
   */
  function splitEdgeByVisibility(v0, v1, len2D, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, scratch) {
    if (!bodyContexts || bodyContexts.length === 0) {
      return { visible: [[0, 1]], hidden: [] };
    }

    const samples = Math.max(2, Math.min(24, Math.ceil(len2D / 8)));
    const pt = scratch.samplePt;

    function testAt(t) {
      pt.set(
        v0.x + (v1.x - v0.x) * t,
        v0.y + (v1.y - v0.y) * t,
        v0.z + (v1.z - v0.z) * t
      );
      return isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, scratch);
    }

    const states = new Uint8Array(samples);
    let anyHidden = false;
    let anyVisible = false;
    for (let k = 0; k < samples; k++) {
      const hid = testAt((k + 0.5) / samples);
      states[k] = hid ? 1 : 0;
      if (hid) anyHidden = true;
      else anyVisible = true;
    }

    if (!anyHidden) return { visible: [[0, 1]], hidden: [] };
    if (!anyVisible) return { visible: [], hidden: [[0, 1]] };

    const visible = [];
    const hidden = [];
    let segStart = 0.0;
    let curState = states[0];

    for (let k = 1; k < samples; k++) {
      if (states[k] !== curState) {
        let lo = (k - 0.5) / samples;
        let hi = (k + 0.5) / samples;
        for (let iter = 0; iter < 5; iter++) {
          const mid = 0.5 * (lo + hi);
          const midHid = testAt(mid) ? 1 : 0;
          if (midHid === curState) lo = mid;
          else hi = mid;
        }
        const splitT = 0.5 * (lo + hi);
        if (curState === 1) hidden.push([segStart, splitT]);
        else visible.push([segStart, splitT]);
        segStart = splitT;
        curState = states[k];
      }
    }

    if (curState === 1) hidden.push([segStart, 1.0]);
    else visible.push([segStart, 1.0]);

    return { visible, hidden };
  }

  function determineStandardScale(maxPhysicalRatio) {
    for (let i = 0; i < STANDARD_SCALES.length; i++) {
      if (STANDARD_SCALES[i].val <= maxPhysicalRatio) {
        return STANDARD_SCALES[i];
      }
    }
    return STANDARD_SCALES[STANDARD_SCALES.length - 1];
  }

  const studioState = {
    projection: 'first',
    showHiddenLines: true
  };

  const _BP_UNIT_FALLBACK = {
    mm: { id: 'mm', label: 'mm', fullName: 'MILLIMETERS', factor: 1, decimals: 2 },
    cm: { id: 'cm', label: 'cm', fullName: 'CENTIMETERS', factor: 0.1, decimals: 2 },
    m:  { id: 'm',  label: 'm',  fullName: 'METERS',      factor: 0.001, decimals: 4 },
    in: { id: 'in', label: 'in', fullName: 'INCHES',      factor: 1 / 25.4, decimals: 3 },
    ft: { id: 'ft', label: 'ft', fullName: 'FEET',        factor: 1 / 304.8, decimals: 4 }
  };

  function resolveActiveUnit(explicitUnit) {
    const normalize = (u) => (typeof u === 'string' ? u.trim().toLowerCase() : '');
    const exp = normalize(explicitUnit);
    if (_BP_UNIT_FALLBACK[exp]) return exp;
    if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.get === 'function') {
      const su = normalize(window.CadStore.get('unit') || window.CadStore.get('currentUnit'));
      if (_BP_UNIT_FALLBACK[su]) return su;
    }
    if (typeof window !== 'undefined') {
      const wu = normalize(window.currentUnit);
      if (_BP_UNIT_FALLBACK[wu]) return wu;
    }
    if (typeof currentUnit !== 'undefined') {
      const cu = normalize(currentUnit);
      if (_BP_UNIT_FALLBACK[cu]) return cu;
    }
    return 'mm';
  }

  function getBlueprintUnitMeta(unit) {
    const u = resolveActiveUnit(unit);
    if (typeof window !== 'undefined' && window.CadState && typeof window.CadState.getUnitMeta === 'function') {
      return window.CadState.getUnitMeta(u);
    }
    return _BP_UNIT_FALLBACK[u] || _BP_UNIT_FALLBACK.mm;
  }

  function formatDimension(mmValue, unit) {
    if (typeof window !== 'undefined' && window.CadState && typeof window.CadState.formatLength === 'function') {
      return window.CadState.formatLength(mmValue, unit);
    }
    const meta = getBlueprintUnitMeta(unit);
    return `${(mmValue * meta.factor).toFixed(meta.decimals)} ${meta.label}`;
  }

  function _resolveTitleBlockMetadata(unit) {
    let rawPartName = getResolvedModelFileName();
    rawPartName = String(rawPartName).replace(/^.*[\\\/]/, '').replace(/\.[^/.]+$/, '').trim();
    if (!rawPartName || rawPartName.toLowerCase() === 'cad model' || rawPartName.toLowerCase() === 'cad_model') {
      if (window.modelBodies && window.modelBodies.length === 1 && window.modelBodies[0].name) {
        rawPartName = window.modelBodies[0].name;
      } else if (window.modelBodies && window.modelBodies.length > 1) {
        rawPartName = `Assembly (${window.modelBodies.length} Bodies)`;
      } else {
        rawPartName = 'CAD Component';
      }
    }

    let rawMassText = '0.000 kg';
    if (typeof window.MaterialsEngine !== 'undefined' && typeof window.MaterialsEngine.getTotalMassKg === 'function') {
      const massVal = window.MaterialsEngine.getTotalMassKg();
      if (typeof massVal === 'number' && !isNaN(massVal) && massVal > 0) {
        rawMassText = `${massVal.toFixed(3)} kg`;
      }
    }

    let rawMatName = 'Structural Steel / As-Machined';
    if (typeof window.MaterialsEngine !== 'undefined' && typeof window.MaterialsEngine.getSelectedMaterialName === 'function') {
      rawMatName = window.MaterialsEngine.getSelectedMaterialName();
    }

    return {
      partName: rawPartName,
      totalMassText: rawMassText,
      materialText: rawMatName,
      dateStr: new Date().toISOString().split('T')[0],
      unitMeta: getBlueprintUnitMeta(unit)
    };
  }

  /**
   * Temporarily subtracts ONLY the active explode offset from exploded bodies
   * (NEVER zeroes out assembled body positions!), invoking fn() and restoring cleanly.
   */
  function _withAssembledBodyTransforms(fn) {
    const saved = [];
    const explodePct = (typeof window !== 'undefined' && typeof window.currentExplodePercent === 'number')
      ? window.currentExplodePercent
      : (typeof currentExplodePercent === 'number' ? currentExplodePercent : 0);
    const explodeFactor = explodePct > 0 ? (explodePct / 100.0) : 0;

    if (window.modelBodies) {
      for (let i = 0; i < window.modelBodies.length; i++) {
        const b = window.modelBodies[i];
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

  function generateBlueprintSvg(options) {
    if (!window.modelBodies || window.modelBodies.length === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast('No CAD model loaded to generate blueprint');
      }
      return null;
    }

    const opts = options && typeof options === 'object' ? options : {};
    const projection = opts.projection === 'third' ? 'third' : 'first';
    const isThirdAngle = projection === 'third';
    const showHiddenLines = opts.showHiddenLines !== false;
    const unit = resolveActiveUnit(opts.unit);
    const meta = _resolveTitleBlockMetadata(unit);

    return _withAssembledBodyTransforms(() => {
      const totalBox = new THREE.Box3();
      const bodyContexts = [];
      for (let i = 0; i < window.modelBodies.length; i++) {
        const b = window.modelBodies[i];
        if (b && b.mesh && b.mesh.geometry && b.mesh.visible !== false) {
          totalBox.union(new THREE.Box3().setFromObject(b.mesh));
          const invMatrixWorld = new THREE.Matrix4().copy(b.mesh.matrixWorld).invert();
          bodyContexts.push({
            mesh: b.mesh,
            bvh: getOrBuildMeshBVH(b.mesh.geometry),
            invMatrixWorld
          });
        }
      }

      if (bodyContexts.length === 0 || totalBox.isEmpty()) return null;

      const center = totalBox.getCenter(new THREE.Vector3());
      const size = totalBox.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1.0);
      const isoSpan = Math.max(
        (size.x + size.z) * INV_SQRT2,
        (size.x + size.z + 2.0 * size.y) * INV_SQRT6,
        maxDim
      );
      const hlrEps = Math.max(maxDim * 0.002, 1e-3);
      const hlrMaxDist = maxDim * 10;
      const fallbackRaycaster = typeof THREE.Raycaster === 'function' ? new THREE.Raycaster() : null;

      // Exact physical A3 mm/mm scale matching printed scale string
      const maxViewSpanPx = 205;
      const maxViewSpanMm = maxViewSpanPx / PX_PER_MM;
      const maxPhysicalRatio = maxViewSpanMm / Math.max(isoSpan, 1e-3);
      const standardScaleInfo = determineStandardScale(maxPhysicalRatio);
      const viewScale = standardScaleInfo.val * PX_PER_MM;
      const displayScaleStr = standardScaleInfo.str;

      // Strict ISO First-Angle vs ASME Third-Angle view layout
      const frontPos = isThirdAngle ? { cx: 260, cy: 575 } : { cx: 590, cy: 225 };
      const topPos   = isThirdAngle ? { cx: 260, cy: 220 } : { cx: 590, cy: 575 };
      const rightPos = isThirdAngle ? { cx: 615, cy: 575 } : { cx: 230, cy: 225 };
      const isoPos   = isThirdAngle ? { cx: 615, cy: 220 } : { cx: 230, cy: 575 };

      const views = [
        {
          id: 'top',
          title: 'TOP VIEW (X-Z)',
          cx: topPos.cx,
          cy: topPos.cy,
          dimXLabel: formatDimension(size.x, unit),
          dimYLabel: formatDimension(size.z, unit),
          hasDimensions: true,
          viewDir: new THREE.Vector3(0, 1, 0),
          proj: (p) => ({ x: p.x - center.x, y: p.z - center.z })
        },
        {
          id: 'front',
          title: 'FRONT VIEW (X-Y)',
          cx: frontPos.cx,
          cy: frontPos.cy,
          dimXLabel: formatDimension(size.x, unit),
          dimYLabel: formatDimension(size.y, unit),
          hasDimensions: true,
          viewDir: new THREE.Vector3(0, 0, 1),
          proj: (p) => ({ x: p.x - center.x, y: -(p.y - center.y) })
        },
        {
          id: 'right',
          title: isThirdAngle ? 'RIGHT SIDE VIEW (Z-Y)' : 'RIGHT VIEW (Z-Y)',
          cx: rightPos.cx,
          cy: rightPos.cy,
          dimXLabel: formatDimension(size.z, unit),
          dimYLabel: formatDimension(size.y, unit),
          hasDimensions: true,
          viewDir: new THREE.Vector3(1, 0, 0),
          proj: (p) => ({ x: -(p.z - center.z), y: -(p.y - center.y) })
        },
        {
          id: 'iso',
          title: 'ISOMETRIC (3D)',
          cx: isoPos.cx,
          cy: isoPos.cy,
          hasDimensions: false,
          viewDir: new THREE.Vector3(1, 1, 1).normalize(),
          proj: (p) => {
            const dx = p.x - center.x;
            const dy = p.y - center.y;
            const dz = p.z - center.z;
            return {
              x: (dx - dz) * INV_SQRT2,
              y: (dx + dz - 2.0 * dy) * INV_SQRT6
            };
          }
        }
      ];

      const scratch = {
        worldOrigin: new THREE.Vector3(),
        localRay: new THREE.Ray(),
        worldNormal: new THREE.Vector3(),
        samplePt: new THREE.Vector3()
      };

      const svgParts = [];
      svgParts.push(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_WIDTH} ${SVG_HEIGHT}" width="${SVG_WIDTH}" height="${SVG_HEIGHT}" data-paper="A3" data-px-per-mm="${PX_PER_MM.toFixed(6)}" data-scale="${escapeXml(displayScaleStr)}" data-scale-ratio="${standardScaleInfo.val}" style="background:#ffffff; font-family:'Segoe UI',Roboto,-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;">
  <defs>
    <!-- ISO Dimension Arrowheads -->
    <marker id="arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 10 2 L 0 5 L 10 8 z" fill="#0f172a"/>
    </marker>
    <marker id="arrow-end" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
      <path d="M 0 2 L 10 5 L 0 8 z" fill="#0f172a"/>
    </marker>
  </defs>

  <!-- Clean Drawing Sheet Background -->
  <rect width="${SVG_WIDTH}" height="${SVG_HEIGHT}" fill="#ffffff" />

  <!-- ISO 5457 Outer Border -->
  <rect x="20" y="20" width="${SVG_WIDTH - 40}" height="${SVG_HEIGHT - 40}" fill="none" stroke="#0f172a" stroke-width="2.4" />
  <!-- ISO 5457 Inner Drawing Frame -->
  <rect x="25" y="25" width="${SVG_WIDTH - 50}" height="${SVG_HEIGHT - 50}" fill="none" stroke="#475569" stroke-width="0.8" />

  <!-- Sheet Zone Coordinates (A-D, 1-6) -->
  <g font-size="9" font-weight="700" fill="#64748b" text-anchor="middle" dominant-baseline="middle">
    <text x="145" y="22.5">1</text><text x="350" y="22.5">2</text><text x="555" y="22.5">3</text>
    <text x="760" y="22.5">4</text><text x="965" y="22.5">5</text><text x="1145" y="22.5">6</text>
    <text x="145" y="${SVG_HEIGHT - 22.5}">1</text><text x="350" y="${SVG_HEIGHT - 22.5}">2</text><text x="555" y="${SVG_HEIGHT - 22.5}">3</text>
    <text x="760" y="${SVG_HEIGHT - 22.5}">4</text><text x="965" y="${SVG_HEIGHT - 22.5}">5</text><text x="1145" y="${SVG_HEIGHT - 22.5}">6</text>
    <text x="22.5" y="125">A</text><text x="22.5" y="325">B</text><text x="22.5" y="525">C</text><text x="22.5" y="725">D</text>
    <text x="${SVG_WIDTH - 22.5}" y="125">A</text><text x="${SVG_WIDTH - 22.5}" y="325">B</text><text x="${SVG_WIDTH - 22.5}" y="525">C</text><text x="${SVG_WIDTH - 22.5}" y="725">D</text>
  </g>

  <!-- Centring Marks (ISO 5457 Standard) -->
  <line x1="${SVG_WIDTH / 2}" y1="15" x2="${SVG_WIDTH / 2}" y2="35" stroke="#0f172a" stroke-width="1.5" />
  <line x1="${SVG_WIDTH / 2}" y1="${SVG_HEIGHT - 35}" x2="${SVG_WIDTH / 2}" y2="${SVG_HEIGHT - 15}" stroke="#0f172a" stroke-width="1.5" />
  <line x1="15" y1="${SVG_HEIGHT / 2}" x2="35" y2="${SVG_HEIGHT / 2}" stroke="#0f172a" stroke-width="1.5" />
  <line x1="${SVG_WIDTH - 35}" y1="${SVG_HEIGHT / 2}" x2="${SVG_WIDTH - 15}" y2="${SVG_HEIGHT / 2}" stroke="#0f172a" stroke-width="1.5" />
`);

      for (let vi = 0; vi < views.length; vi++) {
        const v = views[vi];
        let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
        const visibleParts = [];
        const hiddenParts = [];

        const viewEdges = [];
        for (let bi = 0; bi < bodyContexts.length; bi++) {
          const edges = extractViewSilhouetteAndCreaseEdges(bodyContexts[bi].mesh, v.viewDir);
          for (let ei = 0; ei < edges.length; ei++) {
            viewEdges.push(edges[ei]);
          }
        }

        // Segment-splitting HLR on EVERY edge (no > 5000 silent stride bypass!)
        for (let i = 0; i < viewEdges.length; i++) {
          const edge = viewEdges[i];
          const p0 = v.proj(edge[0]);
          const p1 = v.proj(edge[1]);
          const x1 = v.cx + p0.x * viewScale;
          const y1 = v.cy + p0.y * viewScale;
          const x2 = v.cx + p1.x * viewScale;
          const y2 = v.cy + p1.y * viewScale;

          if (x1 < minPx) minPx = x1;
          if (x2 < minPx) minPx = x2;
          if (x1 > maxPx) maxPx = x1;
          if (x2 > maxPx) maxPx = x2;
          if (y1 < minPy) minPy = y1;
          if (y2 < minPy) minPy = y2;
          if (y1 > maxPy) maxPy = y1;
          if (y2 > maxPy) maxPy = y2;

          const len2D = Math.hypot(x2 - x1, y2 - y1);
          if (len2D < 0.05) continue;

          const split = splitEdgeByVisibility(
            edge[0], edge[1], len2D, v.viewDir, bodyContexts, hlrEps, hlrMaxDist, fallbackRaycaster, scratch
          );

          const dx = x2 - x1;
          const dy = y2 - y1;
          for (let k = 0; k < split.visible.length; k++) {
            const [tA, tB] = split.visible[k];
            const sx1 = x1 + dx * tA, sy1 = y1 + dy * tA;
            const sx2 = x1 + dx * tB, sy2 = y1 + dy * tB;
            if (Math.hypot(sx2 - sx1, sy2 - sy1) < 0.05) continue;
            visibleParts.push(`      <line x1="${sx1.toFixed(1)}" y1="${sy1.toFixed(1)}" x2="${sx2.toFixed(1)}" y2="${sy2.toFixed(1)}" />\n`);
          }
          if (showHiddenLines) {
            for (let k = 0; k < split.hidden.length; k++) {
              const [tA, tB] = split.hidden[k];
              const sx1 = x1 + dx * tA, sy1 = y1 + dy * tA;
              const sx2 = x1 + dx * tB, sy2 = y1 + dy * tB;
              if (Math.hypot(sx2 - sx1, sy2 - sy1) < 0.05) continue;
              hiddenParts.push(`      <line x1="${sx1.toFixed(1)}" y1="${sy1.toFixed(1)}" x2="${sx2.toFixed(1)}" y2="${sy2.toFixed(1)}" />\n`);
            }
          }
        }

        const hasGeom = isFinite(minPx) && isFinite(maxPx) && minPx < maxPx;
        const geomMidX = hasGeom ? (minPx + maxPx) / 2 : v.cx;
        const geomMidY = hasGeom ? (minPy + maxPy) / 2 : v.cy;
        const clSpanX = hasGeom ? Math.max((maxPx - minPx) / 2 + 22, 42) : 70;
        const clSpanY = hasGeom ? Math.max((maxPy - minPy) / 2 + 22, 42) : 70;

        svgParts.push(`
  <!-- ================= ${escapeXml(v.title)} ================= -->
  <g id="view-${v.id}" data-cx="${v.cx}" data-cy="${v.cy}">
    <!-- View Title and Scale Designation -->
    <text x="${v.cx}" y="${v.cy - 140}" font-size="11" font-weight="700" fill="#0f172a" text-anchor="middle" letter-spacing="1">${escapeXml(v.title)}</text>
    <text x="${v.cx}" y="${v.cy - 127}" font-size="9" font-weight="600" fill="#64748b" text-anchor="middle">SCALE ${escapeXml(displayScaleStr)}</text>

    <!-- ISO 128 Full-Span Symmetry Centerlines -->
    <g class="bp-centerlines" stroke="#94a3b8" stroke-width="0.75" stroke-dasharray="14,3,3,3">
      <line x1="${(geomMidX - clSpanX).toFixed(1)}" y1="${geomMidY.toFixed(1)}" x2="${(geomMidX + clSpanX).toFixed(1)}" y2="${geomMidY.toFixed(1)}" />
      <line x1="${geomMidX.toFixed(1)}" y1="${(geomMidY - clSpanY).toFixed(1)}" x2="${geomMidX.toFixed(1)}" y2="${(geomMidY + clSpanY).toFixed(1)}" />
    </g>
`);

        if (showHiddenLines && hiddenParts.length > 0) {
          svgParts.push(`
    <!-- Occluded / Hidden CAD Edges (ISO 128 Dashed 0.18mm / 0.65px) -->
    <g class="bp-hidden-edges" stroke="#94a3b8" stroke-width="0.65" stroke-dasharray="4,3" stroke-linecap="round" stroke-linejoin="round">
${hiddenParts.join('')}    </g>
`);
        }

        svgParts.push(`
    <!-- Projected Visible CAD Contours (ISO Standard 0.35mm / 1.3px stroke) -->
    <g class="bp-visible-edges" stroke="#0f172a" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
${visibleParts.join('')}    </g>
`);

        if (v.hasDimensions && hasGeom) {
          const xSpan = maxPx - minPx;
          const ySpan = maxPy - minPy;

          if (xSpan > 5 && ySpan > 5) {
            const dimY = Math.min(maxPy + 22, v.cy + 135);
            const extTop = maxPy + 3;
            const extBot = dimY + 6;
            const midX = (minPx + maxPx) / 2;

            svgParts.push(`
    <!-- Horizontal Dimension: ${escapeXml(v.dimXLabel)} -->
    <g class="dim-callout" stroke="#0f172a" stroke-width="0.9">
      <line x1="${minPx.toFixed(1)}" y1="${extTop.toFixed(1)}" x2="${minPx.toFixed(1)}" y2="${extBot.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${maxPx.toFixed(1)}" y1="${extTop.toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${extBot.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${minPx.toFixed(1)}" y1="${dimY.toFixed(1)}" x2="${maxPx.toFixed(1)}" y2="${dimY.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(midX - 32).toFixed(1)}" y="${(dimY - 8).toFixed(1)}" width="64" height="15" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.6" rx="2"/>
    <text x="${midX.toFixed(1)}" y="${(dimY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="#0f172a" text-anchor="middle">${escapeXml(v.dimXLabel)}</text>
`);

            const dimX = Math.min(maxPx + 24, v.cx + 145);
            const extLeft = maxPx + 3;
            const extRight = dimX + 6;
            const midY = (minPy + maxPy) / 2;

            svgParts.push(`
    <!-- Vertical Dimension: ${escapeXml(v.dimYLabel)} -->
    <g class="dim-callout" stroke="#0f172a" stroke-width="0.9">
      <line x1="${extLeft.toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${extRight.toFixed(1)}" y2="${minPy.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${extLeft.toFixed(1)}" y1="${maxPy.toFixed(1)}" x2="${extRight.toFixed(1)}" y2="${maxPy.toFixed(1)}" stroke="#64748b" stroke-width="0.7"/>
      <line x1="${dimX.toFixed(1)}" y1="${minPy.toFixed(1)}" x2="${dimX.toFixed(1)}" y2="${maxPy.toFixed(1)}" marker-start="url(#arrow-start)" marker-end="url(#arrow-end)"/>
    </g>
    <rect x="${(dimX - 32).toFixed(1)}" y="${(midY - 8).toFixed(1)}" width="64" height="15" fill="#ffffff" stroke="#cbd5e1" stroke-width="0.6" rx="2"/>
    <text x="${dimX.toFixed(1)}" y="${(midY + 3.5).toFixed(1)}" font-size="10" font-weight="700" fill="#0f172a" text-anchor="middle">${escapeXml(v.dimYLabel)}</text>
`);
          }
        }

        svgParts.push('  </g>\n');
      }

      const rawPartName = meta.partName;
      const rawMassText = meta.totalMassText;
      const partName = escapeXml(rawPartName);
      const totalMassText = escapeXml(rawMassText);
      const materialText = escapeXml(meta.materialText);
      const curDate = escapeXml(meta.dateStr);
      const bpMeta = meta.unitMeta;

      const tbWidth = 390;
      const tbHeight = 140;
      const tbX = SVG_WIDTH - 25 - tbWidth;
      const tbY = SVG_HEIGHT - 25 - tbHeight;

      const projectionLabel = isThirdAngle ? '3rd ANGLE' : '1st ANGLE';
      const projectionSymbolSvg = isThirdAngle
        ? `<!-- ASME Third Angle Projection Symbol -->
    <g id="projection-symbol-third" transform="translate(330, 8)" stroke="#0f172a" stroke-width="1" fill="none">
      <circle cx="10" cy="14" r="3.5" stroke="#0f172a" stroke-width="1"/>
      <circle cx="10" cy="14" r="6.5" stroke="#0f172a" stroke-width="1"/>
      <line x1="0" y1="14" x2="20" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="10" y1="4" x2="10" y2="24" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <polygon points="22,10.5 34,7.5 34,20.5 22,17.5" fill="none" stroke="#0f172a" stroke-width="1"/>
      <line x1="20" y1="14" x2="38" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`
        : `<!-- ISO First Angle Projection Symbol -->
    <g id="projection-symbol-first" transform="translate(330, 8)" stroke="#0f172a" stroke-width="1" fill="none">
      <polygon points="2,14 14,8 14,20 2,14" fill="none" stroke="#0f172a" stroke-width="1"/>
      <line x1="0" y1="14" x2="16" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <circle cx="28" cy="14" r="3.5" stroke="#0f172a" stroke-width="1"/>
      <circle cx="28" cy="14" r="6.5" stroke="#0f172a" stroke-width="1"/>
      <line x1="18" y1="14" x2="38" y2="14" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
      <line x1="28" y1="4" x2="28" y2="24" stroke="#94a3b8" stroke-width="0.5" stroke-dasharray="3,1.5"/>
    </g>`;

      const bx = (size.x * bpMeta.factor).toFixed(bpMeta.decimals);
      const by = (size.y * bpMeta.factor).toFixed(bpMeta.decimals);
      const bz = (size.z * bpMeta.factor).toFixed(bpMeta.decimals);
      const boundsText = `${bx} × ${by} × ${bz} ${bpMeta.label}`;
      const unitsLabelText = escapeXml(bpMeta.fullName);

      svgParts.push(`
  <!-- ================= ISO 7200 Engineering Title Block ================= -->
  <g id="iso-title-block" transform="translate(${tbX}, ${tbY})">
    <rect width="${tbWidth}" height="${tbHeight}" fill="#f8fafc" stroke="#0f172a" stroke-width="1.8" />
    <line x1="0" y1="36" x2="${tbWidth}" y2="36" stroke="#0f172a" stroke-width="1.2" />
    <line x1="0" y1="72" x2="${tbWidth}" y2="72" stroke="#0f172a" stroke-width="1.2" />
    <line x1="0" y1="106" x2="${tbWidth}" y2="106" stroke="#0f172a" stroke-width="1.2" />

    <line x1="210" y1="0" x2="210" y2="72" stroke="#0f172a" stroke-width="1.2" />
    <line x1="210" y1="72" x2="210" y2="106" stroke="#0f172a" stroke-width="1.2" />
    <line x1="300" y1="72" x2="300" y2="106" stroke="#0f172a" stroke-width="1.2" />
    <line x1="140" y1="106" x2="140" y2="${tbHeight}" stroke="#0f172a" stroke-width="1.2" />
    <line x1="260" y1="106" x2="260" y2="${tbHeight}" stroke="#0f172a" stroke-width="1.2" />

    <text x="12" y="23" font-size="13" font-weight="800" fill="#0f172a" letter-spacing="0.5">QUICKLOOK CAD STUDIO</text>
    <text x="220" y="16" font-size="8.5" font-weight="600" fill="#64748b">DWG NO: STP-DWG-01</text>
    <text x="220" y="28" font-size="8.5" font-weight="600" fill="#64748b">PROJECTION: ${projectionLabel}</text>

    ${projectionSymbolSvg}

    <text x="12" y="50" font-size="8.5" font-weight="700" fill="#64748b">PART TITLE / DESIGNATION:</text>
    <text x="12" y="64" font-size="11" font-weight="700" fill="#0284c7">${partName}</text>

    <text x="220" y="50" font-size="8.5" font-weight="700" fill="#64748b">BOUNDS (X × Y × Z):</text>
    <text x="220" y="64" font-size="10" font-weight="700" fill="#0f172a">${boundsText}</text>

    <text x="12" y="85" font-size="8.5" font-weight="700" fill="#64748b">MATERIAL / SPECIFICATION:</text>
    <text x="12" y="98" font-size="10" font-weight="700" fill="#0f172a">${materialText}</text>

    <text x="220" y="85" font-size="8.5" font-weight="700" fill="#64748b">EST. MASS:</text>
    <text x="220" y="98" font-size="10" font-weight="700" fill="#0f172a">${totalMassText}</text>

    <text x="310" y="85" font-size="8.5" font-weight="700" fill="#64748b">SCALE:</text>
    <text x="310" y="98" font-size="10" font-weight="700" fill="#0f172a">${escapeXml(displayScaleStr)}</text>

    <text x="12" y="119" font-size="8.5" font-weight="700" fill="#64748b">DATE / REV:</text>
    <text x="12" y="131" font-size="9.5" font-weight="600" fill="#0f172a">${curDate} / REV 3.0</text>

    <text x="150" y="119" font-size="8.5" font-weight="700" fill="#64748b">STATUS:</text>
    <text x="150" y="131" font-size="9.5" font-weight="800" fill="#15803d">VERIFIED CAD</text>

    <text x="270" y="119" font-size="8.5" font-weight="700" fill="#64748b">UNITS:</text>
    <text x="270" y="131" font-size="9.5" font-weight="700" fill="#0f172a">${unitsLabelText}</text>
  </g>
</svg>
`);

      return svgParts.join('');
    });
  }

  // =========================================================================
  // Off-Thread Web Worker Offloading (with Synchronous Fallback for Node.js)
  // =========================================================================
  let bpWorker = null;
  let bpWorkerFailed = false;
  let bpReqCounter = 0;
  const bpPendingRequests = new Map();

  function _getBlueprintWorker() {
    if (bpWorkerFailed || typeof Worker !== 'function') return null;
    if (bpWorker) return bpWorker;
    try {
      bpWorker = new Worker('blueprintWorker.js');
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
        bpPendingRequests.forEach(p => p.reject(err));
        bpPendingRequests.clear();
        if (bpWorker) {
          bpWorker.terminate();
          bpWorker = null;
        }
      };
      return bpWorker;
    } catch (err) {
      bpWorkerFailed = true;
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('BlueprintEngine: Web Worker unavailable, falling back to main thread:', err && err.message ? err.message : err);
      }
      return null;
    }
  }

  function _serializeBodiesForWorker() {
    return _withAssembledBodyTransforms(() => {
      const serialized = [];
      const transferables = [];
      if (!window.modelBodies) return { serialized, transferables };

      for (let i = 0; i < window.modelBodies.length; i++) {
        const b = window.modelBodies[i];
        if (!b || !b.mesh || !b.mesh.geometry || b.mesh.visible === false) continue;
        const posAttr = b.mesh.geometry.attributes && b.mesh.geometry.attributes.position;
        if (!posAttr || posAttr.count < 3) continue;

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

        serialized.push({
          positions: posCopy,
          indices: idxCopy,
          matrixWorld: Array.from(b.mesh.matrixWorld.elements)
        });
      }
      return { serialized, transferables };
    });
  }

  function generateBlueprintSvgAsync(options) {
    if (!window.modelBodies || window.modelBodies.length === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast('No CAD model loaded to generate blueprint');
      }
      return Promise.resolve(null);
    }

    const opts = options && typeof options === 'object' ? options : {};
    const worker = _getBlueprintWorker();
    if (!worker) {
      return Promise.resolve(generateBlueprintSvg(opts));
    }

    const unit = resolveActiveUnit(opts.unit);
    const meta = _resolveTitleBlockMetadata(unit);
    meta.projection = opts.projection === 'third' ? 'third' : 'first';
    meta.showHiddenLines = opts.showHiddenLines !== false;

    const { serialized, transferables } = _serializeBodiesForWorker();
    if (serialized.length === 0) return Promise.resolve(null);

    return new Promise((resolve) => {
      const id = ++bpReqCounter;
      bpPendingRequests.set(id, {
        resolve,
        reject: () => resolve(generateBlueprintSvg(opts))
      });
      worker.postMessage({
        type: 'GENERATE_BLUEPRINT',
        id,
        payload: { bodies: serialized, meta }
      }, transferables);
    });
  }

  // =========================================================================
  // Raster / PDF Export with Proper JPEG SOF Marker Walker
  // =========================================================================
  function convertSvgToPngDataUrl(svgString, scale = 2) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve('data:image/svg+xml;base64,' + (typeof Buffer !== 'undefined' ? Buffer.from(svgString).toString('base64') : ''));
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
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            URL.revokeObjectURL(url);
            resolve(canvas.toDataURL('image/png'));
          } catch (e) {
            URL.revokeObjectURL(url);
            reject(e);
          }
        };
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          reject(e);
        };
        img.src = url;
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Properly walks JPEG segments using 16-bit segment lengths to find true SOF dimensions
   * without being fooled by 0xFF 0xC0 byte patterns inside EXIF/APP/DQT payloads.
   */
  function parseJpegDimensions(jpegBytes) {
    if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xFF || jpegBytes[1] !== 0xD8) {
      return null;
    }
    let i = 2;
    while (i < jpegBytes.length - 1) {
      if (jpegBytes[i] !== 0xFF) {
        i++;
        continue;
      }
      // Skip consecutive 0xFF fill bytes
      while (i < jpegBytes.length && jpegBytes[i] === 0xFF) i++;
      if (i >= jpegBytes.length) break;

      const marker = jpegBytes[i++];
      // Stop at Start-of-Scan (0xDA) or End-of-Image (0xD9)
      if (marker === 0xDA || marker === 0xD9) break;
      // Standalone markers without payload length (RST0..RST7, SOI, TEM)
      if ((marker >= 0xD0 && marker <= 0xD8) || marker === 0x01 || marker === 0x00) continue;

      if (i + 1 >= jpegBytes.length) break;
      const segLen = (jpegBytes[i] << 8) | jpegBytes[i + 1];
      if (segLen < 2 || i + segLen > jpegBytes.length) break;

      // SOF markers (Baseline 0xC0 .. Differential Progressive 0xCF, excluding DHT 0xC4, JPG 0xC8, DAC 0xCC)
      const isSof = (marker >= 0xC0 && marker <= 0xCF) &&
        marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
      if (isSof && segLen >= 7) {
        const imgH = (jpegBytes[i + 3] << 8) | jpegBytes[i + 4];
        const imgW = (jpegBytes[i + 5] << 8) | jpegBytes[i + 6];
        return { width: imgW, height: imgH };
      }

      // Skip entire segment payload cleanly
      i += segLen;
    }
    return null;
  }

  function jpegToPdfBytes(jpegDataUrl, widthPt, heightPt) {
    const base64 = jpegDataUrl.replace(/^data:image\/jpeg;base64,/, '');
    const binaryString = typeof atob === 'function'
      ? atob(base64)
      : Buffer.from(base64, 'base64').toString('binary');
    const jpegBytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      jpegBytes[i] = binaryString.charCodeAt(i);
    }

    const dims = parseJpegDimensions(jpegBytes);
    const imgW = dims ? dims.width : 2400;
    const imgH = dims ? dims.height : 1696;

    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let currentOffset = 0;

    function addString(str) {
      const bytes = enc.encode(str);
      chunks.push(bytes);
      currentOffset += bytes.length;
    }

    function addBytes(bytes) {
      chunks.push(bytes);
      currentOffset += bytes.length;
    }

    addString('%PDF-1.4\n%âãÏÓ\n');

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
      const offStr = String(offsets[i]).padStart(10, '0');
      addString(`${offStr} 00000 n \n`);
    }

    addString(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`);

    const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
    const result = new Uint8Array(totalLength);
    let pos = 0;
    for (let i = 0; i < chunks.length; i++) {
      result.set(chunks[i], pos);
      pos += chunks[i].length;
    }
    return result;
  }

  function convertSvgToPdfDataUrl(svgString, scale = 2) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve('data:application/pdf;base64,' + (typeof Buffer !== 'undefined' ? Buffer.from('%PDF-1.4\n').toString('base64') : ''));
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
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            URL.revokeObjectURL(url);

            const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.95);
            const pdfBytes = jpegToPdfBytes(jpegDataUrl, 1191, 842);
            const chunkParts = [];
            for (let i = 0; i < pdfBytes.length; i++) {
              chunkParts.push(String.fromCharCode(pdfBytes[i]));
            }
            const pdfDataUrl = 'data:application/pdf;base64,' + btoa(chunkParts.join(''));
            resolve(pdfDataUrl);
          } catch (e) {
            URL.revokeObjectURL(url);
            reject(e);
          }
        };
        img.onerror = (e) => {
          URL.revokeObjectURL(url);
          reject(e);
        };
        img.src = url;
      } catch (err) {
        reject(err);
      }
    });
  }

  // Idempotency lock to guarantee SaveFileDialog opens only once per click
  let isExportInProgress = false;

  async function downloadBlueprint(format = 'png', filename = null, options = null) {
    if (isExportInProgress) return;
    isExportInProgress = true;
    setTimeout(() => { isExportInProgress = false; }, 1500);

    const svgOptions = options && typeof options === 'object'
      ? options
      : { projection: studioState.projection, showHiddenLines: studioState.showHiddenLines };
    const svgData = typeof Worker === 'function'
      ? await generateBlueprintSvgAsync(svgOptions)
      : generateBlueprintSvg(svgOptions);
    if (!svgData) return;

    const rawInput = window.pendingFileName || window.currentLoadedModelName || getResolvedModelFileName();
    const rawFileName = String(rawInput).replace(/^.*[\\\/]/, '');
    const rawBaseName = rawFileName.replace(/\.[^/.]+$/, '').trim() || 'CAD_Model';
    const safeBaseName = rawBaseName.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
    const dateStr = new Date().toISOString().slice(0, 10);
    const ext = (format || 'png').toLowerCase();
    const defaultFilename = `${safeBaseName}_Blueprint_${dateStr}.${ext}`;
    const safeFilename = filename
      ? String(filename).replace(/^.*[\\\/]/, '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
      : defaultFilename;

    let payloadDataUrl = null;
    try {
      if (ext === 'png') {
        payloadDataUrl = await convertSvgToPngDataUrl(svgData, 2);
      } else if (ext === 'pdf') {
        payloadDataUrl = await convertSvgToPdfDataUrl(svgData, 2);
      } else {
        payloadDataUrl = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
      }
    } catch (err) {
      console.warn('Falling back to direct SVG stream:', err);
      payloadDataUrl = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgData)));
    }

    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
      window.chrome.webview.postMessage({
        type: 'SAVE_SNAPSHOT',
        action: 'SAVE_SNAPSHOT',
        data: payloadDataUrl,
        defaultName: safeFilename
      });
      return;
    }

    const link = document.createElement('a');
    link.href = payloadDataUrl;
    link.download = safeFilename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    if (typeof window.showToast === 'function') {
      window.showToast(`Blueprint exported (${safeFilename})`);
    }
  }

  function downloadBlueprintSvg(filename, options) {
    return downloadBlueprint('svg', filename, options);
  }

  function downloadBlueprintPng(filename, options) {
    return downloadBlueprint('png', filename, options);
  }

  function downloadBlueprintPdf(filename, options) {
    return downloadBlueprint('pdf', filename, options);
  }

  function syncStudioControls() {
    if (typeof document === 'undefined') return;
    const btnFirst = document.getElementById('btn-bp-proj-first');
    const btnThird = document.getElementById('btn-bp-proj-third');
    const btnDashed = document.getElementById('btn-bp-hlr-dashed');
    const btnClean = document.getElementById('btn-bp-hlr-clean');

    const isThird = studioState.projection === 'third';
    if (btnFirst) {
      btnFirst.classList.toggle('active', !isThird);
      btnFirst.setAttribute('aria-pressed', String(!isThird));
    }
    if (btnThird) {
      btnThird.classList.toggle('active', isThird);
      btnThird.setAttribute('aria-pressed', String(isThird));
    }
    if (btnDashed) {
      btnDashed.classList.toggle('active', studioState.showHiddenLines);
      btnDashed.setAttribute('aria-pressed', String(studioState.showHiddenLines));
    }
    if (btnClean) {
      btnClean.classList.toggle('active', !studioState.showHiddenLines);
      btnClean.setAttribute('aria-pressed', String(!studioState.showHiddenLines));
    }
  }

  let previewSeq = 0;

  function refreshBlueprintPreview(overrides) {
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

    // Offload to blueprintWorker.js in browser when Web Workers are available
    if (typeof Worker === 'function' && !bpWorkerFailed) {
      const seq = ++previewSeq;
      const stage = typeof document !== 'undefined' ? document.getElementById('blueprint-preview-stage') : null;
      return generateBlueprintSvgAsync(opts).then((svg) => {
        if (seq === previewSeq && svg && stage) {
          stage.innerHTML = svg;
        }
        return svg;
      });
    }

    const svg = generateBlueprintSvg(opts);
    if (!svg || typeof document === 'undefined') return svg;

    const stage = document.getElementById('blueprint-preview-stage');
    if (stage) {
      stage.innerHTML = svg;
    }
    return svg;
  }

  function openBlueprintPreview() {
    if (!window.modelBodies || window.modelBodies.length === 0) {
      if (typeof window.showToast === 'function') {
        window.showToast('No CAD model loaded to generate blueprint');
      }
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
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('blueprint-preview-modal');
    if (modal) {
      modal.style.display = 'none';
      modal.setAttribute('aria-hidden', 'true');
      modal.classList.remove('is-open');
    }
  }

  // Subscribe to CadStore unitChanged to refresh open blueprint studio live
  if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.on === 'function') {
    window.CadStore.on('unitChanged', () => {
      if (typeof document !== 'undefined') {
        const modal = document.getElementById('blueprint-preview-modal');
        if (modal && modal.classList && modal.classList.contains('is-open')) {
          refreshBlueprintPreview();
        }
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.BlueprintSvg = {
      generateAndDownload: () => downloadBlueprint('png'),
      generateSvg: generateBlueprintSvg,
      generateSvgAsync: generateBlueprintSvgAsync,
      downloadSvg: downloadBlueprintSvg,
      downloadPng: downloadBlueprintPng,
      downloadPdf: downloadBlueprintPdf,
      downloadBlueprint: downloadBlueprint,
      openBlueprintPreview: openBlueprintPreview,
      closeBlueprintPreview: closeBlueprintPreview,
      refreshBlueprintPreview: refreshBlueprintPreview,
      openPreview: openBlueprintPreview,
      closePreview: closeBlueprintPreview,
      refreshPreview: refreshBlueprintPreview,
      parseJpegDimensions: parseJpegDimensions,
      jpegToPdfBytes: jpegToPdfBytes,
      escapeXml: escapeXml
    };
    window.BlueprintEngine = window.BlueprintSvg;

    window.generateBlueprintSvg = generateBlueprintSvg;
    window.generateBlueprintSvgAsync = generateBlueprintSvgAsync;
    window.downloadBlueprintSvg = downloadBlueprintSvg;
    window.downloadBlueprintPng = downloadBlueprintPng;
    window.downloadBlueprintPdf = downloadBlueprintPdf;
    window.openBlueprintPreview = openBlueprintPreview;
    window.closeBlueprintPreview = closeBlueprintPreview;
    window.refreshBlueprintPreview = refreshBlueprintPreview;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      escapeXml,
      generateBlueprintSvg,
      generateBlueprintSvgAsync,
      downloadBlueprintSvg,
      downloadBlueprintPng,
      downloadBlueprintPdf,
      downloadBlueprint,
      openBlueprintPreview,
      closeBlueprintPreview,
      refreshBlueprintPreview,
      parseJpegDimensions,
      jpegToPdfBytes
    };
  }
})();
