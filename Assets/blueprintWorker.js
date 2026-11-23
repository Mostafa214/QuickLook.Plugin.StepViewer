/**
 * QuickLook CAD Studio - Off-Thread Blueprint HLR & SVG Assembly Worker (v3.0.0)
 * Performs view-dependent silhouette/crease edge extraction, segment-splitting HLR
 * occlusion raycasting via MeshBVH, ISO 128-30 First-Angle / ASME Y14.3 Third-Angle
 * orthographic projection, true orthonormal isometric projection, physical A3 mm/mm
 * scaling, and Array.join('') SVG document assembly off the main UI thread.
 *
 * Works both as a Web Worker (browser) and as a CommonJS module (Node.js tests).
 */
(function (rootScope) {
  'use strict';

  const isWorkerGlobal = typeof importScripts === 'function' && typeof window === 'undefined';
  if (isWorkerGlobal) {
    if (typeof rootScope.THREE === 'undefined') {
      importScripts('three.min.js');
    }
    if (typeof rootScope.MeshBVHLib === 'undefined') {
      try {
        importScripts('js/vendor/three-mesh-bvh.umd.js');
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('BlueprintWorker: MeshBVH bundle unavailable, falling back to THREE.Raycaster:', err && err.message ? err.message : err);
        }
      }
    }
  }

  const A3_WIDTH_MM = 420.0;
  const A3_HEIGHT_MM = 297.0;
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

  /**
   * Selects the largest standard ISO engineering scale ratio (paper_mm / model_mm)
   * that fits cleanly inside the available physical view window.
   */
  function determineStandardScale(maxPhysicalRatio) {
    for (let i = 0; i < STANDARD_SCALES.length; i++) {
      if (STANDARD_SCALES[i].val <= maxPhysicalRatio) {
        return STANDARD_SCALES[i];
      }
    }
    return STANDARD_SCALES[STANDARD_SCALES.length - 1];
  }

  function _nextPow2(v) {
    let p = 1;
    while (p < v) p <<= 1;
    return p;
  }

  /**
   * View-dependent silhouette + dihedral crease + boundary edge extractor.
   * Uses numeric spatial hashing for fast, low-GC welding.
   */
  function extractViewSilhouetteAndCreaseEdges(mesh, viewDir, THREE_REF) {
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

    const pTmp = new THREE_REF.Vector3();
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
      const a = triV[t * 3];
      const b = triV[t * 3 + 1];
      const c = triV[t * 3 + 2];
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

    // Undirected edge table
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
        const t1 = eT1[e];
        const t2 = eT2[e];
        const dot = faceNormals[t1 * 3] * faceNormals[t2 * 3] +
                    faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] +
                    faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2];
        if (dot < CREASE_THRESHOLD) {
          keep = true;
        } else if (faceFront[t1] !== faceFront[t2]) {
          keep = true;
        }
      }

      if (keep) {
        const u3 = eU[e] * 3;
        const v3 = eV[e] * 3;
        resultEdges.push([
          new THREE_REF.Vector3(wCoords[u3], wCoords[u3 + 1], wCoords[u3 + 2]),
          new THREE_REF.Vector3(wCoords[v3], wCoords[v3 + 1], wCoords[v3 + 2])
        ]);
      }
    }

    return resultEdges;
  }

  function getOrBuildMeshBVH(geometry, bvhLib) {
    if (!geometry) return null;
    if (geometry.boundsTree) return geometry.boundsTree;
    if (bvhLib && typeof bvhLib.MeshBVH === 'function') {
      geometry.boundsTree = new bvhLib.MeshBVH(geometry);
      return geometry.boundsTree;
    }
    return null;
  }

  /**
   * Tests whether a single 3D point is occluded along viewDir by any body in bodyContexts.
   */
  function isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, THREE_REF, scratch) {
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
        const hit = ctx.bvh.raycastFirst(scratch.localRay, THREE_REF.DoubleSide);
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
   * Segment-Splitting HLR:
   * Subdivides an edge along [0, 1], detects visibility transitions, refines each
   * transition via 5-step binary search, and returns minimal contiguous visible & hidden spans.
   */
  function splitEdgeByVisibility(v0, v1, len2D, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, THREE_REF, scratch) {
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
      return isPointHidden(pt, viewDir, bodyContexts, eps, maxDist, fallbackRaycaster, THREE_REF, scratch);
    }

    const states = new Uint8Array(samples);
    let anyHidden = false;
    let anyVisible = false;
    for (let k = 0; k < samples; k++) {
      const tMid = (k + 0.5) / samples;
      const hid = testAt(tMid);
      states[k] = hid ? 1 : 0;
      if (hid) anyHidden = true;
      else anyVisible = true;
    }

    // Fast path: uniform visibility across the entire edge
    if (!anyHidden) return { visible: [[0, 1]], hidden: [] };
    if (!anyVisible) return { visible: [], hidden: [[0, 1]] };

    // Locate and bisect every visibility transition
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

  /**
   * Builds the 4 views (Front, Top, Right, Isometric) following exact drafting standards:
   * - ASME Third-Angle ('third'): Top ABOVE Front, Right to the RIGHT of Front.
   * - ISO First-Angle ('first'): Top BELOW Front, Right to the LEFT of Front.
   * - True orthonormal isometric projection:
   *     isoX = (dx - dz) / sqrt(2)
   *     isoY = (dx + dz - 2 * dy) / sqrt(6)
   */
  function buildViewsSpec(projection, center, size, unitMeta, THREE_REF) {
    const isThirdAngle = projection === 'third';
    const fmt = (mm) => `${(mm * unitMeta.factor).toFixed(unitMeta.decimals)} ${unitMeta.label}`;

    // Layout coordinates keep all 4 views completely clear of the bottom-right ISO Title Block (x: 785..1175, y: 683..823)
    const frontPos = isThirdAngle ? { cx: 260, cy: 575 } : { cx: 590, cy: 225 };
    const topPos   = isThirdAngle ? { cx: 260, cy: 220 } : { cx: 590, cy: 575 };
    const rightPos = isThirdAngle ? { cx: 615, cy: 575 } : { cx: 230, cy: 225 };
    const isoPos   = isThirdAngle ? { cx: 615, cy: 220 } : { cx: 230, cy: 575 };

    return [
      {
        id: 'top',
        title: 'TOP VIEW (X-Z)',
        cx: topPos.cx,
        cy: topPos.cy,
        w: 330,
        h: 280,
        dimXLabel: fmt(size.x),
        dimYLabel: fmt(size.z),
        hasDimensions: true,
        viewDir: new THREE_REF.Vector3(0, 1, 0),
        // Looking from +Y down toward -Y: +X right, +Z toward viewer (down in SVG y-down)
        proj: (p) => ({ x: p.x - center.x, y: p.z - center.z })
      },
      {
        id: 'front',
        title: 'FRONT VIEW (X-Y)',
        cx: frontPos.cx,
        cy: frontPos.cy,
        w: 330,
        h: 280,
        dimXLabel: fmt(size.x),
        dimYLabel: fmt(size.y),
        hasDimensions: true,
        viewDir: new THREE_REF.Vector3(0, 0, 1),
        proj: (p) => ({ x: p.x - center.x, y: -(p.y - center.y) })
      },
      {
        id: 'right',
        title: isThirdAngle ? 'RIGHT SIDE VIEW (Z-Y)' : 'RIGHT VIEW (Z-Y)',
        cx: rightPos.cx,
        cy: rightPos.cy,
        w: 330,
        h: 280,
        dimXLabel: fmt(size.z),
        dimYLabel: fmt(size.y),
        hasDimensions: true,
        viewDir: new THREE_REF.Vector3(1, 0, 0),
        // Looking from +X toward -X: -Z is to viewer's right, +Y is up (SVG -y)
        proj: (p) => ({ x: -(p.z - center.z), y: -(p.y - center.y) })
      },
      {
        id: 'iso',
        title: 'ISOMETRIC (3D)',
        cx: isoPos.cx,
        cy: isoPos.cy,
        w: 340,
        h: 280,
        hasDimensions: false,
        viewDir: new THREE_REF.Vector3(1, 1, 1).normalize(),
        // True orthonormal isometric projection (zero 1.225x vertical stretch!)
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
  }

  /**
   * Core HLR + SVG Blueprint assembly engine (runs identically in Worker or main thread).
   */
  function assembleBlueprintSvg(bodyContexts, meta, THREE_REF) {
    const projection = meta.projection === 'third' ? 'third' : 'first';
    const isThirdAngle = projection === 'third';
    const showHiddenLines = meta.showHiddenLines !== false;
    const unitMeta = meta.unitMeta || { id: 'mm', label: 'mm', fullName: 'MILLIMETERS', factor: 1, decimals: 2 };

    const totalBox = new THREE_REF.Box3();
    for (let i = 0; i < bodyContexts.length; i++) {
      totalBox.union(new THREE_REF.Box3().setFromObject(bodyContexts[i].mesh));
    }
    if (totalBox.isEmpty()) return null;

    const center = totalBox.getCenter(new THREE_REF.Vector3());
    const size = totalBox.getSize(new THREE_REF.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1.0);
    const isoSpan = Math.max(
      (size.x + size.z) * INV_SQRT2,
      (size.x + size.z + 2.0 * size.y) * INV_SQRT6,
      maxDim
    );
    const hlrEps = Math.max(maxDim * 0.002, 1e-3);
    const hlrMaxDist = maxDim * 10;
    const fallbackRaycaster = typeof THREE_REF.Raycaster === 'function' ? new THREE_REF.Raycaster() : null;

    // Physical A3 mm/mm scale matching printed scale string!
    // Each view box allows ~205 px (~71.75 mm on 420x297 mm A3 paper) for the geometry span.
    const maxViewSpanPx = 205;
    const maxViewSpanMm = maxViewSpanPx / PX_PER_MM;
    const maxPhysicalRatio = maxViewSpanMm / Math.max(isoSpan, 1e-3);
    const standardScaleInfo = determineStandardScale(maxPhysicalRatio);
    const viewScale = standardScaleInfo.val * PX_PER_MM; // exact SVG px per model mm
    const displayScaleStr = standardScaleInfo.str;

    const views = buildViewsSpec(projection, center, size, unitMeta, THREE_REF);
    const scratch = {
      worldOrigin: new THREE_REF.Vector3(),
      localRay: new THREE_REF.Ray(),
      worldNormal: new THREE_REF.Vector3(),
      samplePt: new THREE_REF.Vector3()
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
        const edges = extractViewSilhouetteAndCreaseEdges(bodyContexts[bi].mesh, v.viewDir, THREE_REF);
        for (let ei = 0; ei < edges.length; ei++) {
          viewEdges.push(edges[ei]);
        }
      }

      // Segment-splitting HLR on EVERY edge (zero > 5000 silent stride bypass!)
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
          edge[0], edge[1], len2D, v.viewDir, bodyContexts, hlrEps, hlrMaxDist, fallbackRaycaster, THREE_REF, scratch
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

    // ISO 7200 Engineering Title Block
    const partName = escapeXml(meta.partName || 'CAD Component');
    const totalMassText = escapeXml(meta.totalMassText || '0.000 kg');
    const materialText = escapeXml(meta.materialText || 'Structural Steel / As-Machined');
    const curDate = escapeXml(meta.dateStr || new Date().toISOString().split('T')[0]);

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

    const bx = (size.x * unitMeta.factor).toFixed(unitMeta.decimals);
    const by = (size.y * unitMeta.factor).toFixed(unitMeta.decimals);
    const bz = (size.z * unitMeta.factor).toFixed(unitMeta.decimals);
    const boundsText = `${bx} × ${by} × ${bz} ${unitMeta.label}`;
    const unitsLabelText = escapeXml(unitMeta.fullName || 'MILLIMETERS');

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
  }

  /**
   * Reconstructs meshes from serialized worker payload and generates SVG.
   */
  function generateBlueprintFromSerialized(payload, THREE_REF, bvhLib) {
    const T = THREE_REF || rootScope.THREE;
    const BVH = bvhLib || rootScope.MeshBVHLib;
    if (!T || !payload || !Array.isArray(payload.bodies) || payload.bodies.length === 0) {
      return null;
    }

    const bodyContexts = [];
    const createdGeoms = [];
    try {
      for (let i = 0; i < payload.bodies.length; i++) {
        const b = payload.bodies[i];
        if (!b || !b.positions || b.positions.length < 9) continue;
        const geom = new T.BufferGeometry();
        geom.setAttribute('position', new T.BufferAttribute(b.positions, 3));
        if (b.indices && b.indices.length >= 3) {
          geom.setIndex(new T.BufferAttribute(b.indices, 1));
        }
        createdGeoms.push(geom);

        const mesh = new T.Mesh(geom);
        if (b.matrixWorld && b.matrixWorld.length === 16) {
          mesh.matrixAutoUpdate = false;
          mesh.matrix.fromArray(b.matrixWorld);
          mesh.matrixWorld.fromArray(b.matrixWorld);
        } else {
          mesh.updateMatrixWorld(true);
        }

        const invMatrixWorld = new T.Matrix4().copy(mesh.matrixWorld).invert();
        bodyContexts.push({
          mesh,
          bvh: getOrBuildMeshBVH(geom, BVH),
          invMatrixWorld
        });
      }

      if (bodyContexts.length === 0) return null;
      return assembleBlueprintSvg(bodyContexts, payload.meta || {}, T);
    } finally {
      for (let i = 0; i < createdGeoms.length; i++) {
        createdGeoms[i].dispose();
      }
    }
  }

  // Browser Web Worker message handler
  if (isWorkerGlobal) {
    rootScope.onmessage = function (ev) {
      const msg = ev && ev.data;
      if (!msg || msg.type !== 'GENERATE_BLUEPRINT') return;
      try {
        const svg = generateBlueprintFromSerialized(msg.payload, rootScope.THREE, rootScope.MeshBVHLib);
        rootScope.postMessage({ id: msg.id, ok: true, svg });
      } catch (err) {
        rootScope.postMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    };
  }

  const workerExports = {
    A3_WIDTH_MM,
    A3_HEIGHT_MM,
    SVG_WIDTH,
    SVG_HEIGHT,
    PX_PER_MM,
    INV_SQRT2,
    INV_SQRT6,
    escapeXml,
    determineStandardScale,
    extractViewSilhouetteAndCreaseEdges,
    splitEdgeByVisibility,
    buildViewsSpec,
    assembleBlueprintSvg,
    generateBlueprintFromSerialized
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = workerExports;
  } else if (rootScope) {
    rootScope.BlueprintWorkerCore = workerExports;
  }
})(typeof self !== 'undefined' ? self : globalThis);
